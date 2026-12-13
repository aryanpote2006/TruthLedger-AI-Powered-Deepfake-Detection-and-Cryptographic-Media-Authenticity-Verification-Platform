param(
  [string]$DumpFile = "",
  [string]$BackupDir = "",
  [switch]$KeepTestDb
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $RootDir ".env"
$PsqlExe = "C:\Program Files\PostgreSQL\18\bin\psql.exe"
$PgRestoreExe = "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe"

if (-not (Test-Path $PsqlExe)) {
  throw "PostgreSQL 18 psql.exe not found at $PsqlExe"
}
if (-not (Test-Path $PgRestoreExe)) {
  throw "PostgreSQL 18 pg_restore.exe not found at $PgRestoreExe"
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
$primaryDb = $m.Groups[5].Value
$queryStr = $m.Groups[6].Value

$schemaName = "truthledger_app"
if ($queryStr -match "(?:^|&)schema=([^&]+)") {
  $schemaName = [System.Uri]::UnescapeDataString($matches[1])
}
if ($schemaName -notmatch "^[A-Za-z_][A-Za-z0-9_]*$") {
  throw "Unsafe PostgreSQL schema identifier '$schemaName'"
}

if (-not $BackupDir) {
  $envBackupDir = [Environment]::GetEnvironmentVariable("PG_BACKUP_DIR", "Process")
  $BackupDir = if ($envBackupDir) { $envBackupDir } else { "D:\TruthLedgerData\backups\postgres" }
}

if (-not $DumpFile) {
  $latest = Get-ChildItem -Path $BackupDir -Filter "*.dump" -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
  if (-not $latest) {
    throw "No PostgreSQL .dump backup files found in $BackupDir"
  }
  $DumpFile = $latest.FullName
}

if (-not (Test-Path $DumpFile)) {
  throw "Specified dump file does not exist: $DumpFile"
}

$shaPath = "${DumpFile}.sha256"
if (-not (Test-Path $shaPath)) {
  throw "Missing SHA-256 checksum sidecar for $DumpFile"
}

$expectedSha = ((Get-Content $shaPath -Raw).Trim() -split "\s+")[0].ToLowerInvariant()
$actualSha = (Get-FileHash -Path $DumpFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($expectedSha -ne $actualSha) {
  throw "SHA-256 mismatch on backup file '$DumpFile' (expected=$expectedSha actual=$actualSha)"
}
Write-Host "[OK] Backup checksum verified ($actualSha)" -ForegroundColor Green

$verifyDb = "truthledger_p10_restore_verify"
if ($verifyDb -eq $primaryDb) {
  throw "Safety guard triggered: isolated verification database must not match primary DB '$primaryDb'"
}

$tablesToCompare = @(
  "User",
  "Role",
  "Permission",
  "Media",
  "Analysis",
  "ForensicRecord",
  "BlockchainRecord",
  "Report",
  "Notification",
  "AuditLog",
  "_prisma_migrations"
)

$prevPgPass = $env:PGPASSWORD
try {
  $env:PGPASSWORD = $dbPass

  Write-Host "[..] Preparing isolated verification database '$verifyDb' (primary '$primaryDb' remains untouched)..." -ForegroundColor Cyan
  & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d postgres -c "DROP DATABASE IF EXISTS `"$verifyDb`" WITH (FORCE);" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed dropping stale verification DB '$verifyDb'" }

  & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d postgres -c "CREATE DATABASE `"$verifyDb`";" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed creating isolated verification DB '$verifyDb'" }

  Write-Host "[..] Restoring $DumpFile into '$verifyDb' via pg_restore..." -ForegroundColor Cyan
  & $PgRestoreExe `
    --host=$dbHost `
    --port=$dbPort `
    --username=$dbUser `
    --dbname=$verifyDb `
    --no-owner `
    --no-privileges `
    --exit-on-error `
    $DumpFile

  if ($LASTEXITCODE -ne 0) {
    throw "pg_restore failed with exit code $LASTEXITCODE"
  }

  $mismatches = @()
  foreach ($tbl in $tablesToCompare) {
    $q = "SELECT COUNT(*) FROM `"$schemaName`".`"$tbl`";"
    $srcCount = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $primaryDb -tAc $q | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Failed counting primary table $schemaName.$tbl" }
    $dstCount = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $verifyDb -tAc $q | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "Failed counting restored table $schemaName.$tbl" }

    Write-Host ("  {0,-20} primary={1,-6} restored={2,-6}" -f $tbl, $srcCount, $dstCount)
    if ($srcCount -ne $dstCount) {
      $mismatches += "$tbl (primary=$srcCount restored=$dstCount)"
    }
  }

  if ($mismatches.Count -gt 0) {
    throw "Restore parity mismatch detected: $($mismatches -join ', ')"
  }

  # Compare schema structure (columns & data types) and foreign-key constraints
  $colQuery = "SELECT string_agg(table_name || '.' || column_name || ':' || data_type, '|' ORDER BY table_name, ordinal_position) FROM information_schema.columns WHERE table_schema = '$schemaName';"
  $srcCols = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $primaryDb -tAc $colQuery | Out-String).Trim()
  $dstCols = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $verifyDb -tAc $colQuery | Out-String).Trim()
  if ($srcCols -ne $dstCols) {
    throw "Restored schema column structure mismatch between '$primaryDb' and '$verifyDb'"
  }
  $colCountQuery = "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = '$schemaName';"
  $colCount = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $verifyDb -tAc $colCountQuery | Out-String).Trim()
  Write-Host "  Schema structure     columns=$colCount (100% column/type parity)"

  $fkQuery = "SELECT string_agg(tc.table_name || '.' || tc.constraint_name, '|' ORDER BY tc.table_name, tc.constraint_name) FROM information_schema.table_constraints tc WHERE tc.table_schema = '$schemaName' AND tc.constraint_type = 'FOREIGN KEY';"
  $srcFks = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $primaryDb -tAc $fkQuery | Out-String).Trim()
  $dstFks = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $verifyDb -tAc $fkQuery | Out-String).Trim()
  if ($srcFks -ne $dstFks) {
    throw "Foreign key constraint mismatch between '$primaryDb' and '$verifyDb'"
  }
  $fkCountQuery = "SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = '$schemaName' AND constraint_type = 'FOREIGN KEY';"
  $fkCount = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $verifyDb -tAc $fkCountQuery | Out-String).Trim()
  Write-Host "  Foreign keys         fks=$fkCount (100% FK constraint parity)"

  # Verify Prisma migrations applied state in restored DB
  $migQuery = "SELECT COUNT(*) FROM `"$schemaName`".""_prisma_migrations"" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;"
  $migApplied = (& $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $verifyDb -tAc $migQuery | Out-String).Trim()
  Write-Host "  Prisma migrations    applied=$migApplied"

  Write-Host "[OK] Isolated PostgreSQL restore verification passed across all $($tablesToCompare.Count) tables, $colCount columns, $fkCount FKs, and $migApplied migrations!" -ForegroundColor Green
} finally {
  if (-not $KeepTestDb) {
    & $PsqlExe -h $dbHost -p $dbPort -U $dbUser -d postgres -c "DROP DATABASE IF EXISTS `"$verifyDb`" WITH (FORCE);" 2>$null | Out-Null
  }
  $env:PGPASSWORD = $prevPgPass
}
