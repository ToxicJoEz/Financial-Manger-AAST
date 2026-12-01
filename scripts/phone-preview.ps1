# Opens the local app on a phone (any network, VPN included) through a temporary Cloudflare tunnel.
# Started by phone_preview.bat. It serves the built app (fast, no live reload), shows the link and copies it, and
# stops everything it started when you press Enter or close the window. Uses the local test data only.
param([int]$StopAfterSeconds = 0)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$startedBackend = $false
$tunnel = $null
# The app server this script starts is remembered here, so a leftover one (from a window closed with X, which skips
# the clean-up) is restarted with the current code instead of being reused.
$pidFile = Join-Path $env:TEMP 'aast-phone-backend.pid'

function Test-Port([int]$port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try { $client.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $client.Dispose() }
}
function Wait-Url([string]$url, [int]$seconds, [string]$what) {
  for ($i = 0; $i -lt $seconds * 2; $i++) {
    try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 2 | Out-Null; return } catch { Start-Sleep -Milliseconds 500 }
  }
  throw "$what did not start in time."
}
function Get-PortPid([int]$port) {
  (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
}
function Stop-Port([int]$port) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
    ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
}

try {
  Write-Host ''
  Write-Host 'AAST Course Management - phone preview' -ForegroundColor Cyan
  Write-Host '--------------------------------------'

  $cloudflared = @("${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe", "$env:ProgramFiles\cloudflared\cloudflared.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $cloudflared) { $cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source }
  if (-not $cloudflared) { throw "Cloudflare's tunnel tool is not installed. Install it once with: winget install --id Cloudflare.cloudflared" }
  # A phone preview left running from a window closed with X: clear it (port 4175 and its tunnels are only ours).
  # Old tunnels are closed even when the app itself is gone, so no old link keeps pointing at this computer.
  $oldTunnels = @(Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'localhost:4175' })
  if ((Test-Port 4175) -or $oldTunnels.Count) {
    Write-Host 'Closing a phone preview that was left running...'
    Stop-Port 4175
    $oldTunnels | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1
  }
  # Our own leftover app server is restarted so it runs the current code; start_app.bat's server is reused.
  if ((Test-Port 5000) -and (Test-Path $pidFile) -and ((Get-Content $pidFile -Raw).Trim() -eq [string](Get-PortPid 5000))) {
    Write-Host 'Restarting the app server left from an earlier phone preview...'
    Stop-Port 5000
    Start-Sleep -Seconds 1
  }

  if (Test-Port 5000) {
    Write-Host 'Using the app server that is already running (start_app.bat).'
  } else {
    Write-Host 'Starting the local database and app server...'
    # The database runs in its own hidden window, so closing this one does not take it down.
    Start-Process node -ArgumentList 'src/scripts/localPostgres.js', 'start' -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -Wait
    # Through cmd: Windows PowerShell treats any warning a tool prints as a failure.
    cmd /c 'npm --prefix backend run db:deploy >nul 2>&1'
    if ($LASTEXITCODE -ne 0) { throw 'The local database could not be prepared. Is it running?' }
    Start-Process cmd.exe -ArgumentList '/c', 'npm --prefix backend run start' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
    $startedBackend = $true
    Wait-Url 'http://localhost:5000/api/health' 60 'The app server'
    Set-Content -Path $pidFile -Value (Get-PortPid 5000)
  }

  Write-Host 'Building the app (about 15 seconds)...'
  cmd /c 'npm --prefix frontend run build >nul 2>&1'
  if ($LASTEXITCODE -ne 0) { throw 'The app could not be built. Run "npm --prefix frontend run build" to see why.' }
  Start-Process cmd.exe -ArgumentList '/c', 'npm --prefix frontend run preview -- --strictPort' -WorkingDirectory $root -WindowStyle Hidden | Out-Null
  Wait-Url 'http://localhost:4175' 30 'The app'
  # The built app and its API, the same way the phone will use them.
  Wait-Url 'http://localhost:4175/api/health' 20 'The app server (through the built app)'

  Write-Host 'Opening the tunnel...'
  $log = Join-Path $env:TEMP 'aast-phone-tunnel.log'
  Remove-Item $log -ErrorAction SilentlyContinue
  $tunnel = Start-Process $cloudflared -ArgumentList 'tunnel', '--no-autoupdate', '--url', 'http://localhost:4175', '--logfile', $log -WindowStyle Hidden -PassThru
  $link = $null
  for ($i = 0; $i -lt 60 -and -not $link; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Path $log) { $link = [regex]::Match((Get-Content $log -Raw), 'https://[a-z0-9-]+\.trycloudflare\.com').Value }
    if ($tunnel.HasExited) {
      $why = if (Test-Path $log) { Get-Content $log -Raw } else { '' }
      if ($why -match 'failed to request quick Tunnel') { throw "Cloudflare's free link service is not answering right now (this is on their side, not the app). Wait a few minutes and run phone_preview.bat again. A VPN can also block it: try with it on or off." }
      throw 'The tunnel stopped. Check your internet connection and try again.'
    }
  }
  if (-not $link) { throw 'The tunnel did not give a link in time. Try again.' }
  try { Set-Clipboard $link } catch { }

  Write-Host ''
  Write-Host '  Open this link on your phone:' -ForegroundColor Green
  Write-Host ''
  Write-Host "     $link" -ForegroundColor Yellow
  Write-Host ''
  Write-Host '  (It is also copied, so you can paste it into a message to yourself.)'
  Write-Host '  A brand-new link can take up to a minute to start working. If the phone says it cannot find it, wait and reload.'
  Write-Host '  It shows your LOCAL test data. Keep the link private. It changes every time.'
  Write-Host '  After changes to the app, close this window and run phone_preview.bat again.'
  Write-Host ''
  if ($StopAfterSeconds -gt 0) { Start-Sleep -Seconds $StopAfterSeconds }
  else { Read-Host '  Press Enter here to stop the phone preview' | Out-Null }
}
catch {
  Write-Host ''
  Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
  Write-Host ''
  if ($StopAfterSeconds -eq 0) { Read-Host '  Press Enter to close' | Out-Null }
}
finally {
  Write-Host 'Stopping the phone preview...'
  if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
  Stop-Port 4175
  if ($startedBackend) { Stop-Port 5000; Remove-Item $pidFile -ErrorAction SilentlyContinue }
  Write-Host 'Stopped.'
}
