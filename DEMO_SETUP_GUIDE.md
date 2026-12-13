# TruthLedger Demo & Setup Guide

## Prerequisites (Native Windows + WSL2 — Zero Docker)
1. **Node.js** `24.x` + **npm** `11.x`
2. **Python** `3.12.10` with virtual environment at `D:\TruthLedgerData\venv`
3. **PostgreSQL** `18.6` running natively on `127.0.0.1:5432`
4. **Redis** `8.0.5` inside **WSL2 Ubuntu** on `127.0.0.1:6379`
5. **FFmpeg / FFprobe** `9.1`
6. **Mailpit** `1.34.1` (SMTP `1025`, Web UI `8025`)

## First-Time Database Configuration
1. Ensure `.env` exists at the repository root (copied from `.env.example`).
2. Set `DATABASE_URL` in `.env` with your local PostgreSQL password (using `?schema=truthledger_app` keeps any pre-existing `public` schema data untouched):
   ```env
   DATABASE_URL=postgresql://postgres:YOUR_LOCAL_PASSWORD@127.0.0.1:5432/truthledger?schema=truthledger_app
   ```
3. Run the automated setup script (or run Prisma generate, validate, migrate, and seed manually):
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\setup-postgres.ps1
   npm --prefix backend run prisma:validate
   npm --prefix backend run prisma:generate
   npm --prefix backend run prisma:migrate -- --name init
   npm --prefix backend run prisma:seed
   ```

## Local Blockchain Deployment (Hardhat)
1. `scripts/start-truthledger.ps1` automatically launches Hardhat (`127.0.0.1:8545`) when port 8545 is free and deploys `TruthLedgerRegistry.sol` to `blockchain/deployments/localhost.json`.
2. To run Hardhat manually:
   ```powershell
   npm --prefix blockchain run node
   npm --prefix blockchain run deploy:local
   ```
3. Set `BLOCKCHAIN_SIGNER_PRIVATE_KEY` in your local untracked `.env` to a funded local Hardhat development account key (TruthLedger refuses the well-known Hardhat test mnemonic outside `hardhat-local` development mode and always fails closed if unconfigured).

## Running Automated Verification Suites
```powershell
npm --prefix backend run build
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix blockchain test
npm --prefix mcp-server test
$env:HF_HUB_OFFLINE = '1'
D:\TruthLedgerData\venv\Scripts\python.exe -m ruff check ai-service rag-service
D:\TruthLedgerData\venv\Scripts\python.exe -m mypy --ignore-missing-imports ai-service/app ai-service/models ai-service/pipelines
D:\TruthLedgerData\venv\Scripts\python.exe -m pytest ai-service/tests -v
D:\TruthLedgerData\venv\Scripts\python.exe -m pytest rag-service/tests -v
```

## Automated One-Command Startup & Shutdown
Start all TruthLedger services (WSL2 Redis keep-alive, Mailpit, FastAPI AI, RAG service, Hardhat, Express API, BullMQ workers, n8n if installed, Vite React UI):
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-truthledger.ps1
```
Stop only TruthLedger-owned processes safely:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\stop-truthledger.ps1
```

## Service URLs & Demo Accounts
- **Frontend UI:** http://127.0.0.1:5173
- **Swagger / OpenAPI Docs:** http://127.0.0.1:5000/api/docs
- **Mailpit Email Inspector:** http://127.0.0.1:8025
- **FastAPI AI Health:** http://127.0.0.1:8000/health
- **RAG Service Health:** http://127.0.0.1:8100/health
- **Seeded Dev Accounts:**
  - Admin: `admin@truthledger.local` (`TruthLedgerAdmin!2026`)
  - Investigator: `investigator@truthledger.local` (`TruthLedgerDemo!2026`)
  - Researcher: `researcher@truthledger.local` (`TruthLedgerDemo!2026`)
  - User: `analyst@truthledger.local` (`TruthLedgerDemo!2026`)
