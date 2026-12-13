from __future__ import annotations

import gc
import hashlib
import json
import logging
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch
from app.config import get_settings
from transformers import (
    AutoImageProcessor,
    AutoModelForImageClassification,
    VideoMAEForVideoClassification,
    VideoMAEImageProcessor,
    Wav2Vec2FeatureExtractor,
    Wav2Vec2ForSequenceClassification,
)

logger = logging.getLogger(__name__)


class ModelLoadError(RuntimeError):
    """Raised when local pretrained weights are missing, corrupted, or unloadable."""


MANIFEST_PATH = Path(__file__).resolve().with_name("models_manifest.json")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


@dataclass(frozen=True)
class ModelSpec:
    modality: str
    folder_name: str
    model_name: str
    model_version: str
    license_name: str
    architecture: str
    supported_scope: str
    fake_label_candidates: tuple[str, ...]
    real_label_candidates: tuple[str, ...]
    supported_formats: tuple[str, ...]
    known_limitations: list[str]


MODEL_SPECS: dict[str, ModelSpec] = {
    "IMAGE": ModelSpec(
        modality="IMAGE",
        folder_name="image-deepfake-detector",
        model_name="dima806/deepfake_vs_real_image_detection",
        model_version="vit-base-patch16-224-v1",
        license_name="Apache-2.0",
        architecture="ViTForImageClassification",
        supported_scope="Human portraits & facial deepfakes (224x224 RGB)",
        fake_label_candidates=("fake", "deepfake", "ai", "synthetic"),
        real_label_candidates=("real", "human", "authentic"),
        supported_formats=("JPEG", "JPG", "PNG", "WEBP"),
        known_limitations=[
            "Evaluates 224x224 resized RGB images; fine spatial artifacts in very high-resolution images may be downsampled.",
            "Trained primarily on portrait/face deepfake datasets; non-face scenes, artwork, and screenshots require general-domain cross-checking.",
            "Probabilistic output cannot independently prove authenticity or fabrication.",
        ],
    ),
    "IMAGE_GENERAL": ModelSpec(
        modality="IMAGE_GENERAL",
        folder_name="ai-vs-human-image-detector",
        model_name="Ateeqq/ai-vs-human-image-detector",
        model_version="siglip-base-patch16-224-v1",
        license_name="Apache-2.0",
        architecture="SiglipForImageClassification",
        supported_scope="General AI-generated artwork, diffusion scenes & non-portrait photography (224x224 RGB)",
        fake_label_candidates=("ai", "fake", "synthetic", "generated"),
        real_label_candidates=("hum", "real", "human", "authentic"),
        supported_formats=("JPEG", "JPG", "PNG", "WEBP"),
        known_limitations=[
            "Trained on general AI-vs-human imagery (~120k images) at 224x224 resolution; not specialized for subtle facial GAN swaps.",
            "Model card notes higher false-positive sensitivity on compressed/web photography; disagreement with face detector triggers UNCERTAIN.",
            "Probabilistic output cannot independently prove authenticity or fabrication.",
        ],
    ),
    "VIDEO": ModelSpec(
        modality="VIDEO",
        folder_name="video-deepfake-detector",
        model_name="Vansh180/VideoMae-ffc23-deepfake-detector",
        model_version="videomae-base-16frames-v1",
        license_name="MIT",
        architecture="VideoMAEForVideoClassification",
        supported_scope="16-frame facial manipulation clips (FaceForensics++ c23 domain, 224x224)",
        fake_label_candidates=("fake", "deepfake", "manipulated"),
        real_label_candidates=("real", "pristine", "authentic"),
        supported_formats=("MP4", "MOV"),
        known_limitations=[
            "Trained on FaceForensics++ c23 face-cropped 16-frame clips at 224x224 resolution.",
            "Videos without visible faces or shorter than 0.5s lack sufficient facial motion cues and are flagged uncertain.",
            "Heavily compressed social-media re-encodes degrade temporal artifact signals; one suspicious segment does not prove an entire video is synthetic.",
        ],
    ),
    "AUDIO": ModelSpec(
        modality="AUDIO",
        folder_name="audio-deepfake-detector",
        model_name="deepthink8/Deeepfake-audio-Recognition",
        model_version="wav2vec2-base-16khz-v1",
        license_name="Apache-2.0",
        architecture="Wav2Vec2ForSequenceClassification",
        supported_scope="16 kHz mono spoken speech anti-spoofing (human vs cloned voice)",
        fake_label_candidates=("aivoice", "fake", "spoof", "synthetic", "ai"),
        real_label_candidates=("humanvoice", "real", "bonafide", "human"),
        supported_formats=("WAV", "MP3", "FLAC"),
        known_limitations=[
            "Trained on 16 kHz English speech clips; non-English speech, singing, music, background noise, or silence are outside reliable operating range.",
            "Short utterances (< 0.8s active speech) or low-bitrate telephone codecs reduce reliability and trigger uncertain classification.",
            "Probabilistic voice-cloning indicator only; cannot establish speaker identity or legal authenticity.",
        ],
    ),
}


class MemoryAwareModelManager:
    """Lazy-loads one heavy PyTorch model at a time on GPU (6 GB VRAM guard) with CPU fallback."""

    def __init__(self) -> None:
        self._settings = get_settings()
        self._lock = threading.RLock()
        self._inference_lock = threading.RLock()
        self._active_modality: str | None = None
        self._model: Any = None
        self._processor: Any = None
        self._loaded_device: str = "cpu"
        self._last_used_ts: float = 0.0
        self._checksums: dict[str, str] = {}
        self._manifest_verified: dict[str, bool] = {}
        self._load_times_ms: dict[str, float] = {}
        self._peak_vram_mb: dict[str, float] = {}
        self._manifest_cache: dict[str, Any] | None = None

    def _load_manifest(self) -> dict[str, Any]:
        if self._manifest_cache is not None:
            return self._manifest_cache
        if not MANIFEST_PATH.exists():
            if self._settings.allow_unverified_models:
                logger.warning("models_manifest.json missing; continuing because allow_unverified_models=True")
                return {}
            raise ModelLoadError(f"Pinned AI model integrity manifest missing: {MANIFEST_PATH}")
        try:
            data = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ModelLoadError(f"Failed to parse models_manifest.json: {type(exc).__name__}") from exc
        models = data.get("models")
        if not isinstance(models, dict):
            raise ModelLoadError("Invalid models_manifest.json structure: 'models' mapping missing")
        self._manifest_cache = models
        return models

    def resolve_device(self) -> str:
        pref = self._settings.ai_device.lower().strip()
        if pref == "cpu":
            return "cpu"
        if torch.cuda.is_available():
            return "cuda:0"
        return "cpu"

    def _model_dir(self, modality: str) -> Path:
        spec = MODEL_SPECS[modality]
        return Path(self._settings.models_cache_dir) / spec.folder_name

    def verify_weights_checksum(self, modality: str) -> str:
        if modality in self._checksums:
            return self._checksums[modality]
        model_dir = self._model_dir(modality)
        weights_file = model_dir / "model.safetensors"
        if not weights_file.exists():
            weights_file = model_dir / "pytorch_model.bin"
        if not weights_file.exists():
            raise FileNotFoundError(f"Model weights missing in {model_dir}")
        digest = _sha256_file(weights_file)

        manifest = self._load_manifest()
        entry = manifest.get(modality)
        if isinstance(entry, dict):
            expected_weights = str(entry.get("weights_sha256", "")).lower()
            expected_config = str(entry.get("config_sha256", "")).lower()
            config_file = model_dir / "config.json"
            if expected_weights and digest.lower() != expected_weights:
                if not self._settings.allow_unverified_models:
                    raise ModelLoadError(
                        f"SHA-256 weight integrity verification failed for {modality}: "
                        f"expected {expected_weights}, got {digest}"
                    )
                logger.warning("Allowing unverified weights for %s because allow_unverified_models=True", modality)
                self._manifest_verified[modality] = False
            elif expected_config and config_file.exists() and _sha256_file(config_file).lower() != expected_config:
                if not self._settings.allow_unverified_models:
                    raise ModelLoadError(f"SHA-256 config integrity verification failed for {modality}")
                self._manifest_verified[modality] = False
            else:
                self._manifest_verified[modality] = bool(expected_weights)
        elif not self._settings.allow_unverified_models:
            raise ModelLoadError(f"Model {modality} missing from pinned integrity manifest {MANIFEST_PATH}")
        else:
            self._manifest_verified[modality] = False

        self._checksums[modality] = digest
        return digest

    def unload_active(self) -> dict[str, Any]:
        with self._inference_lock, self._lock:
            prev = self._active_modality
            self._model = None
            self._processor = None
            self._active_modality = None
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            return {"unloaded": prev, "cuda_available": torch.cuda.is_available()}

    def unload_if_idle(self) -> bool:
        if not self._inference_lock.acquire(blocking=False):
            return False
        try:
            with self._lock:
                if (
                    self._active_modality is not None
                    and self._settings.ai_unload_idle_seconds > 0
                    and (time.time() - self._last_used_ts) > self._settings.ai_unload_idle_seconds
                ):
                    self.unload_active()
                    return True
                return False
        finally:
            self._inference_lock.release()

    @staticmethod
    def _reset_cuda_peak(device: str) -> None:
        if device.startswith("cuda") and torch.cuda.is_available():
            with suppress(RuntimeError):
                torch.cuda.reset_peak_memory_stats(0)

    @staticmethod
    def _capture_cuda_peak_mb(device: str) -> float | None:
        if device.startswith("cuda") and torch.cuda.is_available():
            try:
                return round(torch.cuda.max_memory_allocated(0) / (1024 * 1024), 2)
            except RuntimeError:
                return None
        return None

    @staticmethod
    def _trim_cuda_cache_if_fragmented() -> None:
        if torch.cuda.is_available():
            with suppress(RuntimeError):
                alloc = torch.cuda.memory_allocated(0)
                reserved = torch.cuda.memory_reserved(0)
                if reserved > max(alloc * 1.5, 512 * 1024 * 1024):
                    torch.cuda.empty_cache()

    @contextmanager
    def use_model(self, modality: str) -> Iterator[Any]:
        """Acquire exclusive heavy-model lock across load + forward pass with peak VRAM telemetry and CPU OOM fallback."""
        modality = modality.upper()
        with self._inference_lock:
            model, processor, device, spec, checksum = self.acquire(modality)
            self._reset_cuda_peak(device)

            class _ModelLease:
                def __init__(self, m: Any, p: Any, d: str, s: ModelSpec, c: str, mgr: MemoryAwareModelManager) -> None:
                    self.model = m
                    self.processor = p
                    self.device = d
                    self.spec = s
                    self.checksum = c
                    self.cuda_fallback = False
                    self.peak_vram_mb: float | None = None
                    self._mgr = mgr

                def fallback_to_cpu(self) -> tuple[Any, str]:
                    with self._mgr._lock:
                        gc.collect()
                        if torch.cuda.is_available():
                            torch.cuda.empty_cache()
                        self.model = self.model.to("cpu")
                        self.model.eval()
                        self._mgr._model = self.model
                        self._mgr._loaded_device = "cpu"
                        self.device = "cpu"
                        self.cuda_fallback = True
                        return self.model, self.device

                def capture_peak_vram_mb(self) -> float | None:
                    self.peak_vram_mb = self._mgr._capture_cuda_peak_mb(self.device)
                    return self.peak_vram_mb

            lease = _ModelLease(model, processor, device, spec, checksum, self)
            try:
                yield lease
            finally:
                with self._lock:
                    self._last_used_ts = time.time()
                    peak_vram = self._capture_cuda_peak_mb(lease.device)
                    if peak_vram is not None:
                        self._peak_vram_mb[modality] = peak_vram
                    lease.peak_vram_mb = peak_vram
                    self._trim_cuda_cache_if_fragmented()

    def acquire(self, modality: str) -> tuple[Any, Any, str, ModelSpec, str]:
        modality = modality.upper()
        if modality not in MODEL_SPECS:
            raise ValueError(f"Unsupported modality: {modality}")

        with self._inference_lock, self._lock:
            spec = MODEL_SPECS[modality]
            model_dir = self._model_dir(modality)
            if not model_dir.exists():
                raise ModelLoadError(f"Model directory missing for {modality}: {model_dir}")
            try:
                checksum = self.verify_weights_checksum(modality)
            except FileNotFoundError as exc:
                raise ModelLoadError(str(exc)) from exc

            if self._active_modality == modality and self._model is not None:
                self._last_used_ts = time.time()
                return self._model, self._processor, self._loaded_device, spec, checksum

            # Never keep multiple heavy models loaded simultaneously (6 GB VRAM limit)
            if self._active_modality is not None:
                self.unload_active()

            device = self.resolve_device()
            t0 = time.perf_counter()

            has_safetensors = (model_dir / "model.safetensors").exists()
            try:
                if modality in ("IMAGE", "IMAGE_GENERAL"):
                    processor = AutoImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
                    model = AutoModelForImageClassification.from_pretrained(
                        str(model_dir),
                        local_files_only=True,
                        use_safetensors=has_safetensors,
                    )
                elif modality == "VIDEO":
                    processor = VideoMAEImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
                    model = VideoMAEForVideoClassification.from_pretrained(
                        str(model_dir),
                        local_files_only=True,
                        use_safetensors=has_safetensors,
                    )
                else:
                    processor = Wav2Vec2FeatureExtractor.from_pretrained(str(model_dir), local_files_only=True)
                    model = Wav2Vec2ForSequenceClassification.from_pretrained(
                        str(model_dir),
                        local_files_only=True,
                        use_safetensors=has_safetensors,
                    )
            except Exception as exc:
                raise ModelLoadError(f"Failed to load {modality} model weights: {type(exc).__name__}") from exc

            try:
                model = model.to(device)
            except RuntimeError:
                # CUDA OOM or driver fallback to CPU
                device = "cpu"
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                model = model.to("cpu")

            model.eval()
            self._model = model
            self._processor = processor
            self._active_modality = modality
            self._loaded_device = device
            self._last_used_ts = time.time()
            self._load_times_ms[modality] = round((time.perf_counter() - t0) * 1000, 2)
            return model, processor, device, spec, checksum

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            gpu_info: dict[str, Any] = {"cuda_available": torch.cuda.is_available()}
            if torch.cuda.is_available():
                props = torch.cuda.get_device_properties(0)
                gpu_info.update({
                    "device_name": props.name,
                    "vram_total_mb": round(props.total_memory / (1024 * 1024), 1),
                    "vram_allocated_mb": round(torch.cuda.memory_allocated(0) / (1024 * 1024), 1),
                    "vram_reserved_mb": round(torch.cuda.memory_reserved(0) / (1024 * 1024), 1),
                })

            manifest_models: dict[str, Any] = {}
            with suppress(ModelLoadError):
                manifest_models = self._load_manifest()

            models_info = []
            for mod, spec in MODEL_SPECS.items():
                mdir = self._model_dir(mod)
                weights_ok = (mdir / "model.safetensors").exists() or (mdir / "pytorch_model.bin").exists()
                config_ok = (mdir / "config.json").exists()
                id2label = None
                if config_ok:
                    try:
                        cfg = json.loads((mdir / "config.json").read_text(encoding="utf-8"))
                        id2label = cfg.get("id2label")
                    except (OSError, json.JSONDecodeError) as exc:
                        logger.debug("Failed parsing config.json for %s: %s", mod, exc)
                        id2label = None
                raw_entry = manifest_models.get(mod)
                manifest_entry: dict[str, Any] = raw_entry if isinstance(raw_entry, dict) else {}
                models_info.append({
                    "modality": mod,
                    "model_name": spec.model_name,
                    "model_version": spec.model_version,
                    "architecture": spec.architecture,
                    "license": spec.license_name,
                    "supported_scope": spec.supported_scope,
                    "supported_formats": list(spec.supported_formats),
                    "weights_present": weights_ok,
                    "loaded_in_memory": self._active_modality == mod,
                    "checksum_sha256": self._checksums.get(mod),
                    "pinned_sha256": manifest_entry.get("weights_sha256"),
                    "manifest_verified": self._manifest_verified.get(mod),
                    "last_load_time_ms": self._load_times_ms.get(mod),
                    "last_peak_vram_mb": self._peak_vram_mb.get(mod),
                    "id2label": id2label,
                    "known_limitations": spec.known_limitations,
                })

            return {
                "active_modality": self._active_modality,
                "active_device": self._loaded_device if self._active_modality else None,
                "gpu": gpu_info,
                "models": models_info,
            }


model_manager = MemoryAwareModelManager()
