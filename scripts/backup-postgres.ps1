param(
  [string]$BackupDir = "",
  [int]$RetentionDays = 14,
  [int]$MinKeepCount = 5
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $RootDir ".env"
$PgDumpExe = "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe"
$PsqlExe = "C:\Program Files\PostgreSQL\18\bin\psql.exe"

if (-not (Test-Path $PgDumpExe)) {
  throw "PostgreSQL 18 pg_dump.exe not found at $PgDumpExe"
}
if (-not (Test-Path $PsqlExe)) {
  throw "PostgreSQL 18 psql.exe not found at $PsqlExe"
}
if (-not (Test-Path $EnvFile)) {
  throw ".env file not found at $EnvFile"
}

Get-Content $EnvFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
    $idx = $line.IndexOf("=")
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
    if ($k -eq "DATABASE_URL" -or -not [Environment]::GetEnvironmentVariable($k, "Process")) {
      [Environment]::SetEnvironmentVariable($k, $v, "Process")
    }
  }
}

$dbUrl = [Environment]::GetEnvironmentVariable("DATABASE_URL", "Process")
if (-not $dbUrl) {
  throw "DATABASE_URL is missing in .env"
}

$m = [regex]::Match($dbUrl, "^postgres(?:ql)?://([^:]+):([^@]+)@([^:/?]+)(?::(\d+))?/([^?\s]+)(?:\?([^\s]*))?$")
if (-not $m.Success) {
  throw "DATABASE_URL in .env does not match expected PostgreSQL URI format"
}

$dbUser = [System.Uri]::UnescapeDataString($m.Groups[1].Value)
$dbPass = [System.Uri]::UnescapeDataString($m.Groups[2].Value)
$dbHost = $m.Groups[3].Value
$dbPort = if ($m.Groups[4].Success) { $m.Groups[4].Value } else { "5432" }
$dbName = $m.Groups[5].Value
$queryStr = $m.Groups[6].Value

$schemaName = "truthledger_app"
if ($queryStr -match "(?:^|&)schema=([^&]+)") {
  $schemaName = [System.Uri]::UnescapeDataString($matches[1])
}

if (-not $BackupDir) {
  $envBackupDir = [Environment]::GetEnvironmentVariable("PG_BACKUP_DIR", "Process")
  $BackupDir = if ($envBackupDir) { $envBackupDir } else { "D:\TruthLedgerData\backups\postgres" }
}
if ($BackupDir.StartsWith("C:\", [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to store PostgreSQL backups on constrained C: drive ($BackupDir). Use D:\TruthLedgerData\backups\postgres."
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$driveInfo = Get-PSDrive D
if ($driveInfo.Free -lt 1GB) {
  throw "Insufficient free space on D: drive for PostgreSQL backup"
}

$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$dumpFileName = "${dbName}_${stamp}.dump"
$dumpPath = Join-Path $BackupDir $dumpFileName
$shaPath = "${dumpPath}.sha256"
$metaPath = "${dumpPath}.meta.json"

$prevPgPass = $env:PGPASSWORD
try {
  $env:PGPASSWORD = $dbPass

  Write-Host "[..] Starting native pg_dump for database '$dbName' (schema '$schemaName') -> $dumpPath" -ForegroundColor Cyan
  & $PgDumpExe `
    --host=$dbHost `
    --port=$dbPort `
    --username=$dbUser `
    --dbname=$dbName `
    --format=custom `
    --compress=6 `
    --no-owner `
    --no-privileges `
    --file=$dumpPath

  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $dumpPath)) {
    throw "pg_dump failed with exit code $LASTEXITCODE"
  }

  $item = Get-Item $dumpPath
  if ($item.Length -lt 1024) {
    throw "Backup dump file appears unexpectedly small ($($item.Length) bytes)"
  }

  $hash = (Get-FileHash -Path $dumpPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Set-Content -Path $shaPath -Value "$hash  $dumpFileName" -Encoding Ascii

  $pgVersionOut = (& $PgDumpExe --version | Out-String).Trim()
  $metaObj = [ordered]@{
    database = $dbName
    schema = $schemaName
    host = $dbHost
    port = [int]$dbPort
    createdAtUtc = (Get-Date).ToUniversalTime().ToString("o")
    fileName = $dumpFileName
    sizeBytes = $item.Length
    sha256 = $hash
    pgDumpVersion = $pgVersionOut
  }
  ($metaObj | ConvertTo-Json -Depth 4) | Set-Content -Path $metaPath -Encoding UTF8

  # Prune only older dumps exceeding BOTH RetentionDays and MinKeepCount
  $allDumps = Get-ChildItem -Path $BackupDir -Filter "*.dump" | Sort-Object LastWriteTimeUtc -Descending
  if ($allDumps.Count -gt $MinKeepCount) {
    $cutoff = (Get-Date).ToUniversalTime().AddDays(-1 * $RetentionDays)
    $toInspect = $allDumps | Select-Object -Skip $MinKeepCount
    foreach ($old in $toInspect) {
      if ($old.LastWriteTimeUtc -lt $cutoff) {
        Remove-Item -Force -ErrorAction SilentlyContinue $old.FullName, "$($old.FullName).sha256", "$($old.FullName).meta.json"
      }
    }
  }

  Write-Host "[OK] PostgreSQL backup created: $dumpPath ($($item.Length) bytes, sha256=$hash)" -ForegroundColor Green
} finally {
  $env:PGPASSWORD = $prevPgPass
}
