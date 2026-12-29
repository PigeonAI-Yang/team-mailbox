import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMITS_FILE = 'scripts/guard-limits.json';
const BACKSLASH = String.fromCharCode(92);
const BINARY_OR_GENERATED_EXTENSIONS = new Set([
  '.ico', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.woff', '.woff2', '.ttf', '.otf', '.pdf', '.zip', '.sqlite',
]);
// bun.lock 是生成的大型文本锁文件；行数不代表源码复杂度，显式豁免但仍受其他 guard 规则扫描。
const LINE_LIMIT_EXEMPT_FILES = new Set(['bun.lock']);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

function trackedFiles() {
  const output = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' });
  return output.split(/\r?\n/).map((line) => line.trim().replaceAll(BACKSLASH, '/')).filter(Boolean).sort();
}

function readBytes(rel) {
  return readFileSync(path.join(ROOT, rel));
}

function readText(rel) {
  return readBytes(rel).toString('utf8');
}

function countLines(rel) {
  const text = readText(rel);
  if (!text) return 0;
  const pieces = text.split(/\r\n|\r|\n/);
  return pieces.length - (text.endsWith('\n') || text.endsWith('\r') ? 1 : 0);
}

function lineOf(text, index) {
  return text.slice(0, index).split(/\r\n|\r|\n/).length;
}

function isManagedSource(rel) {
  if (LINE_LIMIT_EXEMPT_FILES.has(rel) || BINARY_OR_GENERATED_EXTENSIONS.has(path.posix.extname(rel))) return false;
  return !isBinary(rel);
}

function isBinary(rel) {
  return readBytes(rel).includes(0);
}

function scanTracked(filter, check) {
  const details = [];
  for (const rel of trackedFiles().filter(filter)) {
    if (isBinary(rel)) continue;
    const text = readText(rel);
    details.push(...check(rel, text));
  }
  return details;
}

function ruleLineLimits() {
  const details = [];
  let raw;
  try {
    raw = JSON.parse(readText(LIMITS_FILE));
  } catch (error) {
    return [`${LIMITS_FILE}:1 无法读取或解析行数上限表：${error.message}`];
  }
  if (!raw || Array.isArray(raw) || typeof raw !== 'object' || Object.values(raw).some((value) => !Number.isInteger(value) || value < 1)) {
    return [`${LIMITS_FILE}:1 格式必须是“路径: 正整数行数上限”的 JSON 对象`];
  }
  const limits = new Map(Object.entries(raw).map(([rel, limit]) => [rel.replaceAll(BACKSLASH, '/'), limit]));
  const files = trackedFiles();
  const tracked = new Set(files);
  for (const rel of files.filter(isManagedSource)) {
    if (!limits.has(rel)) details.push(`${rel}:1 未在 guard-limits.json 登记行数上限`);
  }
  for (const [rel, limit] of [...limits.entries()].sort()) {
    if (!tracked.has(rel)) {
      details.push(`${rel}:1 上限表中的文件未被 git 跟踪`);
      continue;
    }
    if (!isManagedSource(rel)) {
      details.push(`${rel}:1 上限表登记了非受管文本类型文件`);
      continue;
    }
    const lines = countLines(rel);
    if (lines > limit) details.push(`${rel}:1 当前 ${lines} 行，超过上限 ${limit} 行`);
  }
  return details;
}

function ruleNoSkipOrSilence() {
  const forbidden = [
    '.' + 'skip(',
    '.' + 'only(',
    'test' + '.' + 'todo',
    'x' + 'it(',
    'x' + 'describe(',
    '@ts-' + 'ignore',
    '@ts-' + 'expect-error',
    '@ts-' + 'nocheck',
    'eslint-' + 'disable',
    '# ' + 'noqa',
  ];
  // bun:test 的条件跳过/筛选变体只在 tests/ 禁用，避免误伤 src/ 中合法的同名业务标识。
  const forbiddenInTests = [
    { label: '.' + 'skip' + 'If(', pattern: /\.\s*skipIf\s*\(/ },
    { label: '.' + 'only' + 'If(', pattern: /\.\s*onlyIf\s*\(/ },
    { label: '.' + 'todo' + 'If(', pattern: /\.\s*todoIf\s*\(/ },
    { label: '.' + 'if' + '(', pattern: /\.\s*if\s*\(/ },
    { label: 'skip' + 'If(', pattern: /(?<![.A-Za-z0-9_$])skipIf\s*\(/ },
    { label: 'only' + 'If(', pattern: /(?<![.A-Za-z0-9_$])onlyIf\s*\(/ },
    { label: 'todo' + 'If(', pattern: /(?<![.A-Za-z0-9_$])todoIf\s*\(/ },
  ];
  const inScope = (rel) => /^(tests|src|public|scripts)\//.test(rel);
  const hasForbiddenToken = (line, token) => {
    let index = line.indexOf(token);
    while (index >= 0) {
      const before = index === 0 ? '' : line[index - 1];
      const needsBoundary = /^[A-Za-z]/.test(token);
      if (!needsBoundary || !/[A-Za-z0-9_$]/.test(before)) return true;
      index = line.indexOf(token, index + token.length);
    }
    return false;
  };
  return scanTracked(inScope, (rel, text) => {
    const details = [];
    const lines = text.split(/\r\n|\r|\n/);
    lines.forEach((line, index) => {
      for (const token of forbidden) {
        if (hasForbiddenToken(line, token)) details.push(`${rel}:${index + 1} 命中禁用标记 ${token}`);
      }
      if (rel.startsWith('tests/')) {
        for (const { label, pattern } of forbiddenInTests) {
          if (pattern.test(line)) details.push(`${rel}:${index + 1} 命中禁用标记 ${label}`);
        }
      }
    });
    return details;
  });
}

function isExternalUrl(value) {
  try {
    return !LOCAL_HOSTS.has(new URL(value).hostname);
  } catch {
    return true;
  }
}

function ruleNoExternalFrontendAssets() {
  const patterns = [
    /<script\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi,
    /<link\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi,
    /@import\s+(?:url\()?\s*["']?(https?:\/\/[^"')\s]+)/gi,
    /url\(\s*["']?(https?:\/\/[^"')\s]+)/gi,
    /fetch\(\s*["'`](https?:\/\/[^"'`\s]+)/gi,
  ];
  return scanTracked((rel) => rel.startsWith('public/'), (rel, text) => {
    const details = [];
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        const url = match[1];
        if (isExternalUrl(url)) details.push(`${rel}:${lineOf(text, match.index)} 前端外链资源 ${url}`);
      }
    }
    return details;
  });
}

function ruleLoopbackOnly() {
  const details = scanTracked((rel) => rel.startsWith('src/') || rel === 'desktop_app.py', (rel, text) => {
    const found = [];
    const lines = text.split(/\r\n|\r|\n/);
    lines.forEach((line, index) => {
      if (line.includes('0.0.0.0')) found.push(`${rel}:${index + 1} 禁止绑定或引用 0.0.0.0`);
    });
    return found;
  });
  const app = readText('src/app.ts');
  const start = app.indexOf('export function startServer');
  const signature = start >= 0 ? app.slice(start, start + 500) : '';
  if (!/port\s*=\s*8788/.test(signature)) details.push('src/app.ts:260 startServer 默认 port 必须保持 8788');
  if (!/hostname\s*=\s*['"]127\.0\.0\.1['"]/.test(signature)) details.push('src/app.ts:260 startServer 默认 hostname 必须保持 127.0.0.1');
  const desktop = readText('desktop_app.py');
  if (!/^HOST\s*=\s*["']127\.0\.0\.1["']/m.test(desktop)) details.push('desktop_app.py:33 HOST 必须保持 "127.0.0.1"');
  if (!/^PORT\s*=\s*8788$/m.test(desktop)) details.push('desktop_app.py:34 PORT 必须保持 8788');
  return details;
}

function ruleNoPersonalOrMachinePaths() {
  const forbidden = [
    ('yang' + 'da01').toLowerCase(),
    ('C:' + BACKSLASH + 'Users' + BACKSLASH).toLowerCase(),
    ('J:' + BACKSLASH).toLowerCase(),
    ('5个' + 'chatgpt').toLowerCase(),
  ];
  return scanTracked(() => true, (rel, text) => {
    const details = [];
    const lower = text.toLowerCase();
    for (const token of forbidden) {
      let index = lower.indexOf(token);
      while (index >= 0) {
        details.push(`${rel}:${lineOf(text, index)} 含禁用个人标识或本机路径`);
        index = lower.indexOf(token, index + token.length);
      }
    }
    return details;
  });
}

function ruleNoRealDataInRepo() {
  const details = [];
  const banned = /(^|\/)(data|logs)(\/|$)|\.sqlite(?:-(?:shm|wal))?$|\.log$|\.pem$|(?:^|\/)\.env$/;
  for (const rel of trackedFiles()) {
    if (banned.test(rel)) details.push(`${rel}:1 真实数据、日志、密钥或环境文件不得入库`);
  }
  const ignored = spawnSync('git', ['check-ignore', '-q', 'data/team-mailbox.sqlite'], { cwd: ROOT });
  if (ignored.error) details.push(`data/team-mailbox.sqlite:1 git check-ignore 执行失败：${ignored.error.message}`);
  else if (ignored.status !== 0) details.push('data/team-mailbox.sqlite:1 必须被 .gitignore 覆盖');
  return details;
}

const RULES = [
  ['R1 文件行数上限', ruleLineLimits],
  ['R2 禁跳过禁静默', ruleNoSkipOrSilence],
  ['R3 前端不许外链', ruleNoExternalFrontendAssets],
  ['R4 只绑本机', ruleLoopbackOnly],
  ['R5 无个人标识或本机路径', ruleNoPersonalOrMachinePaths],
  ['R6 真实数据不入库', ruleNoRealDataInRepo],
];

let failed = 0;
for (const [name, rule] of RULES) {
  const details = rule();
  if (details.length === 0) {
    console.log(`[PASS] ${name}`);
  } else {
    failed += 1;
    for (const detail of details) console.log(`[FAIL] ${name}: ${detail}`);
  }
}
process.exit(failed ? 1 : 0);
