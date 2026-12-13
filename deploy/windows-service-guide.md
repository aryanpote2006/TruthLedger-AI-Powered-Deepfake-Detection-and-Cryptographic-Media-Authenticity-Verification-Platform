# Native Windows Production Deployment & Process Supervision (No Docker)

TruthLedger runs natively across Windows host services and WSL2 Ubuntu Redis without containerization.

## Service Binding Matrix (Internal vs Public)

| Service | Internal Listen Addr | Public Exposure | Supervision Recommendation |
|---|---|---|---|
| Reverse Proxy (`Caddy` / `Nginx` / `IIS`) | `0.0.0.0:443` (`80 -> 443`) | **YES (HTTPS only)** | Windows Service (NSSM / native IIS) |
| Frontend Static Bundle (`frontend/dist`) | Served by Proxy | **YES** | Static files built via `npm --prefix frontend run build` |
| Express API (`backend/dist/server.js`) | `127.0.0.1:5000` | **Behind `/api/*` proxy only** | Windows Service (NSSM) running `node dist/server.js` |
| BullMQ Workers (`backend/dist/workers/index.js`) | Internal queue consumer | **NO** | Windows Service (NSSM) running `node dist/workers/index.js` |
| FastAPI AI Service (`uvicorn app.main:app`) | `127.0.0.1:8000` | **NO** | Windows Service (NSSM) inside `D:\TruthLedgerData\venv` |
| FastAPI RAG Service (`uvicorn app.main:app`) | `127.0.0.1:8100` | **NO** | Windows Service (NSSM) inside `D:\TruthLedgerData\venv` |
| PostgreSQL 18 | `127.0.0.1:5432` | **NO** | Native Windows `postgresql-x64-18` service |
| Redis 8 | `127.0.0.1:6379` | **NO** | WSL2 Ubuntu systemd / supervised background script |

## Recommended Windows Service Wrappers (NSSM Example)
```powershell
# Example registration (non-containerized native service supervisor):
nssm install TruthLedgerAPI "C:\Program Files\nodejs\node.exe" "dist\server.js"
nssm set TruthLedgerAPI AppDirectory "C:\Users\ARYAN POTE\OneDrive\Desktop\Activity 1\backend"
nssm set TruthLedgerAPI AppStdout "D:\TruthLedgerData\logs\backend-api.out.log"
nssm set TruthLedgerAPI AppStderr "D:\TruthLedgerData\logs\backend-api.err.log"
```
Use `scripts\start-truthledger.ps1` and `scripts\stop-truthledger.ps1` for controlled native stack startup/teardown during maintenance windows.
