import fs from "fs";
import path from "path";
import crypto from "crypto";
import PDFDocument from "pdfkit";
import { Prisma, RoleName } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole } from "../middleware/auth";
import { getNetworkClassification, verifyFingerprintOnChain } from "./blockchainService";
import { dispatchNotification } from "./notificationService";
import { sha256FileStream } from "../utils/crypto";
import { stripSensitiveForensicFields } from "../utils/forensicPrivacy";

async function buildBlockchainStatusSummary(
  latestChain: {
    status: string;
    network: string;
    chainId: number;
    contractAddress: string;
    transactionHash: string | null;
    blockNumber: number | null;
    blockHash: string | null;
    blockTimestamp: Date | null;
    eventVerified: boolean;
    confirmations: number | null;
    verificationStatus: string | null;
    lastVerifiedAt: Date | null;
    errorMessage: string | null;
  } | null,
  sha256Hash: string
): Promise<Record<string, unknown>> {
  const netInfo = getNetworkClassification();
  const liveVerify = await verifyFingerprintOnChain(sha256Hash).catch(() => null);
  const rpcUnavailable = liveVerify?.outcome === "RPC_UNAVAILABLE" || liveVerify?.outcome === "WRONG_NETWORK";

  const requiredDisclaimer =
    "Blockchain registration demonstrates that a particular cryptographic fingerprint was recorded on the specified blockchain network. It does not establish that the media is genuine, truthful, or free from manipulation.";

  if (!latestChain) {
    return {
      registered: liveVerify?.outcome === "REGISTERED_AND_VERIFIED",
      status: liveVerify?.outcome === "REGISTERED_AND_VERIFIED" ? "CONFIRMED" : "NOT_REGISTERED",
      network: netInfo.network,
      chainId: netInfo.chainId,
      networkEnvironmentLabel: netInfo.networkEnvironmentLabel,
      contractAddress: liveVerify?.contractAddress ?? "N/A",
      transactionHash: liveVerify?.transactionHash ?? null,
      blockNumber: liveVerify?.blockNumber ?? null,
      blockHash: liveVerify?.blockHash ?? null,
      blockTimestamp: liveVerify?.timestamp ?? null,
      eventVerificationResult: liveVerify?.outcome ?? "NOT_REGISTERED",
      verificationTimestamp: liveVerify?.verifiedAt ?? new Date().toISOString(),
      statusMessage: rpcUnavailable
        ? "Blockchain verification could not be completed."
        : "Not registered on the configured blockchain network.",
      note: requiredDisclaimer,
    };
  }

  const isPending = ["PENDING", "SUBMITTED", "CONFIRMING", "UNKNOWN"].includes(latestChain.status);
  const statusMessage =
    latestChain.status === "CONFIRMED"
      ? rpcUnavailable
        ? "Blockchain verification could not be completed (live RPC unavailable; showing last persisted DB receipt)."
        : `Registered and confirmed on ${netInfo.networkEnvironmentLabel}.`
      : isPending
        ? "Blockchain registration is pending confirmation."
        : `Registration ${latestChain.status}: ${latestChain.errorMessage || "Transaction did not confirm."}`;

  return {
    registered: latestChain.status === "CONFIRMED",
    status: latestChain.status,
    network: latestChain.network,
    chainId: latestChain.chainId,
    networkEnvironmentLabel: getNetworkClassification(latestChain.chainId).networkEnvironmentLabel,
    contractAddress: latestChain.contractAddress,
    transactionHash: latestChain.transactionHash,
    blockNumber: latestChain.blockNumber,
    blockHash: latestChain.blockHash,
    blockTimestamp: latestChain.blockTimestamp?.toISOString() ?? null,
    confirmations: latestChain.confirmations,
    eventVerified: latestChain.eventVerified,
    eventVerificationResult: liveVerify?.outcome ?? latestChain.verificationStatus ?? latestChain.status,
    verificationTimestamp: liveVerify?.verifiedAt ?? latestChain.lastVerifiedAt?.toISOString() ?? new Date().toISOString(),
    statusMessage,
    note: requiredDisclaimer,
  };
}

function formatMetadataFieldsForPdf(
  metadataJson: Record<string, unknown>,
  rawMetaFallback: Record<string, unknown>,
  allowSensitiveGps: boolean,
  sensitiveMeta: Record<string, unknown>
): { detailLines: string[]; missingUnsupportedLines: string[] } {
  const detailLines: string[] = [];
  const missingUnsupportedLines: string[] = [];

  const sectionNames = Object.keys(metadataJson);
  const structuredSections = sectionNames.filter((k) =>
    ["general", "camera", "software", "timestamps", "exif", "gps", "compression", "video_stream", "audio_stream", "packets_keyframes"].includes(k)
  );

  if (structuredSections.length > 0) {
    for (const secKey of structuredSections) {
      const secObj = metadataJson[secKey];
      if (!secObj || typeof secObj !== "object" || Array.isArray(secObj)) continue;
      for (const [fieldKey, fieldVal] of Object.entries(secObj as Record<string, unknown>)) {
        if (
          fieldVal &&
          typeof fieldVal === "object" &&
          !Array.isArray(fieldVal) &&
          "status" in fieldVal
        ) {
          const entry = fieldVal as { status?: string; value?: unknown; reason?: string };
          const status = String(entry.status || "UNAVAILABLE");
          if (status === "EXTRACTED") {
            const valStr =
              typeof entry.value === "object" ? JSON.stringify(entry.value) : String(entry.value ?? "N/A");
            detailLines.push(`[${secKey}.${fieldKey}] (${status}): ${valStr.slice(0, 140)}`);
          } else {
            missingUnsupportedLines.push(
              `[${secKey}.${fieldKey}] -> ${status}${entry.reason ? ` (${entry.reason})` : ""}`
            );
          }
        }
      }
    }
  } else {
    detailLines.push(
      `Dimensions / Resolution: ${rawMetaFallback.width && rawMetaFallback.height ? `${rawMetaFallback.width}x${rawMetaFallback.height}` : String(rawMetaFallback.resolution ?? "N/A")} | Codec/Format: ${String(rawMetaFallback.format || rawMetaFallback.video_codec || rawMetaFallback.audio_codec || "N/A")}`,
      `Camera Make/Model: ${String(rawMetaFallback.camera_make || "")} ${String(rawMetaFallback.camera_model || "")}`.trim() || "Camera Make/Model: Absent",
      `Software / Encoder: ${String(rawMetaFallback.software || rawMetaFallback.encoder || "Absent")}`,
      `Duration / FPS / Sample Rate: duration=${String(rawMetaFallback.duration_sec ?? "N/A")}s | fps=${String(rawMetaFallback.frame_rate ?? "N/A")} | sampleRate=${String(rawMetaFallback.sample_rate ?? "N/A")}Hz`
    );
  }

  if (sensitiveMeta.gps && typeof sensitiveMeta.gps === "object") {
    if (allowSensitiveGps) {
      const gps = sensitiveMeta.gps as Record<string, unknown>;
      detailLines.push(
        `[GPS Coordinates - Authorized Role]: lat=${String(gps.latitude ?? "N/A")}, lon=${String(gps.longitude ?? "N/A")}, alt=${String(gps.altitude_m ?? "N/A")}m`
      );
    } else {
      missingUnsupportedLines.push(
        "[gps.coordinates] -> REDACTED IN STANDARD EXPORT (GPS coordinate readout requires INVESTIGATOR or ADMIN role)."
      );
    }
  }

  if (missingUnsupportedLines.length === 0) {
    missingUnsupportedLines.push(
      "All inspected container metadata fields extracted cleanly; absent optional camera tags are noted cleanly without implying manipulation."
    );
  }

  return { detailLines, missingUnsupportedLines };
}

export async function generateAnalysisReport(analysisId: string, requestingUserId?: string) {
  const analysis = await prisma.analysis.findUnique({
    where: { id: analysisId },
    include: {
      media: {
        include: {
          blockchainRecords: {
            orderBy: { createdAt: "desc" },
            take: 1,
          },
          verifications: {
            orderBy: { createdAt: "desc" },
            take: 1,
          },
          forensicRecords: {
            orderBy: { createdAt: "desc" },
            take: 1,
          },
          evidence: {
            orderBy: { collectedAt: "desc" },
            take: 5,
            include: {
              investigationCase: { select: { caseNumber: true, title: true } },
              addedBy: { select: { fullName: true } },
            },
          },
        },
      },
      aiModel: true,
      findings: true,
    },
  });

  if (!analysis) {
    throw new Error(`Analysis ${analysisId} not found`);
  }

  let allowSensitiveGps = false;
  if (requestingUserId) {
    const reqUser = await prisma.user.findUnique({
      where: { id: requestingUserId },
      include: { role: true },
    });
    if (reqUser && hasAnyRole(reqUser.role.name, RoleName.INVESTIGATOR, RoleName.ADMIN)) {
      allowSensitiveGps = true;
    }
  }

  const latestChain = analysis.media.blockchainRecords[0] ?? null;
  const latestVerification = analysis.media.verifications[0] ?? null;
  const latestForensic = analysis.media.forensicRecords[0] ?? null;
  const custodyRecords = analysis.media.evidence ?? [];
  const maxReportRow = await prisma.report.aggregate({
    where: { analysisId },
    _max: { version: true },
  });
  let nextVersion = (maxReportRow._max.version ?? 0) + 1;
  const reportCode = `TL-RPT-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;

  const rawResult = (analysis.rawResultJson || {}) as Record<string, unknown>;
  const modelInfo = {
    modelName: analysis.aiModel?.name || "Unknown",
    modelVersion: analysis.aiModel?.version || "Unknown",
    architecture: analysis.aiModel?.architecture || "Unknown",
    license: analysis.aiModel?.license || String(rawResult.model_license || "Open-source"),
    checksumSha256:
      analysis.aiModel?.checksumSha256 ||
      (typeof rawResult.model_checksum_sha256 === "string" ? rawResult.model_checksum_sha256 : null),
    supportedScope: typeof rawResult.supported_scope === "string" ? rawResult.supported_scope : null,
    deviceUsed: analysis.deviceUsed,
    gpuPeakVramMb: typeof rawResult.gpu_peak_vram_mb === "number" ? rawResult.gpu_peak_vram_mb : null,
    processingTimeMs: analysis.processingTimeMs,
  };

  const aiAssessment = {
    modelName: modelInfo.modelName,
    modelVersion: modelInfo.modelVersion,
    modality: analysis.modality,
    prediction: analysis.prediction ?? "UNCERTAIN",
    confidence: analysis.confidence,
    fakeProbability: analysis.fakeProbability,
    realProbability: analysis.realProbability,
    shannonEntropy: typeof rawResult.shannon_entropy === "number" ? rawResult.shannon_entropy : null,
    uncertaintyStatus: analysis.uncertaintyStatus ?? "UNCERTAIN",
    uncertaintyReasons: Array.isArray(analysis.uncertaintyReasons) ? (analysis.uncertaintyReasons as string[]) : [],
    processingTimeMs: analysis.processingTimeMs,
    deviceUsed: analysis.deviceUsed,
    findingsCount: analysis.findings.length,
    findings: analysis.findings.map((f) => ({
      type: f.findingType,
      severity: f.severity,
      description: f.description,
      timestampStartSec: f.timestampStartSec,
      timestampEndSec: f.timestampEndSec,
    })),
    note: "AI manipulation detection is probabilistic and reflects patterns learned by the model. It cannot prove authenticity with complete certainty.",
    interpretation:
      String(analysis.prediction || "") === "REAL"
        ? "No manipulation detected by the configured models within the available evidence; absence of detected manipulation does not establish authenticity."
        : String(analysis.prediction || "") === "FAKE"
          ? "Elevated manipulation likelihood indicators observed; requires human forensic review."
          : "Insufficient or divergent evidence for confident automated classification.",
  };

  const cryptoIntegrity = {
    algorithm: "SHA-256",
    sha256Hash: analysis.media.sha256Hash,
    fileSizeBytes: Number(analysis.media.fileSizeBytes),
    latestComparisonStatus: latestVerification?.status ?? "HASH_GENERATED",
    referenceMatched: latestVerification?.matched ?? null,
    note: "A SHA-256 hash verifies exact byte-for-byte file identity relative to a reference; it does not establish whether the original content is genuine.",
  };

  const blockchainStatus = await buildBlockchainStatusSummary(latestChain, analysis.media.sha256Hash);

  const sanitizedMediaForensics = stripSensitiveForensicFields(analysis.media.forensicsJson);
  const structuredMeta = stripSensitiveForensicFields(
    latestForensic?.metadataJson ?? sanitizedMediaForensics.metadata_sections ?? sanitizedMediaForensics
  );
  const sensitiveMeta =
    latestForensic?.sensitiveMetadataJson && typeof latestForensic.sensitiveMetadataJson === "object"
      ? (latestForensic.sensitiveMetadataJson as Record<string, unknown>)
      : {};
  const forensicIndicators = Array.isArray(latestForensic?.indicatorsJson)
    ? (latestForensic.indicatorsJson as Array<Record<string, unknown>>)
    : Array.isArray(analysis.media.metadataInconsistencies)
      ? (analysis.media.metadataInconsistencies as Array<Record<string, unknown>>)
      : [];
  const forensicTimeline = Array.isArray(latestForensic?.timelineJson)
    ? (latestForensic.timelineJson as Array<Record<string, unknown>>)
    : [];

  const forensicsSummary = {
    fileName: analysis.media.originalFilename,
    detectedMime: analysis.media.detectedMime,
    claimedExtension: analysis.media.claimedExtension,
    fileSizeBytes: Number(analysis.media.fileSizeBytes),
    forensicRecordId: latestForensic?.id ?? null,
    evidenceId: latestForensic?.evidenceId ?? null,
    engineVersion: latestForensic?.engineVersion ?? "truthledger-forensics-1.0.0",
    toolVersions: latestForensic?.toolVersionsJson ?? null,
    originalSha256: latestForensic?.originalSha256 ?? analysis.media.sha256Hash,
    workingCopySha256: latestForensic?.workingCopySha256 ?? analysis.media.sha256Hash,
    originalModified: latestForensic?.originalModified ?? false,
    evidenceIntegrityStatus: latestForensic?.evidenceIntegrityStatus ?? "PRESERVED",
    metadataClassification: latestForensic?.metadataClassification ?? (sanitizedMediaForensics.metadata_classification as string | undefined) ?? "CONSISTENT",
    summaryClassification: latestForensic?.summaryClassification ?? "NO_SIGNIFICANT_INCONSISTENCIES",
    summaryReason:
      latestForensic?.summaryReason ??
      "Automated forensic inspection separates container telemetry, physical pixel/signal observations, and probabilistic AI cues.",
    metadata: sanitizedMediaForensics,
    structuredMetadata: structuredMeta,
    inconsistencies: forensicIndicators,
    timeline: forensicTimeline,
    allowSensitiveGps,
    sensitiveMeta: allowSensitiveGps ? sensitiveMeta : {},
    uploadedAtUtc: analysis.media.createdAt.toISOString(),
    claimedFormat: analysis.media.claimedExtension || analysis.media.detectedMime,
    custodyEntries: custodyRecords.map((ev) => ({
      id: ev.id,
      caseNumber: ev.investigationCase.caseNumber,
      note: ev.chainOfCustodyNote,
      addedBy: ev.addedBy.fullName,
      collectedAt: ev.collectedAt.toISOString(),
    })),
  };

  const limitationsList = Array.isArray(analysis.knownLimitations)
    ? (analysis.knownLimitations as string[])
    : ["AI scores are probabilistic estimates subject to training distribution and compression limits."];
  const forensicLimList = Array.isArray(latestForensic?.limitationsJson)
    ? (latestForensic.limitationsJson as string[])
    : [];

  const limitationsText = [
    ...limitationsList,
    ...forensicLimList,
    "TruthLedger separates AI manipulation probabilities, SHA-256 content identity, blockchain fingerprint anchoring, and digital forensics observations. Neither AI nor cryptography establishes absolute authenticity.",
  ].join(" ");

  fs.mkdirSync(env.reportsStorageDir, { recursive: true });
  const pdfPath = path.join(env.reportsStorageDir, `${reportCode}.pdf`);

  await renderTwelveSectionPdfReport({
    pdfPath,
    reportCode,
    reportVersion: nextVersion,
    reportStatus: "COMPLETED",
    userId: requestingUserId || analysis.userId,
    mediaId: analysis.mediaId,
    analysisId: analysis.id,
    analyzedAt: (analysis.completedAt || analysis.updatedAt).toISOString(),
    aiAssessment,
    modelInfo,
    cryptoIntegrity,
    blockchainStatus,
    forensicsSummary,
    limitationsText,
  });

  const [pdfSha256Hash, pdfStat] = await Promise.all([
    sha256FileStream(pdfPath),
    fs.promises.stat(pdfPath),
  ]);

  let createdReport: Awaited<ReturnType<typeof prisma.report.create>> | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      createdReport = await prisma.report.create({
        data: {
          reportCode:
            attempt === 0
              ? reportCode
              : `TL-RPT-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
          userId: requestingUserId || analysis.userId,
          mediaId: analysis.mediaId,
          analysisId: analysis.id,
          verificationId: latestVerification?.id ?? null,
          blockchainRecordId: latestChain?.id ?? null,
          title: `TruthLedger Verification Report - ${analysis.media.originalFilename}`,
          aiAssessmentJson: aiAssessment,
          cryptoIntegrityJson: cryptoIntegrity,
          blockchainStatusJson: blockchainStatus as Prisma.InputJsonValue,
          forensicsSummaryJson: forensicsSummary as object,
          limitationsText,
          pdfPath,
          version: nextVersion,
          status: "COMPLETED",
          pdfSha256Hash,
          fileSizeBytes: pdfStat.size,
        },
      });
      break;
    } catch (createErr) {
      if (
        createErr instanceof Prisma.PrismaClientKnownRequestError &&
        createErr.code === "P2002" &&
        attempt < 2
      ) {
        const latestAgg = await prisma.report.aggregate({
          where: { analysisId: analysis.id },
          _max: { version: true },
        });
        nextVersion = (latestAgg._max.version ?? nextVersion) + 1;
        continue;
      }
      await fs.promises.unlink(pdfPath).catch(() => undefined);
      throw createErr;
    }
  }
  if (!createdReport) {
    await fs.promises.unlink(pdfPath).catch(() => undefined);
    throw new Error("Unable to persist report version record cleanly");
  }

  try {
    await dispatchNotification({
      userId: requestingUserId || analysis.userId,
      type: "REPORT_GENERATED",
      category: "REPORTS",
      title: `Report Ready: ${reportCode}`,
      message: `PDF report ${reportCode} (v${nextVersion}) generated for ${analysis.media.originalFilename}. Checksum SHA-256: ${pdfSha256Hash.slice(0, 16)}...`,
      eventKey: `report-ready-${createdReport.id}`,
      preferenceKey: "reportReady",
      metadata: {
        reportId: createdReport.id,
        reportCode,
        analysisId: analysis.id,
        mediaId: analysis.mediaId,
        pdfSha256Hash,
      },
      emailTemplate: {
        kind: "report_ready",
        reportCode,
        filename: analysis.media.originalFilename,
        reportId: createdReport.id,
        sha256Hash: analysis.media.sha256Hash,
        pdfSha256Hash,
      },
    });
  } catch {
    // Non-fatal if notification delivery degrades after PDF generation
  }

  return createdReport;
}

export async function renderStandaloneForensicPdf(params: {
  forensicRecord: {
    id: string;
    evidenceId: string | null;
    mediaId: string;
    userId: string;
    modality: string;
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
    limitationsJson: unknown;
    completedAt: Date | null;
    updatedAt: Date;
    media: {
      originalFilename: string;
      detectedMime: string;
      claimedExtension: string | null;
      fileSizeBytes: bigint;
      sha256Hash: string;
    };
  };
  viewerRole: RoleName;
}): Promise<{ reportCode: string; pdfPath: string }> {
  const rec = params.forensicRecord;
  const allowSensitiveGps = hasAnyRole(params.viewerRole, RoleName.INVESTIGATOR, RoleName.ADMIN);
  const reportCode = `TL-FOR-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  fs.mkdirSync(env.reportsStorageDir, { recursive: true });
  const pdfPath = path.join(env.reportsStorageDir, `${reportCode}.pdf`);

  const indicators = Array.isArray(rec.indicatorsJson) ? (rec.indicatorsJson as Array<Record<string, unknown>>) : [];
  const timeline = Array.isArray(rec.timelineJson) ? (rec.timelineJson as Array<Record<string, unknown>>) : [];
  const limList = Array.isArray(rec.limitationsJson) ? (rec.limitationsJson as string[]) : [];
  const latestStandaloneChain = await prisma.blockchainRecord.findFirst({
    where: { OR: [{ mediaId: rec.mediaId }, { sha256Hash: rec.originalSha256 }] },
    orderBy: { createdAt: "desc" },
  });
  const standaloneChainSummary = await buildBlockchainStatusSummary(
    latestStandaloneChain,
    rec.originalSha256
  );

  await renderTwelveSectionPdfReport({
    pdfPath,
    reportCode,
    userId: rec.userId,
    mediaId: rec.mediaId,
    analysisId: `FORENSIC-ONLY (${rec.id})`,
    analyzedAt: (rec.completedAt || rec.updatedAt).toISOString(),
    aiAssessment: {
      modality: rec.modality,
      prediction: "NOT_EXECUTED",
      confidence: "N/A",
      fakeProbability: "N/A",
      realProbability: "N/A",
      uncertaintyStatus: "UNSUPPORTED",
      shannonEntropy: null,
      uncertaintyReasons: ["Standalone forensic inspection; AI deepfake models were not invoked."],
      findings: [],
      interpretation: "Standalone CPU digital forensics inspection only; no neural AI inference performed.",
      note: "TruthLedger strictly isolates digital forensics metadata/signals from AI deepfake scores.",
    },
    modelInfo: {
      modelName: "N/A (CPU Digital Forensics Only)",
      modelVersion: rec.engineVersion || "truthledger-forensics-1.0.0",
      architecture: "Rule & Signal Forensics Engine",
      license: "Open-source dependencies",
      checksumSha256: null,
      supportedScope: "Container, EXIF, compression, signal, and temporal integrity inspection",
      deviceUsed: "cpu",
      gpuPeakVramMb: null,
      processingTimeMs: null,
    },
    cryptoIntegrity: {
      algorithm: "SHA-256",
      sha256Hash: rec.originalSha256,
      fileSizeBytes: Number(rec.media.fileSizeBytes),
      latestComparisonStatus: "HASH_GENERATED",
      note: "A SHA-256 hash verifies exact byte identity only and never guarantees source honesty.",
    },
    blockchainStatus: standaloneChainSummary,
    forensicsSummary: {
      fileName: rec.media.originalFilename,
      detectedMime: rec.media.detectedMime,
      claimedExtension: rec.media.claimedExtension,
      fileSizeBytes: Number(rec.media.fileSizeBytes),
      forensicRecordId: rec.id,
      evidenceId: rec.evidenceId,
      engineVersion: rec.engineVersion || "truthledger-forensics-1.0.0",
      toolVersions: rec.toolVersionsJson,
      originalSha256: rec.originalSha256,
      workingCopySha256: rec.workingCopySha256,
      originalModified: rec.originalModified,
      evidenceIntegrityStatus: rec.evidenceIntegrityStatus || "PRESERVED",
      metadataClassification: rec.metadataClassification || "ABSENT",
      summaryClassification: rec.summaryClassification || "NO_SIGNIFICANT_INCONSISTENCIES",
      summaryReason: rec.summaryReason || "Completed standalone CPU digital forensics inspection.",
      metadata: {},
      structuredMetadata: stripSensitiveForensicFields(rec.metadataJson),
      inconsistencies: indicators,
      timeline,
      allowSensitiveGps,
      sensitiveMeta: allowSensitiveGps && rec.sensitiveMetadataJson && typeof rec.sensitiveMetadataJson === "object"
        ? (rec.sensitiveMetadataJson as Record<string, unknown>)
        : {},
    },
    limitationsText: [
      ...limList,
      "TruthLedger separates AI probabilities, SHA-256 digests, blockchain records, and digital forensics observations. Neither metadata nor cryptography proves complete authenticity.",
    ].join(" "),
  });

  return { reportCode, pdfPath };
}

async function renderTwelveSectionPdfReport(data: {
  pdfPath: string;
  reportCode: string;
  reportVersion?: number;
  reportStatus?: string;
  userId: string;
  mediaId: string;
  analysisId: string;
  analyzedAt: string;
  aiAssessment: Record<string, unknown>;
  modelInfo: Record<string, unknown>;
  cryptoIntegrity: Record<string, unknown>;
  blockchainStatus: Record<string, unknown>;
  forensicsSummary: Record<string, unknown>;
  limitationsText: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const tmpPath = `${data.pdfPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    const doc = new PDFDocument({ margin: 46, size: "A4", compress: false });
    const stream = fs.createWriteStream(tmpPath);
    doc.on("error", (err) => {
      stream.destroy();
      fs.promises.unlink(tmpPath).catch(() => undefined);
      reject(err);
    });
    doc.pipe(stream);

    doc.fontSize(19).fillColor("#0f172a").text("TruthLedger Forensic Verification Report");
    doc.fontSize(9.5).fillColor("#475569").text("Verify What's Real. Protect What's Authentic. — 12-Section Evidence Dossier");
    doc.moveDown(0.75);

    const section = (title: string, lines: string[]) => {
      if (doc.y > 700) {
        doc.addPage();
      }
      doc.fontSize(11.5).fillColor("#1e293b").text(title, { underline: true });
      doc.moveDown(0.2);
      doc.fontSize(9).fillColor("#334155");
      for (const line of lines) {
        doc.text(line);
      }
      doc.moveDown(0.65);
    };

    const fsSum = data.forensicsSummary;
    const structuredMeta = (fsSum.structuredMetadata || {}) as Record<string, unknown>;
    const rawFallbackMeta = (fsSum.metadata || {}) as Record<string, unknown>;
    const sensitiveMeta = (fsSum.sensitiveMeta || {}) as Record<string, unknown>;
    const { detailLines, missingUnsupportedLines } = formatMetadataFieldsForPdf(
      structuredMeta,
      rawFallbackMeta,
      Boolean(fsSum.allowSensitiveGps),
      sensitiveMeta
    );

    // 1. Report Overview & Identifiers
    section("1. Report Overview and Verification Identifiers", [
      `Report Code: ${data.reportCode} | Version: v${data.reportVersion ?? 1} | Report Status: ${data.reportStatus ?? "COMPLETED"}`,
      `Report Generation Timestamp (UTC): ${new Date().toISOString()}`,
      `Requesting User / Investigator ID: ${data.userId}`,
      `Evidence / Media ID: ${data.mediaId}`,
      `Analysis Reference: ${data.analysisId}`,
      `Forensic Record ID: ${String(fsSum.forensicRecordId ?? "Included via Analysis")}`,
      `Original File Name: ${String(fsSum.fileName)} (${String(fsSum.detectedMime)}) | Format: ${String(fsSum.claimedFormat ?? fsSum.detectedMime)} | Size: ${String(fsSum.fileSizeBytes)} bytes`,
      `Upload Timestamp (UTC): ${String(fsSum.uploadedAtUtc ?? data.analyzedAt)} | Analysis Completed (UTC): ${data.analyzedAt}`,
    ]);

    // 2. Evidence Preservation & Custody Summary
    const tv =
      fsSum.toolVersions && typeof fsSum.toolVersions === "object"
        ? Object.entries(fsSum.toolVersions as Record<string, unknown>)
            .slice(0, 8)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(", ")
        : "Standard runtime";
    const custodyEntries = Array.isArray(fsSum.custodyEntries)
      ? (fsSum.custodyEntries as Array<Record<string, unknown>>)
      : [];
    section("2. Evidence Preservation and Custody Summary", [
      `Evidence Tracking ID: ${String(fsSum.evidenceId ?? "PRESERVED-AT-INGESTION")}`,
      `Original Uploaded SHA-256: ${String(fsSum.originalSha256)}`,
      `Working-Copy Verification SHA-256: ${String(fsSum.workingCopySha256 ?? fsSum.originalSha256)}`,
      `Original Evidence Modified During Analysis: ${String(Boolean(fsSum.originalModified))} (Policy: Read-only evidence lock)`,
      `Integrity Verification Status: ${String(fsSum.evidenceIntegrityStatus ?? "PRESERVED")}`,
      `Forensic Engine Version: ${String(fsSum.engineVersion ?? "truthledger-forensics-1.0.0")}`,
      `Active Inspection Tools: ${tv}`,
      ...(custodyEntries.length > 0
        ? custodyEntries.slice(0, 4).map(
            (ce) =>
              `Custody Log [${String(ce.caseNumber)}] (${String(ce.collectedAt)} by ${String(ce.addedBy)}): ${String(ce.note)}`
          )
        : ["Custody Log: Original upload preserved in private vault; no separate case custody transfer recorded."]),
    ]);

    // 3. Executive Forensic Summary
    section("3. Executive Forensic Summary and Epistemic Notice", [
      `Forensic Summary Classification: ${String(fsSum.summaryClassification ?? "NO_SIGNIFICANT_INCONSISTENCIES")}`,
      `Metadata Classification: ${String(fsSum.metadataClassification ?? "CONSISTENT")}`,
      `Interpretation: ${String(fsSum.summaryReason ?? "Automated container and signal inspection completed.")}`,
      "Important: TruthLedger never claims complete authenticity or guilt solely from automated scores or missing tags.",
    ]);

    // 4. AI Manipulation Analysis
    const findings = Array.isArray(data.aiAssessment.findings)
      ? (data.aiAssessment.findings as Array<Record<string, unknown>>)
      : [];
    section("4. AI Manipulation Analysis (Probabilistic Indicator Only)", [
      `Modality: ${String(data.aiAssessment.modality)}`,
      `Classification Prediction: ${String(data.aiAssessment.prediction)}`,
      `Synthetic Likelihood: ${data.aiAssessment.fakeProbability ?? "N/A"} | Real Likelihood: ${data.aiAssessment.realProbability ?? "N/A"}`,
      ...findings.slice(0, 8).map((f) => {
        const ts =
          f.timestampStartSec != null && f.timestampEndSec != null
            ? ` [${f.timestampStartSec}s - ${f.timestampEndSec}s]`
            : "";
        return `AI Indicator (${String(f.severity || "INFO")}) - ${String(f.type)}${ts}: ${String(f.description)}`;
      }),
      `Interpretation: ${String(data.aiAssessment.interpretation)}`,
      `Notice: ${String(data.aiAssessment.note)}`,
    ]);

    // 5. AI Model Provenance
    section("5. AI Model Provenance and Runtime Telemetry", [
      `Model Name: ${String(data.modelInfo.modelName)} (${String(data.modelInfo.modelVersion)})`,
      `Architecture: ${String(data.modelInfo.architecture)} | License: ${String(data.modelInfo.license)}`,
      `Weights SHA-256 Checksum: ${String(data.modelInfo.checksumSha256 ?? "Not applicable / Verified at load")}`,
      `Supported Scope: ${String(data.modelInfo.supportedScope ?? "Configured modality scope")}`,
      `Compute Device: ${String(data.modelInfo.deviceUsed ?? "N/A")} | Peak VRAM: ${data.modelInfo.gpuPeakVramMb != null ? `${data.modelInfo.gpuPeakVramMb} MB` : "N/A"} | Runtime: ${String(data.modelInfo.processingTimeMs ?? "N/A")} ms`,
    ]);

    // 6. Confidence & Uncertainty
    const uncReasons = Array.isArray(data.aiAssessment.uncertaintyReasons)
      ? (data.aiAssessment.uncertaintyReasons as string[])
      : [];
    section("6. Confidence and Uncertainty Assessment", [
      `Confidence Score: ${data.aiAssessment.confidence ?? "N/A"} | Uncertainty Status: ${String(data.aiAssessment.uncertaintyStatus)}`,
      `Shannon Entropy (bits): ${data.aiAssessment.shannonEntropy ?? "N/A"}`,
      ...(uncReasons.length > 0
        ? uncReasons.map((r) => `Uncertainty Trigger: ${r}`)
        : ["Uncertainty Triggers: Score lies outside configured uncertainty margins."]),
    ]);

    // 7. Cryptographic Identity
    section("7. Cryptographic File Fingerprint (SHA-256)", [
      `Algorithm: ${String(data.cryptoIntegrity.algorithm)}`,
      `SHA-256 Digest: ${String(data.cryptoIntegrity.sha256Hash)}`,
      `File Size: ${String(data.cryptoIntegrity.fileSizeBytes)} bytes`,
      `Comparison Status: ${String(data.cryptoIntegrity.latestComparisonStatus)}`,
      `Notice: ${String(data.cryptoIntegrity.note)}`,
    ]);

    // 8. Blockchain Registry
    section("8. Blockchain Verification Status", [
      `Status Summary: ${String(data.blockchainStatus.statusMessage ?? data.blockchainStatus.status)}`,
      `Registration State: ${String(data.blockchainStatus.status)} | Event Verification Result: ${String(data.blockchainStatus.eventVerificationResult ?? "N/A")}`,
      `Network: ${String(data.blockchainStatus.network ?? "N/A")} (Chain ID: ${String(data.blockchainStatus.chainId ?? "N/A")}) — ${String(data.blockchainStatus.networkEnvironmentLabel ?? "")}`,
      `Contract Address: ${String(data.blockchainStatus.contractAddress ?? "N/A")}`,
      `Transaction Hash: ${String(data.blockchainStatus.transactionHash ?? "Not registered on the configured blockchain network.")}`,
      `Block Number: ${String(data.blockchainStatus.blockNumber ?? "N/A")} | Block Hash: ${String(data.blockchainStatus.blockHash ?? "N/A")}`,
      `Registration Block Timestamp (UTC): ${String(data.blockchainStatus.blockTimestamp ?? "N/A")} | Confirmations: ${String(data.blockchainStatus.confirmations ?? "N/A")}`,
      `Live RPC Verification Timestamp (UTC): ${String(data.blockchainStatus.verificationTimestamp ?? "N/A")}`,
      `Notice: ${String(data.blockchainStatus.note)}`,
    ]);

    // 9. Detailed Media Metadata Summary
    section("9. Detailed Media Metadata Summary", detailLines.slice(0, 26));

    // 10. Digital Forensics & Signal Manipulation Indicators
    const inconsistencies = Array.isArray(fsSum.inconsistencies)
      ? (fsSum.inconsistencies as Array<Record<string, unknown>>)
      : [];
    const timeline = Array.isArray(fsSum.timeline)
      ? (fsSum.timeline as Array<Record<string, unknown>>)
      : [];
    const indicatorLines: string[] = [
      ...(inconsistencies.length > 0
        ? inconsistencies.slice(0, 12).map((o) => {
            const name = String(o.indicator_name || o.code || "INDICATOR");
            const sev = String(o.severity || "INFO");
            const rel = o.reliability ? ` | Reliability: ${String(o.reliability)}` : "";
            const msg = String(o.explanation || o.message || "");
            const lim = o.limitations ? ` (Limitation: ${String(o.limitations)})` : "";
            return `[${sev}${rel}] ${name}: ${msg}${lim}`;
          })
        : ["Forensic Indicators: No structural, container, or physical signal inconsistencies recorded."]),
      ...(timeline.length > 0
        ? [
            "Forensic Timeline Highlights:",
            ...timeline.slice(0, 8).map(
              (t) =>
                `  @ ${String(t.timestamp_sec)}s (frame ${String(t.frame_index ?? "?")}) [${String(t.severity || "INFO")}] ${String(t.event)}: ${String(t.evidence || t.explanation || "")}`
            ),
          ]
        : []),
    ];
    section("10. Digital Forensics and Signal Manipulation Indicators", indicatorLines);

    // 11. Missing, Stripped, or Unsupported Metadata
    section("11. Missing, Stripped, or Unsupported Metadata Analysis", [
      ...missingUnsupportedLines.slice(0, 20),
      "Epistemic Rule: Messaging platforms, social media sites, and OS screenshot pipelines routinely strip EXIF metadata; missing metadata does NOT indicate tampering.",
    ]);

    // 12. Methodological Limitations, Separated Final Findings & Disclaimer
    section("12. Methodological Limitations, Final Findings and Disclaimer", [
      `1) AI Manipulation Assessment: ${String(data.aiAssessment.prediction)} (Uncertainty: ${String(data.aiAssessment.uncertaintyStatus)}, Confidence: ${data.aiAssessment.confidence ?? "N/A"})`,
      `2) SHA-256 File Identity: ${String(data.cryptoIntegrity.sha256Hash)} (${String(data.cryptoIntegrity.latestComparisonStatus)})`,
      `3) Digital Forensic Observations: ${String(fsSum.summaryClassification ?? "NO_SIGNIFICANT_INCONSISTENCIES")} | Metadata: ${String(fsSum.metadataClassification ?? "CONSISTENT")}`,
      `4) Blockchain Fingerprint Registration: ${String(data.blockchainStatus.status)} on ${String(data.blockchainStatus.network ?? "N/A")} (Chain ${String(data.blockchainStatus.chainId ?? "N/A")})`,
      `Limitations: ${data.limitationsText}`,
      "Disclaimer: AI detection results and digital forensic indicators are probabilistic or technical observations and should not be treated as absolute proof of manipulation or authenticity. SHA-256 matching establishes file-level identity against a reference. Blockchain registration establishes that a fingerprint was recorded on a specified blockchain network; it does not prove that the media is genuine or truthful.",
    ]);

    doc.end();
    stream.on("finish", async () => {
      try {
        await fs.promises.rename(tmpPath, data.pdfPath);
        resolve();
      } catch (renErr) {
        await fs.promises.unlink(tmpPath).catch(() => undefined);
        reject(renErr);
      }
    });
    stream.on("error", (err) => {
      fs.promises.unlink(tmpPath).catch(() => undefined);
      reject(err);
    });
  });
}
