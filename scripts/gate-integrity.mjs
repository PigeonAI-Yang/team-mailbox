import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LIMITS_PATH = 'scripts/guard-limits.json';
export const GUARDRAIL_FILES = new Set([
  '.gitignore',
  'bun.lock',
  'eslint.config.mjs',
  'package.json',
  'scripts/_desktop_smoke_lib.py',
  'scripts/desktop_smoke.py',
  'scripts/gate-integrity.d.mts',
  'scripts/gate-integrity.mjs',
  'scripts/guard-limits.json',
  'scripts/guard.mjs',
  'scripts/install-shortcut.ps1',
  'scripts/make_icon.py',
  'start.bat',
  'tests/gate_integrity.test.ts',
  'tsconfig.json',
]);
export const DECLARATION = /^Guardrail-Change:[ \t]*\S+/m;

function env(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function git(args, allowFail = false) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (allowFail) return null;
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`git ${args.join(' ')} 失败${detail ? `：${detail}` : ''}`);
  }
  return result.stdout;
}

function gitOk(args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return !result.error && result.status === 0;
}

function revisions() {
  const head = env('HEAD_SHA') || 'HEAD';
  let base = env('BASE_SHA') || 'HEAD~1';
  if (/^0+$/.test(base)) base = 'HEAD~1';
  git(['rev-parse', '--verify', `${base}^{commit}`]);
  git(['rev-parse', '--verify', `${head}^{commit}`]);
  return { base, head };
}

function jsonAt(revision, rel) {
  const text = git(['show', `${revision}:${rel}`], true);
  if (text === null) return { missing: true, value: null };
  try {
    return { missing: false, value: JSON.parse(text) };
  } catch (error) {
    throw new Error(`${revision}:${rel} 不是有效 JSON：${error.message}`, { cause: error });
  }
}

function validLimitMap(value) {
  return Boolean(value) && !Array.isArray(value) && typeof value === 'object'
    && Object.values(value).every((limit) => Number.isInteger(limit) && limit > 0);
}

export function hasGuardrailDeclaration(text) {
  return DECLARATION.test(text || '');
}

export function compareLimitMaps({ baseLimits, headLimits, fileExistsAtHead, declared }) {
  const details = [];
  const notes = [];
  for (const rel of Object.keys(baseLimits).sort()) {
    if (!(rel in headLimits)) {
      if (fileExistsAtHead(rel)) details.push(`${rel} 的上限条目被删除，但文件仍存在`);
      continue;
    }
    if (headLimits[rel] > baseLimits[rel]) {
      const message = `${rel} 行数上限从 ${baseLimits[rel]} 提高到 ${headLimits[rel]}`;
      if (declared) notes.push(`${message}（已声明上调）`);
      else details.push(`${message}；上调必须声明 Guardrail-Change: <非空理由>`);
    }
  }
  for (const rel of Object.keys(headLimits).sort()) {
    if (!(rel in baseLimits) && headLimits[rel] > 300) {
      details.push(`${rel} 新增上限 ${headLimits[rel]} 超过源码文件绝对上限 300 行`);
    }
  }
  return { details, notes };
}

function declarationText(context) {
  const prBody = env('PR_BODY') || '';
  const rangeMessages = git(['log', '--format=%B', `${context.base}..${context.head}`], true) || '';
  const headMessage = git(['log', '-1', '--format=%B', context.head], true) || '';
  return `${prBody}\n${rangeMessages}\n${headMessage}`;
}

function guardrailDeclared(context) {
  return hasGuardrailDeclaration(declarationText(context));
}

function ruleLimitsRatchet({ base, head }) {
  const baseResult = jsonAt(base, LIMITS_PATH);
  const headResult = jsonAt(head, LIMITS_PATH);
  const details = [];
  if (baseResult.missing) details.push(`base 缺少 ${LIMITS_PATH}`);
  if (headResult.missing) details.push(`head 缺少 ${LIMITS_PATH}`);
  if (details.length) return { details, notes: [] };
  if (!validLimitMap(baseResult.value)) details.push(`base 的 ${LIMITS_PATH} 不是“路径: 正整数”对象`);
  if (!validLimitMap(headResult.value)) details.push(`head 的 ${LIMITS_PATH} 不是“路径: 正整数”对象`);
  if (details.length) return { details, notes: [] };

  return compareLimitMaps({
    baseLimits: baseResult.value,
    headLimits: headResult.value,
    fileExistsAtHead: (rel) => gitOk(['cat-file', '-e', `${head}:${rel}`]),
    declared: guardrailDeclared({ base, head }),
  });
}

function changedFiles({ base, head }) {
  return git(['diff', '--name-only', base, head]).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function isGuardrailFile(rel) {
  return GUARDRAIL_FILES.has(rel) || rel.startsWith('.github/workflows/');
}

function ruleGuardrailDeclaration(context) {
  const touched = changedFiles(context).filter(isGuardrailFile);
  if (!touched.length) return { details: [], notes: [] };
  if (guardrailDeclared(context)) return { details: [], notes: [] };
  return { details: [`改了门禁文件但未声明 Guardrail-Change: <非空理由>：${touched.join(', ')}`], notes: [] };
}

export function isFixTitle(title) {
  return /^fix\b/i.test((title || '').trim());
}

export function regressionEvidence(diff) {
  const added = diff.split(/\r?\n/).filter((line) => line.startsWith('+') && !line.startsWith('+++'));
  const testDeclarations = added.filter((line) => /^\+\s*(?:test|it)(?:\.[A-Za-z]+)*\s*\(/.test(line)).length;
  const assertions = added.filter((line) => /^\+\s*(?:expect\s*\(|assert(?:\.[A-Za-z]+)?\s*\()/.test(line)).length;
  return { testDeclarations, assertions, pass: testDeclarations > 0 && assertions > 0 };
}

// 规则 C 的源码集合：src/**、public/js/**、scripts/**；排除 tests/**、文档 *.md、
// scripts/guard-limits.json、bun.lock 与 data/**（后三类本就不在这些目录里，列出只为明确语义）。
// 决定（fail-closed）：fix PR 若完全没有改动该集合内的源码文件，规则 C 直接 FAIL——
// 纯文档/配置修正不属于“修复产品行为”，应改用 docs:/chore: 等标题，从标题层面就不触发规则 C。
const SOURCE_DIRS = ['src/', 'public/js/', 'scripts/'];
const SOURCE_EXCLUDES = new Set(['scripts/guard-limits.json']);

export function isSourceFile(rel) {
  if (rel.endsWith('.md') || SOURCE_EXCLUDES.has(rel)) return false;
  return SOURCE_DIRS.some((dir) => rel.startsWith(dir));
}

export function extractImportSpecifiers(source) {
  const specs = [];
  const patterns = [
    /(?:import|export)\s+(?:[\w*{},\s]+?\s+from\s+)?['"]([^'"]+)['"]/g,
    /(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specs.push(match[1]);
  }
  return specs;
}

function normalizePosix(joined) {
  const parts = [];
  for (const segment of joined.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

// 把测试文件里的相对导入说明符解析为仓库相对路径候选：允许省略扩展名，
// 并做 .js/.mjs/.cjs → .ts/.tsx 的源码映射（Bun 风格 '../src/app.ts' 直接命中）。
export function resolveImportCandidates(testFile, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return [];
  const dir = testFile.split('/').slice(0, -1).join('/');
  const base = normalizePosix(`${dir}/${spec}`);
  const candidates = [base];
  if (/\.(js|mjs|cjs)$/.test(base)) {
    for (const ext of ['.ts', '.tsx']) candidates.push(base.replace(/\.(js|mjs|cjs)$/, ext));
  } else if (!/\.[^/]+$/.test(base)) {
    for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.cjs']) candidates.push(base + ext);
  }
  return [...new Set(candidates)];
}

// 关联性判定：tests diff 里每个“新增 test/it 声明 + 新增断言”的文件，
// 必须在 head 内容里 import/require 至少一个本 PR 改动的源码文件。
export function relatedRegressionEvidence({ diff, changedSources, readFile }) {
  const perFile = new Map();
  let current = null;
  for (const line of diff.split(/\r?\n/)) {
    const fileMatch = line.match(/^\+\+\+ b\/(.+)$/);
    if (fileMatch) {
      current = fileMatch[1];
      if (!perFile.has(current)) perFile.set(current, { declarations: 0, assertions: 0 });
      continue;
    }
    if (!current || !line.startsWith('+') || line.startsWith('+++')) continue;
    const entry = perFile.get(current);
    if (/^\+\s*(?:test|it)(?:\.[A-Za-z]+)*\s*\(/.test(line)) entry.declarations += 1;
    if (/^\+\s*(?:expect\s*\(|assert(?:\.[A-Za-z]+)?\s*\()/.test(line)) entry.assertions += 1;
  }
  const sourceSet = new Set(changedSources);
  const testFiles = [];
  const relatedFiles = [];
  for (const [file, counts] of perFile) {
    if (!counts.declarations || !counts.assertions) continue;
    testFiles.push(file);
    const content = readFile(file);
    if (typeof content !== 'string') continue;
    const hit = extractImportSpecifiers(content).some((spec) => (
      resolveImportCandidates(file, spec).some((candidate) => sourceSet.has(candidate))
    ));
    if (hit) relatedFiles.push(file);
  }
  return { testFiles, relatedFiles, pass: relatedFiles.length > 0 };
}

function ruleFixRegression(context) {
  const title = env('PR_TITLE');
  if (!title || !isFixTitle(title)) return { details: [], notes: [] };
  const sources = changedFiles(context).filter(isSourceFile);
  if (!sources.length) {
    return {
      details: ['fix PR 未改动任何源码文件（src/**、public/js/**、scripts/**），无法建立回归关联；纯文档或配置修正请改用 docs:/chore: 标题'],
      notes: [],
    };
  }
  const diff = git(['diff', '--unified=0', context.base, context.head, '--', 'tests/']);
  const evidence = relatedRegressionEvidence({
    diff,
    changedSources: sources,
    readFile: (rel) => git(['show', `${context.head}:${rel}`], true),
  });
  if (evidence.pass) return { details: [], notes: [] };
  if (!evidence.testFiles.length) {
    return {
      details: ['fix PR 必须带回归测试：tests/** 需新增至少一条带 expect/assert 断言的 test/it 声明'],
      notes: [],
    };
  }
  return {
    details: [`新增测试未导入任何本 PR 改动的源码文件（改动源码：${sources.join(', ')}；新增测试文件：${evidence.testFiles.join(', ')}）`],
    notes: [],
  };
}

function main() {
  let context;
  try {
    context = revisions();
  } catch (error) {
    console.log(`[FAIL] 门禁上下文: ${error.message}`);
    process.exit(1);
  }

  const rules = [
    ['规则 A（limits 上调必须声明）', ruleLimitsRatchet],
    ['规则 B（门禁文件变更必须声明）', ruleGuardrailDeclaration],
    ['规则 C（fix PR 必须带回归测试）', ruleFixRegression],
  ];

  let failed = false;
  for (const [name, rule] of rules) {
    let outcome;
    try {
      outcome = rule(context);
    } catch (error) {
      outcome = { details: [error.message], notes: [] };
    }
    for (const note of outcome.notes) console.log(`[INFO] ${name}: ${note}`);
    if (outcome.details.length === 0) {
      console.log(`[PASS] ${name}`);
    } else {
      failed = true;
      for (const detail of outcome.details) console.log(`[FAIL] ${name}: ${detail}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

if (import.meta.main) main();
