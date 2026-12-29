import type { Database } from 'bun:sqlite';
import { addCodeHistory } from './db.ts';
import type { Account, CodeHistoryInput } from './db.ts';

export interface FetchCodeResult extends CodeHistoryInput {
  code: string;
  loginUrl: string;
  type: string;
  message: string;
  skipped?: boolean;
  httpStatus?: number;
  email?: string;
}

function normalizeText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value);
}

function truncate(text: unknown, length = 240): string {
  const value = String(text || '');
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

export async function fetchCodeForAccount(
  db: Database,
  account: Pick<Account, 'id' | 'api_url'> | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchCodeResult> {
  if (!account?.api_url) {
    return { success: false, code: '', loginUrl: '', type: '', message: '该账号没有配置接码 API 链接', skipped: true };
  }

  const accountId = account.id;
  const finish = (result: FetchCodeResult): FetchCodeResult => {
    addCodeHistory(db, accountId, result);
    return result;
  };

  let url: URL;
  try {
    url = new URL(account.api_url);
  } catch {
    return finish({ success: false, code: '', loginUrl: '', type: '', message: '接码 API 链接不是有效 URL' });
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return finish({ success: false, code: '', loginUrl: '', type: '', message: '接码 API 链接仅支持 http/https' });
  }

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    });
    const bodyText = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(bodyText);
    } catch {
      data = { success: false, message: `对方未返回 JSON：${truncate(bodyText)}` };
    }
    const fields = asRecord(data);

    const result: FetchCodeResult = {
      success: response.ok && fields.success === true,
      code: normalizeText(fields.code),
      loginUrl: normalizeText(fields.login_url),
      type: normalizeText(fields.type),
      message: normalizeText(fields.message) || (response.ok ? '' : `HTTP ${response.status}`),
      httpStatus: response.status,
      email: normalizeText(fields.email),
    };
    return finish(result);
  } catch (error) {
    const thrownMessage = (typeof error === 'object' && error !== null) || typeof error === 'function'
      ? (error as { message?: unknown }).message
      : undefined;
    return finish({
      success: false,
      code: '',
      loginUrl: '',
      type: '',
      message: `请求失败：${thrownMessage || error}`,
    });
  }
}
