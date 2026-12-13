import os
import secrets
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT_DIR / ".env"


class RAGSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE) if ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    rag_service_port: int = 8100
    internal_rag_api_key: str = ""
    rag_store_dir: str = r"D:\TruthLedgerData\rag_store"
    hf_home: str = r"D:\TruthLedgerData\hf_cache"
    rag_embedding_model: str = "sentence-transformers/all-MiniLM-L6-v2"
    rag_llm_provider: str = "ollama"
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_model: str = ""
    min_similarity_score: float = 0.24


_EPHEMERAL_TEST_RAG_KEY = secrets.token_urlsafe(32)


@lru_cache(maxsize=1)
def get_rag_settings() -> RAGSettings:
    settings = RAGSettings()
    if not settings.internal_rag_api_key and os.getenv("PYTEST_CURRENT_TEST"):
        settings.internal_rag_api_key = _EPHEMERAL_TEST_RAG_KEY
    return settings
