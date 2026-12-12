# TruthLedger AI Model Documentation & Empirical Benchmark Report

All models were evaluated natively on **NVIDIA GeForce RTX 3050 6GB Laptop GPU (`cuda:0`)** with sequential lazy-loading (`MemoryAwareModelManager` ensures only one heavy model occupies VRAM at a time) and automatic CPU fallback.

## 1. Selected Pretrained Models

| Modality | Model Name / Path | Architecture | License | Weights File |
|---|---|---|---|---|
| **Image** | `dima806/deepfake_vs_real_image_detection` (`D:\TruthLedgerData\models_cache\image-deepfake-detector`) | `ViTForImageClassification` | Apache-2.0 | `model.safetensors` (343.2 MB) |
| **Video** | `local/video-deepfake-detector` (`D:\TruthLedgerData\models_cache\video-deepfake-detector`) | `VideoMAEForVideoClassification` (16 frames) | CC-BY-NC-4.0 / VideoMAE | `model.safetensors` (344.9 MB) |
| **Audio** | `facebook/wav2vec2-base` fine-tuned (`D:\TruthLedgerData\models_cache\audio-deepfake-detector`) | `Wav2Vec2ForSequenceClassification` (16 kHz) | Apache-2.0 | `model.safetensors` (378.3 MB) |
| **RAG Embeddings** | `sentence-transformers/all-MiniLM-L6-v2` | MiniLM Transformer (CPU) | Apache-2.0 | Cached on `D:\TruthLedgerData\hf_cache` |

## 2. Measured Evaluation Results (`D:\TruthLedgerData\eval_samples`, Run `2026-12-12`)

Source artifact: `D:\TruthLedgerData\logs\ai_benchmark_report.json` (total benchmark wall time: `115.78 s` on `cuda:0`).

### Image Detection (`60` samples total)
| Dataset | Total | Decided | Uncertain Rate | Accuracy (Decided) | Accuracy (Overall) | Precision | Recall | F1 | FPR | FNR | Avg Latency |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `Hemg__deepfake-and-real-images` | 30 | 29 | 3.33% | **100.00%** | 96.67% | 1.0000 | 1.0000 | 1.0000 | 0.0000 | 0.0000 | 81.02 ms |
| `Hemg__AI-Generated-vs-Real-Images-Datasets` | 30 | 17 | 43.33% | 64.71% | 36.67% | 0.0000 | 0.0000 | 0.0000 | 0.0833 | 1.0000 | 174.01 ms |
| **Combined Image Evaluation** | **60** | **46** | **23.33%** | **86.96%** | **66.67%** | **0.9333** | **0.7368** | **0.8235** | **0.0370** | **0.2632** | **127.51 ms** |

### Video Detection (`22` samples total — Celeb-DF v2 + DeepfakeDetection)
| Metric | Measured Value |
|---|---|
| Total Samples / Decided / Uncertain | 22 / 12 / 10 (**45.45% uncertain rate**) |
| Confusion Matrix (on decided) | TP=5, TN=3, FP=3, FN=1 |
| Accuracy (Decided / Overall) | **66.67%** / 36.36% |
| Precision / Recall / F1 Score | 0.6250 / 0.8333 / **0.7143** |
| False Positive Rate / False Negative Rate | 0.5000 / 0.1667 |
| Average Inference Time | **4,338.68 ms** |

### Audio Detection (`72` samples total — `alexlicuriceanu`, `CSALT`, `garystafford`)
| Metric | Measured Value |
|---|---|
| Total Samples / Decided / Uncertain | 72 / 59 / 13 (**18.06% uncertain rate**) |
| Confusion Matrix (on decided) | TP=19, TN=29, FP=2, FN=9 |
| Accuracy (Decided / Overall) | **81.36%** / 66.67% |
| Precision / Recall / F1 Score | **0.9048** / 0.6786 / **0.7755** |
| False Positive Rate / False Negative Rate | 0.0645 / 0.3214 |
| Average Inference Time | **161.70 ms** |

## 3. Documented Model Limitations & Safeguards
1. **Face-Domain Specificity (Image):** `dima806/deepfake_vs_real_image_detection` achieves 100% decided accuracy on face-deepfake imagery (`Hemg__deepfake-and-real-images`), but drops sharply on general non-face AI-generated images (`Hemg__AI-Generated-vs-Real-Images-Datasets`, recall 0.0). TruthLedger explicitly separates face localization from classification and routes ambiguous non-face samples to `UNCERTAIN` rather than falsely asserting authenticity.
2. **Temporal & Face-Visibility Sensitivity (Video):** `VideoMAE` operates on 16-frame 224x224 center-cropped clips. Distant camera pans or videos with zero localized frontal faces are automatically flagged `UNCERTAIN`, and single suspicious segments do not prove entire-video manipulation.
3. **Speech-Signal Requirements (Audio):** `Wav2Vec2` expects 16 kHz spoken audio. Silence (`rms < 0.002` or `< 0.5s` active speech), broadband noise (`spectral_flatness > 0.35`), severe clipping (`> 10%`), and ultra-short clips (`< 0.8s`) are never classified as confidently `REAL` or `FAKE`.
4. **Probabilistic Nature:** No AI model output is deterministic proof; TruthLedger never prints `"100% Authentic"`.
