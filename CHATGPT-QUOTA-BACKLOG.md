# ChatGPT / Codex 额度获取 —— 搁置备忘

> 搁置于 2026-12-05。本文档记录「网页端免安装查看 ChatGPT 订阅额度」这条线做到哪了、卡在哪、复活时从哪继续。
> 代码已全部入库（`docs/adapters/chatgpt.js` + `proxy/worker.js` 规则），只是端到端没打通，随时可捡起来。

## 一、要做什么

在 module 面板（纯静态网页，GitHub Pages）上显示 **ChatGPT 订阅在 Codex 口径下的额度**：5 小时窗口、每周窗口的已用百分比与重置时间，套餐名（Plus / Pro 200 / Pro 500 等）。目标体验：免安装、浏览器打开即用、多端可用。

## 二、现状（已完成的部分）

### 代码（已入库，功能完整，只差出口 IP）

- `docs/adapters/chatgpt.js`：完整适配器，20 项模拟测试全过
  - Key 框兼容：整段 Session JSON（`chatgpt.com/api/auth/session` 的返回）/ 裸 accessToken / Bearer 前缀
  - 解析 `wham/usage` 的 `rateLimit.primaryWindow / secondaryWindow`（驼峰+下划线双兼容）、`additionalRateLimits[]`、套餐名映射（pro→Pro 200、pro_max→Pro 500 等）
  - 错误映射齐全：401→「重新复制 session JSON」、旧版 Worker→「重新 Deploy」、IP 封锁→「UPSTREAM_BLOCKED」明确文案
  - 设置里有「填写教程」弹窗
- `proxy/worker.js`：已含 `chatgpt.com` + `/backend-api/wham/usage` 白名单规则 + chatgpt 专用 UA 伪装
- README：「ChatGPT / Codex 说明」小节 + 已知限制

### 基础设施（用户账号里已在运行）

- Cloudflare Worker `xiaomimimo` 已绑定 `https://mimo.xiaomorrow.top`，**chatgpt 转发规则已部署**（留着无害，出口换掉后立即可用）
- 转发链路已实测：白名单、CORS 预检、小米/MiniMax 转发全部正常

### 参考情报（端点与解析依据）

- 端点：`GET https://chatgpt.com/backend-api/wham/usage`，`Authorization: Bearer <accessToken>`
  - 备选路径风格：`/api/codex/usage`；重置积分：`/wham/rate-limit-reset-credits`
- 响应：`planType` + `rateLimit.primaryWindow/secondaryWindow`（`usedPercent` / `resetsAt` / `limitWindowSeconds`）
- 凭证来源：`chatgpt.com/api/auth/session` 返回的 JSON（含 `accessToken`、`user.email`、`expires`）；或 Codex CLI 的 `~/.codex/auth.json`（含长效 refresh_token）
- 端点情报来源：[token-monitor](https://github.com/Javis603/token-monitor) `src/shared/providers/codex/limits.js`（MIT），桌面端走 CLI RPC 兜底，我们是网页版平替思路

## 三、核心阻塞（为什么搁置）

**OpenAI 对数据中心出口 IP 的 IP 级封锁**（2026-12-05 实测）：

- Cloudflare Workers 出口（`2a06:98c0:3600::103`）请求 `chatgpt.com/backend-api/wham/usage` 返回 OpenAI 拦截页「Unable to load site」（403 HTML）
- 已排除请求头因素：加浏览器 UA + accept-language 伪装后仍被拦 → 是 IP 信誉问题
- 这堵墙在 OpenAI 服务端，Worker/代理侧无解；小米 / MiniMax 完全不受影响

## 四、还缺什么（复活路线，按成本排序）

1. **换干净出口**（唯一硬缺口）：把同一份 `proxy/worker.js` 部署到自有 VPS（任何住宅/商誉 IP 的机器，Node/anything 起个反代都行），面板代理地址指过去即可，代码零改动
2. **端到端验证**（从未做过）：真实 accessToken 打一次 `wham/usage`，确认会话 token 是否被接受、响应结构与 token-monitor 源码一致（目前解析逻辑是按其源码写的，未实测过真响应）
3. **可选升级——OAuth 长效方案**：借用 Codex CLI 的公开 client_id 走 PKCE（弹窗登录 → 回调落在 `localhost:1455` → 用户手抄地址粘回），换 refresh_token 长期续期。体验最好但实现量大，且属更深的逆向玩法
4. **UX 打磨**：凭证过期提醒（expires 字段已在卡上）、多账号

## 五、复活清单（checkpoint）

- [ ] 出口 IP 可用（VPS 部署 worker.js 或其他干净出口）
- [ ] `curl -H "Authorization: Bearer <真实token>"` 打 `wham/usage` 确认 200 与结构
- [ ] 面板填代理地址 + 粘 Session JSON，卡片出数
- [ ] 把 README「已知限制」第一条的「暂搁置」改为「已恢复」
- [ ] 观察一周：token 过期频率、OpenAI 风控变化

## 六、风险与边界（恢复开发时仍需遵守）

- accessToken = 半把账号钥匙（可读对话与设置），只查自己的号；经手代理必须自部署
- refresh_token 更危险（完整账号操作权），若走 OAuth 路线，导入备份不得携带
- 整条路线是逆向玩法：OpenAI 改端点/风控/条款都可能导致再次失效，卡片定位保持「实验性」
