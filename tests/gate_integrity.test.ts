import { describe, expect, test } from 'bun:test';
import {
  compareLimitMaps,
  extractImportSpecifiers,
  hasGuardrailDeclaration,
  isFixTitle,
  isGuardrailFile,
  isSourceFile,
  regressionEvidence,
  relatedRegressionEvidence,
  resolveImportCandidates,
} from '../scripts/gate-integrity.mjs';

describe('gate-integrity 纯判定函数', () => {
  test('Guardrail-Change 声明必须带非空理由', () => {
    expect(hasGuardrailDeclaration('说明\nGuardrail-Change: 扩大门禁骨架文件范围')).toBe(true);
    expect(hasGuardrailDeclaration('Guardrail-Change:')).toBe(false);
    expect(hasGuardrailDeclaration('普通提交说明')).toBe(false);
  });

  test('门禁文件清单覆盖桌面冒烟、构建骨架和锁文件', () => {
    expect(isGuardrailFile('scripts/desktop_smoke.py')).toBe(true);
    expect(isGuardrailFile('scripts/_desktop_smoke_lib.py')).toBe(true);
    expect(isGuardrailFile('scripts/install-shortcut.ps1')).toBe(true);
    expect(isGuardrailFile('scripts/make_icon.py')).toBe(true);
    expect(isGuardrailFile('start.bat')).toBe(true);
    expect(isGuardrailFile('bun.lock')).toBe(true);
    expect(isGuardrailFile('scripts/gate-integrity.d.mts')).toBe(true);
    expect(isGuardrailFile('tests/gate_integrity.test.ts')).toBe(true);
    expect(isGuardrailFile('src/app.ts')).toBe(false);
  });

  test('fix 标题按大小写不敏感的 fix 词首匹配', () => {
    expect(isFixTitle('fix: repair regression')).toBe(true);
    expect(isFixTitle('fix(gate): repair regression')).toBe(true);
    expect(isFixTitle('Fix repair regression')).toBe(true);
    expect(isFixTitle('feature: fix later')).toBe(false);
    expect(isFixTitle('prefix: fix')).toBe(false);
  });

  test('limits 上调无声明会失败，有声明则记录说明并放行', () => {
    const input = {
      baseLimits: { 'src/a.ts': 100 },
      headLimits: { 'src/a.ts': 120 },
      fileExistsAtHead: () => true,
    };
    const blocked = compareLimitMaps({ ...input, declared: false });
    expect(blocked.details).toHaveLength(1);
    expect(blocked.details[0]).toContain('src/a.ts 行数上限从 100 提高到 120');
    const allowed = compareLimitMaps({ ...input, declared: true });
    expect(allowed.details).toHaveLength(0);
    expect(allowed.notes[0]).toContain('已声明上调');
  });

  test('limits 删除仍存在文件的条目失败，新 key 超过 300 失败', () => {
    const deleted = compareLimitMaps({
      baseLimits: { 'src/a.ts': 100 },
      headLimits: {},
      fileExistsAtHead: () => true,
      declared: true,
    });
    expect(deleted.details[0]).toContain('上限条目被删除');
    const tooLarge = compareLimitMaps({
      baseLimits: {},
      headLimits: { 'src/new.ts': 301 },
      fileExistsAtHead: () => true,
      declared: false,
    });
    expect(tooLarge.details[0]).toContain('超过源码文件绝对上限 300 行');
    const accepted = compareLimitMaps({
      baseLimits: {},
      headLimits: { 'src/new.ts': 300 },
      fileExistsAtHead: () => true,
      declared: false,
    });
    expect(accepted.details).toHaveLength(0);
  });

  test('只有一行 dummy 断言不能算回归测试，完整测试声明加断言可以', () => {
    const dummy = regressionEvidence('+++ b/tests/dummy.test.ts\n+  expect(1 + 1).toBe(2);\n');
    expect(dummy.pass).toBe(false);
    const noAssertion = regressionEvidence('+test(\'x\', () => {\n+});\n');
    expect(noAssertion.pass).toBe(false);
    const real = regressionEvidence('+test(\'x\', () => {\n+  expect(1 + 1).toBe(2);\n+});\n');
    expect(real.testDeclarations).toBe(1);
    expect(real.assertions).toBe(1);
    expect(real.pass).toBe(true);
    const each = regressionEvidence('+it.each([1])((value) => {\n+  expect(value).toBe(1);\n+});\n');
    expect(each.pass).toBe(true);
  });
});

describe('规则 C 关联性判定', () => {
  const DIFF_UNRELATED = [
    '+++ b/tests/unrelated.test.ts',
    '+test(\'unrelated arithmetic\', () => {',
    '+  expect(1 + 1).toBe(2);',
    '+});',
    '',
  ].join('\n');

  function evidenceFor(diff: string, content: string | null, sources = ['src/app.ts']) {
    return relatedRegressionEvidence({ diff, changedSources: sources, readFile: () => content });
  }

  test('无关完整测试（无 import 改动源码）不通过', () => {
    const content = 'import { test, expect } from \'bun:test\';\n\ntest(\'unrelated arithmetic\', () => {\n  expect(1 + 1).toBe(2);\n});\n';
    const result = evidenceFor(DIFF_UNRELATED, content);
    expect(result.testFiles).toEqual(['tests/unrelated.test.ts']);
    expect(result.relatedFiles).toEqual([]);
    expect(result.pass).toBe(false);
  });

  test('测试导入改动源码文件且有断言则通过', () => {
    const content = 'import { test, expect } from \'bun:test\';\nimport { startServer } from \'../src/app.ts\';\n';
    const result = evidenceFor(DIFF_UNRELATED, content);
    expect(result.pass).toBe(true);
    expect(result.relatedFiles).toEqual(['tests/unrelated.test.ts']);
  });

  test('省略扩展名与 .js 映射到 .ts 的导入都算命中', () => {
    expect(resolveImportCandidates('tests/x.test.ts', '../src/app')).toContain('src/app.ts');
    expect(resolveImportCandidates('tests/x.test.ts', '../src/app.js')).toContain('src/app.ts');
    expect(resolveImportCandidates('tests/x.test.ts', './x.test.ts')).toContain('tests/x.test.ts');
    expect(resolveImportCandidates('tests/x.test.ts', 'bun:test')).toEqual([]);
    const noExt = evidenceFor(DIFF_UNRELATED, 'import \'../src/app\';\n');
    expect(noExt.pass).toBe(true);
    const jsMapped = evidenceFor(DIFF_UNRELATED, 'import { startServer } from \'../src/app.js\';\n');
    expect(jsMapped.pass).toBe(true);
  });

  test('动态 import 与 require 也算导入证据', () => {
    expect(extractImportSpecifiers('const m = await import(\'../src/app.ts\');')).toContain('../src/app.ts');
    expect(extractImportSpecifiers('const m = require(\'../src/app.ts\');')).toContain('../src/app.ts');
    expect(extractImportSpecifiers('import {\n  startServer,\n} from \'../src/app.ts\';')).toContain('../src/app.ts');
    expect(extractImportSpecifiers('export { x } from \'../src/app.ts\';')).toContain('../src/app.ts');
    const dynamic = evidenceFor(DIFF_UNRELATED, 'const m = await import(\'../src/app.ts\');\n');
    expect(dynamic.pass).toBe(true);
  });

  test('测试只导入未改动的源码文件不算关联', () => {
    const content = 'import { parseImport } from \'../src/importer.ts\';\n';
    const result = evidenceFor(DIFF_UNRELATED, content, ['src/app.ts']);
    expect(result.pass).toBe(false);
    const unrelatedChanged = evidenceFor(DIFF_UNRELATED, content, ['src/importer.ts']);
    expect(unrelatedChanged.pass).toBe(true);
  });

  test('diff 中没有新增断言的文件不参与关联判定', () => {
    const diffNoAssert = '+++ b/tests/x.test.ts\n+test(\'x\', () => {\n+});\n';
    const result = evidenceFor(diffNoAssert, 'import \'../src/app.ts\';\n');
    expect(result.testFiles).toEqual([]);
    expect(result.pass).toBe(false);
  });

  test('源码集合只含 src/、public/js/、scripts/，排除文档与 limits', () => {
    expect(isSourceFile('src/app.ts')).toBe(true);
    expect(isSourceFile('public/js/core.js')).toBe(true);
    expect(isSourceFile('scripts/gate-integrity.mjs')).toBe(true);
    expect(isSourceFile('scripts/guard-limits.json')).toBe(false);
    expect(isSourceFile('scripts/notes.md')).toBe(false);
    expect(isSourceFile('docs/architecture.md')).toBe(false);
    expect(isSourceFile('tests/api.test.ts')).toBe(false);
    expect(isSourceFile('public/index.html')).toBe(false);
    expect(isSourceFile('bun.lock')).toBe(false);
    expect(isSourceFile('README.md')).toBe(false);
  });

  test('无冒号 Fix 标题场景下无关测试仍被拒（关联判定与标题触发组合）', () => {
    expect(isFixTitle('Fix search placeholder wording')).toBe(true);
    const content = 'test(\'unrelated\', () => {\n  expect(1 + 1).toBe(2);\n});\n';
    expect(evidenceFor(DIFF_UNRELATED, content).pass).toBe(false);
  });
});
