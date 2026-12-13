import { RoleName } from "@prisma/client";
import { hasAnyRole } from "../middleware/auth";

const SENSITIVE_NESTED_KEYS = new Set([
  "sensitive_metadata",
  "sensitivemetadata",
  "storagepath",
  "working_copy_path",
  "workingcopypath",
  "gps",
  "gpslatitude",
  "gpslongitude",
  "latitude",
  "longitude",
  "location",
]);

export function stripSensitiveForensicFields(raw: unknown, seen = new WeakSet<object>()): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const cleanObject = (val: unknown): unknown => {
    if (!val || typeof val !== "object") return val;
    if (seen.has(val)) return undefined;
    seen.add(val);
    if (Array.isArray(val)) return val.map(cleanObject);
    const rec: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_NESTED_KEYS.has(k.toLowerCase())) continue;
      rec[k] = cleanObject(v);
    }
    return rec;
  };
  return cleanObject(raw) as Record<string, unknown>;
}

export function sanitizeForensicRecordForViewer(
  record: {
    id: string;
    evidenceId: string | null;
    mediaId: string;
    userId: string;
    analysisId: string | null;
    modality: string;
    status: string;
    queueJobId: string | null;
    progress: number;
    engineVersion: string | null;
    toolVersionsJson: unknown;
    originalSha256: string;
    workingCopySha256: string | null;
    originalModified: boolean;
    evidenceIntegrityStatus: string | null;
    metadataClassification: string | null;
    summaryClassification: string | null;
    summaryReason: string | null;
    metadataJson: unknown;
    sensitiveMetadataJson: unknown;
    indicatorsJson: unknown;
    timelineJson: unknown;
    spectrogramJson: unknown;
    limitationsJson: unknown;
    errorMessage: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    media?: {
      id: string;
      originalFilename: string;
      modality: string;
      detectedMime: string;
      claimedExtension: string | null;
      fileSizeBytes: bigint | number;
      sha256Hash: string;
    } | null;
  },
  viewerRole: RoleName
) {
  const canInspectSensitive = hasAnyRole(viewerRole, RoleName.INVESTIGATOR, RoleName.ADMIN);
  const rawSensitive =
    record.sensitiveMetadataJson && typeof record.sensitiveMetadataJson === "object"
      ? (record.sensitiveMetadataJson as Record<string, unknown>)
      : {};
  const hasGps = Boolean(rawSensitive.gps);

  const sensitiveMetadata = canInspectSensitive
    ? rawSensitive
    : {
        restricted: true,
        hasGpsTags: hasGps,
        gps: hasGps
          ? {
              redacted: true,
              reason: "GPS coordinates are restricted to INVESTIGATOR and ADMIN roles.",
            }
          : null,
      };

  return {
    id: record.id,
    evidenceId: record.evidenceId,
    mediaId: record.mediaId,
    userId: record.userId,
    analysisId: record.analysisId,
    modality: record.modality,
    status: record.status,
    queueJobId: record.queueJobId,
    progress: record.progress,
    engineVersion: record.engineVersion,
    toolVersions: record.toolVersionsJson,
    originalSha256: record.originalSha256,
    workingCopySha256: record.workingCopySha256,
    originalModified: record.originalModified,
    evidenceIntegrity: {
      evidenceId: record.evidenceId,
      originalSha256: record.originalSha256,
      workingCopySha256: record.workingCopySha256,
      originalModified: record.originalModified,
      status: record.evidenceIntegrityStatus || (record.originalModified ? "TAMPERED" : "PRESERVED"),
    },
    metadataClassification: record.metadataClassification,
    forensicSummary: {
      classification: record.summaryClassification,
      reason: record.summaryReason,
      supportsAuthenticityClaim: false,
      missingExifIsManipulationProof: false,
    },
    metadata: stripSensitiveForensicFields(record.metadataJson),
    sensitiveMetadata,
    sensitiveAccessGranted: canInspectSensitive,
    indicators: Array.isArray(record.indicatorsJson) ? record.indicatorsJson : [],
    timeline: Array.isArray(record.timelineJson) ? record.timelineJson : [],
    spectrogram: record.spectrogramJson ?? null,
    limitations: Array.isArray(record.limitationsJson) ? record.limitationsJson : [],
    errorMessage: record.errorMessage,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.media
      ? {
          media: {
            id: record.media.id,
            originalFilename: record.media.originalFilename,
            modality: record.media.modality,
            detectedMime: record.media.detectedMime,
            claimedExtension: record.media.claimedExtension,
            fileSizeBytes: Number(record.media.fileSizeBytes),
            sha256Hash: record.media.sha256Hash,
          },
        }
      : {}),
  };
}
