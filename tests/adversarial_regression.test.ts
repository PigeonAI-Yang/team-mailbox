import { describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { createApp } from '../src/app.ts';
import {
  createAccount,
  deleteAccount,
  exportAccounts,
  getAccountByEmail,
  importAccounts,
  listAccounts,
  listCodeHistory,
  openDatabase,
} from '../src/db.ts';
import { isValidEmail, parseImportText } from '../src/importer.ts';
import { fetchCodeForAccount } from '../src/proxy.ts';
import type { FetchLike } from '../src/proxy.ts';

const JSON_HEADERS = { 'content-type': 'application/json' };

interface TestServer {
  db: Database;
  server: Bun.Server<undefined>;
  base: string;
}

function startTestServer(): TestServer {
  const db = openDatabase(':memory:');
  const app = createApp({ db });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  return { db, server, base: `http://127.0.0.1:${server.port}` };
}

async function errorBody(response: Response): Promise<{ error?: string }> {
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null ? body as { error?: string } : {};
}

function apiFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', '127.0.0.1:8788');
  return fetch(input, { ...init, headers });
}

describe('对抗验收产品回归 B1-B8', () => {
  test('B1 导出导入 round-trip 保留分隔符、换行、引号、逗号和首尾空白', () => {
    const source = openDatabase(':memory:');
    const target = openDatabase(':memory:');
    const fixtures = [
      {
        email: 'x----y@example.com',
        password: 'pa----ss',
        totpSecret: 'JBSWY3DPEHPK3PXP',
        apiUrl: 'http://127.0.0.1:9/a----b',
      },
      { email: 'newline@example.com', password: 'line1\nline2', totpSecret: '', apiUrl: '' },
      { email: 'quote@example.com', password: ' quote"comma,space ', totpSecret: '', apiUrl: '' },
    ];
    try {
      for (const fixture of fixtures) createAccount(source, fixture);
      const exported = exportAccounts(source);
      const summary = importAccounts(target, exported);
      expect(summary).toMatchObject({ added: 3, updated: 0, skipped: 0, parsed: 3 });
      for (const fixture of fixtures) {
        const roundTripped = getAccountByEmail(target, fixture.email);
        expect(roundTripped).toMatchObject({
          email: fixture.email,
          password: fixture.password,
          totp_secret: fixture.totpSecret,
          api_url: fixture.apiUrl,
        });
      }
    } finally {
      source.close();
      target.close();
    }
  });

  test('B2 带引号 CSV 优先按 CSV 解析，字段内的 ---- 不会错切', () => {
    const parsed = parseImportText('user@example.com,"pa----ss",JBSWY3DPEHPK3PXP,http://127.0.0.1:9/x');
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({
      email: 'user@example.com',
      password: 'pa----ss',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      apiUrl: 'http://127.0.0.1:9/x',
    });
    expect(parseImportText('"a,b"@example.com----pw').entries).toHaveLength(0);
    expect(isValidEmail('"a,b"@x.com')).toBe(false);
    expect(isValidEmail('a,b@x.com')).toBe(false);
    expect(isValidEmail('a\u0000b@x.com')).toBe(false);
  });

  test('B3 Host、Origin、Sec-Fetch-Site、Content-Type 与防点击劫持响应头生效', async () => {
    const { db, server, base } = startTestServer();
    try {
      const spoofedHost = await apiFetch(`${base}/api/accounts`, { headers: { host: 'evil.example' } });
      expect(spoofedHost.status).toBe(403);
      const wrongLoopbackPort = await apiFetch(`${base}/api/accounts`, { headers: { host: '127.0.0.1:9999' } });
      expect(wrongLoopbackPort.status).toBe(403);

      const evilOrigin = await apiFetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, origin: 'http://evil.example' },
        body: JSON.stringify({ email: 'csrf@example.com', password: 'pw' }),
      });
      expect(evilOrigin.status).toBe(403);

      const plainText = await apiFetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      });
      expect(plainText.status).toBe(415);

      const crossSite = await apiFetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
        body: '{}',
      });
      expect(crossSite.status).toBe(403);

      const sameOrigin = await apiFetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, origin: 'http://127.0.0.1:8788', 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ email: 'same-origin@example.com', password: 'pw' }),
      });
      expect(sameOrigin.status).toBe(201);

      const home = await apiFetch(`${base}/`);
      expect(home.headers.get('x-frame-options')).toBe('DENY');
      expect(home.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(home.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      server.stop(true);
      db.close();
    }
  });

  test('B4 fetch-code 完成前账号被删除时返回账号已删除且不写历史', async () => {
    const db = openDatabase(':memory:');
    try {
      const account = createAccount(db, {
        email: 'race@example.com',
        password: 'pw',
        apiUrl: 'http://127.0.0.1:9/slow',
      });
      const slowFetch: FetchLike = async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return Response.json({ success: true, code: '123456', message: 'late' });
      };
      const pending = fetchCodeForAccount(db, account, slowFetch);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(deleteAccount(db, account.id)).toBe(true);
      const result = await pending;
      expect(result).toMatchObject({ success: false, message: '账号已删除', skipped: true });
      expect(listCodeHistory(db, account.id)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  test('B5 重复邮箱 POST 与 PUT 返回业务错误，不暴露 SQLite 原文', async () => {
    const { db, server, base } = startTestServer();
    try {
      const payload = { email: 'dupe@example.com', password: 'pw' };
      const first = await apiFetch(`${base}/api/accounts`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) });
      expect(first.status).toBe(201);
      const second = await apiFetch(`${base}/api/accounts`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) });
      expect(second.status).toBe(400);
      expect((await errorBody(second)).error).toBe('该邮箱已存在');

      const other = await apiFetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: 'other@example.com', password: 'pw' }),
      });
      const otherBody: unknown = await other.json();
      const otherId = (otherBody as { account: { id: number } }).account.id;
      const duplicatePut = await apiFetch(`${base}/api/accounts/${otherId}`, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: 'dupe@example.com' }),
      });
      expect(duplicatePut.status).toBe(400);
      const duplicateError = (await errorBody(duplicatePut)).error || '';
      expect(duplicateError).toBe('该邮箱已存在');
      expect(duplicateError).not.toContain('UNIQUE constraint');
    } finally {
      server.stop(true);
      db.close();
    }
  });

  test('B6 搜索字面匹配 LIKE 通配符 % 和 _', () => {
    const db = openDatabase(':memory:');
    try {
      createAccount(db, { email: 'percent@example.com', password: 'pw', notes: '进度 100%' });
      createAccount(db, { email: 'under@example.com', password: 'pw', notes: 'snake_case' });
      createAccount(db, { email: 'plain@example.com', password: 'pw', notes: '普通备注' });
      expect(listAccounts(db, { q: '%' }).map((account) => account.email)).toEqual(['percent@example.com']);
      expect(listAccounts(db, { q: '_' }).map((account) => account.email)).toEqual(['under@example.com']);
    } finally {
      db.close();
    }
  });

  test('B7 导入复用 TOTP 与接码链接校验，坏行跳过且不入库', () => {
    const db = openDatabase(':memory:');
    try {
      const summary = importAccounts(db, 'bad@example.com----pw----not-base32!!----javascript:alert(1)\ngood@example.com----pw');
      expect(summary).toMatchObject({ added: 1, updated: 0, skipped: 1, parsed: 1 });
      expect(summary.skippedRows[0]!.reason).toBe('TOTP 密钥应为 Base32 字符');
      expect(getAccountByEmail(db, 'bad@example.com')).toBeNull();
      expect(getAccountByEmail(db, 'good@example.com')).not.toBeNull();

      const badUrl = importAccounts(db, 'badurl@example.com----pw--------javascript:alert(1)');
      expect(badUrl.skipped).toBe(1);
      expect(badUrl.skippedRows[0]!.reason).toBe('接码 API 链接仅支持 http/https');
      expect(getAccountByEmail(db, 'badurl@example.com')).toBeNull();
    } finally {
      db.close();
    }
  });

  test('B8 CR、U+2028、U+2029 都作为导入分行符', () => {
    const parsed = parseImportText('a@x.com----p1\rb@x.com----p2\u2028c@x.com----p3\u2029d@x.com----p4');
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.entries.map((entry) => [entry.email, entry.password])).toEqual([
      ['a@x.com', 'p1'],
      ['b@x.com', 'p2'],
      ['c@x.com', 'p3'],
      ['d@x.com', 'p4'],
    ]);
  });
});
