# TruthLedger Database Documentation

## Database Engine & ORM
- **DBMS:** PostgreSQL 18.6 (Native Windows service `postgresql-x64-18`, port `5432`)
- **ORM:** Prisma 6.5.x (`backend/prisma/schema.prisma`)

## Normalized Data Models (24 Models)

### Identity, Sessions & RBAC
- `Role`: Defines `USER`, `RESEARCHER`, `INVESTIGATOR`, `ADMIN`.
- `Permission` & `RolePermission`: Fine-grained capability codes mapped per role.
- `User`: Stores `email` (unique), `fullName`, `passwordHash` (Argon2id only), `roleId`, `emailVerified`, `isSuspended`, `isServiceAccount`, `twoFactorEnabled`, `twoFactorSecretEnc` (AES-256-GCM).
- `RefreshToken`: Stores SHA-256 `tokenHash`, `familyId` (for reuse detection), `ipAddress`, `userAgent`, `expiresAt`, `revokedAt`, `replacedById`.
- `RecoveryCode`: Argon2id-hashed single-use 2FA recovery codes.
- `EmailVerification` & `PasswordReset`: SHA-256-hashed one-time verification/reset tokens with expiration.

### Evidence, Hashing & AI Analysis
- `Media`: Private file metadata (`storagePath` outside webroot, `modality`, `detectedMime`, `claimedExtension`, `fileSizeBytes`, `sha256Hash`, `forensicsJson`, `metadataInconsistencies`).
- `MediaHash`: Cryptographic hash ledger (`sha256Hash`, `algorithm`, `isTrustedReference`, `label`).
- `AIModel`: Pretrained model catalog (`name`, `version`, `modality`, `architecture`, `license`, `checksumSha256`, `supportedFormats`, `knownLimitations`, `benchmarkJson`).
- `Analysis`: Job & inference state (`status`, `queueJobId`, `progress`, `prediction`, `confidence`, `fakeProbability`, `realProbability`, `uncertaintyStatus`, `uncertaintyReasons`, `processingTimeMs`, `deviceUsed`).
- `AnalysisFinding`: Granular indicators and video/audio timestamp findings (`timestampStartSec`, `timestampEndSec`, `severity`, `metadataJson`).

### Verification, Blockchain, Cases & Reports
- `Verification`: Hash comparison results (`submittedSha256`, `referenceSha256`, `matched`, `status`).
- `BlockchainRecord`: Smart contract anchoring (`sha256Hash`, `network`, `chainId`, `contractAddress`, `transactionHash`, `blockNumber`, `blockTimestamp`, `status`, `verifiedOnChainAt`).
- `InvestigationCase` & `Evidence`: Forensic case management and immutable chain-of-custody records.
- `Report`: Persisted report metadata (`reportCode`, separated `aiAssessmentJson`, `cryptoIntegrityJson`, `blockchainStatusJson`, `forensicsSummaryJson`, `limitationsText`, `pdfPath`).
- `ResearchDataset`: Researcher dataset tracking.

### Security, Auditing & Practical AI Integrations
- `AuditLog`: Immutable security/action audit trail (`actorUserId`, `actorType`, `action`, `resourceType`, `correlationId`, `status`).
- `Notification`: In-app and email/n8n alerts.
- `Integration` & `WorkflowExecution`: Live status and deduplicated (`eventId` unique) n8n workflow history.
- `RAGDocument` & `RAGChunk`: Documentation indexing metadata and access roles.
- `MCPExecution`: Logged MCP tool calls with duration and RBAC status.
- `AgentApprovalRequest`: Human-in-the-loop approval queue for restricted OpenClaw administrative actions.
