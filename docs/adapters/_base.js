/**
 * 统一额度契约（纯浏览器版）
 * ---------------------------------------------------------------
 * 每个 adapter 只做一件事：把「某家服务商的一次查询」翻译成下面这个结构。
 * 前端只认这个结构，加新 provider 不需要动 UI 一行代码。
 *
 * {
 *   ok: boolean,
 *   level?: 'ok'|'warn',
 *   headline: { label: string, value: number|null, unit: 'CNY'|'USD'|'%'|string, display: string },
 *   metrics:  [{ label: string, value: string }],
 *   progress: { used: number, limit: number, label?: string } | null,
 *   note:     string,
 *   raw:      any
 * }
 */

export class AdapterError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'AdapterError';
    this.code = options.code || 'FETCH_FAILED';
    this.raw = options.raw;
  }
}

const TIMEOUT_MS = 15_000;

/**
 * 浏览器直连各家接口。
 * 已实测：DeepSeek / Moonshot / SiliconFlow / OpenRouter / OpenCode Go 都返回了
 * Access-Control-Allow-Origin，所以静态页可以不经代理直接调用。
 * 若某家将来收紧 CORS，会落到 NETWORK 错误，此时提示用户改用「手动录入」。
 */
export async function requestJson(url, { method = 'GET', headers = {}, body } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      body,
      signal: ctrl.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new AdapterError(`请求超时（${TIMEOUT_MS / 1000}s），网络可能不通`, { code: 'TIMEOUT' });
    }
    throw new AdapterError(`网络请求失败：${err.message}（也可能是该服务不允许跨域）`, {
      code: 'NETWORK',
    });
  }
  clearTimeout(timer);

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new AdapterError(`返回的不是 JSON（HTTP ${res.status}）`, {
      code: 'BAD_RESPONSE',
      raw: text.slice(0, 500),
    });
  }

  if (!res.ok) {
    const errObj = json && json.error;
    const msg =
      (errObj && typeof errObj === 'object' && (errObj.message || errObj.type)) ||
      (typeof errObj === 'string' ? errObj : '') ||
      (json && (json.message || json.msg)) ||
      `HTTP ${res.status}`;
    throw new AdapterError(
      res.status === 401 || res.status === 403 ? `鉴权失败：${msg}` : `接口返回错误：${msg}`,
      { code: res.status === 401 || res.status === 403 ? 'AUTH' : 'HTTP', raw: json }
    );
  }
  return json;
}

export const CURRENCY_SYMBOL = { CNY: '¥', USD: '$', EUR: '€' };

/** ISO 时间 → 本地「M月D日 HH:mm」 */
export function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 剩余多久，用于额度重置提示 */
export function untilText(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const mins = Math.round((d.getTime() - Date.now()) / 60000);
  if (mins <= 0) return '即将重置';
  if (mins < 60) return `${mins} 分钟后重置`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} 小时后重置`;
  return `${Math.floor(h / 24)} 天后重置`;
}

export function money(value, unit = 'CNY') {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value ?? '—');
  const sym = CURRENCY_SYMBOL[unit] || '';
  return `${sym}${n.toFixed(2)}`;
}
