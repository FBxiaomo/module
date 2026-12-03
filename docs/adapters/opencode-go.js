import { requestJson, fmtTime, untilText, AdapterError } from './_base.js';

/**
 * OpenCode Go —— 订阅制，三重限额
 *   5 小时窗口 / 每周 / 每月
 * 官方用量接口：GET https://opencode.ai/inference/go/v1/usage
 * 返回 { usage: { rolling, weekly, monthly } }，每项含 status / percent / resetsAt
 */

const METER_LABEL = {
  rolling: '5 小时窗口',
  weekly: '本周',
  monthly: '本月',
};

export default {
  id: 'opencode-go',
  name: 'OpenCode Go',
  vendor: 'OpenCode',
  category: 'subscription',
  keyHint: 'OpenCode 个人 API Key（需有 Go 订阅）',
  consoleUrl: 'https://opencode.ai/console/go#limits',
  note: '订阅制，三重限额：5 小时 / 每周 / 每月',

  async fetchQuota(apiKey) {
    let json;
    try {
      json = await requestJson('https://opencode.ai/inference/go/v1/usage', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
    } catch (err) {
      if (err.code === 'AUTH' && /entitlement|forbidden|not subscribed/i.test(err.message)) {
        throw new AdapterError('这个 Key 所在的账号没有 OpenCode Go 订阅', {
          code: 'NO_ENTITLEMENT',
        });
      }
      throw err;
    }

    const u = json.usage;
    if (!u || typeof u !== 'object') {
      throw new AdapterError('返回里没有 usage 字段，接口结构可能变了', { raw: json });
    }

    const clamp = (n) => Math.min(100, Math.max(0, Math.round(Number(n) || 0)));
    const meters = {};
    for (const key of ['rolling', 'weekly', 'monthly']) {
      const m = u[key];
      if (m && typeof m === 'object') {
        meters[key] = {
          status: m.status || 'ok',
          percent: clamp(m.percent),
          resetsAt: m.resetsAt || null,
        };
      }
    }

    const main = meters.monthly || meters.rolling || meters.weekly;
    if (!main) {
      throw new AdapterError('usage 里没有任何计量器数据', { raw: json });
    }

    const remaining = 100 - main.percent;
    const limited = Object.entries(meters).filter(([, m]) => m.status === 'rate-limited');

    const metrics = [];
    for (const key of ['rolling', 'weekly']) {
      const m = meters[key];
      if (!m) continue;
      metrics.push({
        label: `${METER_LABEL[key]}已用`,
        value: m.status === 'rate-limited' ? `${m.percent}%（已限流）` : `${m.percent}%`,
      });
    }
    if (main.resetsAt) {
      metrics.push({ label: '额度重置', value: fmtTime(main.resetsAt) });
    }

    let note = '';
    if (limited.length) {
      note = `${limited.map(([k]) => METER_LABEL[k]).join('、')}已用尽，超出后需开 Extra Usage 走按量计费`;
    } else if (main.resetsAt) {
      note = untilText(main.resetsAt);
    }

    return {
      ok: true,
      level: limited.length ? 'warn' : 'ok',
      headline: {
        label: '月度剩余额度',
        value: remaining,
        unit: '%',
        display: `${remaining}%`,
      },
      metrics,
      progress: { used: main.percent, limit: 100, label: '月额度使用率' },
      note,
      raw: json,
    };
  },
};
