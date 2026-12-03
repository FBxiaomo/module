import { requestJson, money, AdapterError } from './_base.js';

/**
 * Xiaomi MiMo
 * ---------------------------------------------------------------
 * 一个入口，两种 Key，按前缀自动分发：
 *   sk-...  按量充值 → 余额 + 近 N 天已用金额
 *   tp-...  Token Plan → 积分余量
 *
 * 卡面统一用中性标签，不标注当前是哪种计费方式；
 * 填哪种 Key，卡片就展示哪种数据。
 *
 * 接口（均为官方 OpenAPI）：
 *   GET https://api.xiaomimimo.com/v1/platform/balance
 *   GET https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan
 *   GET https://api.xiaomimimo.com/v1/platform/usage/daily?start_date=&end_date=
 *
 * 注意：这三个财务端点目前**没有返回 Access-Control-Allow-Origin**，
 * 浏览器直连会被 CORS 拦截（实测于 2026-12，从 GitHub Pages 源发起为 Failed to fetch）。
 * 适配器已按官方文档写全，一旦小米开放跨域即可直接使用，无需改代码。
 *
 * 交叉佐证（来自 token-monitor 项目的 provider notes，docs/providers/mimo.md）：
 *   - 他们实测推理 sk- Key 不授权 Console 私有账务路由（404/401）——官方 key-auth 的
 *     账务 OpenAPI 是 2026-11-03 V2.2.0 才上线的「新口子」，与 Console Cookie 那套
 *     私有接口（api-platform_serviceToken）是两条路。我们只走官方 OpenAPI，不碰 Cookie。
 *   - Console 私有 /usage 有 costUsage.totalCost / currentMonthCost 但无日/周汇总；
 *     官方 /usage/daily 是它的公开版，按日给 consumed_amount，需自行汇总（已实现）。
 *   - tp- 响应的 period.start_at/end_at 是 UTC "YYYY-MM-DD HH:mm:ss"（无时区后缀），
 *     上面代码已按此解析；若官方将来补充订阅重置时间字段（Desktop 私有接口有
 *     nextResetTime），可加进 metrics。
 */

const API_BASE = 'https://api.xiaomimimo.com/v1/platform';
const TP_BASE = 'https://token-plan-cn.xiaomimimo.com/v1/platform';

/** 拉近 N 天的消费合计；区间接口上限 31 天 */
const USAGE_DAYS = 30;

/** 支持 api-key 与 Bearer 两种认证，这里统一用 Bearer */
const auth = (apiKey) => ({ Authorization: `Bearer ${apiKey}` });

/** 取 UTC 自然日 YYYY-MM-DD */
function utcDay(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400_000);
  return d.toISOString().slice(0, 10);
}

/** 金额格式化：接口给 6 位小数的字符串，按看到的精度展示 */
function amountText(v, unit = 'CNY') {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '—');
  // 金额很小时保留 4 位，避免 ¥0.00 看不出消耗
  if (n !== 0 && Math.abs(n) < 1) return `${money(0, unit).replace(/0\.00$/, '')}${n.toFixed(4)}`;
  return money(n, unit);
}

/** Token Plan：积分余量 */
async function fetchTokenPlan(apiKey) {
  let json;
  try {
    json = await requestJson(`${TP_BASE}/token_plan`, { headers: auth(apiKey), viaProxy: true });
  } catch (err) {
    // Key 有效但名下没有生效中的 Token Plan（未开通/已过期/已退订）——不是凭证问题
    if (err.code === 'AUTH' && /no active token plan/i.test(err.message || '')) {
      throw new AdapterError('Key 有效，但该账号没有生效中的 Token Plan（未开通或已过期）', {
        code: 'NO_PLAN',
        raw: err.raw,
      });
    }
    throw err;
  }
  const q = json.quota || {};
  const total = Number(q.total_credits);
  const used = Number(q.used_credits);
  const remain = Number(q.remaining_credits);

  if (!Number.isFinite(total) || !Number.isFinite(used)) {
    throw new AdapterError('返回里没有 quota 积分字段，接口结构可能变了', { raw: json });
  }

  const pct = total > 0 ? (remain / total) * 100 : 0;
  const period = json.period || {};
  const endAt = period.end_at ? period.end_at.replace(' ', 'T') + 'Z' : null;

  return {
    ok: true,
    headline: {
      label: '可用额度',
      value: Number.isFinite(remain) ? remain : total - used,
      unit: '积分',
      display: Number(Number.isFinite(remain) ? remain : total - used).toLocaleString('zh-CN'),
    },
    metrics: [
      { label: '已用', value: Number(used).toLocaleString('zh-CN') },
      { label: '总额度', value: Number(total).toLocaleString('zh-CN') },
      ...(endAt ? [{ label: '周期结束', value: endAt.slice(0, 10) }] : []),
    ],
    progress: total > 0 ? { used, limit: total, label: '' } : null,
    note: json.auto_renew === false ? '当前周期未开自动续费' : '',
    raw: json,
  };
}

/** 按量计费：余额 + 近 30 天消费 */
async function fetchPayAsYouGo(apiKey) {
  const headers = auth(apiKey);
  const [balRes, usageRes] = await Promise.allSettled([
    requestJson(`${API_BASE}/balance`, { headers, viaProxy: true }),
    requestJson(`${API_BASE}/usage/daily?start_date=${utcDay(-USAGE_DAYS)}&end_date=${utcDay(0)}`, { headers, viaProxy: true }),
  ]);

  if (balRes.status === 'rejected') throw balRes.reason;
  const json = balRes.value;
  const info = (Array.isArray(json.balance_infos) && json.balance_infos[0]) || {};
  const total = Number(info.total_available);
  const unit = info.currency || 'CNY';

  if (!Number.isFinite(total)) {
    throw new AdapterError('返回里没有 balance_infos，接口结构可能变了', { raw: json });
  }

  const cash = Number(info.cash_balance);
  const gift = Number(info.gift_balance);
  const frozen = Number(info.frozen_balance);

  // 近 N 天消费合计（接口按模型/插件分记录，需要自己汇总）
  let spent = null;
  if (usageRes.status === 'fulfilled') {
    const rows = Array.isArray(usageRes.value?.data) ? usageRes.value.data : [];
    spent = rows.reduce((sum, r) => sum + (Number(r.consumed_amount) || 0), 0);
  }

  const metrics = [];
  if (Number.isFinite(cash)) metrics.push({ label: '现金余额', value: money(cash, unit) });
  if (Number.isFinite(gift)) metrics.push({ label: '赠金余额', value: money(gift, unit) });
  if (Number.isFinite(frozen) && frozen > 0) metrics.push({ label: '冻结金额', value: money(frozen, unit) });
  if (spent !== null) metrics.push({ label: `近 ${USAGE_DAYS} 天已用`, value: amountText(spent, unit) });

  return {
    ok: true,
    headline: { label: '可用额度', value: total, unit, display: money(total, unit) },
    metrics,
    progress: null,
    note: spent === null ? '日用量接口没返回（可能未开放或暂无可查区间）' : '',
    raw: { balance: json, usage: usageRes.status === 'fulfilled' ? usageRes.value : null },
  };
}

export default {
  id: 'mimo',
  name: 'Xiaomi MiMo',
  vendor: '小米',
  category: 'api',
  keyHint: 'sk-... 或 tp-...',
  consoleUrl: 'https://platform.xiaomimimo.com/console/api-keys',
  note: '按 Key 前缀自动识别：sk-（按量）/ tp-（Token Plan）',

  async fetchQuota(apiKey) {
    // Token Plan 专用 Key 以 tp- 开头，走积分接口；其余按量计费走余额
    try {
      if (String(apiKey).startsWith('tp-')) return await fetchTokenPlan(apiKey);
      return await fetchPayAsYouGo(apiKey);
    } catch (err) {
      // 直连被 CORS 拦（没配代理的默认场景）：把「为什么」升格成「怎么办」，
      // 给陌生访客一条可执行的路径，而不是一句解释。
      if (err.code === 'CORS_BLOCKED') {
        throw new AdapterError(
          '小米的财务接口未开放跨域，浏览器直连被拦。想用这张卡：部署自己的转发代理'
          + '（仓库 proxy/worker.js 模板，Cloudflare 上约两分钟），然后在设置「转发代理」里填地址。'
          + '详见 README「可选转发代理」一节。',
          { code: 'CORS_BLOCKED', raw: err.raw }
        );
      }
      throw err;
    }
  },
};
