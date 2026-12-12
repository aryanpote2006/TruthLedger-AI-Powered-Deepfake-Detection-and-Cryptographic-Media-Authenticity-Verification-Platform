# TruthLedger Testing Report

Generated: 2026-12-12  
Environment: Native Windows + WSL2 Ubuntu (Zero Docker) | GPU: NVIDIA GeForce RTX 3050 6GB (`cuda:0`)

## 1. Summary of Executed Automated Tests

| Suite | File / Command | Passed | Failed | Scope & Status |
|---|---|---:|---:|---|
| **AI Service (Image, Video, Audio, Auth)** | `pytest ai-service\tests\test_ai_service.py -v` | **16** | 0 | **PASSED** (`19.60s`) — Valid/corrupted/spoofed images, blank uncertainty, video frames/timestamps/zero-face uncertainty, audio valid/invalid/silence/noise/resampling, internal auth, VRAM unload. |
| **Digital Forensics & Evidence Safety** | `pytest ai-service\tests\test_forensics.py -v` | **5** | 0 | **PASSED** (`11.12s`) — PNG AI metadata tags, image dimensions/EXIF, video/audio FFprobe streams, original byte SHA-256 preservation. |
| **Blockchain Smart Contract** | `npm --prefix blockchain test` | **4** | 0 | **PASSED** (`744ms`) — Contract deploy, SHA-256 registration/verify, duplicate/zero-hash revert, mismatch comparison. |
| **Backend Crypto, Passwords & Signatures** | `npx --prefix backend vitest run tests/security-crypto.test.ts` | **7** | 0 | **PASSED** (`108ms`) — Argon2id, AES-256-GCM 2FA secrets, recovery codes, streaming SHA-256 identical & 1-byte modified, bytes32 validation, magic-bytes, HMAC n8n signatures. |
| **Backend API Guards & Policies** | `npx --prefix backend vitest run tests/api-guards.test.ts` | **8** | 0 | **PASSED** (`389ms`) — Helmet headers, correlation IDs, rate-limit headers, Zod validation, safe 404s, unauthenticated route guards, OpenClaw least-privilege policy. |
| **WSL2 Redis 8 & BullMQ Queues** | `npx --prefix backend vitest run tests/queue-redis.test.ts` | **2** | 0 | **PASSED** (`35ms`) — Live WSL2 Redis 8.0.5 `PING` & BullMQ duplicate `jobId` deduplication. |
| **MCP Server Protocol & Auth** | `npm --prefix mcp-server test` | **3** | 0 | **PASSED** (`138ms`) — Tool discovery (all 7 tools), invalid SHA-256 schema rejection, invalid token rejection. |
| **RAG Knowledge Assistant** | `pytest rag-service\tests\test_rag_service.py -v` | **6** | 0 | **PASSED** (`29.16s`) — Ingestion, 384-d MiniLM embeddings, FAISS retrieval + citations, confidential RBAC filtering, unknown fallback, HTTP auth. |
| **TOTAL EXECUTED & VERIFIED** | — | **51** | **0** | **51/51 meaningful automated tests passing.** |

## 2. Live Service & End-to-End Probes Executed
- **CUDA Dataset Benchmarks (`ai-service/eval_benchmark.py`):** 60 images (`86.96%` decided accuracy; `100%` on face-deepfake split), 22 videos (`66.67%` decided accuracy; `45.45%` uncertain), 72 audio clips (`81.36%` decided accuracy) in `115.78s` on `cuda:0`.
- **Live Hardhat Node (`8545`):** Deployed `TruthLedgerRegistry` (`0x5FbDB2315678afecb367f032d93F642f64180aa3`), mined real `registerFingerprint` tx (`0x61222df...`, Block 2), verified `EXISTS: true` on-chain.
- **Live FastAPI AI (`8000`) & RAG (`8100`) HTTP:** Authenticated multipart image upload returned `200 FAKE cuda:0 0.9995`; RAG query returned `200 True 3` citations (`9` docs / `79` chunks indexed).
- **Live Mailpit (`1025`/`8025`):** Sent SMTP message and verified `MAILPIT_MESSAGES: 1` via HTTP API.
- **Live n8n Workflow Execution (`5678`):** Installed `n8n 2.50.9` on `D:\TruthLedgerData\n8n_runtime`, imported & published all 3 TruthLedger workflows, and verified live webhook execution (`POST /webhook/truthledger/suspicious-media-alert` -> `200 {"ok":true,"alertCreated":true,"eventId":"n8n-live-1"}`).
- **Compiled Production Servers:** `backend/dist/server.js` (`GET /api/openapi.json` -> `200`, `/api/docs/` -> `200`) and `frontend/dist` Vite preview (`200`).

## 3. Blocked Tests Awaiting External Prerequisite
- **PostgreSQL Database Integration Suite (`backend/tests/api-integration.test.ts` — 12 DB-backed tests + `mcp-server/src/client-demo.ts`):** **BLOCKED** pending local PostgreSQL 18 credentials in `.env` (`DATABASE_URL` currently has `YOUR_POSTGRES_PASSWORD`) so `prisma migrate dev` and `prisma db seed` can populate the `truthledger` database.
