export const state = {
  accounts: [],
  stats: { total: 0, byStatus: {} },
  totp: new Map(),
  totpLoading: new Set(),
  polling: new Map(),
};

export const els = {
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

export const TYPE_LABELS = { icloud: 'iCloud', outlook: 'Outlook', other: '其他' };
export const STATUS_LABELS = { normal: '正常', pending: '待验证', limited: '限流', disabled: '停用' };

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => els.toast.classList.remove('visible'), 2400);
}

export async function copyText(text, label = '内容') {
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

export async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...((options.method || 'GET').toUpperCase() !== 'GET' && (options.method || 'GET').toUpperCase() !== 'HEAD' ? { 'content-type': 'application/json' } : {}),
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

export function debounce(fn, delay = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

export function showDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}

export function closeDialog(dialog) {
  if (dialog.open) dialog.close();
}
