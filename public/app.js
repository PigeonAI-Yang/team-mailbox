const state = {
  accounts: [],
  stats: { total: 0, byStatus: {} },
  totp: new Map(),
  totpLoading: new Set(),
  polling: new Map(),
};

const els = {
  accountsList: document.querySelector('#accountsList'),
  emptyState: document.querySelector('#emptyState'),
  searchInput: document.querySelector('#searchInput'),
  typeFilter: document.querySelector('#typeFilter'),
  statusFilter: document.querySelector('#statusFilter'),
  btnResetFilters: document.querySelector('#btnResetFilters'),
  btnNew: document.querySelector('#btnNew'),
  btnExport: document.querySelector('#btnExport'),
  btnImport: document.querySelector('#btnImport'),
  importText: document.querySelector('#importText'),
  importResult: document.querySelector('#importResult'),
  statTotal: document.querySelector('#statTotal'),
  statNormal: document.querySelector('#statNormal'),
  statPending: document.querySelector('#statPending'),
  statRisk: document.querySelector('#statRisk'),
  accountDialog: document.querySelector('#accountDialog'),
  accountForm: document.querySelector('#accountForm'),
  accountDialogTitle: document.querySelector('#accountDialogTitle'),
  accountId: document.querySelector('#accountId'),
  formEmail: document.querySelector('#formEmail'),
  formPassword: document.querySelector('#formPassword'),
  formTotp: document.querySelector('#formTotp'),
  formApiUrl: document.querySelector('#formApiUrl'),
  formType: document.querySelector('#formType'),
  formStatus: document.querySelector('#formStatus'),
  formNotes: document.querySelector('#formNotes'),
  detailDialog: document.querySelector('#detailDialog'),
  detailTitle: document.querySelector('#detailTitle'),
  detailContent: document.querySelector('#detailContent'),
  exportDialog: document.querySelector('#exportDialog'),
  exportText: document.querySelector('#exportText'),
  btnCopyExport: document.querySelector('#btnCopyExport'),
  toast: document.querySelector('#toast'),
};

const TYPE_LABELS = { icloud: 'iCloud', outlook: 'Outlook', other: '其他' };
const STATUS_LABELS = { normal: '正常', pending: '待验证', limited: '限流', disabled: '停用' };

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => els.toast.classList.remove('visible'), 2400);
}

async function copyText(text, label = '内容') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
    }
    toast(`${label}已复制`);
  } catch {
    toast('复制失败，请手动复制');
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    throw new Error(typeof data === 'object' ? data.error || `HTTP ${response.status}` : `HTTP ${response.status}`);
  }
  return data;
}

function debounce(fn, delay = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function renderStats() {
  const stats = state.stats || { total: 0, byStatus: {} };
  els.statTotal.textContent = stats.total || 0;
  els.statNormal.textContent = stats.byStatus?.normal || 0;
  els.statPending.textContent = stats.byStatus?.pending || 0;
  els.statRisk.textContent = (stats.byStatus?.limited || 0) + (stats.byStatus?.disabled || 0);
}

function optionsHtml(values, labels, current) {
  return values.map((value) => `<option value="${value}" ${value === current ? 'selected' : ''}>${labels[value]}</option>`).join('');
}

function renderAccount(account) {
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

function renderAccounts() {
  els.accountsList.innerHTML = state.accounts.map(renderAccount).join('');
  els.emptyState.hidden = state.accounts.length !== 0;
  for (const account of state.accounts) {
    if (account.hasTotp) refreshTotp(account.id);
  }
  restorePolling();
}

async function loadAccounts() {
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

function updateTotpDom(id) {
  const entry = state.totp.get(id);
  if (!entry) return;
  const codeEl = document.querySelector(`[data-totp-code="${id}"]`);
  const countdownEl = document.querySelector(`[data-totp-countdown="${id}"]`);
  if (!codeEl || !countdownEl) return;

  const elapsed = Math.floor((Date.now() - entry.clientAt) / 1000);
  const remaining = entry.remaining - elapsed;
  if (remaining <= 0) {
    refreshTotp(id);
    return;
  }
  codeEl.textContent = entry.code;
  countdownEl.textContent = `${remaining} 秒后刷新`;
}

async function refreshTotp(id) {
  if (state.totpLoading.has(id)) return;
  state.totpLoading.add(id);
  try {
    const data = await api(`/api/accounts/${id}/totp`);
    state.totp.set(id, { ...data, clientAt: Date.now() });
    updateTotpDom(id);
  } catch {
    state.totp.delete(id);
    const countdownEl = document.querySelector(`[data-totp-countdown="${id}"]`);
    if (countdownEl) countdownEl.textContent = '动态码获取失败';
  } finally {
    state.totpLoading.delete(id);
  }
}

setInterval(() => {
  for (const id of state.totp.keys()) updateTotpDom(id);
}, 1000);

function showDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}

function closeDialog(dialog) {
  if (dialog.open) dialog.close();
}

function openAccountDialog(account = null) {
  els.accountDialogTitle.textContent = account ? '编辑账号' : '新增账号';
  els.accountId.value = account?.id || '';
  els.formEmail.value = account?.email || '';
  els.formPassword.value = account?.password || '';
  els.formTotp.value = account?.totp_secret || '';
  els.formApiUrl.value = account?.api_url || '';
  els.formType.value = account?.type || 'other';
  els.formStatus.value = account?.status || 'normal';
  els.formNotes.value = account?.notes || '';
  showDialog(els.accountDialog);
  setTimeout(() => els.formEmail.focus(), 30);
}

function resultLine(label, value, copyLabel) {
  if (!value) return '';
  return `
    <div class="result-line">
      <strong>${label}</strong>
      <span class="result-value" title="${esc(value)}">${esc(value)}</span>
      <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(value)}" data-copy-label="${copyLabel}">复制</button>
    </div>
  `;
}

function renderCodeResult(id, result) {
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

async function fetchCode(id, { silent = false } = {}) {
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

function pollKey(id) {
  return `team-mailbox:poll:${id}`;
}

function setPolling(id, enabled, { immediate = true } = {}) {
  const key = pollKey(id);
  if (enabled) {
    if (!state.polling.has(id)) {
      const timer = setInterval(() => fetchCode(id, { silent: true }), 5000);
      state.polling.set(id, timer);
    }
    localStorage.setItem(key, '1');
    if (immediate) fetchCode(id, { silent: true });
  } else {
    const timer = state.polling.get(id);
    if (timer) clearInterval(timer);
    state.polling.delete(id);
    localStorage.removeItem(key);
  }
}

function restorePolling() {
  for (const account of state.accounts) {
    if (account.hasApi && localStorage.getItem(pollKey(account.id)) === '1') {
      setPolling(account.id, true, { immediate: false });
    }
    if (!account.hasApi && state.polling.has(account.id)) setPolling(account.id, false);
  }
}

function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false });
}

function renderHistory(history) {
  if (!history?.length) return '<div class="no-secret">暂无验证码 / 登录链接历史</div>';
  return `
    <div class="history-list">
      ${history.map((item) => `
        <div class="history-item ${item.success ? 'success' : 'failed'}">
          <div class="history-top">
            <strong>${item.success ? '成功' : '失败'}</strong>
            <span>${esc(formatTime(item.created_at))}</span>
          </div>
          <div class="history-fields">
            ${item.code ? `<div>验证码：<code>${esc(item.code)}</code> <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(item.code)}" data-copy-label="验证码">复制</button></div>` : ''}
            ${item.login_url ? `<div>登录链接：<span>${esc(item.login_url)}</span> <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(item.login_url)}" data-copy-label="登录链接">复制</button></div>` : ''}
            ${item.type ? `<div>类型：${esc(item.type)}</div>` : ''}
            ${item.message ? `<div>消息：${esc(item.message)}</div>` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

async function openDetail(id) {
  els.detailTitle.textContent = '账号详情';
  els.detailContent.innerHTML = '<div class="loading">正在加载…</div>';
  showDialog(els.detailDialog);
  try {
    const { account, history } = await api(`/api/accounts/${id}`);
    els.detailTitle.textContent = account.email;
    els.detailContent.innerHTML = `
      <div class="detail-grid">
        <div class="detail-item">
          <span>邮箱</span>
          <strong>${esc(account.email)}</strong>
          <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(account.email)}" data-copy-label="邮箱">复制</button>
        </div>
        <div class="detail-item">
          <span>密码</span>
          <strong>••••••••</strong>
          <button class="copy-mini" type="button" data-action="copy" data-copy-value="${esc(account.password)}" data-copy-label="密码">复制</button>
        </div>
        <div class="detail-item">
          <span>类型 / 状态</span>
          <div>${TYPE_LABELS[account.type] || '其他'} / ${STATUS_LABELS[account.status] || '正常'}</div>
        </div>
        <div class="detail-item">
          <span>TOTP</span>
          <div>${account.hasTotp ? '已配置' : '未配置'}</div>
        </div>
        <div class="detail-item full">
          <span>接码 API 链接</span>
          <div>${esc(account.api_url || '未配置')}</div>
        </div>
        <div class="detail-item full">
          <span>备注</span>
          <div>${esc(account.notes || '暂无备注')}</div>
        </div>
      </div>
      <section>
        <h2>最近验证码 / 登录链接历史（最多 20 条）</h2>
        ${renderHistory(history)}
      </section>
    `;
  } catch (error) {
    els.detailContent.innerHTML = `<div class="result-message error">${esc(error.message || '加载失败')}</div>`;
  }
}

async function saveAccount(event) {
  event.preventDefault();
  const id = els.accountId.value;
  const payload = {
    email: els.formEmail.value.trim(),
    password: els.formPassword.value.trim(),
    totpSecret: els.formTotp.value.trim(),
    apiUrl: els.formApiUrl.value.trim(),
    type: els.formType.value,
    status: els.formStatus.value,
    notes: els.formNotes.value.trim(),
  };

  try {
    if (id) {
      await api(`/api/accounts/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('账号已更新');
    } else {
      await api('/api/accounts', { method: 'POST', body: JSON.stringify(payload) });
      toast('账号已新增');
    }
    closeDialog(els.accountDialog);
    await loadAccounts();
  } catch (error) {
    toast(error.message || '保存失败');
  }
}

async function deleteAccount(id) {
  const account = state.accounts.find((item) => item.id === id);
  const email = account?.email || `ID ${id}`;
  if (!confirm(`确定删除账号 ${email} 吗？该操作会同时删除其验证码历史。`)) return;
  try {
    await api(`/api/accounts/${id}`, { method: 'DELETE' });
    setPolling(id, false);
    state.totp.delete(id);
    toast('账号已删除');
    await loadAccounts();
  } catch (error) {
    toast(error.message || '删除失败');
  }
}

async function importAccounts() {
  const text = els.importText.value;
  if (!text.trim()) {
    toast('请先粘贴导入内容');
    return;
  }
  els.btnImport.disabled = true;
  els.btnImport.textContent = '导入中…';
  try {
    const result = await api('/api/import', { method: 'POST', body: JSON.stringify({ text }) });
    const rows = result.skippedRows?.length
      ? `<ul>${result.skippedRows.slice(0, 8).map((row) => `<li>第 ${row.lineNumber} 行：${esc(row.reason)}</li>`).join('')}${result.skippedRows.length > 8 ? `<li>其余 ${result.skippedRows.length - 8} 条未显示</li>` : ''}</ul>`
      : '';
    els.importResult.hidden = false;
    els.importResult.innerHTML = `新增 <strong>${result.added}</strong>，更新 <strong>${result.updated}</strong>，跳过 <strong>${result.skipped}</strong>${rows}`;
    els.importText.value = '';
    toast('导入完成');
    await loadAccounts();
  } catch (error) {
    els.importResult.hidden = false;
    els.importResult.innerHTML = `<span class="result-message error">${esc(error.message || '导入失败')}</span>`;
  } finally {
    els.btnImport.disabled = false;
    els.btnImport.textContent = '开始导入';
  }
}

async function exportAccounts() {
  try {
    const response = await fetch('/api/export');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    els.exportText.value = await response.text();
    showDialog(els.exportDialog);
  } catch (error) {
    toast(error.message || '导出失败');
  }
}

function findAccount(id) {
  return state.accounts.find((account) => account.id === Number(id));
}

els.accountsList.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const id = Number(button.dataset.id || button.closest('.account-card')?.dataset.accountId);

  if (action === 'copy') {
    copyText(button.dataset.copyValue || '', button.dataset.copyLabel || '内容');
    return;
  }
  if (action === 'toggle-password') {
    const input = button.parentElement.querySelector('input');
    const visible = input.type === 'text';
    input.type = visible ? 'password' : 'text';
    button.textContent = visible ? '显示' : '隐藏';
    return;
  }
  if (action === 'copy-totp') {
    const code = document.querySelector(`[data-totp-code="${id}"]`)?.textContent?.trim();
    if (code && /^\d{6}$/.test(code)) copyText(code, '动态码');
    else toast('动态码尚未生成');
    return;
  }
  if (action === 'fetch-code') fetchCode(id);
  if (action === 'detail') openDetail(id);
  if (action === 'edit') openAccountDialog(findAccount(id));
  if (action === 'delete') deleteAccount(id);
});

els.accountsList.addEventListener('change', async (event) => {
  const target = event.target;
  if (target.matches('[data-inline-field]')) {
    const id = Number(target.dataset.id);
    const field = target.dataset.inlineField;
    try {
      await api(`/api/accounts/${id}`, { method: 'PUT', body: JSON.stringify({ [field]: target.value }) });
      toast(field === 'type' ? '类型已更新' : '状态已更新');
      await loadAccounts();
    } catch (error) {
      toast(error.message || '更新失败');
      await loadAccounts();
    }
    return;
  }

  if (target.matches('[data-action="toggle-poll"]')) {
    const id = Number(target.dataset.id);
    setPolling(id, target.checked);
    toast(target.checked ? '已开启自动轮询' : '已关闭自动轮询');
  }
});

els.detailDialog.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action="copy"]');
  if (button) copyText(button.dataset.copyValue || '', button.dataset.copyLabel || '内容');
});

els.searchInput.addEventListener('input', debounce(loadAccounts, 240));
els.typeFilter.addEventListener('change', loadAccounts);
els.statusFilter.addEventListener('change', loadAccounts);
els.btnResetFilters.addEventListener('click', () => {
  els.searchInput.value = '';
  els.typeFilter.value = '';
  els.statusFilter.value = '';
  loadAccounts();
});
els.btnNew.addEventListener('click', () => openAccountDialog());
els.btnExport.addEventListener('click', exportAccounts);
els.btnImport.addEventListener('click', importAccounts);
els.accountForm.addEventListener('submit', saveAccount);
els.btnCopyExport.addEventListener('click', () => copyText(els.exportText.value, '导出文本'));

document.querySelectorAll('[data-close-dialog]').forEach((button) => {
  button.addEventListener('click', () => closeDialog(button.closest('dialog')));
});

document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog(dialog);
  });
});

loadAccounts();
