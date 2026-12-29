import { TYPE_LABELS, STATUS_LABELS, api, els, esc, state, toast } from './core.js';
import { refreshTotp } from './totp.js';
import { pollKey, restorePolling } from './polling.js';

export function renderStats() {
  const stats = state.stats || { total: 0, byStatus: {} };
  els.statTotal.textContent = stats.total || 0;
  els.statNormal.textContent = stats.byStatus?.normal || 0;
  els.statPending.textContent = stats.byStatus?.pending || 0;
  els.statRisk.textContent = (stats.byStatus?.limited || 0) + (stats.byStatus?.disabled || 0);
}

export function optionsHtml(values, labels, current) {
  return values.map((value) => `<option value="${value}" ${value === current ? 'selected' : ''}>${labels[value]}</option>`).join('');
}

export function renderAccount(account) {
  const typeLabel = TYPE_LABELS[account.type] || TYPE_LABELS.other;
  const statusLabel = STATUS_LABELS[account.status] || STATUS_LABELS.normal;
  const pollingEnabled = state.polling.has(account.id) || localStorage.getItem(pollKey(account.id)) === '1';
  const canPoll = Boolean(account.hasApi);

  return `
    <article class="account-card" data-account-id="${account.id}">
      <div class="account-head">
        <div class="email-line">
          <h3 class="email-text" title="${esc(account.email)}">${esc(account.email)}</h3>
          <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(account.email)}" data-copy-label="邮箱">复制</button>
        </div>
        <div class="badges">
          <span class="badge ${esc(account.type)}">${typeLabel}</span>
          <span class="badge ${esc(account.status)}">${statusLabel}</span>
        </div>
      </div>

      <div class="inline-edits">
        <label>
          <span>类型</span>
          <select data-inline-field="type" data-id="${account.id}">${optionsHtml(['icloud', 'outlook', 'other'], TYPE_LABELS, account.type)}</select>
        </label>
        <label>
          <span>状态</span>
          <select data-inline-field="status" data-id="${account.id}">${optionsHtml(['normal', 'pending', 'limited', 'disabled'], STATUS_LABELS, account.status)}</select>
        </label>
      </div>

      <div class="password-row">
        <input type="password" readonly value="${esc(account.password)}" aria-label="密码，默认打码">
        <button class="copy-mini" type="button" data-action="toggle-password">显示</button>
        <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(account.password)}" data-copy-label="密码">复制</button>
      </div>

      ${account.hasTotp ? `
        <div class="totp-box" data-totp-box="${account.id}">
          <div>
            <div class="totp-code" data-totp-code="${account.id}">······</div>
            <div class="countdown" data-totp-countdown="${account.id}">获取中…</div>
          </div>
          <span></span>
          <button class="copy-mini" type="button" data-action="copy-totp" data-id="${account.id}">复制动态码</button>
        </div>
      ` : '<div class="no-secret">未配置 TOTP 密钥</div>'}

      <div class="code-actions">
        <button class="btn secondary small" type="button" data-action="fetch-code" data-id="${account.id}" ${account.hasApi ? '' : 'disabled title="该账号没有配置接码 API 链接"'}>查验证码</button>
        <label class="poll-control" title="${canPoll ? '开启后每 5 秒自动查询一次' : '该账号没有配置接码 API 链接'}">
          <span class="switch">
            <input type="checkbox" data-action="toggle-poll" data-id="${account.id}" ${pollingEnabled && canPoll ? 'checked' : ''} ${canPoll ? '' : 'disabled'}>
            <span class="slider"></span>
          </span>
          自动轮询 5 秒
        </label>
      </div>
      ${account.hasApi ? '' : '<div class="no-secret">未配置接码 API 链接，“查验证码”不可用</div>'}

      <div class="code-result" data-code-result="${account.id}"></div>
      <div class="notes-box">${esc(account.notes || '暂无备注')}</div>

      <div class="card-actions">
        <button class="btn ghost small" type="button" data-action="detail" data-id="${account.id}">详情</button>
        <button class="btn ghost small" type="button" data-action="edit" data-id="${account.id}">编辑</button>
        <button class="btn danger small" type="button" data-action="delete" data-id="${account.id}">删除</button>
      </div>
    </article>
  `;
}

export function renderAccounts() {
  els.accountsList.innerHTML = state.accounts.map(renderAccount).join('');
  els.emptyState.hidden = state.accounts.length !== 0;
  for (const account of state.accounts) {
    if (account.hasTotp) refreshTotp(account.id);
  }
  restorePolling();
}

export async function loadAccounts() {
  const params = new URLSearchParams();
  const q = els.searchInput.value.trim();
  if (q) params.set('q', q);
  if (els.typeFilter.value) params.set('type', els.typeFilter.value);
  if (els.statusFilter.value) params.set('status', els.statusFilter.value);

  try {
    const data = await api(`/api/accounts${params.size ? `?${params}` : ''}`);
    state.accounts = data.accounts || [];
    state.stats = data.stats || { total: 0, byStatus: {} };
    renderStats();
    renderAccounts();
  } catch (error) {
    toast(error.message || '加载账号失败');
  }
}
