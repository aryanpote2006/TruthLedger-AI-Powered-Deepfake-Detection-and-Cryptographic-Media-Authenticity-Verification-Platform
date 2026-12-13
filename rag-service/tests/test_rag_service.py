from __future__ import annotations

import os
import sys
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

RAG_APP_ROOT = Path(__file__).resolve().parents[1]
if str(RAG_APP_ROOT) not in sys.path:
    sys.path.insert(0, str(RAG_APP_ROOT))

import pytest
from app.ingest import embedding_engine, ingest_documents
from app.main import app, query_rag_store
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def sample_rag_env(tmp_path_factory):
    base = tmp_path_factory.mktemp("rag_suite")
    docs_dir = base / "docs_src"
    (docs_dir / "docs").mkdir(parents=True)
    store_dir = base / "rag_store"

    (docs_dir / "README.md").write_text(
        "# TruthLedger Overview\n\n"
        "TruthLedger combines deepfake AI models, SHA-256 cryptographic hashing, and Solidity blockchain "
        "verification. AI predictions are probabilistic and cannot independently prove authenticity.",
        encoding="utf-8",
    )
    (docs_dir / "API_DOCUMENTATION.md").write_text(
        "# API Endpoints\n\n"
        "Use POST /api/v1/verification/compare to compare SHA-256 digests against trusted references.",
        encoding="utf-8",
    )
    (docs_dir / "SECURITY_DOCUMENTATION.md").write_text(
        "# Security Architecture\n\n"
        "Internal service keys use X-Internal-API-Key HMAC validation and Argon2id password hashing.",
        encoding="utf-8",
    )
    stats = ingest_documents(store_dir=store_dir, docs_root=docs_dir)
    return {"store_dir": store_dir, "stats": stats}


def test_rag_document_ingestion_counts(sample_rag_env):
    stats = sample_rag_env["stats"]
    assert stats["documents_indexed"] == 3
    assert stats["chunks_indexed"] >= 3
    assert (sample_rag_env["store_dir"] / "truthledger.faiss").exists()


def test_rag_embedding_generation_shape():
    vecs = embedding_engine.encode(["TruthLedger deepfake detection"])
    assert vecs.shape[0] == 1
    assert vecs.shape[1] == 384


def test_rag_relevant_retrieval_and_source_citations(sample_rag_env):
    res = query_rag_store(
        question="Which API endpoint compares SHA-256 digests?",
        user_role="USER",
        store_dir=sample_rag_env["store_dir"],
    )
    assert res["grounded"] is True
    assert len(res["citations"]) >= 1
    assert any("API_DOCUMENTATION.md" in c["source_path"] for c in res["citations"])
    assert "probabilistic" in res["answer"].lower()


def test_rag_confidential_document_role_restriction(sample_rag_env):
    res_user = query_rag_store(
        question="What password hashing and X-Internal-API-Key header does security architecture use?",
        user_role="USER",
        store_dir=sample_rag_env["store_dir"],
    )
    assert all(c["source_path"] != "SECURITY_DOCUMENTATION.md" for c in res_user["citations"])

    res_admin = query_rag_store(
        question="What password hashing and X-Internal-API-Key header does security architecture use?",
        user_role="ADMIN",
        store_dir=sample_rag_env["store_dir"],
    )
    assert res_admin["grounded"] is True
    assert any(c["source_path"] == "SECURITY_DOCUMENTATION.md" for c in res_admin["citations"])


def test_rag_unknown_question_honest_fallback(sample_rag_env):
    res = query_rag_store(
        question="What is the recipe for medieval chocolate cookies?",
        user_role="USER",
        store_dir=sample_rag_env["store_dir"],
    )
    assert res["grounded"] is False
    assert res["citations"] == []
    assert "could not find grounded information" in res["answer"].lower()


def test_rag_http_internal_auth():
    client = TestClient(app)
    unauth = client.post("/internal/rag/query", json={"question": "test query"})
    assert unauth.status_code == 401
    assert client.get("/openapi.json").status_code == 404
    assert client.get("/docs").status_code == 404
    health = client.get("/health")
    assert health.status_code == 200


def test_rag_unrecognized_role_cannot_access_confidential(sample_rag_env):
    res = query_rag_store(
        question="What password hashing and X-Internal-API-Key header does security architecture use?",
        user_role="GUEST_UNKNOWN",
        store_dir=sample_rag_env["store_dir"],
    )
    assert all(c["source_path"] != "SECURITY_DOCUMENTATION.md" for c in res["citations"])
