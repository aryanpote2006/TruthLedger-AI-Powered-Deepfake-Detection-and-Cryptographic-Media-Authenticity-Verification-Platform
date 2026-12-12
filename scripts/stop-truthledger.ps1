$ErrorActionPreference = "SilentlyContinue"
$LogsDir = if ($env:LOGS_DIR) { $env:LOGS_DIR } else { "D:\TruthLedgerData\logs" }
$PidFile = Join-Path $LogsDir "truthledger.pids.json"

Write-Host "=== TruthLedger Graceful Shutdown ===" -ForegroundColor Cyan

if (-not (Test-Path $PidFile)) {
  Write-Host "No active TruthLedger PID registry found at $PidFile." -ForegroundColor Yellow
  exit 0
}

$entries = Get-Content $PidFile -Raw | ConvertFrom-Json
if ($entries -isnot [System.Array]) { $entries = @($entries) }

function Stop-ProcessTree([int]$ParentPid) {
  $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$ParentPid"
  foreach ($child in $children) {
    Stop-ProcessTree -ParentPid ([int]$child.ProcessId)
  }
  Stop-Process -Id $ParentPid -Force -ErrorAction SilentlyContinue
}

foreach ($entry in $entries) {
  if ($entry -and $entry.pid) {
    $p = Get-Process -Id ([int]$entry.pid) -ErrorAction SilentlyContinue
    if ($p) {
      Write-Host "[STOP] $($entry.name) (PID $($entry.pid))" -ForegroundColor Yellow
      Stop-ProcessTree -ParentPid ([int]$entry.pid)
    } else {
      Write-Host "[GONE] $($entry.name) (PID $($entry.pid))" -ForegroundColor Gray
    }
  }
}

Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
Write-Host "TruthLedger spawned processes stopped without touching unrelated applications." -ForegroundColor Green
