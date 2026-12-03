import { requestJson, money, AdapterError } from './_base.js';

export default {
  id: 'deepseek',
  name: 'DeepSeek',
  vendor: '深度求索',
  category: 'api',
  keyHint: 'sk-xxxxxxxx',
  consoleUrl: 'https://platform.deepseek.com/api_keys',
  note: '余额查询接口，无使用量历史',

  async fetchQuota(apiKey) {
    const json = await requestJson('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    const infos = Array.isArray(json.balance_infos) ? json.balance_infos : [];
    const main = infos.find((i) => i.currency === 'CNY') || infos[0];
    if (!main) {
      throw new AdapterError('返回里没有 balance_infos，接口结构可能变了', { raw: json });
    }

    const total = Number(main.total_balance);
    return {
      ok: true,
      headline: {
        label: '账户余额',
        value: total,
        unit: main.currency,
        display: money(total, main.currency),
      },
      metrics: [
        { label: '充值余额', value: money(main.topped_up_balance, main.currency) },
        { label: '赠送余额', value: money(main.granted_balance, main.currency) },
      ],
      progress: null,
      note: json.is_available === false ? '当前账户不可用（可能欠费或被限制）' : '',
      raw: json,
    };
  },
};
