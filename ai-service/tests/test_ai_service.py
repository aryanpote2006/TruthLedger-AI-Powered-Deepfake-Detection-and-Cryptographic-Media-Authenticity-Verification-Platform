from __future__ import annotations

import os
import sys
import tempfile
import wave
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.config import get_settings  # noqa: E402
from app.main import app  # noqa: E402
from models.model_manager import model_manager  # noqa: E402
from pipelines.analyzers import (  # noqa: E402
    _sample_video_clips,
    analyze_audio_file,
    analyze_image_file,
    analyze_video_file,
)
from pipelines.forensics import inspect_magic_bytes  # noqa: E402


EVAL_SAMPLES = Path(r"D:\TruthLedgerData\eval_samples")


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture(scope="module")
def auth_headers() -> dict[str, str]:
    return {"X-Internal-API-Key": get_settings().internal_ai_api_key}


def _make_wav(path: Path, samples: np.ndarray, sample_rate: int = 16000) -> None:
    pcm = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())


def _make_non_face_video(path: Path, frames: int = 24, fps: int = 12) -> None:
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(path), fourcc, fps, (224, 224))
    assert writer.isOpened(), "VideoWriter failed to open mp4v"
    for i in range(frames):
        frame = np.zeros((224, 224, 3), dtype=np.uint8)
        cv2.rectangle(frame, (20 + i * 4, 40), (80 + i * 4, 100), (40, 180, 220), -1)
        writer.write(frame)
    writer.release()


# --- IMAGE TESTS ---

def test_image_valid_inference():
    sample = next((EVAL_SAMPLES / "Hemg__deepfake-and-real-images").glob("indep_FAKE_*.jpg"))
    res = analyze_image_file(sample)
    assert res["status"] == "COMPLETED"
    assert res["input_modality"] == "IMAGE"
    assert res["prediction"] in ("REAL", "FAKE", "UNCERTAIN")
    assert 0.0 <= res["fake_probability"] <= 1.0
    assert res["model_checksum_sha256"]
    assert res["forensics"]["valid"] is True


def test_image_corrupted_rejected(tmp_path: Path):
    bad = tmp_path / "corrupt.jpg"
    bad.write_bytes(b"\xff\xd8\xff\xe0" + b"NOT_A_VALID_JPEG_STREAM" * 10)
    res = analyze_image_file(bad)
    assert res["status"] == "FAILED"
    assert res["error_code"] == "CORRUPTED_IMAGE"
    assert res["prediction"] == "UNSUPPORTED"


def test_image_unsupported_magic_bytes_spoofed_extension(tmp_path: Path):
    spoof = tmp_path / "payload.jpg"
    spoof.write_bytes(b"MZ" + b"EXECUTABLE_HEADER_PRETENDING_TO_BE_JPG" * 4)
    res = analyze_image_file(spoof, ".jpg")
    assert res["status"] == "FAILED"
    assert res["error_code"] == "INVALID_IMAGE_FILE"


def test_image_extension_mismatch_flagged(tmp_path: Path):
    from PIL import Image

    png_bytes_path = tmp_path / "actually_png.jpg"
    Image.new("RGB", (128, 128), color=(120, 40, 200)).save(png_bytes_path, format="PNG")
    sig = inspect_magic_bytes(png_bytes_path, ".jpg")
    assert sig.valid is True
    assert sig.detected_mime == "image/png"
    assert sig.extension_mismatch is True


def test_image_flat_blank_triggers_uncertain(tmp_path: Path):
    from PIL import Image

    blank = tmp_path / "blank.png"
    Image.new("RGB", (224, 224), color=(128, 128, 128)).save(blank, format="PNG")
    res = analyze_image_file(blank)
    assert res["status"] == "COMPLETED"
    assert res["prediction"] == "UNCERTAIN"
    assert res["uncertainty_status"] == "UNCERTAIN"
    assert any("variance" in r.lower() for r in res["uncertainty_reasons"])


# --- VIDEO TESTS ---

def test_video_valid_inference_and_timestamps():
    sample = next((EVAL_SAMPLES / "video").glob("FAKE__celebdf_v2_*.mp4"))
    res = analyze_video_file(sample)
    assert res["status"] == "COMPLETED"
    assert res["input_modality"] == "VIDEO"
    assert res["frames_analyzed"] >= 16
    assert len(res["temporal_segments"]) >= 1
    assert "start_sec" in res["temporal_segments"][0]
    assert res["forensics"]["video_codec"]


def test_video_corrupted_rejected(tmp_path: Path):
    bad_vid = tmp_path / "broken.mp4"
    bad_vid.write_bytes(b"\x00\x00\x00\x18ftypisom" + b"\x00" * 64)
    res = analyze_video_file(bad_vid)
    assert res["status"] == "FAILED"
    assert res["prediction"] == "UNSUPPORTED"


def test_video_frame_extraction_count(tmp_path: Path):
    vid = tmp_path / "moving_box.mp4"
    _make_non_face_video(vid, frames=32, fps=16)
    clips, meta = _sample_video_clips(vid, num_frames=16, max_clips=2)
    assert len(clips) >= 1
    assert len(clips[0]["frames"]) == 16
    assert meta["total_frames"] >= 16


def test_video_zero_face_triggers_uncertainty(tmp_path: Path):
    vid = tmp_path / "no_face.mp4"
    _make_non_face_video(vid, frames=24, fps=12)
    res = analyze_video_file(vid)
    assert res["status"] == "COMPLETED"
    assert res["face_presence_ratio"] == 0.0
    assert res["prediction"] == "UNCERTAIN"
    assert res["uncertainty_status"] == "UNCERTAIN"
    assert any("zero human faces" in r.lower() for r in res["uncertainty_reasons"])


# --- AUDIO TESTS ---

def test_audio_valid_inference():
    sample = next((EVAL_SAMPLES / "audio").glob("alexlicuriceanu_REAL__*.wav"))
    res = analyze_audio_file(sample)
    assert res["status"] == "COMPLETED"
    assert res["input_modality"] == "AUDIO"
    assert res["prediction"] in ("REAL", "FAKE", "UNCERTAIN")
    assert res["signal_metrics"]["normalized_sample_rate"] == 16000


def test_audio_invalid_signature_rejected(tmp_path: Path):
    bad_audio = tmp_path / "fake.wav"
    bad_audio.write_text("This is plain text pretending to be WAV", encoding="utf-8")
    res = analyze_audio_file(bad_audio, ".wav")
    assert res["status"] == "FAILED"
    assert res["error_code"] == "INVALID_AUDIO_FILE"


def test_audio_silence_never_confident(tmp_path: Path):
    silent = tmp_path / "silence.wav"
    _make_wav(silent, np.zeros(16000 * 2, dtype=np.float32), sample_rate=16000)
    res = analyze_audio_file(silent)
    assert res["status"] == "COMPLETED"
    assert res["prediction"] == "UNCERTAIN"
    assert res["uncertainty_status"] in ("UNCERTAIN", "UNSUPPORTED")


def test_audio_white_noise_never_confident(tmp_path: Path):
    rng = np.random.default_rng(42)
    noise = (rng.normal(0.0, 0.2, 16000 * 2)).astype(np.float32)
    noisy = tmp_path / "noise.wav"
    _make_wav(noisy, noise, sample_rate=16000)
    res = analyze_audio_file(noisy)
    assert res["status"] == "COMPLETED"
    assert res["prediction"] == "UNCERTAIN"
    assert any("spectral flatness" in r.lower() for r in res["uncertainty_reasons"])


def test_audio_sample_rate_normalization(tmp_path: Path):
    sr = 44100
    t = np.linspace(0, 1.5, int(sr * 1.5), endpoint=False)
    # Voiced-like harmonic tone complex
    sig = (0.25 * np.sin(2 * np.pi * 160 * t) + 0.15 * np.sin(2 * np.pi * 320 * t)).astype(np.float32)
    wav44 = tmp_path / "tone_44k.wav"
    _make_wav(wav44, sig, sample_rate=sr)
    res = analyze_audio_file(wav44)
    assert res["status"] == "COMPLETED"
    assert res["signal_metrics"]["normalized_sample_rate"] == 16000
    assert res["forensics"]["sample_rate"] == 44100


# --- FASTAPI AUTH & MEMORY MANAGEMENT TESTS ---

def test_api_internal_auth_enforced(client: TestClient, auth_headers: dict[str, str]):
    unauth = client.get("/internal/models")
    assert unauth.status_code == 401

    auth = client.get("/internal/models", headers=auth_headers)
    assert auth.status_code == 200
    body = auth.json()
    assert len(body["models"]) == 3


def test_api_unload_endpoint(client: TestClient, auth_headers: dict[str, str]):
    resp = client.post("/internal/models/unload", headers=auth_headers)
    assert resp.status_code == 200
    assert model_manager.get_status()["active_modality"] is None
