from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import faiss
import numpy as np
from app.config import ROOT_DIR, get_rag_settings

APPROVED_ROOT_DOCS = (
    "README.md",
    "PROJECT_TECHNICAL_DOCUMENTATION.md",
    "PROJECT_ARCHITECTURE.md",
    "API_DOCUMENTATION.md",
    "DATABASE_DOCUMENTATION.md",
    "AI_MODEL_DOCUMENTATION.md",
    "BLOCKCHAIN_DOCUMENTATION.md",
    "SECURITY_DOCUMENTATION.md",
    "TESTING_REPORT.md",
    "DEMO_SETUP_GUIDE.md",
)

CONFIDENTIAL_FILENAMES = {"SECURITY_DOCUMENTATION.md"}


class EmbeddingEngine:
    def __init__(self) -> None:
        self._model = None

    def _resolve_local_snapshot(self, model_id: str, hf_home: str) -> Path | None:
        safe_id = f"models--{model_id.replace('/', '--')}"
        model_root = Path(hf_home) / "hub" / safe_id
        snapshots_dir = model_root / "snapshots"
        ref_main = model_root / "refs" / "main"
        if ref_main.exists():
            rev = ref_main.read_text(encoding="utf-8", errors="ignore").strip()
            if rev and (snapshots_dir / rev).is_dir():
                return snapshots_dir / rev
        if not snapshots_dir.exists():
            return None
        candidates = sorted(p for p in snapshots_dir.iterdir() if p.is_dir())
        return candidates[-1] if candidates else None

    def _get_model(self):
        if self._model is None:
            settings = get_rag_settings()
            os.environ["HF_HOME"] = settings.hf_home
            from sentence_transformers import SentenceTransformer

            # Keep RAG embeddings on CPU to reserve 6 GB GPU VRAM for deepfake models.
            # Prefer cached local snapshot path with offline mode to avoid slow Hub checks.
            local_snap = self._resolve_local_snapshot(settings.rag_embedding_model, settings.hf_home)
            if local_snap is not None:
                os.environ.setdefault("HF_HUB_OFFLINE", "1")
                self._model = SentenceTransformer(str(local_snap), device="cpu", local_files_only=True)
            else:
                self._model = SentenceTransformer(settings.rag_embedding_model, device="cpu")
        return self._model

    def encode(self, texts: list[str]) -> np.ndarray:
        model = self._get_model()
        vecs = model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
        return np.asarray(vecs, dtype=np.float32)


embedding_engine = EmbeddingEngine()


def collect_approved_documents(docs_root: Path | None = None) -> list[dict[str, Any]]:
    base = docs_root or ROOT_DIR
    docs: list[dict[str, Any]] = []

    candidates: list[Path] = []
    for name in APPROVED_ROOT_DOCS:
        p = base / name
        if p.exists() and p.is_file():
            candidates.append(p)

    docs_dir = base / "docs"
    if docs_dir.exists() and docs_dir.is_dir():
        for p in sorted(docs_dir.rglob("*.md")):
            if p not in candidates:
                candidates.append(p)

    for p in candidates:
        content = p.read_text(encoding="utf-8", errors="ignore").strip()
        if not content:
            continue
        rel = str(p.relative_to(base)).replace("\\", "/")
        is_conf = p.name in CONFIDENTIAL_FILENAMES or "confidential" in p.name.lower()
        docs.append({
            "source_path": rel,
            "title": p.stem.replace("_", " "),
            "category": "security" if is_conf else "documentation",
            "is_confidential": is_conf,
            "allowed_roles": ["ADMIN", "INVESTIGATOR", "RESEARCHER"] if is_conf else ["USER", "RESEARCHER", "INVESTIGATOR", "ADMIN"],
            "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
            "content": content,
        })
    return docs


def chunk_markdown(text: str, max_chars: int = 560, overlap: int = 80) -> list[dict[str, Any]]:
    sections = re.split(r"\n(?=#{1,3}\s+)", text)
    chunks: list[dict[str, Any]] = []
    idx = 0
    for sec in sections:
        sec_clean = sec.strip()
        if not sec_clean:
            continue
        first_line = sec_clean.splitlines()[0]
        section_title = first_line.lstrip("# ").strip() if first_line.startswith("#") else "Overview"
        if len(sec_clean) <= max_chars:
            chunks.append({"chunk_index": idx, "section": section_title, "text": sec_clean})
            idx += 1
            continue

        start = 0
        while start < len(sec_clean):
            end = min(len(sec_clean), start + max_chars)
            slice_text = sec_clean[start:end].strip()
            if slice_text:
                chunks.append({"chunk_index": idx, "section": section_title, "text": slice_text})
                idx += 1
            if end == len(sec_clean):
                break
            start = max(start + 1, end - overlap)
    return chunks


def ingest_documents(
    store_dir: Path | None = None,
    docs_root: Path | None = None,
) -> dict[str, Any]:
    settings = get_rag_settings()
    target_dir = store_dir or Path(settings.rag_store_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    docs = collect_approved_documents(docs_root)
    chunk_records: list[dict[str, Any]] = []
    doc_manifest: list[dict[str, Any]] = []

    for doc in docs:
        doc_chunks = chunk_markdown(doc["content"])
        for c in doc_chunks:
            chunk_records.append({
                "source_path": doc["source_path"],
                "title": doc["title"],
                "category": doc["category"],
                "is_confidential": doc["is_confidential"],
                "allowed_roles": doc["allowed_roles"],
                "section": c["section"],
                "chunk_index": c["chunk_index"],
                "text": c["text"],
            })
        doc_manifest.append({
            "source_path": doc["source_path"],
            "title": doc["title"],
            "category": doc["category"],
            "is_confidential": doc["is_confidential"],
            "allowed_roles": doc["allowed_roles"],
            "sha256": doc["sha256"],
            "chunk_count": len(doc_chunks),
        })

    if chunk_records:
        texts = [c["text"] for c in chunk_records]
        embeddings = embedding_engine.encode(texts)
        dim = embeddings.shape[1]
        index = faiss.IndexFlatIP(dim)
        index.add(embeddings)
        faiss.write_index(index, str(target_dir / "truthledger.faiss"))
    else:
        dim = 384
        index = faiss.IndexFlatIP(dim)
        faiss.write_index(index, str(target_dir / "truthledger.faiss"))

    (target_dir / "chunks.json").write_text(json.dumps(chunk_records, indent=2), encoding="utf-8")
    (target_dir / "manifest.json").write_text(json.dumps(doc_manifest, indent=2), encoding="utf-8")

    return {
        "documents_indexed": len(doc_manifest),
        "chunks_indexed": len(chunk_records),
        "embedding_model": settings.rag_embedding_model,
        "store_dir": str(target_dir),
        "manifest": doc_manifest,
    }
