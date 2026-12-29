import { describe, expect, test } from 'bun:test';
import { createAccount, importAccounts, openDatabase } from '../src/db.ts';
import type { AccountRow } from '../src/db.ts';
import { inferType, parseImportText } from '../src/importer.ts';

describe('导入解析', () => {
  test('解析四段、两段、空行和首尾空白', () => {
    const text = `

  alpha@icloud.com----pass-a----JBSWY3DPEHPK3PXP----http://127.0.0.1/api
beta@outlook.com----pass-b
`;
    const parsed = parseImportText(text);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.entries[0]).toMatchObject({
      email: 'alpha@icloud.com',
      password: 'pass-a',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      apiUrl: 'http://127.0.0.1/api',
    });
    expect(parsed.entries[1]).toMatchObject({ email: 'beta@outlook.com', password: 'pass-b', totpSecret: '', apiUrl: '' });
  });

  test('兼容 CSV 和 Tab 分隔', () => {
    const parsed = parseImportText('csv@example.com,"pass,with,comma",JBSWY3DPEHPK3PXP,http://127.0.0.1/csv\n tab@example.com\tpass-tab\tJBSWY3DPEHPK3PXP\thttp://127.0.0.1/tab');
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]!.password).toBe('pass,with,comma');
    expect(parsed.entries[1]!.email).toBe('tab@example.com');
  });

  test('批内按邮箱去重，保留首次出现行', () => {
    const parsed = parseImportText('same@example.com----first\nsame@example.com----second');
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]!.password).toBe('first');
    expect(parsed.skipped).toHaveLength(1);
    expect(parsed.skipped[0]!.reason).toContain('重复');
  });

  test('无效邮箱、缺密码和字段数异常会跳过', () => {
    const parsed = parseImportText('not-an-email----pass\nmissing-pass@example.com----\na----b----c----d----e');
    expect(parsed.entries).toHaveLength(0);
    expect(parsed.skipped).toHaveLength(3);
  });

  test('按域名推断类型', () => {
    expect(inferType('x@icloud.com')).toBe('icloud');
    expect(inferType('x@outlook.com')).toBe('outlook');
    expect(inferType('x@gmail.com')).toBe('other');
  });
});

describe('导入入库', () => {
  test('新增、更新和跳过计数可预测，更新保留状态备注', () => {
    const db = openDatabase(':memory:');
    const first = importAccounts(db, 'one@icloud.com----old----JBSWY3DPEHPK3PXP----http://127.0.0.1/a\nbad-row');
    expect(first).toMatchObject({ added: 1, updated: 0, skipped: 1 });

    const account = createAccount(db, {
      email: 'manual@example.com',
      password: 'manual-pass',
      type: 'other',
      status: 'normal',
    });
    expect(account.email).toBe('manual@example.com');

    db.prepare('UPDATE accounts SET status = ?, notes = ? WHERE email = ?').run('pending', '保留这条备注', 'one@icloud.com');
    const second = importAccounts(db, 'one@icloud.com----new--------');
    expect(second).toMatchObject({ added: 0, updated: 1, skipped: 0 });

    const row = db.query<AccountRow, [string]>('SELECT * FROM accounts WHERE email = ?').get('one@icloud.com')!;
    expect(row.password).toBe('new');
    expect(row.totp_secret).toBe('');
    expect(row.api_url).toBe('');
    expect(row.status).toBe('pending');
    expect(row.notes).toBe('保留这条备注');
    db.close();
  });
});
