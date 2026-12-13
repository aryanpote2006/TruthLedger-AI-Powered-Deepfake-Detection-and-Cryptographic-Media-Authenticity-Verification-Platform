from __future__ import annotations

import json
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.config import get_settings

from pipelines.forensic_audio import run_deep_audio_forensics
from pipelines.forensic_common import (
    compute_sha256_file,
    preserve_evidence_working_copy,
)
from pipelines.forensic_image import (
    AI_SOFTWARE_MARKERS as IMAGE_AI_MARKERS,
)
from pipelines.forensic_image import (
    EDITING_SOFTWARE_MARKERS as IMAGE_EDIT_MARKERS,
)
from pipelines.forensic_image import (
    run_deep_image_forensics,
)
from pipelines.forensic_video import run_deep_video_forensics

AI_SOFTWARE_MARKERS = IMAGE_AI_MARKERS + ("elevenlabs", "bark", "xtts", "coqui")
EDITING_SOFTWARE_MARKERS = IMAGE_EDIT_MARKERS + (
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
    decoder_supported: bool = True
    support_note: str | None = None


def _has_installed_heif_decoder() -> bool:
    try:
        import pillow_heif  # type: ignore[import-not-found]  # noqa: F401

        return True
    except ImportError:
        return False


def inspect_magic_bytes(file_path: Path, claimed_extension: str | None = None) -> SignatureCheckResult:
    """Validate media file content via magic headers rather than trusting filename extensions."""
    if not file_path.exists() or not file_path.is_file():
        return SignatureCheckResult(False, "application/octet-stream", None, False, "File does not exist")

    size = file_path.stat().st_size
    if size < 12:
        return SignatureCheckResult(False, "application/octet-stream", None, False, "File too small to be valid media")

    with file_path.open("rb") as f:
        header = f.read(128)

    ext = (claimed_extension or file_path.suffix).lower().lstrip(".")

    # JPEG: FF D8 FF
    if header.startswith(b"\xff\xd8\xff"):
        return SignatureCheckResult(True, "image/jpeg", "IMAGE", ext not in ("", "jpg", "jpeg", "jfif"))

    # PNG: 89 50 4E 47 0D 0A 1A 0A
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return SignatureCheckResult(True, "image/png", "IMAGE", ext not in ("", "png"))

    # WEBP: RIFF....WEBP
    if header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return SignatureCheckResult(True, "image/webp", "IMAGE", ext not in ("", "webp"))

    # TIFF: II*\x00 or MM\x00*
    if header[:4] in (b"II*\x00", b"MM\x00*"):
        return SignatureCheckResult(True, "image/tiff", "IMAGE", ext not in ("", "tif", "tiff"))

    # BMP: BM + sane Windows/OS2 DIB header size at offset 14
    if header[:2] == b"BM" and len(header) >= 18:
        dib_size = int.from_bytes(header[14:18], "little")
        if dib_size in (12, 40, 52, 56, 108, 124):
            return SignatureCheckResult(True, "image/bmp", "IMAGE", ext not in ("", "bmp"))

    # WAV / AVI via RIFF
    if header[:4] == b"RIFF":
        riff_type = header[8:12]
        if riff_type == b"WAVE":
            return SignatureCheckResult(True, "audio/wav", "AUDIO", ext not in ("", "wav", "wave"))
        if riff_type == b"AVI ":
            return SignatureCheckResult(True, "video/x-msvideo", "VIDEO", ext not in ("", "avi"))

    # FLAC: fLaC
    if header.startswith(b"fLaC"):
        return SignatureCheckResult(True, "audio/flac", "AUDIO", ext not in ("", "flac"))

    # OGG / OPUS: OggS
    if header.startswith(b"OggS"):
        if b"OpusHead" in header:
            return SignatureCheckResult(True, "audio/opus", "AUDIO", ext not in ("", "opus", "ogg"))
        return SignatureCheckResult(True, "audio/ogg", "AUDIO", ext not in ("", "ogg", "oga", "ogx"))

    # AAC ADTS frame sync (layer bits == 00) vs MP3 (ID3 or layer != 00)
    if header.startswith(b"ID3"):
        return SignatureCheckResult(True, "audio/mpeg", "AUDIO", ext not in ("", "mp3"))
    if len(header) >= 2 and header[0] == 0xFF and (header[1] & 0xE0) == 0xE0:
        if (header[1] & 0xF6) == 0xF0:
            return SignatureCheckResult(True, "audio/aac", "AUDIO", ext not in ("", "aac", "adts"))
        if (header[1] & 0x06) != 0:
            return SignatureCheckResult(True, "audio/mpeg", "AUDIO", ext not in ("", "mp3"))

    # EBML (Matroska / WebM): 1A 45 DF A3
    if header.startswith(b"\x1a\x45\xdf\xa3"):
        lower_hdr = header.lower()
        if b"webm" in lower_hdr or ext == "webm":
            return SignatureCheckResult(True, "video/webm", "VIDEO", ext not in ("", "webm"))
        return SignatureCheckResult(True, "video/x-matroska", "VIDEO", ext not in ("", "mkv", "mka"))

    # ISO BMFF ('ftyp' at byte 4): HEIC/HEIF, M4A, MOV, MP4
    if len(header) >= 12 and header[4:8] == b"ftyp":
        brand = header[8:12]
        if brand in (b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"):
            has_heif = _has_installed_heif_decoder()
            return SignatureCheckResult(
                valid=True,
                detected_mime="image/heic",
                expected_modality="IMAGE",
                extension_mismatch=ext not in ("", "heic", "heif"),
                decoder_supported=has_heif,
                support_note=(
                    None
                    if has_heif
                    else "HEIC/HEIF requires pillow-heif decoder which is not installed in the Python environment."
                ),
            )
        if brand in (b"M4A ", b"M4B ", b"M4P ", b"F4A ") or (
            brand in (b"isom", b"mp42") and ext in ("m4a", "mp4a")
        ):
            return SignatureCheckResult(True, "audio/mp4", "AUDIO", ext not in ("", "m4a", "mp4"))
        if brand == b"qt  ":
            return SignatureCheckResult(True, "video/quicktime", "VIDEO", ext not in ("", "mov", "qt"))
        return SignatureCheckResult(True, "video/mp4", "VIDEO", ext not in ("", "mp4", "m4v", "mov"))

    # QuickTime atom fallback
    if len(header) >= 8 and header[4:8] in (b"moov", b"wide", b"free", b"mdat"):
        return SignatureCheckResult(True, "video/quicktime", "VIDEO", ext not in ("", "mov", "mp4"))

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
    except (subprocess.SubprocessError, OSError, json.JSONDecodeError) as exc:
        return {"error": str(exc)}


def compute_sha256_stream(file_path: Path) -> str:
    return compute_sha256_file(file_path)


def extract_image_forensics(
    file_path: Path,
    sig: SignatureCheckResult,
    *,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    with preserve_evidence_working_copy(file_path, cancel_event=cancel_event) as ws:
        return run_deep_image_forensics(
            ws=ws,
            detected_mime=sig.detected_mime,
            extension_mismatch=sig.extension_mismatch,
            claimed_extension=file_path.suffix or None,
            decoder_supported=sig.decoder_supported,
            support_note=sig.support_note,
            cancel_event=cancel_event,
        )


def extract_video_forensics(
    file_path: Path,
    sig: SignatureCheckResult,
    *,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    with preserve_evidence_working_copy(file_path, cancel_event=cancel_event) as ws:
        return run_deep_video_forensics(
            ws=ws,
            detected_mime=sig.detected_mime,
            extension_mismatch=sig.extension_mismatch,
            claimed_extension=file_path.suffix or None,
            cancel_event=cancel_event,
        )


def extract_audio_forensics(
    file_path: Path,
    sig: SignatureCheckResult,
    *,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    with preserve_evidence_working_copy(file_path, cancel_event=cancel_event) as ws:
        return run_deep_audio_forensics(
            ws=ws,
            detected_mime=sig.detected_mime,
            extension_mismatch=sig.extension_mismatch,
            claimed_extension=file_path.suffix or None,
            cancel_event=cancel_event,
        )


def inspect_media_forensics(
    file_path: Path,
    expected_modality: str,
    claimed_extension: str | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    """Unified CPU-only forensic entrypoint returning structured metadata, indicators, timeline/spectrogram, and evidence custody."""
    sig = inspect_magic_bytes(file_path, claimed_extension)
    if not sig.valid or sig.expected_modality != expected_modality.upper():
        return {
            "valid": False,
            "error_code": "INVALID_OR_UNSUPPORTED_MEDIA",
            "error": sig.reason
            or f"Uploaded content ({sig.detected_mime}) does not match expected {expected_modality.upper()} modality",
            "detected_mime": sig.detected_mime,
            "expected_modality": expected_modality.upper(),
        }

    mod = expected_modality.upper()
    if mod == "IMAGE":
        return extract_image_forensics(file_path, sig, cancel_event=cancel_event)
    if mod == "VIDEO":
        return extract_video_forensics(file_path, sig, cancel_event=cancel_event)
    if mod == "AUDIO":
        return extract_audio_forensics(file_path, sig, cancel_event=cancel_event)
    return {
        "valid": False,
        "error_code": "UNSUPPORTED_MODALITY",
        "error": f"Unsupported forensic modality: {expected_modality}",
    }
