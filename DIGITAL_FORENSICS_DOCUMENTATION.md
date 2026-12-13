# TruthLedger — Digital Forensics Technical Documentation

## 1. Architecture Overview

TruthLedger's digital forensics engine (`truthledger-forensics-1.0.0`) inspects structural containers, metadata directories, compression characteristics, and spatial/temporal/acoustic signals completely on **CPU**, isolated from GPU deepfake neural network weights (`model_manager` remains unloaded during pure forensic requests).

```
Uploaded Media (Private Storage D:\TruthLedgerData\storage\evidence)
  │
  ├─► Original SHA-256 Computed Read-Only (Byte Lock Enforced)
  │
  ▼
Working Copy Cloned to D:\TruthLedgerData\temp_processing\tl_forensics_*
  │
  ├─► IMAGE  -> ExifRead + Pillow + OpenCV + NumPy Signal Checks
  ├─► VIDEO  -> FFprobe 9.1 Streams & Packets + OpenCV Sequential Sweep
  └─► AUDIO  -> FFprobe 9.1 + SoundFile / FFmpeg PCM + Librosa STFT & Acoustics
  │
  ▼
Sanitized Metadata + Role-Gated Sensitive Metadata + Epistemic Summary + Working Copy Cleanup
```

---

## 2. Format Coverage & Explicit Unsupported Handling

| Modality | Supported Formats (Verified Magic Bytes) | Unsupported Container Handling |
|---|---|---|
| **Image** | `JPEG` (`image/jpeg`), `PNG` (`image/png`), `WebP` (`image/webp`), `TIFF` (`image/tiff`), `BMP` (`image/bmp`) | `HEIC/HEIF` (`ftyp` brands `heic/heix/mif1/msf1`) detects container header accurately and returns `UNSUPPORTED_IMAGE_DECODER` when `pillow-heif` is not installed. |
| **Video** | `MP4` (`video/mp4`), `MOV` (`video/quicktime`), `MKV` (`video/x-matroska`), `WebM` (`video/webm`), `AVI` (`video/x-msvideo`) | Corrupt headers or audio-only MP4s uploaded to video endpoint return `NO_VIDEO_STREAM` / `INVALID_OR_CORRUPTED_VIDEO`. |
| **Audio** | `WAV` (`audio/wav`), `MP3` (`audio/mpeg`), `FLAC` (`audio/flac`), `M4A` (`audio/mp4`), `AAC ADTS` (`audio/aac`), `OGG` (`audio/ogg`), `OPUS` (`audio/opus`) | Missing streams or invalid headers return `NO_AUDIO_STREAM` / `INVALID_OR_CORRUPTED_AUDIO`. |

---

## 3. Image Forensics Pipeline (`forensic_image.py`)

### 3.1 Structured Metadata Availability Matrix
Every extracted metadata field records an explicit extraction status (`EXTRACTED`, `MISSING`, `UNSUPPORTED`, `INVALID`, `UNAVAILABLE`) grouped across:
1. `general`: file name, MIME signature, format, size, dimensions, GCD aspect ratio, color mode, bit depth, frame count, animation flag.
2. `camera`: Make, Model, Lens Make, Lens Model, ExposureTime, FNumber, ISO, FocalLength, Flash, WhiteBalance.
3. `software`: EXIF Software, PNG/text keywords (`parameters`, `prompt`, `workflow`, `software`, `xml:com.adobe.xmp`), AI generator tool markers, editing software markers.
4. `timestamps`: `DateTimeOriginal`, `DateTimeDigitized`, `Image DateTime`.
5. `exif`: EXIF presence, tag count, orientation, embedded EXIF JPEG thumbnail existence/dimensions.
6. `gps`: Public availability boolean (`has_gps_tags`) separated strictly from role-gated `sensitive_metadata.gps` decimal coordinates.
7. `compression`: ICC color profile presence/description, JPEG chroma subsampling (`4:4:4`, `4:2:2`, `4:2:0`), progressive flag, JPEG DQT quantization table counts & Annex-K Q50 quality estimate, PNG interlace flag, and OpenCV Laplacian sharpness variance.

### 3.2 Image Signal & Consistency Indicators
- **Metadata Consistency:** `EXTENSION_MIME_MISMATCH`, `AI_GENERATOR_METADATA_TAG`, `EDITING_SOFTWARE_METADATA`, `EXIF_TIMESTAMP_INVERSION`, `EXIF_DIMENSION_MISMATCH`, `EXIF_THUMBNAIL_MISMATCH`, `NO_CAMERA_EXIF` (classified `INFO`, never punitive).
- **Error Level Analysis (ELA):** In-memory JPEG `Q=90` recompression measuring residual mean/std/max/p99 and `4x4` spatial region max-to-median ratios (`ELA_REGIONAL_VARIANCE`). **Limitation:** Recompression history, sharp textures, and format conversions elevate ELA without tampering.
- **Blocking, Noise, Resampling, Chromatic Correlation:** Measures 8x8 JPEG block boundary ratios (`blockiness_ratio`), `4x4` median-filter high-pass residual CoV (`LOCAL_NOISE_INCONSISTENCY`), 2nd-derivative row/column interpolation autocorrelation (`RESAMPLING_PERIODICITY_CUE`), and RGB channel high-pass Pearson correlation (`rg_highpass_corr`, `gb_highpass_corr`).

---

## 4. Video Forensics Pipeline (`forensic_video.py`)

- **Container & Packet Telemetry:** Reads container format, duration, stream count, pixel format, color space/range, DAR/SAR, rotation metadata (both stream `tags.rotate` and `Display Matrix` side_data), nominal `r_frame_rate` vs `avg_frame_rate`, and samples first `45s` / `1500` video packets for PTS delta jitter (`VFR_OR_TIMESTAMP_JITTER`) and keyframe cadence (`keyframe_interval_avg_sec`).
- **Source-Anchored Forensic Timeline:** Performs bounded sequential OpenCV decode (up to 90 sampled frames) verifying frame resolution consistency (`MIDSTREAM_RESOLUTION_CHANGE`), frame count parity (`FRAME_COUNT_METADATA_MISMATCH`), low-luminance black frames (`BLACK_FRAMES_DETECTED`), frozen/identical intervals (`FROZEN_OR_DUPLICATE_FRAMES`), abrupt visual cuts (`ABRUPT_SCENE_BOUNDARIES`), and shot noise shifts (`TEMPORAL_NOISE_DISCONTINUITY`).
- **Non-Misclassification Rule:** Normal smartphone VFR, screen capture freeze frames, editorial cuts, and Lavf transcodes are explicitly annotated with benign explanations in `limitations`.

---

## 5. Audio Forensics Pipeline (`forensic_audio.py`)

- **Acoustic & Spectral Feature Computation:** Analyzes decoded float PCM (direct `soundfile` or FFmpeg `pcm_s16le` decode bounded at 240s max window inside temp workspace):
  - `noise_floor_dbfs` (10th percentile RMS), `peak_rms_dbfs`, `snr_estimate_db`
  - Per-channel full-scale clipping detection (`AUDIO_CLIPPING_DETECTED` when `|sample| >= 0.985` on any channel so mono summation never masks single-channel distortion)
  - Silence segment detection (`< -45 dBFS` intervals >= 0.35s) and silence-only guard (`INSUFFICIENT_SPEECH_SIGNAL`)
  - Spectral flatness, 85% spectral rolloff (Hz), and sub-band energy ratios (`0-300 Hz`, `300-3400 Hz`, `3400-8000 Hz`, `8000+ Hz`)
  - Abrupt joint spectral-flux + RMS envelope discontinuities (`ABRUPT_SIGNAL_DISCONTINUITY`)
  - Stereo L/R Pearson correlation & RMS energy balance (`channel_energy_diff_db`)
  - Compact `32 x 64` log-mel spectrogram matrix and `96`-bin waveform envelope for UI canvas visualization.

---

## 6. Epistemic Summary Classifications

Every forensic record summarizes findings using exactly one non-authenticity label:
- `NO_SIGNIFICANT_INCONSISTENCIES`
- `POTENTIALLY_RELEVANT_INDICATORS`
- `MULTIPLE_INCONSISTENCIES`
- `INSUFFICIENT_METADATA`
- `UNSUPPORTED`

None of these classifications imply proof of real-world truth or fabrication.
