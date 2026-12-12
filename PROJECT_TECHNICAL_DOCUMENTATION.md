# TruthLedger Project Technical Documentation

**Tagline:** Verify What's Real. Protect What's Authentic.

## 1. Executive Summary
TruthLedger is a full-stack digital media verification platform combining:
- **Multi-Modal Deepfake Detection** (PyTorch + Hugging Face Transformers on CUDA/CPU)
- **SHA-256 Cryptographic Fingerprinting** (streaming SHA-256 verification and comparison)
- **Digital Forensics** (binary magic-byte checks, EXIF/PNG chunk inspection, FFprobe video/audio stream metadata)
- **Blockchain Anchoring** (Solidity `0.8.24` + OpenZeppelin smart contract on Hardhat/Polygon)
- **Practical AI Tools** (n8n workflow automation, Model Context Protocol server, FAISS/SentenceTransformers RAG assistant, and restricted OpenClaw administrative monitoring adapter)

## 2. Technology Stack Summary
| Layer | Technologies |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, Lucide React, React Router, TanStack Query, Axios, React Hook Form, Zod, Recharts, Framer Motion |
| Backend Gateway | Node.js 24, Express.js, TypeScript, Prisma ORM 6.5.x, PostgreSQL 18.6, JWT, Argon2id, Otplib (2FA), PDFKit, Swagger/OpenAPI |
| Background Queues | Redis 8.0.5 (WSL2 Ubuntu), BullMQ |
| AI & Forensics | Python 3.12, FastAPI, PyTorch `cu126` (RTX 3050 6 GB), Transformers, OpenCV 4.14, FFmpeg 9.1, Librosa, ExifRead |
| Blockchain | Solidity 0.8.24, Hardhat, OpenZeppelin, ethers.js v6 |
| Email | Nodemailer + Mailpit (`1025` SMTP / `8025` UI) |
| Practical AI | n8n, `@modelcontextprotocol/sdk`, FAISS + `all-MiniLM-L6-v2` (RAG), OpenClaw restricted adapter |

## 3. Core Functional Modules (1–13)
1. **Authentication & RBAC:** Registration, Argon2id hashing, email verification, password reset, JWT access + rotating SHA-256 refresh tokens with reuse detection, TOTP 2FA + Argon2id recovery codes, session revocation, and 4 server-enforced roles (`USER`, `RESEARCHER`, `INVESTIGATOR`, `ADMIN`).
2. **Image Deepfake Detection:** Magic-byte validation, EXIF/PNG analysis, OpenCV face localization context, `ViTForImageClassification` inference, flat-variance and borderline uncertainty handling.
3. **Video Deepfake Detection:** FFprobe stream probing, multi-window 16-frame sampling, Haar face presence checks, `VideoMAEForVideoClassification` temporal inference, timestamped segment findings, zero-face and inter-window variance uncertainty guards.
4. **Audio Deepfake Detection:** 16 kHz mono normalization via `soundfile`/`librosa`/`ffmpeg`, RMS/active-speech/spectral-flatness guards (never classifying silence or broadband noise as confidently real/fake), windowed `Wav2Vec2ForSequenceClassification` inference.
5. **SHA-256 Verification:** Streaming 1 MB chunk hashing, `MediaHash` storage, duplicate detection, and byte-level `Verification` comparisons.
6. **Blockchain Verification:** Real mined transactions against `TruthLedgerRegistry.sol` (`Ownable`, `Pausable`), no simulated confirmations.
7. **Digital Forensics:** Non-destructive metadata extraction and inconsistency flagging without altering original uploads.
8. **Report Generation:** PDFKit reports keeping AI, SHA-256, Blockchain, and Forensics clearly separated without ever claiming "100% Authentic".
9. **Admin Dashboard:** Real PostgreSQL aggregations, user suspension, role management, queue & GPU VRAM monitoring, audit logs.
10. **n8n Automation:** Analysis completion notification, suspicious media alert, and daily operational summary with HMAC signatures and `eventId` deduplication.
11. **MCP Server:** 7 RBAC-checked tools (`get_system_health`, `get_analysis_status`, `get_analysis_report`, `verify_file_hash`, `get_ai_model_information`, `get_blockchain_record`, `get_analysis_statistics`) logged to `MCPExecution`.
12. **RAG Knowledge Assistant:** FAISS vector index over TruthLedger docs with role-based filtering of confidential security docs and honest fallback when ungrounded.
13. **OpenClaw Agent Adapter:** Restricted service account monitoring with human-approval gating (`AgentApprovalRequest`) and accurate `BLOCKED` status if OpenClaw is not running locally.
