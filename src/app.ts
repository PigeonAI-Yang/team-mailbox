import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from 'bun:sqlite';
import {
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  accountStats,
  createAccount,
  deleteAccount,
  exportAccounts,
  getAccount,
  importAccounts,
  listAccounts,
  listCodeHistory,
  openDatabase,
  updateAccount,
} from './db.ts';
import type { AccountCreateInput, AccountPatch, AccountStatus } from './db.ts';
import { isValidEmail } from './importer.ts';
import type { AccountType } from './importer.ts';
import { fetchCodeForAccount } from './proxy.ts';
import { getTotpNow } from './totp.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export interface App {
  fetch(request: Request): Promise<Response>;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS },
  });
}

function error(message: string, status = 400, extra: Record<string, unknown> = {}): Response {
  return json({ error: message, ...extra }, status);
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function normalizeTotpSecret(value: unknown): string {
  return String(value || '').replace(/[\s-]/g, '').toUpperCase();
}

function isAccountType(value: unknown): value is AccountType {
  return ACCOUNT_TYPES.some((type) => type === value);
}

function isAccountStatus(value: unknown): value is AccountStatus {
  return ACCOUNT_STATUSES.some((status) => status === value);
}

function sanitizeAccountPayload(body: unknown, options?: { partial?: false }): AccountCreateInput;
function sanitizeAccountPayload(body: unknown, options: { partial: true }): AccountPatch;
function sanitizeAccountPayload(body: unknown, { partial = false }: { partial?: boolean } = {}): AccountPatch {
  const input = asRecord(body);
  const output: AccountPatch = {};
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(input, key);

  if (!partial || has('email')) {
    const email = String(input.email || '').trim().toLowerCase();
    if (!isValidEmail(email)) throw new Error('邮箱格式无效');
    output.email = email;
  }

  if (!partial || has('password')) {
    const password = String(input.password || '').trim();
    if (!password) throw new Error('密码不能为空');
    output.password = password;
  }

  if (!partial || has('totpSecret')) {
    const totpSecret = normalizeTotpSecret(input.totpSecret ?? input.totp_secret);
    if (totpSecret && !/^[A-Z2-7]+={0,6}$/.test(totpSecret)) throw new Error('TOTP 密钥应为 Base32 字符');
    output.totpSecret = totpSecret;
  }

  if (!partial || has('apiUrl')) {
    const apiUrl = String(input.apiUrl ?? input.api_url ?? '').trim();
    if (apiUrl) {
      let parsed: URL;
      try {
        parsed = new URL(apiUrl);
      } catch {
        throw new Error('接码 API 链接不是有效 URL');
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('接码 API 链接仅支持 http/https');
    }
    output.apiUrl = apiUrl;
  }

  if (has('type')) {
    if (!isAccountType(input.type)) throw new Error('账号类型无效');
    output.type = input.type;
  }

  if (has('status')) {
    if (!isAccountStatus(input.status)) throw new Error('账号状态无效');
    output.status = input.status;
  }

  if (has('notes')) {
    const notes = String(input.notes || '').trim();
    if (notes.length > 2000) throw new Error('备注不能超过 2000 字');
    output.notes = notes;
  }

  return output;
}

async function serveStatic(pathname: string): Promise<Response> {
  const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  if (!/^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(requested)) return error('Not found', 404);
  if (requested.split('/').some((segment) => segment === '..')) return error('Not found', 404);
  const filePath = path.resolve(PUBLIC_DIR, requested);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return error('Not found', 404);

  try {
    const content = await readFile(filePath);
    return new Response(content, {
      headers: {
        'content-type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
        'cache-control': 'no-store',
        ...SECURITY_HEADERS,
      },
    });
  } catch {
    return error('Not found', 404);
  }
}

function parseId(value: string | undefined): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function createApp({ db }: { db: Database }): App {
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const method = request.method.toUpperCase();

      try {
        if (!pathname.startsWith('/api/')) {
          if (method !== 'GET' && method !== 'HEAD') return error('Method not allowed', 405);
          return serveStatic(pathname);
        }

        if (pathname === '/api/accounts' && method === 'GET') {
          return json({
            accounts: listAccounts(db, {
              q: url.searchParams.get('q')?.trim() || '',
              status: url.searchParams.get('status') || '',
              type: url.searchParams.get('type') || '',
            }),
            stats: accountStats(db),
          });
        }

        if (pathname === '/api/accounts' && method === 'POST') {
          const payload = sanitizeAccountPayload(await readJson(request));
          const account = createAccount(db, payload);
          return json({ account }, 201);
        }

        if (pathname === '/api/import' && method === 'POST') {
          const body = asRecord(await readJson(request));
          if (typeof body.text !== 'string') return error('缺少导入文本');
          return json(importAccounts(db, body.text));
        }

        if (pathname === '/api/export' && method === 'GET') {
          return new Response(exportAccounts(db), {
            headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS },
          });
        }

        const accountAction = pathname.match(/^\/api\/accounts\/(\d+)(?:\/(totp|fetch-code|history))?$/);
        if (!accountAction) return error('Not found', 404);

        const id = parseId(accountAction[1]);
        const action = accountAction[2] || '';
        if (!id) return error('账号 ID 无效', 400);
        const account = getAccount(db, id);
        if (!account) return error('账号不存在', 404);

        if (!action && method === 'GET') {
          return json({ account, history: listCodeHistory(db, id) });
        }

        if (!action && method === 'PUT') {
          const payload = sanitizeAccountPayload(await readJson(request), { partial: true });
          const updated = updateAccount(db, id, payload);
          return json({ account: updated });
        }

        if (!action && method === 'DELETE') {
          deleteAccount(db, id);
          return json({ ok: true });
        }

        if (action === 'totp' && method === 'GET') {
          if (!account.totp_secret) return error('该账号没有配置 TOTP 密钥', 400);
          return json(getTotpNow(account.totp_secret));
        }

        if (action === 'fetch-code' && method === 'POST') {
          if (!account.api_url) return error('该账号没有配置接码 API 链接', 400);
          return json(await fetchCodeForAccount(db, account));
        }

        if (action === 'history' && method === 'GET') {
          return json({ history: listCodeHistory(db, id) });
        }

        return error('Method not allowed', 405);
      } catch (caught) {
        if (caught instanceof Error) return error(caught.message, 400);
        return error('服务器内部错误', 500);
      }
    },
  };
}

interface StartServerOptions {
  port?: number;
  hostname?: string;
  dbPath?: string;
}

export function startServer({ port = 8788, hostname = '127.0.0.1', dbPath = path.resolve(__dirname, '..', 'data', 'team-mailbox.sqlite') }: StartServerOptions = {}): Bun.Server<undefined> {
  const db = openDatabase(dbPath);
  const app = createApp({ db });
  return Bun.serve({ hostname, port, fetch: app.fetch });
}
