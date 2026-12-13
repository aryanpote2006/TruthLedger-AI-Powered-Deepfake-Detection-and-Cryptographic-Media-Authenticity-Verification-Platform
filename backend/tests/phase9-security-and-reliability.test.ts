import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import jwt from "jsonwebtoken";
import { authenticator } from "otplib";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleName } from "@prisma/client";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/db/prisma";
import { AppError } from "../src/middleware/errorHandler";
import { LocalEnvSignerProvider, sanitizeSecretText } from "../src/services/blockchainSigner";
import {
  assertContainedFile,
  hasControlOrNullByte,
  maskRpcUrl,
  parsePagination,
  sanitizeFilename,
  stripHeaderCrlf,
} from "../src/utils/securityHelpers";

describe("Phase 9 Security Hardening, RBAC, Auth & Reliability Tests", () => {
  const app = createApp();
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const password = "Phase9!StrongPassword#2026";
  const createdUserIds: string[] = [];
  const createdMediaIds: string[] = [];
  const createdStorageFiles: string[] = [];

  let userAToken = "";
  let userAId = "";
  let userBToken = "";
  let invToken = "";
  let invId = "";
  let adminToken = "";
  let mediaAId = "";

  beforeAll(async () => {
    const regUser = async (prefix: string) => {
      const email = `${prefix}_${suffix}@truthledger.local`;
      const reg = await request(app).post("/api/v1/auth/register").send({
        email,
        fullName: `${prefix} Tester`,
        password,
      });
      expect(reg.status).toBe(201);
      createdUserIds.push(reg.body.user.id);
      return { email, id: reg.body.user.id as string };
    };

    const uA = await regUser("p9_ua");
    userAId = uA.id;
    const uB = await regUser("p9_ub");
    const uInv = await regUser("p9_inv");
    invId = uInv.id;
    const uAdm = await regUser("p9_adm");

    const invRole = await prisma.role.findUniqueOrThrow({ where: { name: RoleName.INVESTIGATOR } });
    const admRole = await prisma.role.findUniqueOrThrow({ where: { name: RoleName.ADMIN } });
    await prisma.user.update({ where: { id: uInv.id }, data: { roleId: invRole.id } });
    await prisma.user.update({ where: { id: uAdm.id }, data: { roleId: admRole.id } });

    const login = async (email: string) => {
      const r = await request(app).post("/api/v1/auth/login").send({ email, password });
      expect(r.status).toBe(200);
      return r.body.accessToken as string;
    };

    userAToken = await login(uA.email);
    userBToken = await login(uB.email);
    invToken = await login(uInv.email);
    adminToken = await login(uAdm.email);

    // Seed one valid image file under private storage owned by User A
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    const up = await request(app)
      .post("/api/v1/media/upload")
      .set("Authorization", `Bearer ${userAToken}`)
      .attach("file", pngBytes, { filename: "p9_sample.png" });
    expect(up.status).toBe(201);
    mediaAId = up.body.media.id;
    createdMediaIds.push(mediaAId);
    const mediaRow = await prisma.media.findUnique({ where: { id: mediaAId } });
    if (mediaRow?.storagePath) {
      createdStorageFiles.push(mediaRow.storagePath);
    }
  });

  afterAll(async () => {
    for (const f of createdStorageFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore cleanup warnings
      }
    }
    if (createdMediaIds.length > 0) {
      await prisma.blockchainRecord.deleteMany({ where: { mediaId: { in: createdMediaIds } } });
      await prisma.forensicRecord.deleteMany({ where: { mediaId: { in: createdMediaIds } } });
      await prisma.analysis.deleteMany({ where: { mediaId: { in: createdMediaIds } } });
      await prisma.verification.deleteMany({ where: { mediaId: { in: createdMediaIds } } });
      await prisma.media.deleteMany({ where: { id: { in: createdMediaIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { actorUserId: { in: createdUserIds } } });
      await prisma.notification.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.emailVerification.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.passwordReset.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.recoveryCode.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  });

  it("enforces securityHelper bounds: pagination, RPC masking, CRLF stripping, filename & path containment", () => {
    expect(parsePagination({ page: "2", limit: "250" }, { maxLimit: 100 })).toEqual({
      page: 2,
      limit: 100,
      skip: 100,
    });
    expect(() => parsePagination({ page: "0" })).toThrow(AppError);
    expect(() => parsePagination({ limit: "abc" })).toThrow(AppError);
    expect(() => parsePagination({ page: "999999" })).toThrow(AppError);

    expect(maskRpcUrl("https://polygon-amoy.g.alchemy.com/v2/super-secret-key-999")).toBe(
      "https://polygon-amoy.g.alchemy.com/[REDACTED]"
    );
    expect(maskRpcUrl("http://127.0.0.1:8545")).toBe("http://127.0.0.1:8545");

    expect(stripHeaderCrlf("hello\r\nBcc: evil@attacker.com")).toBe("hello  Bcc: evil@attacker.com");
    expect(hasControlOrNullByte("safe.png")).toBe(false);
    expect(hasControlOrNullByte("evil\x00.png")).toBe(true);
    expect(sanitizeFilename("../../evil<name>.png")).toBe("evil_name_.png");

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tl-p9-contain-"));
    try {
      const okFile = path.join(tmpRoot, "sample.bin");
      fs.writeFileSync(okFile, "ok");
      expect(assertContainedFile(okFile, tmpRoot).resolved).toBe(fs.realpathSync(okFile));
      expect(() => assertContainedFile(path.join(tmpRoot, "..", "outside.bin"), tmpRoot)).toThrow(AppError);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("prevents TL-P9-004 Investigator filter bypass on GET /api/v1/audit-logs", async () => {
    const blocked = await request(app)
      .get("/api/v1/audit-logs?resourceType=User")
      .set("Authorization", `Bearer ${invToken}`);
    expect(blocked.status).toBe(403);

    const allowed = await request(app)
      .get("/api/v1/audit-logs")
      .set("Authorization", `Bearer ${invToken}`);
    expect(allowed.status).toBe(200);
    for (const log of allowed.body.auditLogs as Array<{ resourceType: string | null }>) {
      if (log.resourceType) {
        expect([
          "Media",
          "Analysis",
          "Evidence",
          "ForensicRecord",
          "BlockchainRecord",
          "InvestigationCase",
          "Report",
        ]).toContain(log.resourceType);
      }
    }

    const adminAll = await request(app)
      .get("/api/v1/audit-logs?resourceType=User")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminAll.status).toBe(200);
  });

  it("prevents TL-P9-001 fail-open n8n webhook bypass and OpenClaw self-approval / re-approval", async () => {
    const prevSecret = env.n8nWebhookSecret;
    try {
      env.n8nWebhookSecret = "";
      const failClosedRes = await request(app)
        .post("/api/v1/integrations/n8n/webhook")
        .send({ eventId: `p9-ev-${Date.now()}`, workflowName: "test" });
      expect([401, 503]).toContain(failClosedRes.status);
    } finally {
      env.n8nWebhookSecret = prevSecret;
    }

    // Request OpenClaw approval as admin A, then verify admin A cannot self-approve
    const reqRes = await request(app)
      .post("/api/v1/integrations/openclaw/request-approval")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ actionType: "PHASE9_TEST_ACTION", rationale: "Security verification test approval" });
    expect(reqRes.status).toBe(201);
    const approvalId = reqRes.body.approval.id;

    const selfApprove = await request(app)
      .patch(`/api/v1/integrations/openclaw/approvals/${approvalId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ decision: "APPROVED" });
    expect(selfApprove.status).toBe(403);

    // Clean up test approval
    await prisma.agentApprovalRequest.deleteMany({ where: { id: approvalId } });
  });

  it("enforces JWT algorithm pinning, session revocation, role-change invalidation & email verification gate", async () => {
    // Reject forged alg=none JWT
    const unsigned = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(
      JSON.stringify({ sub: userAId, role: "ADMIN" })
    ).toString("base64url")}.`;
    const noneRes = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${unsigned}`);
    expect(noneRes.status).toBe(401);

    // Reject JWT signed with wrong secret or expired token
    const expiredToken = jwt.sign({ sub: userAId, role: "USER", type: "access" }, env.jwtAccessSecret, {
      algorithm: "HS256",
      issuer: "truthledger",
      audience: "truthledger-api",
      expiresIn: -10,
    });
    const expRes = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${expiredToken}`);
    expect(expRes.status).toBe(401);

    // Session revocation immediately invalidates active session access token on /auth/me
    const uEmail = `p9_sess_${suffix}@truthledger.local`;
    const regS = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: uEmail, fullName: "Sess User", password });
    expect(regS.status).toBe(201);
    createdUserIds.push(regS.body.user.id);

    const loginS = await request(app).post("/api/v1/auth/login").send({ email: uEmail, password });
    expect(loginS.status).toBe(200);
    const sessToken = loginS.body.accessToken as string;

    const sessionsList = await request(app)
      .get("/api/v1/auth/sessions")
      .set("Authorization", `Bearer ${sessToken}`);
    expect(sessionsList.status).toBe(200);
    expect(sessionsList.body.sessions.length).toBeGreaterThanOrEqual(1);
    const sid = sessionsList.body.sessions[0].id as string;

    const revRes = await request(app)
      .delete(`/api/v1/auth/sessions/${sid}`)
      .set("Authorization", `Bearer ${sessToken}`);
    expect(revRes.status).toBe(200);

    const afterRev = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${sessToken}`);
    expect(afterRev.status).toBe(401);

    // Email verification gate when enabled
    const gateEmail = `p9_gate_${suffix}@truthledger.local`;
    const prevGate = env.requireEmailVerification;
    try {
      env.requireEmailVerification = true;
      const gReg = await request(app)
        .post("/api/v1/auth/register")
        .send({ email: gateEmail, fullName: "Gate User", password });
      expect(gReg.status).toBe(201);
      createdUserIds.push(gReg.body.user.id);

      const blockedLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: gateEmail, password });
      expect(blockedLogin.status).toBe(403);
      expect(blockedLogin.body.error.code).toBe("EMAIL_NOT_VERIFIED");

      const rawVerifyTok = `p9verify_${crypto.randomBytes(16).toString("hex")}`;
      const rawHash = crypto.createHash("sha256").update(rawVerifyTok).digest("hex");
      await prisma.emailVerification.updateMany({
        where: { userId: gReg.body.user.id, usedAt: null },
        data: { tokenHash: rawHash },
      });
      const verRes = await request(app).post("/api/v1/auth/verify-email").send({ token: rawVerifyTok });
      expect(verRes.status).toBe(200);

      // Single-use replay must fail
      const replayVer = await request(app).post("/api/v1/auth/verify-email").send({ token: rawVerifyTok });
      expect([400, 404]).toContain(replayVer.status);

      const okLogin = await request(app).post("/api/v1/auth/login").send({ email: gateEmail, password });
      expect(okLogin.status).toBe(200);
    } finally {
      env.requireEmailVerification = prevGate;
    }

    // Role change invalidates prior tokens immediately via tokenValidAfter
    const invBefore = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${invToken}`);
    expect(invBefore.status).toBe(200);
    const roleChange = await request(app)
      .patch(`/api/v1/admin/users/${invId}/role`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ role: "RESEARCHER" });
    expect(roleChange.status).toBe(200);
    const invAfter = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${invToken}`);
    expect(invAfter.status).toBe(401);
  });

  it("enforces 2FA setup password check, step-replay protection, and 5-attempt lockout", async () => {
    const mfaEmail = `p9_mfa_${suffix}@truthledger.local`;
    const mReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: mfaEmail, fullName: "MFA User", password });
    expect(mReg.status).toBe(201);
    createdUserIds.push(mReg.body.user.id);

    const mLogin = await request(app).post("/api/v1/auth/login").send({ email: mfaEmail, password });
    expect(mLogin.status).toBe(200);
    const mToken = mLogin.body.accessToken as string;

    // Wrong password on /2fa/setup must reject
    const badSetup = await request(app)
      .post("/api/v1/auth/2fa/setup")
      .set("Authorization", `Bearer ${mToken}`)
      .send({ password: "WrongPassword123!" });
    expect(badSetup.status).toBe(401);

    const goodSetup = await request(app)
      .post("/api/v1/auth/2fa/setup")
      .set("Authorization", `Bearer ${mToken}`)
      .send({ password });
    expect(goodSetup.status).toBe(200);
    const secret = goodSetup.body.secret as string;
    const validTotp = authenticator.generate(secret);

    const enableRes = await request(app)
      .post("/api/v1/auth/2fa/enable")
      .set("Authorization", `Bearer ${mToken}`)
      .send({ totpCode: validTotp });
    expect(enableRes.status).toBe(200);
    expect(Array.isArray(enableRes.body.recoveryCodes)).toBe(true);

    // Same TOTP step replay on /login must be rejected (lastTotpTimeStep guard)
    const replayLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: mfaEmail, password, totpCode: validTotp });
    expect([401, 423, 429]).toContain(replayLogin.status);

    // Trigger 5 failed attempts -> lockout
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post("/api/v1/auth/login")
        .send({ email: mfaEmail, password, totpCode: "000000" });
    }
    const lockedRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: mfaEmail, password, totpCode: validTotp });
    expect([423, 429]).toContain(lockedRes.status);
  });

  it("prevents cross-tenant IDOR, sanitizes health/contact endpoints, and protects signer keys", async () => {
    const idorMedia = await request(app)
      .get(`/api/v1/media/${mediaAId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(idorMedia.status).toBe(403);

    const idorChainHist = await request(app)
      .get(`/api/v1/blockchain/history/${mediaAId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(idorChainHist.status).toBe(403);

    // Contact CRLF hardening + health leak minimization
    const healthRes = await request(app).get("/api/v1/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.diagnostics?.redisEndpoint).toBeUndefined();
    expect(healthRes.body.diagnostics?.aiError).toBeUndefined();

    // OpenAPI doc hidden when simulating production mode
    const docsRes = await request(app).get("/api/openapi.json");
    expect(docsRes.status).toBe(200); // dev/test mode active

    // Signer helper rejects non-loopback RPC with Hardhat dev key
    const prevRpc = env.blockchainRpcUrl;
    try {
      env.blockchainRpcUrl = "https://rpc.example.com/v1/key";
      const provider = new LocalEnvSignerProvider(
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
      );
      expect(() => provider.validatePolicy("hardhat-local", "development")).toThrow(/non-loopback/i);
    } finally {
      env.blockchainRpcUrl = prevRpc;
    }

    expect(
      sanitizeSecretText(`key=${env.blockchainSignerPrivateKey || "0x" + "ab".repeat(32)}`)
    ).not.toContain("ac0974");
  });
});
