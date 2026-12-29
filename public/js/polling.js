import { state } from './core.js';
import { fetchCode } from './code.js';

export function pollKey(id) {
  return `team-mailbox:poll:${id}`;
}

export function setPolling(id, enabled, { immediate = true } = {}) {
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

export function restorePolling() {
  for (const account of state.accounts) {
    if (account.hasApi && localStorage.getItem(pollKey(account.id)) === '1') {
      setPolling(account.id, true, { immediate: false });
    }
    if (!account.hasApi && state.polling.has(account.id)) setPolling(account.id, false);
  }
}
