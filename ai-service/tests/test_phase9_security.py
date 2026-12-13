from __future__ import annotations

import sys
import threading
from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient

AI_ROOT = Path(__file__).resolve().parents[1]
if str(AI_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_ROOT))

from app.config import get_settings
from app.main import _sanitize_suffix, _validate_safe_local_path, app
from pipelines.analyzers import analyze_audio_file, analyze_video_file

client = TestClient(app)


def test_phase9_openapi_and_docs_disabled():
    assert client.get("/openapi.json").status_code == 404
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404


def test_phase9_internal_auth_fail_closed_and_empty_key_rejected(monkeypatch):
    no_hdr = client.get("/internal/models")
    assert no_hdr.status_code == 401

    settings = get_settings()
    monkeypatch.setattr(settings, "internal_ai_api_key", "")
    empty_cfg = client.get("/internal/models", headers={"X-Internal-API-Key": ""})
    assert empty_cfg.status_code == 401


def test_phase9_local_path_validation_blocks_null_unc_and_traversal(tmp_path: Path):
    import pytest
    from fastapi import HTTPException

    for bad in [
        "",
        "C:\\evil\x00path.jpg",
        "\\\\127.0.0.1\\share\\ntlm.jpg",
        "//attacker.local/share/file.jpg",
        "C:/Windows/System32/drivers/etc/hosts",
    ]:
        with pytest.raises(HTTPException) as exc:
            _validate_safe_local_path(bad)
        assert exc.value.status_code in (400, 403)

    # Configured media_storage_dir is approved
    settings = get_settings()
    prev_dir = settings.media_storage_dir
    settings.media_storage_dir = str(tmp_path)
    sample = tmp_path / "approved_sample.png"
    sample.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
    try:
        resolved = _validate_safe_local_path(str(sample))
        assert resolved == sample.resolve()
    finally:
        settings.media_storage_dir = prev_dir


def test_phase9_suffix_sanitization_and_oversize_temp_cleanup():
    assert _sanitize_suffix("../../evil\x00.php.exe") == ".exe"
    assert _sanitize_suffix("noext") == ".bin"

    settings = get_settings()
    temp_dir = Path(settings.temp_processing_dir)
    temp_dir.mkdir(parents=True, exist_ok=True)
    before = set(temp_dir.iterdir())

    headers = {"X-Internal-API-Key": settings.internal_ai_api_key}
    # Slightly over max_image_bytes -> 413 without temp file leak
    oversized = BytesIO(b"\xff\xd8\xff" + b"\x00" * (settings.max_image_bytes + 128))
    res = client.post(
        "/internal/analyze/image",
        headers=headers,
        files={"file": ("oversized.jpg", oversized, "image/jpeg")},
    )
    assert res.status_code == 413
    after = set(temp_dir.iterdir())
    assert after == before


def test_phase9_video_and_audio_respect_cancellation_event(tmp_path: Path):
    ev = threading.Event()
    ev.set()

    vid = tmp_path / "cancel.mp4"
    vid.write_bytes(b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + b"\x00" * 32)
    vres = analyze_video_file(vid, cancel_event=ev)
    assert vres["status"] == "FAILED"
    assert vres["error_code"] == "INFERENCE_TIMEOUT"

    aud = tmp_path / "cancel.wav"
    aud.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00" + b"\x00" * 32)
    ares = analyze_audio_file(aud, cancel_event=ev)
    assert ares["status"] == "FAILED"
    assert ares["error_code"] == "INFERENCE_TIMEOUT"
