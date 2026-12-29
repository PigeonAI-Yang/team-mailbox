import type { Database, SQLQueryBindings } from 'bun:sqlite';

export const HISTORY_LIMIT = 20;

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

function nowIso(): string {
  return new Date().toISOString();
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
