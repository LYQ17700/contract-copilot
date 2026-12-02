# 启动 Pod2 服务（5182）+ 前端（5190）；加 -WithBackend 时顺带起 Pod1 后端（5180）
# 用法：
#   powershell -ExecutionPolicy Bypass -File .\start-pod2.ps1
#   powershell -ExecutionPolicy Bypass -File .\start-pod2.ps1 -WithBackend
# 停止：关掉弹出的最小化窗口，或 Get-Process node | Stop-Process

param([switch]$WithBackend)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $here

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (-not (Test-Path $node)) { throw '找不到 node.exe，请先安装 Node.js 18+ 并加入 PATH' }

# 端口分工：5178 原型 / 5180 Pod1 后端 / 5182 Pod2 服务 / 5190 前端
$env:POD2_BASE_URL = 'http://127.0.0.1:5182'
$env:ANALYZE_MODE = 'remote'

Write-Host '启动 Pod2 服务 5182 ...' -ForegroundColor Cyan
Start-Process -FilePath $node -ArgumentList 'src/pod2/server.mjs' -WorkingDirectory $here -WindowStyle Minimized
Start-Sleep -Seconds 1

if ($WithBackend) {
    Write-Host '启动 Pod1 后端 5180（ANALYZE_MODE=remote → 5182）...' -ForegroundColor Cyan
    Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory (Join-Path $here 'backend') -WindowStyle Minimized
    Start-Sleep -Seconds 1
}

Write-Host '启动前端 5190 ...' -ForegroundColor Cyan
Start-Process -FilePath $node -ArgumentList 'tools/serve_ui.mjs' -WorkingDirectory $here -WindowStyle Minimized
Start-Sleep -Seconds 1

Write-Host ''
Write-Host '  Pod2 服务     http://127.0.0.1:5182/health' -ForegroundColor Green
Write-Host '  前端（UI）    http://127.0.0.1:5190/' -ForegroundColor Green
if ($WithBackend) { Write-Host '  Pod1 后端     http://127.0.0.1:5180/health  （/api/v1/* 经 5190 代理）' -ForegroundColor Green }
Write-Host '  原型（对照）  http://127.0.0.1:5178/   (需另跑 node server.mjs)' -ForegroundColor DarkGray
Write-Host ''
Write-Host '冒烟：' -ForegroundColor Yellow
Write-Host '  Invoke-RestMethod http://127.0.0.1:5182/health'
Write-Host '  node tools/e2e_three_links.mjs        # 5178 / 5182 / 5190'
if ($WithBackend) { Write-Host '  node tools/e2e_backend_chain.mjs      # 5180 → 5182' }
