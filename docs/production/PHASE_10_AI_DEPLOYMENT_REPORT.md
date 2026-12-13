# TruthLedger Phase 10.4 — AI Service Production Deployment & Hardware Report

**Date:** 2026-12-13  
**Phase:** 10.4 — AI Model Deployment, Cryptographic Pinning, CUDA/CPU Stability  
**Status:** COMPLETE

---

## 1. Hardware & Runtime Configuration

- **Host OS:** Windows 11 Native (`D:\TruthLedgerData\venv\Scripts\python.exe`, Python `3.12.10`)
- **PyTorch Runtime:** `torch==2.14.1+cu126` (`torchaudio==2.11.0+cu126`, `torchvision==0.29.1+cu126`)
- **GPU Verified:** `NVIDIA GeForce RTX 3050 6GB Laptop GPU` (`6143.5 MB` total VRAM)
- **Externalized Heavy Cache Storage:** `D:\TruthLedgerData\models_cache` (`HF_HOME=D:\TruthLedgerData\hf_cache`, zero weights stored on constrained `C:\`)
- **Concurrency & Memory Policy:** `MemoryAwareModelManager` enforces exclusive `_inference_lock` leasing with at most ONE heavy transformer loaded on VRAM at any time, idle unloading (`ai_unload_idle_seconds=120`), PyTorch CUDA fragmentation trimming, and automatic `cuda -> cpu` OOM fallback (`lease.fallback_to_cpu()`).

---

## 2. Live Hardware Inference & Peak VRAM Telemetry (2026-12-13)

| Modality | Pretrained Model | Execution Device | Inference Latency (ms) | Peak Allocated VRAM (MB) | Manifest Verified |
|---|---|---|---:|---:|---|
| `IMAGE` | `dima806/deepfake_vs_real_image_detection` | `cuda:0` | 592.69 | 343.55 | `true` |
| `IMAGE_GENERAL` | `Ateeqq/ai-vs-human-image-detector` | `cuda:0` | 327.82 | 369.92 | `true` |
| `VIDEO` | `Vansh180/VideoMae-ffc23-deepfake-detector` | `cuda:0` | 137.48 | 692.60 | `true` |
| `AUDIO` | `deepthink8/Deeepfake-audio-Recognition` | `cuda:0` | 400.38 | 697.88 | `true` |
| `IMAGE` (CPU Fallback) | `dima806/deepfake_vs_real_image_detection` | `cpu` | 333.12 | N/A | `true` |

Maximum observed single-model peak allocated VRAM is `697.88 MB` out of `6143.5 MB` (~11.4%), leaving comfortable headroom for desktop display and sequential model switching.

---

## 3. Integrity Pinning & Security Controls

- All 4 cached pretrained models exclusively use SafeTensors (`model.safetensors`, zero `pickle`/`pytorch_model.bin` deserialization surface).
- Created `ai-service/models/models_manifest.json` pinning exact SHA-256 checksums and byte sizes for `model.safetensors`, `config.json`, and `preprocessor_config.json`.
- Updated `MemoryAwareModelManager.verify_weights_checksum()` to fail closed with `ModelLoadError` whenever weights or config SHA-256 digests mismatch `models_manifest.json` (configurable override `ALLOW_UNVERIFIED_MODELS=false` by default).
- Added unit tests in `ai-service/tests/test_phase10_manifest.py` verifying all 4 cached models pass manifest validation and tampered binary weights are rejected.

---

## 4. Static Analysis & Unit Verification

- `mypy --ignore-missing-imports ai-service/app ai-service/models ai-service/pipelines`: **0 issues across 12 source files**
- `ai-service/tests/test_phase10_manifest.py`: **2/2 passed** (`11.86s`)
