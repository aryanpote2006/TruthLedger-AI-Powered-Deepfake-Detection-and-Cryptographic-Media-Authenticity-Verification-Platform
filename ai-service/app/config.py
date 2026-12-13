import os
import secrets
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT_DIR / ".env"


class AISettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE) if ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    ai_service_port: int = 8000
    internal_ai_api_key: str = ""

    models_cache_dir: str = r"D:\TruthLedgerData\models_cache"
    hf_home: str = r"D:\TruthLedgerData\hf_cache"
    temp_processing_dir: str = r"D:\TruthLedgerData\temp_processing"
    eval_samples_dir: str = r"D:\TruthLedgerData\eval_samples"
    media_storage_dir: str = r"D:\TruthLedgerData\media_storage"

    ffmpeg_path: str = (
        r"C:\Users\ARYAN POTE\AppData\Local\Microsoft\WinGet\Packages"
        r"\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe"
        r"\ffmpeg-9.1-full_build\bin\ffmpeg.exe"
    )
    ffprobe_path: str = (
        r"C:\Users\ARYAN POTE\AppData\Local\Microsoft\WinGet\Packages"
        r"\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe"
        r"\ffmpeg-9.1-full_build\bin\ffprobe.exe"
    )

    ai_device: str = "auto"
    ai_unload_idle_seconds: int = 120
    ai_inference_timeout_seconds: int = 180
    ai_uncertain_low: float = 0.35
    ai_uncertain_high: float = 0.65
    allow_unverified_models: bool = False

    max_image_bytes: int = 25 * 1024 * 1024
    max_video_bytes: int = 250 * 1024 * 1024
    max_audio_bytes: int = 50 * 1024 * 1024


_EPHEMERAL_TEST_AI_KEY = secrets.token_urlsafe(32)


@lru_cache(maxsize=1)
def get_settings() -> AISettings:
    settings = AISettings()
    if not settings.internal_ai_api_key and os.getenv("PYTEST_CURRENT_TEST"):
        settings.internal_ai_api_key = _EPHEMERAL_TEST_AI_KEY
    return settings
