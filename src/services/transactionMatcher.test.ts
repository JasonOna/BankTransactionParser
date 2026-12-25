import { describe, expect, it } from 'vitest';
import { NormalizedTransaction, YnabRecentTransaction } from '../types';
import { findRecentYnabMatch } from './transactionMatcher';

function makeTransaction(overrides: Partial<NormalizedTransaction> = {}): NormalizedTransaction {
  return {
    date: new Date('2026-03-10T00:00:00.000Z'),
    merchant: 'Cafe Roma',
    payee: 'Cafe Roma',
    amountMinor: -1250,
    accountId: 'account',
    rawDescription: 'Cafe Roma',
    sourceRowNumber: 2,
    source: 'bank',
    importId: 'unused',
    ...overrides,
  };
}

function makeYnabTransaction(overrides: Partial<YnabRecentTransaction> = {}): YnabRecentTransaction {
  return {
    account_id: 'account',
    date: '2026-03-10',
    amount: -12500,
    payee_name: 'Cafe Roma',
    ...overrides,
  };
}

describe('findRecentYnabMatch', () => {
  it('matches the same account and exact amount within three days', () => {
    expect(findRecentYnabMatch(
      makeTransaction(),
      [makeYnabTransaction({ date: '2026-03-13' })],
    )).toEqual(makeYnabTransaction({ date: '2026-03-13' }));
  });

  it('does not match a different account, amount, deleted transaction, or date outside the window', () => {
    const transaction = makeTransaction();
    const noMatch = [
      makeYnabTransaction({ account_id: 'other-account' }),
      makeYnabTransaction({ amount: -12501 }),
      makeYnabTransaction({ deleted: true }),
      makeYnabTransaction({ date: '2026-03-14' }),
    ];

    expect(findRecentYnabMatch(transaction, noMatch)).toBeUndefined();
  });

  it('returns the closest match when several transactions qualify', () => {
    const closest = makeYnabTransaction({ date: '2026-03-11' });
    const further = makeYnabTransaction({ date: '2026-03-08' });

    expect(findRecentYnabMatch(makeTransaction(), [further, closest])).toBe(closest);
  });
});
