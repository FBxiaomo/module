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

浏览器直接调用各家服务商的余额接口。核对了这五家的 CORS 策略，**全部允许跨域**，所以静态页可以直接拿到数据，不需要任何中转服务：

| 服务 | 接口 | 能拿到 |
|---|---|---|
| OpenCode Go | `/inference/go/v1/usage` | 三重限额（5 小时 / 每周 / 每月）百分比与重置时间 |
| DeepSeek | `/user/balance` | 充值余额、赠送余额 |
| Moonshot / Kimi | `/v1/users/me/balance` | 现金余额、代金券 |
| SiliconFlow | `/v1/user/info` | 总余额、赠送余额 |
| OpenRouter | `/api/v1/credits` | 总额度、已用、进度条 |

## 当前支持的服务商

| 服务商 | 类别 | 凭证 Key | 余额/额度 |
|---|---|---|---|
| OpenCode Go | 订阅制 | `sk-...` | 5 小时 / 每周 / 每月 三重限额 |
| DeepSeek | 按量计费 | `sk-...` | 充值余额 + 赠送余额 |
| Moonshot / Kimi | 按量计费 | `sk-...` | 现金余额 + 代金券 |
| SiliconFlow | 按量计费 | `sk-...` | 总余额 + 赠送余额 |
| OpenRouter | 按量计费 | `sk-or-v1-...` | 总额度 + 已用额度 |

## 数据存在哪

**只存在你自己的浏览器里**，没有任何上传。

- API Key 用 AES-GCM 加密后存进 `localStorage`，加密主密钥在同一浏览器的 IndexedDB 里
- 这能防住「别人打开你浏览器开发者工具直接看到明文」，但**挡不住能在这台机器上执行脚本的人**
- 所以建议为这个面板单独创建一个限额 Key，不要用主账号 Key

换了浏览器、清了缓存、换了设备，都得重新填 Key —— 这是纯静态的代价，也是它不需要信任任何人的原因。

## 本地预览

```bash
npx serve docs
# 或
python -m http.server 5173 --directory docs
```

必须用 HTTP 打开，不能双击 `index.html`（ES Module 在 `file://` 下会被浏览器拦截）。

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
  progress: { used: 70, limit: 100, label: '使用率' },  // 没有就 null
  note: '',
  raw: json
}
```

3. 在 `docs/adapters/index.js` 的 `ADAPTERS` 数组里加进去

前端不用改任何一行。

> 前提是那家接口允许跨域。如果没放开，浏览器会拦截请求，卡片会显示「连接失败」——这时候只能靠自己的代理，纯静态做不到。

## 不支持的服务

Claude Code、Codex、Cursor 这类订阅制没有公开额度接口，只能读本地凭证文件再模拟内部请求。纯静态页面做不到（浏览器读不了本地文件系统），这类服务暂不支持。

## 许可

MIT
