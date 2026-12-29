import { api, closeDialog, els, esc, showDialog, state, toast } from './core.js';
import { setPolling } from './polling.js';
import { loadAccounts } from './render.js';

export async function saveAccount(event) {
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

export async function deleteAccount(id) {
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

export async function importAccounts() {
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

export async function exportAccounts() {
  try {
    const response = await fetch('/api/export');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    els.exportText.value = await response.text();
    showDialog(els.exportDialog);
  } catch (error) {
    toast(error.message || '导出失败');
  }
}

export function findAccount(id) {
  return state.accounts.find((account) => account.id === Number(id));
}
