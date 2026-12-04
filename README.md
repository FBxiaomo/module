# Module

一屏看清所有 AI 服务的余额、额度与重置时间。**纯静态页面**，不需要服务器，不需要数据库，打开网页就能用。

**在线体验：https://fbxiaomo.github.io/module/**

> 打开后点右上角齿轮填入各家 API Key，凭证加密保存在你自己的浏览器里，不经过任何服务器。

## 目录结构

```
docs/                  整个站点，部署时只需要这个目录
  index.html
  app.js               主逻辑：拉取、渲染、设置
  storage.js           localStorage + AES-GCM 加密存储
  adapters/            每家服务商一个文件，40 行左右
  style.css
```

## 它怎么工作

浏览器直接调用各家服务商的余额接口。除 Xiaomi MiMo—小米 和 ChatGPT / Codex 外，其余各家均实测允许跨域（MiniMax 有条件放行，见下方说明），所以静态页可以直接拿到数据，不需要任何中转服务：

| 服务 | 接口 | 能拿到 | 可直接跨域 |
|---|---|---|---|
| OpenCode Go | `/inference/go/v1/usage` | 三重限额（5 小时 / 每周 / 每月）百分比与重置时间 | ✅ |
| GLM Coding Plan（智谱） | `api.z.ai` / `open.bigmodel.cn` 的 `/api/monitor/usage/quota/limit` | 5 小时 + 周·月双窗口百分比、MCP 月度配额、套餐名与续费时间 | ✅ |
| MiniMax | `/v1/api/openplatform/coding_plan/remains`（订阅）、`/account/query_balance`（按量） | 5 小时 + 周窗口百分比 / 可用余额 + 消费统计 | ⚠️ 仅 localhost 源 |
| DeepSeek | `/user/balance` | 充值余额、赠送余额 | ✅ |
| Moonshot / Kimi | `/v1/users/me/balance` | 现金余额、代金券 | ✅ |
| SiliconFlow | `/v1/user/info` | 总余额、赠送余额 | ✅ |
| OpenRouter | `/api/v1/credits` | 总额度、已用、进度条 | ✅ |
| Xiaomi MiMo—小米 | `/platform/balance`、`/platform/token_plan`、`/platform/usage/daily` | 余额、近 30 天已用、积分余量 | ❌ 未开放 |
| ChatGPT / Codex | `chatgpt.com` 的 `/backend-api/wham/usage` | 5 小时 + 每周窗口百分比与重置时间 | ❌ 未开放（任何源） |
| 自定义余额接口 | 你填的任意 URL | 按「取值路径」取余额数字 | 取决于目标服务 |

## 当前支持的服务商

| 服务商 | 类别 | 凭证 Key | 余额/额度 |
|---|---|---|---|
| OpenCode Go | 订阅制 | `sk-...` | 5 小时 / 每周 / 每月 三重限额 |
| GLM Coding Plan（智谱） | 订阅制 | `xxxx.xxxx` | 5 小时 + 周·月 双窗口 + MCP 月度；全球站 / 国内站自动识别 |
| MiniMax | 订阅制 / 按量计费 | 平台 Key | 订阅：5 小时 + 周窗口；按量：可用余额 + 今日/本周/本月消费（自动识别） |
| DeepSeek | 按量计费 | `sk-...` | 充值余额 + 赠送余额 |
| Moonshot / Kimi | 按量计费 | `sk-...` | 现金余额 + 代金券 |
| SiliconFlow | 按量计费 | `sk-...` | 总余额 + 赠送余额 |
| OpenRouter | 按量计费 | `sk-or-v1-...` | 总额度 + 已用额度 |
| Xiaomi MiMo—小米 | 按量计费 / 订阅制 | `sk-...` / `tp-...` | 余额 + 近 30 天已用 ／ 积分余量 |
| ChatGPT / Codex | 订阅制 | 会话 JSON 或 accessToken（见下方说明） | 5 小时 + 每周窗口已用百分比、重置时间、套餐名 |
| 自定义余额接口 | 按量计费 | 任意令牌 | 任何返回余额 JSON 的接口 |

### GLM / MiniMax 说明

接口情报交叉佐证：这两个适配器的端点与解析逻辑移植自开源项目 token-monitor（`src/shared/providers/zai/limits.js`、`minimax/limits.js`）：

- **GLM**：智谱的鉴权失败藏在 HTTP 200 的 body 里（`code=1001`），Key 有效但没订阅时配额接口答 `code=500`，卡片会分别显示「凭证无效」和「无生效套餐」。全球站（`api.z.ai`）与国内站（`open.bigmodel.cn`）的 Key 互不相通，适配器对两个站并行探测，谁通走谁。
- **MiniMax**：先按订阅（MiniMax Code）查 5 小时 + 周窗口；查不到再按量查 `query_balance` 可用余额，卡片会自动归到正确的筛选类别（按量 Key 显示在「按量计费」）。国内站（`api.minimaxi.com`）与国际站（`api.minimax.io`）同样自动回退。按量卡还会调 `/account/amount` 补上今日/本周/本月的现金消费（`consume_cash_sum`，折前口径），该请求失败只少几行指标、不影响余额。

  **MiniMax 的跨域是白名单制（2026-12 三源对照实测）**：`http://localhost:<任意端口>` 的源会被放行；`127.0.0.1`、GitHub Pages 等其它源一律不返回 CORS 头。因此：本地预览务必用 `http://localhost:5173` 打开（`start-preview.bat` 已按此打开）；线上部署（GitHub Pages）需在设置里配自建转发代理，与小米共用同一个 Worker 模板（`proxy/worker.js` 已含 MiniMax 域名），MiniMax 的请求会自动经代理转发。

### ChatGPT / Codex 说明

订阅额度没有公开 API Key 接口，这张卡走的是 **ChatGPT 网页会话凭证**（来自开源项目 token-monitor 的 `providers/codex/limits.js` 端点情报，MIT）：

1. 浏览器登录 chatgpt.com 后，打开 `https://chatgpt.com/api/auth/session`，**整段复制**返回的 JSON（含 accessToken、账号邮箱、过期时间）
2. 粘进「ChatGPT / Codex」的 Key 输入框（只粘 accessToken 字符串也可以）
3. **必须配自建转发代理**：chatgpt.com 的 `/backend-api` 对任何源（含 localhost）都不返回跨域头，比 MiniMax 更严；`proxy/worker.js` 模板已含 `chatgpt.com` + `/backend-api/wham/usage` 规则，老部署需要重新粘贴 Deploy 一次

卡面显示：5 小时窗口、每周窗口的已用百分比与重置时间，外加套餐名（Plus / Pro 200 / Pro 500 等）与账号邮箱。

**已知限制：**

- **OpenAI 的 IP 风控（2026-12 实测）**：chatgpt.com 会拦截数据中心出口 IP 段，Cloudflare Workers 的出口在实测中被拦（返回「Unable to load site」拦截页），**免费方案的 Worker 目前打不通这张卡**；卡片会显示对应错误提示。想让它真正可用，需要换一个干净的出口（自有 VPS 等部署 worker.js）；小米 / MiniMax 不受影响
- **accessToken 是短效凭证**（网页自己会自动续，我们拿到的不会）。失效后卡片报「凭证无效」，重新打开 `/api/auth/session` 复制最新 JSON 再粘一次即可
- **非官方玩法**：端点是 ChatGPT 内部接口，OpenAI 改结构或加风控时卡片可能失效，属预期内
- **安全**：accessToken 能读该账号的对话与设置，只建议查自己的账号；请求会明文经过你自己的 Worker，切勿填别人给的代理地址

### 自定义余额接口

列表最后一项「自定义余额接口」是一个通用适配器：填**基础 URL、路径、鉴权方式（Bearer / X-Api-Key / 无）、取值路径、换算除数、币种**，任何返回余额 JSON 的接口都能上卡，不用等我们写适配。New API / One API 及其各种 fork、自建网关都靠它覆盖。设置里该项有**「填写教程」**入口，弹窗内有四步配置说明、常见服务对照表与排错指引；教程内容写在 adapter 的 `helpHtml` 字段里，声明了该字段的 adapter 会自动出现教程入口。

New API 中转站示例（余额在其 `quota` 字段里，除以 500000 换算成美元）：

| 字段 | 值 |
|---|---|
| 基础 URL | `https://你的中转站` |
| 路径 | `/api/user/self` |
| 鉴权 | `bearer`（控制台「访问令牌」，不是模型 Key） |
| 取值路径 | `data.quota` |
| 换算除数 | `500000` |
| 币种 | `USD` |

DeepSeek 风格的接口则类似：路径 `/user/balance`、取值路径 `balance_infos.0.total_available`、除数 1、币种 CNY。

**注意：**能不能直连取决于目标服务是否开放跨域——中转站五花八门，有的放、有的不放，不放的卡片会显示「接口未开放跨域」。URL 等配置随账号明文存储（URL 不是机密），令牌仍然 AES-GCM 加密。

### 订阅记录

每个账号可以手动记一笔**订阅**（账号行上的「订阅」按钮）：月费金额（可带币种）和续费日期。记录后：

- 账号行显示 `¥xx/月` 标记
- 卡片上多一行「订阅」指标，如 `¥99/月 · 12月15日续费（11 天）`，到期自动转为「已到期」

数据纯本地存储，随备份导出/导入。



### Xiaomi MiMo—小米 说明

一个适配器按 Key 前缀自动区分两种计费方式：

- `sk-`（按量充值）→ 查余额，并汇总近 30 天的 `consumed_amount` 显示「已用金额」
- `tp-`（Token Plan）→ 查积分余量、周期起止

**已知限制：** Xiaomi MiMo—小米 的三个财务接口（`/platform/balance`、`/platform/token_plan`、`/platform/usage/daily`）目前没有返回 `Access-Control-Allow-Origin`，浏览器直连会被 CORS 拦截，卡片会显示「接口未开放跨域」。代码已按官方文档写全，小米一旦放开跨域即可直接生效，不需要改代码。小米的 `/v1/models` 是开放的，说明只是财务端点未开放，不是域名问题。

> 接口情报交叉佐证：key-auth 的账务 OpenAPI 是小米 2026-11-03（V2.2.0）才上线的官方公开接口；桌面端工具（如 token-monitor）走的 Console Cookie 私有接口（`api-platform_serviceToken`）是另一条路，与 API Key 无关。本面板只走官方 OpenAPI，凭证始终只有你自己的 Key。

### 可选转发代理（给现在就要用小米 / 线上用 MiniMax 的人）

仓库里带了 [`proxy/worker.js`](proxy/worker.js)：一个 Cloudflare Worker 转发模板，只允许转发到 Xiaomi MiMo—小米 与 MiniMax 的财务端点，默认不写日志。

- **默认关闭**：设置里的「转发代理」留空 = 全部直连，和以前完全一样
- **影响谁**：小米的请求始终经代理（它完全不做 CORS）；ChatGPT 的请求也始终经代理（`/backend-api` 任何源都不放跨域）；MiniMax 只在直连被 Origin 白名单拦时才需要代理（本地 `localhost` 预览直连即可，GitHub Pages 线上地址必须走代理）；其它各家永远直连
- **信任边界**：填了代理后，你的小米 / MiniMax Key 会以明文经过该代理。所以请部署**自己的** Worker（两分钟：Cloudflare → Workers → 粘贴 → Deploy），不要填别人给的地址。设置界面里有红字警告
- **国内网络**：`*.workers.dev` 在国内通常无法直连（2026-12 实测连接超时）。解决办法：给 Worker 绑一个 DNS 托管在 Cloudflare 的自有域名（Worker → Settings → Domains & Routes → Add → Custom Domain，证书自动签发），代理地址填 `https://proxy.你的域名`
- **导入备份不会恢复代理地址**：避免别人的备份悄悄把请求改道

公开部署给陌生人用时，建议保持默认直连；想用小米的用户各自部署自己的代理。这样每个人的信任边界仍然只有「自己的浏览器 + 自己的代理」。

## 多账号

同一家服务商有多个账号（主账号 + 小号、公司号 + 个人号等）时，在设置里对同一个服务商**可以添加多个 Key**，每个账号各出一张卡片、各自独立刷新：

- 每个账号可以改名字（「主账号」「小号」「投资账号」），多账号时卡片标题会显示这个标签
- 可以单独停用某个账号，不必删除它的 Key
- 每个账号的余额走势各自独立记录

数据层按账号存储 `{ id, label, key, keyMask, enabled }`。旧版本（一个服务商一个 Key）的数据会在首次打开时自动迁移成单账号，Key 和走势历史都不丢。

## 数据存在哪

**只存在你自己的浏览器里**，没有任何上传。

- API Key 用 AES-GCM 加密后存进 `localStorage`，加密主密钥在同一浏览器的 IndexedDB 里
- 这能防住「别人打开你浏览器开发者工具直接看到明文」，但**挡不住能在这台机器上执行脚本的人**
- 所以建议为这个面板单独创建一个限额 Key，不要用主账号 Key

换了浏览器、清了缓存、换了设备，加密主密钥（存于本机 IndexedDB）不会随之迁移，密文在新环境中无法解开 —— 这是纯静态的代价。请使用设置中的「导出备份 / 导入备份」完成迁移：导出时 Key 解密后以混淆形式写入备份文件；导入时自动还原，并以新环境的主密钥重新加密存储，全程无需输入口令，账号、设置与走势历史一并恢复。

**注意**：备份中的 Key 为混淆存储，可防止明文直接可见，但不构成加密防护，请妥善保管备份文件。

## 本地预览

**Windows：直接双击仓库根目录的 `start-preview.bat`**，会自动起服务并打开浏览器。

其它系统：

```bash
npx serve docs
# 或
python -m http.server 5173 --directory docs
```

必须用 HTTP 打开，不能双击 `index.html`（ES Module 在 `file://` 下会被浏览器拦截）。

> 让 AI 帮忙改代码时：请**自己**双击 `start-preview.bat` 启动服务。
> 由 AI 启动的服务会在 AI 每轮操作结束时被系统自动回收（进程树清理），这不是 bug。
> 纯静态页面改完代码刷新浏览器即可，服务本身永远不需要重启。详见 [AGENTS.md](AGENTS.md)。

## 部署到 GitHub Pages

1. 新建仓库，把整个项目推上去
2. 仓库 **Settings → Pages**
3. **Source** 选 `Deploy from a branch`
4. **Branch** 选 `main`，目录选 **`/docs`**，保存
5. 等一两分钟，访问 `https://<你的用户名>.github.io/<仓库名>/`

所有路径都是相对的，放在子目录下也能正常工作。

也可以把 `docs/` 整个目录丢到 Vercel、Netlify、Cloudflare Pages，都不需要配置。

## 加一个新服务商

1. 在 `docs/adapters/` 新建一个文件，`export default` 出一个对象
2. 实现 `fetchQuota(apiKey, fields)`，返回统一契约：

```js
{
  ok: true,
  headline: { label: '账户余额', value: 86.42, unit: 'CNY', display: '¥86.42' },
  metrics: [{ label: '充值余额', value: '¥80.00' }],
  progress: { used: 30, limit: 100, label: '本月额度' },  // 没有就 null
  note: '',
  raw: json
}
```

**显示口径（前端统一处理，adapter 不用自己换算）：**

- `headline` 是卡片上的大数字。百分比一律表示**已用**（如 `value: 32, unit: '%'`）。
- `progress` 只需按原接口填 `used` / `limit`，前端会统一换算成**剩余**显示在额度条上（上面的例子会显示「本月额度剩余 70.0%」）。
- `progress.label` 写额度名称即可，前端会拼成「…剩余」。
- 返回值里可以带 `category: 'api'` 动态改卡片归类（MiniMax 按量 Key 就靠这个归队）。

可选扩展点：

- `accountFields`：声明账号级参数（如自定义接口的 URL / 路径），设置表单会自动多出对应输入框，参数随账号存储并传给 `fetchQuota` 的第二个参数。
- `allowEmptyKey: true`：允许无鉴权接口留空令牌。

3. 在 `docs/adapters/index.js` 的 `ADAPTERS` 数组里加进去

前端基本不用改（声明了 `accountFields` 才需要动设置表单，而那也是自动渲染的）。

> 前提是那家接口允许跨域。如果没放开，浏览器会拦截请求，卡片会显示「连接失败」——这时候只能靠自己的代理，纯静态做不到。
> GLM 与 MiniMax 的端点情报即来自开源项目 [token-monitor](https://github.com/Javis603/token-monitor) 的 providers 实现（MIT），建议加新服务商前先去那里翻翻有没有现成的接口研究。

## 不支持的服务

Claude Code、Codex、Cursor 这类订阅制没有公开额度接口，只能读本地凭证文件再模拟内部请求。纯静态页面做不到（浏览器读不了本地文件系统），这类服务暂不支持。

调研过但**实测被跨域挡住**的（浏览器拿不到，等它们放开或用自定义接口 + 自建代理）：

| 服务 | 端点 | 挡在哪 |
|---|---|---|
| Kimi for Coding | `api.kimi.com/coding/v1/usages` | 响应无 `Access-Control-Allow-Origin`（`api.moonshot.cn` 的余额接口不受影响，仍开放） |
| Ollama Cloud | `ollama.com/api/balance` | 同上 |
| Volcengine 火山方舟 | `open.volcengineapi.com` | 无跨域头，且需要 AK/SK HMAC 签名，浏览器实现有密钥泄露面 |
| StepFun / 阿里云百炼 / DeepSeek Console 消费史 / Manus | — | 只能走 Console Cookie 私有接口，与本面板「只用你自己的 Key」的信任边界冲突 |

## 许可

MIT
