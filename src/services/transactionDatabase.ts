import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { NormalizedTransaction } from '../types';
import { normalizeLookupText } from '../utils/utils';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class TransactionDatabase {
  private readonly db: Database.Database;

  constructor(
    databasePath = path.join(process.cwd(), 'data', 'transactions.sqlite'),
    private readonly dataDirectory = path.join(process.cwd(), 'data'),
  ) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new Database(databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS duplicate_history (
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        memo TEXT NOT NULL,
        payee TEXT NOT NULL,
        normalized_memo TEXT NOT NULL,
        normalized_payee TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (date, amount_minor, normalized_memo, normalized_payee)
      );
      CREATE TABLE IF NOT EXISTS merchant_aliases (
        normalized_merchant TEXT PRIMARY KEY,
        payee TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS keyword_aliases (
        normalized_keyword TEXT PRIMARY KEY,
        payee TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payee_categories (
        normalized_payee TEXT PRIMARY KEY,
        category_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS migrations (
        version INTEGER PRIMARY KEY
      );
    `);
    this.migrateLegacyMappings();
  }

  isDuplicate(transaction: NormalizedTransaction): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM duplicate_history
      WHERE date = ? AND amount_minor = ? AND normalized_memo = ? AND normalized_payee = ?
      LIMIT 1
    `).get(
      this.transactionDate(transaction),
      transaction.amountMinor,
      normalizeLookupText(transaction.memo ?? ''),
      normalizeLookupText(transaction.payee),
    ));
  }

  getPayeeForMerchant(merchant: string): string | undefined {
    const normalizedMerchant = normalizeLookupText(merchant);
    const direct = this.db.prepare(
      'SELECT payee FROM merchant_aliases WHERE normalized_merchant = ?',
    ).get(normalizedMerchant) as { payee: string } | undefined;
    if (direct) return direct.payee;

    const keywordRows = this.db.prepare(
      'SELECT normalized_keyword, payee FROM keyword_aliases',
    ).all() as Array<{ normalized_keyword: string; payee: string }>;
    const matches = new Set(
      keywordRows
        .filter(row => normalizedMerchant.includes(row.normalized_keyword))
        .map(row => row.payee),
    );
    return matches.size === 1 ? [...matches][0] : undefined;
  }

  getCategoryForPayee(payee: string): string | undefined {
    const row = this.db.prepare(
      'SELECT category_id FROM payee_categories WHERE normalized_payee = ?',
    ).get(normalizeLookupText(payee)) as { category_id: string } | undefined;
    return row?.category_id;
  }

  recordSuccessfulTransactions(transactions: NormalizedTransaction[]): void {
    const save = this.db.transaction((rows: NormalizedTransaction[]) => {
      const insertHistory = this.db.prepare(`
        INSERT OR IGNORE INTO duplicate_history
          (date, amount_minor, memo, payee, normalized_memo, normalized_payee)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const saveAlias = this.db.prepare(
        'INSERT OR REPLACE INTO merchant_aliases (normalized_merchant, payee) VALUES (?, ?)',
      );
      const saveCategory = this.db.prepare(
        'INSERT OR REPLACE INTO payee_categories (normalized_payee, category_id) VALUES (?, ?)',
      );

      for (const transaction of rows) {
        insertHistory.run(
          this.transactionDate(transaction),
          transaction.amountMinor,
          transaction.memo ?? '',
          transaction.payee,
          normalizeLookupText(transaction.memo ?? ''),
          normalizeLookupText(transaction.payee),
        );
        saveAlias.run(normalizeLookupText(transaction.merchant), transaction.payee);
        if (transaction.categoryId) {
          saveCategory.run(normalizeLookupText(transaction.payee), transaction.categoryId);
        }
      }
    });

    save(transactions);
  }

  close(): void {
    this.db.close();
  }

  private transactionDate(transaction: NormalizedTransaction): string {
    return transaction.date.toISOString().slice(0, 10);
  }

  private migrateLegacyMappings(): void {
    const migrated = this.db.prepare('SELECT 1 FROM migrations WHERE version = 1').get();
    if (migrated) return;

    const aliases = this.readJsonRecord('payee-aliases.json');
    const categories = this.readJsonRecord('payee-categories.json');
    const merchantAliases = this.readStringRecord(aliases?.merchantAliases, 'merchantAliases');
    const keywordAliases = this.readStringRecord(aliases?.keywordAliases, 'keywordAliases');
    const payeeCategories = this.readStringRecord(categories?.payeeCategories, 'payeeCategories');
    const migrate = this.db.transaction(() => {
      for (const [merchant, payee] of Object.entries(merchantAliases)) {
        this.db.prepare(
          'INSERT OR IGNORE INTO merchant_aliases (normalized_merchant, payee) VALUES (?, ?)',
        ).run(normalizeLookupText(merchant), payee);
      }
      for (const [keyword, payee] of Object.entries(keywordAliases)) {
        this.db.prepare(
          'INSERT OR IGNORE INTO keyword_aliases (normalized_keyword, payee) VALUES (?, ?)',
        ).run(normalizeLookupText(keyword), payee);
      }
      for (const [payee, categoryId] of Object.entries(payeeCategories)) {
        this.db.prepare(
          'INSERT OR IGNORE INTO payee_categories (normalized_payee, category_id) VALUES (?, ?)',
        ).run(normalizeLookupText(payee), categoryId);
      }
      this.db.prepare('INSERT INTO migrations (version) VALUES (1)').run();
    });
    migrate();
  }

  private readJsonRecord(fileName: string): Record<string, unknown> | undefined {
    const filePath = path.join(this.dataDirectory, fileName);
    if (!fs.existsSync(filePath)) return undefined;
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isRecord(parsed)) {
      throw new Error(`Invalid mapping file format: ${filePath}`);
    }
    return parsed;
  }

  private readStringRecord(value: unknown, field: string): Record<string, string> {
    if (value === undefined) return {};
    if (!isRecord(value)) {
      throw new Error(`Invalid ${field} mapping in the legacy JSON file`);
    }
    const result: Record<string, string> = {};
    for (const [key, item] of Object.entries(value)) {
      if (typeof item !== 'string') {
        throw new Error(`Invalid ${field} mapping values in the legacy JSON file`);
      }
      result[key] = item;
    }
    return result;
  }
}
