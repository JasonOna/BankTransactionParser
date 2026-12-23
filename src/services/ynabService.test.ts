import { describe, expect, it } from 'vitest';
import { NormalizedTransaction } from '../types';
import { YnabService } from './ynabService';

describe('YnabService payload preview', () => {
  it('builds the review payload without an import id', () => {
    const service = new YnabService('test-key', 'test-budget');
    const transaction: NormalizedTransaction = {
      date: new Date('2026-03-10T00:00:00.000Z'),
      merchant: 'Cafe Roma',
      payee: 'Cafe Roma',
      amountMinor: -1250,
      accountId: 'account-id',
      categoryId: 'category-id',
      rawDescription: 'Cafe Roma',
      memo: 'Lunch',
      sourceRowNumber: 2,
      source: 'bank',
      importId: 'legacy-id',
    };

    const [payload] = service.buildPayload([transaction]);

    expect(payload).toEqual({
      date: '2026-03-10',
      payee_name: 'Cafe Roma',
      memo: 'Lunch',
      category_id: 'category-id',
      transfer_account_id: undefined,
      amount: -12500,
      account_id: 'account-id',
      cleared: 'uncleared',
      approved: false,
    });
    expect(payload).not.toHaveProperty('import_id');
  });
});
