from __future__ import annotations

import hmac
import json
import sys
from pathlib import Path
from typing import Any

import faiss
import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, status
from pydantic import BaseModel, Field

RAG_APP_ROOT = Path(__file__).resolve().parents[1]
if str(RAG_APP_ROOT) not in sys.path:
    sys.path.insert(0, str(RAG_APP_ROOT))

from app.config import get_rag_settings
from app.ingest import embedding_engine, ingest_documents

app = FastAPI(
    title="TruthLedger RAG Knowledge Assistant",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

PROBABILISTIC_DISCLAIMER = (
    "Note: AI manipulation detection in TruthLedger is probabilistic and provides analytical "
    "indicators only; it cannot independently prove that any media file is 100% authentic."
)


def verify_internal_key(x_internal_api_key: str | None = Header(default=None)) -> None:
    settings = get_rag_settings()
    if (
        not settings.internal_rag_api_key
        or not x_internal_api_key
        or not hmac.compare_digest(x_internal_api_key, settings.internal_rag_api_key)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized internal RAG access",
        )


class QueryRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=1000)
    top_k: int = Field(default=4, ge=1, le=8)
    user_role: str = Field(default="USER")


def _load_store(store_dir: Path) -> tuple[faiss.Index | None, list[dict[str, Any]], list[dict[str, Any]]]:
    idx_path = store_dir / "truthledger.faiss"
    chunks_path = store_dir / "chunks.json"
    manifest_path = store_dir / "manifest.json"
    if not idx_path.exists() or not chunks_path.exists():
        return None, [], []
    index = faiss.read_index(str(idx_path))
    chunks = json.loads(chunks_path.read_text(encoding="utf-8"))
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else []
    return index, chunks, manifest


def _check_ollama_status() -> dict[str, Any]:
    settings = get_rag_settings()
    if not settings.ollama_model:
        return {"available": False, "reason": "OLLAMA_MODEL not configured"}
    try:
        r = httpx.get(f"{settings.ollama_base_url}/api/tags", timeout=2.0)
        if r.status_code == 200:
            models = [m.get("name") for m in r.json().get("models", [])]
            return {
                "available": settings.ollama_model in models or len(models) > 0,
                "models": models,
                "configured_model": settings.ollama_model,
            }
        return {"available": False, "reason": f"HTTP {r.status_code}"}
    except (httpx.HTTPError, ValueError, KeyError):
        return {"available": False, "reason": "Ollama LLM service unavailable"}


def query_rag_store(
    question: str,
    user_role: str = "USER",
    top_k: int = 4,
    store_dir: Path | None = None,
) -> dict[str, Any]:
    settings = get_rag_settings()
    target_dir = store_dir or Path(settings.rag_store_dir)
    index, chunks, _manifest = _load_store(target_dir)

    if index is None or not chunks:
        ingest_documents(store_dir=target_dir)
        index, chunks, _manifest = _load_store(target_dir)

    if index is None or not chunks:
        return {
            "available": True,
            "grounded": False,
            "generation_mode": "no-documents",
            "answer": (
                "No TruthLedger documentation has been indexed yet. Please run document ingestion first.\n\n"
                + PROBABILISTIC_DISCLAIMER
            ),
            "citations": [],
        }

    q_vec = embedding_engine.encode([question])
    search_k = min(len(chunks), max(top_k * 3, 10))
    scores, indices = index.search(q_vec, search_k)

    role_upper = user_role.upper()
    hits: list[dict[str, Any]] = []
    for score, idx in zip(scores[0], indices[0]):
        if idx < 0 or idx >= len(chunks):
            continue
        chunk = chunks[idx]
        if role_upper not in chunk.get("allowed_roles", []):
            continue
        if float(score) < settings.min_similarity_score:
            continue
        hits.append({
            "source_path": chunk["source_path"],
            "title": chunk["title"],
            "section": chunk["section"],
            "score": round(float(score), 4),
            "excerpt": chunk["text"][:450],
            "full_text": chunk["text"],
        })
        if len(hits) >= top_k:
            break

    if not hits:
        return {
            "available": True,
            "grounded": False,
            "generation_mode": "honest-fallback",
            "answer": (
                "I could not find grounded information answering your question in the authorized TruthLedger "
                "documentation currently indexed. Try rephrasing or asking about deepfake detection, SHA-256 "
                "verification, blockchain anchoring, digital forensics, API endpoints, or security architecture.\n\n"
                + PROBABILISTIC_DISCLAIMER
            ),
            "citations": [],
        }

    context_block = "\n\n".join(
        f"[{i+1}] ({h['source_path']} - {h['section']}):\n{h['full_text']}"
        for i, h in enumerate(hits)
    )

    ollama_status = _check_ollama_status()
    answer_text: str | None = None
    generation_mode = "extractive-grounded"

    if ollama_status.get("available") and settings.ollama_model:
        prompt = (
            "You are TruthLedger Assistant. Answer ONLY using the provided TruthLedger documentation excerpts. "
            "If the excerpts do not answer part of the question, state what is unknown. Always explain that "
            "AI detection results are probabilistic and cannot independently prove authenticity.\n\n"
            f"Context:\n{context_block}\n\nQuestion: {question}\n\nAnswer:"
        )
        try:
            resp = httpx.post(
                f"{settings.ollama_base_url}/api/generate",
                json={"model": settings.ollama_model, "prompt": prompt, "stream": False},
                timeout=25.0,
            )
            if resp.status_code == 200 and resp.json().get("response"):
                answer_text = resp.json()["response"].strip()
                generation_mode = f"ollama:{settings.ollama_model}"
        except (httpx.HTTPError, ValueError, KeyError):
            answer_text = None

    if not answer_text:
        bullets = "\n".join(
            f"- **{h['title']} ({h['section']})** [{h['source_path']}, score={h['score']}]: {h['excerpt']}"
            for h in hits
        )
        answer_text = (
            "Based on the retrieved TruthLedger documentation:\n\n"
            f"{bullets}\n\n"
            f"{PROBABILISTIC_DISCLAIMER}\n"
            "(Generative LLM provider is not configured/running locally; showing grounded excerpts directly from verified documentation.)"
        )

    citations = [
        {
            "source_path": h["source_path"],
            "title": h["title"],
            "section": h["section"],
            "score": h["score"],
            "excerpt": h["excerpt"],
        }
        for h in hits
    ]

    return {
        "available": True,
        "grounded": True,
        "generation_mode": generation_mode,
        "llm_status": ollama_status,
        "answer": answer_text,
        "citations": citations,
    }


@app.get("/health")
def health() -> dict[str, Any]:
    settings = get_rag_settings()
    store_dir = Path(settings.rag_store_dir)
    _idx, chunks, manifest = _load_store(store_dir)
    return {
        "status": "ok",
        "service": "truthledger-rag-service",
        "embedding_model": settings.rag_embedding_model,
        "documents_indexed": len(manifest),
        "chunks_indexed": len(chunks),
        "ollama": _check_ollama_status(),
    }


@app.post("/internal/rag/ingest", dependencies=[Depends(verify_internal_key)])
def ingest_endpoint() -> dict[str, Any]:
    return ingest_documents()


@app.post("/internal/rag/query", dependencies=[Depends(verify_internal_key)])
def query_endpoint(payload: QueryRequest) -> dict[str, Any]:
    return query_rag_store(
        question=payload.question,
        user_role=payload.user_role,
        top_k=payload.top_k,
    )
