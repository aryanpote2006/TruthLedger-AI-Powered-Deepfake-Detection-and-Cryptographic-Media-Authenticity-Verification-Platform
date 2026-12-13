# TruthLedger — Cryptographic AI Model Integrity Manifest

**Manifest Source:** `ai-service/models/models_manifest.json` (`manifest_version: 1.0.0`)  
**Weights Format:** SafeTensors (`use_safetensors=True`)  
**Enforcement:** `ai-service/models/model_manager.py` (`ALLOW_UNVERIFIED_MODELS=false`)

---

## Pinned Model Checksums (`D:\TruthLedgerData\models_cache`)

| Modality | Model Identifier & Version | License | Architecture | `model.safetensors` Size (Bytes) | `model.safetensors` SHA-256 | `config.json` SHA-256 |
|---|---|---|---|---:|---|---|
| `IMAGE` | `dima806/deepfake_vs_real_image_detection` (`vit-base-patch16-224-v1`) | Apache-2.0 | `ViTForImageClassification` | 343,223,968 | `b38e7d3de2be44b224cb4cffe881a0c4b75f7283c5d4a2017fbadd58bd41fdef` | `11bf93504ca2fed8f285127f407b235739873a85d4ec182939a6f8faebb62d3d` |
| `IMAGE_GENERAL` | `Ateeqq/ai-vs-human-image-detector` (`siglip-base-patch16-224-v1`) | Apache-2.0 | `SiglipForImageClassification` | 371,567,992 | `ab0b8cad7462a047ff4e2888cb4f11b1abe568d73ce07a2649a3f1541f73675f` | `4ae0303aff5c84eaeabc3721ccc931a8b2968ed8e1d1a1285159242bf2a36da0` |
| `VIDEO` | `Vansh180/VideoMae-ffc23-deepfake-detector` (`videomae-base-16frames-v1`) | MIT | `VideoMAEForVideoClassification` | 344,937,328 | `293c668a5d3289d3162902d8cac6687cd11551cf2358768bad126de32b6d7f29` | `3f022d107fd4b4d2e848189696281f7e7cec54447016bd9632a5b91be2879163` |
| `AUDIO` | `deepthink8/Deeepfake-audio-Recognition` (`wav2vec2-base-16khz-v1`) | Apache-2.0 | `Wav2Vec2ForSequenceClassification` | 378,302,360 | `858de147e3a2da6b0603061386da0b518463bb365be92e6c9c8797c50d334e50` | `e255226e51da3e7b11620e90fe17e1d1847694f9008275132e1bb138b55e134f` |

### `preprocessor_config.json` Digests
- `IMAGE`: `a34861a24e781942424ad790b82bc99348404a2e64ea882de88c40905851698d` (`325` bytes)
- `IMAGE_GENERAL`: `0540e59bcd8f44c3d097169b846c4745186805fce5a876036f3f8c6d9edfcc32` (`418` bytes)
- `VIDEO`: `4bc9b255ff212041bc28127d4fa0ae1630abca52bb2d882f3e4c0b9e5b763f06` (`415` bytes)
- `AUDIO`: `8cdfd65ff4115423185a1512bdae100e2e0cd744f5b322417429944aaafd0827` (`215` bytes)

### Operational Rotation Procedure
Whenever a pretrained model checkpoint is intentionally upgraded:
1. Validate model card, open-source license compatibility, and benchmark dataset metrics.
2. Recompute SHA-256 digests and update `ai-service/models/models_manifest.json`.
3. Re-run `pytest ai-service/tests/test_phase10_manifest.py` before deploying.
