from __future__ import annotations

import gc
import hashlib
import json
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch
from transformers import (
    AutoImageProcessor,
    AutoModelForImageClassification,
    VideoMAEForVideoClassification,
    VideoMAEImageProcessor,
    Wav2Vec2FeatureExtractor,
    Wav2Vec2ForSequenceClassification,
)

from app.config import get_settings


@dataclass(frozen=True)
class ModelSpec:
    modality: str
    folder_name: str
    model_name: str
    model_version: str
    license_name: str
    architecture: str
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
        license_name="Apache-2.0 (ViT base) / HF Model Card",
        architecture="ViTForImageClassification",
        fake_label_candidates=("fake", "deepfake", "ai", "synthetic"),
        real_label_candidates=("real", "human", "authentic"),
        supported_formats=("JPEG", "JPG", "PNG", "WEBP"),
        known_limitations=[
            "Evaluates 224x224 resized RGB images; fine spatial artifacts in very high-resolution images may be downsampled.",
            "Trained primarily on portrait/face deepfake datasets; non-face scenes, artwork, screenshots, and unseen diffusion architectures can yield uncertain or miscalibrated scores.",
            "Probabilistic output cannot independently prove authenticity or fabrication.",
        ],
    ),
    "VIDEO": ModelSpec(
        modality="VIDEO",
        folder_name="video-deepfake-detector",
        model_name="local/video-deepfake-detector (VideoMAE)",
        model_version="videomae-base-16frames-v1",
        license_name="CC-BY-NC-4.0 / VideoMAE Pretrained",
        architecture="VideoMAEForVideoClassification",
        fake_label_candidates=("fake", "deepfake", "manipulated"),
        real_label_candidates=("real", "pristine", "authentic"),
        supported_formats=("MP4", "MOV"),
        known_limitations=[
            "Operates on 16-frame spatio-temporal clips at 224x224 center-cropped resolution.",
            "Videos without visible faces or shorter than 0.5s lack sufficient facial motion cues and are flagged uncertain.",
            "Heavily compressed social-media re-encodes may degrade temporal artifact signals; one suspicious segment does not prove an entire video is synthetic.",
        ],
    ),
    "AUDIO": ModelSpec(
        modality="AUDIO",
        folder_name="audio-deepfake-detector",
        model_name="facebook/wav2vec2-base (deepfake-audio-recognition)",
        model_version="wav2vec2-base-16khz-v1",
        license_name="Apache-2.0",
        architecture="Wav2Vec2ForSequenceClassification",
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
        self._active_modality: str | None = None
        self._model: Any = None
        self._processor: Any = None
        self._loaded_device: str = "cpu"
        self._last_used_ts: float = 0.0
        self._checksums: dict[str, str] = {}
        self._load_times_ms: dict[str, float] = {}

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
        h = hashlib.sha256()
        with weights_file.open("rb") as f:
            while chunk := f.read(1024 * 1024):
                h.update(chunk)
        digest = h.hexdigest()
        self._checksums[modality] = digest
        return digest

    def unload_active(self) -> dict[str, Any]:
        with self._lock:
            prev = self._active_modality
            self._model = None
            self._processor = None
            self._active_modality = None
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            return {"unloaded": prev, "cuda_available": torch.cuda.is_available()}

    def unload_if_idle(self) -> bool:
        with self._lock:
            if (
                self._active_modality is not None
                and self._settings.ai_unload_idle_seconds > 0
                and (time.time() - self._last_used_ts) > self._settings.ai_unload_idle_seconds
            ):
                self.unload_active()
                return True
            return False

    def acquire(self, modality: str) -> tuple[Any, Any, str, ModelSpec, str]:
        modality = modality.upper()
        if modality not in MODEL_SPECS:
            raise ValueError(f"Unsupported modality: {modality}")

        with self._lock:
            spec = MODEL_SPECS[modality]
            checksum = self.verify_weights_checksum(modality)

            if self._active_modality == modality and self._model is not None:
                self._last_used_ts = time.time()
                return self._model, self._processor, self._loaded_device, spec, checksum

            # Never keep multiple heavy models loaded simultaneously (6 GB VRAM limit)
            if self._active_modality is not None:
                self.unload_active()

            model_dir = self._model_dir(modality)
            device = self.resolve_device()
            t0 = time.perf_counter()

            if modality == "IMAGE":
                processor = AutoImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
                model = AutoModelForImageClassification.from_pretrained(str(model_dir), local_files_only=True)
            elif modality == "VIDEO":
                processor = VideoMAEImageProcessor.from_pretrained(str(model_dir), local_files_only=True)
                model = VideoMAEForVideoClassification.from_pretrained(str(model_dir), local_files_only=True)
            else:
                processor = Wav2Vec2FeatureExtractor.from_pretrained(str(model_dir), local_files_only=True)
                model = Wav2Vec2ForSequenceClassification.from_pretrained(str(model_dir), local_files_only=True)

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
                    except Exception:
                        id2label = None
                models_info.append({
                    "modality": mod,
                    "model_name": spec.model_name,
                    "model_version": spec.model_version,
                    "architecture": spec.architecture,
                    "license": spec.license_name,
                    "supported_formats": list(spec.supported_formats),
                    "weights_present": weights_ok,
                    "loaded_in_memory": self._active_modality == mod,
                    "checksum_sha256": self._checksums.get(mod),
                    "last_load_time_ms": self._load_times_ms.get(mod),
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
