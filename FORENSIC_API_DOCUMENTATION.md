# TruthLedger — Digital Forensics API Documentation

**Base Gateway Prefix:** `/api/v1/forensics` (Express API Gateway on port `5000`, JWT Bearer Authentication required)  
**Internal Service Prefix:** `/internal/forensics/*` & `/api/v1/forensics/*` on FastAPI (`8000`, `X-Internal-API-Key` required — never exposed publicly)

---

## 1. Authentication & Authorization Matrix

| Role | View/Inspect Own Media | View Other Users' Forensics | Read Sensitive GPS Coordinates | Export 12-Section PDF |
|---|---|---|---|---|
| `USER` | Allowed | Denied (`403 FORBIDDEN`) | Redacted (`gps.redacted: true`) | Own Records (GPS Redacted) |
| `RESEARCHER` | Allowed | Denied (`403 FORBIDDEN`) | Redacted (`gps.redacted: true`) | Own Records (GPS Redacted) |
| `INVESTIGATOR` | Allowed | Allowed (`media:read_all`) | Allowed (`sensitiveAccessGranted: true`) | Allowed |
| `ADMIN` | Allowed | Allowed | Allowed (`sensitiveAccessGranted: true`) | Allowed |

---

## 2. Express Gateway Endpoints (`/api/v1/forensics`)

### `POST /api/v1/forensics/image`
### `POST /api/v1/forensics/video`
### `POST /api/v1/forensics/audio`

Trigger CPU-isolated digital forensics inspection from either an already-uploaded private `mediaId` or a direct multipart file upload (`file`).

- **Content-Type:** `application/json` (`{ mediaId, analysisId?, sync? }`) or `multipart/form-data` (`file`, optional `sync`)
- **Size Ceilings:** Image `25 MB`, Audio `50 MB`, Video `250 MB`
- **Signature Validation:** Enforces magic-byte inspection; returns `415 UNSUPPORTED_MEDIA_SIGNATURE` for spoofed headers or `400 MODALITY_MISMATCH` if a media signature does not match the endpoint modality.
- **Processing Mode:**
  - `sync=true`: Executes immediately via CPU FastAPI worker and returns HTTP `200` with completed `forensicRecord`.
  - Default (`sync=false` / omitted): Enqueues a `forensics-{modality}` job on BullMQ (`image-analysis`, `video-analysis`, or `audio-analysis` queue), checks duplicate active jobs, and returns HTTP `202` with `forensicRecord`, `queue`, and `jobId`.

### `GET /api/v1/forensics`
Lists recent `ForensicRecord` entries visible to the authenticated user (scoped by `userId`, or all users for `ADMIN` / `INVESTIGATOR`). Supports optional `?modality=IMAGE|VIDEO|AUDIO`.

### `GET /api/v1/forensics/:id`
Resolves a record by `ForensicRecord.id`, linked `analysisId`, or `mediaId`. Returns sanitized `forensicRecord` with:
- `evidenceIntegrity` (`evidenceId`, `originalSha256`, `workingCopySha256`, `originalModified`, `status`)
- `forensicSummary` (`classification`, `reason`, `supportsAuthenticityClaim: false`, `missingExifIsManipulationProof: false`)
- `metadata`, role-gated `sensitiveMetadata`, `indicators`, `timeline`, `spectrogram`, `toolVersions`, and `limitations`.
- Emits `FORENSIC_RECORD_VIEWED` `AuditLog` entry. Never returns host `storagePath` or `workingCopyPath`.

### `GET /api/v1/forensics/:id/timeline`
Returns source-anchored video timeline events (`timestamp_sec`, `frame_index`, `event`, `indicator`, `severity`, `evidence`, `explanation`) and `sampledFrames` alongside `evidenceIntegrity`.

### `GET /api/v1/forensics/:id/metadata`
Returns structured per-field metadata availability (`EXTRACTED | MISSING | UNSUPPORTED | INVALID | UNAVAILABLE`), `metadataClassification`, role-gated `sensitiveMetadata` (`gps`), and `toolVersions`. Audits metadata inspections (`FORENSIC_RECORD_VIEWED`).

### `POST /api/v1/forensics/:id/report`
Exports a **12-Section PDF Forensic Verification Report**:
- If linked to an `analysisId`, invokes `generateAnalysisReport` and returns `201` with report download metadata.
- If standalone (forensic-only), streams generated `%PDF-` directly (`application/pdf`, `TL-FOR-*.pdf`), respecting viewer GPS redaction authorization.

---

## 3. FastAPI Internal Endpoints (`127.0.0.1:8000`)

Protected by `verify_internal_key` (`X-Internal-API-Key` constant-time digest check):
- `POST /internal/forensics/image` (and `/api/v1/forensics/image`)
- `POST /internal/forensics/video` (and `/api/v1/forensics/video`)
- `POST /internal/forensics/audio` (and `/api/v1/forensics/audio`)
- `POST /internal/forensics/local/{modality}` — Restricts local file path resolution strictly to `eval_samples_dir` and `D:\TruthLedgerData\storage` (`403 FORBIDDEN` on path traversal attempts).
