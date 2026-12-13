# TruthLedger AI Model Documentation & Empirical Benchmark Report

All models were evaluated natively on **NVIDIA GeForce RTX 3050 6GB Laptop GPU (`cuda:0`)** with exclusive inference-locked lazy-loading (`MemoryAwareModelManager.use_model` ensures only one heavy model occupies VRAM at a time, tracks peak CUDA allocation, trims fragmented cache, and falls back cleanly to CPU on CUDA OOM) plus CPU reference timing.

## 1. Selected Pretrained Models & Verified Licenses

| Modality / Key | Model Name / Local Path | Architecture | Verified License | Weights File |
|---|---|---|---|---|
| **Image (Face Scope)** (`IMAGE`) | `dima806/deepfake_vs_real_image_detection` (`D:\TruthLedgerData\models_cache\image-deepfake-detector`) | `ViTForImageClassification` | `Apache-2.0` | `model.safetensors` (`343.2 MB`) |
| **Image (General AI Scope)** (`IMAGE_GENERAL`) | `Ateeqq/ai-vs-human-image-detector` (`D:\TruthLedgerData\models_cache\ai-vs-human-image-detector`) | `SiglipForImageClassification` | `Apache-2.0` | `model.safetensors` (`371.6 MB` local cache) |
| **Video (Temporal Facial)** (`VIDEO`) | `Vansh180/VideoMae-ffc23-deepfake-detector` (`D:\TruthLedgerData\models_cache\video-deepfake-detector`) | `VideoMAEForVideoClassification` (16 frames, FF++ c23 aligned face crops) | `MIT` | `model.safetensors` (`344.9 MB`) |
| **Audio (Speech Anti-Spoofing)** (`AUDIO`) | `deepthink8/Deeepfake-audio-Recognition` (`D:\TruthLedgerData\models_cache\audio-deepfake-detector`) | `Wav2Vec2ForSequenceClassification` (16 kHz mono) | `Apache-2.0` | `model.safetensors` (`378.3 MB`) |
| **RAG Embeddings** | `sentence-transformers/all-MiniLM-L6-v2` | MiniLM Transformer (CPU) | `Apache-2.0` | Cached on `D:\TruthLedgerData\hf_cache` |

## 2. Dataset Integrity, Deduplication & Measured Benchmarks (`D:\TruthLedgerData\eval_samples`)

Source artifact: `D:\TruthLedgerData\logs\ai_benchmark_report.json`

### Image Detection (`85` Deduplicated Unique Images; `15` Cross-Dataset SHA-256 Duplicates Excluded)
Cross-dataset SHA-256 hashing identified `15` byte-for-byte duplicate images between `eval_samples/image` (`40` unique images) and `Hemg__deepfake-and-real-images` (`30` total -> `15` unique after deduplication), plus `30` unique images in `Hemg__AI-Generated-vs-Real-Images-Datasets` (`20` `>=64x64`, `10` `32x32` CIFAKE thumbnails). Haar cascades were tightened (`max_side=480` scale-bound, dual-frontal `default`+`alt2` IoU consensus or eye verification, profile false-positive suppression) and multi-face/small-face (`2.2x` padded square crops) analysis was added without altering portrait `dima806` full-frame framing.

| Detector Profile / Subset | Samples | Decided | Uncertain Rate | Accuracy (Decided) | Accuracy (Overall) | Precision | Recall | F1 | ROC-AUC | Brier | ECE (10-bin) | Avg / Median Latency | Peak VRAM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| **`face` (`dima806`) — Face Domain (`eval_samples/image` + unique `Hemg__deepfake`)** | 55 | 53 | 3.64% | **100.00%** | 96.36% | 1.0000 | 1.0000 | 1.0000 | **0.9986** | 0.0109 | 0.0068 | 66.66 / 41.98 ms | 343.55 MB |
| **`face` (`dima806`) — Combined Deduplicated Corpus** | 85 | 70 | 17.65% | 91.43% | 75.29% | 0.9500 | 0.7917 | 0.8636 | 0.9160 | 0.1547 | 0.1422 | 87.29 / 42.64 ms | 343.55 MB |
| **`face` (`dima806`) — Non-Face/AI Art `>=64px` Subset** | 20 | 17 | 15.00% | 64.71% | 55.00% | 0.0000 | 0.0000 | 0.0000 | 0.3867 | 0.2952 | 0.3297 | 177.61 / 119.69 ms | 343.55 MB |
| **`general` (`Ateeqq`) — Non-Face/AI Art `>=64px` Subset** | 20 | 20 | 0.00% | 60.00% | 60.00% | 0.3846 | **1.0000** | 0.5556 | **0.7933** | 0.4021 | 0.4096 | 175.45 / 103.64 ms | 370.55 MB |
| **`general` (`Ateeqq`) — Combined Deduplicated Corpus** | 85 | 75 | 11.76% | 54.67% | 48.24% | 0.2857 | 0.2400 | 0.2609 | 0.4737 | 0.4626 | 0.4667 | 90.16 / 54.53 ms | 370.55 MB |
| **`auto` Domain-Routed + Disagreement Guard — Face Domain** | 55 | 47 | 14.55% | **97.87%** | 83.64% | **1.0000** | 0.9333 | **0.9655** | **0.9986** | 0.0165 | 0.0289 | 359.78 / 116.28 ms | 697.85 MB |
| **`auto` Domain-Routed + Disagreement Guard — All `85` Unique** | **85** | **56** | **34.12%** | **94.64%** | **62.35%** | **1.0000** | **0.8235** | **0.9032** | **0.9217** | **0.1543** | **0.1546** | 499.26 / 481.94 ms | **697.85 MB** |

- **Validation/Test Temperature Calibration Split (no leakage):** `val_samples = 17` (`T = 0.939`), untouched `test_samples = 38`: `test_brier = 0.0065 -> 0.0065`, `test_ece = 0.0178 -> 0.0168`.
- **CUDA vs CPU Inference Latency (Face ViT):** `cuda:0` avg **`46.25 ms`** vs `cpu` avg **`231.06 ms`** (`~5.0x` GPU speedup).

### Video Detection (`22` Unique Videos — `16` Celeb-DF v2 + `6` Google DeepfakeDetection)
Upgraded video decoding from repeated `cap.set()` seeks to a single sequential `cap.grab()`/`cap.retrieve()` pass (`~7x` faster decode), added smoothed per-frame `1.5x` padded-square face tracking for **both** `VideoMAE` 16-frame tubes and spatial `ViT` (`dima806`) keyframes (`0.55` temporal / `0.45` spatial blend, strict divergence guard `>= 0.45`):

| Metric / Slice | Prior Video Ensemble | Upgraded Tracked-Face `VideoMAE` + Tracked `ViT` Ensemble |
|---|---|---|
| Overall (`22` videos: Decided / Uncertain) | 22 / 7 / 15 (`68.18%` uncertain) | 22 / 9 / 13 (**`59.09%` uncertain**) |
| Confusion Matrix (`TP / TN / FP / FN` on decided) | 1 / 6 / 0 / 0 | **7 / 2 / 0 / 0** |
| Accuracy (Decided / Overall) | 100.00% / 31.82% | **100.00% / 40.91%** |
| Precision / Recall / F1 (Decided) | 1.0000 / 1.0000 / 1.0000 | **1.0000 / 1.0000 / 1.0000** (`0.0000` FPR/FNR) |
| ROC-AUC / Brier / ECE | `0.9008` / 0.1724 / 0.2649 | **0.9339 / 0.1569 / 0.2455** |
| Celeb-DF v2 Slice (`n=16`, Decided=`9`) | N/A | **100.00% decided (`TP=7, TN=2, FP=0, FN=0`), `roc_auc=1.0000`** |
| DeepfakeDetection Slice (`n=6`, Decided=`0`) | N/A | `100%` `UNCERTAIN` (low temporal-spatial consensus), `roc_auc=0.7778` |
| Avg / Median Latency & Peak VRAM | 10,551.26 / 8,628.18 ms | **6,372.10 / 6,248.09 ms** (`672.49 MB` peak VRAM) |

### Audio Detection (`72` Unique Clips — `40` `garystafford` English, `16` `alexlicuriceanu` English, `16` `CSALT` Urdu/Multilingual)
16 kHz mono normalization + leading/trailing silence trimming (`librosa.effects.trim(top_db=30)`, preserving timeline offsets) + adaptive 5s uniform windows (up to `8` chunks) + silence/noise/stationary-tone guards:

| Metric / Source Slice | Prior Baseline (`72`) | Upgraded Audio Pipeline (`72`) | English `garystafford` (`40`) | English Combined (`56`) | Multilingual `CSALT` (`16`) |
|---|---:|---:|---:|---:|---:|
| Decided / Uncertain (`%`) | 58 / 14 (`19.44%`) | **56 / 16 (`22.22%`)** | 34 / 6 (`15.00%`) | 47 / 9 (`16.07%`) | 9 / 7 (`43.75%`) |
| Confusion Matrix (`TP/TN/FP/FN`) | 18 / 30 / 2 / 8 | **25 / 25 / 3 / 3** | **16 / 17 / 0 / 1** | **23 / 21 / 2 / 1** | 2 / 4 / 1 / 2 |
| Accuracy (Decided / Overall) | 82.76% / 66.67% | **89.29% / 69.44%** | **97.06% / 82.50%** | **93.62% / 78.57%** | 66.67% / 37.50% |
| Precision / Recall / F1 Score | 0.9000 / 0.6923 / 0.7826 | **0.8929 / 0.8929 / 0.8929** | **1.0000 / 0.9412 / 0.9697** | **0.9200 / 0.9583 / 0.9388** | 0.6667 / 0.5000 / 0.5714 |
| ROC-AUC / Brier / ECE | 0.8673 / 0.1526 / 0.1316 | **0.8897 / 0.1280 / 0.0793** | **0.9850 / 0.0617 / 0.1496** | **0.9452 / 0.0895 / 0.1045** | 0.6250 / 0.2627 / 0.2338 |
| Avg Latency & Peak VRAM | 180.37 ms / `451.31 MB` | **123.26 ms** (med `88.21 ms`) / `451.93 MB` | `82.16 ms` avg | `124.14 ms` avg | `120.15 ms` avg |

## 3. Documented Model Limitations, Dataset Constraints & Safeguards
1. **Small Local Sample Sizes & Network Proxy Constraint:** Current local evaluation corpora contain `85` unique images, `22` unique videos, and `72` unique audio clips. External Hugging Face Hub downloads time out in this environment behind the host HTTPS proxy (`127.0.0.1:62656`), so offline cached model weights and existing vetted datasets are used cleanly without fabricating or extrapolating universal accuracy claims.
2. **Face vs. General AI Imagery Domain:** `dima806` achieves `0.9986` ROC-AUC on face portraits (`100%` decided accuracy) but is portrait-scoped (`0%` recall on non-face AI artwork alone). `Ateeqq` detects full-resolution non-face diffusion art (`recall=1.0`, `0.7933` ROC-AUC on `>=64px` non-face imagery) but exhibits elevated false positives (`0.5333` FPR) on web stock photos. Default `auto` preserves `0` false positives (`0.9217` ROC-AUC) by flagging strong model disagreement as `UNCERTAIN`; explicit `detectorProfile` selection (`face`, `general`/`ai_generated`, `dual`) is exposed across API & UI.
3. **Video Temporal & Facial Scope:** Zero-face clips, short videos (`<0.5s` / `<8` frames), high inter-segment variance (`std > 0.22`), or temporal-spatial divergence (`>= 0.45`) mark predictions `UNCERTAIN` rather than guessing. Sampled frames never prove an entire video unmanipulated.
4. **Audio Language & Acoustic Scope (`deepthink8`):** As documented in the model card, `deepthink8/Deeepfake-audio-Recognition` was trained on English speech datasets (`93.62%` decided accuracy / `0.9452` ROC-AUC across `56` English clips) and performs near chance on non-English `CSALT` Urdu samples (`37.50%` overall / `0.625` ROC-AUC). Silence (`rms < 0.002` or active `<0.5s`), `<0.8s` clips, broadband noise (`spectral_flatness > 0.35`), severe clipping (`>10%`), and stationary tones/music never yield confident `REAL`/`FAKE` results.
5. **Probabilistic Nature:** No AI model output is deterministic proof; TruthLedger never writes `"100% Authentic"` and strictly separates AI probability, SHA-256 content identity, and blockchain timestamp anchoring.
