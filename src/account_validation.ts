export const ACCOUNT_TYPES = ['icloud', 'outlook', 'other'] as const;
export const ACCOUNT_STATUSES = ['normal', 'pending', 'limited', 'disabled'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export class BusinessError extends Error {}

export function isValidEmail(email: string): boolean {
  const value = String(email || '');
  for (const char of value) {
    const code = char.codePointAt(0) || 0;
    if (code < 32 || code === 0x7f) return false;
  }
  if (/[\s"',<>]/.test(value)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function normalizeTotpSecret(value: unknown): string {
  return String(value || '').replace(/[\s-]/g, '').toUpperCase();
}

export function isValidTotpSecret(value: string): boolean {
  return !value || /^[A-Z2-7]+={0,6}$/.test(value);
}

export function hasUnsafeControlChars(value: string, { allowWhitespace = false }: { allowWhitespace?: boolean } = {}): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) || 0;
    if (code === 0 || code === 0x7f) return true;
    if (code < 32 && !(allowWhitespace && [9, 10, 13].includes(code))) return true;
  }
  return false;
}

export function validateApiUrl(apiUrl: string): string | null {
  if (!apiUrl) return null;
  if (hasUnsafeControlChars(apiUrl)) return '接码 API 链接包含非法控制字符';
  let parsed: URL;
  try {
    parsed = new URL(apiUrl);
  } catch {
    return '接码 API 链接不是有效 URL';
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return '接码 API 链接仅支持 http/https';
  return null;
}

export function assertCleanText(value: string, label: string, options?: { allowWhitespace?: boolean }): void {
  if (hasUnsafeControlChars(value, options)) throw new BusinessError(`${label}包含非法控制字符`);
}
