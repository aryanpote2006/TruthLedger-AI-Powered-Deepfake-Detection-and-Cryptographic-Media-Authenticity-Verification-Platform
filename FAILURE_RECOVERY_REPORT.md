# TruthLedger — Failure Recovery & Reliability Report

**Date:** 2026-12-13  
**Scope:** Real service interruptions, startup/shutdown idempotency, concurrency collision resilience, and Windows process safety.

---

## 1. Tested Failure & Recovery Scenarios

| Scenario | Test Coverage | Observed Behavior | Classification |
|---|---|---|---|
| **AI Service Outage & Recovery** | Live `check_outage_recovery.py` (Cycle 3) | Killing AI service (`PID` via `taskkill`) caused `/api/v1/health` to report `components.aiService: "disconnected"` while `database` & `redis` stayed `"connected"`. After restarting `uvicorn app.main:app` (`PID 28536`), health automatically recovered to `"connected"` with zero fake predictions. | **Fixed & Verified** |
| **Redis Unreachable & Live Disconnect/Reconnect** | `queue-redis.test.ts` (`unreachable-test`, `startTcpRelay` drop) | `verifyRedisConnection` fails fast within timeout; mid-flight TCP break triggers `read ECONNRESET` warning log, bounded exponential backoff, automatic reconnect, and resumed BullMQ job completion. | **Fixed & Verified** |
| **AI Transient Timeout / Worker Retry vs Corrupted Unrecoverable** | `phase5-security-and-verification.test.ts`, `test_ai_service.py`, `test_phase9_security.py` | Transient timeouts retry via BullMQ while keeping DB `PROCESSING` until attempts exhaust (followed by `ANALYSIS_FAILED`/`FORENSICS_FAILED` notification). Pre-set `cancel_event` stops image, video, and audio pipelines cleanly with `INFERENCE_TIMEOUT`. Corrupted media halts via `UnrecoverableError`. | **Fixed & Verified** |
| **Windows `WinError 32` Temp Lock & Oversized Upload Cleanup** | `ai-service/app/main.py` (`_safe_temp_cleanup`), `test_phase9_security.py` | Timed-out worker thread file handle no longer crashes HTTP `504` cleanup; `413` oversized upload leaves zero files in `D:\TruthLedgerData\temp_processing`. | **Fixed & Verified** |
| **GPU CUDA OOM Fallback & Single-Model Eviction** | `test_ai_service.py` (`test_image_cuda_oom_falls_back_to_cpu`, `test_single_heavy_model_vram_policy`) & `e2e_phase9_reliability.py` (`R03`) | Simulating CUDA OOM falls back to CPU forward pass cleanly; sequential Image -> Video -> Audio cleanly evicts prior model from 6 GB VRAM. | **Fixed & Verified** |
| **Concurrent Blockchain Registration Collision** | `e2e_phase9_reliability.py` (`R05`) | 3 concurrent `POST /api/v1/blockchain/register` requests for same `mediaId` coalesced safely via mutex + Redis lock into one canonical Hardhat txHash (`0x881e158...`). | **Fixed & Verified** |
| **Blockchain RPC Down / Unconfigured Sync** | `phase7-blockchain.test.ts` & `phase5` tests | Reports `RPC_UNAVAILABLE` and preserves pending/failed DB records without forging confirmations; reconciler handles unavailable RPC cleanly. | **Fixed & Verified** |
| **Repeated Startup & Shutdown Cycles** | Cycles 1, 2, and 3 (`scripts/start-truthledger.ps1` + `stop-truthledger.ps1`) | Merged PID registry tracks processes across runs; `stop-truthledger.ps1` validates `preExisting`, `exeName`, and `creationTimeUtc` within `±10s`, stopping all TruthLedger processes (`Ports 5173, 5000, 8000, 8100, 8545 -> False`) while preserving PostgreSQL and external apps. | **Fixed & Verified** |
| **Database Outage / Disk Full / Live Worker `SIGKILL` Stall Recovery** | Code inspection (`health.ts`, `workers/index.ts`, `errorHandler.ts`) | `/api/v1/health` catches DB query rejection (`database: "disconnected"`, HTTP `503`); startup `recoverStaleProcessingJobs()` reaps `>10m` stuck rows; storage errors surface cleanly via `errorHandler`. | **Not Tested Live** (PostgreSQL service intentionally never stopped or reset per safety rules) |

## 2. Preserved Evidence Integrity
- `e2e_phase9_reliability.py` (`R04`) and `test_forensics.py` verified `originalSha256 === media_sha256` before and after both AI inference and digital forensics runs.
- `forensicsProcessor.ts` and `analysisProcessor.ts` explicitly abort and mark mismatch failure (`WORKING_COPY_HASH_MISMATCH`) if source disk bytes ever diverge from recorded PostgreSQL SHA-256.
