from __future__ import annotations

import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

import cv2
import librosa
import numpy as np
import soundfile as sf
import torch
from PIL import Image

from app.config import get_settings
from models.model_manager import MODEL_SPECS, ModelSpec, model_manager
from pipelines.forensics import (
    extract_audio_forensics,
    extract_image_forensics,
    extract_video_forensics,
    inspect_magic_bytes,
)


_FACE_CASCADE = cv2.CascadeClassifier(
    cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
)


def _map_probabilities(probs: torch.Tensor, id2label: dict[Any, str], spec: ModelSpec) -> tuple[float, float]:
    """Map model output probabilities cleanly to (fake_prob, real_prob) using config id2label."""
    prob_list = probs.detach().cpu().tolist()
    fake_prob = 0.0
    real_prob = 0.0
    matched_fake = False
    matched_real = False

    for idx_raw, label_raw in id2label.items():
        idx = int(idx_raw)
        if idx >= len(prob_list):
            continue
        lbl = str(label_raw).lower().strip()
        if any(cand in lbl for cand in spec.fake_label_candidates):
            fake_prob += float(prob_list[idx])
            matched_fake = True
        elif any(cand in lbl for cand in spec.real_label_candidates):
            real_prob += float(prob_list[idx])
            matched_real = True

    if not (matched_fake and matched_real) and len(prob_list) == 2:
        # Safe fallback if config labels are non-standard
        real_prob = float(prob_list[0])
        fake_prob = float(prob_list[1])

    total = fake_prob + real_prob
    if total > 0:
        fake_prob /= total
        real_prob /= total
    else:
        fake_prob, real_prob = 0.5, 0.5
    return round(fake_prob, 6), round(real_prob, 6)


def _decide_verdict(
    fake_prob: float,
    real_prob: float,
    extra_uncertainty_reasons: list[str] | None = None,
) -> tuple[str, str, float, list[str]]:
    settings = get_settings()
    reasons = list(extra_uncertainty_reasons or [])

    in_uncertain_band = settings.ai_uncertain_low <= fake_prob <= settings.ai_uncertain_high
    if in_uncertain_band:
        reasons.append(
            f"Model fake probability ({fake_prob:.3f}) falls inside uncertainty band "
            f"[{settings.ai_uncertain_low:.2f}, {settings.ai_uncertain_high:.2f}]."
        )

    if reasons:
        confidence = round(max(fake_prob, real_prob), 4)
        return "UNCERTAIN", "UNCERTAIN", confidence, reasons

    if fake_prob >= 0.5:
        return "FAKE", "CONFIDENT", round(fake_prob, 4), []
    return "REAL", "CONFIDENT", round(real_prob, 4), []


def _detect_faces_rgb(rgb_frame: np.ndarray) -> list[dict[str, int]]:
    gray = cv2.cvtColor(rgb_frame, cv2.COLOR_RGB2GRAY)
    faces = _FACE_CASCADE.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(36, 36))
    boxes: list[dict[str, int]] = []
    for (x, y, w, h) in faces:
        boxes.append({"x": int(x), "y": int(y), "width": int(w), "height": int(h)})
    return boxes


def analyze_image_file(file_path: Path, claimed_extension: str | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    sig = inspect_magic_bytes(file_path, claimed_extension)
    if not sig.valid or sig.expected_modality != "IMAGE":
        return {
            "status": "FAILED",
            "error_code": "INVALID_IMAGE_FILE",
            "error": sig.reason or f"Expected an image file, got {sig.detected_mime}",
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    forensics = extract_image_forensics(file_path, sig)
    if not forensics.get("valid"):
        return {
            "status": "FAILED",
            "error_code": "CORRUPTED_IMAGE",
            "error": forensics.get("error", "Corrupted image"),
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    with Image.open(file_path) as img:
        rgb_img = img.convert("RGB")
        np_rgb = np.array(rgb_img)

    # Check flat / degenerate images (e.g., blank frame) before over-claiming
    pixel_std = float(np.std(np_rgb))
    face_boxes = _detect_faces_rgb(np_rgb)
    uncertainty_reasons: list[str] = []

    if pixel_std < 3.0:
        uncertainty_reasons.append(f"Image pixel variance is near zero (std={pixel_std:.2f}); insufficient visual detail.")
    if forensics.get("width", 0) < 64 or forensics.get("height", 0) < 64:
        uncertainty_reasons.append("Image resolution is below 64x64 minimum for reliable feature extraction.")

    model, processor, device, spec, checksum = model_manager.acquire("IMAGE")
    inputs = processor(images=rgb_img, return_tensors="pt")
    inputs = {k: v.to(device) for k, v in inputs.items()}

    with torch.no_grad():
        outputs = model(**inputs)
        probs = torch.softmax(outputs.logits[0], dim=-1)

    fake_prob, real_prob = _map_probabilities(probs, model.config.id2label, spec)

    # Do not assume every AI-generated image is a face deepfake; note face presence transparently
    indicators: list[dict[str, Any]] = []
    if len(face_boxes) == 0:
        indicators.append({
            "type": "NO_FACE_DETECTED",
            "severity": "INFO",
            "description": "No frontal human face detected; ViT model trained predominantly on face datasets may have higher uncertainty on general scenes.",
            "metadata": {"face_count": 0},
        })
        # Widen uncertainty slightly when non-face scene has moderate score
        if 0.25 <= fake_prob <= 0.75:
            uncertainty_reasons.append(
                "No frontal face detected and prediction confidence is moderate; model was primarily trained on face deepfake imagery."
            )
    else:
        indicators.append({
            "type": "FACE_LOCALIZATION",
            "severity": "INFO",
            "description": f"Localized {len(face_boxes)} frontal face region(s) for forensic context.",
            "metadata": {"face_count": len(face_boxes), "boxes": face_boxes[:5]},
        })

    if fake_prob >= 0.65:
        indicators.append({
            "type": "VISUAL_SYNTHESIS_SIGNAL",
            "severity": "HIGH" if fake_prob >= 0.8 else "MEDIUM",
            "description": f"ViT classifier assigned elevated synthetic/manipulation probability ({fake_prob:.3f}).",
            "metadata": {"fake_probability": fake_prob},
        })

    prediction, uncertainty_status, confidence, reasons = _decide_verdict(
        fake_prob, real_prob, uncertainty_reasons
    )

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
    return {
        "status": "COMPLETED",
        "input_modality": "IMAGE",
        "model_name": spec.model_name,
        "model_version": spec.model_version,
        "model_license": spec.license_name,
        "model_checksum_sha256": checksum,
        "device_used": device,
        "prediction": prediction,
        "confidence": confidence,
        "fake_probability": fake_prob,
        "real_probability": real_prob,
        "uncertainty_status": uncertainty_status,
        "uncertainty_reasons": reasons,
        "face_count": len(face_boxes),
        "face_boxes": face_boxes[:10],
        "indicators": indicators,
        "forensics": forensics,
        "known_limitations": spec.known_limitations,
        "disclaimer": "AI analysis is probabilistic and reflects visual patterns learned by the model. It cannot prove authenticity with 100% certainty.",
        "processing_time_ms": elapsed_ms,
    }


def _sample_video_clips(
    file_path: Path, num_frames: int = 16, max_clips: int = 3
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    cap = cv2.VideoCapture(str(file_path))
    if not cap.isOpened():
        return [], {"error": "OpenCV VideoCapture could not open video"}

    try:
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if fps <= 0:
            fps = 25.0

        # Fallback sequential read if frame_count header is missing
        if total_frames <= 0:
            frames_all: list[tuple[int, np.ndarray]] = []
            idx = 0
            while len(frames_all) < 300:
                ret, frame = cap.read()
                if not ret:
                    break
                frames_all.append((idx, cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)))
                idx += 1
            if not frames_all:
                return [], {"error": "Video stream yielded zero decodable frames"}
            total_frames = len(frames_all)
            indices = np.linspace(0, total_frames - 1, num_frames, dtype=int)
            clip_frames = [frames_all[i][1] for i in indices]
            faces_seen = sum(1 for fr in clip_frames[::4] if _detect_faces_rgb(fr))
            return [{
                "clip_index": 0,
                "start_sec": 0.0,
                "end_sec": round(total_frames / fps, 3),
                "frames": clip_frames,
                "sampled_faces_hits": faces_seen,
                "sampled_face_checks": len(clip_frames[::4]),
            }], {"total_frames": total_frames, "fps": fps}

        # Split into 1 to max_clips temporal windows depending on length
        clip_len_frames = min(total_frames, max(num_frames, min(64, total_frames // max_clips or total_frames)))
        if total_frames < num_frames * 2:
            windows = [(0, total_frames - 1)]
        else:
            step = max(1, (total_frames - clip_len_frames) // max(1, max_clips - 1))
            windows = []
            for c in range(max_clips):
                start = min(total_frames - 1, c * step)
                end = min(total_frames - 1, start + clip_len_frames - 1)
                if not windows or start > windows[-1][0]:
                    windows.append((start, end))

        clips: list[dict[str, Any]] = []
        for c_idx, (start_f, end_f) in enumerate(windows):
            frame_indices = np.linspace(start_f, end_f, num_frames, dtype=int)
            clip_frames: list[np.ndarray] = []
            for fi in frame_indices:
                cap.set(cv2.CAP_PROP_POS_FRAMES, int(fi))
                ret, frame = cap.read()
                if not ret:
                    if clip_frames:
                        clip_frames.append(clip_frames[-1])
                    continue
                clip_frames.append(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))

            if len(clip_frames) < num_frames:
                while len(clip_frames) > 0 and len(clip_frames) < num_frames:
                    clip_frames.append(clip_frames[-1])
            if len(clip_frames) == num_frames:
                face_checks = clip_frames[::4]
                faces_seen = sum(1 for fr in face_checks if _detect_faces_rgb(fr))
                clips.append({
                    "clip_index": c_idx,
                    "start_sec": round(start_f / fps, 3),
                    "end_sec": round(end_f / fps, 3),
                    "frames": clip_frames,
                    "sampled_faces_hits": faces_seen,
                    "sampled_face_checks": len(face_checks),
                })

        if not clips:
            return [], {"error": "Unable to decode video frames"}
        return clips, {"total_frames": total_frames, "fps": fps}
    finally:
        cap.release()


def analyze_video_file(file_path: Path, claimed_extension: str | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    sig = inspect_magic_bytes(file_path, claimed_extension)
    if not sig.valid or sig.expected_modality != "VIDEO":
        return {
            "status": "FAILED",
            "error_code": "INVALID_VIDEO_FILE",
            "error": sig.reason or f"Expected MP4/MOV video, got {sig.detected_mime}",
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    forensics = extract_video_forensics(file_path, sig)
    if not forensics.get("valid"):
        return {
            "status": "FAILED",
            "error_code": "CORRUPTED_VIDEO",
            "error": forensics.get("error", "Corrupted video"),
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    clips, decode_meta = _sample_video_clips(file_path, num_frames=16, max_clips=3)
    if not clips:
        return {
            "status": "FAILED",
            "error_code": "VIDEO_DECODE_ERROR",
            "error": decode_meta.get("error", "Failed to decode frames"),
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    model, processor, device, spec, checksum = model_manager.acquire("VIDEO")
    num_required = int(getattr(model.config, "num_frames", 16))

    segment_results: list[dict[str, Any]] = []
    total_face_hits = 0
    total_face_checks = 0

    for clip in clips:
        frames = clip["frames"][:num_required]
        total_face_hits += clip["sampled_faces_hits"]
        total_face_checks += clip["sampled_face_checks"]

        inputs = processor(images=frames, return_tensors="pt")
        inputs = {k: v.to(device) for k, v in inputs.items()}
        with torch.no_grad():
            outputs = model(**inputs)
            probs = torch.softmax(outputs.logits[0], dim=-1)
        f_prob, r_prob = _map_probabilities(probs, model.config.id2label, spec)
        segment_results.append({
            "segment_index": clip["clip_index"],
            "start_sec": clip["start_sec"],
            "end_sec": clip["end_sec"],
            "fake_probability": f_prob,
            "real_probability": r_prob,
            "face_presence_ratio": round(clip["sampled_faces_hits"] / max(1, clip["sampled_face_checks"]), 3),
        })

    fake_scores = [s["fake_probability"] for s in segment_results]
    avg_fake = round(float(np.mean(fake_scores)), 6)
    avg_real = round(1.0 - avg_fake, 6)
    score_std = round(float(np.std(fake_scores)), 4) if len(fake_scores) > 1 else 0.0
    face_ratio = round(total_face_hits / max(1, total_face_checks), 3)

    uncertainty_reasons: list[str] = []
    indicators: list[dict[str, Any]] = []

    if total_face_hits == 0:
        uncertainty_reasons.append(
            "Zero human faces localized across sampled video frames; facial manipulation assessment cannot be reliably asserted."
        )
        indicators.append({
            "type": "ZERO_FACE_VIDEO",
            "severity": "MEDIUM",
            "description": "No frontal faces localized across sampled frames.",
            "metadata": {"face_presence_ratio": 0.0},
        })
    else:
        indicators.append({
            "type": "FACE_TRACK_COVERAGE",
            "severity": "INFO",
            "description": f"Frontal faces localized in {total_face_hits}/{total_face_checks} sampled keyframes.",
            "metadata": {"face_presence_ratio": face_ratio},
        })

    if score_std > 0.22:
        uncertainty_reasons.append(
            f"High inter-segment temporal variance (std={score_std:.3f}) across timestamps; single-segment anomalies do not prove entire video manipulation."
        )

    for seg in segment_results:
        if seg["fake_probability"] >= 0.65:
            indicators.append({
                "type": "TEMPORAL_SEGMENT_SIGNAL",
                "severity": "HIGH" if seg["fake_probability"] >= 0.8 else "MEDIUM",
                "timestamp_start_sec": seg["start_sec"],
                "timestamp_end_sec": seg["end_sec"],
                "description": (
                    f"Temporal window [{seg['start_sec']:.2f}s - {seg['end_sec']:.2f}s] showed elevated "
                    f"manipulation probability ({seg['fake_probability']:.3f})."
                ),
                "metadata": seg,
            })

    prediction, uncertainty_status, confidence, reasons = _decide_verdict(
        avg_fake, avg_real, uncertainty_reasons
    )

    return {
        "status": "COMPLETED",
        "input_modality": "VIDEO",
        "model_name": spec.model_name,
        "model_version": spec.model_version,
        "model_license": spec.license_name,
        "model_checksum_sha256": checksum,
        "device_used": device,
        "prediction": prediction,
        "confidence": confidence,
        "fake_probability": avg_fake,
        "real_probability": avg_real,
        "uncertainty_status": uncertainty_status,
        "uncertainty_reasons": reasons,
        "temporal_segments": segment_results,
        "temporal_score_std": score_std,
        "face_presence_ratio": face_ratio,
        "frames_analyzed": len(segment_results) * num_required,
        "indicators": indicators,
        "forensics": forensics,
        "known_limitations": spec.known_limitations,
        "disclaimer": "Video analysis aggregates multiple temporal segments. A single flagged frame or clip does not prove an entire video is synthetic.",
        "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
    }


def _load_audio_16k_mono(file_path: Path) -> tuple[np.ndarray, int]:
    """Decode audio reliably using soundfile/librosa, falling back to ffmpeg temp WAV for MP3/M4A."""
    try:
        y, sr = sf.read(str(file_path), dtype="float32", always_2d=False)
        if isinstance(y, np.ndarray) and y.ndim > 1:
            y = np.mean(y, axis=1)
        if sr != 16000:
            y = librosa.resample(y, orig_sr=sr, target_sr=16000)
            sr = 16000
        return y.astype(np.float32), sr
    except Exception:
        settings = get_settings()
        temp_dir = Path(settings.temp_processing_dir)
        temp_dir.mkdir(parents=True, exist_ok=True)
        ffmpeg_bin = settings.ffmpeg_path if Path(settings.ffmpeg_path).exists() else "ffmpeg"
        with tempfile.NamedTemporaryFile(suffix=".wav", dir=str(temp_dir), delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            proc = subprocess.run(
                [ffmpeg_bin, "-y", "-i", str(file_path), "-ac", "1", "-ar", "16000", "-f", "wav", str(tmp_path)],
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
            if proc.returncode != 0:
                raise RuntimeError(proc.stderr.strip() or "ffmpeg audio transcode failed")
            y, sr = sf.read(str(tmp_path), dtype="float32", always_2d=False)
            if y.ndim > 1:
                y = np.mean(y, axis=1)
            return y.astype(np.float32), int(sr)
        finally:
            tmp_path.unlink(missing_ok=True)


def analyze_audio_file(file_path: Path, claimed_extension: str | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    sig = inspect_magic_bytes(file_path, claimed_extension)
    if not sig.valid or sig.expected_modality != "AUDIO":
        return {
            "status": "FAILED",
            "error_code": "INVALID_AUDIO_FILE",
            "error": sig.reason or f"Expected WAV/MP3/FLAC audio, got {sig.detected_mime}",
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    forensics = extract_audio_forensics(file_path, sig)
    if not forensics.get("valid"):
        return {
            "status": "FAILED",
            "error_code": "CORRUPTED_AUDIO",
            "error": forensics.get("error", "Corrupted audio"),
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    try:
        y, sr = _load_audio_16k_mono(file_path)
    except Exception as exc:
        return {
            "status": "FAILED",
            "error_code": "AUDIO_DECODE_ERROR",
            "error": str(exc),
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    duration_sec = float(len(y)) / float(sr) if sr > 0 else 0.0
    rms = float(np.sqrt(np.mean(np.square(y)))) if len(y) > 0 else 0.0
    peak = float(np.max(np.abs(y))) if len(y) > 0 else 0.0
    clipping_ratio = float(np.mean(np.abs(y) >= 0.995)) if len(y) > 0 else 0.0

    # Active speech energy ratio & spectral flatness (detect silence / pure noise / tones)
    active_intervals = librosa.effects.split(y, top_db=30) if peak > 1e-5 else np.empty((0, 2), dtype=int)
    active_samples = int(sum(end - start for start, end in active_intervals))
    active_sec = active_samples / float(sr) if sr > 0 else 0.0
    silence_ratio = round(1.0 - (active_samples / max(1, len(y))), 4)

    spec_flatness = float(np.mean(librosa.feature.spectral_flatness(y=y))) if len(y) >= 512 and peak > 1e-5 else 1.0
    zcr = float(np.mean(librosa.feature.zero_crossing_rate(y=y))) if len(y) >= 512 else 0.0

    signal_metrics = {
        "normalized_sample_rate": sr,
        "duration_sec": round(duration_sec, 3),
        "active_speech_sec": round(active_sec, 3),
        "silence_ratio": silence_ratio,
        "rms_amplitude": round(rms, 6),
        "peak_amplitude": round(peak, 6),
        "clipping_ratio": round(clipping_ratio, 6),
        "spectral_flatness": round(spec_flatness, 6),
        "zero_crossing_rate": round(zcr, 6),
    }

    # Strictly guard against classifying silence, noise, or ultra-short clips as Real/Fake!
    guard_reasons: list[str] = []
    if rms < 0.002 or peak < 0.008 or active_sec < 0.5:
        guard_reasons.append(
            f"Audio is silent or lacks sufficient active speech (rms={rms:.5f}, active_speech={active_sec:.2f}s)."
        )
    if duration_sec < 0.8:
        guard_reasons.append(f"Audio duration ({duration_sec:.2f}s) is below 0.8s minimum for reliable voice analysis.")
    if spec_flatness > 0.35:
        guard_reasons.append(
            f"High spectral flatness ({spec_flatness:.3f}) indicates broadband noise or non-speech signal rather than human/cloned speech."
        )
    if clipping_ratio > 0.10:
        guard_reasons.append(f"Severe waveform clipping detected ({clipping_ratio * 100:.1f}% samples).")

    indicators: list[dict[str, Any]] = []
    if guard_reasons:
        indicators.append({
            "type": "AUDIO_SIGNAL_UNSUPPORTED_OR_SILENCE",
            "severity": "MEDIUM",
            "description": " ".join(guard_reasons),
            "metadata": signal_metrics,
        })
        return {
            "status": "COMPLETED",
            "input_modality": "AUDIO",
            "model_name": MODEL_SPECS["AUDIO"].model_name,
            "model_version": MODEL_SPECS["AUDIO"].model_version,
            "model_license": MODEL_SPECS["AUDIO"].license_name,
            "device_used": "cpu",
            "prediction": "UNCERTAIN",
            "confidence": 0.5,
            "fake_probability": 0.5,
            "real_probability": 0.5,
            "uncertainty_status": "UNSUPPORTED" if active_sec < 0.3 else "UNCERTAIN",
            "uncertainty_reasons": guard_reasons,
            "signal_metrics": signal_metrics,
            "indicators": indicators,
            "forensics": forensics,
            "known_limitations": MODEL_SPECS["AUDIO"].known_limitations,
            "disclaimer": "Silence, broadband noise, music, and ultra-short signals are never classified as confidently real or AI-generated.",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    # Normalize amplitude cleanly without distorting dynamic envelope
    if peak > 0:
        y_norm = (y / max(peak, 1e-6)) * 0.9
    else:
        y_norm = y

    model, processor, device, spec, checksum = model_manager.acquire("AUDIO")

    # Windowed inference up to 6 chunks of 5 seconds each (handles long recordings within VRAM)
    win_samples = sr * 5
    hop_samples = sr * 4
    windows: list[tuple[float, float, np.ndarray]] = []
    if len(y_norm) <= win_samples:
        windows.append((0.0, round(len(y_norm) / sr, 3), y_norm))
    else:
        for start in range(0, len(y_norm) - sr, hop_samples):
            chunk = y_norm[start : start + win_samples]
            if len(chunk) < sr:
                break
            windows.append((round(start / sr, 3), round((start + len(chunk)) / sr, 3), chunk))
            if len(windows) >= 6:
                break

    window_results: list[dict[str, Any]] = []
    for start_s, end_s, chunk in windows:
        inputs = processor(chunk, sampling_rate=16000, return_tensors="pt", padding=True)
        inputs = {k: v.to(device) for k, v in inputs.items()}
        with torch.no_grad():
            outputs = model(**inputs)
            probs = torch.softmax(outputs.logits[0], dim=-1)
        f_prob, r_prob = _map_probabilities(probs, model.config.id2label, spec)
        window_results.append({
            "start_sec": start_s,
            "end_sec": end_s,
            "fake_probability": f_prob,
            "real_probability": r_prob,
        })

    avg_fake = round(float(np.mean([w["fake_probability"] for w in window_results])), 6)
    avg_real = round(1.0 - avg_fake, 6)
    uncertainty_reasons: list[str] = []

    if forensics.get("sample_rate") and forensics["sample_rate"] < 12000:
        uncertainty_reasons.append(
            f"Source sample rate ({forensics['sample_rate']} Hz) is low-bandwidth, reducing high-frequency spoofing artifact visibility."
        )

    if avg_fake >= 0.65:
        indicators.append({
            "type": "SYNTHETIC_VOICE_INDICATOR",
            "severity": "HIGH" if avg_fake >= 0.8 else "MEDIUM",
            "description": f"Wav2Vec2 voice classifier detected elevated AI-speech probability ({avg_fake:.3f}).",
            "metadata": {"windows": window_results},
        })

    prediction, uncertainty_status, confidence, reasons = _decide_verdict(
        avg_fake, avg_real, uncertainty_reasons
    )

    return {
        "status": "COMPLETED",
        "input_modality": "AUDIO",
        "model_name": spec.model_name,
        "model_version": spec.model_version,
        "model_license": spec.license_name,
        "model_checksum_sha256": checksum,
        "device_used": device,
        "prediction": prediction,
        "confidence": confidence,
        "fake_probability": avg_fake,
        "real_probability": avg_real,
        "uncertainty_status": uncertainty_status,
        "uncertainty_reasons": reasons,
        "signal_metrics": signal_metrics,
        "window_results": window_results,
        "indicators": indicators,
        "forensics": forensics,
        "known_limitations": spec.known_limitations,
        "disclaimer": "Audio classification reflects acoustic patterns learned on 16 kHz speech datasets and cannot prove recording authenticity.",
        "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
    }
