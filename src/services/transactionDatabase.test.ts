import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NormalizedTransaction } from '../types';
import { TransactionDatabase } from './transactionDatabase';

const databases: TransactionDatabase[] = [];
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeTransaction(overrides: Partial<NormalizedTransaction> = {}): NormalizedTransaction {
  return {
    date: new Date('2026-03-10T00:00:00.000Z'),
    merchant: 'Cafe Roma',
    payee: 'Cafe Roma',
    amountMinor: -1250,
    accountId: 'account',
    rawDescription: 'Cafe Roma',
    memo: 'Lunch',
    sourceRowNumber: 2,
    source: 'bank',
    importId: 'unused',
    ...overrides,
  };
}

function createDatabase(): TransactionDatabase {
  const database = new TransactionDatabase(':memory:', '/directory/that/does/not/exist');
  databases.push(database);
  return database;
}

describe('TransactionDatabase', () => {
  it('matches the all-time key using date, amount, memo, and payee', () => {
    const database = createDatabase();
    const original = makeTransaction();

    expect(database.isDuplicate(original)).toBe(false);
    database.recordSuccessfulTransactions([original]);
    expect(database.isDuplicate(makeTransaction({
      payee: 'CAFE-ROMA',
      memo: ' lunch ',
    }))).toBe(true);

    expect(database.isDuplicate(makeTransaction({ amountMinor: -1251 }))).toBe(false);
    expect(database.isDuplicate(makeTransaction({ memo: 'Dinner' }))).toBe(false);
    expect(database.isDuplicate(makeTransaction({ date: new Date('2026-03-11T00:00:00.000Z') }))).toBe(false);
    expect(database.isDuplicate(makeTransaction({ payee: 'Cafe Rosso' }))).toBe(false);
  });

  it('remembers payee and category edits after successful sends', () => {
    const database = createDatabase();
    database.recordSuccessfulTransactions([
      makeTransaction({ payee: 'Cafe Roma', categoryId: 'category-id' }),
    ]);

    expect(database.getPayeeForMerchant('CAFE ROMA')).toBe('Cafe Roma');
    expect(database.getCategoryForPayee('cafe-roma')).toBe('category-id');
  });

  it('migrates existing JSON mappings into SQLite', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'transaction-mappings-'));
    temporaryDirectories.push(directory);
    fs.writeFileSync(
      path.join(directory, 'payee-aliases.json'),
      JSON.stringify({
        merchantAliases: { 'corner cafe': 'Cafe Roma' },
        keywordAliases: { 'coffee shop': 'Cafe Roma' },
      }),
    );
    fs.writeFileSync(
      path.join(directory, 'payee-categories.json'),
      JSON.stringify({ payeeCategories: { 'cafe roma': 'category-id' } }),
    );
    const database = new TransactionDatabase(path.join(directory, 'transactions.sqlite'), directory);
    databases.push(database);

    expect(database.getPayeeForMerchant('Corner Cafe')).toBe('Cafe Roma');
    expect(database.getPayeeForMerchant('Main Coffee Shop')).toBe('Cafe Roma');
    expect(database.getCategoryForPayee('Cafe Roma')).toBe('category-id');
  });
});
