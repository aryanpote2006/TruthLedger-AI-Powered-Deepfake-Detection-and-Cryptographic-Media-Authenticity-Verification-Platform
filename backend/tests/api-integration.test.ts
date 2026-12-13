import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import request from "supertest";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db/prisma";
import { signN8nPayload } from "../src/services/n8nService";

const dbUrl = process.env.DATABASE_URL || "";
const hasRealDbUrl = Boolean(dbUrl && !dbUrl.includes("YOUR_POSTGRES_PASSWORD"));
const app = createApp();

describe("TruthLedger Unauthenticated & Public API Guards", () => {
  it("exposes health check endpoint", async () => {
    const res = await request(app).get("/api/v1/health");
    expect([200, 503]).toContain(res.status);
    expect(res.body.service).toBe("truthledger-api");
  });

  it("blocks unauthenticated requests to protected /auth/me route", async () => {
    const res = await request(app).get("/api/v1/auth/me");
    expect(res.status).toBe(401);
  });

  it("blocks unauthenticated n8n webhook requests", async () => {
    const res = await request(app).post("/api/v1/integrations/n8n/webhook").send({
      eventId: "unauth-evt",
      workflowName: "analysis-notification",
    });
    expect(res.status).toBe(401);
  });

  it("serves OpenAPI JSON documentation", async () => {
    const res = await request(app).get("/api/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe("3.0.3");
  });
});

describe.sequential("TruthLedger Database-Backed API Integration Tests", () => {
  let dbReachable = false;
  let userId = "";
  let userToken = "";
  let userRefresh = "";
  let adminToken = "";
  let uploadedMediaId = "";
  let uploadedSha = "";
  let createdAnalysisId = "";
  let createdReportId = "";
  const testUserEmail = `testuser_${Date.now()}@truthledger.local`;
  const testPassword = "UserPass!2026";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-api-"));

  beforeAll(async () => {
    if (!hasRealDbUrl) return;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbReachable = true;
    } catch {
      dbReachable = false;
    }
  });

  afterAll(async () => {
    if (dbReachable) {
      await prisma.user.deleteMany({ where: { email: testUserEmail } }).catch(() => undefined);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await prisma.$disconnect().catch(() => undefined);
  });

  const requireDb = () => {
    if (!dbReachable) {
      throw new Error("PostgreSQL unreachable: configure DATABASE_URL in .env and run prisma migrate + seed");
    }
  };

  it("registers a new USER account and persists to PostgreSQL", async () => {
    requireDb();
    const res = await request(app).post("/api/v1/auth/register").send({
      email: testUserEmail,
      fullName: "API Integration Tester",
      password: testPassword,
    });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("USER");
    userId = res.body.user.id;
  });

  it("rejects duplicate email registration with 409", async () => {
    requireDb();
    const res = await request(app).post("/api/v1/auth/register").send({
      email: testUserEmail,
      fullName: "Dup Tester",
      password: testPassword,
    });
    expect(res.status).toBe(409);
  });

  it("rejects invalid login credentials with 401", async () => {
    requireDb();
    const res = await request(app).post("/api/v1/auth/login").send({
      email: testUserEmail,
      password: "WrongPassword123",
    });
    expect(res.status).toBe(401);
  });

  it("authenticates valid credentials and issues JWT + refresh token", async () => {
    requireDb();
    const res = await request(app).post("/api/v1/auth/login").send({
      email: testUserEmail,
      password: testPassword,
    });
    expect(res.status).toBe(200);
    userToken = res.body.accessToken;
    userRefresh = res.body.refreshToken;
    expect(userToken).toBeTruthy();
    expect(userRefresh).toBeTruthy();
  });

  it("rotates refresh tokens and revokes token family on reuse attempt", async () => {
    requireDb();
    const rot1 = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: userRefresh });
    expect(rot1.status).toBe(200);
    expect(rot1.body.refreshToken).not.toBe(userRefresh);

    const replay = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: userRefresh });
    expect(replay.status).toBe(401);

    const loginAgain = await request(app).post("/api/v1/auth/login").send({
      email: testUserEmail,
      password: testPassword,
    });
    userToken = loginAgain.body.accessToken;
  });

  it("enforces server-side RBAC denying USER access to admin and investigator routes", async () => {
    requireDb();
    const rAdmin = await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${userToken}`);
    expect(rAdmin.status).toBe(403);

    const rCases = await request(app)
      .get("/api/v1/cases")
      .set("Authorization", `Bearer ${userToken}`);
    expect(rCases.status).toBe(403);
  });

  it("rejects spoofed non-media upload via magic-byte validation", async () => {
    requireDb();
    const spoofPath = path.join(tmpDir, "bad.jpg");
    fs.writeFileSync(spoofPath, "NOT_A_REAL_JPEG_CONTENT");
    const res = await request(app)
      .post("/api/v1/media/upload")
      .set("Authorization", `Bearer ${userToken}`)
      .attach("file", spoofPath);
    expect(res.status).toBe(415);
  });

  it("uploads valid PNG to private storage and computes SHA-256 fingerprint", async () => {
    requireDb();
    const validPngPath = path.join(tmpDir, "valid.png");
    const minimalPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    fs.writeFileSync(validPngPath, minimalPng);
    const res = await request(app)
      .post("/api/v1/media/upload")
      .set("Authorization", `Bearer ${userToken}`)
      .attach("file", validPngPath);
    expect(res.status).toBe(201);
    uploadedMediaId = res.body.media.id;
    uploadedSha = res.body.media.sha256Hash;
    expect(uploadedSha).toHaveLength(64);
  });

  it("verifies matching and mismatched SHA-256 digests in PostgreSQL", async () => {
    requireDb();
    const cmpMatch = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ submittedSha256: uploadedSha, referenceSha256: uploadedSha, mediaId: uploadedMediaId });
    expect(cmpMatch.status).toBe(201);
    expect(cmpMatch.body.verification.matched).toBe(true);

    const cmpDiff = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ submittedSha256: "f".repeat(64), referenceSha256: uploadedSha });
    expect(cmpDiff.status).toBe(201);
    expect(cmpDiff.body.verification.matched).toBe(false);
  });

  it("persists analysis and generates downloadable PDF report", async () => {
    requireDb();
    const analysis = await prisma.analysis.create({
      data: {
        mediaId: uploadedMediaId,
        userId,
        modality: "IMAGE",
        status: "COMPLETED",
        prediction: "UNCERTAIN",
        confidence: 0.52,
        fakeProbability: 0.48,
        realProbability: 0.52,
        uncertaintyStatus: "UNCERTAIN",
        uncertaintyReasons: ["No frontal face localized; probabilistic ambiguity check."],
        deviceUsed: "cuda:0",
        processingTimeMs: 42.5,
        rawResultJson: {
          model_license: "Apache-2.0",
          supported_scope: "Human portraits & facial deepfakes",
          gpu_peak_vram_mb: 343.55,
          shannon_entropy: 0.9988,
        },
        knownLimitations: ["Integration test record"],
      },
    });
    createdAnalysisId = analysis.id;

    const rptRes = await request(app)
      .post("/api/v1/reports/generate")
      .set("Authorization", `Bearer ${userToken}`)
      .send({ analysisId: createdAnalysisId });
    expect(rptRes.status).toBe(201);
    createdReportId = rptRes.body.report.id;
    expect(rptRes.body.report.limitationsText).not.toContain("100% Authentic");

    const pdfRes = await request(app)
      .get(`/api/v1/reports/${createdReportId}/download`)
      .set("Authorization", `Bearer ${userToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers["content-type"]).toContain("application/pdf");
    const pdfBuf = pdfRes.body as Buffer;
    expect(pdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(pdfBuf.length).toBeGreaterThan(1000);
    expect(pdfBuf.toString("latin1")).not.toContain("100% Authentic");

    // Verify a second unrelated USER cannot download or compare against another user's private media/report
    const peerEmail = `peer_${Date.now()}@truthledger.local`;
    await request(app).post("/api/v1/auth/register").send({
      email: peerEmail,
      fullName: "Unauthorized Peer",
      password: testPassword,
    });
    const peerLogin = await request(app).post("/api/v1/auth/login").send({
      email: peerEmail,
      password: testPassword,
    });
    const peerToken = peerLogin.body.accessToken;
    const unauthDownload = await request(app)
      .get(`/api/v1/reports/${createdReportId}/download`)
      .set("Authorization", `Bearer ${peerToken}`);
    expect(unauthDownload.status).toBe(403);
    const unauthCompare = await request(app)
      .post("/api/v1/verification/compare")
      .set("Authorization", `Bearer ${peerToken}`)
      .send({ mediaId: uploadedMediaId });
    expect(unauthCompare.status).toBe(403);
    await prisma.user.deleteMany({ where: { email: peerEmail } });
  });

  it("allows ADMIN access to live database dashboard statistics and OpenClaw approval queue", async () => {
    requireDb();
    const adminLogin = await request(app).post("/api/v1/auth/login").send({
      email: "admin@truthledger.local",
      password: process.env.SEED_ADMIN_PASSWORD || "TruthLedgerAdmin!2026",
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.accessToken;

    const adminDash = await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminDash.status).toBe(200);
    expect(adminDash.body.stats.users.total).toBeGreaterThanOrEqual(1);

    const ocApproval = await request(app)
      .post("/api/v1/integrations/openclaw/request-approval")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        actionType: "suspend_account",
        targetResource: testUserEmail,
        rationale: "Testing human-in-the-loop gate",
      });
    expect(ocApproval.status).toBe(201);
    expect(ocApproval.body.approval.status).toBe("PENDING_APPROVAL");
  });

  it("authenticates signed n8n webhooks and prevents duplicate event execution", async () => {
    requireDb();
    const evtId = `test-evt-${crypto.randomUUID()}`;
    const payload = { eventId: evtId, workflowName: "analysis-notification", action: "log" };
    const sig = signN8nPayload(JSON.stringify(payload));

    const wh1 = await request(app)
      .post("/api/v1/integrations/n8n/webhook")
      .set("X-TruthLedger-Signature", sig)
      .send(payload);
    expect(wh1.status).toBe(201);

    const whDup = await request(app)
      .post("/api/v1/integrations/n8n/webhook")
      .set("X-TruthLedger-Signature", sig)
      .send(payload);
    expect(whDup.status).toBe(200);
    expect(whDup.body.deduplicated).toBe(true);
  });
});
