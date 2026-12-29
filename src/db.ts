import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import type { SQLQueryBindings } from 'bun:sqlite';
import { inferType, parseImportText } from './importer.ts';
import type { AccountType } from './importer.ts';

export const ACCOUNT_TYPES: readonly AccountType[] = ['icloud', 'outlook', 'other'];
export const ACCOUNT_STATUSES = ['normal', 'pending', 'limited', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export const HISTORY_LIMIT = 20;

export interface AccountRow {
  id: number;
  email: string;
  password: string;
  totp_secret: string;
  api_url: string;
  type: AccountType;
  status: AccountStatus;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface Account extends AccountRow {
  hasTotp: boolean;
  hasApi: boolean;
}

export interface AccountCreateInput {
  email: string;
  password: string;
  totpSecret?: string;
  apiUrl?: string;
  type?: AccountType;
  status?: AccountStatus;
  notes?: string;
}

export type AccountPatch = Partial<AccountCreateInput>;

export interface AccountFilters {
  q?: string;
  status?: string;
  type?: string;
}

export interface ImportSummary {
  added: number;
  updated: number;
  skipped: number;
  skippedRows: Array<{ lineNumber: number; line: string; reason: string }>;
  parsed: number;
}

export interface CodeHistoryInput {
  success: boolean;
  code?: string;
  loginUrl?: string;
  type?: string;
  message?: string;
}

export interface CodeHistoryRow {
  id: number;
  account_id: number;
  success: number;
  code: string;
  login_url: string;
  type: string;
  message: string;
  created_at: string;
}

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password TEXT NOT NULL,
      totp_secret TEXT NOT NULL DEFAULT '',
      api_url TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'other' CHECK (type IN ('icloud', 'outlook', 'other')),
      status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'pending', 'limited', 'disabled')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS code_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      success INTEGER NOT NULL DEFAULT 0,
      code TEXT NOT NULL DEFAULT '',
      login_url TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_code_history_account_id ON code_history(account_id, id DESC);
  `);
}

function nowIso(): string {
  return new Date().toISOString();
}

export function decorateAccount(row: AccountRow): Account;
export function decorateAccount(row: null): null;
export function decorateAccount(row: AccountRow | null): Account | null;
export function decorateAccount(row: AccountRow | null): Account | null {
  if (!row) return null;
  return {
    ...row,
    hasTotp: Boolean(row.totp_secret),
    hasApi: Boolean(row.api_url),
  };
}

export function listAccounts(db: Database, filters: AccountFilters = {}): Account[] {
  const where: string[] = [];
  const params: SQLQueryBindings[] = [];
  if (filters.q) {
    where.push('(email LIKE ? OR notes LIKE ?)');
    const q = `%${filters.q}%`;
    params.push(q, q);
  }
  if (filters.status && (ACCOUNT_STATUSES as readonly string[]).includes(filters.status)) {
    where.push('status = ?');
    params.push(filters.status);
  }
  if (filters.type && (ACCOUNT_TYPES as readonly string[]).includes(filters.type)) {
    where.push('type = ?');
    params.push(filters.type);
  }

  const sql = `SELECT * FROM accounts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id ASC`;
  return db.query<AccountRow, SQLQueryBindings[]>(sql).all(...params).map((row) => decorateAccount(row));
}

function requireAccount(row: Account | null): Account {
  if (!row) throw new Error('账号不存在');
  return row;
}

export function getAccount(db: Database, id: number): Account | null {
  return decorateAccount(db.query<AccountRow, SQLQueryBindings[]>('SELECT * FROM accounts WHERE id = ?').get(Number(id)));
}

export function getAccountByEmail(db: Database, email: string): Account | null {
  return decorateAccount(db.query<AccountRow, SQLQueryBindings[]>('SELECT * FROM accounts WHERE email = ? COLLATE NOCASE').get(email));
}

export function createAccount(db: Database, data: AccountCreateInput): Account {
  const now = nowIso();
  const email = String(data.email).trim().toLowerCase();
  const result = db.prepare<unknown, SQLQueryBindings[]>(`
    INSERT INTO accounts (email, password, totp_secret, api_url, type, status, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    email,
    data.password,
    data.totpSecret || '',
    data.apiUrl || '',
    data.type || inferType(email),
    data.status || 'normal',
    data.notes || '',
    now,
    now,
  );
  return requireAccount(getAccount(db, Number(result.lastInsertRowid)));
}

const UPDATE_KEYS = {
  email: 'email',
  password: 'password',
  totpSecret: 'totp_secret',
  apiUrl: 'api_url',
  type: 'type',
  status: 'status',
  notes: 'notes',
} as const;

type UpdateKey = keyof typeof UPDATE_KEYS;

export function updateAccount(db: Database, id: number, data: AccountPatch): Account | null {
  const assignments: string[] = [];
  const params: SQLQueryBindings[] = [];
  for (const [key, column] of Object.entries(UPDATE_KEYS) as Array<[UpdateKey, string]>) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      assignments.push(`${column} = ?`);
      const value = data[key] as string;
      params.push(key === 'email' ? String(value).trim().toLowerCase() : value);
    }
  }
  if (!assignments.length) return getAccount(db, id);

  assignments.push('updated_at = ?');
  params.push(nowIso(), Number(id));
  db.prepare<unknown, SQLQueryBindings[]>(`UPDATE accounts SET ${assignments.join(', ')} WHERE id = ?`).run(...params);
  return getAccount(db, id);
}

export function deleteAccount(db: Database, id: number): boolean {
  const result = db.prepare<unknown, SQLQueryBindings[]>('DELETE FROM accounts WHERE id = ?').run(Number(id));
  return result.changes > 0;
}

export function importAccounts(db: Database, text: string): ImportSummary {
  const parsed = parseImportText(text);
  let added = 0;
  let updated = 0;

  db.exec('BEGIN');
  try {
    for (const entry of parsed.entries) {
      const existing = getAccountByEmail(db, entry.email);
      if (existing) {
        updateAccount(db, existing.id, {
          password: entry.password,
          totpSecret: entry.totpSecret,
          apiUrl: entry.apiUrl,
        });
        updated += 1;
      } else {
        createAccount(db, entry);
        added += 1;
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return {
    added,
    updated,
    skipped: parsed.skipped.length,
    skippedRows: parsed.skipped,
    parsed: parsed.entries.length,
  };
}

export function exportAccounts(db: Database): string {
  return listAccounts(db)
    .map((account) => [account.email, account.password, account.totp_secret, account.api_url].join('----'))
    .join('\n');
}

export function addCodeHistory(db: Database, accountId: number, result: CodeHistoryInput): void {
  const now = nowIso();
  db.prepare<unknown, SQLQueryBindings[]>(`
    INSERT INTO code_history (account_id, success, code, login_url, type, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    Number(accountId),
    result.success ? 1 : 0,
    result.code || '',
    result.loginUrl || '',
    result.type || '',
    result.message || '',
    now,
  );

  db.prepare<unknown, SQLQueryBindings[]>(`
    DELETE FROM code_history
    WHERE account_id = ?
      AND id NOT IN (
        SELECT id FROM code_history WHERE account_id = ? ORDER BY id DESC LIMIT ?
      )
  `).run(Number(accountId), Number(accountId), HISTORY_LIMIT);
}

export function listCodeHistory(db: Database, accountId: number, limit = HISTORY_LIMIT): CodeHistoryRow[] {
  return db.query<CodeHistoryRow, SQLQueryBindings[]>(`
    SELECT id, account_id, success, code, login_url, type, message, created_at
    FROM code_history
    WHERE account_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(Number(accountId), Number(limit));
}

export function accountStats(db: Database): { total: number; byStatus: Partial<Record<AccountStatus, number>> } {
  const rows = db.query<{ status: AccountStatus; count: number }, SQLQueryBindings[]>('SELECT status, COUNT(*) AS count FROM accounts GROUP BY status').all();
  const totalRow = db.query<{ count: number }, SQLQueryBindings[]>('SELECT COUNT(*) AS count FROM accounts').get();
  const byStatus: Partial<Record<AccountStatus, number>> = {};
  for (const row of rows) byStatus[row.status] = row.count;
  return { total: totalRow?.count || 0, byStatus };
}
