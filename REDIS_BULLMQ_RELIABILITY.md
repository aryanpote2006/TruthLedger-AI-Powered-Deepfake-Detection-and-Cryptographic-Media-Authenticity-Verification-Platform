# TruthLedger — Redis 8 & BullMQ Reliability Report

**Date:** 2026-12-13  
**Architecture:** Native WSL2 Ubuntu Redis 8 (`127.0.0.1:6379`) + Windows Node.js `ioredis` & BullMQ 6-queue pipeline (`image-analysis`, `video-analysis`, `audio-analysis`, `report-generation`, `blockchain-registration`, `email-notifications`).

---

## 1. Phase 9 Fixes Implemented (`Fixed Issues`)

1. **Worker Lock Duration Aligned (`workers/index.ts`):** Increased `lockDuration` from BullMQ default `30_000 ms` to `240_000 ms` (`stalledInterval: 60_000 ms`) across all 6 queues so long 180s video/audio GPU inference jobs do not falsely stall and double-execute mid-inference.
2. **Startup Stale Processing Reaper (`recoverStaleProcessingJobs`):** On worker boot, transitions orphaned `Analysis` and `ForensicRecord` rows left in `PROCESSING` longer than `10` minutes into `FAILED` with explicit user-safe recovery message, allowing re-submission cleanly.
3. **Exhausted Failure Notification Dispatch:** Added user notifications (`ANALYSIS_FAILED`, `FORENSICS_FAILED`, `eventKey` idempotent) inside the BullMQ `failed` listener when retries are exhausted or `UnrecoverableError` occurs.
4. **Transient vs Permanent Retry Integrity:**
   - Preserved `PROCESSING` state on transient timeouts (`DIGITAL_FORENSICS_TIMEOUT`, AI network timeouts) until final attempt exhaustion (`analysisProcessor.ts`, `forensicsProcessor.ts`), rather than marking `FAILED` prematurely while retries continue.
   - Replaced shared `blockchain-reg-${sha256Hash}` BullMQ `jobId` with per-attempt `blockchain-reg-${pending.id}` (`routes/blockchain.ts`), unblocking legitimate retries after failed attempts while preserving per-user active-record idempotency.
5. **Distributed Signer Mutex (`blockchainService.ts`):** Added Redis `SET ... NX PX 60000` + atomic Lua release token lock around EVM nonce signing across API and Worker processes, gracefully degrading to in-process mutex if Redis is offline in unit suites.

## 2. Verified Failure & Recovery Scenarios

| Scenario | Test Mechanism | Result |
|---|---|---|
| **Bounded Exponential Reconnection Backoff** | `queue-redis.test.ts` (`backoff-unit`) | **PASSED** (`250 -> 500 -> 1000 -> 2000 -> 4000 -> null`) |
| **Unreachable Redis Fast Fail** | `queue-redis.test.ts` (`unreachable-test`) | **PASSED** (`verifyRedisConnection` rejects inside timeout) |
| **Duplicate Job ID Prevention** | `queue-redis.test.ts` (`dedup-queue`) | **PASSED** (`counts.waiting === 1`) |
| **Real BullMQ Job Execution & Graceful Worker Shutdown** | `queue-redis.test.ts` (`startWorkers` / `stopWorkers`) | **PASSED** (All 6 workers start, process jobs, close clients cleanly to `status === "end"`) |
| **Live Redis TCP Drop & Auto-Reconnect** | `queue-redis.test.ts` (`startTcpRelay` break + relay2) | **PASSED** (`read ECONNRESET` handled, reconnected, resumed BullMQ job completion) |
| **Transient Retry vs Unrecoverable Halt** | `phase5-security-and-verification.test.ts` | **PASSED** (Transient errors retry; corrupt/spoofed media raises `UnrecoverableError`) |
| **WSL2 Keep-Alive Persistence** | `scripts/start-truthledger.ps1` + `stop-truthledger.ps1` | **Verified across 3 startup/shutdown cycles** (`wsl-redis-keepalive` prevents WSL2 auto-suspend after 8s idle) |

## 3. Accepted Limitations
- WSL2 Ubuntu auto-terminates if launched in isolation outside `start-truthledger.ps1` when no keep-alive process holds the distro awake; always run `start-truthledger.ps1` or keep WSL active when running worker/Redis tests.
- Explicit Mid-Inference Worker `SIGKILL` crash during a 10s live run triggers `lockDuration` wait (`240s`) before BullMQ stall recovery; startup `recoverStaleProcessingJobs()` waits 10 minutes before reaping old `PROCESSING` rows so healthy restarts do not prematurely abort another active worker's long video job.
