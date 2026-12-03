@echo off
rem ============================================================
rem  双击本文件启动本地预览。
rem  服务由"您自己"启动，运行在 AI 的进程范围之外，
rem  AI 无论怎么改代码、结束多少轮对话，都不会把它杀掉。
rem  （静态页面改完代码刷新浏览器即生效，服务永远不需要重启）
rem ============================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-preview.ps1"
