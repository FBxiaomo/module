/**
 * Module 面板的 Xiaomi MiMo—小米 转发代理（Cloudflare Worker 模板）
 * ---------------------------------------------------------------
 * 为什么需要它：小米的财务接口（/platform/balance、/platform/token_plan、
 * /platform/usage/daily）没有返回 Access-Control-Allow-Origin，浏览器里的
 * 纯静态页面无法直连。这个 Worker 只做一件事：把请求原样转给小米，再把响应
 * 原样带回，并补上 CORS 头。
 *
 * 安全边界（部署前请读完）：
 *   1. 你的小米 API Key 会明文经过这个 Worker。只部署给自己用，或只给信任的人用。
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
 */

/** 只允许转发到这些主机，防止被当开放代理 */
const ALLOWED_HOSTS = [
  'api.xiaomimimo.com',
  'token-plan-cn.xiaomimimo.com',
];

/** 只允许转发这些路径前缀（小米财务相关端点） */
const ALLOWED_PATH_PREFIXES = [
  '/v1/platform/balance',
  '/v1/platform/token_plan',
  '/v1/platform/usage/daily',
];

/** 允许调用本代理的网页来源；'*' 表示不限制 */
const ALLOWED_ORIGINS = ['*'];

/** 只透传这些请求头，其余一律丢弃 */
const FORWARD_HEADERS = ['authorization', 'api-key', 'accept', 'content-type'];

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
