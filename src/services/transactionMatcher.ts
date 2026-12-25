import { NormalizedTransaction, YnabRecentTransaction } from '../types';

const millisecondsPerDay = 24 * 60 * 60 * 1000;

export function findRecentYnabMatch(
  transaction: NormalizedTransaction,
  ynabTransactions: YnabRecentTransaction[],
  dayWindow = 3,
): YnabRecentTransaction | undefined {
  const transactionDate = transaction.date.getTime();
  let bestMatch: YnabRecentTransaction | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const ynabTransaction of ynabTransactions) {
    if (
      ynabTransaction.deleted ||
      ynabTransaction.account_id !== transaction.accountId ||
      ynabTransaction.amount !== transaction.amountMinor * 10
    ) {
      continue;
    }

    const ynabDate = Date.parse(`${ynabTransaction.date}T00:00:00.000Z`);
    const distance = Math.abs(ynabDate - transactionDate);
    if (Number.isFinite(ynabDate) && distance <= dayWindow * millisecondsPerDay && distance < bestDistance) {
      bestMatch = ynabTransaction;
      bestDistance = distance;
    }
  }

  return bestMatch;
}
