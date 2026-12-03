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

浏览器直接调用各家服务商的余额接口。除 Xiaomi MiMo—小米 外，其余五家均实测允许跨域，所以静态页可以直接拿到数据，不需要任何中转服务：

| 服务 | 接口 | 能拿到 | 可直接跨域 |
|---|---|---|---|
| OpenCode Go | `/inference/go/v1/usage` | 三重限额（5 小时 / 每周 / 每月）百分比与重置时间 | ✅ |
| DeepSeek | `/user/balance` | 充值余额、赠送余额 | ✅ |
| Moonshot / Kimi | `/v1/users/me/balance` | 现金余额、代金券 | ✅ |
| SiliconFlow | `/v1/user/info` | 总余额、赠送余额 | ✅ |
| OpenRouter | `/api/v1/credits` | 总额度、已用、进度条 | ✅ |
| Xiaomi MiMo—小米 | `/platform/balance`、`/platform/token_plan`、`/platform/usage/daily` | 余额、近 30 天已用、积分余量 | ❌ 未开放 |

## 当前支持的服务商

| 服务商 | 类别 | 凭证 Key | 余额/额度 |
|---|---|---|---|
| OpenCode Go | 订阅制 | `sk-...` | 5 小时 / 每周 / 每月 三重限额 |
| DeepSeek | 按量计费 | `sk-...` | 充值余额 + 赠送余额 |
| Moonshot / Kimi | 按量计费 | `sk-...` | 现金余额 + 代金券 |
| SiliconFlow | 按量计费 | `sk-...` | 总余额 + 赠送余额 |
| OpenRouter | 按量计费 | `sk-or-v1-...` | 总额度 + 已用额度 |
| Xiaomi MiMo—小米 | 按量计费 / 订阅制 | `sk-...` / `tp-...` | 余额 + 近 30 天已用 ／ 积分余量 |

### Xiaomi MiMo—小米 说明

一个适配器按 Key 前缀自动区分两种计费方式：

- `sk-`（按量充值）→ 查余额，并汇总近 30 天的 `consumed_amount` 显示「已用金额」
- `tp-`（Token Plan）→ 查积分余量、周期起止

**已知限制：** Xiaomi MiMo—小米 的三个财务接口（`/platform/balance`、`/platform/token_plan`、`/platform/usage/daily`）目前没有返回 `Access-Control-Allow-Origin`，浏览器直连会被 CORS 拦截，卡片会显示「接口未开放跨域」。代码已按官方文档写全，小米一旦放开跨域即可直接生效，不需要改代码。小米的 `/v1/models` 是开放的，说明只是财务端点未开放，不是域名问题。

> 接口情报交叉佐证：key-auth 的账务 OpenAPI 是小米 2026-11-03（V2.2.0）才上线的官方公开接口；桌面端工具（如 token-monitor）走的 Console Cookie 私有接口（`api-platform_serviceToken`）是另一条路，与 API Key 无关。本面板只走官方 OpenAPI，凭证始终只有你自己的 Key。

### 可选转发代理（给现在就要用小米的人）

仓库里带了 [`proxy/worker.js`](proxy/worker.js)：一个 Cloudflare Worker 转发模板，只允许转发到 Xiaomi MiMo—小米 的财务端点，默认不写日志。

- **默认关闭**：设置里的「转发代理」留空 = 全部直连，和以前完全一样
- **只影响 Xiaomi MiMo—小米**：其它五家永远直连，不经过任何代理
- **信任边界**：填了代理后，你的小米 Key 会以明文经过该代理。所以请部署**自己的** Worker（两分钟：Cloudflare → Workers → 粘贴 → Deploy），不要填别人给的地址。设置界面里有红字警告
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
2. 实现 `fetchQuota(apiKey)`，返回统一契约：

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

3. 在 `docs/adapters/index.js` 的 `ADAPTERS` 数组里加进去

前端不用改任何一行。

> 前提是那家接口允许跨域。如果没放开，浏览器会拦截请求，卡片会显示「连接失败」——这时候只能靠自己的代理，纯静态做不到。

## 不支持的服务

Claude Code、Codex、Cursor 这类订阅制没有公开额度接口，只能读本地凭证文件再模拟内部请求。纯静态页面做不到（浏览器读不了本地文件系统），这类服务暂不支持。

## 许可

MIT
