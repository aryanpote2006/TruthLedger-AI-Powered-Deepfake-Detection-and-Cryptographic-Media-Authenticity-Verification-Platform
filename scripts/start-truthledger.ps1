param(
  [switch]$SkipBlockchain,
  [switch]$SkipN8n
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $RootDir ".env"

Write-Host "=== TruthLedger Startup Automation ===" -ForegroundColor Cyan

# 1. Load .env without overwriting existing shell overrides
if (-not (Test-Path $EnvFile)) {
  Write-Error ".env not found. Copy .env.example to .env and configure DATABASE_URL first."
  exit 1
}

$envVars = @{}
Get-Content $EnvFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
    $idx = $line.IndexOf("=")
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim()
    $envVars[$k] = $v
    if (-not [Environment]::GetEnvironmentVariable($k, "Process")) {
      [Environment]::SetEnvironmentVariable($k, $v, "Process")
    }
  }
}

[Environment]::SetEnvironmentVariable("NO_PROXY", "127.0.0.1,localhost", "Process")
[Environment]::SetEnvironmentVariable("no_proxy", "127.0.0.1,localhost", "Process")
[Environment]::SetEnvironmentVariable("HF_HUB_DISABLE_XET", "1", "Process")

$LogsDir = if ($env:LOGS_DIR) { $env:LOGS_DIR } else { "D:\TruthLedgerData\logs" }
New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null
$PidFile = Join-Path $LogsDir "truthledger.pids.json"

# 2. Check Node.js, Python, FFmpeg
$nodeVer = (& node -v 2>$null)
if (-not $nodeVer) { Write-Error "Node.js is required on PATH"; exit 1 }
Write-Host "[OK] Node.js $nodeVer" -ForegroundColor Green

$PyExe = if ($env:PYTHON_VENV_PATH) { $env:PYTHON_VENV_PATH } else { "D:\TruthLedgerData\venv\Scripts\python.exe" }
if (-not (Test-Path $PyExe)) { Write-Error "Python venv missing at $PyExe"; exit 1 }
$pyVer = (& $PyExe --version)
Write-Host "[OK] Python ($pyVer) at $PyExe" -ForegroundColor Green

$FfmpegPath = $env:FFMPEG_PATH
if (-not $FfmpegPath -or -not (Test-Path $FfmpegPath)) {
  $cmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
  if ($cmd) { $FfmpegPath = $cmd.Source } else { Write-Error "FFmpeg binary not found"; exit 1 }
}
Write-Host "[OK] FFmpeg found at $FfmpegPath" -ForegroundColor Green

# 3. Check PostgreSQL
$pgPort = 5432
$pgCheck = Test-NetConnection -ComputerName 127.0.0.1 -Port $pgPort -WarningAction SilentlyContinue
if (-not $pgCheck.TcpTestSucceeded) {
  Write-Error "PostgreSQL 18 is not reachable on 127.0.0.1:$pgPort"
  exit 1
}
Write-Host "[OK] PostgreSQL reachable on 127.0.0.1:$pgPort" -ForegroundColor Green
if ($env:DATABASE_URL -match "YOUR_POSTGRES_PASSWORD") {
  Write-Warning "DATABASE_URL in .env still uses YOUR_POSTGRES_PASSWORD placeholder. Update it before running API database calls."
}

# 4. Check & start WSL2 Redis 8 with controlled keep-alive
$spawned = @()
Write-Host "[..] Starting WSL2 Ubuntu Redis 8 keep-alive..." -ForegroundColor Yellow
$wslKeepAlive = Start-Process -FilePath "wsl.exe" -ArgumentList @("-d", "Ubuntu", "-e", "bash", "-lc", "sudo service redis-server start >/dev/null 2>&1 || true; while true; do sleep 60; done") -WindowStyle Hidden -PassThru
$spawned += @{ name = "wsl-redis-keepalive"; pid = $wslKeepAlive.Id }

Start-Sleep -Seconds 3
$redisPing = (& wsl.exe -d Ubuntu -e bash -lc "redis-cli ping" 2>$null)
if ($redisPing -ne "PONG") {
  Write-Warning "WSL2 Redis did not return PONG yet ($redisPing)."
} else {
  Write-Host "[OK] WSL2 Redis 8 active (PONG)" -ForegroundColor Green
}

function Test-PortInUse([int]$Port) {
  $conn = Test-NetConnection -ComputerName 127.0.0.1 -Port $Port -WarningAction SilentlyContinue
  return [bool]$conn.TcpTestSucceeded
}

function Start-ManagedProcess([string]$Name, [string]$FilePath, [string[]]$ArgumentList, [string]$WorkDir, [int]$Port) {
  if ($Port -gt 0 -and (Test-PortInUse $Port)) {
    Write-Host "[SKIP] $Name already listening on port $Port" -ForegroundColor Yellow
    return $null
  }
  $outLog = Join-Path $LogsDir "$Name.out.log"
  $errLog = Join-Path $LogsDir "$Name.err.log"
  $proc = Start-Process -FilePath $FilePath -ArgumentList $ArgumentList -WorkingDirectory $WorkDir -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
  Write-Host "[START] $Name (PID $($proc.Id), Port $Port)" -ForegroundColor Cyan
  return @{ name = $Name; pid = $proc.Id; port = $Port }
}

# 5. Start Mailpit (1025 SMTP / 8025 UI)
$MailpitPath = $env:MAILPIT_PATH
if ($MailpitPath -and (Test-Path $MailpitPath)) {
  $entry = Start-ManagedProcess "mailpit" $MailpitPath @("--smtp", "127.0.0.1:1025", "--listen", "127.0.0.1:8025") $RootDir 8025
  if ($entry) { $spawned += $entry }
} else {
  Write-Warning "Mailpit binary not found at $MailpitPath"
}

# 6. Start FastAPI AI Service (8000)
$entry = Start-ManagedProcess "ai-service" $PyExe @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000") (Join-Path $RootDir "ai-service") 8000
if ($entry) { $spawned += $entry }

# 7. Start RAG Service (8100)
$entry = Start-ManagedProcess "rag-service" $PyExe @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8100") (Join-Path $RootDir "rag-service") 8100
if ($entry) { $spawned += $entry }

# 8. Start Hardhat Local Node (8545) and deploy TruthLedgerRegistry
if (-not $SkipBlockchain) {
  $entry = Start-ManagedProcess "hardhat-node" "cmd.exe" @("/c", "node_modules\.bin\hardhat.cmd node --port 8545") (Join-Path $RootDir "blockchain") 8545
  if ($entry) {
    $spawned += $entry
    for ($i = 0; $i -lt 15; $i++) {
      Start-Sleep -Milliseconds 600
      if (Test-PortInUse 8545) { break }
    }
    Write-Host "[..] Deploying TruthLedgerRegistry to local Hardhat node..." -ForegroundColor Yellow
    & cmd.exe /c "npm --prefix `"$RootDir\blockchain`" run deploy:local" | Out-Null
  }
}

# 9. Start Express API Backend (5000) and BullMQ Workers
$entry = Start-ManagedProcess "backend-api" "cmd.exe" @("/c", "npx tsx src/server.ts") (Join-Path $RootDir "backend") 5000
if ($entry) { $spawned += $entry }

$entry = Start-ManagedProcess "backend-workers" "cmd.exe" @("/c", "npx tsx src/workers/index.ts") (Join-Path $RootDir "backend") 0
if ($entry) { $spawned += $entry }

# 10. Start n8n (5678) if available
if (-not $SkipN8n) {
  $n8nCmd = Get-Command n8n -ErrorAction SilentlyContinue
  $n8nLocal = Join-Path $RootDir "n8n\node_modules\.bin\n8n.cmd"
  $n8nDataBin = "D:\TruthLedgerData\n8n_runtime\node_modules\.bin\n8n.cmd"
  if ($n8nCmd) {
    $entry = Start-ManagedProcess "n8n" $n8nCmd.Source @("start") $RootDir 5678
    if ($entry) { $spawned += $entry }
  } elseif (Test-Path $n8nDataBin) {
    $entry = Start-ManagedProcess "n8n" "cmd.exe" @("/c", "$n8nDataBin start") $RootDir 5678
    if ($entry) { $spawned += $entry }
  } elseif (Test-Path $n8nLocal) {
    $entry = Start-ManagedProcess "n8n" "cmd.exe" @("/c", "$n8nLocal start") $RootDir 5678
    if ($entry) { $spawned += $entry }
  } else {
    Write-Warning "n8n binary not installed locally; skipping n8n startup."
  }
}

# 11. Start React Frontend (5173)
$entry = Start-ManagedProcess "frontend" "cmd.exe" @("/c", "npx vite --host 127.0.0.1 --port 5173") (Join-Path $RootDir "frontend") 5173
if ($entry) { $spawned += $entry }

$spawned | ConvertTo-Json -Depth 3 | Set-Content -Path $PidFile -Encoding UTF8

# 12. Wait briefly & perform health checks
Write-Host "[..] Waiting for services to initialize..." -ForegroundColor Yellow
Start-Sleep -Seconds 6

$checks = @(
  @{ Name = "Frontend UI"; Url = "http://localhost:5173" },
  @{ Name = "Express API"; Url = "http://localhost:5000/api/v1/health" },
  @{ Name = "FastAPI AI"; Url = "http://localhost:8000/health" },
  @{ Name = "RAG Service"; Url = "http://localhost:8100/health" },
  @{ Name = "Mailpit UI"; Url = "http://localhost:8025" },
  @{ Name = "n8n"; Url = "http://localhost:5678/healthz" }
)

Write-Host "`n=== Service Status ===" -ForegroundColor Cyan
foreach ($c in $checks) {
  try {
    $r = Invoke-WebRequest -Uri $c.Url -TimeoutSec 3 -UseBasicParsing -NoProxy
    Write-Host ("[UP]   {0,-15} -> {1} (HTTP {2})" -f $c.Name, $c.Url, $r.StatusCode) -ForegroundColor Green
  } catch {
    Write-Host ("[DOWN] {0,-15} -> {1}" -f $c.Name, $c.Url) -ForegroundColor Yellow
  }
}

Write-Host "`nPID registry saved to $PidFile. Run scripts\stop-truthledger.ps1 to stop only TruthLedger services." -ForegroundColor Gray
