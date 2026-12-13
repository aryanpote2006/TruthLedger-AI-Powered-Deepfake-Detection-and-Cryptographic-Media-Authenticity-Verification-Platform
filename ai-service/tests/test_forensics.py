from __future__ import annotations

import hashlib
import sys
from pathlib import Path

import numpy as np
from PIL import Image, PngImagePlugin

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from pipelines.analyzers import analyze_image_file
from pipelines.forensics import (
    extract_audio_forensics,
    extract_image_forensics,
    extract_video_forensics,
    inspect_magic_bytes,
)

EVAL_SAMPLES = Path(r"D:\TruthLedgerData\eval_samples")


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_forensics_detects_ai_generator_png_text_metadata(tmp_path: Path):
    p = tmp_path / "sd_output.png"
    meta = PngImagePlugin.PngInfo()
    meta.add_text("parameters", "Prompt: portrait, Steps: 25, Generator: Stable Diffusion XL")
    Image.new("RGB", (256, 256), color=(60, 120, 180)).save(p, format="PNG", pnginfo=meta)

    sig = inspect_magic_bytes(p, ".png")
    forensics = extract_image_forensics(p, sig)
    assert forensics["valid"] is True
    assert "parameters" in forensics["embedded_text_keys"]
    codes = [o["code"] for o in forensics["observations"]]
    assert "AI_GENERATOR_METADATA_TAG" in codes


def test_forensics_image_dimensions_and_missing_camera_exif(tmp_path: Path):
    p = tmp_path / "web_photo.jpg"
    arr = np.random.default_rng(7).integers(0, 255, size=(180, 240, 3), dtype=np.uint8)
    Image.fromarray(arr).save(p, format="JPEG")

    sig = inspect_magic_bytes(p, ".jpg")
    forensics = extract_image_forensics(p, sig)
    assert forensics["width"] == 240
    assert forensics["height"] == 180
    codes = [o["code"] for o in forensics["observations"]]
    assert "NO_CAMERA_EXIF" in codes


def test_forensics_video_stream_metadata_extraction():
    vid = next((EVAL_SAMPLES / "video").glob("REAL__celebdf_v2_*.mp4"))
    sig = inspect_magic_bytes(vid, ".mp4")
    forensics = extract_video_forensics(vid, sig)
    assert forensics["valid"] is True
    assert forensics["duration_sec"] > 0
    assert forensics["width"] > 0
    assert forensics["height"] > 0
    assert forensics["video_codec"] is not None
    assert forensics["frame_rate"] is not None


def test_forensics_audio_stream_metadata_extraction():
    aud = next((EVAL_SAMPLES / "audio").glob("CSALT_REAL__*.wav"))
    sig = inspect_magic_bytes(aud, ".wav")
    forensics = extract_audio_forensics(aud, sig)
    assert forensics["valid"] is True
    assert forensics["duration_sec"] > 0
    assert forensics["sample_rate"] > 0
    assert forensics["audio_codec"] is not None


def test_original_evidence_bytes_never_modified_during_analysis(tmp_path: Path):
    img_src = next((EVAL_SAMPLES / "Hemg__deepfake-and-real-images").glob("indep_REAL_*.jpg"))
    img_copy = tmp_path / "evidence.jpg"
    img_copy.write_bytes(img_src.read_bytes())

    before_hash = _sha256(img_copy)
    res = analyze_image_file(img_copy)
    after_hash = _sha256(img_copy)
    assert res["status"] == "COMPLETED"
    assert before_hash == after_hash


def test_forensics_detects_exif_dimension_mismatch_and_oversized_guard(tmp_path: Path, monkeypatch):
    # Test EXIF recorded dimensions != actual raster dimensions
    p = tmp_path / "cropped_with_stale_exif.jpg"
    arr = np.random.default_rng(99).integers(30, 220, size=(120, 160, 3), dtype=np.uint8)
    img = Image.fromarray(arr)
    exif = img.getexif()
    exif[0xA002] = 4000  # ExifImageWidth
    exif[0xA003] = 3000  # ExifImageLength
    # Write EXIF via sub-IFD ExifOffset (0x8769)
    sub_ifd = exif.get_ifd(0x8769)
    sub_ifd[0xA002] = 4000
    sub_ifd[0xA003] = 3000
    img.save(p, format="JPEG", exif=exif)

    sig = inspect_magic_bytes(p, ".jpg")
    forensics = extract_image_forensics(p, sig)
    assert forensics["valid"] is True
    assert forensics["sha256"]
    codes = [o["code"] for o in forensics["observations"]]
    assert "EXIF_DIMENSION_MISMATCH" in codes

    # Test oversized pixel ceiling guard
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 10_000)
    res_bomb = analyze_image_file(p, ".jpg")
    assert res_bomb["status"] == "FAILED"
    assert res_bomb["error_code"] == "OVERSIZED_IMAGE_DIMENSIONS"
