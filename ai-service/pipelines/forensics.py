from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import exifread
import numpy as np
from PIL import Image, UnidentifiedImageError

from app.config import get_settings


AI_SOFTWARE_MARKERS = (
    "stable diffusion",
    "automatic1111",
    "comfyui",
    "midjourney",
    "dall-e",
    "dalle",
    "firefly",
    "novelai",
    "invokeai",
    "flux",
    "elevenlabs",
    "bark",
    "xtts",
    "coqui",
)

EDITING_SOFTWARE_MARKERS = (
    "photoshop",
    "gimp",
    "lightroom",
    "premiere",
    "after effects",
    "davinci",
    "capcut",
    "audacity",
    "lavf",
)


@dataclass
class SignatureCheckResult:
    valid: bool
    detected_mime: str
    expected_modality: str | None
    extension_mismatch: bool
    reason: str | None = None


def inspect_magic_bytes(file_path: Path, claimed_extension: str | None = None) -> SignatureCheckResult:
    """Validate file content via magic headers instead of trusting filename extensions."""
    if not file_path.exists() or not file_path.is_file():
        return SignatureCheckResult(False, "application/octet-stream", None, False, "File does not exist")

    size = file_path.stat().st_size
    if size < 12:
        return SignatureCheckResult(False, "application/octet-stream", None, False, "File too small to be valid media")

    with file_path.open("rb") as f:
        header = f.read(64)

    ext = (claimed_extension or file_path.suffix).lower().lstrip(".")

    # JPEG: FF D8 FF
    if header.startswith(b"\xff\xd8\xff"):
        mismatch = ext not in ("", "jpg", "jpeg", "jfif")
        return SignatureCheckResult(True, "image/jpeg", "IMAGE", mismatch)

    # PNG: 89 50 4E 47 0D 0A 1A 0A
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        mismatch = ext not in ("", "png")
        return SignatureCheckResult(True, "image/png", "IMAGE", mismatch)

    # WEBP: RIFF....WEBP
    if header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        mismatch = ext not in ("", "webp")
        return SignatureCheckResult(True, "image/webp", "IMAGE", mismatch)

    # WAV: RIFF....WAVE
    if header[:4] == b"RIFF" and header[8:12] == b"WAVE":
        mismatch = ext not in ("", "wav", "wave")
        return SignatureCheckResult(True, "audio/wav", "AUDIO", mismatch)

    # FLAC: fLaC
    if header.startswith(b"fLaC"):
        mismatch = ext not in ("", "flac")
        return SignatureCheckResult(True, "audio/flac", "AUDIO", mismatch)

    # MP3: ID3 or MPEG sync frame (FF FB / FF F3 / FF F2 / FF FA)
    if header.startswith(b"ID3") or (len(header) >= 2 and header[0] == 0xFF and (header[1] & 0xE0) == 0xE0):
        mismatch = ext not in ("", "mp3")
        return SignatureCheckResult(True, "audio/mpeg", "AUDIO", mismatch)

    # MP4 / MOV: ISO Base Media File Format ('ftyp' at byte 4)
    if len(header) >= 12 and header[4:8] == b"ftyp":
        brand = header[8:12]
        if brand == b"qt  ":
            mismatch = ext not in ("", "mov", "qt")
            return SignatureCheckResult(True, "video/quicktime", "VIDEO", mismatch)
        mismatch = ext not in ("", "mp4", "m4v", "mov")
        return SignatureCheckResult(True, "video/mp4", "VIDEO", mismatch)

    # MOV sometimes starts with 'moov', 'wide', 'free', 'mdat'
    if len(header) >= 8 and header[4:8] in (b"moov", b"wide", b"free", b"mdat"):
        mismatch = ext not in ("", "mov", "mp4")
        return SignatureCheckResult(True, "video/quicktime", "VIDEO", mismatch)

    return SignatureCheckResult(
        False,
        "application/octet-stream",
        None,
        False,
        f"Unrecognized or unsupported file signature (first bytes: {header[:8].hex()})",
    )


def run_ffprobe(file_path: Path) -> dict[str, Any]:
    settings = get_settings()
    ffprobe_bin = settings.ffprobe_path if Path(settings.ffprobe_path).exists() else "ffprobe"
    cmd = [
        ffprobe_bin,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(file_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=False)
        if proc.returncode != 0 or not proc.stdout.strip():
            return {"error": proc.stderr.strip() or "ffprobe failed to parse media"}
        return json.loads(proc.stdout)
    except Exception as exc:
        return {"error": str(exc)}


def _safe_str(val: Any, max_len: int = 200) -> str:
    s = str(val).replace("\x00", "").strip()
    return s[:max_len]


def extract_image_forensics(file_path: Path, sig: SignatureCheckResult) -> dict[str, Any]:
    stat = file_path.stat()
    observations: list[dict[str, Any]] = []
    exif_summary: dict[str, Any] = {}
    png_text: dict[str, str] = {}
    width = height = 0
    color_mode = ""
    img_format = ""

    if sig.extension_mismatch:
        observations.append({
            "code": "EXTENSION_MIME_MISMATCH",
            "severity": "MEDIUM",
            "message": f"File content signature ({sig.detected_mime}) differs from claimed extension ({file_path.suffix}).",
        })

    try:
        with Image.open(file_path) as img:
            img.verify()
        with Image.open(file_path) as img:
            width, height = img.size
            color_mode = img.mode
            img_format = img.format or ""
            if hasattr(img, "info") and isinstance(img.info, dict):
                for k, v in img.info.items():
                    if k.lower() in ("parameters", "prompt", "workflow", "software", "comment", "description"):
                        png_text[str(k)] = _safe_str(v, 300)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        return {
            "valid": False,
            "error": f"Corrupted or unreadable image: {exc}",
            "file_name": file_path.name,
            "mime_type": sig.detected_mime,
            "file_size": stat.st_size,
            "observations": observations,
        }

    with file_path.open("rb") as f:
        tags = exifread.process_file(f, details=False)
        interesting = (
            "Image Make",
            "Image Model",
            "Image Software",
            "Image DateTime",
            "EXIF DateTimeOriginal",
            "EXIF DateTimeDigitized",
            "EXIF LensModel",
            "EXIF ExposureTime",
            "EXIF FNumber",
            "EXIF ISOSpeedRatings",
        )
        for key in interesting:
            if key in tags:
                exif_summary[key] = _safe_str(tags[key])
        has_gps = any(k.startswith("GPS ") for k in tags.keys())
        exif_summary["has_gps_tags"] = has_gps

    # Consistency & generator checks (strictly factual, never over-claiming)
    combined_software = " ".join(
        [exif_summary.get("Image Software", ""), *png_text.values()]
    ).lower()

    for marker in AI_SOFTWARE_MARKERS:
        if marker in combined_software:
            observations.append({
                "code": "AI_GENERATOR_METADATA_TAG",
                "severity": "HIGH",
                "message": f"Metadata contains AI-generation tool marker ('{marker}').",
            })
            break

    for marker in EDITING_SOFTWARE_MARKERS:
        if marker in combined_software:
            observations.append({
                "code": "EDITING_SOFTWARE_METADATA",
                "severity": "LOW",
                "message": f"Metadata references post-processing software ('{marker}').",
            })
            break

    if not exif_summary.get("Image Make") and not exif_summary.get("Image Model"):
        observations.append({
            "code": "NO_CAMERA_EXIF",
            "severity": "INFO",
            "message": "No camera make/model EXIF tags present; common in web-recompressed, social-media, screenshots, and synthetic images.",
        })

    dt_orig = exif_summary.get("EXIF DateTimeOriginal")
    dt_mod = exif_summary.get("Image DateTime")
    if dt_orig and dt_mod and dt_orig > dt_mod:
        observations.append({
            "code": "EXIF_TIMESTAMP_INVERSION",
            "severity": "MEDIUM",
            "message": f"EXIF DateTimeOriginal ({dt_orig}) is later than Image DateTime ({dt_mod}).",
        })

    if width < 64 or height < 64:
        observations.append({
            "code": "VERY_LOW_RESOLUTION",
            "severity": "MEDIUM",
            "message": f"Image resolution ({width}x{height}) is very small; ViT resizing introduces interpolation artifacts.",
        })

    return {
        "valid": True,
        "file_name": file_path.name,
        "mime_type": sig.detected_mime,
        "file_size": stat.st_size,
        "width": width,
        "height": height,
        "color_mode": color_mode,
        "format": img_format,
        "camera_make": exif_summary.get("Image Make"),
        "camera_model": exif_summary.get("Image Model"),
        "software": exif_summary.get("Image Software"),
        "created_at_exif": dt_orig,
        "modified_at_exif": dt_mod,
        "exif": exif_summary,
        "embedded_text_keys": list(png_text.keys()),
        "observations": observations,
    }


def _parse_fps(rate_str: str | None) -> float | None:
    if not rate_str or "/" not in rate_str:
        try:
            return float(rate_str) if rate_str else None
        except ValueError:
            return None
    num, den = rate_str.split("/", 1)
    try:
        n, d = float(num), float(den)
        return round(n / d, 3) if d > 0 else None
    except ValueError:
        return None


def extract_video_forensics(file_path: Path, sig: SignatureCheckResult) -> dict[str, Any]:
    stat = file_path.stat()
    observations: list[dict[str, Any]] = []
    if sig.extension_mismatch:
        observations.append({
            "code": "EXTENSION_MIME_MISMATCH",
            "severity": "MEDIUM",
            "message": f"File signature ({sig.detected_mime}) differs from extension ({file_path.suffix}).",
        })

    probe = run_ffprobe(file_path)
    if "error" in probe:
        return {
            "valid": False,
            "error": f"Failed to probe video stream: {probe['error']}",
            "file_name": file_path.name,
            "mime_type": sig.detected_mime,
            "file_size": stat.st_size,
            "observations": observations,
        }

    streams = probe.get("streams", [])
    fmt = probe.get("format", {})
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    if not v_stream:
        return {
            "valid": False,
            "error": "Container contains no video stream",
            "file_name": file_path.name,
            "mime_type": sig.detected_mime,
            "file_size": stat.st_size,
            "observations": observations,
        }

    duration = float(fmt.get("duration") or v_stream.get("duration") or 0.0)
    width = int(v_stream.get("width") or 0)
    height = int(v_stream.get("height") or 0)
    fps = _parse_fps(v_stream.get("avg_frame_rate") or v_stream.get("r_frame_rate"))
    v_codec = v_stream.get("codec_name")
    tags = fmt.get("tags", {}) or {}
    encoder = tags.get("encoder") or v_stream.get("tags", {}).get("encoder")

    if encoder and any(m in encoder.lower() for m in EDITING_SOFTWARE_MARKERS):
        observations.append({
            "code": "TRANSCODED_OR_EDITED_CONTAINER",
            "severity": "INFO",
            "message": f"Container encoder tag indicates transcoding or editing software ({_safe_str(encoder)}).",
        })

    if duration <= 0.3:
        observations.append({
            "code": "SHORT_VIDEO_DURATION",
            "severity": "MEDIUM",
            "message": f"Video duration ({duration:.2f}s) limits temporal deepfake modeling.",
        })

    if not a_stream:
        observations.append({
            "code": "NO_AUDIO_TRACK",
            "severity": "INFO",
            "message": "Video contains no audio track; audio-visual synchronization cannot be assessed.",
        })

    return {
        "valid": True,
        "file_name": file_path.name,
        "mime_type": sig.detected_mime,
        "file_size": stat.st_size,
        "duration_sec": round(duration, 3),
        "width": width,
        "height": height,
        "resolution": f"{width}x{height}" if width and height else None,
        "frame_rate": fps,
        "video_codec": v_codec,
        "audio_codec": a_stream.get("codec_name") if a_stream else None,
        "audio_sample_rate": int(a_stream.get("sample_rate")) if a_stream and a_stream.get("sample_rate") else None,
        "bit_rate": int(fmt.get("bit_rate")) if fmt.get("bit_rate") else None,
        "creation_time": tags.get("creation_time"),
        "encoder": _safe_str(encoder) if encoder else None,
        "observations": observations,
    }


def extract_audio_forensics(file_path: Path, sig: SignatureCheckResult) -> dict[str, Any]:
    stat = file_path.stat()
    observations: list[dict[str, Any]] = []
    if sig.extension_mismatch:
        observations.append({
            "code": "EXTENSION_MIME_MISMATCH",
            "severity": "MEDIUM",
            "message": f"File signature ({sig.detected_mime}) differs from extension ({file_path.suffix}).",
        })

    probe = run_ffprobe(file_path)
    if "error" in probe:
        return {
            "valid": False,
            "error": f"Failed to probe audio stream: {probe['error']}",
            "file_name": file_path.name,
            "mime_type": sig.detected_mime,
            "file_size": stat.st_size,
            "observations": observations,
        }

    streams = probe.get("streams", [])
    fmt = probe.get("format", {})
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not a_stream:
        return {
            "valid": False,
            "error": "File contains no valid audio stream",
            "file_name": file_path.name,
            "mime_type": sig.detected_mime,
            "file_size": stat.st_size,
            "observations": observations,
        }

    duration = float(fmt.get("duration") or a_stream.get("duration") or 0.0)
    sample_rate = int(a_stream.get("sample_rate") or 0)
    channels = int(a_stream.get("channels") or 0)
    codec = a_stream.get("codec_name")
    tags = fmt.get("tags", {}) or {}
    encoder = tags.get("encoder") or tags.get("encoded_by")

    if sample_rate and sample_rate < 16000:
        observations.append({
            "code": "LOW_SAMPLE_RATE",
            "severity": "MEDIUM",
            "message": f"Original sample rate ({sample_rate} Hz) is below the model's native 16,000 Hz target; upsampling may mask high-frequency synthesis artifacts.",
        })

    if encoder and any(m in str(encoder).lower() for m in AI_SOFTWARE_MARKERS):
        observations.append({
            "code": "AI_AUDIO_METADATA_TAG",
            "severity": "HIGH",
            "message": f"Audio container tags mention AI synthesis tool ({_safe_str(encoder)}).",
        })

    return {
        "valid": True,
        "file_name": file_path.name,
        "mime_type": sig.detected_mime,
        "file_size": stat.st_size,
        "duration_sec": round(duration, 3),
        "sample_rate": sample_rate,
        "channels": channels,
        "audio_codec": codec,
        "bit_rate": int(fmt.get("bit_rate")) if fmt.get("bit_rate") else None,
        "encoder": _safe_str(encoder) if encoder else None,
        "creation_time": tags.get("creation_time"),
        "observations": observations,
    }
