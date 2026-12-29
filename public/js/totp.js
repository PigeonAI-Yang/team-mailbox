import { api, state } from './core.js';

export function updateTotpDom(id) {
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

export async function refreshTotp(id) {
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
