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

function ruleFixRegression(context) {
  const title = env('PR_TITLE');
  if (!title || !isFixTitle(title)) return { details: [], notes: [] };
  const diff = git(['diff', '--unified=0', context.base, context.head, '--', 'tests/']);
  const evidence = regressionEvidence(diff);
  if (evidence.pass) return { details: [], notes: [] };
  // 启发式：同时要求新增测试声明与新增断言行；它不能证明二者属于同一用例，但能挡住只加一行 dummy 断言的假象。
  return {
    details: [`fix PR 必须带回归测试：tests/** 需新增至少一条 test/it 声明和一条 expect/assert 断言（当前 ${evidence.testDeclarations}/${evidence.assertions}）`],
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
