# TruthLedger — Performance Benchmark Report

**Date:** 2026-12-13  
**Hardware:** Windows native, NVIDIA GeForce RTX 3050 Laptop GPU (`6143.5 MB` VRAM), `11.69 GB` System RAM (`D:\TruthLedgerData` storage `189.45 GB` free; `C:\` OS volume `0.48 GB` free).

---

## 1. Controlled Concurrency Benchmarks (`scratch/benchmark_phase9.py`)

Measured live against Cycle 2 TruthLedger services (`127.0.0.1:5000` & `127.0.0.1:8000`) with zero synthetic mocks:

| Workload | Requests | Concurrency | Errors | RPS | p50 Latency | p95 Latency | p99 Latency | Mean | Target Check |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `GET /api/v1/health` (DB + Redis + AI probe) | 20 | 5 | 0 | 11.28 | 431.27 ms | **464.07 ms** | 465.55 ms | 437.03 ms | Target `< 300 ms` **missed under 5x fan-out** due to live synchronous AI + DB + Redis pings per request |
| `GET /api/v1/analytics/overview?window=30d` (PostgreSQL agg) | 15 | 5 | 0 | 10.54 | 467.61 ms | **497.01 ms** | 497.01 ms | 466.35 ms | `< 1000 ms` Dashboard target **MET** |
| `POST /internal/analyze/image` (RTX 3050 CUDA, serialized lock) | 4 | 2 | 0 | 0.88 | 2230.71 ms | **2290.20 ms** | 2290.20 ms | 2253.99 ms | Baseline established (`0` OOM, `0` errors) |

### Additional Live End-to-End Flow Timings (`e2e_phase8_experience.py` & `e2e_phase9_reliability.py`)
- `GET /api/v1/dashboard/overview`: **28.1 ms** (`< 1000 ms` target MET)
- PDF Forensic Report Generation (`POST /api/v1/reports/generate`): **155.6 ms**
- Complete E2E Image Upload + Async AI + Forensics + PDF + Mailpit Flow: **3981.6 ms** (`3070.73 ms` AI worker turnaround in `R02`)

## 2. Resource Telemetry
- **GPU VRAM (RTX 3050 6 GB):** `vram_allocated_mb=379.3 MB`, `vram_reserved_mb=808.0 MB`, `last_peak_vram_mb=715.35 MB` (`Ateeqq/ai-vs-human-image-detector`, `load_time_ms=539.57`). Sequential Image -> Video -> Audio switching (`R03`) executed without CUDA OOM via exclusive lease + `unload_active()`.
- **Process & System RAM:** Express API RSS `137 MB`; System RAM `10.19 GB -> 9.99 GB` used of `11.69 GB` total.

## 3. Frontend Production Bundle Comparison (`vite build` after Phase 9 `React.lazy` Split)
- Entry JS chunk (`dist/assets/index-*.js`): **225.32 kB** (`61.04 kB` gzip)
- Lazy Route Bundles Split Cleanly:
  - `NotificationPages`: `9.48 kB` (`3.13 kB` gzip)
  - `ResearcherPages`: `11.48 kB` (`3.42 kB` gzip)
  - `InvestigatorPages`: `13.91 kB` (`3.51 kB` gzip)
  - `AdminTelemetryPages`: `15.30 kB` (`4.26 kB` gzip)
  - `ForensicsDashboardPage`: `25.23 kB` (`7.36 kB` gzip)
  - `AdminPages`: `25.36 kB` (`5.71 kB` gzip)
- Vendor Chunks: `react-vendor` (`165.78 kB` / `54.24 kB` gzip), `ui-vendor` (`133.00 kB` / `41.32 kB` gzip), `query-vendor` (`99.81 kB` / `34.41 kB` gzip), `charts-vendor` (`407.30 kB` / `111.44 kB` gzip).

## 4. Optimizations & Remaining Bottlenecks
- **Streamed File Transfer (`aiClient.ts`):** Switched 25–250 MB uploads to `fs.openAsBlob`, removing peak Node heap spikes.
- **Sparse Video Seeking (`forensic_video.py`):** Enabled `CAP_PROP_POS_FRAMES` seeking when `step > 4` & frames `> 120`, avoiding full sequential decode overhead on long videos.
- **Remaining Bottleneck / Accepted Limitation:** `GET /api/v1/health` triggers a live sub-call to `ai-service /health` + `ai-service /internal/models` + Redis PING + PostgreSQL `SELECT 1`, resulting in `p95=464.07 ms` under 5 concurrent callers (`> 300 ms` target). Heavy sustained load testing (`> 20` concurrent video/audio uploads) was intentionally avoided to protect RTX 3050 6 GB VRAM & 11.69 GB system RAM (`C:` drive has only `0.48 GB` free).
