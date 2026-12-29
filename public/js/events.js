import { api, closeDialog, copyText, debounce, els, toast } from './core.js';
import { fetchCode } from './code.js';
import { openAccountDialog, openDetail } from './dialogs.js';
import { deleteAccount, exportAccounts, findAccount, importAccounts, saveAccount } from './actions.js';
import { setPolling } from './polling.js';
import { loadAccounts } from './render.js';

export function startApp() {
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
}
