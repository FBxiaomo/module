/**
 * 统一额度契约（纯浏览器版）
 * ---------------------------------------------------------------
 * 每个 adapter 只做一件事：把「某家服务商的一次查询」翻译成下面这个结构。
 * 前端只认这个结构，加新 provider 不需要动 UI 一行代码。
 *
 * 显示口径约定：
 *   - headline 是卡片大数字。百分比一律表示「已用」。
 *   - progress 给 used/limit（原接口给什么就填什么），
 *     前端统一换算成「剩余」显示在额度条上，adapter 不用自己算剩余。
 *   - label 写额度名称（如「账户额度」），前端会拼成「…剩余」。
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

/* ---------------- 可选转发代理 ---------------- */

/**
 * 代理上下文：默认空 = 全部直连。
 * 只有显式声明 viaProxy 的请求（小米财务接口、MiniMax 全部端点）才会改写成
 *   <proxyUrl>/?url=<编码后的目标地址>
 * 由用户自建的 Worker 转发。Key 会明文经过该代理，这是代理的固有代价，
 * 所以设置界面必须把这句话讲清楚，且默认关闭。
 */
let proxyCtx = { url: '' };

export function setProxyContext(ctx) {
  proxyCtx = { url: String(ctx?.url || '').trim().replace(/\/+$/, '') };
}

export function getProxyContext() {
  return proxyCtx;
}

function applyProxy(url, viaProxy) {
  if (!viaProxy || !proxyCtx.url) return url;
  return `${proxyCtx.url}/?url=${encodeURIComponent(url)}`;
}

/**
 * 判断一次 fetch 失败到底是「网络不通」还是「被 CORS 拦截」。
 * 两者在浏览器里都只报 Failed to fetch，但用 no-cors 再探一次能分开：
 * 服务可达时会拿到 opaque 响应（读不到内容，但请求本身成功）。
 */
async function looksLikeCors(url) {
  try {
    await fetch(url, { mode: 'no-cors', method: 'GET', cache: 'no-store' });
    return true;
  } catch {
    return false;
  }
}

/**
 * 浏览器直连各家接口。
 * 已实测：DeepSeek / Moonshot / SiliconFlow / OpenRouter / OpenCode Go 都返回了
 * Access-Control-Allow-Origin，所以静态页可以不经代理直接调用。
 * 小米财务接口未开放跨域，可经用户自建代理（viaProxy: true）转发。
 */
export async function requestJson(url, { method = 'GET', headers = {}, body, viaProxy = false } = {}) {
  const finalUrl = applyProxy(url, viaProxy);
  const throughProxy = viaProxy && !!proxyCtx.url;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(finalUrl, {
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
    if (throughProxy) {
      throw new AdapterError(
        `代理请求失败：连不上 ${proxyCtx.url}，或它拒绝转发。请检查设置里的代理地址是否可用。`,
        { code: 'PROXY' }
      );
    }
    // 区分「服务不让你跨域」和「纯粹连不上」
    if (await looksLikeCors(url)) {
      throw new AdapterError(
        '该服务的接口没有开放跨域（CORS），浏览器不允许网页直接读取。纯静态页面无法绕过，需要服务方放开，或自建代理转发。',
        { code: 'CORS_BLOCKED' }
      );
    }
    throw new AdapterError(`网络请求失败：${err.message}`, { code: 'NETWORK' });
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
