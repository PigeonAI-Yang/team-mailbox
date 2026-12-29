import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMITS_PATH = 'scripts/guard-limits.json';
const GUARDRAIL_FILES = new Set([
  'scripts/guard.mjs',
  'scripts/guard-limits.json',
  'scripts/gate-integrity.mjs',
  'eslint.config.mjs',
  'tsconfig.json',
  'package.json',
]);
const DECLARATION = /^Guardrail-Change:[ \t]*\S+/m;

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

function ruleLimitsRatchet({ base, head }) {
  const baseResult = jsonAt(base, LIMITS_PATH);
  const headResult = jsonAt(head, LIMITS_PATH);
  const details = [];
  if (baseResult.missing) details.push(`base 缺少 ${LIMITS_PATH}`);
  if (headResult.missing) details.push(`head 缺少 ${LIMITS_PATH}`);
  if (details.length) return details;
  if (!validLimitMap(baseResult.value)) details.push(`base 的 ${LIMITS_PATH} 不是“路径: 正整数”对象`);
  if (!validLimitMap(headResult.value)) details.push(`head 的 ${LIMITS_PATH} 不是“路径: 正整数”对象`);
  if (details.length) return details;

  const baseLimits = baseResult.value;
  const headLimits = headResult.value;
  for (const rel of Object.keys(baseLimits).sort()) {
    if (!(rel in headLimits)) {
      if (gitOk(['cat-file', '-e', `${head}:${rel}`])) {
        details.push(`${rel} 的上限条目被删除，但文件仍存在`);
      }
      continue;
    }
    if (headLimits[rel] > baseLimits[rel]) {
      details.push(`${rel} 行数上限从 ${baseLimits[rel]} 提高到 ${headLimits[rel]}（只降不升）`);
    }
  }
  for (const rel of Object.keys(headLimits).sort()) {
    if (!(rel in baseLimits) && headLimits[rel] > 300) {
      details.push(`${rel} 新增上限 ${headLimits[rel]} 超过源码文件绝对上限 300 行`);
    }
  }
  return details;
}

function changedFiles({ base, head }) {
  return git(['diff', '--name-only', base, head]).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function isGuardrailFile(rel) {
  return GUARDRAIL_FILES.has(rel) || rel.startsWith('.github/workflows/');
}

function ruleGuardrailDeclaration(context) {
  const touched = changedFiles(context).filter(isGuardrailFile);
  if (!touched.length) return [];
  const prBody = env('PR_BODY') || '';
  const prMode = env('GITHUB_EVENT_NAME') === 'pull_request' || env('PR_TITLE') !== null || env('PR_BODY') !== null;
  const rangeMessages = git(['log', '--format=%B', `${context.base}..${context.head}`], true) || '';
  const headMessage = git(['log', '-1', '--format=%B', context.head], true) || '';
  const declared = DECLARATION.test(prBody) || DECLARATION.test(prMode ? rangeMessages : headMessage);
  if (declared) return [];
  return [`改了门禁文件但未声明 Guardrail-Change: <非空理由>：${touched.join(', ')}`];
}

function ruleFixRegression(context) {
  const title = env('PR_TITLE');
  if (!title || !/^fix(\(.+\))?:/i.test(title)) return [];
  const diff = git(['diff', '--unified=0', context.base, context.head, '--', 'tests/']);
  const hasAddedTestLine = diff.split(/\r?\n/).some((line) => line.startsWith('+') && !line.startsWith('+++'));
  return hasAddedTestLine ? [] : ['fix PR 必须带回归测试：tests/** 没有新增行'];
}

let context;
try {
  context = revisions();
} catch (error) {
  console.log(`[FAIL] 门禁上下文: ${error.message}`);
  process.exit(1);
}

const rules = [
  ['规则 A（limits 只降不升）', ruleLimitsRatchet],
  ['规则 B（门禁文件变更必须声明）', ruleGuardrailDeclaration],
  ['规则 C（fix PR 必须带回归测试）', ruleFixRegression],
];

let failed = false;
for (const [name, rule] of rules) {
  let details;
  try {
    details = rule(context);
  } catch (error) {
    details = [error.message];
  }
  if (details.length === 0) {
    console.log(`[PASS] ${name}`);
  } else {
    failed = true;
    for (const detail of details) console.log(`[FAIL] ${name}: ${detail}`);
  }
}
process.exit(failed ? 1 : 0);
