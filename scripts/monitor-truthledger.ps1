param(
  [switch]$Json,
  [string]$OutFile = ""
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$BackupDir = if ($env:PG_BACKUP_DIR) { $env:PG_BACKUP_DIR } else { "D:\TruthLedgerData\backups\postgres" }
$LogsDir = if ($env:LOGS_DIR) { $env:LOGS_DIR } else { "D:\TruthLedgerData\logs" }

function Test-LocalHttp {
  param([string]$Url, [int]$TimeoutSec = 3)
  try {
    $req = [System.Net.HttpWebRequest]::Create($Url)
    $req.Method = "GET"
    $req.Timeout = $TimeoutSec * 1000
    $req.ReadWriteTimeout = $TimeoutSec * 1000
    $req.Proxy = $null
    $resp = [System.Net.HttpWebResponse]$req.GetResponse()
    $code = [int]$resp.StatusCode
    $stream = $resp.GetResponseStream()
    $reader = New-Object System.IO.StreamReader($stream)
    $body = $reader.ReadToEnd()
    $reader.Close()
    $resp.Close()
    return [ordered]@{ reachable = $true; statusCode = $code; body = $body }
  } catch [System.Net.WebException] {
    $code = 0
    if ($_.Exception.Response) {
      $code = [int]$_.Exception.Response.StatusCode
    }
    return [ordered]@{ reachable = $false; statusCode = $code; error = $_.Exception.Message }
  } catch {
    return [ordered]@{ reachable = $false; statusCode = 0; error = $_.Exception.Message }
  }
}

function Test-LocalPort {
  param([int]$Port)
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(1000, $false)
    if ($ok -and $client.Connected) {
      $client.EndConnect($iar)
      $client.Close()
      return $true
    }
    $client.Close()
    return $false
  } catch {
    return $false
  }
}

$drives = @{}
foreach ($dl in @("C", "D")) {
  try {
    $d = Get-PSDrive -Name $dl -ErrorAction Stop
    $freeGb = [math]::Round($d.Free / 1GB, 2)
    $usedGb = [math]::Round($d.Used / 1GB, 2)
    $drives[$dl] = [ordered]@{
      freeGB = $freeGb
      usedGB = $usedGb
      warning = if ($dl -eq "C") { $freeGb -lt 2.0 } else { $freeGb -lt 10.0 }
      critical = if ($dl -eq "C") { $freeGb -lt 1.0 } else { $freeGb -lt 3.0 }
    }
  } catch {
    $drives[$dl] = [ordered]@{ error = "unavailable" }
  }
}

$osInfo = Get-CimInstance Win32_OperatingSystem
$totalRamMb = [math]::Round($osInfo.TotalVisibleMemorySize / 1024, 1)
$freeRamMb = [math]::Round($osInfo.FreePhysicalMemory / 1024, 1)

$gpuInfo = [ordered]@{ available = $false }
try {
  $smi = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
  if ($smi) {
    $raw = (& $smi.Source --query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu --format=csv,noheader,nounits | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $raw) {
      $parts = ($raw -split "`n")[0] -split ","
      $gpuInfo = [ordered]@{
        available = $true
        name = $parts[0].Trim()
        vramUsedMB = [double]$parts[1].Trim()
        vramTotalMB = [double]$parts[2].Trim()
        utilizationPct = [double]$parts[3].Trim()
        temperatureC = [double]$parts[4].Trim()
      }
    }
  }
} catch {
  $gpuInfo = [ordered]@{ available = $false; error = $_.Exception.Message }
}

$pgService = Get-Service -Name "postgresql*" -ErrorAction SilentlyContinue | Select-Object -First 1
$wslRedisPong = $false
try {
  $pongOut = (& wsl.exe -d Ubuntu -- redis-cli ping 2>$null | Out-String).Trim()
  $wslRedisPong = ($pongOut -eq "PONG")
} catch {
  $wslRedisPong = $false
}

$latestBackup = $null
if (Test-Path $BackupDir) {
  $dump = Get-ChildItem -Path $BackupDir -Filter "*.dump" -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
  if ($dump) {
    $ageHours = [math]::Round(((Get-Date).ToUniversalTime() - $dump.LastWriteTimeUtc).TotalHours, 2)
    $latestBackup = [ordered]@{
      file = $dump.Name
      sizeBytes = $dump.Length
      sha256Present = (Test-Path "$($dump.FullName).sha256")
      ageHours = $ageHours
      stale = ($ageHours -gt 48)
    }
  }
}

$apiHealth = Test-LocalHttp -Url "http://127.0.0.1:5000/api/v1/health"
$aiHealth = Test-LocalHttp -Url "http://127.0.0.1:8000/health"
$ragHealth = Test-LocalHttp -Url "http://127.0.0.1:8100/health"
$frontendHealth = Test-LocalHttp -Url "http://127.0.0.1:5173"
$mailpitHealth = Test-LocalHttp -Url "http://127.0.0.1:8025"

$snapshot = [ordered]@{
  timestampUtc = (Get-Date).ToUniversalTime().ToString("o")
  infrastructure = [ordered]@{
    postgresqlService = if ($pgService) { "$($pgService.Name) ($($pgService.Status))" } else { "not_found" }
    postgresqlPort5432 = Test-LocalPort 5432
    wslRedisPong = $wslRedisPong
    redisPort6379 = Test-LocalPort 6379
    hardhatPort8545 = Test-LocalPort 8545
    n8nPort5678 = Test-LocalPort 5678
  }
  httpServices = [ordered]@{
    expressApi = [ordered]@{ reachable = $apiHealth.reachable; statusCode = $apiHealth.statusCode }
    fastApiAi = [ordered]@{ reachable = $aiHealth.reachable; statusCode = $aiHealth.statusCode }
    ragService = [ordered]@{ reachable = $ragHealth.reachable; statusCode = $ragHealth.statusCode }
    frontendVite = [ordered]@{ reachable = $frontendHealth.reachable; statusCode = $frontendHealth.statusCode }
    mailpitUi = [ordered]@{ reachable = $mailpitHealth.reachable; statusCode = $mailpitHealth.statusCode }
  }
  resources = [ordered]@{
    drives = $drives
    ramTotalMB = $totalRamMb
    ramFreeMB = $freeRamMb
    gpu = $gpuInfo
  }
  backups = [ordered]@{
    directory = $BackupDir
    latestDump = $latestBackup
  }
}

if ($OutFile) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null
  ($snapshot | ConvertTo-Json -Depth 6) | Set-Content -Path $OutFile -Encoding UTF8
} elseif (Test-Path $LogsDir) {
  ($snapshot | ConvertTo-Json -Depth 6) | Set-Content -Path (Join-Path $LogsDir "monitor-snapshot.json") -Encoding UTF8
}

if ($Json) {
  $snapshot | ConvertTo-Json -Depth 6
} else {
  Write-Host "=== TruthLedger Operational Health Snapshot ($($snapshot.timestampUtc)) ===" -ForegroundColor Cyan
  Write-Host ("  Drives      : C: {0} GB free | D: {1} GB free" -f $drives.C.freeGB, $drives.D.freeGB)
  Write-Host ("  Memory      : {0} MB free / {1} MB total" -f $freeRamMb, $totalRamMb)
  if ($gpuInfo.available) {
    Write-Host ("  GPU         : {0} | VRAM {1}/{2} MB | Util {3}% | {4} C" -f $gpuInfo.name, $gpuInfo.vramUsedMB, $gpuInfo.vramTotalMB, $gpuInfo.utilizationPct, $gpuInfo.temperatureC)
  }
  Write-Host ("  Postgres/Red: PG=$($snapshot.infrastructure.postgresqlPort5432) | RedisPING=$wslRedisPong | Hardhat=$($snapshot.infrastructure.hardhatPort8545) | n8n=$($snapshot.infrastructure.n8nPort5678)")
  Write-Host ("  HTTP Service: API=$($apiHealth.reachable)($($apiHealth.statusCode)) AI=$($aiHealth.reachable) RAG=$($ragHealth.reachable) FE=$($frontendHealth.reachable) Mailpit=$($mailpitHealth.reachable)")
  if ($latestBackup) {
    Write-Host ("  Latest Dump : $($latestBackup.file) ($($latestBackup.sizeBytes) B, age $($latestBackup.ageHours)h, sha256=$($latestBackup.sha256Present))")
  } else {
    Write-Host "  Latest Dump : NONE FOUND" -ForegroundColor Yellow
  }
}
