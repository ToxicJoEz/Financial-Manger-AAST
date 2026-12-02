# Used by start_app.bat: closes this app's own leftover servers (5000 and 5175) so it can start fresh.
# Anything else on those ports is left alone, and named so it can be closed by hand.
$root = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $env:TEMP 'aast-phone-backend.pid'
$recorded = if (Test-Path $pidFile) { "$(Get-Content $pidFile -Raw)".Trim() } else { '' }

function Get-Listener([int]$port) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
}
function Get-Info($id) { Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue }

foreach ($port in 5000, 5175) {
  foreach ($id in @(Get-Listener $port)) {
    $process = Get-Info $id
    if (-not $process) { continue }
    $line = "$($process.CommandLine)"
    $ours = $process.Name -eq 'node.exe' -and (
      "$id" -eq $recorded -or
      ($port -eq 5000 -and $line -match 'src[\\/]server\.js') -or
      ($port -eq 5175 -and $line -like "*$root*vite*")
    )
    if (-not $ours) {
      Write-Host "Port $port is used by another program: $($process.Name) (process $id). Close it, then start again." -ForegroundColor Red
      exit 1
    }
    Write-Host "Closing the app server left running on port $port..."
    # A watcher (npm run dev) would start the server again, so it goes too.
    $parent = Get-Info $process.ParentProcessId
    if ($parent -and $parent.Name -eq 'node.exe' -and "$($parent.CommandLine)" -match 'nodemon|--watch') {
      Stop-Process -Id $parent.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 20 -and (Get-Listener $port); $i++) { Start-Sleep -Milliseconds 250 }
    if (Get-Listener $port) {
      Write-Host "Port $port could not be freed." -ForegroundColor Red
      exit 1
    }
  }
}
Remove-Item $pidFile -ErrorAction SilentlyContinue
exit 0
