/**
 * Module 面板的转发代理（Cloudflare Worker 模板）— Xiaomi MiMo / MiniMax / ChatGPT 共用
 * ---------------------------------------------------------------
 * 为什么需要它：这些服务的接口都不接受面板源的直接跨域请求——
 *   - 小米：完全不返回 Access-Control-Allow-Origin；
 *   - MiniMax：按 Origin 白名单放行（localhost 可直连，GitHub Pages 等线上源被拦）；
 *   - ChatGPT（2026-12 加入）：/backend-api 不返回任何跨域头，任何源（含 localhost）
 *     都需要经本代理转发会话 accessToken 去调 /wham/usage。
 * 这个 Worker 只做一件事：把请求原样转给目标服务，再把响应原样带回，并补上 CORS 头。
 *
 * 安全边界（部署前请读完）：
 *   1. 你的 API Key 会明文经过这个 Worker。只部署给自己用，或只给信任的人用。
 *   2. 它只允许转发到下面 ALLOWED_HOSTS 里的地址，不会被当成开放代理滥用。
 *   3. 默认不写任何日志。Cloudflare 侧的日志/分析请自行关闭或注意留存策略。
 *   4. 建议把 ALLOWED_ORIGINS 收窄成你自己的面板地址；留 '*' 表示任意网页可调用
 *      （脚本直连仍然拦不住，Origin 白名单只挡别的网页）。
 *
 * 部署：
 *   1. Cloudflare Dashboard → Workers & Pages → Create → Hello World
 *   2. 把本文件内容粘进去，Save and Deploy
 *   3. 得到 https://<名字>.<你的子域>.workers.dev
 *   4. 在 Module 面板「设置 → 转发代理」里填这个地址
 *
 * 国内网络注意：*.workers.dev 域名在国内通常无法直连（实测 2026-12 连接超时）。
 * 解决办法是给 Worker 绑一个你自己的域名（Worker → Settings → Domains & Routes
 * → Add → Custom Domain，DNS 托管在 Cloudflare 的域名都可以），证书自动签发。
 * 例如代理地址从 https://xxx.workers.dev 换成 https://proxy.你的域名，国内即可访问。
 * （已有部署更新时：把本文件重新粘贴 Save and Deploy 即可，地址不变。）
 *
 * 更新提醒：给已部署的 Worker 加新服务商支持时，把新的域名/路径
 * 补进下面两个列表后重新 Deploy 即可（例如后来加进来的 MiniMax）。
 */

/** 只允许转发到这些主机，防止被当开放代理 */
const ALLOWED_HOSTS = [
  'api.xiaomimimo.com',
  'token-plan-cn.xiaomimimo.com',
  // MiniMax（2026-12 加入）：localhost 源可直连；GitHub Pages 等线上源需走本代理
  'api.minimaxi.com',
  'api.minimax.io',
  // ChatGPT（2026-12 加入）：会话 accessToken 查 /wham/usage 用量，任何源都必须经代理
  'chatgpt.com',
];

/** 只允许转发这些路径前缀（两家服务的财务端点） */
const ALLOWED_PATH_PREFIXES = [
  // Xiaomi MiMo
  '/v1/platform/balance',
  '/v1/platform/token_plan',
  '/v1/platform/usage/daily',
  // MiniMax：订阅配额 / 按量余额 / 消费统计
  '/v1/api/openplatform/coding_plan/remains',
  '/account/query_balance',
  '/account/amount',
  // ChatGPT：Codex 口径的用量窗口（只放行这一个读端点，凭据由 Bearer 头携带）
  '/backend-api/wham/usage',
];

/** 允许调用本代理的网页来源；'*' 表示不限制 */
const ALLOWED_ORIGINS = ['*'];

/** 只透传这些请求头，其余一律丢弃 */
const FORWARD_HEADERS = ['authorization', 'api-key', 'accept', 'content-type', 'user-agent'];

/** chatgpt.com 有 IP/指纹风控：无 User-Agent 的请求几乎必被拦截页挡下。
 *  调用方（面板）不发 UA 时，代理替它补一个常见浏览器 UA。 */
const CHATGPT_HOST = 'chatgpt.com';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    const corsHeaders = corsFor(origin);

    // 预检
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': FORWARD_HEADERS.join(', '),
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    if (!originAllowed(origin)) {
      return json({ error: 'origin not allowed' }, 403, corsHeaders);
    }

    // 目标地址放在 ?url= 里
    const target = new URL(request.url).searchParams.get('url');
    if (!target) return json({ error: 'missing ?url=' }, 400, corsHeaders);

    let targetUrl;
    try {
      targetUrl = new URL(target);
    } catch {
      return json({ error: 'bad ?url=' }, 400, corsHeaders);
    }

    if (!ALLOWED_HOSTS.includes(targetUrl.hostname)) {
      return json({ error: 'host not allowed' }, 403, corsHeaders);
    }
    if (!ALLOWED_PATH_PREFIXES.some((p) => targetUrl.pathname.startsWith(p))) {
      return json({ error: 'path not allowed' }, 403, corsHeaders);
    }

    // 组装转发请求
    const headers = new Headers();
    for (const h of FORWARD_HEADERS) {
      const v = request.headers.get(h);
      if (v) headers.set(h, v);
    }
    if (targetUrl.hostname === CHATGPT_HOST && !headers.has('user-agent')) {
      headers.set('user-agent', DEFAULT_UA);
      headers.set('accept-language', 'en-US,en;q=0.9');
    }

    let upstream;
    try {
      upstream = await fetch(targetUrl.toString(), {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
      });
    } catch (e) {
      return json({ error: `upstream fetch failed: ${e.message}` }, 502, corsHeaders);
    }

    // 原样带回响应体与状态码，只补 CORS 头
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'application/json',
        'cache-control': 'no-store',
        ...corsHeaders,
      },
    });
  },
};

function originAllowed(origin) {
  if (ALLOWED_ORIGINS.includes('*')) return true;
  return ALLOWED_ORIGINS.includes(origin);
}

function corsFor(origin) {
  const allow = ALLOWED_ORIGINS.includes('*') ? '*' : origin;
  return { 'Access-Control-Allow-Origin': allow };
}

function json(obj, status, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', ...extra },
  });
}
