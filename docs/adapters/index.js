import deepseek from './deepseek.js';
import moonshot from './moonshot.js';
import siliconflow from './siliconflow.js';
import openrouter from './openrouter.js';
import opencodeGo from './opencode-go.js';
import mimo from './mimo.js';
import glm from './glm.js';
import minimax from './minimax.js';
import chatgpt from './chatgpt.js';
import custom from './custom.js';

/** 注册表：加新服务商只需在这里 import 并加进数组 */
export const ADAPTERS = [
  opencodeGo,
  glm,
  minimax,
  chatgpt,
  deepseek,
  moonshot,
  siliconflow,
  openrouter,
  mimo,
  custom,
];

export const byId = Object.fromEntries(ADAPTERS.map((a) => [a.id, a]));

export const CATEGORY_LABEL = {
  subscription: '订阅制',
  api: '按量计费',
};
