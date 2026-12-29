import { describe, expect, test } from 'bun:test';
import {
  compareLimitMaps,
  hasGuardrailDeclaration,
  isFixTitle,
  isGuardrailFile,
  regressionEvidence,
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
