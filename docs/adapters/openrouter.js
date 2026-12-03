import { requestJson, money, AdapterError } from './_base.js';

export default {
  id: 'openrouter',
  name: 'OpenRouter',
  vendor: 'OpenRouter',
  category: 'api',
  keyHint: 'sk-or-v1-xxxxxxxx',
  consoleUrl: 'https://openrouter.ai/keys',
  note: '能拿到额度上限与已用，可算百分比',

  async fetchQuota(apiKey) {
    const headers = { Authorization: `Bearer ${apiKey}` };
    const [creditsRes, keyRes] = await Promise.allSettled([
      requestJson('https://openrouter.ai/api/v1/credits', { headers }),
      requestJson('https://openrouter.ai/api/v1/key', { headers }),
    ]);

    if (creditsRes.status === 'rejected' && keyRes.status === 'rejected') {
      throw creditsRes.reason;
    }

    const credits = creditsRes.status === 'fulfilled' ? creditsRes.value?.data || {} : null;
    const keyInfo = keyRes.status === 'fulfilled' ? keyRes.value?.data || {} : null;

    if (!credits) {
      const used = Number(keyInfo?.usage || 0);
      return {
        ok: true,
        headline: { label: 'Key 已用', value: used, unit: 'USD', display: money(used, 'USD') },
        metrics: [{ label: 'Key 名称', value: keyInfo?.label || '—' }],
        progress: null,
        note: '没拿到账户总额度，仅显示这个 Key 的用量',
        raw: { credits: null, key: keyInfo },
      };
    }

    const total = Number(credits.total_credits || 0);
    const used = Number(credits.total_usage || 0);
    const remaining = total - used;

    if (!Number.isFinite(remaining)) {
      throw new AdapterError('credits 字段结构异常', { raw: credits });
    }

    return {
      ok: true,
      headline: {
        label: '剩余额度',
        value: remaining,
        unit: 'USD',
        display: money(remaining, 'USD'),
      },
      metrics: [
        { label: '已用', value: money(used, 'USD') },
        { label: '总额度', value: money(total, 'USD') },
      ],
      progress: total > 0 ? { used, limit: total, label: '额度使用率' } : null,
      note: '',
      raw: { credits, key: keyInfo },
    };
  },
};
