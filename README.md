# TruthLedger

**Verify What's Real. Protect What's Authentic.**

TruthLedger is a full-stack AI-powered deepfake detection, SHA-256 cryptographic fingerprinting, digital forensics, and Solidity blockchain verification platform built natively for Windows + WSL2 (zero Docker).

## Three Independent Verification Pillars

1. **AI Manipulation Assessment (Probabilistic):** Pretrained PyTorch/Transformers models (`ViTForImageClassification` for Images, `VideoMAEForVideoClassification` for Video, `Wav2Vec2ForSequenceClassification` for Audio) with GPU memory-aware lazy loading, CPU fallback, and explicit uncertainty thresholds (`UNCERTAIN` / `UNSUPPORTED` for non-face/flat images, zero-face videos, silence, and broadband noise).
2. **SHA-256 Cryptographic Verification (Byte Identity):** Streaming SHA-256 computation detects even single-bit file modifications against trusted references.
3. **Blockchain Anchoring (Tamper-Evident Timestamping):** `TruthLedgerRegistry.sol` (Solidity `0.8.24` + OpenZeppelin) records 32-byte SHA-256 fingerprints on Hardhat (`31337`) and Polygon-compatible networks.

> TruthLedger never claims `"100% Authentic"`. AI detection is probabilistic, SHA-256 proves byte identity relative to a reference, and blockchain proves when a digest was anchored—not whether the original content was truthful.

## Project Structure

- `frontend/` — React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, TanStack Query, Recharts, Framer Motion
- `backend/` — Node.js, Express, TypeScript, Prisma ORM 6.5.x, PostgreSQL 18, BullMQ, JWT + Argon2id + 2FA, PDFKit, Swagger
- `ai-service/` — Python 3.12, FastAPI, PyTorch `cu126`, Transformers, OpenCV 4.14, FFmpeg 9.1, Librosa, ExifRead
- `blockchain/` — Solidity 0.8.24, Hardhat, OpenZeppelin, ethers.js v6
- `mcp-server/` — Model Context Protocol server exposing 7 RBAC-protected TruthLedger tools + client demo
- `rag-service/` — FAISS + `all-MiniLM-L6-v2` RAG knowledge assistant with role-filtered citations
- `n8n/` — Three workflow templates (Analysis Notification, Suspicious Media Alert, Daily Summary)
- `scripts/` — `start-truthledger.ps1` and `stop-truthledger.ps1` native Windows/WSL2 automation

## Quick Start

See [DEMO_SETUP_GUIDE.md](DEMO_SETUP_GUIDE.md) and [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md).
