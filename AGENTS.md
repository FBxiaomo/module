# AI Agent 协作须知

## 本地预览服务（重要，请先读这一节）

- 本项目是**纯静态站点**（`docs/`），本地预览 = `python -m http.server 5173 --directory docs`。
- 静态文件**改完刷新浏览器立即生效，预览服务永远不需要因为代码改动而重启**。
- 预览服务由**用户自己**启动并常驻（双击仓库根目录的 `start-preview.bat`），它运行在 AI 的进程树之外。
- **AI 不要杀掉、重启或"顺手修复"预览服务**。如果 5173 端口已被占用，说明服务正在运行，直接使用即可。
- 如果确实需要由 AI 启动预览（例如用户明确要求）：**必须**以后台任务方式启动（DSH 中为 `run_in_background`），
  不要以前台阻塞方式运行，也不要用 `Start-Process` 等"分离/隐藏子进程"的方式启动。
- 不要在 AI 的命令里前台运行 `npm run dev` / `npx serve`。

### 为什么（根因，已实测验证）

AI 的每条 shell 命令都运行在一个 Windows 作业对象（job object）里，命令结束时系统会杀掉该作业内的**全部**进程。
实测结论：

- `Start-Process -WindowStyle Hidden` 启动的"独立"子进程 → 命令一结束就被杀；
- `CREATE_BREAKAWAY_FROM_JOB` 尝试逃出作业 → 拒绝访问（作业禁止脱离）；
- 只有宿主托管的后台任务（`run_in_background`）能跨命令存活，但会话结束仍会回收。

所以凡是 AI 自己启动的预览服务，都会在 AI 这一轮操作结束时"自动断掉"。
用户自己双击 `start-preview.bat` 启动的进程不在 AI 的作业里，AI 无法影响它 —— 这是唯一可靠的常驻方式。

## 项目结构速览

- `docs/`：整个站点（部署只需此目录），入口 `index.html`，主逻辑 `app.js`，每家服务商一个 `adapters/*.js`。
- `proxy/worker.js`：可选的 Cloudflare Worker 转发模板（小米财务接口与 MiniMax 全部端点共用），默认不启用。
- `scripts/start-preview.ps1`：预览启动脚本（由 `start-preview.bat` 调用，供用户双击）。
- 新增服务商的规范见 `README.md`「加一个新服务商」。
