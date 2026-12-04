import { requestJson, money, AdapterError } from './_base.js';

/**
 * 自定义余额接口 —— 一个通用 adapter 覆盖所有「给个 URL 就能查」的服务
 * ---------------------------------------------------------------
 * 思路借鉴 token-monitor 的 thirdparty provider（Custom balance endpoint）：
 * 不可能为每家中转站 / 私有部署写适配，那就把「端点 + 取值路径」开放给用户填，
 * New API / One API 及其各种 fork、自建网关都能用这一张卡。
 *
 * 用户在设置里填：
 *   基础 URL   https://你的中转站
 *   路径       /user/balance（默认，DeepSeek 风格）或 /api/user/self（New API）
 *   鉴权       Bearer / X-Api-Key / 无
 *   取值路径   data.balance、balance_infos.0.total_available …（数字段下标）
 *   换算除数   New API 的 quota 字段除以 500000 = 美元；一般填 1
 *   币种       CNY / USD / 任意标签
 *
 * Key 输入框里放该接口要求的令牌。
 * 安全校验（对齐 token-monitor 的做法）：
 *   - 只允许 http(s)，不允许 user:pass@host
 *   - 路径必须以 / 开头，不含反斜杠与 .. 段
 *   - 取值路径逐段校验，拒绝 __proto__ / constructor / prototype
 */

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) throw new AdapterError('先填基础 URL（设置里这个账号的「基础 URL」）', { code: 'NO_FIELDS' });
  let u;
  try { u = new URL(s); } catch { throw new AdapterError('基础 URL 不是合法地址'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new AdapterError('基础 URL 必须以 http:// 或 https:// 开头');
  if (u.username || u.password || u.search || u.hash) throw new AdapterError('基础 URL 里不要带账号密码、查询串或锚点');
  u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString().replace(/\/$/, '');
}

function normalizePath(raw) {
  let s = String(raw || '').trim() || '/user/balance';
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\')) {
    throw new AdapterError('路径必须以 / 开头，且不含反斜杠');
  }
  const segments = s.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '.' || seg === '..')) throw new AdapterError('路径里不允许 . 或 .. 段');
  return s;
}

function readJsonPath(payload, path) {
  const segments = String(path || '').trim().split('.').filter(Boolean);
  let cur = payload;
  for (const seg of segments) {
    if (!/^[A-Za-z0-9_-]+$/.test(seg) || BLOCKED_KEYS.has(seg)) {
      throw new AdapterError(`取值路径里有非法段：「${seg}」`);
    }
    if (cur === null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (Object.prototype.hasOwnProperty.call(cur, seg)) {
      cur = cur[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

function authHeaders(mode, apiKey) {
  const key = String(apiKey || '').trim();
  if (mode === 'none') return {};
  if (!key) throw new AdapterError('这个接口需要令牌，但 Key 是空的', { code: 'NO_KEY' });
  if (mode === 'x-api-key') return { 'X-Api-Key': key };
  return { Authorization: `Bearer ${key}` };
}

export default {
  id: 'custom',
  name: '自定义余额接口',
  vendor: 'Custom',
  category: 'api',
  keyHint: '该接口要求的访问令牌（无鉴权接口可留空）',
  consoleUrl: '',
  note: '填 URL + 取值路径，任何余额 JSON 都能上卡。New API：路径 /api/user/self、取值 data.quota、除数 500000、币种 USD',
  allowEmptyKey: true,

  /**
   * 填写教程：声明了该字段的 adapter 会在设置里出现「填写教程」入口，
   * 点击弹出教程弹窗。内容是本仓库自己写的静态 HTML（与 index.html 同级信任），
   * 所以 app.js 直接 innerHTML 注入、不过 esc。
   */
  helpHtml: `
    <p>一张「万能兜底卡」：填 <strong>URL + 取值路径</strong>，任何返回余额 JSON 的接口都能上卡——New API / One API 及各种 fork 的中转站、自建网关等，不必等专属适配器。</p>

    <h4>四步配置</h4>
    <ol>
      <li><strong>找到余额接口</strong>：打开中转站控制台，按 F12 → Network（网络），刷新页面，找出返回余额数字的请求（New API 是 <code>/api/user/self</code>）。把它的地址拆成两半填：域名 →「基础 URL」，路径 →「路径」。</li>
      <li><strong>选鉴权方式</strong>：看该请求的 Request Headers。带 <code>Authorization: Bearer xxx</code> → Bearer；带 <code>X-Api-Key</code> → X-Api-Key；都不带 → 无。令牌填在 Key 输入框——注意：中转站这里要填<strong>用户中心的访问令牌（Access Token）</strong>，不是 sk- 开头的调用 Key。</li>
      <li><strong>填取值路径</strong>：从返回 JSON 的顶层开始，一层层点到余额数字，用 <code>.</code> 连接；数字在数组里就加下标。例：<code>data.quota</code>、<code>balance_infos.0.total_available</code>。</li>
      <li><strong>换算与币种</strong>：显示值 = 原始数字 ÷ 换算除数。New API 的 <code>quota</code> 要 ÷500000 才是美元；一般填 1。</li>
    </ol>

    <h4>常见服务对照</h4>
    <table>
      <thead><tr><th>服务</th><th>路径</th><th>取值路径</th><th>除数</th><th>币种</th></tr></thead>
      <tbody>
        <tr><td>New API / One API</td><td><code>/api/user/self</code></td><td><code>data.quota</code></td><td>500000</td><td>USD</td></tr>
        <tr><td>DeepSeek 风格</td><td><code>/user/balance</code></td><td><code>data.balance</code></td><td>1</td><td>CNY</td></tr>
        <tr><td>SiliconFlow 风格</td><td><code>/v1/user/info</code></td><td><code>data.balance</code></td><td>1</td><td>CNY</td></tr>
      </tbody>
    </table>
    <p>同一家可以加多个账号（比如几个不同的中转站域名），每个账号各出一张卡。</p>

    <h4>出错了怎么排</h4>
    <ul>
      <li><strong>按「取值路径」没取到数字</strong> → 失败卡片上展开「原始返回」，对照真实 JSON 的字段名改取值路径。</li>
      <li><strong>接口未开放跨域</strong> → 该站没允许浏览器直接读取（CORS）。纯静态页面绕不过，只能请站方放开；设置里的「转发代理」目前仅对小米接口生效，帮不了自定义接口。</li>
      <li><strong>凭证无效</strong> → 大概率把 sk- 调用 Key 当成了访问令牌；去中转站「个人设置 / 访问令牌」页面生成 Access Token 再填。</li>
      <li><strong>返回的不是 JSON</strong> → 「路径」可能填成了网页地址；余额接口一般以 <code>/api/</code> 开头且返回 JSON。</li>
    </ul>
    <p>安全提示：基础 URL 与各项参数随账号明文存在本机，令牌仍单独加密存储。只填自己信任的站点——令牌会从你的浏览器直接发往该地址。</p>
  `,

  /** 这些字段会出现在设置表单里，随账号明文存储（URL 不是机密，Key 仍单独加密） */
  accountFields: [
    { name: 'baseUrl', label: '基础 URL', placeholder: 'https://你的中转站', required: true },
    { name: 'path', label: '路径', placeholder: '/user/balance（默认）' },
    { name: 'authMode', label: '鉴权', type: 'select', options: ['bearer', 'x-api-key', 'none'], default: 'bearer' },
    { name: 'jsonPath', label: '取值路径', placeholder: '如 data.balance / balance_infos.0.total_available', required: true },
    { name: 'divisor', label: '换算除数', placeholder: '1（New API 的 quota 填 500000）', default: '1' },
    { name: 'unit', label: '币种/单位', placeholder: 'CNY（默认）', default: 'CNY' },
  ],

  async fetchQuota(apiKey, fields = {}) {
    const base = normalizeBaseUrl(fields.baseUrl);
    const path = normalizePath(fields.path);
    const jsonPath = String(fields.jsonPath || '').trim();
    if (!jsonPath) {
      throw new AdapterError('先填「取值路径」——告诉面板余额数字在返回 JSON 的哪个字段里', { code: 'NO_FIELDS' });
    }
    const divisor = Number(fields.divisor);
    if (!Number.isFinite(divisor) || divisor <= 0) {
      throw new AdapterError('换算除数必须是正数（一般填 1）');
    }
    const unit = String(fields.unit || '').trim() || 'CNY';

    const url = base + path;
    const json = await requestJson(url, { headers: authHeaders(fields.authMode, apiKey) });

    const raw = readJsonPath(json, jsonPath);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new AdapterError(
        `按「${jsonPath}」没取到数字（拿到的是 ${raw === undefined ? '空' : typeof raw}）。检查取值路径，或展开原始返回对照字段名`,
        { code: 'BAD_PATH', raw: json }
      );
    }

    const value = raw / divisor;
    const isMoney = ['CNY', 'USD', 'EUR'].includes(unit);
    const display = isMoney
      ? money(value, unit)
      : `${Number.isInteger(value) ? value.toLocaleString('zh-CN') : value.toFixed(2)}${unit === '%' ? '%' : ''}`;

    const host = new URL(base).host;
    const metrics = [];
    if (divisor !== 1) metrics.push({ label: '原始值', value: raw.toLocaleString('zh-CN') });
    metrics.push({ label: '接口', value: host });

    return {
      ok: true,
      headline: { label: '余额', value, unit, display },
      metrics,
      progress: null,
      note: '',
      raw: json,
    };
  },
};
