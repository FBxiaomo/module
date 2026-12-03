import { requestJson, money, AdapterError } from './_base.js';

export default {
  id: 'siliconflow',
  name: 'SiliconFlow',
  vendor: '硅基流动',
  category: 'api',
  keyHint: 'sk-xxxxxxxx',
  consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
  note: '余额查询接口，无使用量历史',

  async fetchQuota(apiKey) {
    const json = await requestJson('https://api.siliconflow.cn/v1/user/info', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (json.code !== undefined && Number(json.code) !== 20000 && Number(json.code) !== 0) {
      throw new AdapterError(json.message || `接口返回 code=${json.code}`, { raw: json });
    }
    const d = json.data || {};
    const total = Number(d.totalBalance ?? d.total_balance ?? d.balance);

    return {
      ok: true,
      headline: { label: '账户余额', value: total, unit: 'CNY', display: money(total, 'CNY') },
      metrics: [
        { label: '充值余额', value: money(d.chargeBalance ?? d.charge_balance, 'CNY') },
        { label: '赠送余额', value: money(d.balance, 'CNY') },
      ],
      progress: null,
      note: '',
      raw: json,
    };
  },
};
