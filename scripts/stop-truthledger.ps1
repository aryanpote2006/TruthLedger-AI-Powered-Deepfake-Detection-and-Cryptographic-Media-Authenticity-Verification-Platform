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
    if ($entry.preExisting -eq $true) {
      Write-Host "[SKIP] $($entry.name) (PID $($entry.pid)) was pre-existing; leaving untouched" -ForegroundColor Gray
      continue
    }
    $pidInt = [int]$entry.pid
    $p = Get-Process -Id $pidInt -ErrorAction SilentlyContinue
    if (-not $p) {
      Write-Host "[GONE] $($entry.name) (PID $pidInt)" -ForegroundColor Gray
      continue
    }
    if ($entry.exeName -and ($p.ProcessName -ne [string]$entry.exeName)) {
      Write-Host "[SKIP] PID $pidInt process name '$($p.ProcessName)' does not match '$($entry.exeName)' (possible PID reuse)" -ForegroundColor DarkYellow
      continue
    }
    if ($entry.creationTimeUtc) {
      try {
        $expectedStart = [DateTimeOffset]::Parse([string]$entry.creationTimeUtc).UtcDateTime
        $actualStart = $p.StartTime.ToUniversalTime()
        if ([Math]::Abs(($actualStart - $expectedStart).TotalSeconds) -gt 10) {
          Write-Host "[SKIP] PID $pidInt start time mismatch (possible PID reuse); leaving running" -ForegroundColor DarkYellow
          continue
        }
      } catch {}
    }
    Write-Host "[STOP] $($entry.name) (PID $pidInt)" -ForegroundColor Yellow
    Stop-ProcessTree -ParentPid $pidInt
  }
}

Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
Write-Host "TruthLedger spawned processes stopped without touching unrelated applications." -ForegroundColor Green
