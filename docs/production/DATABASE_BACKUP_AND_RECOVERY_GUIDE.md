# TruthLedger — PostgreSQL 18 Backup & Recovery Operations Guide

**Scope:** Native Windows PostgreSQL 18 (`truthledger`, schema `truthledger_app`)  
**Policy:** No Docker containers; all backups written strictly to `D:\TruthLedgerData\backups\postgres`.

---

## 1. Creating a Verified Backup

Run from the repository root (`PowerShell 5.1+`):

```powershell
.\scripts\backup-postgres.ps1
```

Optional parameters:
- `-BackupDir "D:\TruthLedgerData\backups\postgres"` (cannot reside on `C:\`)
- `-RetentionDays 14`
- `-MinKeepCount 5`

Generated files per backup run:
1. `truthledger_YYYYMMDD_HHmmss.dump` — PostgreSQL custom binary archive (`--format=custom --compress=6`).
2. `truthledger_YYYYMMDD_HHmmss.dump.sha256` — SHA-256 integrity digest.
3. `truthledger_YYYYMMDD_HHmmss.dump.meta.json` — Timestamp, byte size, schema, SHA-256, and `pg_dump` version (zero credentials stored).

---

## 2. Verifying Backup Integrity Against an Isolated Database

Run periodically (and always before production schema migrations):

```powershell
.\scripts\verify-postgres-restore.ps1
```

Or verify a specific dump archive:

```powershell
.\scripts\verify-postgres-restore.ps1 -DumpFile "D:\TruthLedgerData\backups\postgres\truthledger_20261213_155303.dump"
```

Safety guarantees:
- Validates SHA-256 digest before touching PostgreSQL.
- Restores only into `truthledger_p10_restore_verify` (explicit guard blocks primary DB names).
- Compares exact table row counts across 11 core tables against live primary `truthledger`.
- Drops `truthledger_p10_restore_verify` cleanly on completion.

---

## 3. Emergency Production Restore Procedure

1. **Stop all writing services first** (`Express API`, `BullMQ workers`, `MCP server`):
   ```powershell
   .\scripts\stop-truthledger.ps1
   ```
2. **Verify the chosen dump checksum** using `Get-FileHash -Algorithm SHA256 <dump>` against `.sha256`.
3. **Take a safety snapshot of the damaged primary database** (even if partially broken) before overwriting.
4. **Restore into a fresh staging database first**, validate data integrity, then promote/swap via `pg_restore` into target database:
   ```powershell
   & "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" `
     --host=127.0.0.1 --port=5432 --username=postgres `
     --dbname=truthledger --clean --if-exists --no-owner --no-privileges --exit-on-error `
     "D:\TruthLedgerData\backups\postgres\<verified_dump>.dump"
   ```
5. **Re-apply any pending migrations safely**:
   ```powershell
   npm --prefix backend run prisma:migrate:deploy
   ```
6. **Verify evidence files and blockchain sync**, then restart TruthLedger via `.\scripts\start-truthledger.ps1`.
