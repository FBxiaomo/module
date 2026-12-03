import { requestJson, money, AdapterError } from './_base.js';

export default {
  id: 'moonshot',
  name: 'Moonshot / Kimi',
  vendor: '月之暗面',
  category: 'api',
  keyHint: 'sk-xxxxxxxx',
  consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
  note: '余额查询接口，无使用量历史',

  async fetchQuota(apiKey) {
    const json = await requestJson('https://api.moonshot.cn/v1/users/me/balance', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (json.code !== undefined && json.code !== 0) {
      throw new AdapterError(json.message || `接口返回 code=${json.code}`, { raw: json });
    }
    const d = json.data || {};
    const available = Number(d.available_balance);

    return {
      ok: true,
      headline: {
        label: '可用余额',
        value: available,
        unit: 'CNY',
        display: money(available, 'CNY'),
      },
      metrics: [
        { label: '现金余额', value: money(d.cash_balance, 'CNY') },
        { label: '代金券', value: money(d.voucher_balance, 'CNY') },
      ],
      progress: null,
      note: '',
      raw: json,
    };
  },
};
