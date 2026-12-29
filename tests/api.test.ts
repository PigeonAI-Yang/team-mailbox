import { afterAll, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { createApp } from '../src/app.ts';
import { openDatabase } from '../src/db.ts';

interface AccountSummary {
  id: number;
  email: string;
  type: string;
  status: string;
  hasApi: boolean;
}

interface ImportBody {
  added: number;
  updated: number;
  skipped: number;
}

interface AccountListBody {
  accounts: AccountSummary[];
}

interface TotpBody {
  code: string;
  remaining: number;
}

interface FetchCodeBody {
  success: boolean;
  code: string;
  type: string;
  loginUrl: string;
  message: string;
}

interface AccountDetailBody {
  history: Array<{ code: string }>;
}

interface AccountBody {
  account: AccountSummary;
}

interface TestAppContext {
  db: Database;
  server: Bun.Server<undefined>;
  base: string;
}

async function readJson<T>(response: Response): Promise<T> {
  const body: unknown = await response.json();
  return body as T;
}

function apiFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', '127.0.0.1:8788');
  return fetch(input, { ...init, headers });
}

const mockSmsServer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch() {
    return Response.json({
      success: true,
      code: '135790',
      type: 'verify',
      login_url: 'http://127.0.0.1/mock-login',
      email: 'api-fake@icloud.com',
      message: 'mock success',
    });
  },
});

afterAll(() => {
  mockSmsServer.stop(true);
});

function startTestApp(): TestAppContext {
  const db = openDatabase(':memory:');
  const app = createApp({ db });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  return { db, server, base: `http://127.0.0.1:${server.port}` };
}

describe('HTTP API 集成流程', () => {
  test('首页返回 200，导入 → 列表 → mock 查验证码 → 导出', async () => {
    const { db, server, base } = startTestApp();
    try {
      const home = await apiFetch(`${base}/`);
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('团队邮箱管家');

      const importText = [
        `api-fake@icloud.com----fake-pass----JBSWY3DPEHPK3PXP----http://127.0.0.1:${mockSmsServer.port}/code`,
        'outlook-fake@outlook.com----fake-outlook-pass',
      ].join('\n');
      const importResponse = await apiFetch(`${base}/api/import`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: importText }),
      });
      expect(importResponse.status).toBe(200);
      expect(await readJson<ImportBody>(importResponse)).toMatchObject({ added: 2, updated: 0, skipped: 0 });

      const listResponse = await apiFetch(`${base}/api/accounts`);
      const list = await readJson<AccountListBody>(listResponse);
      expect(list.accounts).toHaveLength(2);
      const apiAccount = list.accounts.find((item) => item.email === 'api-fake@icloud.com')!;
      const outlookAccount = list.accounts.find((item) => item.email === 'outlook-fake@outlook.com')!;
      expect(apiAccount.type).toBe('icloud');
      expect(outlookAccount.type).toBe('outlook');
      expect(apiAccount.hasApi).toBe(true);
      expect(outlookAccount.hasApi).toBe(false);

      const totpResponse = await apiFetch(`${base}/api/accounts/${apiAccount.id}/totp`);
      expect(totpResponse.status).toBe(200);
      const totp = await readJson<TotpBody>(totpResponse);
      expect(totp.code).toMatch(/^\d{6}$/);
      expect(totp.remaining).toBeGreaterThan(0);
      expect(totp.remaining).toBeLessThanOrEqual(30);

      const noApiResponse = await apiFetch(`${base}/api/accounts/${outlookAccount.id}/fetch-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(noApiResponse.status).toBe(400);

      const codeResponse = await apiFetch(`${base}/api/accounts/${apiAccount.id}/fetch-code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(codeResponse.status).toBe(200);
      expect(await readJson<FetchCodeBody>(codeResponse)).toMatchObject({
        success: true,
        code: '135790',
        type: 'verify',
        loginUrl: 'http://127.0.0.1/mock-login',
        message: 'mock success',
      });

      const detailResponse = await apiFetch(`${base}/api/accounts/${apiAccount.id}`);
      const detail = await readJson<AccountDetailBody>(detailResponse);
      expect(detail.history).toHaveLength(1);
      expect(detail.history[0]!.code).toBe('135790');

      const exportResponse = await apiFetch(`${base}/api/export`);
      const exported = await exportResponse.text();
      expect(exported).toContain(`api-fake@icloud.com----fake-pass----JBSWY3DPEHPK3PXP----http://127.0.0.1:${mockSmsServer.port}/code`);
      expect(exported).toContain('outlook-fake@outlook.com----fake-outlook-pass--------');
    } finally {
      server.stop(true);
      db.close();
    }
  });

  test('账号新增、编辑、筛选与删除', async () => {
    const { db, server, base } = startTestApp();
    try {
      const createdResponse = await apiFetch(`${base}/api/accounts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'manual-fake@example.com',
          password: 'fake-pass',
          type: 'other',
          status: 'pending',
          notes: '测试备注',
        }),
      });
      expect(createdResponse.status).toBe(201);
      const { account } = await readJson<AccountBody>(createdResponse);

      const updatedResponse = await apiFetch(`${base}/api/accounts/${account.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'limited', type: 'other', notes: '改后的备注' }),
      });
      expect(updatedResponse.status).toBe(200);
      expect((await readJson<AccountBody>(updatedResponse)).account.status).toBe('limited');

      const filtered = await apiFetch(`${base}/api/accounts?q=manual-fake&status=limited`);
      expect((await readJson<AccountListBody>(filtered)).accounts).toHaveLength(1);

      const deleteResponse = await apiFetch(`${base}/api/accounts/${account.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' } });
      expect(deleteResponse.status).toBe(200);
      expect((await apiFetch(`${base}/api/accounts`)).status).toBe(200);
    } finally {
      server.stop(true);
      db.close();
    }
  });
});
