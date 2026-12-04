import { requestJson, fmtTime, untilText, AdapterError } from './_base.js';

/**
 * ChatGPT / Codex 额度 —— 走 ChatGPT 网页会话凭证
 * ---------------------------------------------------------------
 * Key 输入框里填两种形态之一，自动识别：
 *   1. 登录 ChatGPT 后访问 https://chatgpt.com/api/auth/session 返回的整段 JSON
 *      （含 accessToken / user.email / expires）
 *   2. 光秃秃的 accessToken 字符串（可带 Bearer 前缀）
 *
 * 端点：GET https://chatgpt.com/backend-api/wham/usage
 *   Authorization: Bearer <accessToken>
 * 响应结构对照 token-monitor 的 providers/codex/limits.js（MIT）解析逻辑：
 *   planType + rateLimit.primaryWindow / secondaryWindow
 *   每个窗口：usedPercent / resetsAt / limitWindowSeconds（兼容驼峰与下划线两种命名）
 *   另有 additionalRateLimits[]（按 meteredFeature 分组的附加限额）与 account.email
 *
 * 与其它卡的关键差异：这个端点**完全不返回跨域头**——不像 MiniMax 还有 localhost
 * 白名单，chatgpt.com 在任何源下浏览器直连都会被拦（连 Authorization 头都会触发
 * 预检直接失败），所以必须经用户自部署的转发代理。proxy/worker.js 模板已含规则。
 *
 * 凭证口径：会话 accessToken 是**短效**凭证（网页端会自动续，我们拿到的不会）。
 * 过期后卡片报「凭证无效」，重新打开 chatgpt.com/api/auth/session 复制最新 JSON 即可。
 * 建议粘贴整段 JSON：面板能把 user.email 和 expires 显示在卡上，方便辨认与提醒。
 *
 * 安全边界（与全站一致）：accessToken 等同于该账号内对话与设置的访问权，
 * 只建议查询自己的账号；请求经用户自己的 Worker 明文转发，勿用他人部署的代理。
 */

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

/** Codex 状态视图把 Pro 三档按月费命名（pro→Pro 200 等），来源 token-monitor */
const PLAN_LABELS = {
  free: 'Free',
  plus: 'Plus',
  pro: 'Pro 200',
  prolite: 'Pro 100',
  pro_lite: 'Pro 100',
  'pro-lite': 'Pro 100',
  promax: 'Pro 500',
  pro_max: 'Pro 500',
  'pro-max': 'Pro 500',
  max: 'Max',
  team: 'Team',
  teams: 'Team',
  enterprise: 'Enterprise',
  business: 'Business',
};

function clampPct(n) {
  return Math.min(100, Math.max(0, Math.round(Number(n) || 0)));
}

/** 按窗口秒数取人性化标签；拿不到时长就用 primary/secondary 的约定名 */
function windowLabel(seconds, fallback) {
  const mins = Number(seconds) / 60;
  if (!Number.isFinite(mins) || mins <= 0) return fallback;
  if (mins >= 24 * 28) return '月度窗口';
  if (mins >= 24 * 6 && mins <= 24 * 8) return '每周窗口';
  const h = Math.round(mins / 60);
  return h > 0 ? `${h} 小时窗口` : fallback;
}

function quotaLabel(winLabel) {
  return winLabel.replace('窗口', '额度');
}

function normalizeWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const used = Number(w.usedPercent ?? w.used_percent);
  if (!Number.isFinite(used)) return null;
  const seconds = Number(w.limitWindowSeconds ?? w.limit_window_seconds);
  return {
    used: clampPct(used),
    resetsAt: w.resetsAt ?? w.resetAt ?? w.reset_at ?? null,
    seconds: Number.isFinite(seconds) ? seconds : null,
  };
}

function planLabel(planType) {
  const key = String(planType || '').trim().toLowerCase();
  return PLAN_LABELS[key] || key;
}

/** Key 输入框内容 → { token, session }；兼容整段 JSON 与裸 token */
function extractCredential(raw) {
  const s = String(raw || '').trim();
  if (!s) {
    throw new AdapterError(
      '先填凭证：打开 chatgpt.com/api/auth/session（已登录 ChatGPT）复制整段 JSON，或只粘 accessToken 字符串',
      { code: 'NO_KEY' }
    );
  }

  if (s.startsWith('{')) {
    let obj;
    try {
      obj = JSON.parse(s);
    } catch {
      throw new AdapterError(
        '内容像 JSON 但解析失败。请完整复制 chatgpt.com/api/auth/session 返回的内容（不要截断、不要带多余字符）'
      );
    }
    const token = String(obj.accessToken ?? obj.access_token ?? '').trim();
    if (!token) {
      throw new AdapterError('JSON 里没有 accessToken 字段，这可能不是 ChatGPT 的会话信息', { raw: obj });
    }
    return {
      token: token.replace(/^Bearer\s+/i, ''),
      session: {
        email: String(obj?.user?.email || '').trim(),
        expires: String(obj?.expires || '').trim(),
      },
    };
  }

  return { token: s.replace(/^Bearer\s+/i, ''), session: { email: '', expires: '' } };
}

export default {
  id: 'chatgpt',
  name: 'ChatGPT / Codex',
  vendor: 'OpenAI',
  category: 'subscription',
  keyHint: '粘贴 chatgpt.com/api/auth/session 的 JSON 或 accessToken',
  consoleUrl: 'https://chatgpt.com/api/auth/session',
  note: '订阅制（Codex 口径）：5 小时 + 每周窗口，需自建转发代理',

  helpHtml: `
    <p>这张卡显示 <strong>ChatGPT 订阅在 Codex 口径下的用量</strong>：5 小时窗口、每周窗口的已用百分比与重置时间。不走官方 API Key，而是复用 ChatGPT 网页的会话凭证。</p>

    <h4>三步配置</h4>
    <ol>
      <li><strong>拿凭证</strong>：浏览器登录 chatgpt.com 后，地址栏直接打开 <code>https://chatgpt.com/api/auth/session</code>，会看到一段 JSON。<strong>整段复制</strong>（里面有 accessToken、账号邮箱和过期时间）。</li>
      <li><strong>粘贴</strong>：把 JSON 粘进本服务的 Key 输入框。只粘 accessToken 字符串也可以，但整段 JSON 能让卡片显示账号邮箱与过期时间。</li>
      <li><strong>配代理</strong>：ChatGPT 的接口不允许网页跨域直连，必须部署自己的转发 Worker（仓库 <code>proxy/worker.js</code> 模板已含 chatgpt.com 规则；老部署需要重新粘贴 Deploy 一次），并在设置「转发代理」里填地址。</li>
    </ol>

    <h4>要知道的事</h4>
    <ul>
      <li><strong>会过期</strong>：accessToken 是短效凭证（网页自己会续，我们拿到的不会）。失效后重开 <code>/api/auth/session</code> 复制最新 JSON 再粘一次。</li>
      <li><strong>安全</strong>：这个 token 能读该账号的对话与设置，等同于半把账号钥匙。只查<strong>自己的</strong>账号；请求会明文经过你自己的 Worker，切勿填别人给的代理地址。</li>
      <li><strong>口径</strong>：显示的是 Codex/编码场景的限额窗口，不是 ChatGPT 网页聊天的消息条数。</li>
      <li><strong>非官方玩法</strong>：端点是 ChatGPT 内部接口，OpenAI 改结构或加风控时卡片可能失效，属预期内。</li>
    </ul>
  `,

  async fetchQuota(apiKey) {
    const { token, session } = extractCredential(apiKey);

    let json;
    try {
      json = await requestJson(USAGE_URL, {
        headers: { Authorization: `Bearer ${token}` },
        viaProxy: true,
      });
    } catch (err) {
      if (err.code === 'CORS_BLOCKED') {
        throw new AdapterError(
          'ChatGPT 的接口不允许网页跨域访问（比 MiniMax 更严，连 localhost 都不放行），浏览器直连必然被拦。想用这张卡：把仓库 proxy/worker.js 部署成自己的 Worker（模板已含 chatgpt.com 规则），再在设置「转发代理」里填地址。',
          { code: 'CORS_BLOCKED', raw: err.raw }
        );
      }
      if (err.code === 'AUTH' && /host not allowed|path not allowed/i.test(err.message || '')) {
        throw new AdapterError(
          '你的代理 Worker 拒绝了这次转发（用的是旧版模板，还没有 chatgpt.com 规则）。把仓库最新的 proxy/worker.js 重新粘贴进 Cloudflare Worker 并 Save and Deploy。',
          { code: 'PROXY_OUTDATED', raw: err.raw }
        );
      }
      if (err.code === 'AUTH') {
        throw new AdapterError(
          '会话凭证无效或已过期。accessToken 是短效的：重新打开 https://chatgpt.com/api/auth/session 复制最新 JSON 再粘一次。',
          { code: 'AUTH', raw: err.raw }
        );
      }
      if (err.code === 'BAD_RESPONSE') {
        // OpenAI 对数据中心出口 IP（含 Cloudflare Workers）的 IP 级封锁：返回
        // 「Unable to load site」拦截页（HTML）。requestJson 只截前 500 字符，
        // 拦截页的正文落在更后面，所以用 HTTP 403 + 非 JSON 来识别。
        if (/HTTP 403/.test(err.message || '')) {
          throw new AdapterError(
            'OpenAI 风控拦截了代理服务器的出口 IP（chatgpt.com 对数据中心 IP 段限制严格，Cloudflare Worker 出口在 2026-12 实测被拦）。这张卡暂时无法经 Cloudflare 代理使用，需要换一个干净的出口（如自有 VPS）再试；小米 / MiniMax 不受影响。',
            { code: 'UPSTREAM_BLOCKED', raw: err.raw }
          );
        }
        throw new AdapterError(
          '端点返回了非 JSON（可能是代理错误页）。确认代理地址可用，稍后再试。',
          { code: 'BAD_RESPONSE', raw: err.raw }
        );
      }
      throw err;
    }

    const payload = json && typeof json === 'object' ? json : {};
    const rl = payload.rateLimit ?? payload.rate_limit ?? {};
    const primary = normalizeWindow(rl.primaryWindow ?? rl.primary_window);
    const secondary = normalizeWindow(rl.secondaryWindow ?? rl.secondary_window);

    if (!primary && !secondary) {
      throw new AdapterError(
        '返回里没有限额窗口数据。token 可能有效但该账号没有用量记录，或端点结构已变化',
        { raw: json }
      );
    }

    const main = primary || secondary;
    const mainWin = windowLabel(main.seconds, primary ? '5 小时窗口' : '每周窗口');
    const secWin = windowLabel(secondary?.seconds, '每周窗口');

    const metrics = [];
    const plan = planLabel(payload.planType ?? payload.plan_type ?? payload.account?.planType);
    if (plan) metrics.push({ label: '套餐', value: plan });

    // 主窗口以外的那个窗口（一般是每周）
    const other = primary && secondary ? secondary : primary && !secondary ? null : primary;
    if (other) {
      const otherWin = other === secondary ? secWin : windowLabel(other.seconds, '5 小时窗口');
      metrics.push({
        label: `${otherWin}已用`,
        value: other.used >= 100 ? `${other.used}%（已用尽）` : `${other.used}%`,
      });
      if (other.resetsAt) metrics.push({ label: `${otherWin}重置`, value: fmtTime(other.resetsAt) });
    }

    // 附加限额（如 GPT-5 专项窗口），最多展示两条避免卡片拥挤
    const extras = Array.isArray(payload.additionalRateLimits ?? payload.additional_rate_limits)
      ? payload.additionalRateLimits ?? payload.additional_rate_limits
      : [];
    for (const entry of extras.slice(0, 2)) {
      if (!entry || typeof entry !== 'object') continue;
      const name =
        String(entry.limitName ?? entry.limit_name ?? entry.meteredFeature ?? entry.metered_feature ?? '')
          .trim() || '附加额度';
      const w = normalizeWindow(entry.rateLimit ?? entry.rate_limit ?? {});
      if (w) metrics.push({ label: `${name}窗口已用`, value: `${w.used}%` });
    }

    const email = session.email || String(payload.account?.email || '').trim();
    if (email) metrics.push({ label: '账号', value: email });
    if (session.expires) metrics.push({ label: '凭证过期', value: fmtTime(session.expires) });

    return {
      ok: true,
      level: main.used >= 100 ? 'warn' : 'ok',
      headline: {
        label: `${mainWin}已用`,
        value: main.used,
        unit: '%',
        display: `${main.used}%`,
      },
      metrics,
      progress: { used: main.used, limit: 100, label: quotaLabel(mainWin) },
      note: main.resetsAt ? untilText(main.resetsAt) : '',
      raw: json,
    };
  },
};
