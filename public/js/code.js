import { api, esc, toast } from './core.js';

export function resultLine(label, value, copyLabel) {
  if (!value) return '';
  return `
    <div class="result-line">
      <strong>${label}</strong>
      <span class="result-value" title="${esc(value)}">${esc(value)}</span>
      <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(value)}" data-copy-label="${copyLabel}">复制</button>
    </div>
  `;
}

export function renderCodeResult(id, result) {
  const panel = document.querySelector(`[data-code-result="${id}"]`);
  if (!panel) return;
  panel.classList.add('visible');
  panel.innerHTML = `
    <div class="result-grid">
      ${resultLine('验证码', result.code, '验证码')}
      ${resultLine('登录链接', result.loginUrl, '登录链接')}
      ${resultLine('类型', result.type, '类型')}
    </div>
    <div class="result-message ${result.success ? '' : 'error'}">${esc(result.message || (result.success ? '查询成功' : '未获取到验证码'))}</div>
  `;
}

export async function fetchCode(id, { silent = false } = {}) {
  const panel = document.querySelector(`[data-code-result="${id}"]`);
  if (panel) {
    panel.classList.add('visible');
    panel.innerHTML = '<div class="loading">正在通过本机服务查询…</div>';
  }
  try {
    const result = await api(`/api/accounts/${id}/fetch-code`, { method: 'POST', body: '{}' });
    renderCodeResult(id, result);
    if (!silent) toast(result.success ? '验证码查询完成' : '查询完成，但未获取到验证码');
  } catch (error) {
    renderCodeResult(id, { success: false, message: error.message || '查询失败' });
    if (!silent) toast(error.message || '查询失败');
  }
}
