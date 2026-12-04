import { requestJson, money, fmtTime, untilText, AdapterError } from './_base.js';

/**
 * MiniMax —— 一个入口，两种账号，自动识别
 * ---------------------------------------------------------------
 * 接口情报来自 token-monitor 项目的 minimax provider（src/shared/providers/minimax/limits.js）。
 *
 * 跨域（2026-12 三源对照实测）：MiniMax 网关按 Origin 白名单放行——
 *   http://localhost:<任意端口>  → 反射 ACAO，浏览器直连可用 ✓
 *   http://127.0.0.1:5173       → 不返回 CORS 头，被拦 ✗
 *   https://example.com 等外部源 → 同样被拦 ✗（GitHub Pages 部署也会中招）
 * 因此本地预览务必用 localhost 打开；线上源必须走自建转发代理。
 * 请求统一 viaProxy：没配代理 = 直连，配了 = 走 proxy/worker.js
 * （Worker 模板里需把 MiniMax 域名加进 ALLOWED_HOSTS）。
 *
 *   订阅（MiniMax Code / Coding Plan）：
 *     GET https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains   （国内）
 *     GET https://api.minimax.io/v1/api/openplatform/coding_plan/remains    （国际）
 *     → data.model_remains[] 里 model_name='general' 一行：
 *       current_interval_remaining_percent（5h）/ current_weekly_remaining_percent（周）
 *       + end_time / weekly_end_time（毫秒时间戳）。status=3 表示不限量。
 *
 *   按量计费：
 *     GET https://api.minimaxi.com/account/query_balance （国内，CNY）
 *     GET https://api.minimax.io/account/query_balance   （国际，USD）
 *     → available_amount（可用余额，不是 cash_balance 单项）
 *
 *   消费统计（可选增强，接口情报同出 token-monitor 的 minimaxCashSpend）：
 *     GET https://api.minimaxi.com/account/amount （国内）
 *     GET https://api.minimax.io/account/amount   （国际）
 *     ?page=1&limit=10&aggregate=true&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD
 *     → consume_cash_sum，口径是折前现金消费（不含代金券）。
 *     今日 = [今天,今天]、本周 = [今天−6,今天]、本月 = [1号,今天]，
 *     日期用本地日历日。业务码非 0 或字段缺失就静默跳过，绝不让它拖垮余额主数据。
 *
 * 鉴权都是 Authorization: Bearer <Key>。业务错误藏在 HTTP 200 里：
 *   base_resp.status_code != 0（1004 ≈ Key 无效/站点不符；2062 = 该组无订阅）。
 * 先按订阅查，查不出窗口再按余额查，两张卡的数据口径自动对上 Key 的实际类型。
 */

const REGIONS = [
  { id: 'cn', label: '国内站', currency: 'CNY', remains: 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains', balance: 'https://api.minimaxi.com/account/query_balance', amount: 'https://api.minimaxi.com/account/amount' },
  { id: 'intl', label: '国际站', currency: 'USD', remains: 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains', balance: 'https://api.minimax.io/account/query_balance', amount: 'https://api.minimax.io/account/amount' },
];

const headers = (apiKey) => ({ Authorization: `Bearer ${apiKey}` });

/** MiniMax 的 HTTP 200 + base_resp 业务码 → AdapterError */
function bizError(json, regionLabel) {
  const code = Number(json?.base_resp?.status_code);
  const msg = String(json?.base_resp?.status_msg || `业务错误码 ${code}`);
  // 2062 特指「这个 Key 所属的组没有订阅」，Key 本身没问题
  if (code === 2062) {
    return new AdapterError(`${regionLabel}：该 Key 名下没有生效中的 Coding Plan`, { code: 'NO_PLAN', raw: json });
  }
  // 1004 的文案是 "cookie is missing"，实际含义就是鉴权不通过（Key 无效或站点不符）
  return new AdapterError(`${regionLabel}：${msg}`, { code: 'AUTH', raw: json });
}

function msToIso(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** model_remains 行集合；嵌套与顶层两种包裹都认 */
function readRows(json) {
  if (json?.data && Array.isArray(json.data.model_remains)) return json.data.model_remains;
  if (Array.isArray(json?.model_remains)) return json.model_remains;
  return null;
}

/** 订阅视图：general 桶的 5h + 周两个窗口 */
function parseCodingPlan(json, region) {
  const rows = readRows(json);
  if (!rows) return null;
  const general = rows.find((r) => r?.model_name === 'general') || null;
  if (!general) return null;

  const windows = [];
  for (const [prefix, label, resetField] of [
    ['current_interval', '5 小时窗口', 'end_time'],
    ['current_weekly', '本周额度', 'weekly_end_time'],
  ]) {
    const remaining = Number(general[`${prefix}_remaining_percent`]);
    if (!Number.isFinite(remaining)) continue;
    const unlimited = Number(general[`${prefix}_status`]) === 3 && remaining >= 100;
    if (unlimited) continue; // 不限量就不画这个窗口
    const resetsAt = msToIso(general[resetField]);
    windows.push({
      label,
      used: Math.min(100, Math.max(0, 100 - remaining)),
      resetsAt,
    });
  }
  return windows.length ? { windows, region } : null;
}

/** 按量视图：可用余额 */
function parseBalance(json, region) {
  const amount = Number(json?.available_amount);
  if (!Number.isFinite(amount)) return null;
  return { amount, region };
}

async function fetchRegion(region, apiKey) {
  try {
    const json = await requestJson(region.remains, { headers: headers(apiKey), viaProxy: true });
    const code = Number(json?.base_resp?.status_code);
    if (code !== 0) return { region, err: bizError(json, region.label) };
    const parsed = parseCodingPlan(json, region);
    if (parsed) return { region, codingPlan: parsed };
    // 窗口解析不出来（比如按量 Key 打到订阅接口，行为未知）→ 交给余额兜底
    return { region, err: new AdapterError(`${region.label}：订阅配额无可解析数据`, { code: 'NO_PLAN', raw: json }) };
  } catch (err) {
    return { region, err };
  }
}

async function fetchBalanceRegion(region, apiKey) {
  try {
    const json = await requestJson(region.balance, { headers: headers(apiKey), viaProxy: true });
    const code = Number(json?.base_resp?.status_code);
    if (code !== 0) return { region, err: bizError(json, region.label) };
    const parsed = parseBalance(json, region);
    if (!parsed) return { region, err: new AdapterError(`${region.label}：返回里没有 available_amount 字段`, { raw: json }) };
    return { region, balance: parsed };
  } catch (err) {
    return { region, err };
  }
}

/* ---------------- 消费统计（可选增强） ---------------- */

/** 本地日历日 YYYY-MM-DD（en-CA locale 恰好就是这个格式） */
function dayStr(d) {
  return d.toLocaleDateString('en-CA');
}

/** 金额很小时保留 4 位小数，避免 ¥0.00 看不出有消耗（口径同小米卡的 amountText） */
function spendText(v, unit) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '—');
  if (n !== 0 && Math.abs(n) < 1) return `${money(0, unit).replace(/0\.00$/, '')}${n.toFixed(4)}`;
  return money(n, unit);
}

/**
 * 今日 / 本周 / 本月 的现金消费（consume_cash_sum，折前口径，不含代金券）。
 * 三个区间各自独立请求、独立容错：失败或业务码非 0 的区间直接不出指标，
 * 绝不抛错——余额主数据不能被可选的统计拖垮。
 */
async function fetchSpend(region, apiKey) {
  const now = new Date();
  const weekStart = new Date(now);
  weekStart.setDate(weekStart.getDate() - 6);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const ranges = [
    ['今日已用', now, now],
    ['本周已用', weekStart, now],
    ['本月已用', monthStart, now],
  ];

  const results = await Promise.allSettled(ranges.map(([label, start, end]) => {
    const qs = new URLSearchParams({
      page: '1',
      limit: '10',
      aggregate: 'true',
      start_date: dayStr(start),
      end_date: dayStr(end),
    });
    return requestJson(`${region.amount}?${qs}`, { headers: headers(apiKey), viaProxy: true });
  }));

  const metrics = [];
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    const json = r.value;
    if (Number(json?.base_resp?.status_code) !== 0) return;
    const v = Number(json.consume_cash_sum);
    if (!Number.isFinite(v)) return;
    metrics.push({ label: ranges[i][0], value: spendText(v, region.currency) });
  });
  return metrics;
}

export default {
  id: 'minimax',
  name: 'MiniMax',
  vendor: 'MiniMax',
  category: 'subscription',
  keyHint: 'MiniMax 平台 API Key（订阅或按量均可）',
  consoleUrl: 'https://platform.minimaxi.com/console',
  note: '订阅（MiniMax Code）与按量计费自动识别；国内 / 国际站自动回退；按量卡附带今日/本周/本月消费',

  async fetchQuota(apiKey) {
    try {
      // 第一轮：订阅接口，两个站并行，谁出数据用谁（优先国内站）
      const coding = await Promise.all(REGIONS.map((r) => fetchRegion(r, apiKey)));
      const codingHit = coding.find((s) => s.codingPlan);
      if (codingHit) {
        const { windows, region } = codingHit.codingPlan;
        const session = windows.find((w) => w.label === '5 小时窗口') || null;
        const main = windows.find((w) => w.label === '本周额度') || windows[0];

        const metrics = [];
        if (session) metrics.push({ label: '5 小时窗口已用', value: `${session.used.toFixed(1)}%` });
        if (main.resetsAt) {
          metrics.push({ label: '额度重置', value: fmtTime(main.resetsAt) });
        }
        metrics.push({ label: '站点', value: region.label });

        return {
          ok: true,
          level: (session && session.used >= 100) || main.used >= 100 ? 'warn' : 'ok',
          headline: {
            label: `${main.label}已用`,
            value: main.used,
            unit: '%',
            display: `${main.used.toFixed(1)}%`,
          },
          metrics,
          progress: { used: main.used, limit: 100, label: main.label },
          note: session && session.used >= 100
            ? '5 小时窗口已用尽，等窗口重置后恢复'
            : untilText(main.resetsAt),
          raw: { region: region.id, windows },
        };
      }

      // 第二轮：订阅没查到 → 按量余额兜底
      const bal = await Promise.all(REGIONS.map((r) => fetchBalanceRegion(r, apiKey)));
      const balHit = bal.find((s) => s.balance);
      if (balHit) {
        const { amount, region } = balHit.balance;
        // 消费统计是可选增强：任何失败都静默跳过，卡片至少还有余额
        const spend = await fetchSpend(region, apiKey).catch(() => []);
        return {
          ok: true,
          // 动态改类别：按量 Key 的卡片归到「按量计费」筛选里，别挂错频道
          category: 'api',
          headline: {
            label: '可用余额',
            value: amount,
            unit: region.currency,
            display: money(amount, region.currency),
          },
          metrics: [
            { label: '站点', value: region.label },
            { label: '计费方式', value: '按量计费（未查到 Coding Plan）' },
            ...spend,
          ],
          progress: null,
          note: '',
          raw: { region: region.id, available_amount: amount },
        };
      }

      // 两轮都没通：抛「优先区域」的诊断
      throw (bal.find((s) => s.region.id === 'cn') || bal[0]).err;
    } catch (err) {
      // 直连被 CORS 拦（127.0.0.1 / GitHub Pages 等非 localhost 源）：把「为什么」
      // 升格成「怎么办」，与小米卡同款处理。
      if (err.code === 'CORS_BLOCKED') {
        throw new AdapterError(
          'MiniMax 的接口按 Origin 白名单放行：localhost 直连就能通'
          + '（本地预览用 http://localhost:5173 打开，别用 127.0.0.1）；'
          + 'GitHub Pages 等线上地址需要部署自己的转发代理'
          + '（仓库 proxy/worker.js 模板，把 MiniMax 域名加进 ALLOWED_HOSTS），'
          + '然后在设置「转发代理」里填地址。详见 README。',
          { code: 'CORS_BLOCKED', raw: err.raw }
        );
      }
      throw err;
    }
  },
};
