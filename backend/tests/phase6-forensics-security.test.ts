import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
import { UnrecoverableError } from "bullmq";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { MediaModality, RoleName } from "@prisma/client";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/db/prisma";
import * as aiClient from "../src/services/aiClient";
import { generateAnalysisReport } from "../src/services/reportService";
import { detectMagicSignature } from "../src/utils/magicBytes";
import { processForensicJob } from "../src/workers/forensicsProcessor";

const app = createApp();

// Minimal valid 1x1 RGB PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);

function decodePdfText(buf: Buffer): string {
  const latin = buf.toString("latin1");
  const lines: string[] = [];
  for (const match of latin.matchAll(/\[(.*?)\]\s*TJ/gs)) {
    const chunks = Array.from(match[1].matchAll(/<([0-9A-Fa-f]{2,})>/g)).map((m) =>
      Buffer.from(m[1], "hex").toString("latin1")
    );
    lines.push(chunks.join(""));
  }
  return lines.join("\n");
}

describe.sequential("Phase 6 Digital Forensics API, Security, Privacy, Reports & Evidence Preservation", () => {
  const ts = Date.now();
  const userAEmail = `p6_usera_${ts}@truthledger.local`;
  const userBEmail = `p6_userb_${ts}@truthledger.local`;
  const invEmail = `p6_inv_${ts}@truthledger.local`;
  const password = "Phase6!StrongPassword";

  let userAId = "";
  let userBId = "";
  let invId = "";

  let tokenA = "";
  let tokenB = "";
  let tokenInv = "";

  let imgMediaId = "";
  let vidMediaId = "";
  let imgForensicId = "";
  let vidForensicId = "";
  let samplePngPath = "";

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-phase6-"));
  const createdStorageFiles: string[] = [];

  beforeAll(async () => {
    const regA = await request(app).post("/api/v1/auth/register").send({
      email: userAEmail,
      fullName: "Phase6 User A",
      password,
    });
    const regB = await request(app).post("/api/v1/auth/register").send({
      email: userBEmail,
      fullName: "Phase6 User B",
      password,
    });
    const regInv = await request(app).post("/api/v1/auth/register").send({
      email: invEmail,
      fullName: "Phase6 Investigator",
      password,
    });

    userAId = regA.body.user.id;
    userBId = regB.body.user.id;
    invId = regInv.body.user.id;

    const invRole = await prisma.role.findUniqueOrThrow({ where: { name: RoleName.INVESTIGATOR } });
    await prisma.user.update({ where: { id: invId }, data: { roleId: invRole.id } });

    const loginA = await request(app).post("/api/v1/auth/login").send({ email: userAEmail, password });
    const loginB = await request(app).post("/api/v1/auth/login").send({ email: userBEmail, password });
    const loginInv = await request(app).post("/api/v1/auth/login").send({ email: invEmail, password });

    tokenA = loginA.body.accessToken;
    tokenB = loginB.body.accessToken;
    tokenInv = loginInv.body.accessToken;

    samplePngPath = path.join(tmpDir, "evidence_probe.png");
    fs.writeFileSync(samplePngPath, TINY_PNG);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    const userIds = [userAId, userBId, invId].filter(Boolean);
    if (userIds.length > 0) {
      const medias = await prisma.media.findMany({ where: { userId: { in: userIds } } });
      for (const m of medias) {
        if (m.storagePath && fs.existsSync(m.storagePath)) {
          fs.unlinkSync(m.storagePath);
        }
      }
      const reps = await prisma.report.findMany({ where: { userId: { in: userIds } } });
      for (const r of reps) {
        if (r.pdfPath && fs.existsSync(r.pdfPath)) {
          fs.unlinkSync(r.pdfPath);
        }
      }
      await prisma.forensicRecord.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
    }
    for (const p of createdStorageFiles) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await prisma.$disconnect().catch(() => undefined);
  });

  it("validates Phase 6 extended magic-byte formats and blocks unsupported HEIC or spoofed extensions", async () => {
    const tiffP = path.join(tmpDir, "scan.tif");
    fs.writeFileSync(tiffP, Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0, 0, 0, 0, 0, 0, 0]));
    expect((await detectMagicSignature(tiffP, "scan.tif")).detectedMime).toBe("image/tiff");

    const bmpP = path.join(tmpDir, "raster.bmp");
    const bmpHdr = Buffer.alloc(32);
    bmpHdr.write("BM", 0, "ascii");
    bmpHdr.writeUInt32LE(40, 14);
    fs.writeFileSync(bmpP, bmpHdr);
    expect((await detectMagicSignature(bmpP, "raster.bmp")).detectedMime).toBe("image/bmp");

    const mkvP = path.join(tmpDir, "clip.mkv");
    fs.writeFileSync(mkvP, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]), Buffer.from("matroska_header_padding")]));
    expect((await detectMagicSignature(mkvP, "clip.mkv")).detectedMime).toBe("video/x-matroska");

    const webmP = path.join(tmpDir, "clip.webm");
    fs.writeFileSync(webmP, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]), Buffer.from("webm_header_padding")]));
    expect((await detectMagicSignature(webmP, "clip.webm")).detectedMime).toBe("video/webm");

    const opusP = path.join(tmpDir, "voice.opus");
    fs.writeFileSync(opusP, Buffer.concat([Buffer.from("OggS\x00\x02\x00\x00"), Buffer.from("OpusHead_padding_data")]));
    expect((await detectMagicSignature(opusP, "voice.opus")).detectedMime).toBe("audio/opus");

    const aacP = path.join(tmpDir, "rec.aac");
    fs.writeFileSync(aacP, Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc, 0, 0, 0, 0, 0]));
    expect((await detectMagicSignature(aacP, "rec.aac")).detectedMime).toBe("audio/aac");

    const heicP = path.join(tmpDir, "phone.heic");
    fs.writeFileSync(heicP, Buffer.from("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic", "latin1"));
    const heicSig = await detectMagicSignature(heicP, "phone.heic");
    expect(heicSig.detectedMime).toBe("image/heic");
    expect(heicSig.decoderSupported).toBe(false);

    // Reject spoofed HTML uploaded with .jpg extension
    const spoofP = path.join(tmpDir, "fake.jpg");
    fs.writeFileSync(spoofP, "<html><script>alert(1)</script></html>");
    const spoofRes = await request(app)
      .post("/api/v1/forensics/image")
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", spoofP);
    expect(spoofRes.status).toBe(415);
  });

  it("executes CPU image forensics via gateway, sanitizes filenames, enforces ownership, and gates GPS by role", async () => {
    const expectedSha = crypto.createHash("sha256").update(TINY_PNG).digest("hex");
    vi.spyOn(aiClient, "invokeCpuForensics").mockResolvedValueOnce({
      valid: true,
      modality: "IMAGE",
      engine_version: "truthledger-forensics-1.0.0",
      tool_versions: { pillow: "13.0.0", opencv: "4.14.0" },
      metadata_classification: "CONSISTENT",
      forensic_summary: {
        classification: "NO_SIGNIFICANT_INCONSISTENCIES",
        reason: "No structural contradictions identified; not proof of source authenticity.",
      },
      evidence_preservation: {
        evidence_id: "EVD-TEST-IMG01",
        original_sha256: expectedSha,
        working_copy_sha256: expectedSha,
        original_modified: false,
      },
      metadata_sections: {
        general: { mime_type: { status: "EXTRACTED", value: "image/png" } },
        camera: { make: { status: "MISSING", value: null, reason: "Not embedded" } },
        gps: { has_gps_tags: true },
      },
      sensitive_metadata: {
        gps: { latitude: 37.775, longitude: -122.419, altitude_m: 14 },
      },
      indicators: [
        {
          indicator_name: "Absent Camera EXIF",
          code: "NO_CAMERA_EXIF",
          severity: "INFO",
          explanation: "Missing EXIF does not imply manipulation.",
          limitations: "Web compression strips EXIF.",
        },
      ],
      limitations: ["Advisory forensic signal only."],
    });

    const uploadRes = await request(app)
      .post("/api/v1/forensics/image")
      .set("Authorization", `Bearer ${tokenA}`)
      .field("sync", "true")
      .attach("file", samplePngPath, { filename: "../../../../evil_traversal/probe.png" });

    expect(uploadRes.status).toBe(200);
    const rec = uploadRes.body.forensicRecord;
    expect(rec.status).toBe("COMPLETED");
    expect(rec.originalSha256).toBe(expectedSha);
    expect(rec.evidenceIntegrity.originalModified).toBe(false);
    expect(rec.media.originalFilename).toBe("probe.png");
    imgForensicId = rec.id;
    imgMediaId = rec.mediaId;

    // Ensure disk path resides strictly under private storage dir and no raw GPS leaks to regular USER
    const mediaRow = await prisma.media.findUniqueOrThrow({ where: { id: imgMediaId } });
    expect(path.resolve(mediaRow.storagePath).startsWith(path.resolve(env.mediaStorageDir))).toBe(true);
    expect(JSON.stringify(uploadRes.body)).not.toContain("37.775");
    expect(JSON.stringify(uploadRes.body)).not.toContain("-122.419");
    expect(JSON.stringify(uploadRes.body)).not.toContain(mediaRow.storagePath);
    expect(rec.sensitiveAccessGranted).toBe(false);
    expect(rec.sensitiveMetadata.gps.redacted).toBe(true);

    // Owner metadata endpoint also redacts GPS for standard USER role
    const metaOwner = await request(app)
      .get(`/api/v1/forensics/${imgForensicId}/metadata`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(metaOwner.status).toBe(200);
    expect(metaOwner.body.sensitiveAccessGranted).toBe(false);
    expect(metaOwner.body.sensitiveMetadata.gps.redacted).toBe(true);

    // Unrelated USER B receives 403 FORBIDDEN on all forensic routes
    for (const subPath of [
      `/api/v1/forensics/${imgForensicId}`,
      `/api/v1/forensics/${imgForensicId}/metadata`,
      `/api/v1/forensics/${imgForensicId}/timeline`,
    ]) {
      const denied = await request(app).get(subPath).set("Authorization", `Bearer ${tokenB}`);
      expect(denied.status).toBe(403);
    }

    // Privileged INVESTIGATOR role CAN inspect GPS coordinates cleanly
    const metaInv = await request(app)
      .get(`/api/v1/forensics/${imgForensicId}/metadata`)
      .set("Authorization", `Bearer ${tokenInv}`);
    expect(metaInv.status).toBe(200);
    expect(metaInv.body.sensitiveAccessGranted).toBe(true);
    expect(metaInv.body.sensitiveMetadata.gps.latitude).toBe(37.775);
    expect(metaInv.body.sensitiveMetadata.gps.longitude).toBe(-122.419);

    // Verify AuditLog captured both dispatch and view events
    const logs = await prisma.auditLog.findMany({
      where: { resourceId: imgForensicId },
      orderBy: { createdAt: "asc" },
    });
    expect(logs.map((l) => l.action)).toEqual(
      expect.arrayContaining(["FORENSICS_IMAGE_TRIGGERED", "FORENSIC_RECORD_VIEWED"])
    );
  });

  it("exports 12-section forensic PDF without claiming 100% authentic and keeps GPS redacted for USER", async () => {
    // 1. Standalone forensic PDF export for USER A
    const pdfRes = await request(app)
      .post(`/api/v1/forensics/${imgForensicId}/report`)
      .set("Authorization", `Bearer ${tokenA}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers["content-type"]).toContain("application/pdf");
    const rawPdf = (pdfRes.body as Buffer).toString("latin1");
    const decodedPdf = decodePdfText(pdfRes.body as Buffer);
    expect(rawPdf.startsWith("%PDF-")).toBe(true);
    expect(decodedPdf.toLowerCase()).not.toContain("100% authentic");
    expect(decodedPdf).not.toContain("37.775");
    expect(decodedPdf).toContain("1. Report Overview");
    expect(decodedPdf).toContain("2. Evidence Preservation");
    expect(decodedPdf).toContain("3. Executive Forensic Summary");
    expect(decodedPdf).toContain("10. Digital Forensics");
    expect(decodedPdf).toContain("11. Missing, Stripped, or Unsupported Metadata Analysis");
    expect(decodedPdf).toContain("12. Methodological Limitations");

    // 2. Full Analysis-linked 12-section report for Investigator (authorized GPS included cleanly)
    const analysis = await prisma.analysis.create({
      data: {
        mediaId: imgMediaId,
        userId: userAId,
        modality: MediaModality.IMAGE,
        status: "COMPLETED",
        progress: 100,
        prediction: "REAL",
        confidence: 0.91,
        fakeProbability: 0.09,
        realProbability: 0.91,
        uncertaintyStatus: "CONFIDENT",
      },
    });
    const report = await generateAnalysisReport(analysis.id, invId);
    expect(fs.existsSync(report.pdfPath!)).toBe(true);
    const analysisPdfText = decodePdfText(fs.readFileSync(report.pdfPath!));
    expect(analysisPdfText.toLowerCase()).not.toContain("100% authentic");
    expect(analysisPdfText).toContain("37.775");
    expect(analysisPdfText).toContain("12. Methodological Limitations");
  });

  it("persists video timeline events cleanly and halts on evidence tampering before processing", async () => {
    const vidPath = path.join(env.mediaStorageDir, "evidence", `p6-vid-${ts}.mp4`);
    fs.mkdirSync(path.dirname(vidPath), { recursive: true });
    const fakeMp4 = Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41" + "V".repeat(64), "latin1");
    fs.writeFileSync(vidPath, fakeMp4);
    createdStorageFiles.push(vidPath);
    const vidSha = crypto.createHash("sha256").update(fakeMp4).digest("hex");

    const vidMedia = await prisma.media.create({
      data: {
        userId: userAId,
        originalFilename: "timeline_sample.mp4",
        storagePath: vidPath,
        modality: MediaModality.VIDEO,
        detectedMime: "video/mp4",
        claimedExtension: ".mp4",
        fileSizeBytes: BigInt(fakeMp4.length),
        sha256Hash: vidSha,
        forensicsJson: {},
      },
    });
    vidMediaId = vidMedia.id;

    vi.spyOn(aiClient, "invokeCpuForensics").mockResolvedValueOnce({
      valid: true,
      modality: "VIDEO",
      engine_version: "truthledger-forensics-1.0.0",
      metadata_classification: "CONSISTENT",
      forensic_summary: { classification: "POTENTIALLY_RELEVANT_INDICATORS", reason: "Cut at 1.2s." },
      evidence_preservation: { evidence_id: "EVD-VID-01", original_sha256: vidSha, working_copy_sha256: vidSha, original_modified: false },
      metadata_sections: {
        general: { duration_sec: { status: "EXTRACTED", value: 2.0 } },
        sampled_frames: [{ timestamp_sec: 1.2, frame_index: 30, mean_luma: 10 }],
      },
      sampled_frames: [{ timestamp_sec: 1.2, frame_index: 30, mean_luma: 10 }],
      indicators: [{ indicator_name: "Abrupt Cut", severity: "INFO", explanation: "Cut boundary" }],
      timeline: [{ timestamp_sec: 1.2, frame_index: 30, event: "Black Frame Segment", severity: "INFO", evidence: "luma 5" }],
    });

    const trig = await request(app)
      .post("/api/v1/forensics/video")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ mediaId: vidMediaId, sync: true });
    expect(trig.status).toBe(200);
    vidForensicId = trig.body.forensicRecord.id;

    const tl = await request(app)
      .get(`/api/v1/forensics/${vidForensicId}/timeline`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(tl.status).toBe(200);
    expect(tl.body.timeline).toHaveLength(1);
    expect(tl.body.timeline[0].frame_index).toBe(30);

    // Pre-analysis hash mismatch triggers UnrecoverableError and marks ForensicRecord FAILED
    fs.writeFileSync(vidPath, Buffer.from("TAMPERED_BYTES"));
    const tamperedRec = await prisma.forensicRecord.create({
      data: {
        mediaId: vidMediaId,
        userId: userAId,
        modality: MediaModality.VIDEO,
        originalSha256: vidSha,
      },
    });
    await expect(processForensicJob({ forensicRecordId: tamperedRec.id, rethrowTransient: true })).rejects.toThrow(
      UnrecoverableError
    );
    const failedRow = await prisma.forensicRecord.findUniqueOrThrow({ where: { id: tamperedRec.id } });
    expect(failedRow.status).toBe("FAILED");
    expect(failedRow.originalModified).toBe(true);
  });
});
