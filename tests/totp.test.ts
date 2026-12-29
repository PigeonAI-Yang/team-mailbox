import { describe, expect, test } from 'bun:test';
import { base32Decode, generateTotp, getTotpNow } from '../src/totp.ts';

const RFC_SECRET_ASCII = '12345678901234567890';
const RFC_SECRET_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP RFC 6238', () => {
  test('Base32 解码结果等于 RFC 测试密钥', () => {
    expect(base32Decode(RFC_SECRET_BASE32).toString('ascii')).toBe(RFC_SECRET_ASCII);
  });

  test('RFC 6238 SHA-1 标准测试向量（8 位）', () => {
    const vectors: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];

    for (const [timeSeconds, expected] of vectors) {
      expect(generateTotp(RFC_SECRET_BASE32, timeSeconds, 8, 30)).toBe(expected);
    }
  });

  test('默认输出 6 位，并对标准向量取低 6 位', () => {
    expect(generateTotp(RFC_SECRET_BASE32, 59)).toBe('287082');
    expect(generateTotp(RFC_SECRET_BASE32, 1111111109)).toBe('081804');
    expect(generateTotp(RFC_SECRET_BASE32, 1234567890)).toBe('005924');
  });

  test('倒计时与当前码结构正确', () => {
    const nowMs = 59_000;
    const result = getTotpNow(RFC_SECRET_BASE32, 6, 30, nowMs);
    expect(result.code).toBe('287082');
    expect(result.remaining).toBe(1);
    expect(result.period).toBe(30);
  });
});
