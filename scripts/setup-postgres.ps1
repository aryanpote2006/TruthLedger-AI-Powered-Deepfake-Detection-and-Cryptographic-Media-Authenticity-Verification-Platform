$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RootDir "backend"
$McpDir = Join-Path $RootDir "mcp-server"
$SchemaPath = Join-Path $BackendDir "prisma\schema.prisma"
$PrismaCmd = Join-Path $BackendDir "node_modules\.bin\prisma.cmd"
$EnvFile = Join-Path $RootDir ".env"
$PsqlExe = "C:\Program Files\PostgreSQL\18\bin\psql.exe"

function Invoke-CheckedCommand {
  param(
    [Parameter(Mandatory = $true)][string]$StepLabel,
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string[]]$Arguments,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory
  )

  $displayCmd = "$Executable $($Arguments -join ' ')"
  Write-Host "[..] $StepLabel" -ForegroundColor Cyan
  Push-Location $WorkingDirectory
  try {
    & $Executable @Arguments
    $exitCode = $LASTEXITCODE
  } finally {
    Pop-Location
  }

  if ($exitCode -ne 0) {
    throw "$StepLabel failed (exit code $exitCode). Command: $displayCmd"
  }
}

try {
  if (-not (Test-Path $PsqlExe)) {
    throw "PostgreSQL 18 psql.exe not found at $PsqlExe"
  }
  if (-not (Test-Path $SchemaPath)) {
    throw "Prisma schema not found at $SchemaPath"
  }
  if (-not (Test-Path $PrismaCmd)) {
    throw "Prisma CLI not found at $PrismaCmd. Run npm --prefix backend install first."
  }

  if (-not (Test-Path $EnvFile)) {
    Copy-Item (Join-Path $RootDir ".env.example") $EnvFile
    Write-Host "[OK] Created .env from .env.example" -ForegroundColor Green
  }

  $envText = Get-Content $EnvFile -Raw
  if ($envText -match "YOUR_POSTGRES_PASSWORD") {
    $sec = Read-Host "Enter PostgreSQL 18 'postgres' password (stored only in gitignored .env)" -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

    $encoded = [System.Uri]::EscapeDataString($plain)
    $envText = $envText -replace "YOUR_POSTGRES_PASSWORD", $encoded
    Set-Content -Path $EnvFile -Value $envText -Encoding UTF8 -NoNewline
  }

  # Export root .env variables into process env without overwriting pre-existing non-empty shell vars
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
    throw "DATABASE_URL in .env must match postgresql://user:password@host:port/database?schema=..."
  }

  $dbUser = [System.Uri]::UnescapeDataString($m.Groups[1].Value)
  $dbPass = [System.Uri]::UnescapeDataString($m.Groups[2].Value)
  $dbHost = $m.Groups[3].Value
  $dbPort = if ($m.Groups[4].Success) { $m.Groups[4].Value } else { "5432" }
  $dbName = $m.Groups[5].Value
  $queryStr = $m.Groups[6].Value

  $schemaName = "public"
  if ($queryStr -match "(?:^|&)schema=([^&]+)") {
    $schemaName = [System.Uri]::UnescapeDataString($matches[1])
  }
  if ($schemaName -notmatch "^[A-Za-z_][A-Za-z0-9_]*$") {
    throw "Unsafe or invalid PostgreSQL schema name '$schemaName' in DATABASE_URL"
  }

  $env:PGPASSWORD = $dbPass

  Write-Host "[..] Verifying PostgreSQL database '$dbName' (target schema '$schemaName')..." -ForegroundColor Cyan
  $exists = & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$dbName';"
  if ($LASTEXITCODE -ne 0) {
    throw "Failed querying pg_database on ${dbHost}:${dbPort} as user '$dbUser'"
  }

  if (($exists | Out-String).Trim() -ne "1") {
    & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d postgres -c "CREATE DATABASE `"$dbName`";"
    if ($LASTEXITCODE -ne 0) {
      throw "Failed creating PostgreSQL database '$dbName'"
    }
    Write-Host "[OK] Created database '$dbName'" -ForegroundColor Green
  } else {
    Write-Host "[OK] Database '$dbName' exists (preserved untouched)" -ForegroundColor Green
  }

  & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $dbName -c "CREATE SCHEMA IF NOT EXISTS `"$schemaName`";" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Failed ensuring PostgreSQL schema '$schemaName' inside database '$dbName'"
  }

  # Safety check: never collide with an unrelated legacy schema (e.g., pre-existing 'public' data)
  $migrationsDir = Join-Path $BackendDir "prisma\migrations"
  $localMigrations = @()
  if (Test-Path $migrationsDir) {
    $localMigrations = Get-ChildItem -Path $migrationsDir -Directory | Select-Object -ExpandProperty Name
  }

  $hasPrismaMigrations = & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $dbName -tAc "SELECT 1 FROM information_schema.tables WHERE table_schema='$schemaName' AND table_name='_prisma_migrations';"
  if ($LASTEXITCODE -ne 0) {
    throw "Failed checking _prisma_migrations in schema '$schemaName'"
  }
  if (($hasPrismaMigrations | Out-String).Trim() -eq "1") {
    $appliedRaw = & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $dbName -tAc "SELECT migration_name FROM `"$schemaName`".`"_prisma_migrations`" ORDER BY started_at;"
    if ($LASTEXITCODE -ne 0) {
      throw "Failed reading $schemaName._prisma_migrations"
    }
    $appliedNames = @($appliedRaw -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $foreignMigrations = @($appliedNames | Where-Object { $localMigrations -notcontains $_ })
    if ($foreignMigrations.Count -gt 0) {
      throw "Target schema '$schemaName' already contains foreign Prisma migrations ($($foreignMigrations -join ', ')). Refusing to drop or overwrite existing user data. Point DATABASE_URL in .env to an isolated schema such as '?schema=truthledger_app'."
    }
  }

  # Verify Prisma version consistency (6.19.3)
  Invoke-CheckedCommand -StepLabel "Validating Prisma CLI version (expecting 6.19.3)" -Executable $PrismaCmd -Arguments @("--version") -WorkingDirectory $BackendDir

  # 1. Validate schema
  Invoke-CheckedCommand -StepLabel "Validating Prisma schema ($SchemaPath)" -Executable $PrismaCmd -Arguments @("validate", "--schema=$SchemaPath") -WorkingDirectory $BackendDir

  # 2. Generate Prisma Client
  Invoke-CheckedCommand -StepLabel "Generating Prisma Client" -Executable "npm.cmd" -Arguments @("run", "prisma:generate") -WorkingDirectory $BackendDir

  # 3. Apply or initialize migrations
  if ($localMigrations.Count -gt 0) {
    Invoke-CheckedCommand -StepLabel "Deploying Prisma migrations to schema '$schemaName'" -Executable $PrismaCmd -Arguments @("migrate", "deploy", "--schema=$SchemaPath") -WorkingDirectory $BackendDir
    Invoke-CheckedCommand -StepLabel "Checking Prisma migration status" -Executable $PrismaCmd -Arguments @("migrate", "status", "--schema=$SchemaPath") -WorkingDirectory $BackendDir
  } else {
    Invoke-CheckedCommand -StepLabel "Creating and applying initial Prisma migration to schema '$schemaName'" -Executable $PrismaCmd -Arguments @("migrate", "dev", "--name", "init", "--schema=$SchemaPath") -WorkingDirectory $BackendDir
  }

  # 4. Keep mcp-server Prisma client in sync if installed
  $srcPrismaClient = Join-Path $BackendDir "node_modules\.prisma"
  $dstPrismaParent = Join-Path $McpDir "node_modules"
  if ((Test-Path $srcPrismaClient) -and (Test-Path $dstPrismaParent)) {
    Write-Host "[..] Syncing generated Prisma Client to mcp-server..." -ForegroundColor Cyan
    Copy-Item -Path $srcPrismaClient -Destination $dstPrismaParent -Recurse -Force
  }

  # 5. Run idempotent seed
  Invoke-CheckedCommand -StepLabel "Running TruthLedger seed script" -Executable "npm.cmd" -Arguments @("run", "prisma:seed") -WorkingDirectory $BackendDir

  # 6. Verify table creation in target schema
  $tableCountRaw = & $PsqlExe -v ON_ERROR_STOP=1 -h $dbHost -p $dbPort -U $dbUser -d $dbName -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='$schemaName' AND table_type='BASE TABLE';"
  if ($LASTEXITCODE -ne 0) {
    throw "Failed counting tables in schema '$schemaName'"
  }
  $tableCount = ($tableCountRaw | Out-String).Trim()
  Write-Host "[OK] Verified $tableCount tables in PostgreSQL schema '$schemaName' of database '$dbName'." -ForegroundColor Green
  Write-Host "[OK] PostgreSQL 18 schema and seed data ready." -ForegroundColor Green
} catch {
  Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  $env:PGPASSWORD = $null
}
