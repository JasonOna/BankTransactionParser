import crypto from 'crypto';
import { NormalizedTransaction } from '../types';

/**
 * Parse date string - adapt based on your bank's date format
 */
export function parseDate(dateStr: string): Date {
  const trimmed = dateStr.trim();

  const createDate = (year: number, monthIndex: number, day: number): Date => {
    const date = new Date(0);
    date.setUTCFullYear(year, monthIndex, day);
    date.setUTCHours(0, 0, 0, 0);
    if (
      Number.isNaN(date.getTime()) ||
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== monthIndex ||
      date.getUTCDate() !== day
    ) {
      throw new Error(`Invalid date format: ${dateStr}`);
    }
    return date;
  };

  const ddMmYyyyMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (ddMmYyyyMatch) {
    const [, day, month, year] = ddMmYyyyMatch;
    return createDate(Number(year), Number(month) - 1, Number(day));
  }

  const dayMonthYearMatch = trimmed.match(/^(\d{2})\s+([A-Za-z]{3})\s+(\d{2})$/);
  if (dayMonthYearMatch) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
      .indexOf(dayMonthYearMatch[2].toLowerCase());
    if (month < 0) {
      throw new Error('Invalid date format');
    }
    return createDate(2000 + Number(dayMonthYearMatch[3]), month, Number(dayMonthYearMatch[1]));
  }

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return createDate(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }

  const usDateMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usDateMatch) {
    return createDate(Number(usDateMatch[3]), Number(usDateMatch[1]) - 1, Number(usDateMatch[2]));
  }

  // Keep support for other date strings accepted by the existing imports.
  const date = new Date(trimmed);
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid date format: ${dateStr}`);
  }
  return createDate(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Parse amount string, handling currency symbols and spaces
 */
export function parseAmount(amountStr: string): number {
  const cleaned = amountStr
    .trim()
    .replace(/[$,\s]/g, '')
    .replace(/[()]/g, (match) => (match === '(' ? '-' : ''));

  const amount = parseFloat(cleaned);
  if (isNaN(amount)) {
    throw new Error(`Invalid amount format: ${amountStr}`);
  }
  return Math.round(Math.abs(amount) * 100) / 100;// Always return positive
}

export function parseMinorUnits(amountStr: string): number {
  const cleaned = amountStr.trim().replace(/[$,\s]/g, '');
  const match = cleaned.match(/^([+-]?)(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    throw new Error('Invalid monetary amount');
  }

  const sign = match[1] === '-' ? -1 : 1;
  const cents = (match[3] ?? '').padEnd(2, '0');
  return sign * (Number(match[2]) * 100 + Number(cents));
}

/**
 * Check if transaction is within the lookback window
 */
export function isWithinLookback(date: Date, daysBack?: number): boolean {
  if (!daysBack) return true;

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - daysBack);
  cutoff.setHours(0, 0, 0, 0);

  return date >= cutoff;
}

/**
 * Normalize merchant text for matching and alias lookups
 */
export function normalizeLookupText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate deterministic import ID for idempotency
 * Hash of date + amount + payee ensures same transaction = same ID
 */
export function generateImportId(transaction: Partial<NormalizedTransaction>): string {
  const key = [
    transaction.accountId ?? '',
    transaction.source ?? '',
    transaction.date?.toISOString().slice(0, 10) ?? '',
    transaction.transactionDate?.toISOString().slice(0, 10) ?? '',
    transaction.amountMinor ?? '',
    normalizeLookupText(transaction.merchant ?? transaction.payee ?? ''),
    transaction.transactionType ?? '',
    transaction.balanceBefore ?? '',
    transaction.balanceAfter ?? '',
  ].join('|');
  const refresh = key;
  return crypto.createHash('sha256').update(refresh).digest('hex').substring(0, 16);
}

/**
 * Sanitize payee name - remove extra whitespace, trim
 */
export function sanitizePayee(payee: string): string {
  return payee
    .trim()
    .replace(/\s+/g, ' ') // Collapse multiple spaces
    .substring(0, 100); // YNAB payee length limit
}

/**
 * Sanitize memo - remove extra whitespace, trim
 */
export function sanitizeMemo(memo?: string): string | undefined {
  if (!memo) return undefined;
  const cleaned = memo
    .trim()
    .replace(/\s+/g, ' ')
    .substring(0, 500); // Reasonable memo limit
  return cleaned || undefined;
}
