export type AccountType = 'icloud' | 'outlook' | 'other';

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

export function inferType(email: string): AccountType {
  const domain = String(email).split('@')[1]?.toLowerCase() || '';
  if (['icloud.com', 'me.com', 'mac.com'].includes(domain)) return 'icloud';
  if (['outlook.com', 'hotmail.com', 'live.com', 'msn.com'].includes(domain)) return 'outlook';
  return 'other';
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''));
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

function splitImportLine(line: string): string[] {
  if (line.includes('----')) return line.split('----');
  if (line.includes('\t')) return line.split('\t');
  if (line.includes(',')) return parseCsvLine(line);
  return [line];
}

export function parseImportText(text: string): ParseImportResult {
  const entries: ImportEntry[] = [];
  const skipped: ImportSkippedRow[] = [];
  const seen = new Set<string>();
  const lines = String(text || '').split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (!line) return;

    const parts = splitImportLine(line).map((part) => part.trim());
    if (parts.length < 2 || parts.length > 4) {
      skipped.push({ lineNumber, line, reason: '字段数量不是 2 到 4 段' });
      return;
    }

    const [emailRaw, passwordRaw, totpRaw = '', apiUrlRaw = ''] = parts;
    const email = String(emailRaw || '').trim().toLowerCase();
    const password = String(passwordRaw || '').trim();
    const totpSecret = String(totpRaw || '').trim().replace(/\s+/g, '').toUpperCase();
    const apiUrl = String(apiUrlRaw || '').trim();

    if (!isValidEmail(email)) {
      skipped.push({ lineNumber, line, reason: '邮箱格式无效' });
      return;
    }
    if (!password) {
      skipped.push({ lineNumber, line, reason: '密码为空' });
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
