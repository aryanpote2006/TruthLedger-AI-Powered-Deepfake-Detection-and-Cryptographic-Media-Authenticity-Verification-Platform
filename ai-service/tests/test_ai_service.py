from __future__ import annotations

import sys
import threading
import wave
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.config import get_settings
from app.main import app
from models.model_manager import model_manager
from pipelines.analyzers import (
    _sample_video_clips,
    analyze_audio_file,
    analyze_image_file,
    analyze_video_file,
)
from pipelines.forensics import inspect_magic_bytes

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
    assert len(res["frame_predictions"]) >= 1
    assert "timestamp_sec" in res["frame_predictions"][0]
    assert res["model_license"] == "MIT"
    assert res["forensics"]["video_codec"]
    assert res["forensics"]["sha256"]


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
    # Stationary dual sine complex -> triggers non-speech modulation guard cleanly while recording 44.1k->16k normalization
    sig = (0.25 * np.sin(2 * np.pi * 160 * t) + 0.15 * np.sin(2 * np.pi * 320 * t)).astype(np.float32)
    wav44 = tmp_path / "tone_44k.wav"
    _make_wav(wav44, sig, sample_rate=sr)
    res = analyze_audio_file(wav44)
    assert res["status"] == "COMPLETED"
    assert res["prediction"] == "UNCERTAIN"
    assert any("modulation" in r.lower() for r in res["uncertainty_reasons"])
    assert res["signal_metrics"]["normalized_sample_rate"] == 16000
    assert res["forensics"]["sample_rate"] == 44100


def test_audio_mp3_and_long_clip_uniform_windows(tmp_path: Path):
    import subprocess

    from app.config import get_settings

    # Modulated multi-syllable speech-like synthetic signal (32s) to test uniform long-clip windows & ffmpeg MP3 decode
    sr = 16000
    t = np.linspace(0, 32.0, sr * 32, endpoint=False)
    env = np.clip(0.5 + 0.5 * np.sin(2 * np.pi * 2.5 * t), 0.05, 1.0)
    f0 = 140.0 + 40.0 * np.sin(2 * np.pi * 1.1 * t)
    formant_shift = 550.0 + 450.0 * np.sin(2 * np.pi * 1.7 * t)
    carrier = (
        0.5 * np.sin(2 * np.pi * f0 * t)
        + 0.35 * np.sin(2 * np.pi * formant_shift * t)
        + 0.2 * np.sin(2 * np.pi * (formant_shift * 2.1) * t)
    )
    sig = (0.35 * env * carrier).astype(np.float32)
    wav_long = tmp_path / "long_speech_like.wav"
    _make_wav(wav_long, sig, sample_rate=sr)

    mp3_long = tmp_path / "long_speech_like.mp3"
    ffmpeg_bin = get_settings().ffmpeg_path
    proc = subprocess.run([ffmpeg_bin, "-y", "-i", str(wav_long), "-b:a", "128k", str(mp3_long)], capture_output=True, check=False)
    assert proc.returncode == 0
    res = analyze_audio_file(mp3_long, ".mp3")
    assert res["status"] == "COMPLETED"
    assert res["forensics"]["mime_type"] == "audio/mpeg"
    assert res["window_results"][-1]["end_sec"] >= 31.0


# --- FASTAPI AUTH & MEMORY MANAGEMENT TESTS ---

def test_api_internal_auth_enforced(client: TestClient, auth_headers: dict[str, str]):
    unauth = client.get("/internal/models")
    assert unauth.status_code == 401

    auth = client.get("/internal/models", headers=auth_headers)
    assert auth.status_code == 200
    body = auth.json()
    modalities = {m["modality"] for m in body["models"]}
    assert modalities == {"IMAGE", "IMAGE_GENERAL", "VIDEO", "AUDIO"}
    for m in body["models"]:
        assert m["license"]
        assert m["supported_scope"]


def test_api_unload_endpoint(client: TestClient, auth_headers: dict[str, str]):
    resp = client.post("/internal/models/unload", headers=auth_headers)
    assert resp.status_code == 200
    assert model_manager.get_status()["active_modality"] is None


def test_image_webp_and_transparent_png_supported(tmp_path: Path):
    from PIL import Image

    webp_path = tmp_path / "sample.webp"
    arr = np.random.default_rng(11).integers(40, 220, size=(128, 128, 3), dtype=np.uint8)
    Image.fromarray(arr).save(webp_path, format="WEBP")
    res_webp = analyze_image_file(webp_path, ".webp", detector_profile="face")
    assert res_webp["status"] == "COMPLETED"
    assert res_webp["forensics"]["mime_type"] == "image/webp"
    assert res_webp["forensics"]["sha256"]

    rgba_png = tmp_path / "alpha.png"
    rgba_arr = np.random.default_rng(12).integers(20, 240, size=(128, 128, 4), dtype=np.uint8)
    Image.fromarray(rgba_arr, mode="RGBA").save(rgba_png, format="PNG")
    res_png = analyze_image_file(rgba_png, ".png", detector_profile="face")
    assert res_png["status"] == "COMPLETED"
    assert res_png["forensics"]["mime_type"] == "image/png"


def test_image_missing_weights_returns_model_unavailable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from PIL import Image

    p = tmp_path / "probe.jpg"
    Image.new("RGB", (128, 128), color=(90, 140, 190)).save(p, format="JPEG")
    model_manager.unload_active()
    monkeypatch.setattr(model_manager, "_model_dir", lambda _mod: tmp_path / "missing_weights_dir")
    res = analyze_image_file(p, detector_profile="face")
    assert res["status"] == "FAILED"
    assert res["error_code"] == "MODEL_UNAVAILABLE"
    assert res["prediction"] == "UNSUPPORTED"


def test_image_cuda_oom_falls_back_to_cpu(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from PIL import Image

    arr = np.random.default_rng(21).integers(20, 230, size=(160, 160, 3), dtype=np.uint8)
    p = tmp_path / "oom_probe.jpg"
    Image.fromarray(arr).save(p, format="JPEG")

    with model_manager.use_model("IMAGE") as lease:
        orig_forward = lease.model.forward
        calls = {"count": 0}

        def flaky_forward(*args, **kwargs):
            calls["count"] += 1
            if calls["count"] == 1:
                raise RuntimeError("CUDA out of memory during test")
            return orig_forward(*args, **kwargs)

        lease.device = "cuda:0"
        monkeypatch.setattr(lease.model, "forward", flaky_forward)
        from pipelines.analyzers import _run_classifier_with_fallback

        probs, _ = _run_classifier_with_fallback(
            lease, lambda: lease.processor(images=Image.open(p).convert("RGB"), return_tensors="pt")
        )
        assert probs.shape[-1] == 2
        assert lease.cuda_fallback is True
        assert lease.device == "cpu"
    model_manager.unload_active()


def test_image_cancellation_timeout_respected(tmp_path: Path):
    from PIL import Image

    p = tmp_path / "cancel.jpg"
    Image.new("RGB", (128, 128), color=(80, 120, 160)).save(p, format="JPEG")
    ev = threading.Event()
    ev.set()
    res = analyze_image_file(p, cancel_event=ev)
    assert res["status"] == "FAILED"
    assert res["error_code"] == "INFERENCE_TIMEOUT"


def test_single_heavy_model_vram_policy():
    model_manager.unload_active()
    with model_manager.use_model("IMAGE") as lease1:
        assert model_manager.get_status()["active_modality"] == "IMAGE"
        assert lease1.spec.license_name == "Apache-2.0"
    with model_manager.use_model("AUDIO") as lease2:
        st = model_manager.get_status()
        assert st["active_modality"] == "AUDIO"
        assert sum(1 for m in st["models"] if m["loaded_in_memory"]) == 1
        assert lease2.spec.model_name
    model_manager.unload_active()


def test_image_auto_routes_non_face_ai_to_general_detector():
    sample = EVAL_SAMPLES / "Hemg__AI-Generated-vs-Real-Images-Datasets" / "indep_FAKE_1.jpg"
    res = analyze_image_file(sample, detector_profile="auto")
    assert res["status"] == "COMPLETED"
    assert res["face_count"] == 0
    assert "IMAGE_GENERAL" in res["detector_signals"]
    assert res["detector_signals"]["IMAGE_GENERAL"]["fake_probability"] >= 0.90
    assert res["prediction"] in ("FAKE", "UNCERTAIN")
    assert isinstance(res["forensics"].get("sharpness_laplacian_var"), float)

    res_gen = analyze_image_file(sample, detector_profile="ai_generated")
    assert res_gen["model_name"] == "Ateeqq/ai-vs-human-image-detector"
    assert res_gen["prediction"] == "FAKE"


def test_image_multi_face_analysis_reports_per_face_regions(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from PIL import Image

    arr = np.random.default_rng(7).integers(30, 220, size=(300, 400, 3), dtype=np.uint8)
    multi = tmp_path / "group.jpg"
    Image.fromarray(arr).save(multi, format="JPEG")

    fake_boxes = [
        {"x": 20, "y": 40, "width": 70, "height": 70},
        {"x": 210, "y": 50, "width": 75, "height": 75},
    ]
    monkeypatch.setattr("pipelines.analyzers._detect_faces_rgb", lambda _rgb: fake_boxes)
    res = analyze_image_file(multi, detector_profile="face")
    assert res["status"] == "COMPLETED"
    assert res["face_count"] == 2
    assert len(res["per_face_predictions"]) == 2
    assert all("fake_probability" in p for p in res["per_face_predictions"])


def test_api_image_detector_profile_query_param(client: TestClient, auth_headers: dict[str, str]):
    sample = next((EVAL_SAMPLES / "Hemg__deepfake-and-real-images").glob("indep_FAKE_*.jpg"))
    with sample.open("rb") as f:
        resp = client.post(
            "/internal/analyze/image?detector_profile=ai_generated",
            headers=auth_headers,
            files={"file": (sample.name, f, "image/jpeg")},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["detector_profile"] == "general"
    assert body["model_name"] == "Ateeqq/ai-vs-human-image-detector"

