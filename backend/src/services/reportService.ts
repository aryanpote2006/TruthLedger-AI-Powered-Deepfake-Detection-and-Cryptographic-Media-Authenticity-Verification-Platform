import fs from "fs";
import path from "path";
import crypto from "crypto";
import PDFDocument from "pdfkit";
import { env } from "../config/env";
import { prisma } from "../db/prisma";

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
        },
      },
      aiModel: true,
      findings: true,
    },
  });

  if (!analysis) {
    throw new Error(`Analysis ${analysisId} not found`);
  }

  const latestChain = analysis.media.blockchainRecords[0] ?? null;
  const latestVerification = analysis.media.verifications[0] ?? null;
  const reportCode = `TL-RPT-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  const aiAssessment = {
    modelName: analysis.aiModel?.name || "Unknown",
    modelVersion: analysis.aiModel?.version || "Unknown",
    modality: analysis.modality,
    prediction: analysis.prediction ?? "UNCERTAIN",
    confidence: analysis.confidence,
    fakeProbability: analysis.fakeProbability,
    realProbability: analysis.realProbability,
    uncertaintyStatus: analysis.uncertaintyStatus ?? "UNCERTAIN",
    uncertaintyReasons: analysis.uncertaintyReasons ?? [],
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
    note: "AI manipulation detection is probabilistic and cannot prove authenticity with complete certainty.",
  };

  const cryptoIntegrity = {
    algorithm: "SHA-256",
    sha256Hash: analysis.media.sha256Hash,
    fileSizeBytes: Number(analysis.media.fileSizeBytes),
    latestComparisonStatus: latestVerification?.status ?? "HASH_GENERATED",
    referenceMatched: latestVerification?.matched ?? null,
    note: "A SHA-256 hash verifies exact byte-for-byte file identity relative to a reference; it does not establish whether the original content is genuine.",
  };

  const blockchainStatus = latestChain
    ? {
        registered: latestChain.status === "CONFIRMED",
        status: latestChain.status,
        network: latestChain.network,
        chainId: latestChain.chainId,
        contractAddress: latestChain.contractAddress,
        transactionHash: latestChain.transactionHash,
        blockNumber: latestChain.blockNumber,
        blockTimestamp: latestChain.blockTimestamp?.toISOString() ?? null,
        note: "Blockchain registration anchors a timestamped fingerprint record; it does not verify that the media content is truthful.",
      }
    : {
        registered: false,
        status: "NOT_REGISTERED",
        note: "This media fingerprint has not been anchored on-chain.",
      };

  const forensicsSummary = {
    fileName: analysis.media.originalFilename,
    detectedMime: analysis.media.detectedMime,
    claimedExtension: analysis.media.claimedExtension,
    fileSizeBytes: Number(analysis.media.fileSizeBytes),
    metadata: analysis.media.forensicsJson,
    inconsistencies: analysis.media.metadataInconsistencies ?? [],
  };

  const limitationsList = Array.isArray(analysis.knownLimitations)
    ? (analysis.knownLimitations as string[])
    : ["AI scores are probabilistic estimates subject to training distribution and compression limits."];

  const limitationsText = [
    ...limitationsList,
    "TruthLedger separates AI assessment, SHA-256 integrity, and blockchain anchoring. Neither AI nor cryptography independently establishes absolute authenticity.",
  ].join(" ");

  fs.mkdirSync(env.reportsStorageDir, { recursive: true });
  const pdfPath = path.join(env.reportsStorageDir, `${reportCode}.pdf`);

  await renderPdfReport({
    pdfPath,
    reportCode,
    userId: requestingUserId || analysis.userId,
    mediaId: analysis.mediaId,
    analysisId: analysis.id,
    analyzedAt: (analysis.completedAt || analysis.updatedAt).toISOString(),
    aiAssessment,
    cryptoIntegrity,
    blockchainStatus,
    forensicsSummary,
    limitationsText,
  });

  return prisma.report.create({
    data: {
      reportCode,
      userId: requestingUserId || analysis.userId,
      mediaId: analysis.mediaId,
      analysisId: analysis.id,
      verificationId: latestVerification?.id ?? null,
      blockchainRecordId: latestChain?.id ?? null,
      title: `TruthLedger Verification Report - ${analysis.media.originalFilename}`,
      aiAssessmentJson: aiAssessment,
      cryptoIntegrityJson: cryptoIntegrity,
      blockchainStatusJson: blockchainStatus,
      forensicsSummaryJson: forensicsSummary as object,
      limitationsText,
      pdfPath,
    },
  });
}

async function renderPdfReport(data: {
  pdfPath: string;
  reportCode: string;
  userId: string;
  mediaId: string;
  analysisId: string;
  analyzedAt: string;
  aiAssessment: Record<string, unknown>;
  cryptoIntegrity: Record<string, unknown>;
  blockchainStatus: Record<string, unknown>;
  forensicsSummary: Record<string, unknown>;
  limitationsText: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: "A4" });
    const stream = fs.createWriteStream(data.pdfPath);
    doc.pipe(stream);

    doc.fontSize(20).fillColor("#0f172a").text("TruthLedger Verification Report");
    doc.fontSize(10).fillColor("#475569").text("Verify What's Real. Protect What's Authentic.");
    doc.moveDown(0.75);

    doc.fontSize(10).fillColor("#0f172a");
    doc.text(`Report ID: ${data.reportCode}`);
    doc.text(`User ID: ${data.userId}`);
    doc.text(`Media ID: ${data.mediaId}`);
    doc.text(`Analysis ID: ${data.analysisId}`);
    doc.text(`Timestamp (UTC): ${data.analyzedAt}`);
    doc.moveDown();

    const section = (title: string, lines: string[]) => {
      doc.fontSize(13).fillColor("#1e293b").text(title, { underline: true });
      doc.moveDown(0.3);
      doc.fontSize(10).fillColor("#334155");
      for (const line of lines) {
        doc.text(line);
      }
      doc.moveDown(0.8);
    };

    section("1. AI Manipulation Assessment (Probabilistic)", [
      `Modality: ${String(data.aiAssessment.modality)}`,
      `Model: ${String(data.aiAssessment.modelName)} (${String(data.aiAssessment.modelVersion)})`,
      `Prediction: ${String(data.aiAssessment.prediction)} | Uncertainty Status: ${String(data.aiAssessment.uncertaintyStatus)}`,
      `Confidence: ${data.aiAssessment.confidence ?? "N/A"} | Fake Probability: ${data.aiAssessment.fakeProbability ?? "N/A"} | Real Probability: ${data.aiAssessment.realProbability ?? "N/A"}`,
      `Device: ${String(data.aiAssessment.deviceUsed ?? "N/A")} | Processing Time: ${String(data.aiAssessment.processingTimeMs ?? "N/A")} ms`,
      `Note: ${String(data.aiAssessment.note)}`,
    ]);

    section("2. Cryptographic Integrity Result (SHA-256)", [
      `Algorithm: ${String(data.cryptoIntegrity.algorithm)}`,
      `SHA-256 Digest: ${String(data.cryptoIntegrity.sha256Hash)}`,
      `File Size: ${String(data.cryptoIntegrity.fileSizeBytes)} bytes`,
      `Comparison Status: ${String(data.cryptoIntegrity.latestComparisonStatus)}`,
      `Note: ${String(data.cryptoIntegrity.note)}`,
    ]);

    section("3. Blockchain Registration Status", [
      `Status: ${String(data.blockchainStatus.status)}`,
      `Network: ${String(data.blockchainStatus.network ?? "N/A")} (Chain ID: ${String(data.blockchainStatus.chainId ?? "N/A")})`,
      `Contract Address: ${String(data.blockchainStatus.contractAddress ?? "N/A")}`,
      `Transaction Hash: ${String(data.blockchainStatus.transactionHash ?? "Not anchored")}`,
      `Block Number: ${String(data.blockchainStatus.blockNumber ?? "N/A")} | Timestamp: ${String(data.blockchainStatus.blockTimestamp ?? "N/A")}`,
      `Note: ${String(data.blockchainStatus.note)}`,
    ]);

    section("4. Digital Forensics Observations", [
      `File Name: ${String(data.forensicsSummary.fileName)}`,
      `Detected MIME: ${String(data.forensicsSummary.detectedMime)} | Claimed Ext: ${String(data.forensicsSummary.claimedExtension ?? "N/A")}`,
      `Metadata Snapshot: ${JSON.stringify(data.forensicsSummary.metadata).slice(0, 600)}`,
    ]);

    section("5. Verification Limitations & Epistemic Notice", [data.limitationsText]);

    doc.end();
    stream.on("finish", () => resolve());
    stream.on("error", (err) => reject(err));
  });
}
