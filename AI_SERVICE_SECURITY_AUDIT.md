# TruthLedger — AI Service & RAG Service Security Audit

**Date:** 2026-12-13  
**Scope:** `ai-service/` (FastAPI, `model_manager.py`, `analyzers.py`, `forensic_video.py`, `config.py`) and `rag-service/` (`main.py`, `ingest.py`, `config.py`) running in `D:\TruthLedgerData\venv`.

---

## 1. Vulnerabilities Discovered, Remediated & Verified

| Finding | File & Location | Severity | Vulnerability / Reliability Risk | Implemented Remediation | Verification |
|---|---|---|---|---|---|
| **TL-P9-013a** | `ai-service/app/config.py`, `rag-service/app/config.py`, `main.py` | **High** | Hardcoded `"dev-internal-ai-key"` / `"dev-internal-rag-key"` defaults permitted trivial auth bypass if `.env` keys omitted | Defaulted secrets to `""` and enforced fail-closed `verify_internal_key` (`401`) when unset or mismatched (ephemeral key restricted strictly to `PYTEST_CURRENT_TEST`) | **Fixed Issue** — `test_phase9_security.py` + `S12` (`401`) |
| **TL-P9-013b** | `ai-service/app/main.py` (`_validate_safe_local_path`) | **High** | Path validation omitted null-byte, control-char, symlink, and Windows UNC (`\\server\share`) rejection before `.resolve()`, and omitted `media_storage_dir` | Reject null bytes, control chars, `\\\\`/`//` UNC prefixes (`400`) prior to `.resolve()`; enforce `is_relative_to` across approved roots (`eval_samples`, `storage`, `media_storage_dir`) and reject symlinks (`403`) | **Fixed Issue** — `test_phase9_security.py` + `S12` (`400`/`403`) |
| **TL-P9-013c** | `ai-service/app/main.py`, `analyzers.py`, `forensic_video.py` | **High** | `finally: tmp_path.unlink()` threw Windows `WinError 32` masking HTTP `504` when timed-out worker thread still held open file handle; forensics ignored `cancel_event`; `_load_audio_16k_mono` had no duration cap; video loop decoded every skipped frame sequentially | Added `_safe_temp_cleanup` with background deferred Windows handle retry; upload streaming wrapped in `try/finally`; passed `cancel_event` to image/video/audio forensics (catching `InterruptedError` -> `INFERENCE_TIMEOUT`); capped audio decode at `180s`; added sparse `CAP_PROP_POS_FRAMES` seeking when `step > 4` & total frames `> 120` | **Fixed Issue** — `ai-service/tests` **42/42 passed**, `ruff` 0 errors, `mypy` 0 errors |
| **TL-P9-021a** | `ai-service/app/main.py`, `rag-service/app/main.py` | **Medium** | FastAPI `openapi_url="/openapi.json"` remained public; RAG fell back to permissive `["USER", "ADMIN"]` if chunk `allowed_roles` was absent; Ollama errors returned raw exception text | Set `docs_url=None, redoc_url=None, openapi_url=None` on both FastAPI services; changed RAG default missing `allowed_roles` to `[]` (fail closed); sanitized Ollama error string | **Fixed Issue** — verified `404` on `/openapi.json` (`S12`) + `test_rag_service.py` (7/7 passed) |
| **TL-P9-021b** | `model_manager.py`, `rag-service/app/ingest.py` | **Medium** | `rag-service` used `max(snapshots)` instead of `refs/main` and could attempt network download; `model_manager` loaded weights without `use_safetensors=True` flag where available | Updated RAG snapshot lookup to honor `refs/main` + `HF_HUB_OFFLINE=1` + `local_files_only=True`; enabled `use_safetensors=True` when `model.safetensors` exists; shortened `ModelLoadError` detail to exception class name | **Partial / Accepted Limitation** (see below) |

## 2. Accepted Limitations & Residual Risks
1. **Unpinned Runtime SHA-256 Catalog:** `model_manager.verify_weights_checksum()` computes and caches SHA-256 weight checksums dynamically at runtime rather than comparing against an external cryptographic manifest signature. Furthermore, local model directories containing legacy `pytorch_model.bin` (without `.safetensors` conversion) still load pickle weights with `local_files_only=True` from `D:\TruthLedgerData\models_cache`.
2. **ThreadPool Cancellation on Windows:** Because Python threads cannot be forcibly pre-empted inside blocking native PyTorch/C++ kernels, setting `cancel_event` halts cooperation at Python/FFmpeg boundaries (`_check_cancelled`) and unblocks the HTTP handler at `504` (`ai_inference_timeout_seconds=180`), while `_inference_lock` remains held until the underlying kernel returns.

## 3. GPU & Memory Protection Telemetry (Observed)
- Hardware: `NVIDIA GeForce RTX 3050 6GB Laptop GPU` (`vram_total_mb=6143.5 MB`).
- Policy: Exclusive single-heavy-model lease (`_inference_lock` + automatic `unload_active()` on modality switch). Verified sequentially across Image -> Video -> Audio in `e2e_phase9_reliability.py` (`R03`) and 2x concurrent image benchmark (`0` OOM errors, `vram_allocated_mb=379.3 MB`, `vram_reserved_mb=808.0 MB`, `last_peak_vram_mb=715.35 MB`).
