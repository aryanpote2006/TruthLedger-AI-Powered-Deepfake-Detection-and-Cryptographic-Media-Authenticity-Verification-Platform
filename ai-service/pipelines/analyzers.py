from __future__ import annotations

import math
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cv2
import librosa
import numpy as np
import soundfile as sf
import torch
from app.config import get_settings
from models.model_manager import MODEL_SPECS, ModelLoadError, ModelSpec, model_manager
from PIL import Image, ImageOps

from pipelines.forensics import (
    extract_audio_forensics,
    extract_image_forensics,
    extract_video_forensics,
    inspect_magic_bytes,
)

_HAARCASCADES_DIR: str = cv2.data.haarcascades  # type: ignore[attr-defined]
_FACE_CASCADE = cv2.CascadeClassifier(_HAARCASCADES_DIR + "haarcascade_frontalface_default.xml")
_FACE_CASCADE_ALT = cv2.CascadeClassifier(_HAARCASCADES_DIR + "haarcascade_frontalface_alt2.xml")
_EYE_CASCADE = cv2.CascadeClassifier(_HAARCASCADES_DIR + "haarcascade_eye.xml")


def _check_cancelled(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise TimeoutError("Inference exceeded configured timeout or was cancelled")


def _binary_shannon_entropy(p: float) -> float:
    p_clamped = min(max(float(p), 1e-7), 1.0 - 1e-7)
    return round(-(p_clamped * math.log2(p_clamped) + (1.0 - p_clamped) * math.log2(1.0 - p_clamped)), 6)


def _run_classifier_with_fallback(
    lease: Any,
    build_inputs: Callable[[], dict[str, Any]],
    temperature: float = 1.0,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Execute forward pass on leased device, falling back cleanly to CPU on CUDA OOM/RuntimeError."""
    raw_inputs = build_inputs()
    temp = max(float(temperature), 1e-3)

    def _forward(target_device: str) -> tuple[torch.Tensor, torch.Tensor]:
        moved = {k: v.to(target_device) if hasattr(v, "to") else v for k, v in raw_inputs.items()}
        with torch.no_grad():
            outputs = lease.model(**moved)
            logits = outputs.logits[0].detach().float()
            scaled = logits / temp
            probs = torch.softmax(scaled, dim=-1)
        return probs, logits

    try:
        return _forward(lease.device)
    except RuntimeError as exc:
        if lease.device.startswith("cuda") and ("out of memory" in str(exc).lower() or "cuda" in str(exc).lower()):
            _, cpu_dev = lease.fallback_to_cpu()
            return _forward(cpu_dev)
        raise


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


def _iou(box_a: tuple[int, int, int, int], box_b: tuple[int, int, int, int]) -> float:
    ax, ay, aw, ah = box_a
    bx, by, bw, bh = box_b
    x1 = max(ax, bx)
    y1 = max(ay, by)
    x2 = min(ax + aw, bx + bw)
    y2 = min(ay + ah, by + bh)
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    if inter <= 0:
        return 0.0
    union = aw * ah + bw * bh - inter
    return inter / max(union, 1)


def _padded_square_crop(rgb_frame: np.ndarray, box: dict[str, int], expand: float = 1.5) -> np.ndarray:
    h, w = rgb_frame.shape[:2]
    cx = box["x"] + box["width"] / 2.0
    cy = box["y"] + box["height"] / 2.0
    side = max(box["width"], box["height"]) * expand
    x1 = max(0, round(cx - side / 2.0))
    y1 = max(0, round(cy - side / 2.0))
    x2 = min(w, round(cx + side / 2.0))
    y2 = min(h, round(cy + side / 2.0))
    crop = rgb_frame[y1:y2, x1:x2]
    ch, cw = crop.shape[:2]
    if ch != cw and ch > 0 and cw > 0:
        sq = max(ch, cw)
        canvas = np.zeros((sq, sq, 3), dtype=crop.dtype)
        oy = (sq - ch) // 2
        ox = (sq - cw) // 2
        canvas[oy : oy + ch, ox : ox + cw] = crop
        crop = canvas
    return crop


def _detect_faces_rgb(rgb_frame: np.ndarray) -> list[dict[str, int]]:
    h, w = rgb_frame.shape[:2]
    if min(h, w) < 64:
        return []
    # Bound cascade search to max_side=480 for 16x faster, cleaner frontal face consensus
    max_side = max(h, w)
    scale = 480.0 / float(max_side) if max_side > 480 else 1.0
    work = (
        cv2.resize(rgb_frame, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
        if scale < 1.0
        else rgb_frame
    )

    sh, sw = work.shape[:2]
    gray = cv2.equalizeHist(cv2.cvtColor(work, cv2.COLOR_RGB2GRAY))
    min_side = max(24, int(min(sh, sw) * 0.07))

    def _run_frontal(cas: cv2.CascadeClassifier) -> list[tuple[int, int, int, int]]:
        if cas.empty():
            return []
        hits = cas.detectMultiScale(gray, scaleFactor=1.08, minNeighbors=5, minSize=(min_side, min_side))
        if hits is None or len(hits) == 0:
            return []
        return [(int(x), int(y), int(bw), int(bh)) for (x, y, bw, bh) in hits]

    cands_def = _run_frontal(_FACE_CASCADE)
    cands_alt = _run_frontal(_FACE_CASCADE_ALT)

    verified: list[tuple[int, int, int, int]] = []
    for src_tag, box in [("def", b) for b in cands_def] + [("alt", b) for b in cands_alt]:
        other_list = cands_alt if src_tag == "def" else cands_def
        agreed = any(_iou(box, other) >= 0.40 for other in other_list)
        area_ratio = (box[2] * box[3]) / max(1, sh * sw)
        eye_ok = False
        if not agreed and not _EYE_CASCADE.empty():
            bx, by, bw, bh = box
            roi = gray[by : by + int(bh * 0.65), bx : bx + bw]
            if roi.size > 0 and min(roi.shape) >= 20:
                eyes = _EYE_CASCADE.detectMultiScale(roi, scaleFactor=1.10, minNeighbors=4, minSize=(8, 8))
                eye_ok = eyes is not None and len(eyes) >= 1
        if (agreed or (eye_ok and area_ratio >= 0.02)) and not any(_iou(box, prev) >= 0.45 for prev in verified):
            verified.append(box)

    verified.sort(key=lambda b: b[2] * b[3], reverse=True)
    inv_scale = 1.0 / scale
    return [
        {
            "x": round(x * inv_scale),
            "y": round(y * inv_scale),
            "width": round(bw * inv_scale),
            "height": round(bh * inv_scale),
        }
        for (x, y, bw, bh) in verified
    ]


def _load_image_rgb(file_path: Path) -> tuple[Image.Image, np.ndarray]:
    """Decode image with EXIF orientation normalization and safe alpha compositing onto white RGB canvas."""
    with Image.open(file_path) as raw_img:
        transposed = ImageOps.exif_transpose(raw_img)
        if transposed.mode in ("P", "PA", "RGBA", "LA") or "transparency" in transposed.info:
            rgba = transposed.convert("RGBA")
            canvas = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
            rgb_img = Image.alpha_composite(canvas, rgba).convert("RGB")
        else:
            rgb_img = transposed.convert("RGB")
        np_rgb = np.array(rgb_img)
    return rgb_img, np_rgb


def _run_image_detector(
    modality_key: str,
    rgb_img: Image.Image,
    temperature: float = 1.0,
) -> dict[str, Any]:
    with model_manager.use_model(modality_key) as lease:
        probs, _logits = _run_classifier_with_fallback(
            lease,
            lambda: lease.processor(images=rgb_img, return_tensors="pt"),
            temperature=temperature,
        )
        fake_prob, real_prob = _map_probabilities(probs, lease.model.config.id2label, lease.spec)
        peak_vram_mb = lease.capture_peak_vram_mb()
        device_label = f"{lease.device} (cuda-fallback)" if lease.cuda_fallback else lease.device
        return {
            "modality_key": modality_key,
            "spec": lease.spec,
            "checksum": lease.checksum,
            "device": lease.device,
            "device_label": device_label,
            "cuda_fallback": lease.cuda_fallback,
            "peak_vram_mb": peak_vram_mb,
            "fake_probability": fake_prob,
            "real_probability": real_prob,
        }


def analyze_image_file(
    file_path: Path,
    claimed_extension: str | None = None,
    detector_profile: str = "auto",
    cancel_event: threading.Event | None = None,
    temperature: float = 1.0,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    raw_profile = (detector_profile or "auto").lower().strip()
    profile_aliases = {
        "auto": "auto",
        "face": "face",
        "face_deepfake": "face",
        "general": "general",
        "ai_generated": "general",
        "dual": "dual",
    }
    profile = profile_aliases.get(raw_profile, "auto")

    sig = inspect_magic_bytes(file_path, claimed_extension)
    if not sig.valid or sig.expected_modality != "IMAGE":
        return {
            "status": "FAILED",
            "error_code": "INVALID_IMAGE_FILE",
            "error": sig.reason or f"Expected JPEG/PNG/WEBP image, got {sig.detected_mime}",
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    try:
        forensics = extract_image_forensics(file_path, sig, cancel_event=cancel_event)
    except (TimeoutError, InterruptedError) as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
    if not forensics.get("valid"):
        return {
            "status": "FAILED",
            "error_code": forensics.get("error_code", "CORRUPTED_IMAGE"),
            "error": forensics.get("error", "Corrupted image"),
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    try:
        _check_cancelled(cancel_event)
        rgb_img, np_rgb = _load_image_rgb(file_path)

        img_h, img_w = np_rgb.shape[:2]
        pixel_std = float(np.std(np_rgb))
        face_boxes = _detect_faces_rgb(np_rgb)
        max_face_area_ratio = round(
            max(((b["width"] * b["height"]) / max(1, img_w * img_h) for b in face_boxes), default=0.0),
            4,
        )
        uncertainty_reasons: list[str] = []
        indicators: list[dict[str, Any]] = []

        if pixel_std < 3.0:
            uncertainty_reasons.append(f"Image pixel variance is near zero (std={pixel_std:.2f}); insufficient visual detail.")
        if img_w < 64 or img_h < 64:
            uncertainty_reasons.append(f"Image resolution ({img_w}x{img_h}) is below 64x64 minimum for reliable feature extraction.")

        per_face_predictions: list[dict[str, Any]] = []
        if profile == "general":
            primary = _run_image_detector("IMAGE_GENERAL", rgb_img, temperature=temperature)
            secondary = None
        else:
            with model_manager.use_model("IMAGE") as lease:
                probs, _logits = _run_classifier_with_fallback(
                    lease,
                    lambda: lease.processor(images=rgb_img, return_tensors="pt"),
                    temperature=temperature,
                )
                f_prob, r_prob = _map_probabilities(probs, lease.model.config.id2label, lease.spec)
                if (len(face_boxes) >= 2 or (len(face_boxes) == 1 and max_face_area_ratio < 0.08)) and min(img_w, img_h) >= 64 and pixel_std >= 3.0:
                    for f_idx, box in enumerate(face_boxes[:4]):
                        _check_cancelled(cancel_event)
                        # Generous 2.2x context crop prevents tight-crop distribution shift while magnifying small/secondary faces
                        crop_pil = Image.fromarray(_padded_square_crop(np_rgb, box, expand=2.2))

                        def _build_face_inputs(c: Image.Image = crop_pil) -> dict[str, Any]:
                            return dict(lease.processor(images=c, return_tensors="pt"))

                        c_probs, _ = _run_classifier_with_fallback(lease, _build_face_inputs, temperature=temperature)
                        cf_prob, cr_prob = _map_probabilities(c_probs, lease.model.config.id2label, lease.spec)
                        per_face_predictions.append({
                            "face_index": f_idx,
                            "box": box,
                            "area_ratio": round((box["width"] * box["height"]) / max(1, img_w * img_h), 4),
                            "fake_probability": cf_prob,
                            "real_probability": cr_prob,
                        })
                peak_vram = lease.capture_peak_vram_mb()
                dev_lbl = f"{lease.device} (cuda-fallback)" if lease.cuda_fallback else lease.device
                primary = {
                    "modality_key": "IMAGE",
                    "spec": lease.spec,
                    "checksum": lease.checksum,
                    "device": lease.device,
                    "device_label": dev_lbl,
                    "cuda_fallback": lease.cuda_fallback,
                    "peak_vram_mb": peak_vram,
                    "fake_probability": f_prob,
                    "real_probability": r_prob,
                }
            _check_cancelled(cancel_event)
            is_non_portrait = len(face_boxes) == 0 or max_face_area_ratio < 0.04
            should_crosscheck = (
                profile == "dual"
                or (profile == "auto" and is_non_portrait and img_w >= 64 and img_h >= 64 and pixel_std >= 3.0)
            )
            secondary = _run_image_detector("IMAGE_GENERAL", rgb_img, temperature=temperature) if should_crosscheck else None
    except ModelLoadError as exc:
        return {
            "status": "FAILED",
            "error_code": "MODEL_UNAVAILABLE",
            "error": str(exc),
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
    except TimeoutError as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "IMAGE",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    spec: ModelSpec = primary["spec"]
    checksum = primary["checksum"]
    device = primary["device_label"]
    fake_prob = float(primary["fake_probability"])
    real_prob = float(primary["real_probability"])
    if per_face_predictions:
        max_face_fake = max(float(fp["fake_probability"]) for fp in per_face_predictions)
        if fake_prob < 0.50 and max_face_fake >= 0.70:
            fake_prob = round(max(fake_prob, 0.70 * max_face_fake + 0.30 * fake_prob), 6)
            real_prob = round(1.0 - fake_prob, 6)
            indicators.append({
                "type": "MULTI_FACE_MANIPULATION_SIGNAL",
                "severity": "HIGH" if max_face_fake >= 0.85 else "MEDIUM",
                "description": (
                    f"Localized small/secondary face region scored elevated manipulation probability ({max_face_fake:.3f}) "
                    "compared to full-frame classification."
                ),
                "metadata": {"per_face_predictions": per_face_predictions},
            })
    peak_vram_mb = primary["peak_vram_mb"]
    cuda_fallback_used = bool(primary["cuda_fallback"])

    detector_signals: dict[str, Any] = {
        primary["modality_key"]: {
            "model_name": spec.model_name,
            "model_version": spec.model_version,
            "license": spec.license_name,
            "fake_probability": fake_prob,
            "real_probability": real_prob,
            "device": device,
        }
    }

    if secondary is not None:
        sec_spec: ModelSpec = secondary["spec"]
        sec_fake = float(secondary["fake_probability"])
        sec_real = float(secondary["real_probability"])
        if secondary["peak_vram_mb"] is not None:
            peak_vram_mb = max(float(peak_vram_mb or 0.0), float(secondary["peak_vram_mb"]))
        cuda_fallback_used = cuda_fallback_used or bool(secondary["cuda_fallback"])
        detector_signals[secondary["modality_key"]] = {
            "model_name": sec_spec.model_name,
            "model_version": sec_spec.model_version,
            "license": sec_spec.license_name,
            "fake_probability": sec_fake,
            "real_probability": sec_real,
            "device": secondary["device_label"],
        }

        disagree_high_low = (fake_prob >= 0.65 and sec_fake <= 0.35) or (sec_fake >= 0.65 and fake_prob <= 0.35)
        if disagree_high_low:
            uncertainty_reasons.append(
                f"Face deepfake classifier (p_fake={fake_prob:.3f}) and general AI-image classifier "
                f"(p_ai={sec_fake:.3f}) strongly disagree; classification flagged UNCERTAIN for human review."
            )
            indicators.append({
                "type": "MODEL_DISAGREEMENT",
                "severity": "MEDIUM",
                "description": (
                    f"{spec.model_name} predicted fake_prob={fake_prob:.3f}, while general detector "
                    f"{sec_spec.model_name} predicted ai_prob={sec_fake:.3f}."
                ),
                "metadata": detector_signals,
            })
        else:
            fake_prob = round(0.5 * (fake_prob + sec_fake), 6)
            real_prob = round(1.0 - fake_prob, 6)

    if len(face_boxes) == 0:
        indicators.append({
            "type": "NO_FACE_DETECTED",
            "severity": "INFO",
            "description": (
                "No frontal or profile human face localized; evaluation relies on broader visual patterns "
                "where general AI-synthesis detectors and face-deepfake detectors may diverge."
            ),
            "metadata": {"face_count": 0, "max_face_area_ratio": 0.0},
        })
        if secondary is None and 0.25 <= fake_prob <= 0.75:
            uncertainty_reasons.append(
                "No human face detected and face-deepfake confidence is moderate."
            )
    else:
        indicators.append({
            "type": "FACE_LOCALIZATION",
            "severity": "INFO",
            "description": f"Localized {len(face_boxes)} face region(s) (largest area ratio {max_face_area_ratio:.2%}).",
            "metadata": {"face_count": len(face_boxes), "max_face_area_ratio": max_face_area_ratio, "boxes": face_boxes[:5]},
        })

    if fake_prob >= 0.65:
        indicators.append({
            "type": "VISUAL_SYNTHESIS_SIGNAL",
            "severity": "HIGH" if fake_prob >= 0.8 else "MEDIUM",
            "description": f"Classifier ensemble assigned elevated synthetic/manipulation probability ({fake_prob:.3f}).",
            "metadata": {"fake_probability": fake_prob},
        })

    for obs in forensics.get("observations", []):
        if obs.get("code") == "AI_GENERATOR_METADATA_TAG":
            indicators.append({
                "type": "FORENSIC_AI_METADATA_TAG",
                "severity": "HIGH",
                "description": obs.get("message", "AI generator marker found in embedded image metadata."),
                "metadata": obs,
            })

    prediction, uncertainty_status, confidence, reasons = _decide_verdict(
        fake_prob, real_prob, uncertainty_reasons
    )

    shannon_entropy = _binary_shannon_entropy(fake_prob)
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
    return {
        "status": "COMPLETED",
        "input_modality": "IMAGE",
        "detector_profile": profile,
        "supported_scope": spec.supported_scope if secondary is None else f"{spec.supported_scope} + {secondary['spec'].supported_scope}",
        "model_name": spec.model_name,
        "model_version": spec.model_version,
        "model_license": spec.license_name,
        "model_checksum_sha256": checksum,
        "device_used": device,
        "cuda_fallback_used": cuda_fallback_used,
        "gpu_peak_vram_mb": peak_vram_mb,
        "prediction": prediction,
        "confidence": confidence,
        "calibration_applied": temperature != 1.0,
        "temperature": temperature,
        "shannon_entropy": shannon_entropy,
        "fake_probability": fake_prob,
        "real_probability": real_prob,
        "uncertainty_status": uncertainty_status,
        "uncertainty_reasons": reasons,
        "face_count": len(face_boxes),
        "max_face_area_ratio": max_face_area_ratio,
        "face_boxes": face_boxes[:10],
        "per_face_predictions": per_face_predictions,
        "detector_signals": detector_signals,
        "indicators": indicators,
        "forensics": forensics,
        "known_limitations": list(spec.known_limitations),
        "disclaimer": "AI analysis is probabilistic and reflects visual patterns learned by the model. It cannot prove authenticity with 100% certainty.",
        "processing_time_ms": elapsed_ms,
    }


def _sample_video_clips(
    file_path: Path,
    num_frames: int = 16,
    max_clips: int = 3,
    cancel_event: threading.Event | None = None,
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
                _check_cancelled(cancel_event)
                ret, frame = cap.read()
                if not ret:
                    break
                frames_all.append((idx, cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)))
                idx += 1
            if not frames_all:
                return [], {"error": "Video stream yielded zero decodable frames"}
            total_frames = len(frames_all)
            indices = np.linspace(0, total_frames - 1, num_frames, dtype=int)
            seq_frames = [frames_all[int(i)][1] for i in indices]
            faces_seen = sum(1 for fr in seq_frames[::4] if _detect_faces_rgb(fr))
            return [{
                "clip_index": 0,
                "start_sec": 0.0,
                "end_sec": round(total_frames / fps, 3),
                "frame_timestamps": [round(int(i) / fps, 3) for i in indices],
                "frames": seq_frames,
                "sampled_faces_hits": faces_seen,
                "sampled_face_checks": len(seq_frames[::4]),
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

        windows_spec: list[tuple[int, int, int, np.ndarray]] = []
        for c_idx, (start_f, end_f) in enumerate(windows):
            frame_indices = np.linspace(start_f, end_f, num_frames, dtype=int)
            windows_spec.append((c_idx, start_f, end_f, frame_indices))

        all_target_indices = sorted({int(fi) for _, _, _, f_idxs in windows_spec for fi in f_idxs})
        max_target_idx = max(all_target_indices) if all_target_indices else -1
        target_set = set(all_target_indices)
        decoded_by_idx: dict[int, np.ndarray] = {}

        # Sequential grab/retrieve decoding is ~7x faster than repeated H.264 cap.set seeks
        seq_idx = 0
        while seq_idx <= max_target_idx:
            _check_cancelled(cancel_event)
            if not cap.grab():
                break
            if seq_idx in target_set:
                ret, frame = cap.retrieve()
                if ret and frame is not None:
                    decoded_by_idx[seq_idx] = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            seq_idx += 1

        clips: list[dict[str, Any]] = []
        for c_idx, start_f, end_f, frame_indices in windows_spec:
            _check_cancelled(cancel_event)
            clip_frames: list[np.ndarray] = []
            frame_timestamps: list[float] = []
            for fi in frame_indices:
                fi_int = int(fi)
                fr_rgb = decoded_by_idx.get(fi_int)
                if fr_rgb is None:
                    if clip_frames:
                        clip_frames.append(clip_frames[-1])
                        frame_timestamps.append(round(fi_int / fps, 3))
                    continue
                clip_frames.append(fr_rgb)
                frame_timestamps.append(round(fi_int / fps, 3))

            if len(clip_frames) < num_frames:
                while len(clip_frames) > 0 and len(clip_frames) < num_frames:
                    clip_frames.append(clip_frames[-1])
                    frame_timestamps.append(frame_timestamps[-1])
            if len(clip_frames) == num_frames:
                face_checks = clip_frames[::4]
                faces_seen = sum(1 for fr in face_checks if _detect_faces_rgb(fr))
                clips.append({
                    "clip_index": c_idx,
                    "start_sec": round(start_f / fps, 3),
                    "end_sec": round(end_f / fps, 3),
                    "frame_timestamps": frame_timestamps,
                    "frames": clip_frames,
                    "sampled_faces_hits": faces_seen,
                    "sampled_face_checks": len(face_checks),
                })

        if not clips:
            return [], {"error": "Unable to decode video frames"}
        return clips, {"total_frames": total_frames, "fps": fps}
    finally:
        cap.release()


def _align_face_clip_and_keyframes(
    frames: list[np.ndarray],
    timestamps: list[float],
    clip_index: int,
) -> tuple[list[np.ndarray], list[dict[str, Any]], bool]:
    """Track moving subject with smoothed 1.5x padded square face crops for VideoMAE and ViT keyframes."""
    if not frames:
        return frames, [], False

    boxes_per_frame: list[dict[str, int] | None] = []
    hits = 0
    prev_box: dict[str, int] | None = None
    for fr in frames:
        cands = _detect_faces_rgb(fr)
        chosen: dict[str, int] | None = None
        if cands:
            if prev_box is None:
                chosen = cands[0]
            else:
                px = prev_box["x"] + prev_box["width"] / 2.0
                py = prev_box["y"] + prev_box["height"] / 2.0
                chosen = min(
                    cands,
                    key=lambda b: abs((b["x"] + b["width"] / 2.0) - px) + abs((b["y"] + b["height"] / 2.0) - py),
                )
                chosen = {
                    "x": round(0.7 * chosen["x"] + 0.3 * prev_box["x"]),
                    "y": round(0.7 * chosen["y"] + 0.3 * prev_box["y"]),
                    "width": round(0.7 * chosen["width"] + 0.3 * prev_box["width"]),
                    "height": round(0.7 * chosen["height"] + 0.3 * prev_box["height"]),
                }
            hits += 1
            prev_box = chosen
        boxes_per_frame.append(chosen)

    keyframe_crops: list[dict[str, Any]] = []
    if hits < 3:
        resized_fallback = [cv2.resize(f, (224, 224), interpolation=cv2.INTER_AREA) for f in frames]
        return resized_fallback, keyframe_crops, False

    filled: list[dict[str, int] | None] = list(boxes_per_frame)
    last_box: dict[str, int] | None = None
    for idx in range(len(filled)):
        if filled[idx] is not None:
            last_box = filled[idx]
        elif last_box is not None:
            filled[idx] = last_box
    next_box: dict[str, int] | None = None
    for idx in range(len(filled) - 1, -1, -1):
        if filled[idx] is not None:
            next_box = filled[idx]
        elif next_box is not None:
            filled[idx] = next_box

    cropped_tube: list[np.ndarray] = []
    for idx, (fr, box) in enumerate(zip(frames, filled)):
        assert box is not None
        sq_crop = _padded_square_crop(fr, box, expand=1.5)
        if min(sq_crop.shape[:2]) < 24:
            cropped_tube.append(cv2.resize(fr, (224, 224), interpolation=cv2.INTER_AREA))
            continue
        cropped_tube.append(cv2.resize(sq_crop, (224, 224), interpolation=cv2.INTER_AREA))
        if idx % 4 == 0:
            keyframe_crops.append({
                "clip_index": clip_index,
                "frame_offset": idx,
                "timestamp_sec": timestamps[idx] if idx < len(timestamps) else 0.0,
                "face_box": box,
                "crop_pil": Image.fromarray(sq_crop),
            })

    return cropped_tube, keyframe_crops, True


def analyze_video_file(
    file_path: Path,
    claimed_extension: str | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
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

    try:
        forensics = extract_video_forensics(file_path, sig, cancel_event=cancel_event)
    except (TimeoutError, InterruptedError) as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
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

    try:
        clips, decode_meta = _sample_video_clips(file_path, num_frames=16, max_clips=3, cancel_event=cancel_event)
    except TimeoutError as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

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

    segment_results: list[dict[str, Any]] = []
    all_keyframe_crops: list[dict[str, Any]] = []
    aligned_tubes: list[tuple[dict[str, Any], list[np.ndarray], bool]] = []
    total_face_hits = 0
    total_face_checks = 0

    for clip in clips:
        total_face_hits += clip["sampled_faces_hits"]
        total_face_checks += clip["sampled_face_checks"]
        tube, crops, is_face_cropped = _align_face_clip_and_keyframes(
            clip["frames"], clip.get("frame_timestamps", []), clip["clip_index"]
        )
        aligned_tubes.append((clip, tube, is_face_cropped))
        all_keyframe_crops.extend(crops)

    peak_vram_mb: float | None = None
    cuda_fallback_used = False

    try:
        with model_manager.use_model("VIDEO") as lease:
            spec = lease.spec
            checksum = lease.checksum
            num_required = int(getattr(lease.model.config, "num_frames", 16))
            for clip, tube, is_face_cropped in aligned_tubes:
                _check_cancelled(cancel_event)
                frames = tube[:num_required]

                def _build_vid_inputs(frs: list[np.ndarray] = frames) -> dict[str, Any]:
                    return dict(lease.processor(images=frs, return_tensors="pt"))

                probs, _ = _run_classifier_with_fallback(lease, _build_vid_inputs)
                f_prob, r_prob = _map_probabilities(probs, lease.model.config.id2label, spec)
                segment_results.append({
                    "segment_index": clip["clip_index"],
                    "start_sec": clip["start_sec"],
                    "end_sec": clip["end_sec"],
                    "face_cropped": is_face_cropped,
                    "temporal_fake_probability": f_prob,
                    "fake_probability": f_prob,
                    "real_probability": r_prob,
                    "face_presence_ratio": round(clip["sampled_faces_hits"] / max(1, clip["sampled_face_checks"]), 3),
                })
            peak_vram_mb = lease.capture_peak_vram_mb()
            cuda_fallback_used = lease.cuda_fallback
            device = f"{lease.device} (cuda-fallback)" if lease.cuda_fallback else lease.device

        # Phase B: Sequential frame-level facial classification (never holds 2 heavy models simultaneously)
        frame_predictions: list[dict[str, Any]] = []
        spatial_model_name: str | None = None
        if all_keyframe_crops:
            with model_manager.use_model("IMAGE") as img_lease:
                spatial_model_name = img_lease.spec.model_name
                for item in all_keyframe_crops:
                    _check_cancelled(cancel_event)
                    crop_pil: Image.Image = item["crop_pil"]

                    def _build_crop_inputs(c: Image.Image = crop_pil) -> dict[str, Any]:
                        return dict(img_lease.processor(images=c, return_tensors="pt"))

                    probs, _ = _run_classifier_with_fallback(img_lease, _build_crop_inputs)
                    kf_fake, kf_real = _map_probabilities(probs, img_lease.model.config.id2label, img_lease.spec)
                    frame_predictions.append({
                        "clip_index": item["clip_index"],
                        "frame_offset": item["frame_offset"],
                        "timestamp_sec": item["timestamp_sec"],
                        "face_box": item["face_box"],
                        "fake_probability": kf_fake,
                        "real_probability": kf_real,
                    })
                img_peak = img_lease.capture_peak_vram_mb()
                if img_peak is not None:
                    peak_vram_mb = max(float(peak_vram_mb or 0.0), float(img_peak))
                cuda_fallback_used = cuda_fallback_used or img_lease.cuda_fallback
    except ModelLoadError as exc:
        return {
            "status": "FAILED",
            "error_code": "MODEL_UNAVAILABLE",
            "error": str(exc),
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
    except TimeoutError as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "VIDEO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    # Attach per-segment spatial mean cleanly alongside temporal score (0.55 temporal / 0.45 spatial)
    for seg in segment_results:
        seg_frames = [fp["fake_probability"] for fp in frame_predictions if fp["clip_index"] == seg["segment_index"]]
        if seg_frames:
            seg["spatial_fake_probability"] = round(float(np.mean(seg_frames)), 6)
            seg["fake_probability"] = round(
                0.55 * float(seg["temporal_fake_probability"]) + 0.45 * float(seg["spatial_fake_probability"]),
                6,
            )
            seg["real_probability"] = round(1.0 - float(seg["fake_probability"]), 6)

    temporal_fake_scores = [s["temporal_fake_probability"] for s in segment_results]
    temporal_avg_fake = round(float(np.mean(temporal_fake_scores)), 6)
    spatial_avg_fake = (
        round(float(np.mean([fp["fake_probability"] for fp in frame_predictions])), 6)
        if frame_predictions
        else None
    )
    avg_fake = (
        round(0.55 * temporal_avg_fake + 0.45 * spatial_avg_fake, 6)
        if spatial_avg_fake is not None
        else temporal_avg_fake
    )
    avg_real = round(1.0 - avg_fake, 6)
    fake_scores = [s["fake_probability"] for s in segment_results]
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
            "description": "No frontal or profile faces localized across sampled frames.",
            "metadata": {"face_presence_ratio": 0.0},
        })
    else:
        indicators.append({
            "type": "FACE_TRACK_COVERAGE",
            "severity": "INFO",
            "description": (
                f"Localized faces in {total_face_hits}/{total_face_checks} sampled keyframes "
                f"({len(frame_predictions)} facial crops analyzed)."
            ),
            "metadata": {"face_presence_ratio": face_ratio, "frame_crops_analyzed": len(frame_predictions)},
        })

    if float(forensics.get("duration_sec") or 0.0) < 0.5 or decode_meta.get("total_frames", 0) < 8:
        uncertainty_reasons.append("Video clip is shorter than 0.5s / 8 frames; insufficient temporal evidence.")

    if score_std > 0.22:
        uncertainty_reasons.append(
            f"High inter-segment temporal variance (std={score_std:.3f}) across timestamps; single-segment anomalies do not prove entire video manipulation."
        )

    if spatial_avg_fake is not None and abs(temporal_avg_fake - spatial_avg_fake) >= 0.45:
        uncertainty_reasons.append(
            f"Temporal clip detector (VideoMAE={temporal_avg_fake:.3f}) and spatial keyframe face detector "
            f"(ViT={spatial_avg_fake:.3f}) diverge strongly; flagged UNCERTAIN for investigator review."
        )
        indicators.append({
            "type": "TEMPORAL_SPATIAL_DISAGREEMENT",
            "severity": "MEDIUM",
            "description": (
                f"Temporal VideoMAE={temporal_avg_fake:.3f} vs Frame Face ViT={spatial_avg_fake:.3f}."
            ),
            "metadata": {
                "temporal_fake_probability": temporal_avg_fake,
                "spatial_fake_probability": spatial_avg_fake,
            },
        })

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
        "supported_scope": spec.supported_scope,
        "model_name": spec.model_name,
        "model_version": spec.model_version,
        "model_license": spec.license_name,
        "model_checksum_sha256": checksum,
        "spatial_frame_model": spatial_model_name,
        "device_used": device,
        "cuda_fallback_used": cuda_fallback_used,
        "gpu_peak_vram_mb": peak_vram_mb,
        "prediction": prediction,
        "confidence": confidence,
        "shannon_entropy": _binary_shannon_entropy(avg_fake),
        "fake_probability": avg_fake,
        "real_probability": avg_real,
        "temporal_fake_probability": temporal_avg_fake,
        "spatial_fake_probability": spatial_avg_fake,
        "uncertainty_status": uncertainty_status,
        "uncertainty_reasons": reasons,
        "temporal_segments": segment_results,
        "frame_predictions": frame_predictions[:24],
        "temporal_score_std": score_std,
        "face_presence_ratio": face_ratio,
        "frames_analyzed": len(segment_results) * num_required,
        "indicators": indicators,
        "forensics": forensics,
        "known_limitations": list(spec.known_limitations),
        "disclaimer": "Video analysis aggregates multiple temporal segments and keyframe face crops. Analyzing sampled frames cannot prove an entire video is authentic.",
        "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
    }


def _load_audio_16k_mono(
    file_path: Path,
    cancel_event: threading.Event | None = None,
    max_duration_sec: int = 180,
) -> tuple[np.ndarray, int]:
    """Decode audio reliably using soundfile/librosa, falling back to ffmpeg temp WAV for MP3/M4A."""
    _check_cancelled(cancel_event)
    try:
        info = sf.info(str(file_path))
        frames_limit = int(info.samplerate * max_duration_sec) if info.samplerate > 0 else -1
        y, sr = sf.read(str(file_path), frames=frames_limit, dtype="float32", always_2d=False)
        _check_cancelled(cancel_event)
        if isinstance(y, np.ndarray) and y.ndim > 1:
            y = np.mean(y, axis=1)
        if sr != 16000:
            y = librosa.resample(y, orig_sr=sr, target_sr=16000)
            sr = 16000
        return y.astype(np.float32), sr
    except (RuntimeError, OSError, ValueError):
        _check_cancelled(cancel_event)
        settings = get_settings()
        temp_dir = Path(settings.temp_processing_dir)
        temp_dir.mkdir(parents=True, exist_ok=True)
        ffmpeg_bin = settings.ffmpeg_path if Path(settings.ffmpeg_path).exists() else "ffmpeg"
        with tempfile.NamedTemporaryFile(suffix=".wav", dir=str(temp_dir), delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-t",
                    str(max_duration_sec),
                    "-i",
                    str(file_path),
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-f",
                    "wav",
                    str(tmp_path),
                ],
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
            _check_cancelled(cancel_event)
            if proc.returncode != 0:
                raise RuntimeError("ffmpeg audio transcode failed")
            y, sr = sf.read(str(tmp_path), dtype="float32", always_2d=False)
            if y.ndim > 1:
                y = np.mean(y, axis=1)
            return y.astype(np.float32), int(sr)
        finally:
            tmp_path.unlink(missing_ok=True)


def analyze_audio_file(
    file_path: Path,
    claimed_extension: str | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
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

    try:
        forensics = extract_audio_forensics(file_path, sig, cancel_event=cancel_event)
    except (TimeoutError, InterruptedError) as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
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
        _check_cancelled(cancel_event)
        y, sr = _load_audio_16k_mono(file_path, cancel_event=cancel_event)
    except TimeoutError as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
    except (RuntimeError, OSError, ValueError) as exc:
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

    # Active speech energy ratio, envelope modulation & spectral characteristics
    active_intervals = librosa.effects.split(y, top_db=30) if peak > 1e-5 else np.empty((0, 2), dtype=int)
    active_samples = int(sum(end - start for start, end in active_intervals))
    active_sec = active_samples / float(sr) if sr > 0 else 0.0
    silence_ratio = round(1.0 - (active_samples / max(1, len(y))), 4)

    spec_flatness = float(np.mean(librosa.feature.spectral_flatness(y=y))) if len(y) >= 512 and peak > 1e-5 else 1.0
    zcr = float(np.mean(librosa.feature.zero_crossing_rate(y=y))) if len(y) >= 512 else 0.0
    if len(y) >= 800 and peak > 1e-5:
        frame_rms = librosa.feature.rms(y=y, frame_length=800, hop_length=320)[0]
        env_cv = float(np.std(frame_rms) / max(float(np.mean(frame_rms)), 1e-6))
        centroid_std = float(np.std(librosa.feature.spectral_centroid(y=y, sr=sr)[0]))
    else:
        env_cv = 0.0
        centroid_std = 0.0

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
        "envelope_modulation_cv": round(env_cv, 4),
        "spectral_centroid_std_hz": round(centroid_std, 2),
    }

    # Strictly guard against classifying silence, noise, stationary tones/music, or ultra-short clips as Real/Fake!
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
    if peak >= 0.008 and active_sec >= 0.5 and env_cv < 0.12 and centroid_std < 80.0:
        guard_reasons.append(
            f"Low syllabic envelope modulation (cv={env_cv:.3f}) and formant stability (centroid_std={centroid_std:.1f} Hz) indicate a stationary tone or non-speech signal."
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
        audio_spec = MODEL_SPECS["AUDIO"]
        return {
            "status": "COMPLETED",
            "input_modality": "AUDIO",
            "supported_scope": audio_spec.supported_scope,
            "model_name": audio_spec.model_name,
            "model_version": audio_spec.model_version,
            "model_license": audio_spec.license_name,
            "device_used": "cpu",
            "cuda_fallback_used": False,
            "gpu_peak_vram_mb": None,
            "prediction": "UNCERTAIN",
            "confidence": 0.5,
            "shannon_entropy": 1.0,
            "fake_probability": 0.5,
            "real_probability": 0.5,
            "uncertainty_status": "UNSUPPORTED" if active_sec < 0.3 else "UNCERTAIN",
            "uncertainty_reasons": guard_reasons,
            "signal_metrics": signal_metrics,
            "indicators": indicators,
            "forensics": forensics,
            "known_limitations": list(audio_spec.known_limitations),
            "disclaimer": "Silence, broadband noise, stationary tones/music, and ultra-short signals are never classified as confidently real or AI-generated.",
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    # Trim leading/trailing dead air before acoustic deepfake inference while preserving timeline offsets
    y_trimmed, trim_bounds = librosa.effects.trim(y, top_db=30)
    use_trimmed = len(y_trimmed) >= int(0.5 * sr)
    y_eval = y_trimmed if use_trimmed else y
    trim_start_sample = int(trim_bounds[0]) if use_trimmed else 0
    trim_start_sec = round(trim_start_sample / float(sr), 3)
    leading_silence_sec = round(int(trim_bounds[0]) / float(sr), 3)
    trailing_silence_sec = round(max(0.0, (len(y) - int(trim_bounds[1])) / float(sr)), 3)
    signal_metrics["leading_silence_sec"] = leading_silence_sec
    signal_metrics["trailing_silence_sec"] = trailing_silence_sec
    signal_metrics["trimmed_duration_sec"] = round(len(y_eval) / float(sr), 3)

    # Normalize amplitude cleanly without distorting dynamic envelope
    eval_peak = float(np.max(np.abs(y_eval))) if len(y_eval) > 0 else peak
    y_norm = (y_eval / max(eval_peak, 1e-6)) * 0.9 if eval_peak > 0 else y_eval

    # Uniformly span active speech with adaptive windows up to 8 chunks of 5s each
    win_samples = sr * 5
    max_windows = min(8, max(2, math.ceil(len(y_norm) / max(1, win_samples))))
    windows: list[tuple[float, float, np.ndarray]] = []
    if len(y_norm) <= win_samples:
        windows.append((trim_start_sec, round(trim_start_sec + len(y_norm) / sr, 3), y_norm))
    else:
        max_start = max(1, len(y_norm) - win_samples)
        starts = np.linspace(0, max_start, max_windows, dtype=int)
        seen_starts: set[int] = set()
        for start in starts:
            s_idx = int(start)
            if s_idx in seen_starts:
                continue
            seen_starts.add(s_idx)
            chunk = y_norm[s_idx : s_idx + win_samples]
            if len(chunk) >= sr:
                windows.append((
                    round(trim_start_sec + s_idx / sr, 3),
                    round(trim_start_sec + (s_idx + len(chunk)) / sr, 3),
                    chunk,
                ))

    window_results: list[dict[str, Any]] = []
    try:
        with model_manager.use_model("AUDIO") as lease:
            spec = lease.spec
            checksum = lease.checksum
            for start_s, end_s, chunk in windows:
                _check_cancelled(cancel_event)

                def _build_aud_inputs(ch: np.ndarray = chunk) -> dict[str, Any]:
                    return dict(lease.processor(ch, sampling_rate=16000, return_tensors="pt", padding=True))

                probs, _ = _run_classifier_with_fallback(lease, _build_aud_inputs)
                f_prob, r_prob = _map_probabilities(probs, lease.model.config.id2label, spec)
                window_results.append({
                    "start_sec": start_s,
                    "end_sec": end_s,
                    "fake_probability": f_prob,
                    "real_probability": r_prob,
                })
            peak_vram_mb = lease.capture_peak_vram_mb()
            cuda_fallback_used = lease.cuda_fallback
            device = f"{lease.device} (cuda-fallback)" if lease.cuda_fallback else lease.device
    except ModelLoadError as exc:
        return {
            "status": "FAILED",
            "error_code": "MODEL_UNAVAILABLE",
            "error": str(exc),
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }
    except TimeoutError as exc:
        return {
            "status": "FAILED",
            "error_code": "INFERENCE_TIMEOUT",
            "error": str(exc),
            "input_modality": "AUDIO",
            "prediction": "UNSUPPORTED",
            "uncertainty_status": "UNSUPPORTED",
            "forensics": forensics,
            "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
        }

    window_fakes = [w["fake_probability"] for w in window_results]
    avg_fake = round(float(np.mean(window_fakes)), 6)
    avg_real = round(1.0 - avg_fake, 6)
    window_score_std = round(float(np.std(window_fakes)), 4) if len(window_fakes) > 1 else 0.0
    uncertainty_reasons: list[str] = []

    if forensics.get("sample_rate") and forensics["sample_rate"] < 12000:
        uncertainty_reasons.append(
            f"Source sample rate ({forensics['sample_rate']} Hz) is low-bandwidth, reducing high-frequency spoofing artifact visibility."
        )

    if window_score_std > 0.25:
        uncertainty_reasons.append(
            f"High acoustic variance across time windows (std={window_score_std:.3f}); partial splicing or noisy segments prevent uniform whole-clip certainty."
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
        "supported_scope": spec.supported_scope,
        "model_name": spec.model_name,
        "model_version": spec.model_version,
        "model_license": spec.license_name,
        "model_checksum_sha256": checksum,
        "device_used": device,
        "cuda_fallback_used": cuda_fallback_used,
        "gpu_peak_vram_mb": peak_vram_mb,
        "prediction": prediction,
        "confidence": confidence,
        "shannon_entropy": _binary_shannon_entropy(avg_fake),
        "fake_probability": avg_fake,
        "real_probability": avg_real,
        "uncertainty_status": uncertainty_status,
        "uncertainty_reasons": reasons,
        "signal_metrics": signal_metrics,
        "window_results": window_results,
        "window_score_std": window_score_std,
        "indicators": indicators,
        "forensics": forensics,
        "known_limitations": list(spec.known_limitations),
        "disclaimer": "Audio classification reflects acoustic patterns learned on 16 kHz speech datasets and cannot prove recording authenticity.",
        "processing_time_ms": round((time.perf_counter() - t0) * 1000, 2),
    }
