# TruthLedger — Phase 10 AI Model Integrity & Inference Acceptance Report

**Verification Timestamp:** 2026-12-13  
**Hardware:** NVIDIA GeForce RTX 3050 6GB Laptop GPU (`6143.5 MB` VRAM total), `11,972.7 MB` host RAM  
**Runtime:** `D:\TruthLedgerData\venv\Scripts\python.exe` (`Python 3.12.10`, `torch==2.14.1+cu126`, `transformers==5.27.1`)  
**Final Verdict:** **PASS**

> **Epistemic Boundary:** Cryptographic model manifest verification proves weight/configuration integrity on disk (`SHA-256` match against `ai-service/models/models_manifest.json`). It is strictly distinct from statistical classification accuracy on arbitrary real-world media; AI predictions remain probabilistic indicators and never prove media is 100% authentic.

---

## 1. Cryptographic Model Integrity (`models_manifest.json` & `model_manager.py`)

- **Manifest File:** `ai-service/models/models_manifest.json` (`manifest_version: 1.0.0`, `weights_format: safetensors`)
- **Fail-Closed Policy:** `MemoryAwareModelManager.verify_weights_checksum()` verifies both `model.safetensors` and `config.json` SHA-256 digests prior to loading; raises `ModelLoadError` unless explicit `ALLOW_UNVERIFIED_MODELS=true`.
- **Safe Format:** All 4 cached models on `D:\TruthLedgerData\models_cache` use SafeTensors (zero `.bin` / pickle weights).

| Modality | Model ID & Version | License | `model.safetensors` SHA-256 | Size (Bytes) |
|---|---|---|---|---:|
| `IMAGE` | `dima806/deepfake_vs_real_image_detection` (`vit-base-patch16-224-v1`) | Apache-2.0 | `b38e7d3de2be44b224cb4cffe881a0c4b75f7283c5d4a2017fbadd58bd41fdef` | 343,223,968 |
| `IMAGE_GENERAL` | `Ateeqq/ai-vs-human-image-detector` (`siglip-base-patch16-224-v1`) | Apache-2.0 | `ab0b8cad7462a047ff4e2888cb4f11b1abe568d73ce07a2649a3f1541f73675f` | 371,567,992 |
| `VIDEO` | `Vansh180/VideoMae-ffc23-deepfake-detector` (`videomae-base-16frames-v1`) | MIT | `293c668a5d3289d3162902d8cac6687cd11551cf2358768bad126de32b6d7f29` | 344,937,328 |
| `AUDIO` | `deepthink8/Deeepfake-audio-Recognition` (`wav2vec2-base-16khz-v1`) | Apache-2.0 | `858de147e3a2da6b0603061386da0b518463bb365be92e6c9c8797c50d334e50` | 378,302,360 |

---

## 2. Hardware Telemetry, VRAM Policy & Failure Matrix

### 2.1 Measured CUDA & CPU Fallback Telemetry
- `IMAGE` (`cuda:0`): `592.69 ms`, peak allocated VRAM `343.55 MB`, `manifest_verified: true`
- `IMAGE_GENERAL` (`cuda:0`): `327.82 ms`, peak allocated VRAM `369.92 MB`, `manifest_verified: true`
- `VIDEO` (`cuda:0`): `137.48 ms`, peak allocated VRAM `692.60 MB`, `manifest_verified: true`
- `AUDIO` (`cuda:0`): `400.38 ms`, peak allocated VRAM `697.88 MB`, `manifest_verified: true`
- `IMAGE` (`cpu` fallback via `lease.fallback_to_cpu()`): `333.12 ms`, `device: "cpu"`

### 2.2 AI Acceptance Check Matrix

| Requirement Tested | Verification Method | Result |
|---|---|---|
| SHA-256 verification across all 4 models | `test_phase10_pinned_manifest_verifies_all_four_models` + live `/internal/models` | **PASS** |
| Checksum mismatch tamper rejection | `test_phase10_tampered_model_weights_rejected` (`ModelLoadError`) | **PASS** |
| Missing model directory rejection | `test_phase10_missing_model_and_load_failure_raise_errors` (`ModelLoadError`) | **PASS** |
| Corrupt model/config loading failure | `test_phase10_missing_model_and_load_failure_raise_errors` (`ModelLoadError`, no fake prediction) | **PASS** |
| Sequential model switching & single-model VRAM lease | `test_phase10_sequential_model_switching_and_unload` + live `R03_Video_And_Audio_Sequential_VRAM_Switch` | **PASS** (`<= 697.88 MB` peak) |
| Live multimodal inference (Image, Video, Audio) | `tests/e2e_phase10_production.py` (`image=REAL`, `video=FAKE`, `audio=UNCERTAIN`) | **PASS** |
| AI service outage & automatic recovery | Controlled stop (`PID 21612`) -> API reported `disconnected` -> restarted stack -> `connected` (`200`) | **PASS** |

---

## 3. Static Analysis & Pytest Results (Post-Edit)

- `ruff check ai-service rag-service`: **All checks passed** (`0` errors)
- `mypy --ignore-missing-imports ai-service/app ai-service/models ai-service/pipelines`: **0 issues across 12 source files**
- `mypy --ignore-missing-imports rag-service/app`: **0 issues across 3 source files**
- `pytest ai-service/tests -q`: **46 passed** (`69.89s`, 1 deprecation note in FastAPI HTTP status constant)
- `pytest rag-service/tests -q`: **7 passed** (`16.48s`)
