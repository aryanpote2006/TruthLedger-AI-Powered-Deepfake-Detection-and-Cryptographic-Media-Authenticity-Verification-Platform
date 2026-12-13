from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.config import get_settings
from app.main import app
from models.model_manager import model_manager
from pipelines.forensics import inspect_magic_bytes, inspect_media_forensics


def _sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _make_sample_video(
    out_path: Path,
    *,
    codec: str = "libx264",
    fmt_args: list[str] | None = None,
    with_audio: bool = True,
    rotate_tag: str | None = None,
    inject_anomalies: bool = False,
) -> Path:
    settings = get_settings()
    ffmpeg_bin = settings.ffmpeg_path if Path(settings.ffmpeg_path).exists() else "ffmpeg"

    if inject_anomalies:
        # Build raw AVI cleanly via OpenCV with black segment + frozen frames + abrupt cut, then mux via FFmpeg
        raw_avi = out_path.with_suffix(".raw.avi")
        writer = cv2.VideoWriter(str(raw_avi), cv2.VideoWriter_fourcc(*"MJPG"), 10.0, (160, 120))
        rng = np.random.default_rng(42)
        base_frame = rng.integers(80, 180, size=(120, 160, 3), dtype=np.uint8)
        bright_frame = np.full((120, 160, 3), 235, dtype=np.uint8)
        black_frame = np.zeros((120, 160, 3), dtype=np.uint8)
        for i in range(24):
            if i < 5:
                writer.write(black_frame)
            elif i < 11:
                writer.write(base_frame)  # frozen / identical frames
            elif i < 16:
                writer.write(bright_frame)  # abrupt cut
            else:
                frame_i = rng.integers(30, 220, size=(120, 160, 3), dtype=np.uint8)
                writer.write(frame_i)
        writer.release()
        cmd = [ffmpeg_bin, "-y", "-v", "error", "-i", str(raw_avi), "-c:v", codec, "-pix_fmt", "yuv420p", str(out_path)]
        subprocess.run(cmd, check=True, timeout=30)
        raw_avi.unlink(missing_ok=True)
        return out_path

    inputs = ["-f", "lavfi", "-i", "testsrc=size=160x120:rate=12:duration=1.5"]
    if with_audio:
        inputs += ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=1.5"]
    cmd = [ffmpeg_bin, "-y", "-v", "error", *inputs, "-c:v", codec, "-pix_fmt", "yuv420p"]
    if with_audio:
        cmd += ["-c:a", "aac"] if codec == "libx264" else ["-c:a", "libopus"] if codec == "libvpx" else ["-c:a", "mp3"]
    if fmt_args:
        cmd += fmt_args
    if rotate_tag:
        raw_out = out_path.with_suffix(".pre_rot.mp4")
        subprocess.run([*cmd, str(raw_out)], check=True, timeout=30)
        subprocess.run(
            [ffmpeg_bin, "-y", "-v", "error", "-display_rotation", str(rotate_tag), "-i", str(raw_out), "-c", "copy", str(out_path)],
            check=True,
            timeout=30,
        )
        raw_out.unlink(missing_ok=True)
        return out_path
    cmd.append(str(out_path))
    subprocess.run(cmd, check=True, timeout=30)
    return out_path


def _build_exif_jpeg_with_gps(out_path: Path) -> Path:
    """Create a real JPEG containing standard EXIF Camera tags, Thumbnail IFD, and GPS coordinates."""
    from PIL.TiffImagePlugin import IFDRational

    arr = np.random.default_rng(11).integers(20, 235, size=(180, 240, 3), dtype=np.uint8)
    img = Image.fromarray(arr)
    exif = img.getexif()
    exif[0x010F] = "CanonTest"  # Make
    exif[0x0110] = "EOS Phase6"  # Model
    exif[0x0131] = "Adobe Photoshop 2025"  # Software
    exif[0x0132] = "2026:01:02 10:00:00"  # DateTime
    exif_ifd = exif.get_ifd(0x8769)
    exif_ifd[0x9003] = "2026:05:05 12:00:00"  # DateTimeOriginal > Image DateTime (timestamp inversion!)
    exif_ifd[0xA002] = 4000  # ExifImageWidth mismatch
    exif_ifd[0xA003] = 3000
    exif_ifd[0x8827] = 400  # ISO
    gps_ifd = exif.get_ifd(0x8825)
    gps_ifd[1] = "N"
    gps_ifd[2] = (IFDRational(37, 1), IFDRational(46, 1), IFDRational(30, 1))
    gps_ifd[3] = "W"
    gps_ifd[4] = (IFDRational(122, 1), IFDRational(25, 1), IFDRational(10, 1))
    img.save(out_path, format="JPEG", quality=92, exif=exif)
    return out_path


def test_image_formats_tiff_bmp_webp_png_and_heic_unsupported(tmp_path: Path):
    arr = np.random.default_rng(3).integers(10, 240, size=(128, 160, 3), dtype=np.uint8)
    for ext, fmt, mime in [
        (".png", "PNG", "image/png"),
        (".webp", "WEBP", "image/webp"),
        (".tif", "TIFF", "image/tiff"),
        (".bmp", "BMP", "image/bmp"),
    ]:
        p = tmp_path / f"sample{ext}"
        Image.fromarray(arr).save(p, format=fmt)
        sig = inspect_magic_bytes(p, ext)
        assert sig.valid is True
        assert sig.detected_mime == mime
        res = inspect_media_forensics(p, "IMAGE", ext)
        assert res["valid"] is True
        assert res["width"] == 160
        assert res["height"] == 128
        # Non-JPEG formats explicitly report DQT quantization as UNSUPPORTED
        assert res["metadata_sections"]["compression"]["jpeg_quantization"]["status"] == "UNSUPPORTED"
        assert res["evidence_preservation"]["original_modified"] is False
        assert res["forensic_summary"]["supports_authenticity_claim"] is False

    # Synthetic HEIC ftyp header (unsupported because pillow-heif is not installed)
    heic = tmp_path / "photo.heic"
    heic.write_bytes(b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic")
    heic_sig = inspect_magic_bytes(heic, ".heic")
    assert heic_sig.detected_mime == "image/heic"
    assert heic_sig.decoder_supported is False
    heic_res = inspect_media_forensics(heic, "IMAGE", ".heic")
    assert heic_res["valid"] is False
    assert heic_res["error_code"] == "UNSUPPORTED_IMAGE_DECODER"
    assert heic_res["forensic_summary"]["classification"] == "UNSUPPORTED"


def test_image_exif_gps_isolation_ela_and_inconsistencies(tmp_path: Path):
    p = tmp_path / "canon_gps_inconsistent.jpg"
    _build_exif_jpeg_with_gps(p)

    # Corrupt copy left zero-modified proof
    before_hash = _sha256(p)
    res = inspect_media_forensics(p, "IMAGE", ".jpg")
    after_hash = _sha256(p)

    assert before_hash == after_hash
    assert res["valid"] is True
    assert res["camera_make"] == "CanonTest"
    assert res["camera_model"] == "EOS Phase6"
    assert res["evidence_preservation"]["working_copy_verified"] is True
    assert res["evidence_preservation"]["original_modified"] is False

    # Sensitive GPS coordinates stored under dedicated role-gated key, NOT inside public metadata_sections values
    gps = res["sensitive_metadata"]["gps"]
    assert pytest.approx(gps["latitude"], abs=0.01) == 37.775
    assert pytest.approx(gps["longitude"], abs=0.01) == -122.419
    assert res["metadata_sections"]["gps"]["has_gps_tags"] is True

    # Verify timestamp inversion + dimension mismatch + editing software indicators detected
    codes = {i["code"] for i in res["indicators"]}
    assert "EXIF_TIMESTAMP_INVERSION" in codes
    assert "EXIF_DIMENSION_MISMATCH" in codes
    assert "EDITING_SOFTWARE_METADATA" in codes
    assert res["metadata_classification"] == "INCONSISTENT"

    # JPEG DQT & ELA residuals computed
    assert res["metadata_sections"]["compression"]["jpeg_quantization"]["status"] == "EXTRACTED"
    assert res["metadata_sections"]["signals"]["ela"]["recompression_quality"] == 90


def test_image_missing_exif_is_never_marked_fake_or_tampered(tmp_path: Path):
    p = tmp_path / "screenshot_clean.png"
    meta = PngImagePlugin.PngInfo()
    arr = np.full((128, 128, 3), 120, dtype=np.uint8)
    Image.fromarray(arr).save(p, format="PNG", pnginfo=meta)

    res = inspect_media_forensics(p, "IMAGE", ".png")
    assert res["valid"] is True
    assert res["has_exif"] is False
    assert res["metadata_classification"] == "ABSENT"
    assert res["forensic_summary"]["classification"] in ("INSUFFICIENT_METADATA", "NO_SIGNIFICANT_INCONSISTENCIES")
    assert res["forensic_summary"]["missing_exif_is_manipulation_proof"] is False


def test_video_forensics_containers_rotation_and_timeline_events(tmp_path: Path):
    # Clean MP4 with audio + rotation metadata
    rot_mp4 = _make_sample_video(tmp_path / "rotated.mp4", rotate_tag="90")
    res_rot = inspect_media_forensics(rot_mp4, "VIDEO", ".mp4")
    assert res_rot["valid"] is True
    assert res_rot["video_codec"] is not None
    assert res_rot["rotation_degrees"] == 90
    assert res_rot["evidence_preservation"]["original_modified"] is False

    # AVI container & MKV container magic detection
    avi_vid = _make_sample_video(tmp_path / "sample.avi", codec="mjpeg")
    avi_sig = inspect_magic_bytes(avi_vid, ".avi")
    assert avi_sig.detected_mime == "video/x-msvideo"
    res_avi = inspect_media_forensics(avi_vid, "VIDEO", ".avi")
    assert res_avi["valid"] is True

    # Video with black frames + frozen segment + scene cut -> structured source timeline
    anom_mp4 = _make_sample_video(tmp_path / "anomalies.mp4", with_audio=False, inject_anomalies=True)
    res_anom = inspect_media_forensics(anom_mp4, "VIDEO", ".mp4")
    assert res_anom["valid"] is True
    assert len(res_anom["timeline"]) > 0
    codes = {i["code"] for i in res_anom["indicators"]}
    assert "BLACK_FRAMES_DETECTED" in codes
    assert "FROZEN_OR_DUPLICATE_FRAMES" in codes
    assert "NO_AUDIO_TRACK" in codes


def test_audio_forensics_silence_clipping_stereo_splicing_and_spectrogram(tmp_path: Path):
    sr = 16000
    # 1. Silent audio -> INSUFFICIENT_SPEECH_SIGNAL (never FAKE)
    sil = np.zeros((sr * 2, 1), dtype=np.float32)
    sil_p = tmp_path / "silence.wav"
    sf.write(sil_p, sil, sr)
    res_sil = inspect_media_forensics(sil_p, "AUDIO", ".wav")
    assert res_sil["valid"] is True
    assert "INSUFFICIENT_SPEECH_SIGNAL" in {i["code"] for i in res_sil["indicators"]}
    assert res_sil["acoustics"]["silence_ratio"] > 0.9

    # 2. Clipped + spliced + stereo asymmetric audio in FLAC
    t = np.linspace(0, 2.0, sr * 2, endpoint=False, dtype=np.float32)
    left = np.concatenate(
        [np.zeros(sr // 2, dtype=np.float32), np.clip(1.35 * np.sin(2 * np.pi * 440 * t[sr // 2 :]), -1.0, 1.0)]
    )
    right = 0.2 * np.cos(2 * np.pi * 220 * t)
    stereo = np.column_stack([left, right])
    flac_p = tmp_path / "clipped_splice.flac"
    sf.write(flac_p, stereo, sr, format="FLAC")
    res_flac = inspect_media_forensics(flac_p, "AUDIO", ".flac")
    assert res_flac["valid"] is True
    assert res_flac["channels"] == 2
    assert res_flac["acoustics"]["clipping_ratio"] > 0.002
    assert res_flac["acoustics"]["channel_energy_diff_db"] > 3.0
    assert len(res_flac["spectrogram"]["matrix_time_major_db"]) >= 4
    assert len(res_flac["spectrogram"]["waveform_envelope"]) >= 8

    # 3. Corrupted MP3 / junk fails cleanly
    bad = tmp_path / "corrupt.wav"
    bad.write_bytes(b"RIFF\x10\x00\x00\x00WAVEfmt truncated_garbage")
    res_bad = inspect_media_forensics(bad, "AUDIO", ".wav")
    assert res_bad["valid"] is False


def test_pure_cpu_forensics_isolation_temp_cleanup_and_fastapi_security(tmp_path: Path):
    settings = get_settings()
    temp_root = Path(settings.temp_processing_dir)
    before_dirs = {p.name for p in temp_root.glob("tl_forensics_*")} if temp_root.exists() else set()

    # Reset any idle neural model first
    model_manager.unload_active()
    assert model_manager.get_status()["active_modality"] is None

    img = tmp_path / "api_probe.png"
    Image.fromarray(np.full((96, 96, 3), 90, dtype=np.uint8)).save(img, format="PNG")

    with TestClient(app) as client:
        # Unauthorized without internal key -> 401
        r_unauth = client.post(
            "/internal/forensics/image",
            files={"file": ("api_probe.png", img.read_bytes(), "image/png")},
        )
        assert r_unauth.status_code == 401

        # Path traversal attempt -> 403
        r_trav = client.post(
            "/internal/forensics/local/IMAGE",
            headers={"X-Internal-API-Key": settings.internal_ai_api_key},
            json={"file_path": r"C:\Windows\win.ini"},
        )
        assert r_trav.status_code == 403

        # Valid CPU forensics request -> 200 without loading PyTorch neural models
        r_ok = client.post(
            "/internal/forensics/image",
            headers={"X-Internal-API-Key": settings.internal_ai_api_key},
            files={"file": ("api_probe.png", img.read_bytes(), "image/png")},
        )
        assert r_ok.status_code == 200
        body = r_ok.json()
        assert body["valid"] is True
        assert body["modality"] == "IMAGE"
        assert body["evidence_preservation"]["original_modified"] is False

    # Verify zero heavy neural models were loaded during CPU forensics
    assert model_manager.get_status()["active_modality"] is None

    # Verify working-copy temp dirs cleaned up cleanly
    after_dirs = {p.name for p in temp_root.glob("tl_forensics_*")} if temp_root.exists() else set()
    assert after_dirs - before_dirs == set()
