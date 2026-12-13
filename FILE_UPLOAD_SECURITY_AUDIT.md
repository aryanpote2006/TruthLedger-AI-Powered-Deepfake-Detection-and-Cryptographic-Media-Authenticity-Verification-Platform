# TruthLedger — File Upload & Private Evidence Storage Security Audit

**Date:** 2026-12-13  
**Scope:** Multer disk staging, magic-byte inspection, path containment, forensic working copies, and report PDF isolation (`D:\TruthLedgerData`).

---

## 1. Security Controls Audited & Hardened

| Finding | Component | Issue Addressed | Remediation Implemented | Status |
|---|---|---|---|---|
| **TL-P9-010** | `forensics.ts`, `cases.ts`, `forensicPrivacy.ts` | Forensics error `catch` deleted newly saved vault `Media` file leaving orphan DB row; unverified cross-tenant `analysisId`/case evidence links; partial GPS stripping | Removed destructive unlink of committed `Media` on post-DB error; enforced `analysis.mediaId === media.id` & owner checks; implemented recursive `SENSITIVE_NESTED_KEYS` scrubber for GPS/EXIF location tags | **Fixed Issue** |
| **TL-P9-011** | `forensicsProcessor.ts`, `analysisProcessor.ts`, `aiClient.ts` | Skipped post-forensics & pre-AI original disk hash checks; `workingCopySha` mismatch reported `"PRESERVED"`; `aiClient` buffered up to 250 MB into Node heap | Re-computed streaming SHA-256 pre-AI and post-forensics (`WORKING_COPY_HASH_MISMATCH` on alteration); migrated `aiClient` uploads to native `fs.openAsBlob` streaming | **Fixed Issue** (`R04` verified `originalSha256 === media_sha256`) |
| **TL-P9-020** | `media.ts`, `reports.ts`, `reportService.ts`, `securityHelpers.ts` | Null bytes (`\x00`) in uploaded filenames caused unhandled errors; missing `lstatSync` symlink rejection before read/download; standalone forensic PDFs never cleaned up | Added `hasControlOrNullByte`, `sanitizeFilename`, and `assertContainedFile` (`lstatSync` symlink check + `realpathSync` root check); added unique `Report(analysisId, version)` constraint; sanitized M4A location metadata | **Fixed Issue** (`S08`, `S09`, `S10`, `S11`) |

## 2. Upload Validation & Evidence Custody Rules
1. **Extension & Signature Inspection:** Uploads are size-capped per modality (`25 MB` image, `250 MB` video, `50 MB` audio, `25 MB` verification comparison) and inspected via file header magic bytes (`magicBytes.ts` in Node.js + `inspect_magic_bytes` in AI service). Executable payloads renamed `.jpg` (e.g. `MZ` header) are rejected with HTTP `415 UNSUPPORTED_MEDIA_TYPE` (`S08`). Valid mismatched media extensions (e.g., PNG saved with `.jpg`) remain flagged with `extensionMismatch: true` for forensic reporting per Phase 5–6 requirements.
2. **Storage Location:** Originals stay in private vault `D:\TruthLedgerData\storage\evidence`, completely outside Vite static assets (`frontend/`).
3. **Forensic Isolation:** Digital forensics clones the file into a temporary working copy inside `D:\TruthLedgerData\temp_processing` (`preserve_evidence_working_copy`) and verifies post-run SHA-256 identity with the original evidence.

## 3. Accepted Limitations
- **Accepted Limitation:** On Windows, evidence files are protected by host OS ACLs without application-layer AEAD envelope encryption on disk. Full-disk encryption (BitLocker) + service-account folder ACLs remain deployment prerequisites.
- **Not Tested:** Antivirus / malware-engine scanning of polyglot media containers (clamd/AMSI is outside TruthLedger's current architecture).
