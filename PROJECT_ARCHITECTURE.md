# TruthLedger Project Architecture

## 1. High-Level Architecture

TruthLedger is structured as a modular monorepo running natively on Windows and WSL2 Ubuntu (zero Docker containers):

```
React 18 + Vite (5173)
        |  HTTPS / REST + JWT
        v
Express.js API Gateway (5000)
   |-----> PostgreSQL 18 (5432) via Prisma ORM 6.5.x
   |-----> Redis 8 (6379 in WSL2 Ubuntu) + BullMQ Workers
   |-----> FastAPI AI Detection Service (8000, X-Internal-API-Key)
   |         |-- ViT Image Detector (RTX 3050 CUDA / CPU)
   |         |-- VideoMAE Video Detector (RTX 3050 CUDA / CPU)
   |         |-- Wav2Vec2 Audio Detector (RTX 3050 CUDA / CPU)
   |         |-- FFmpeg 9.1 / FFprobe / OpenCV / ExifRead
   |-----> Hardhat / Polygon EVM RPC (8545) -> TruthLedgerRegistry.sol
   |-----> Mailpit Local SMTP (1025 / UI 8025)
   |-----> Private Evidence Storage (D:\TruthLedgerData\storage)
   |-----> Practical AI Tools:
             |-- n8n Workflow Automation (5678, HMAC webhooks)
             |-- MCP Server (Stdio/SDK, 7 controlled tools)
             |-- RAG Knowledge Assistant (8100, FAISS + MiniLM)
             |-- OpenClaw Restricted Monitor Adapter (human-approval gated)
```

## 2. Three-Pillar Verification Separation

TruthLedger intentionally separates three independent verification domains:

1. **AI Manipulation Assessment (Probabilistic):** Pretrained neural networks inspect statistical visual, spatio-temporal, or acoustic patterns. Borderline scores, zero-face videos, silent audio, and broadband noise are explicitly flagged as `UNCERTAIN` or `UNSUPPORTED`.
2. **SHA-256 Cryptographic Verification (Deterministic Byte Identity):** Streaming SHA-256 hashing checks whether two files contain identical bytes. It does not determine whether the original recording was authentic when first captured.
3. **Blockchain Fingerprinting (Tamper-Evident Timestamping):** `TruthLedgerRegistry.sol` records a 32-byte SHA-256 digest and block timestamp on-chain. Only mined transactions with confirmed receipts are marked `CONFIRMED`.

## 3. Storage Isolation (`C:` vs `D:`)

To preserve `C:` drive capacity and prevent exposing private uploads:
- Source code resides in `C:\Users\ARYAN POTE\OneDrive\Desktop\Activity 1`.
- Python virtual environment, model caches (`HF_HOME`), pre-cached weights (`models_cache`), evaluation datasets (`eval_samples`), private media uploads (`storage`), temp processing (`temp_processing`), PDF reports (`reports`), FAISS vector store (`rag_store`), logs (`logs`), and n8n user data (`n8n_data`) reside on `D:\TruthLedgerData\`.
