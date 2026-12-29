import {
  hasUnsafeControlChars,
  isValidEmail,
  isValidTotpSecret,
  normalizeTotpSecret,
  validateApiUrl,
} from './account_validation.ts';
import type { AccountType } from './account_validation.ts';

export { isValidEmail } from './account_validation.ts';
export type { AccountType } from './account_validation.ts';

export interface ImportEntry {
  lineNumber: number;
  email: string;
  password: string;
  totpSecret: string;
  apiUrl: string;
}

export interface ImportSkippedRow {
  lineNumber: number;
  line: string;
  reason: string;
}

export interface ParseImportResult {
  entries: ImportEntry[];
  skipped: ImportSkippedRow[];
}

const ESCAPE_PREFIX = 'enc:';

export function inferType(email: string): AccountType {
  const domain = String(email).split('@')[1]?.toLowerCase() || '';
  if (['icloud.com', 'me.com', 'mac.com'].includes(domain)) return 'icloud';
  if (['outlook.com', 'hotmail.com', 'live.com', 'msn.com'].includes(domain)) return 'outlook';
  return 'other';
}

function needsExportEscaping(value: string): boolean {
  return value.startsWith(ESCAPE_PREFIX)
    || value !== value.trim()
    || /----|[",]/.test(value)
    || hasUnsafeControlChars(value)
    || value.includes(String.fromCharCode(0x2028))
    || value.includes(String.fromCharCode(0x2029));
}

export function encodeImportField(value: string): string {
  if (!needsExportEscaping(value)) return value;
  let encoded = ESCAPE_PREFIX;
  for (const byte of new TextEncoder().encode(value)) {
    const safe = (byte >= 48 && byte <= 57)
      || (byte >= 65 && byte <= 90)
      || (byte >= 97 && byte <= 122)
      || byte === 46
      || byte === 95
      || byte === 126;
    encoded += safe ? String.fromCharCode(byte) : `%${byte.toString(16).padStart(2, '0').toUpperCase()}`;
  }
  return encoded;
}

function decodeImportField(value: string): string | null {
  if (!value.startsWith(ESCAPE_PREFIX)) return value;
  const encoded = value.slice(ESCAPE_PREFIX.length);
  const bytes: number[] = [];
  for (let index = 0; index < encoded.length;) {
    const char = encoded[index]!;
    if (char === '%') {
      const hex = encoded.slice(index + 1, index + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return null;
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
    } else {
      if (!/^[A-Za-z0-9._~]$/.test(char)) return null;
      bytes.push(char.charCodeAt(0));
      index += 1;
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line.charAt(i);
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      out.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  out.push(current);
  return out;
}

function splitImportLine(line: string): { parts: string[]; dashFormat: boolean } {
  if (line.includes('\t')) return { parts: line.split('\t'), dashFormat: false };
  if (line.includes(',') || line.includes('"')) return { parts: parseCsvLine(line), dashFormat: false };
  if (line.includes('----')) return { parts: line.split('----'), dashFormat: true };
  return { parts: [line], dashFormat: true };
}

function decodeDashParts(parts: string[]): string[] | null {
  const decoded: string[] = [];
  for (const part of parts) {
    const outer = part.trim();
    const value = decodeImportField(outer);
    if (value === null) return null;
    decoded.push(outer.startsWith(ESCAPE_PREFIX) ? value : value.trim());
  }
  return decoded;
}

export function parseImportText(text: string): ParseImportResult {
  const entries: ImportEntry[] = [];
  const skipped: ImportSkippedRow[] = [];
  const seen = new Set<string>();
  const lines = String(text || '').split(/\r\n|\r|\n|\u2028|\u2029/);

  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (!line) return;

    const split = splitImportLine(line);
    if (split.parts.length < 2 || split.parts.length > 4) {
      skipped.push({ lineNumber, line, reason: '字段数量不是 2 到 4 段' });
      return;
    }
    const parts = split.dashFormat ? decodeDashParts(split.parts) : split.parts.map((part) => part.trim());
    if (!parts) {
      skipped.push({ lineNumber, line, reason: '转义字段无效' });
      return;
    }

    const [emailRaw, passwordRaw, totpRaw = '', apiUrlRaw = ''] = parts;
    const email = String(emailRaw || '').trim().toLowerCase();
    const password = String(passwordRaw || '');
    const totpSecret = normalizeTotpSecret(totpRaw);
    const apiUrl = String(apiUrlRaw || '').trim();

    if (!isValidEmail(email)) {
      skipped.push({ lineNumber, line, reason: '邮箱格式无效' });
      return;
    }
    if (!password) {
      skipped.push({ lineNumber, line, reason: '密码为空' });
      return;
    }
    if (hasUnsafeControlChars(password, { allowWhitespace: true })) {
      skipped.push({ lineNumber, line, reason: '密码包含非法控制字符' });
      return;
    }
    if (!isValidTotpSecret(totpSecret)) {
      skipped.push({ lineNumber, line, reason: 'TOTP 密钥应为 Base32 字符' });
      return;
    }
    const apiUrlError = validateApiUrl(apiUrl);
    if (apiUrlError) {
      skipped.push({ lineNumber, line, reason: apiUrlError });
      return;
    }
    if (seen.has(email)) {
      skipped.push({ lineNumber, line, reason: '本次导入内容中邮箱重复，保留首次出现行' });
      return;
    }

    seen.add(email);
    entries.push({ lineNumber, email, password, totpSecret, apiUrl });
  });

  return { entries, skipped };
}
