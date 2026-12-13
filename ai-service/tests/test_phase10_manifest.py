from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import pytest

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.config import get_settings
from models.model_manager import (
    MANIFEST_PATH,
    MODEL_SPECS,
    MemoryAwareModelManager,
    ModelLoadError,
)


def test_phase10_pinned_manifest_verifies_all_four_models() -> None:
    assert MANIFEST_PATH.exists(), f"Manifest missing: {MANIFEST_PATH}"
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    models = manifest.get("models", {})
    assert set(models.keys()) == set(MODEL_SPECS.keys())

    mgr = MemoryAwareModelManager()
    for modality in MODEL_SPECS:
        digest = mgr.verify_weights_checksum(modality)
        assert digest == models[modality]["weights_sha256"]
        assert mgr._manifest_verified.get(modality) is True


def test_phase10_tampered_model_weights_rejected(tmp_path: Path) -> None:
    fake_cache = tmp_path / "models_cache"
    spec = MODEL_SPECS["IMAGE"]
    model_dir = fake_cache / spec.folder_name
    model_dir.mkdir(parents=True)
    (model_dir / "model.safetensors").write_bytes(b"tampered-weights-bytes")
    (model_dir / "config.json").write_text('{"id2label": {"0": "Fake", "1": "Real"}}', encoding="utf-8")

    mgr = MemoryAwareModelManager()
    base_settings = get_settings()
    mgr._settings = base_settings.model_copy(
        update={
            "models_cache_dir": str(fake_cache),
            "allow_unverified_models": False,
        }
    )

    with pytest.raises(ModelLoadError, match="SHA-256 weight integrity verification failed"):
        mgr.verify_weights_checksum("IMAGE")


def test_phase10_missing_model_and_load_failure_raise_errors(tmp_path: Path) -> None:
    mgr = MemoryAwareModelManager()
    base_settings = get_settings()
    missing_cache = tmp_path / "missing_cache"
    mgr._settings = base_settings.model_copy(
        update={
            "models_cache_dir": str(missing_cache),
            "allow_unverified_models": False,
        }
    )
    with pytest.raises(ModelLoadError, match="Model directory missing"):
        mgr.acquire("IMAGE")

    # Test corrupt/unloadable config with unverified fallback allowed -> ModelLoadError
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))["models"]["IMAGE"]
    bad_dir = missing_cache / MODEL_SPECS["IMAGE"].folder_name
    bad_dir.mkdir(parents=True)
    corrupt_bytes = b"not-valid-safetensors-header"
    (bad_dir / "model.safetensors").write_bytes(corrupt_bytes)
    (bad_dir / "config.json").write_text("{corrupt-json", encoding="utf-8")

    mgr2 = MemoryAwareModelManager()
    mgr2._settings = base_settings.model_copy(
        update={
            "models_cache_dir": str(missing_cache),
            "allow_unverified_models": False,
        }
    )
    # Tamper mismatch catches before from_pretrained; even if manifest allowed, load fails safely
    mgr2._manifest_cache = {
        "IMAGE": {
            "weights_sha256": hashlib.sha256(corrupt_bytes).hexdigest(),
            "config_sha256": manifest["config_sha256"],
        }
    }
    with pytest.raises(ModelLoadError):
        mgr2.acquire("IMAGE")


def test_phase10_sequential_model_switching_and_unload() -> None:
    mgr = MemoryAwareModelManager()
    try:
        with mgr.use_model("IMAGE") as lease_img:
            assert lease_img.spec.modality == "IMAGE"
            status_1 = mgr.get_status()
            loaded_1 = [m["modality"] for m in status_1["models"] if m["loaded_in_memory"]]
            assert loaded_1 == ["IMAGE"]

        with mgr.use_model("AUDIO") as lease_aud:
            assert lease_aud.spec.modality == "AUDIO"
            status_2 = mgr.get_status()
            loaded_2 = [m["modality"] for m in status_2["models"] if m["loaded_in_memory"]]
            assert loaded_2 == ["AUDIO"]
    finally:
        unload_res = mgr.unload_active()
        assert mgr.get_status()["active_modality"] is None
        assert unload_res["unloaded"] in ("IMAGE", "AUDIO", None)
