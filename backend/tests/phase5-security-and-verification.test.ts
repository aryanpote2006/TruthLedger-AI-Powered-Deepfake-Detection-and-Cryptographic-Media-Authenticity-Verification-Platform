import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import request from "supertest";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  AnalysisStatus,
  MediaModality,
  PredictionLabel,
  RoleName,
  UncertaintyStatus,
} from "@prisma/client";
import { Queue, QueueEvents, Worker } from "bullmq";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import {
  closeRedisClient,
  createRedisClient,
} from "../src/config/redis";
import { prisma } from "../src/db/prisma";
import { generateAnalysisReport } from "../src/services/reportService";
import { registerFingerprintOnChain } from "../src/services/blockchainService";
import { processAnalysisJob } from "../src/workers/analysisProcessor";

const app = createApp();

describe.sequential("Phase 5 Security, Ownership, Verification, Worker Retry, PDF & Blockchain Guards", () => {
  const ts = Date.now();
  const userAEmail = `p5_usera_${ts}@truthledger.local`;
  const userBEmail = `p5_userb_${ts}@truthledger.local`;
  const researcherEmail = `p5_res_${ts}@truthledger.local`;
  const researcherBEmail = `p5_resb_${ts}@truthledger.local`;
  const password = "Phase5!StrongPassword";

  let userAId = "";
  let userBId = "";
  let researcherId = "";
  let researcherBId = "";

  let tokenA = "";
  let tokenB = "";
  let tokenResearcher = "";
  let tokenResearcherB = "";

  let mediaAId = "";
  let mediaASha = "";
  let mediaBId = "";
  let mediaBSha = "";
  let analysisAId = "";
  let datasetAId = "";

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-phase5-"));
  const testQueueName = `tl-p5-retry-${ts}`;

  beforeAll(async () => {
    const regA = await request(app).post("/api/v1/auth/register").send({
      email: userAEmail,
      fullName: "Phase5 User A",
      password,
    });
    expect(regA.status).toBe(201);
    userAId = regA.body.user.id;
    const loginA = await request(app).post("/api/v1/auth/login").send({ email: userAEmail, password });
    expect(loginA.status).toBe(200);
    tokenA = loginA.body.accessToken;

    const regB = await request(app).post("/api/v1/auth/register").send({
      email: userBEmail,
      fullName: "Phase5 User B",
      password,
    });
    expect(regB.status).toBe(201);
    userBId = regB.body.user.id;
    const loginB = await request(app).post("/api/v1/auth/login").send({ email: userBEmail, password });
    expect(loginB.status).toBe(200);
    tokenB = loginB.body.accessToken;

    const regR1 = await request(app).post("/api/v1/auth/register").send({
      email: researcherEmail,
      fullName: "Phase5 Researcher 1",
      password,
    });
    expect(regR1.status).toBe(201);
    researcherId = regR1.body.user.id;

    const regR2 = await request(app).post("/api/v1/auth/register").send({
      email: researcherBEmail,
      fullName: "Phase5 Researcher 2",
      password,
    });
    expect(regR2.status).toBe(201);
    researcherBId = regR2.body.user.id;

    const resRole = await prisma.role.findUniqueOrThrow({ where: { name: RoleName.RESEARCHER } });
    await prisma.user.updateMany({
      where: { id: { in: [researcherId, researcherBId] } },
      data: { roleId: resRole.id },
    });

    const loginR1 = await request(app).post("/api/v1/auth/login").send({ email: researcherEmail, password });
    tokenResearcher = loginR1.body.accessToken;
    const loginR2 = await request(app).post("/api/v1/auth/login").send({ email: researcherBEmail, password });
    tokenResearcherB = loginR2.body.accessToken;

    // Upload real minimal PNG files for user A and user B
    const png1x1A = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc0000001849444154789c63f80f040c0c4000c201020012010018e001053b27e9640000000049454e44ae426082",
      "hex"
    );
    const png1x1B = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc0000001849444154789c63606060f80f00040100020012010018e00105aa6b39490000000049454e44ae426082",
      "hex"
    );
    const fileAPath = path.join(tmpDir, "evidenceA.png");
    const fileBPath = path.join(tmpDir, "evidenceB.png");
    fs.writeFileSync(fileAPath, png1x1A);
    fs.writeFileSync(fileBPath, png1x1B);

    const upA = await request(app)
      .post("/api/v1/media/upload")
      .set("Authorization", `Bearer ${tokenA}`)
      .attach("file", fileAPath);
    expect(upA.status).toBe(201);
    mediaAId = upA.body.media.id;
    mediaASha = upA.body.media.sha256Hash;

    const upB = await request(app)
      .post("/api/v1/media/upload")
      .set("Authorization", `Bearer ${tokenB}`)
      .attach("file", fileBPath);
    expect(upB.status).toBe(201);
    mediaBId = upB.body.media.id;
    mediaBSha = upB.body.media.sha256Hash;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    const uids = [userAId, userBId, researcherId, researcherBId].filter(Boolean);
    await prisma.media
      .findMany({ where: { userId: { in: uids } } })
      .then((items) => {
        for (const m of items) {
          if (m.storagePath && fs.existsSync(m.storagePath)) fs.unlinkSync(m.storagePath);
        }
      })
      .catch(() => undefined);
    await prisma.report
      .findMany({ where: { userId: { in: uids } } })
      .then((reports) => {
        for (const r of reports) {
          if (r.pdfPath && fs.existsSync(r.pdfPath)) fs.unlinkSync(r.pdfPath);
        }
      })
      .catch(() => undefined);
    await prisma.user
      .deleteMany({
        where: { email: { in: [userAEmail, userBEmail, researcherEmail, researcherBEmail] } },
      })
      .catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await prisma.$disconnect().catch(() => undefined);
  });

  // --- SHA-256 Ownership & Verification Tests (All 6+ required scenarios) ---

  it("allows authorized owner to hash and register their media fingerprint", async () => {
    const res = await request(app)
      .post("/api/v1/verification/hash")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ mediaId: mediaAId, label: "owner-baseline" });
    expect(res.status).toBe(201);
    expect(res.body.sha256Hash).toBe(mediaASha);
  });

  it("blocks unauthorized user from hashing or comparing another user's private media", async () => {
    const hashRes = await request(app)
      .post("/api/v1/verification/hash")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ mediaId: mediaAId });
    expect(hashRes.status).toBe(403);

    const cmpSubRes = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ mediaId: mediaAId, referenceSha256: mediaBSha });
    expect(cmpSubRes.status).toBe(403);

    const cmpRefRes = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ submittedSha256: mediaBSha, referenceMediaId: mediaAId });
    expect(cmpRefRes.status).toBe(403);
  });

  it("returns 404 when verification targets a nonexistent media ID", async () => {
    const res = await request(app)
      .post("/api/v1/verification/hash")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ mediaId: "00000000-0000-0000-0000-000000000999" });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("MEDIA_NOT_FOUND");
  });

  it("rejects malformed invalid SHA-256 digests with 400", async () => {
    const res = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ submittedSha256: "zz-not-hex" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_SHA256");
  });

  it("returns MATCHED for identical hashes and MISMATCH for nonmatching hashes", async () => {
    const matchRes = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ submittedSha256: mediaASha, referenceSha256: mediaASha });
    expect(matchRes.status).toBe(201);
    expect(matchRes.body.verification.status).toBe("MATCHED");
    expect(matchRes.body.verification.matched).toBe(true);

    const mismatchRes = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ submittedSha256: mediaASha, referenceSha256: mediaBSha });
    expect(mismatchRes.status).toBe(201);
    expect(mismatchRes.body.verification.status).toBe("MISMATCH");
    expect(mismatchRes.body.verification.matched).toBe(false);
  });

  it("prevents cross-user private hash probing when non-privileged user omits referenceSha256", async () => {
    const probeRes = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ submittedSha256: mediaASha });
    expect(probeRes.status).toBe(201);
    expect(probeRes.body.verification.status).toBe("NOT_FOUND");
    expect(probeRes.body.verification.matched).toBe(false);
  });

  // --- RBAC, Cross-User Ownership, and Admin Enforcement ---

  it("enforces ownership on analyses, batch jobs, reports, research datasets, and admin routes", async () => {
    const analysis = await prisma.analysis.create({
      data: {
        mediaId: mediaAId,
        userId: userAId,
        modality: MediaModality.IMAGE,
        status: AnalysisStatus.COMPLETED,
        progress: 100,
        prediction: PredictionLabel.REAL,
        confidence: 0.92,
        fakeProbability: 0.08,
        realProbability: 0.92,
        uncertaintyStatus: UncertaintyStatus.CONFIDENT,
      },
    });
    analysisAId = analysis.id;

    // RESEARCHER must NOT read regular user's private analysis, trigger batch on it, or access its report
    const resAnalyzeGet = await request(app)
      .get(`/api/v1/analyze/${analysisAId}`)
      .set("Authorization", `Bearer ${tokenResearcher}`);
    expect(resAnalyzeGet.status).toBe(403);

    const resBatch = await request(app)
      .post("/api/v1/analyze/batch")
      .set("Authorization", `Bearer ${tokenResearcher}`)
      .send({ mediaIds: [mediaAId] });
    expect(resBatch.status).toBe(403);

    const resReportGen = await request(app)
      .post("/api/v1/reports/generate")
      .set("Authorization", `Bearer ${tokenResearcher}`)
      .send({ analysisId: analysisAId });
    expect(resReportGen.status).toBe(403);

    // Researcher B cannot delete Researcher 1's dataset
    const dsCreate = await request(app)
      .post("/api/v1/research/datasets")
      .set("Authorization", `Bearer ${tokenResearcher}`)
      .send({ name: "Owned Dataset", modality: "IMAGE", itemCount: 10 });
    expect(dsCreate.status).toBe(201);
    datasetAId = dsCreate.body.dataset.id;

    const dsDeleteOther = await request(app)
      .delete(`/api/v1/research/datasets/${datasetAId}`)
      .set("Authorization", `Bearer ${tokenResearcherB}`);
    expect(dsDeleteOther.status).toBe(403);

    // Non-admin blocked from admin endpoints
    for (const tok of [tokenA, tokenResearcher]) {
      const adm = await request(app).get("/api/v1/admin/system-health").set("Authorization", `Bearer ${tok}`);
      expect(adm.status).toBe(403);
    }
  });

  // --- Forensic Report Separation & Wording Verification ---

  it("generates separated forensic PDF report for REAL verdict without ever claiming 100% Authentic", async () => {
    const report = await generateAnalysisReport(analysisAId, userAId);
    expect(report.reportCode).toMatch(/^TL-/);
    expect(report.pdfPath).toBeTruthy();
    expect(fs.existsSync(report.pdfPath!)).toBe(true);

    const aiJson = report.aiAssessmentJson as Record<string, any>;
    const cryptoJson = report.cryptoIntegrityJson as Record<string, any>;
    const chainJson = report.blockchainStatusJson as Record<string, any>;
    expect(aiJson.interpretation).toContain(
      "No manipulation detected by the configured models within the available evidence"
    );
    expect(cryptoJson.sha256Hash).toBe(mediaASha);
    expect(chainJson.status).toBe("NOT_REGISTERED");

    const rawPdf = fs.readFileSync(report.pdfPath!);
    expect(rawPdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(rawPdf.toString("latin1").toLowerCase()).not.toContain("100% authentic");

    // Authorized owner can download via API, other user cannot
    const dlOwner = await request(app)
      .get(`/api/v1/reports/${report.id}/download`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(dlOwner.status).toBe(200);
    expect(dlOwner.headers["content-type"]).toContain("application/pdf");

    const dlOther = await request(app)
      .get(`/api/v1/reports/${report.id}/download`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(dlOther.status).toBe(403);
  });

  // --- BullMQ Real Redis Worker Retries vs Unrecoverable Error ---

  it("retries transient AI errors in BullMQ and halts retries via UnrecoverableError on invalid media", async () => {
    const queueConn = createRedisClient("p5-q-test", { lazyConnect: true, maxRetriesPerRequest: null });
    const workerConn = createRedisClient("p5-w-test", { lazyConnect: false, maxRetriesPerRequest: null });
    const eventsConn = createRedisClient("p5-e-test", { lazyConnect: true, maxRetriesPerRequest: null });

    const queue = new Queue(testQueueName, { connection: queueConn });
    const events = new QueueEvents(testQueueName, { connection: eventsConn });
    await Promise.all([queue.waitUntilReady(), events.waitUntilReady()]);

    let transientCalls = 0;
    let permanentCalls = 0;

    const aTransient = await prisma.analysis.create({
      data: { mediaId: mediaAId, userId: userAId, modality: MediaModality.IMAGE, status: AnalysisStatus.QUEUED },
    });
    const aPermanent = await prisma.analysis.create({
      data: { mediaId: mediaBId, userId: userBId, modality: MediaModality.IMAGE, status: AnalysisStatus.QUEUED },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("detector_profile=dual")) {
        transientCalls += 1;
        if (transientCalls === 1) {
          return new Response(JSON.stringify({ detail: "Temporary GPU busy" }), { status: 503 });
        }
        return new Response(
          JSON.stringify({
            status: "COMPLETED",
            prediction: "REAL",
            confidence: 0.91,
            fake_probability: 0.09,
            real_probability: 0.91,
            uncertainty_status: "CONFIDENT",
            uncertainty_reasons: [],
            model_name: "dima806/deepfake_vs_real_image_detection",
            model_version: "vit-base-patch16-224-v1",
            indicators: [],
          }),
          { status: 200 }
        );
      }
      permanentCalls += 1;
      return new Response(
        JSON.stringify({
          status: "FAILED",
          error_code: "INVALID_IMAGE_FILE",
          error: "Corrupt image bytes rejected permanently",
        }),
        { status: 200 }
      );
    });

    const worker = new Worker(
      testQueueName,
      async (job) => {
        const result = await processAnalysisJob({
          analysisId: job.data.analysisId,
          detectorProfile: job.data.detectorProfile,
          rethrowTransient: true,
        });
        return { id: result.id, status: result.status };
      },
      { connection: workerConn }
    );
    await worker.waitUntilReady();

    try {
      const jRetry = await queue.add(
        "retry-case",
        { analysisId: aTransient.id, detectorProfile: "dual" },
        { attempts: 3, backoff: { type: "fixed", delay: 100 } }
      );
      await jRetry.waitUntilFinished(events, 15_000);
      expect(transientCalls).toBe(2);
      const dbTransient = await prisma.analysis.findUniqueOrThrow({ where: { id: aTransient.id } });
      expect(dbTransient.status).toBe(AnalysisStatus.COMPLETED);

      const jPerm = await queue.add(
        "perm-case",
        { analysisId: aPermanent.id, detectorProfile: "face" },
        { attempts: 3, backoff: { type: "fixed", delay: 100 } }
      );
      await expect(jPerm.waitUntilFinished(events, 15_000)).rejects.toThrow(/Corrupt image bytes/);
      expect(permanentCalls).toBe(1);
      const dbPerm = await prisma.analysis.findUniqueOrThrow({ where: { id: aPermanent.id } });
      expect(dbPerm.status).toBe(AnalysisStatus.FAILED);
    } finally {
      fetchSpy.mockRestore();
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
      await closeRedisClient(eventsConn);
      await closeRedisClient(workerConn);
      await closeRedisClient(queueConn);
    }
  });

  // --- Blockchain Fail-Closed Production Signer Guard ---

  it("refuses Hardhat well-known test signer if configured outside hardhat-local development mode", async () => {
    const origNet = env.blockchainNetwork;
    const origKey = env.blockchainSignerPrivateKey;
    const origAddr = env.contractAddress;
    try {
      env.blockchainNetwork = "polygon-amoy";
      env.contractAddress = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
      env.blockchainSignerPrivateKey =
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
      await expect(
        registerFingerprintOnChain({
          sha256Hash: crypto.randomBytes(32).toString("hex"),
          modality: "IMAGE",
          mediaRefId: "guard-test",
        })
      ).rejects.toThrow(/hardhat-local/i);
    } finally {
      env.blockchainNetwork = origNet;
      env.blockchainSignerPrivateKey = origKey;
      env.contractAddress = origAddr;
    }
  });
});
