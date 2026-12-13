param(
  [switch]$SkipBlockchain,
  [switch]$SkipN8n
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RootDir "backend"
$BlockchainDir = Join-Path $RootDir "blockchain"
$EnvFile = Join-Path $RootDir ".env"

Write-Host "=== TruthLedger Startup Automation ===" -ForegroundColor Cyan

# 1. Load .env without overwriting existing shell overrides
if (-not (Test-Path $EnvFile)) {
  Write-Error ".env not found. Copy .env.example to .env and configure DATABASE_URL first."
  exit 1
}

Get-Content $EnvFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
    $idx = $line.IndexOf("=")
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
    if (-not [Environment]::GetEnvironmentVariable($k, "Process")) {
      [Environment]::SetEnvironmentVariable($k, $v, "Process")
    }
  }
}

[Environment]::SetEnvironmentVariable("NO_PROXY", "127.0.0.1,localhost,::1", "Process")
[Environment]::SetEnvironmentVariable("no_proxy", "127.0.0.1,localhost,::1", "Process")
[Environment]::SetEnvironmentVariable("HF_HUB_DISABLE_XET", "1", "Process")
[Environment]::SetEnvironmentVariable("HARDHAT_TELEMETRY_DISABLED", "1", "Process")
[Environment]::SetEnvironmentVariable("PYTHONUNBUFFERED", "1", "Process")

$LogsDir = if ($env:LOGS_DIR) { $env:LOGS_DIR } else { "D:\TruthLedgerData\logs" }
New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null
$PidFile = Join-Path $LogsDir "truthledger.pids.json"
$NullInputFile = Join-Path $LogsDir "empty.stdin"
if (-not (Test-Path $NullInputFile)) {
  [System.IO.File]::WriteAllBytes($NullInputFile, @())
}

# Helper: Proxy-immune HTTP request compatible with both Windows PowerShell 5.1 and PowerShell 7
function Invoke-LocalHttp {
  param(
    [Parameter(Mandatory = $true)][string]$Url,
    [string]$Method = "GET",
    [string]$Body = "",
    [int]$TimeoutMs = 3000
  )

  try {
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = $Method
    $req.Timeout = $TimeoutMs
    $req.ReadWriteTimeout = $TimeoutMs
    # Explicit $null Proxy bypasses system http_proxy/https_proxy cleanly across PS 5.1 and PS 7
    $req.Proxy = $null

    if ($Method -eq "POST" -and $Body) {
      $req.ContentType = "application/json"
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
      $req.ContentLength = $bytes.Length
      $reqStream = $req.GetRequestStream()
      $reqStream.Write($bytes, 0, $bytes.Length)
      $reqStream.Close()
    }

    $resp = $req.GetResponse()
    try {
      $statusCode = [int]$resp.StatusCode
      $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
      $content = $sr.ReadToEnd()
      $sr.Close()
      return @{ Ok = $true; StatusCode = $statusCode; Body = $content; Error = $null }
    } finally {
      $resp.Close()
    }
  } catch [System.Net.WebException] {
    $webResp = $_.Exception.Response
    if ($webResp) {
      try {
        $statusCode = [int]$webResp.StatusCode
        $sr = New-Object System.IO.StreamReader($webResp.GetResponseStream())
        $content = $sr.ReadToEnd()
        $sr.Close()
        return @{ Ok = $false; StatusCode = $statusCode; Body = $content; Error = $_.Exception.Message }
      } finally {
        $webResp.Close()
      }
    }
    return @{ Ok = $false; StatusCode = 0; Body = ""; Error = $_.Exception.Message }
  } catch {
    return @{ Ok = $false; StatusCode = 0; Body = ""; Error = $_.Exception.Message }
  }
}

function Test-PortInUse([int]$Port) {
  $client = $null
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
    if ($iar.AsyncWaitHandle.WaitOne(500, $false)) {
      $client.EndConnect($iar)
      return $true
    }
    return $false
  } catch {
    return $false
  } finally {
    if ($client) { $client.Dispose() }
  }
}

function Test-WindowsRedisConnection([string]$HostName, [int]$Port) {
  if (-not (Test-PortInUse $Port)) { return $false }
  $client = $null
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect($HostName, $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(2000, $false)) {
      return $false
    }
    $client.EndConnect($iar)
    $stream = $client.GetStream()
    $stream.ReadTimeout = 2000
    $stream.WriteTimeout = 2000
    $pingCmd = [System.Text.Encoding]::ASCII.GetBytes("*1`r`n`$4`r`nPING`r`n")
    $stream.Write($pingCmd, 0, $pingCmd.Length)
    $stream.Flush()
    $buf = New-Object byte[] 64
    $bytesRead = $stream.Read($buf, 0, $buf.Length)
    if ($bytesRead -le 0) { return $false }
    $resp = [System.Text.Encoding]::ASCII.GetString($buf, 0, $bytesRead)
    return ($resp -match "\+PONG")
  } catch {
    return $false
  } finally {
    if ($client) { $client.Dispose() }
  }
}

$spawned = @()
function Stop-TruthLedgerSpawnedOnFailure {
  foreach ($entry in $spawned) {
    if ($entry -and $entry.pid -and -not $entry.preExisting) {
      Stop-Process -Id ([int]$entry.pid) -Force -ErrorAction SilentlyContinue
    }
  }
}

function Start-ManagedProcess([string]$Name, [string]$FilePath, [string[]]$ArgumentList, [string]$WorkDir, [int]$Port) {
  if ($Port -gt 0 -and (Test-PortInUse $Port)) {
    Write-Host "[SKIP] $Name already listening on port $Port" -ForegroundColor Yellow
    return $null
  }
  $outLog = Join-Path $LogsDir "$Name.out.log"
  $errLog = Join-Path $LogsDir "$Name.err.log"
  $proc = Start-Process -FilePath $FilePath -ArgumentList $ArgumentList -WorkingDirectory $WorkDir -RedirectStandardInput $NullInputFile -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
  $creationTimeUtc = $null
  try { $creationTimeUtc = $proc.StartTime.ToUniversalTime().ToString("o") } catch {}
  $exeName = ""
  try { $exeName = $proc.ProcessName } catch { $exeName = [System.IO.Path]::GetFileNameWithoutExtension($FilePath) }
  Write-Host "[START] $Name (PID $($proc.Id), Port $Port)" -ForegroundColor Cyan
  return @{
    name = $Name
    pid = $proc.Id
    port = $Port
    proc = $proc
    exeName = $exeName
    creationTimeUtc = $creationTimeUtc
    preExisting = $false
  }
}

# 2. Check Node.js, Python, FFmpeg, PostgreSQL
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Write-Error "Node.js is required on PATH"; exit 1 }
$NodeExe = $nodeCmd.Source
$nodeVer = (& $NodeExe -v 2>$null)
Write-Host "[OK] Node.js $nodeVer ($NodeExe)" -ForegroundColor Green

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

if (-not (Test-PortInUse 5432)) {
  Write-Error "PostgreSQL 18 is not reachable on 127.0.0.1:5432"
  exit 1
}
Write-Host "[OK] PostgreSQL reachable on 127.0.0.1:5432" -ForegroundColor Green
if ($env:DATABASE_URL -match "YOUR_POSTGRES_PASSWORD") {
  Write-Warning "DATABASE_URL in .env still uses YOUR_POSTGRES_PASSWORD placeholder."
}

# 3. Start WSL2 Ubuntu Redis 8 FIRST and verify WSL PING + Windows TCP PING + Node.js ioredis PING
$redisHost = if ($env:REDIS_HOST) { $env:REDIS_HOST } else { "127.0.0.1" }
$redisPort = if ($env:REDIS_PORT) { [int]$env:REDIS_PORT } else { 6379 }

$existingWslKeepAlives = @(Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match "Ubuntu" -and $_.CommandLine -match "sleep\s+infinity" })

$linuxSleepAlive = $false
if ($existingWslKeepAlives.Count -gt 0) {
  $pgrepOut = (& wsl.exe -d Ubuntu -- pgrep -f "sleep infinity" 2>$null | Out-String).Trim()
  if ($pgrepOut) {
    $linuxSleepAlive = $true
  } else {
    Write-Host "[WARN] Removing $($existingWslKeepAlives.Count) stale WSL2 Ubuntu keep-alive wrapper(s)..." -ForegroundColor Yellow
    foreach ($stale in $existingWslKeepAlives) {
      Stop-Process -Id ([int]$stale.ProcessId) -Force -ErrorAction SilentlyContinue
    }
  }
}

$wslKeepAlive = $null
if ($linuxSleepAlive -and $existingWslKeepAlives.Count -gt 0) {
  $primaryKeepAlive = $existingWslKeepAlives[0]
  Write-Host "[SKIP] WSL2 Ubuntu keep-alive already active (PID $($primaryKeepAlive.ProcessId))" -ForegroundColor Yellow
  $spawned += @{ name = "wsl-redis-keepalive"; pid = [int]$primaryKeepAlive.ProcessId; port = 0; preExisting = $true }
} else {
  Write-Host "[..] Starting WSL2 Ubuntu Redis 8 keep-alive..." -ForegroundColor Cyan
  $wslOutLog = Join-Path $LogsDir "wsl-redis-keepalive.out.log"
  $wslErrLog = Join-Path $LogsDir "wsl-redis-keepalive.err.log"
  $wslKeepAlive = Start-Process -FilePath "wsl.exe" `
    -ArgumentList @("-d", "Ubuntu", "--exec", "sleep", "infinity") `
    -RedirectStandardInput $NullInputFile `
    -RedirectStandardOutput $wslOutLog `
    -RedirectStandardError $wslErrLog `
    -WindowStyle Hidden `
    -PassThru
  $spawned += @{ name = "wsl-redis-keepalive"; pid = $wslKeepAlive.Id; port = 0; proc = $wslKeepAlive; preExisting = $false }
}

$wslPong = $false
for ($i = 0; $i -lt 15; $i++) {
  if ($wslKeepAlive -and $wslKeepAlive.HasExited) {
    $errText = Get-Content (Join-Path $LogsDir "wsl-redis-keepalive.err.log") -Raw -ErrorAction SilentlyContinue
    Stop-TruthLedgerSpawnedOnFailure
    Write-Error "WSL2 Ubuntu keep-alive exited prematurely (code $($wslKeepAlive.ExitCode)): $errText"
    exit 1
  }
  $pingOut = (& wsl.exe -d Ubuntu -- redis-cli ping 2>$null)
  if (($pingOut | Out-String).Trim() -eq "PONG") {
    $wslPong = $true
    break
  }
  Start-Sleep -Seconds 1
}

if (-not $wslPong) {
  Stop-TruthLedgerSpawnedOnFailure
  Write-Error "WSL2 Ubuntu Redis 8 did not respond with PONG. Verify 'redis-server.service' is active in WSL2 Ubuntu."
  exit 1
}
Write-Host "[OK] WSL2 Ubuntu Redis 8 active (redis-cli PING -> PONG)" -ForegroundColor Green

$winRedisReady = $false
for ($i = 0; $i -lt 10; $i++) {
  if (Test-WindowsRedisConnection -HostName $redisHost -Port $redisPort) {
    $winRedisReady = $true
    break
  }
  Start-Sleep -Seconds 1
}

if (-not $winRedisReady) {
  Stop-TruthLedgerSpawnedOnFailure
  Write-Error "Windows could not establish TCP+PING connection to Redis at ${redisHost}:${redisPort}."
  exit 1
}

Push-Location $BackendDir
try {
  $nodePingOut = (& $NodeExe -e "const IORedis=require('ioredis');(async()=>{const c=new IORedis({host:process.env.REDIS_HOST||'127.0.0.1',port:Number(process.env.REDIS_PORT||6379),password:process.env.REDIS_PASSWORD||undefined,maxRetriesPerRequest:null,connectTimeout:3000,retryStrategy:()=>null});c.on('error',()=>{});try{const r=await c.ping();console.log(r);process.exit(r==='PONG'?0:1);}catch(e){console.error(e.message);process.exit(1);}finally{await c.quit().catch(()=>c.disconnect());}})()" 2>&1)
  if ($LASTEXITCODE -ne 0 -or (($nodePingOut | Out-String).Trim() -ne "PONG")) {
    Stop-TruthLedgerSpawnedOnFailure
    Write-Error "Node.js ioredis preflight failed against ${redisHost}:${redisPort}: $($nodePingOut | Out-String)"
    exit 1
  }
} finally {
  Pop-Location
}
Write-Host "[OK] Windows Node.js ioredis verified against ${redisHost}:${redisPort} (PONG)" -ForegroundColor Green

# 4. Start Express Backend API (5000) and verify real HTTP + DB + Redis readiness
$apiEntry = Start-ManagedProcess "backend-api" $NodeExe @("--import", "tsx", "src/server.ts") $BackendDir 5000
if ($apiEntry) { $spawned += $apiEntry }

$apiHealthUrl = "http://127.0.0.1:5000/api/v1/health"
$apiProbe = $null
$apiReady = $false
Write-Host "[..] Waiting for Express API + Redis readiness..." -ForegroundColor Yellow
for ($i = 0; $i -lt 25; $i++) {
  if ($apiEntry -and $apiEntry.proc.HasExited) {
    Write-Host "[ERROR] backend-api exited prematurely with code $($apiEntry.proc.ExitCode)" -ForegroundColor Red
    break
  }
  $apiProbe = Invoke-LocalHttp -Url $apiHealthUrl -TimeoutMs 3000
  if ($apiProbe.StatusCode -eq 200) {
    try {
      $parsed = $apiProbe.Body | ConvertFrom-Json
      if ($parsed.status -eq "ok" -and $parsed.components.database -eq "connected" -and $parsed.components.redis -eq "connected") {
        $apiReady = $true
        break
      }
    } catch {}
  }
  Start-Sleep -Seconds 1
}

if ($apiReady) {
  Write-Host "[OK] Express API ready (HTTP 200, database=connected, redis=connected)" -ForegroundColor Green
} else {
  Write-Host "[WARN] Express API did not reach ok/redis=connected yet (HTTP $($apiProbe.StatusCode)): $($apiProbe.Body) $($apiProbe.Error)" -ForegroundColor Yellow
}

# 5. Start BullMQ Workers (single process) and wait for all 6 queues ready
$existingWorker = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match "src[/\\]workers[/\\]index\.(ts|js)" } |
  Select-Object -First 1

$workerEntry = $null
if ($existingWorker) {
  Write-Host "[SKIP] backend-workers already running (PID $($existingWorker.ProcessId))" -ForegroundColor Yellow
  $spawned += @{ name = "backend-workers"; pid = [int]$existingWorker.ProcessId; port = 0; preExisting = $true }
} else {
  $workerEntry = Start-ManagedProcess "backend-workers" $NodeExe @("--import", "tsx", "src/workers/index.ts") $BackendDir 0
  if ($workerEntry) { $spawned += $workerEntry }
}

$workerOutLog = Join-Path $LogsDir "backend-workers.out.log"
$workerErrLog = Join-Path $LogsDir "backend-workers.err.log"
$workersReady = $false
Write-Host "[..] Waiting for BullMQ workers (6 queues)..." -ForegroundColor Yellow
for ($i = 0; $i -lt 25; $i++) {
  if ($workerEntry -and $workerEntry.proc.HasExited) {
    Write-Host "[ERROR] BullMQ workers exited with code $($workerEntry.proc.ExitCode)" -ForegroundColor Red
    break
  }
  if (Test-Path $workerOutLog) {
    $wOut = Get-Content $workerOutLog -Raw -ErrorAction SilentlyContinue
    if ($wOut -match '"message":"bullmq_workers_ready"') {
      $workersReady = $true
      break
    }
  }
  Start-Sleep -Seconds 1
}

# 6. Start supporting services: Mailpit, FastAPI AI, RAG, Hardhat, n8n, Frontend
$MailpitPath = $env:MAILPIT_PATH
if ($MailpitPath -and (Test-Path $MailpitPath)) {
  $entry = Start-ManagedProcess "mailpit" $MailpitPath @("--smtp", "127.0.0.1:1025", "--listen", "127.0.0.1:8025") $RootDir 8025
  if ($entry) { $spawned += $entry }
} else {
  Write-Warning "Mailpit binary not found at $MailpitPath"
}

$entry = Start-ManagedProcess "ai-service" $PyExe @("-u", "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000") (Join-Path $RootDir "ai-service") 8000
if ($entry) { $spawned += $entry }

$entry = Start-ManagedProcess "rag-service" $PyExe @("-u", "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8100") (Join-Path $RootDir "rag-service") 8100
if ($entry) { $spawned += $entry }

$hardhatDeployOk = $true
if (-not $SkipBlockchain) {
  $hardhatAlreadyUp = Test-PortInUse 8545
  if (-not $hardhatAlreadyUp) {
    $entry = Start-ManagedProcess "hardhat-node" "cmd.exe" @("/c", "node_modules\.bin\hardhat.cmd node --port 8545 < NUL") $BlockchainDir 8545
    if ($entry) { $spawned += $entry }
    for ($i = 0; $i -lt 30; $i++) {
      if (Test-PortInUse 8545) { break }
      Start-Sleep -Milliseconds 500
    }
  } else {
    Write-Host "[SKIP] hardhat-node already listening on port 8545" -ForegroundColor Yellow
  }

  $deployFile = Join-Path $BlockchainDir "deployments\localhost.json"
  if (-not $hardhatAlreadyUp -or -not (Test-Path $deployFile)) {
    Write-Host "[..] Deploying TruthLedgerRegistry to local Hardhat node..." -ForegroundColor Yellow
    Push-Location $BlockchainDir
    try {
      $deployOut = (& cmd.exe /c "node_modules\.bin\hardhat.cmd run scripts/deploy.ts --network localhost < NUL" 2>&1)
      if ($LASTEXITCODE -ne 0) {
        $hardhatDeployOk = $false
        Write-Warning "Hardhat deploy returned exit code ${LASTEXITCODE}: $($deployOut | Out-String)"
      } else {
        Write-Host "[OK] TruthLedgerRegistry deployed to localhost (8545)" -ForegroundColor Green
      }
    } finally {
      Pop-Location
    }
  }
}

if (-not $SkipN8n) {
  $n8nCmd = Get-Command n8n -ErrorAction SilentlyContinue
  $n8nLocal = Join-Path $RootDir "n8n\node_modules\.bin\n8n.cmd"
  $n8nDataBin = "D:\TruthLedgerData\n8n_runtime\node_modules\.bin\n8n.cmd"
  if ($n8nCmd) {
    $entry = Start-ManagedProcess "n8n" $n8nCmd.Source @("start") $RootDir 5678
    if ($entry) { $spawned += $entry }
  } elseif (Test-Path $n8nDataBin) {
    $entry = Start-ManagedProcess "n8n" "cmd.exe" @("/c", "$n8nDataBin start < NUL") $RootDir 5678
    if ($entry) { $spawned += $entry }
  } elseif (Test-Path $n8nLocal) {
    $entry = Start-ManagedProcess "n8n" "cmd.exe" @("/c", "$n8nLocal start < NUL") $RootDir 5678
    if ($entry) { $spawned += $entry }
  } else {
    Write-Warning "n8n binary not installed locally; skipping n8n startup."
  }
}

$entry = Start-ManagedProcess "frontend" $NodeExe @("node_modules\vite\bin\vite.js", "--host", "127.0.0.1", "--port", "5173") (Join-Path $RootDir "frontend") 5173
if ($entry) { $spawned += $entry }

# Save serializable PID registry, merging any still-running previously registered TruthLedger entries
$mergedByName = @{}
if (Test-Path $PidFile) {
  try {
    $prevRecords = Get-Content $PidFile -Raw | ConvertFrom-Json
    if ($prevRecords -isnot [System.Array]) { $prevRecords = @($prevRecords) }
    foreach ($prev in $prevRecords) {
      if ($prev -and $prev.name -and $prev.pid) {
        $live = Get-Process -Id ([int]$prev.pid) -ErrorAction SilentlyContinue
        if ($live) {
          $mergedByName[$prev.name] = @{
            name = $prev.name
            pid = [int]$prev.pid
            port = [int]$prev.port
            exeName = $prev.exeName
            creationTimeUtc = $prev.creationTimeUtc
            preExisting = [bool]$prev.preExisting
          }
        }
      }
    }
  } catch {}
}
foreach ($s in $spawned) {
  if ($s -and $s.name -and $s.pid) {
    $mergedByName[$s.name] = @{
      name = $s.name
      pid = [int]$s.pid
      port = [int]$s.port
      exeName = $s.exeName
      creationTimeUtc = $s.creationTimeUtc
      preExisting = [bool]$s.preExisting
    }
  }
}
$pidRecords = @($mergedByName.Values)
$pidRecords | ConvertTo-Json -Depth 3 | Set-Content -Path $PidFile -Encoding UTF8

# 7. Independent HTTP readiness verification across all services (waits up to 45s without false failures)
Write-Host "[..] Verifying independent HTTP readiness for all services..." -ForegroundColor Yellow

$procByName = @{}
foreach ($s in $spawned) {
  if ($s -and $s.name -and $s.proc) { $procByName[$s.name] = $s.proc }
}

$serviceSpecs = @(
  @{ Name = "Frontend UI";   Url = "http://127.0.0.1:5173";               Critical = $true;  Method = "GET";  Body = ""; LogName = "frontend" },
  @{ Name = "Express API";   Url = "http://127.0.0.1:5000/api/v1/health"; Critical = $true;  Method = "GET";  Body = ""; LogName = "backend-api" },
  @{ Name = "FastAPI AI";    Url = "http://127.0.0.1:8000/health";        Critical = $true;  Method = "GET";  Body = ""; LogName = "ai-service" },
  @{ Name = "RAG Service";   Url = "http://127.0.0.1:8100/health";        Critical = $true;  Method = "GET";  Body = ""; LogName = "rag-service" },
  @{ Name = "Mailpit UI";    Url = "http://127.0.0.1:8025";               Critical = $true;  Method = "GET";  Body = ""; LogName = "mailpit" }
)
if (-not $SkipBlockchain) {
  $serviceSpecs += @{ Name = "Hardhat RPC"; Url = "http://127.0.0.1:8545"; Critical = $false; Method = "POST"; Body = '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'; LogName = "hardhat-node" }
}
if (-not $SkipN8n) {
  $serviceSpecs += @{ Name = "n8n"; Url = "http://127.0.0.1:5678/healthz"; Critical = $false; Method = "GET"; Body = ""; LogName = "n8n" }
}

$results = @{}
$deadline = (Get-Date).AddSeconds(65)
do {
  $pendingCount = 0
  foreach ($svc in $serviceSpecs) {
    if ($results.ContainsKey($svc.Name) -and $results[$svc.Name].Ok) { continue }
    $probe = Invoke-LocalHttp -Url $svc.Url -Method $svc.Method -Body $svc.Body -TimeoutMs 2500
    $results[$svc.Name] = $probe
    if (-not $probe.Ok) { $pendingCount++ }
  }
  if ($pendingCount -eq 0) { break }
  Start-Sleep -Seconds 1
} while ((Get-Date) -lt $deadline)

Write-Host "`n=== Service Status ===" -ForegroundColor Cyan
$hasCriticalFailure = $false
$apiJson = $null

foreach ($svc in $serviceSpecs) {
  $res = $results[$svc.Name]
  if ($res.Ok -and $res.StatusCode -eq 200) {
    Write-Host ("[UP]   {0,-15} -> {1} (HTTP {2})" -f $svc.Name, $svc.Url, $res.StatusCode) -ForegroundColor Green
    if ($svc.Name -eq "Express API") {
      try { $apiJson = $res.Body | ConvertFrom-Json } catch {}
    }
  } else {
    $detail = if ($res.StatusCode -gt 0) { "HTTP $($res.StatusCode): $($res.Body)" } else { $res.Error }
    $procInfo = ""
    if ($procByName.ContainsKey($svc.LogName)) {
      $p = $procByName[$svc.LogName]
      $procInfo = " [PID=$($p.Id), HasExited=$($p.HasExited)]"
    }
    Write-Host ("[DOWN] {0,-15} -> {1} ({2}){3}" -f $svc.Name, $svc.Url, $detail, $procInfo) -ForegroundColor Red
    if ($svc.Critical) { $hasCriticalFailure = $true }
    foreach ($ext in @("out.log", "err.log")) {
      $logPath = Join-Path $LogsDir "$($svc.LogName).$ext"
      if (Test-Path $logPath) {
        $tailLog = (Get-Content $logPath -Tail 5 -ErrorAction SilentlyContinue) -join " | "
        if ($tailLog) { Write-Host ("       Log tail ($($svc.LogName).$ext): $tailLog") -ForegroundColor DarkYellow }
      }
    }
  }
}

# Re-check API Redis health accurately from the latest /api/v1/health response
if (-not $apiJson -and $results["Express API"] -and $results["Express API"].Body) {
  try { $apiJson = $results["Express API"].Body | ConvertFrom-Json } catch {}
}

$apiRedisFinal = ($apiJson -and $apiJson.components.redis -eq "connected")
$apiDbFinal = ($apiJson -and $apiJson.components.database -eq "connected")

if ($apiRedisFinal) {
  Write-Host ("[UP]   {0,-15} -> {1}:{2} (API connected, latency={3}ms)" -f "Redis Bridge", $redisHost, $redisPort, $apiJson.diagnostics.redisPingLatencyMs) -ForegroundColor Green
} else {
  $redisErrInfo = if ($apiJson -and $apiJson.diagnostics.redisError) { $apiJson.diagnostics.redisError } else { "health endpoint unavailable" }
  Write-Host ("[DOWN] {0,-15} -> {1}:{2} ({3})" -f "Redis Bridge", $redisHost, $redisPort, $redisErrInfo) -ForegroundColor Red
  $hasCriticalFailure = $true
}

if (-not $apiDbFinal) {
  Write-Host "[DOWN] Database        -> PostgreSQL not reporting connected at /api/v1/health" -ForegroundColor Red
  $hasCriticalFailure = $true
}

if ($workersReady) {
  Write-Host "[UP]   BullMQ Workers  -> 6 queues ready (Redis connected)" -ForegroundColor Green
} else {
  Write-Host "[DOWN] BullMQ Workers  -> failed readiness check!" -ForegroundColor Red
  Get-Content $workerOutLog -Tail 10 -ErrorAction SilentlyContinue
  Get-Content $workerErrLog -Tail 10 -ErrorAction SilentlyContinue
  $hasCriticalFailure = $true
}

Write-Host "`nPID registry saved to $PidFile. Run scripts\stop-truthledger.ps1 to stop only TruthLedger services." -ForegroundColor Gray

if ($hasCriticalFailure) {
  Write-Error "One or more critical TruthLedger services failed health verification. Inspect diagnostics above."
  exit 1
}
