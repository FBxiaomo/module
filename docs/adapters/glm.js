import { requestJson, fmtTime, untilText, AdapterError } from './_base.js';

/**
 * GLM Coding Plan（智谱）—— 订阅制，双端点双窗口
 * ---------------------------------------------------------------
 * 接口情报来自 token-monitor 项目的 zai provider（src/shared/providers/zai/limits.js），
 * 并实测（2026-12）：api.z.ai 与 open.bigmodel.cn 两个域名的财务端点都返回
 * Access-Control-Allow-Origin + credentials，浏览器可以直连。
 *
 *   GET https://api.z.ai/api/monitor/usage/quota/limit        （全球站 Key）
 *   GET https://open.bigmodel.cn/api/monitor/usage/quota/limit （国内站 Key）
 *   GET …/api/biz/subscription/list                            （套餐名与续费时间）
 *
 * 鉴权：Authorization: Bearer <GLM Coding Plan Key>。
 * 注意智谱的鉴权失败是 HTTP 200 + body code=1001，不能只看状态码。
 *
 * 响应结构（token-monitor 的解析逻辑原样移植）：
 *   data.limits[] = {
 *     type: 'TOKENS_LIMIT' | 'CREDIT_LIMIT' | 'TIME_LIMIT',
 *     usage(总量) / remaining / currentValue / percentage,
 *     unit + number（窗口编码：unit 5=分钟, 3=小时, 1=天, 6=周）,
 *     nextResetTime
 *   }
 *   TOKENS/CREDIT 里窗口最短的一条 ≈ 5 小时会话窗，最长的 ≈ 周/月额度；
 *   TIME_LIMIT 是 MCP 调用的月度配额（窗口编码是误导性的 unit=5/number=1，忽略）。
 */

const REGIONS = [
  { id: 'global', label: '全球站', base: 'https://api.z.ai' },
  { id: 'cn', label: '国内站', base: 'https://open.bigmodel.cn' },
];

const QUOTA_PATH = '/api/monitor/usage/quota/limit';
const SUBSCRIPTION_PATH = '/api/biz/subscription/list';

const clampPct = (n) => Math.min(100, Math.max(0, Number(n) || 0));

/** unit+number → 窗口分钟数；编码见文件头注释 */
function windowMinutes(unit, number) {
  const u = Number(unit);
  const n = Number(number);
  if (!Number.isFinite(u) || !Number.isFinite(n) || n <= 0) return null;
  if (u === 5) return n;          // 分钟
  if (u === 3) return n * 60;    // 小时
  if (u === 1) return n * 1440;  // 天
  if (u === 6) return n * 10080; // 周
  return null;
}

/** 已用百分比：优先 usage/remaining/currentValue 自算，字段缺失再退回 percentage */
function usedPercent(limit) {
  const total = Number(limit?.usage);
  const remaining = Number(limit?.remaining);
  const current = Number(limit?.currentValue ?? limit?.current_value);
  if (Number.isFinite(total) && total > 0) {
    let used = null;
    if (Number.isFinite(remaining)) {
      used = Number.isFinite(current) ? Math.max(total - remaining, current) : total - remaining;
    } else if (Number.isFinite(current)) {
      used = current;
    }
    if (used !== null) return clampPct((Math.min(Math.max(used, 0), total) / total) * 100);
  }
  const pct = Number(limit?.percentage ?? limit?.usedPercent ?? limit?.used_percent);
  return Number.isFinite(pct) ? clampPct(pct) : null;
}

/**
 * 两个区域并行都问一遍，谁通了用谁的（智谱的 Key 分站，放错站会 401/5xx）。
 * 都失败时把「优先区域」的错误抛出去。
 */
async function fetchRegion(region, apiKey) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const quotaUrl = region.base + QUOTA_PATH;
  let quota;
  try {
    quota = await requestJson(quotaUrl, { headers });
  } catch (err) {
    return { region, err };
  }
  // HTTP 200 但 body 里带业务错误码（1001=未收到鉴权头/Key 无效等）
  const code = Number(quota?.code);
  if (!Array.isArray(quota?.data?.limits)) {
    const msg = String(quota?.msg || quota?.message || `业务错误码 ${code}`);
    // token-monitor 实测：Key 有效但名下没有订阅时，配额接口答 code 500
    const bizErr = new AdapterError(
      code === 500 ? 'Key 有效，但该账号没有生效中的 Coding Plan（未订阅或已到期）' : `接口返回错误：${msg}`,
      { code: code === 500 ? 'NO_PLAN' : 'AUTH', raw: quota }
    );
    return { region, err: bizErr };
  }

  // 套餐信息是锦上添花，失败不影响主数据
  let subscription = null;
  try {
    subscription = await requestJson(region.base + SUBSCRIPTION_PATH, { headers });
  } catch { /* 拿不到就算了 */ }

  return { region, quota, subscription };
}

function parseSubscription(subscription) {
  const rows = Array.isArray(subscription?.data) ? subscription.data.filter((r) => r && typeof r === 'object') : [];
  if (!rows.length) return { plan: '', renewAt: null };
  const sub = rows.find((r) => r.inCurrentPeriod === true && r.status === 'VALID')
    ?? rows.find((r) => r.inCurrentPeriod === true)
    ?? rows.find((r) => r.status === 'VALID')
    ?? rows[0];
  const plan = String(sub?.product_name || sub?.productName || sub?.plan_name || sub?.planName || '').trim();
  const renewRaw = sub?.next_renew_time ?? sub?.nextRenewTime;
  const renewAt = renewRaw ? new Date(String(renewRaw).replace(' ', 'T')) : null;
  return {
    plan,
    renewAt: renewAt && !Number.isNaN(renewAt.getTime()) ? renewAt.toISOString() : null,
  };
}

export default {
  id: 'glm',
  name: 'GLM Coding Plan',
  vendor: '智谱',
  category: 'subscription',
  keyHint: 'xxxxxxxx.xxxxxxxx（GLM Coding Plan 专用 Key）',
  consoleUrl: 'https://bigmodel.cn/coding-plan/personal/usage',
  note: '订阅制。全球站（z.ai）与国内站（bigmodel.cn）自动识别，双窗口：5 小时 / 周·月',

  async fetchQuota(apiKey) {
    const settled = await Promise.all(REGIONS.map((r) => fetchRegion(r, apiKey)));
    const hit = settled.find((s) => s.quota);
    if (!hit) {
      // 两个站都没通：抛「优先区域」的错误（国内用户多，优先看国内站的诊断）
      const preferred = settled.find((s) => s.region.id === 'cn') || settled[0];
      throw preferred.err;
    }

    const { region, quota, subscription } = hit;
    const { plan, renewAt } = parseSubscription(subscription);

    // 窗口分类：TOKENS/CREDIT_LIMIT 按窗口时长排序 → 最短是会话窗、最长是周/月额度；
    // TIME_LIMIT 是 MCP 月度配额，单列。
    const tokenLimits = [];
    let mcpLimit = null;
    for (const limit of quota.data.limits) {
      if (!limit || typeof limit !== 'object') continue;
      const type = String(limit.type || limit.limit_type || '').trim().toUpperCase();
      const pct = usedPercent(limit);
      if (pct === null) continue;
      if (type === 'TOKENS_LIMIT' || type === 'CREDIT_LIMIT') {
        tokenLimits.push({ limit, pct });
      } else if (type === 'TIME_LIMIT') {
        mcpLimit = { limit, pct };
      }
    }

    if (!tokenLimits.length && !mcpLimit) {
      throw new AdapterError('返回里没有任何可解析的限额窗口，接口结构可能变了', { raw: quota });
    }

    tokenLimits.sort((a, b) => {
      const am = windowMinutes(a.limit.unit, a.limit.number) ?? Number.MAX_SAFE_INTEGER;
      const bm = windowMinutes(b.limit.unit, b.limit.number) ?? Number.MAX_SAFE_INTEGER;
      return am - bm;
    });

    const session = tokenLimits.length >= 2 ? tokenLimits[0]
      : (windowMinutes(tokenLimits[0]?.limit?.unit, tokenLimits[0]?.limit?.number) ?? 0) <= 360
        ? tokenLimits[0] : null;
    const main = tokenLimits.length >= 2 ? tokenLimits[tokenLimits.length - 1]
      : (session ? null : tokenLimits[0]);

    const resetOf = (entry) => {
      const raw = entry?.limit?.nextResetTime ?? entry?.limit?.next_reset_time;
      if (!raw) return null;
      const d = new Date(String(raw).replace(' ', 'T'));
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    };

    const metrics = [];
    if (session) metrics.push({ label: '5 小时窗口已用', value: `${session.pct.toFixed(1)}%` });
    if (mcpLimit) metrics.push({ label: 'MCP 月度已用', value: `${mcpLimit.pct.toFixed(1)}%` });
    if (plan) metrics.push({ label: '套餐', value: plan });
    if (renewAt) metrics.push({ label: '续费时间', value: fmtTime(renewAt) });

    // 主窗口 = 周/月额度（与 OpenCode Go 卡片的「月度已用」同口径）；
    // 极端情况下 TOKENS 窗口全缺失时退到 MCP 窗口，保证一定有主数字
    const mainEntry = main || session || mcpLimit;
    const mainPct = mainEntry.pct;
    const mainReset = mainEntry === session ? (resetOf(session) || renewAt)
      : mainEntry === mcpLimit ? (renewAt)
      : (resetOf(main) || renewAt);
    const mainLabel = mainEntry === session ? '5 小时额度'
      : mainEntry === mcpLimit ? 'MCP 月度额度'
      : '周·月额度';

    const warn = (session && session.pct >= 100) || mainPct >= 100;

    let note = '';
    if (session && session.pct >= 100) note = '5 小时窗口已用尽，等窗口重置后恢复';
    else if (mainReset) note = untilText(mainReset);

    return {
      ok: true,
      level: warn ? 'warn' : 'ok',
      headline: {
        label: `${mainLabel}已用`,
        value: mainPct,
        unit: '%',
        display: `${mainPct.toFixed(1)}%`,
      },
      metrics: [...metrics, { label: '站点', value: region.label }],
      progress: { used: mainPct, limit: 100, label: mainLabel },
      note,
      raw: { region: region.id, quota, subscription },
    };
  },
};
