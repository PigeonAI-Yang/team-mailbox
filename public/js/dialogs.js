import { TYPE_LABELS, STATUS_LABELS, api, els, esc, showDialog } from './core.js';

export function openAccountDialog(account = null) {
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

export function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false });
}

export function renderHistory(history) {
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

export async function openDetail(id) {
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
