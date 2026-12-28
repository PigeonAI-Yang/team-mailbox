import { addCodeHistory } from './db.js';

function normalizeText(value) {
  if (value === undefined || value === null) return '';
  return String(value);
}

function truncate(text, length = 240) {
  const value = String(text || '');
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

export async function fetchCodeForAccount(db, account, fetchImpl = fetch) {
  const finish = (result) => {
    addCodeHistory(db, account.id, result);
    return result;
  };

  if (!account?.api_url) {
    return { success: false, code: '', loginUrl: '', type: '', message: '该账号没有配置接码 API 链接', skipped: true };
  }

  let url;
  try {
    url = new URL(account.api_url);
  } catch {
    return finish({ success: false, code: '', loginUrl: '', type: '', message: '接码 API 链接不是有效 URL' });
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return finish({ success: false, code: '', loginUrl: '', type: '', message: '接码 API 链接仅支持 http/https' });
  }

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    });
    const bodyText = await response.text();
    let data;
    try {
      data = JSON.parse(bodyText);
    } catch {
      data = { success: false, message: `对方未返回 JSON：${truncate(bodyText)}` };
    }

    const result = {
      success: response.ok && data?.success === true,
      code: normalizeText(data?.code),
      loginUrl: normalizeText(data?.login_url),
      type: normalizeText(data?.type),
      message: normalizeText(data?.message) || (response.ok ? '' : `HTTP ${response.status}`),
      httpStatus: response.status,
      email: normalizeText(data?.email),
    };
    return finish(result);
  } catch (error) {
    return finish({
      success: false,
      code: '',
      loginUrl: '',
      type: '',
      message: `请求失败：${error?.message || error}`,
    });
  }
}
