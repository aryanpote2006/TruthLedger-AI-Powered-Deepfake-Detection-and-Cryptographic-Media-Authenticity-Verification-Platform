# TruthLedger — Evidence Preservation & Digital Forensics Policy

**Effective Version:** `1.0.0` (`truthledger-forensics-1.0.0`)

---

## 1. Original Evidence Immutability Guarantee

1. **Private Ingestion Isolation:** Uploaded files are written immediately to `D:\TruthLedgerData\storage\evidence` using server-generated UUID filenames (`crypto.randomUUID() + sanitizedExtension`). Public frontend directories never store or serve evidence files directly, and private filesystem paths (`storagePath`, `working_copy_path`) are stripped from all public API responses.
2. **Pre-Analysis Digest Lock:** Streaming SHA-256 digests (`1 MB` chunks) are computed directly on ingestion and recorded in PostgreSQL (`Media.sha256Hash` and `ForensicRecord.originalSha256`).
3. **Working-Copy Execution:** Python forensic analyzers (`preserve_evidence_working_copy`) never open original files for writing. They clone evidence to an isolated temporary directory under `D:\TruthLedgerData\temp_processing\tl_forensics_*`, hash the clone (`working_copy_sha256`), execute inspection against the working copy, re-hash the untouched source afterwards (`original_after_sha256 == original_sha256`), and remove the working directory deterministically inside `finally:`.
4. **Pre-Processing Tamper Abort:** Before any BullMQ forensic worker processes stored media (`processForensicJob`), Express re-computes `sha256FileStream(media.storagePath)` and compares it against `media.sha256Hash`. Any mismatch halts execution immediately via `UnrecoverableError`, marks `originalModified = true`, and sets `evidenceIntegrityStatus = "PRE_ANALYSIS_HASH_MISMATCH"`.

---

## 2. Sensitive Metadata Access Control & Privacy Policy

- **Segregated Storage:** Decoded geolocation coordinates (`latitude`, `longitude`, `altitude_m`, timestamp, map datum) extracted from EXIF GPS IFDs are segregated into `ForensicRecord.sensitiveMetadataJson` and excluded from `Media.forensicsJson` and unprivileged `Analysis.rawResultJson`.
- **Least-Privilege Redaction:**
  - `USER` and `RESEARCHER` roles receive metadata presence indicators (`has_gps_tags: true`) with redacted values (`{ redacted: true, reason: "GPS coordinates are restricted to INVESTIGATOR and ADMIN roles." }`) across API endpoints (`/api/v1/forensics/:id`, `/metadata`) and exported PDFs.
  - Full GPS readout is authorized strictly for `INVESTIGATOR` (`media:read_all` / `cases:manage`) and `ADMIN` roles on records they are authorized to access, and every sensitive read generates an `AuditLog` (`FORENSIC_RECORD_VIEWED`).
- **Cross-User Denial:** Ownership validation rejects requests targeting another user's forensic records, timelines, metadata, or PDF reports with `403 FORBIDDEN`.

---

## 3. Chain-of-Custody & Epistemic Interpretation Standards

- Every forensic inspection records `evidenceId`, `engineVersion`, `toolVersions` (Python, Pillow, ExifRead, OpenCV, NumPy, SciPy, Librosa, SoundFile, FFmpeg/FFprobe), UTC `startedAt` / `completedAt`, and `AuditLog` events (`FORENSICS_*_TRIGGERED`, `FORENSIC_RECORD_VIEWED`, `FORENSIC_REPORT_GENERATED`, `STANDALONE_FORENSIC_PDF_EXPORTED`).
- Automated metadata absence (such as missing camera EXIF) is classified strictly as `ABSENT` / `INFO` / `INSUFFICIENT_METADATA` and never treated as proof of forgery.
- Cryptographic matching (`SHA-256`) and blockchain registration establish byte consistency over time rather than truthfulness or real-world capture provenance. TruthLedger reports NEVER claim `"100% Authentic"` or `"Guaranteed Genuine"`.
