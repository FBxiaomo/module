# 请通过双击仓库根目录的 start-preview.bat 来启动（由"用户"启动才能常驻）。
# 如果由 AI Agent 在它自己的命令里启动，无论用哪种方式（隐藏窗口/分离进程/后台任务），
# 服务都会在 AI 那一轮操作结束时被系统连同整个进程树一起回收 —— 已实测验证。
param([switch]$Serve)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
# 注意必须用 localhost 而不是 127.0.0.1：两者的浏览器 Origin 不同，
# MiniMax 等服务的 CORS 白名单只放行 localhost 源（任意端口），
# 用 127.0.0.1 打开面板会导致 MiniMax 卡片显示「接口未开放跨域」。
$url = 'http://localhost:5173/'
$port = 5173

function Test-Preview {
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
        return ($response.StatusCode -eq 200)
    } catch { return $false }
}

# 以隐藏独立进程常驻：不依赖启动它的窗口，关掉控制台服务也不会挂
if ($Serve) {
    Set-Location -LiteralPath $root
    $python = (Get-Command python -ErrorAction Stop).Source
    & $python -m http.server $port --directory docs
    exit $LASTEXITCODE
}

try {
    if (Test-Preview) {
        Start-Process $url
        exit 0
    }

    Write-Host 'Starting module preview...'
    $logDir = Join-Path $root 'preview'
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Serve' -f $PSCommandPath
    $process = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
        -ArgumentList $arguments -WorkingDirectory $root -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDir 'local-preview.log') `
        -RedirectStandardError (Join-Path $logDir 'local-preview-error.log') -PassThru

    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (Test-Preview) { $ready = $true; break }
        if ($process.HasExited) { break }
        Start-Sleep -Seconds 1
    }
    if (!$ready) { throw "Preview did not start. See logs in: $logDir" }

    Start-Process $url
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    Read-Host 'Press Enter to close'
    exit 1
}
