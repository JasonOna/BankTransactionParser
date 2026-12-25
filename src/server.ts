import crypto from 'node:crypto';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import { BankAdapter } from './adapters/bankAdapter';
import { CreditCardAdapter } from './adapters/creditCardAdapter';
import { loadWebConfig } from './config';
import { NormalizedTransaction, YnabCategory, YnabPayee } from './types';
import { normalizeLookupText } from './utils/utils';
import { YnabService } from './services/ynabService';
import { TransactionDatabase } from './services/transactionDatabase';
import { findRecentYnabMatch } from './services/transactionMatcher';

interface StoredRow {
  id: string;
  transaction: NormalizedTransaction;
  ynabMatch?: { date: string; payee?: string | null };
}

interface ImportSession {
  rows: Map<string, StoredRow>;
}

interface StagedImport {
  transactions: NormalizedTransaction[];
  payload: ReturnType<YnabService['buildPayload']>;
  sending: boolean;
}

interface EditedRow {
  id: string;
  payee: string;
  categoryId: string;
}

const config = loadWebConfig();
const ynab = new YnabService(config.ynabApiKey, config.ynabBudgetId);
const database = new TransactionDatabase();
const bankAdapter = new BankAdapter(config.accountMappings.savings);
const creditCardAdapter = new CreditCardAdapter(config.accountMappings.credit_card);
const sessions = new Map<string, ImportSession>();
const stagedImports = new Map<string, StagedImport>();
const app = express();
let optionsPromise: Promise<{ payees: YnabPayee[]; categories: YnabCategory[] }> | undefined;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.resolve(__dirname, '..', 'public')));

async function getYnabOptions(): Promise<{ payees: YnabPayee[]; categories: YnabCategory[] }> {
  if (!optionsPromise) {
    optionsPromise = (async () => {
      const valid = await ynab.validateSetup(Object.values(config.accountMappings));
      if (!valid) throw new Error('Configured YNAB budget or account IDs could not be validated');
      const [payees, categories] = await Promise.all([ynab.getPayees(), ynab.getCategories()]);
      return {
        payees: payees.filter(payee => !payee.deleted),
        categories,
      };
    })();
  }
  return optionsPromise;
}

function detectCsvType(csv: string): 'bank' | 'credit_card' {
  const header = csv
    .split(/\r?\n/)
    .find(line => line.trim() && !line.trim().startsWith('#'));
  if (!header) throw new Error('Paste a CSV with a header row.');

  const columns = new Set(header.split(',').map(column => normalizeLookupText(column)));
  if (columns.has('debit') && columns.has('credit') && columns.has('balance')) return 'bank';
  if (columns.has('amount') && columns.has('transaction details') && columns.has('merchant name')) {
    return 'credit_card';
  }
  throw new Error('CSV format not recognized. Paste a supported bank or credit-card export.');
}

function getRouteParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? '' : value;
}

function choosePayee(merchant: string, payees: YnabPayee[]): string {
  const remembered = database.getPayeeForMerchant(merchant);
  const candidate = remembered ?? merchant;
  const exactYnabPayee = payees.find(
    payee => normalizeLookupText(payee.name) === normalizeLookupText(candidate),
  );
  return exactYnabPayee?.name ?? candidate;
}

app.get('/api/options', async (_req: Request, res: Response) => {
  const options = await getYnabOptions();
  res.json(options);
});

app.post('/api/parse', async (req: Request, res: Response) => {
  const csv = req.body?.csv;
  if (typeof csv !== 'string' || csv.trim().length === 0) {
    res.status(400).json({ error: 'Paste CSV text before processing.' });
    return;
  }

  const source = detectCsvType(csv);
  const [options, transactions, ynabTransactions] = await Promise.all([
    getYnabOptions(),
    source === 'bank'
      ? bankAdapter.parseContent(csv)
      : creditCardAdapter.parseContent(csv),
    ynab.getRecentTransactions(),
  ]);
  const sessionId = crypto.randomUUID();
  const rows = new Map<string, StoredRow>();
  const validCategoryIds = new Set(options.categories.map(category => category.id));

  for (const transaction of transactions) {
    transaction.payee = choosePayee(transaction.merchant, options.payees);
    const rememberedCategory = database.getCategoryForPayee(transaction.payee);
    const sourceCategoryMatches = transaction.sourceCategory
      ? options.categories.filter(
        category => normalizeLookupText(category.name) === normalizeLookupText(transaction.sourceCategory ?? ''),
      )
      : [];
    transaction.categoryId = rememberedCategory && validCategoryIds.has(rememberedCategory)
      ? rememberedCategory
      : sourceCategoryMatches.length === 1
        ? sourceCategoryMatches[0].id
        : undefined;
    const id = crypto.randomUUID();
    const match = findRecentYnabMatch(transaction, ynabTransactions);
    const stored: StoredRow = {
      id,
      transaction,
      ynabMatch: match
        ? { date: match.date, payee: match.payee_name }
        : undefined,
    };
    rows.set(id, stored);
  }
  sessions.set(sessionId, { rows });

  res.json({
    sessionId,
    rows: [...rows.values()].map(({ id, transaction, ynabMatch }) => ({
      id,
      date: transaction.date.toISOString().slice(0, 10),
      amountMinor: transaction.amountMinor,
      memo: transaction.memo ?? '',
      merchant: transaction.merchant,
      payee: transaction.payee,
      categoryId: transaction.categoryId ?? '',
      source: transaction.source,
      processedOn: transaction.processedOn ?? '',
      isProcessed: transaction.source === 'bank' || Boolean(transaction.transactionDate),
      ynabMatch,
    })),
    payees: options.payees,
    categories: options.categories,
  });
});

app.post('/api/sessions/:sessionId/stage', async (req: Request, res: Response) => {
  const sessionId = getRouteParam(req.params.sessionId);
  const session = sessions.get(sessionId);
  if (!session) {
    res.status(404).json({ error: 'This import session has expired. Paste the CSV again.' });
    return;
  }

  const edits: unknown = req.body?.rows;
  if (!Array.isArray(edits) || edits.length !== session.rows.size) {
    res.status(400).json({ error: 'Review every transaction row before submitting.' });
    return;
  }

  const options = await getYnabOptions();
  const validCategoryIds = new Set(options.categories.map(category => category.id));
  const seenIds = new Set<string>();
  const transactions: NormalizedTransaction[] = [];

  for (const edit of edits as EditedRow[]) {
    if (
      !edit ||
      typeof edit.id !== 'string' ||
      typeof edit.payee !== 'string' ||
      typeof edit.categoryId !== 'string' ||
      seenIds.has(edit.id)
    ) {
      res.status(400).json({ error: 'Invalid or repeated transaction row in review.' });
      return;
    }

    const stored = session.rows.get(edit.id);
    if (!stored) {
      res.status(400).json({ error: 'A reviewed transaction does not belong to this import.' });
      return;
    }

    const payee = edit.payee.trim();
    if (!payee || payee.length > 100) {
      res.status(400).json({ error: 'Payee must contain 1–100 characters.' });
      return;
    }
    if (edit.categoryId && !validCategoryIds.has(edit.categoryId)) {
      res.status(400).json({ error: `Unknown YNAB category for "${payee}".` });
      return;
    }
    seenIds.add(edit.id);

    const transaction = {
      ...stored.transaction,
      payee,
      categoryId: edit.categoryId || undefined,
    };
    if (transaction.source === 'credit_card' && !transaction.transactionDate) continue;
    transactions.push(transaction);
  }

  if (seenIds.size !== session.rows.size) {
    res.status(400).json({ error: 'Review every transaction row before submitting.' });
    return;
  }

  const stageId = crypto.randomUUID();
  const payload = ynab.buildPayload(transactions);
  stagedImports.set(stageId, { transactions, payload, sending: false });
  sessions.delete(sessionId);
  res.json({
    stageId,
    payload,
    included: transactions.length,
    excludedUnprocessed: session.rows.size - transactions.length,
  });
});

app.post('/api/stages/:stageId/send', async (req: Request, res: Response) => {
  const stageId = getRouteParam(req.params.stageId);
  const stage = stagedImports.get(stageId);
  if (!stage) {
    res.status(404).json({ error: 'This payload is no longer available. Review the CSV again.' });
    return;
  }
  if (stage.sending) {
    res.status(409).json({ error: 'This payload is already being sent.' });
    return;
  }
  if (stage.payload.length === 0) {
    res.status(400).json({ error: 'There are no eligible transactions to send.' });
    return;
  }

  stage.sending = true;
  try {
    const result = await ynab.sendPayload(stage.payload);
    try {
      database.recordSuccessfulMappings(stage.transactions);
    } catch (error) {
      stagedImports.delete(stageId);
      const message = error instanceof Error ? error.message : String(error);
      res.status(500).json({
        error: `YNAB accepted the payload, but local history could not be saved: ${message}. Do not resend this payload.`,
      });
      return;
    }
    stagedImports.delete(stageId);
    res.json({
      created: result.transaction_ids?.length ?? stage.transactions.length,
      message: 'Transactions sent to YNAB successfully.',
    });
  } finally {
    stage.sending = false;
  }
});

app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error('Web app request failed:', message);
  res.status(500).json({ error: message });
});

const server = app.listen(config.port, '127.0.0.1', () => {
  console.log(`Transaction review app available at http://127.0.0.1:${config.port}`);
});

function shutdown(): void {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
