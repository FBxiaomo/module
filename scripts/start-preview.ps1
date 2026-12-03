param([switch]$Serve)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$url = 'http://127.0.0.1:5173/'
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
