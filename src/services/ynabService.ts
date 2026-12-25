import axios, { AxiosInstance } from 'axios';
import {
  NormalizedTransaction,
  SyncReport,
  YnabPayee,
  YnabRecentTransaction,
  YnabTransactionPayload,
} from '../types';
import { getLogger } from '../utils/logger';

/**
 * YNAB API Service
 * Handles all communication with YNAB API
 * Uses import_id for idempotency - same ID = duplicate protection
 */

export class YnabService {
  private client: AxiosInstance;
  private budgetId: string;
  private liveRun?: boolean;
  private logger = getLogger();
  private baseUrl = 'https://api.youneedabudget.com/v1';
  private accountNameToId = new Map<string, string>();

  constructor(apiKey: string, budgetId: string, liveRun?: boolean) {
    this.budgetId = budgetId;
    this.client = axios.create({
      baseURL: this.baseUrl,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 10000,
    });
    this.liveRun = liveRun
  }

  /**
   * Load the categories currently available in the YNAB budget
   */
  async getCategories(): Promise<Array<{ name: string; id: string }>> {
    const response = await this.client.get(`/budgets/${this.budgetId}/categories`);
    const groups = response.data.data.category_groups ?? [];

    return groups
      .flatMap((group: any) => group.categories ?? [])
      .filter((category: any) => !category.deleted)
      .map((category: any) => ({
        name: category.name,
        id: category.id,
      }));
  }

  /**
   * Load the payees currently available in the YNAB budget
   */
  async getPayees(): Promise<YnabPayee[]> {
    const response = await this.client.get(`/budgets/${this.budgetId}/payees`);
    return response.data.data.payees ?? [];
  }

  async getRecentTransactions(): Promise<YnabRecentTransaction[]> {
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - 30);
    const sinceDate = since.toISOString().slice(0, 10);
    const response = await this.client.get(`/budgets/${this.budgetId}/transactions`, {
      params: { since_date: sinceDate },
    });
    return (response.data.data.transactions ?? []).filter(
      (transaction: YnabRecentTransaction) => !transaction.deleted,
    );
  }

  buildPayload(transactions: NormalizedTransaction[]): YnabTransactionPayload[] {
    return transactions.map(txn => {
      const rawPayeeName = txn.payee.trim();
      const transferTargetName = this.extractTransferTarget(rawPayeeName);
      const transferAccountId = transferTargetName
        ? this.lookupTransferAccountId(transferTargetName)
        : undefined;
      const payeeName = transferTargetName ? transferTargetName : rawPayeeName;

      return {
        date: txn.date.toISOString().slice(0, 10),
        payee_name: transferAccountId ? undefined : (payeeName || undefined),
        memo: txn.memo,
        category_id: transferAccountId ? null : (txn.categoryId ?? null),
        transfer_account_id: transferAccountId,
        amount: txn.amountMinor * 10,
        account_id: txn.accountId,
        cleared: 'uncleared',
        approved: false,
      };
    });
  }

  async sendPayload(transactions: YnabTransactionPayload[]): Promise<{ transaction_ids?: string[] }> {
    const response = await this.client.post(
      `/budgets/${this.budgetId}/transactions`,
      { transactions }
    );
    return response.data.data;
  }

  /**
   * Import transactions to YNAB
   * Uses import_id for idempotency - prevents duplicate imports
   */
  async importTransactions(transactions: NormalizedTransaction[]): Promise<SyncReport> {
    const report: SyncReport = {
      totalProcessed: transactions.length,
      successful: 0,
      failed: 0,
      skipped: 0,
      errors: [],
    };

    if (transactions.length === 0) {
      this.logger.info('No transactions to import');
      return report;
    }

    // Convert to YNAB format
    const ynabTransactions = transactions.map(txn => {
      const rawPayeeName = txn.payee.trim();
      const transferTargetName = this.extractTransferTarget(rawPayeeName);
      const transferAccountId = transferTargetName
        ? this.lookupTransferAccountId(transferTargetName)
        : undefined;

      if (transferTargetName && !transferAccountId) {
        this.logger.warn(
          {
            payee: rawPayeeName,
            transferTarget: transferTargetName,
          },
          'Transfer-style payee could not be mapped to a YNAB account; importing as regular payee'
        );
      }

      const payeeName = transferTargetName ? transferTargetName : rawPayeeName;
      return {
        date: txn.date.toISOString().split('T')[0], // YYYY-MM-DD format
        payee_name: transferAccountId ? undefined : (payeeName || undefined),
        memo: txn.memo,
        category_id: transferAccountId ? null : (txn.categoryId ?? null),
        transfer_account_id: transferAccountId,
        amount: txn.amountMinor * 10, // Convert exact AUD cents to YNAB milliunits.
        import_id: txn.importId, // Critical for idempotency
        account_id: txn.accountId,
        cleared: 'uncleared' as const,
        approved: false,
      };
    });

    try {
      let responseData;
      if (this.liveRun) {
        const response = await this.client.post(
          `/budgets/${this.budgetId}/transactions`,
          { transactions: ynabTransactions }
        );
        responseData = response.data.data
      } else {
        this.logger.info({ count: ynabTransactions.length }, 'Dry run: transactions were not sent');
        responseData = {
          transaction_ids: [],
          duplicate_import_ids: []
        }
      }

      report.successful = responseData.transaction_ids?.length || 0;
      report.skipped = responseData.duplicate_import_ids?.length || 0;

      this.logger.info(
        { 
          successful: report.successful,
          skipped: report.skipped 
        },
        'Successfully imported transactions to YNAB'
      );

      return report;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        this.logger.error(
          {
            status: error.response?.status,
            message: error.message,
            ynabError: error.response?.data,
          },
          'YNAB API error'
        );

        // Handle specific YNAB errors
        if (error.response?.status === 409) {
          this.logger.info('Duplicate transactions detected - they were skipped by YNAB');
          report.skipped = transactions.length;
        } else {
          report.failed = transactions.length;
          report.errors = transactions.map(txn => ({
            transaction: txn,
            error: error.message,
          }));
        }
      } else {
        report.failed = transactions.length;
        report.errors = transactions.map(txn => ({
          transaction: txn,
          error: String(error),
        }));
      }
      return report;
    }
  }

  /**
   * Validate that budget and accounts exist
   */
  async validateSetup(accountIds: string[]): Promise<boolean> {
    try {
      // Check budget exists
      const budgetResponse = await this.client.get(`/budgets/${this.budgetId}`);
      this.logger.info(
        { budget: budgetResponse.data.data.budget.name },
        'Validated YNAB budget'
      );

      // Check accounts exist
      const accounts = budgetResponse.data.data.budget.accounts || [];
      this.accountNameToId = new Map(
        accounts.map((account: any) => [String(account.name).trim().toLowerCase(), account.id])
      );
      const foundAccountIds = new Set(accounts.map((a: any) => a.id));

      const missing = accountIds.filter(id => !foundAccountIds.has(id));
      if (missing.length > 0) {
        this.logger.error(
          { missingAccountIds: missing },
          'Some YNAB accounts were not found'
        );
        return false;
      }

      return true;
    } catch (error) {
      this.logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Failed to validate YNAB setup'
      );
      return false;
    }
  }

  private extractTransferTarget(payeeName: string): string | undefined {
    const match = payeeName.match(/^transfer\s*:\s*(.+)$/i);
    return match ? match[1].trim() : undefined;
  }

  private lookupTransferAccountId(accountName: string): string | undefined {
    const exact = this.accountNameToId.get(accountName.toLowerCase());
    if (exact) {
      return exact;
    }

    const normalizedTarget = accountName.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [name, id] of this.accountNameToId.entries()) {
      const normalizedName = name.replace(/[^a-z0-9]/g, '');
      if (normalizedName === normalizedTarget) {
        return id;
      }
    }

    return undefined;
  }
}
