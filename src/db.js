import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { inferType, parseImportText } from './importer.js';

export const ACCOUNT_TYPES = ['icloud', 'outlook', 'other'];
export const ACCOUNT_STATUSES = ['normal', 'pending', 'limited', 'disabled'];
export const HISTORY_LIMIT = 20;

export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(db) {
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

function nowIso() {
  return new Date().toISOString();
}

export function decorateAccount(row) {
  if (!row) return null;
  return {
    ...row,
    hasTotp: Boolean(row.totp_secret),
    hasApi: Boolean(row.api_url),
  };
}

export function listAccounts(db, filters = {}) {
  const where = [];
  const params = [];
  if (filters.q) {
    where.push('(email LIKE ? OR notes LIKE ?)');
    const q = `%${filters.q}%`;
    params.push(q, q);
  }
  if (filters.status && ACCOUNT_STATUSES.includes(filters.status)) {
    where.push('status = ?');
    params.push(filters.status);
  }
  if (filters.type && ACCOUNT_TYPES.includes(filters.type)) {
    where.push('type = ?');
    params.push(filters.type);
  }

  const sql = `SELECT * FROM accounts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id ASC`;
  return db.query(sql).all(...params).map(decorateAccount);
}

export function getAccount(db, id) {
  return decorateAccount(db.query('SELECT * FROM accounts WHERE id = ?').get(Number(id)));
}

export function getAccountByEmail(db, email) {
  return decorateAccount(db.query('SELECT * FROM accounts WHERE email = ? COLLATE NOCASE').get(email));
}

export function createAccount(db, data) {
  const now = nowIso();
  const email = String(data.email).trim().toLowerCase();
  const result = db.prepare(`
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
  return getAccount(db, Number(result.lastInsertRowid));
}

const UPDATE_KEYS = {
  email: 'email',
  password: 'password',
  totpSecret: 'totp_secret',
  apiUrl: 'api_url',
  type: 'type',
  status: 'status',
  notes: 'notes',
};

export function updateAccount(db, id, data) {
  const assignments = [];
  const params = [];
  for (const [key, column] of Object.entries(UPDATE_KEYS)) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      assignments.push(`${column} = ?`);
      params.push(key === 'email' ? String(data[key]).trim().toLowerCase() : data[key]);
    }
  }
  if (!assignments.length) return getAccount(db, id);

  assignments.push('updated_at = ?');
  params.push(nowIso(), Number(id));
  db.prepare(`UPDATE accounts SET ${assignments.join(', ')} WHERE id = ?`).run(...params);
  return getAccount(db, id);
}

export function deleteAccount(db, id) {
  const result = db.prepare('DELETE FROM accounts WHERE id = ?').run(Number(id));
  return result.changes > 0;
}

export function importAccounts(db, text) {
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

export function exportAccounts(db) {
  return listAccounts(db)
    .map((account) => [account.email, account.password, account.totp_secret, account.api_url].join('----'))
    .join('\n');
}

export function addCodeHistory(db, accountId, result) {
  const now = nowIso();
  db.prepare(`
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

  db.prepare(`
    DELETE FROM code_history
    WHERE account_id = ?
      AND id NOT IN (
        SELECT id FROM code_history WHERE account_id = ? ORDER BY id DESC LIMIT ?
      )
  `).run(Number(accountId), Number(accountId), HISTORY_LIMIT);
}

export function listCodeHistory(db, accountId, limit = HISTORY_LIMIT) {
  return db.query(`
    SELECT id, account_id, success, code, login_url, type, message, created_at
    FROM code_history
    WHERE account_id = ?
    ORDER BY id DESC
    LIMIT ?
  `).all(Number(accountId), Number(limit));
}

export function accountStats(db) {
  const rows = db.query('SELECT status, COUNT(*) AS count FROM accounts GROUP BY status').all();
  const total = db.query('SELECT COUNT(*) AS count FROM accounts').get()?.count || 0;
  return { total, byStatus: Object.fromEntries(rows.map((row) => [row.status, row.count])) };
}
