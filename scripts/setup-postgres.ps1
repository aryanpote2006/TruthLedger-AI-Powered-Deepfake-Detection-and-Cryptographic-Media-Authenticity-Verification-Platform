$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $RootDir ".env"
$PsqlExe = "C:\Program Files\PostgreSQL\18\bin\psql.exe"

if (-not (Test-Path $PsqlExe)) {
  Write-Error "PostgreSQL 18 psql.exe not found at $PsqlExe"
  exit 1
}

if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $RootDir ".env.example") $EnvFile
}

$envText = Get-Content $EnvFile -Raw
if ($envText -match "YOUR_POSTGRES_PASSWORD") {
  $sec = Read-Host "Enter PostgreSQL 18 'postgres' password (stored only in gitignored .env)" -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

  $encoded = [System.Uri]::EscapeDataString($plain)
  $envText = $envText -replace "YOUR_POSTGRES_PASSWORD", $encoded
  Set-Content -Path $EnvFile -Value $envText -Encoding UTF8
  $env:PGPASSWORD = $plain
} else {
  $m = [regex]::Match($envText, "DATABASE_URL=postgresql://[^:]+:([^@]+)@")
  if ($m.Success) {
    $env:PGPASSWORD = [System.Uri]::UnescapeDataString($m.Groups[1].Value)
  }
}

Write-Host "[..] Ensuring 'truthledger' database exists..." -ForegroundColor Cyan
$exists = & $PsqlExe -h 127.0.0.1 -p 5432 -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='truthledger';"
if ($exists.Trim() -ne "1") {
  & $PsqlExe -h 127.0.0.1 -p 5432 -U postgres -c "CREATE DATABASE truthledger;"
  Write-Host "[OK] Created database 'truthledger'" -ForegroundColor Green
} else {
  Write-Host "[OK] Database 'truthledger' already exists" -ForegroundColor Green
}
$env:PGPASSWORD = $null

# Export root .env variables into process env so Prisma CLI inside backend/ sees DATABASE_URL
Get-Content $EnvFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
    $idx = $line.IndexOf("=")
    [Environment]::SetEnvironmentVariable($line.Substring(0, $idx).Trim(), $line.Substring($idx + 1).Trim(), "Process")
  }
}

Write-Host "[..] Running Prisma generate, migrate, and seed..." -ForegroundColor Cyan
& cmd.exe /c "npm --prefix `"$RootDir\backend`" run prisma:generate"
& cmd.exe /c "npx --prefix `"$RootDir\backend`" prisma migrate dev --name init"
& cmd.exe /c "npm --prefix `"$RootDir\backend`" run prisma:seed"

Write-Host "[OK] PostgreSQL 18 schema and seed data ready." -ForegroundColor Green
