from __future__ import annotations

import hashlib
import math
import platform
import shutil
import subprocess
import tempfile
import threading
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import cv2
import exifread
import librosa
import numpy as np
import PIL
import scipy
import soundfile as sf
from app.config import get_settings

ENGINE_VERSION = "truthledger-forensics-1.0.0"

FIELD_STATUSES = ("EXTRACTED", "MISSING", "UNSUPPORTED", "INVALID", "UNAVAILABLE")
METADATA_CLASSIFICATIONS = ("CONSISTENT", "INCONSISTENT", "ABSENT", "UNSUPPORTED", "INVALID")


def utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()


def compute_sha256_file(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def safe_str(val: Any, max_len: int = 240) -> str:
    return str(val).replace("\x00", "").strip()[:max_len]


def field_entry(
    status: str,
    value: Any = None,
    *,
    source: str | None = None,
    reason: str | None = None,
) -> dict[str, Any]:
    norm_status = status if status in FIELD_STATUSES else "UNAVAILABLE"
    entry: dict[str, Any] = {
        "status": norm_status,
        "value": value,
    }
    if source:
        entry["source"] = source
    if reason:
        entry["reason"] = reason
    return entry


def make_indicator(
    *,
    name: str,
    code: str,
    observed_value: Any,
    explanation: str,
    severity: str,
    reliability: str,
    limitations: str,
    timestamp_sec: float | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "indicator_name": name,
        "code": code,
        "observed_value": observed_value,
        "explanation": explanation,
        "severity": severity,
        "reliability": reliability,
        "limitations": limitations,
        # Backward-compatible Phase 5 keys used in observations/audit views
        "message": explanation,
    }
    if timestamp_sec is not None:
        out["timestamp_sec"] = round(float(timestamp_sec), 3)
    return out


def _binary_version(cmd_path: str) -> str | None:
    try:
        proc = subprocess.run(
            [cmd_path, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            return safe_str(proc.stdout.splitlines()[0], 120)
    except (subprocess.SubprocessError, OSError):
        pass
    return None


def collect_tool_versions() -> dict[str, str]:
    settings = get_settings()
    ffprobe_bin = settings.ffprobe_path if Path(settings.ffprobe_path).exists() else "ffprobe"
    ffmpeg_bin = settings.ffmpeg_path if Path(settings.ffmpeg_path).exists() else "ffmpeg"
    return {
        "forensic_engine": ENGINE_VERSION,
        "python": platform.python_version(),
        "pillow": getattr(PIL, "__version__", "unknown"),
        "exifread": getattr(exifread, "__version__", "unknown"),
        "opencv": getattr(cv2, "__version__", "unknown"),
        "numpy": getattr(np, "__version__", "unknown"),
        "scipy": getattr(scipy, "__version__", "unknown"),
        "librosa": getattr(librosa, "__version__", "unknown"),
        "soundfile": getattr(sf, "__version__", "unknown"),
        "ffmpeg": _binary_version(ffmpeg_bin) or "unavailable",
        "ffprobe": _binary_version(ffprobe_bin) or "unavailable",
    }


@dataclass
class EvidenceWorkspace:
    evidence_id: str
    original_path: Path
    working_copy_path: Path
    work_dir: Path
    original_sha256: str
    working_copy_sha256: str
    hashes_match: bool
    started_at_utc: str

    def verify_original_untouched(self) -> tuple[bool, str]:
        after_sha = compute_sha256_file(self.original_path)
        return (after_sha == self.original_sha256), after_sha


@contextmanager
def preserve_evidence_working_copy(
    source_path: Path,
    cancel_event: threading.Event | None = None,
) -> Generator[EvidenceWorkspace, None, None]:
    """Hash original evidence, clone into a private temp working copy on D:, and clean up afterwards."""
    if cancel_event and cancel_event.is_set():
        raise InterruptedError("Forensic task cancelled prior to evidence staging")

    settings = get_settings()
    temp_root = Path(settings.temp_processing_dir)
    temp_root.mkdir(parents=True, exist_ok=True)

    original_sha = compute_sha256_file(source_path)
    work_dir = Path(tempfile.mkdtemp(prefix="tl_forensics_", dir=str(temp_root)))
    suffix = source_path.suffix[:16] if source_path.suffix else ".bin"
    working_path = work_dir / f"working_copy{suffix}"

    try:
        h_work = hashlib.sha256()
        with source_path.open("rb") as src, working_path.open("wb") as dst:
            while chunk := src.read(1024 * 1024):
                if cancel_event and cancel_event.is_set():
                    raise InterruptedError("Forensic task cancelled during working-copy staging")
                h_work.update(chunk)
                dst.write(chunk)
        working_sha = h_work.hexdigest()

        yield EvidenceWorkspace(
            evidence_id=f"EVD-{uuid.uuid4().hex[:12].upper()}",
            original_path=source_path,
            working_copy_path=working_path,
            work_dir=work_dir,
            original_sha256=original_sha,
            working_copy_sha256=working_sha,
            hashes_match=(working_sha == original_sha),
            started_at_utc=utc_now_iso(),
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def check_cancelled(cancel_event: threading.Event | None) -> None:
    if cancel_event and cancel_event.is_set():
        raise InterruptedError("Forensic operation cancelled or timed out")


def build_epistemic_forensic_summary(
    *,
    indicators: list[dict[str, Any]],
    metadata_status: str,
    decoder_supported: bool = True,
    has_sufficient_metadata: bool = True,
) -> dict[str, Any]:
    """Produce a bounded, non-overclaiming summary strictly distinct from AI/crypto/blockchain."""
    if not decoder_supported:
        return {
            "classification": "UNSUPPORTED",
            "reason": "Container or codec lacks a supported local decoder for full forensic inspection.",
            "supports_authenticity_claim": False,
            "missing_exif_is_manipulation_proof": False,
        }

    high_count = sum(1 for i in indicators if str(i.get("severity", "")).upper() == "HIGH")
    medium_count = sum(1 for i in indicators if str(i.get("severity", "")).upper() == "MEDIUM")
    inconsistent_meta = metadata_status == "INCONSISTENT"

    if high_count >= 1 or (medium_count >= 2) or (inconsistent_meta and medium_count >= 1):
        return {
            "classification": "MULTIPLE_INCONSISTENCIES",
            "reason": (
                f"Detected {high_count} high-severity and {medium_count} medium-severity forensic "
                "or metadata indicators requiring human expert examination."
            ),
            "supports_authenticity_claim": False,
            "missing_exif_is_manipulation_proof": False,
        }

    if medium_count == 1 or inconsistent_meta or any(
        str(i.get("severity", "")).upper() == "LOW" for i in indicators
    ):
        return {
            "classification": "POTENTIALLY_RELEVANT_INDICATORS",
            "reason": (
                "Observed minor or localized container/signal indicators that may reflect normal "
                "recompression, editing software export, or post-processing."
            ),
            "supports_authenticity_claim": False,
            "missing_exif_is_manipulation_proof": False,
        }

    if not has_sufficient_metadata and metadata_status == "ABSENT":
        return {
            "classification": "INSUFFICIENT_METADATA",
            "reason": (
                "Camera or recording container metadata is absent (common after web/messaging upload or screenshots); "
                "absence of metadata is NOT evidence of manipulation."
            ),
            "supports_authenticity_claim": False,
            "missing_exif_is_manipulation_proof": False,
        }

    return {
        "classification": "NO_SIGNIFICANT_INCONSISTENCIES",
        "reason": (
            "No major metadata contradictions or structural anomalies detected by automated heuristics; "
            "this does NOT prove the media is genuine or unmanipulated."
        ),
        "supports_authenticity_claim": False,
        "missing_exif_is_manipulation_proof": False,
    }


def sanitize_gcd_aspect_ratio(width: int, height: int) -> str | None:
    if width <= 0 or height <= 0:
        return None
    g = math.gcd(width, height)
    rw, rh = width // g, height // g
    decimal = round(width / height, 4)
    return f"{rw}:{rh} ({decimal})"
