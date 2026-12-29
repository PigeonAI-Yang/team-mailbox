import { afterAll, describe, expect, test } from 'bun:test';
import { createAccount, listCodeHistory, openDatabase } from '../src/db.ts';
import { fetchCodeForAccount } from '../src/proxy.ts';

let hits = 0;
const mockServer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    hits += 1;
    if (url.pathname === '/ok') {
      return Response.json({
        success: true,
        code: '246810',
        type: 'login',
        login_url: 'http://127.0.0.1/fake-login',
        email: 'fake-account@example.com',
        message: 'mock ok',
      });
    }
    return Response.json({ success: false, message: 'mock empty' });
  },
});

afterAll(() => {
  mockServer.stop(true);
});

describe('接码 API 本地代理', () => {
  test('GET 本机 mock API，标准化字段并保存历史', async () => {
    const db = openDatabase(':memory:');
    const account = createAccount(db, {
      email: 'fake-account@example.com',
      password: 'fake-password',
      apiUrl: `http://127.0.0.1:${mockServer.port}/ok`,
    });

    const before = hits;
    const result = await fetchCodeForAccount(db, account);
    expect(hits).toBe(before + 1);
    expect(result).toMatchObject({
      success: true,
      code: '246810',
      loginUrl: 'http://127.0.0.1/fake-login',
      type: 'login',
      message: 'mock ok',
      httpStatus: 200,
    });

    const history = listCodeHistory(db, account.id);
    expect(history).toHaveLength(1);
    expect(history[0]!.code).toBe('246810');
    expect(history[0]!.success).toBe(1);
    db.close();
  });

  test('失败响应也会记录历史，便于排查', async () => {
    const db = openDatabase(':memory:');
    const account = createAccount(db, {
      email: 'fake-empty@example.com',
      password: 'fake-password',
      apiUrl: `http://127.0.0.1:${mockServer.port}/empty`,
    });

    const result = await fetchCodeForAccount(db, account);
    expect(result.success).toBe(false);
    expect(result.message).toBe('mock empty');
    const history = listCodeHistory(db, account.id);
    expect(history).toHaveLength(1);
    expect(history[0]!.success).toBe(0);
    db.close();
  });

  test('没有接码链接时不会发起外部请求', async () => {
    const db = openDatabase(':memory:');
    const account = createAccount(db, {
      email: 'fake-outlook@example.com',
      password: 'fake-password',
    });
    const before = hits;
    const result = await fetchCodeForAccount(db, account);
    expect(result.success).toBe(false);
    expect(result.skipped).toBe(true);
    expect(hits).toBe(before);
    db.close();
  });
});
