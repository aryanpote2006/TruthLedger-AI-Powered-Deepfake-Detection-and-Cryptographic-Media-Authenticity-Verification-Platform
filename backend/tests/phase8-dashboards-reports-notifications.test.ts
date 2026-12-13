import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { AnalysisStatus, MediaModality, PredictionLabel, RoleName } from "@prisma/client";
import { createApp } from "../src/app";
import { prisma } from "../src/db/prisma";
import * as emailService from "../src/services/emailService";
import { renderEmailTemplate } from "../src/services/emailTemplates";
import { dispatchNotification } from "../src/services/notificationService";
import { generateAnalysisReport } from "../src/services/reportService";

const app = createApp();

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

describe.sequential("Phase 8 Dashboards, Analytics, Reports, Notifications & Security", () => {
  const ts = Date.now();
  const userAEmail = `p8_usera_${ts}@truthledger.local`;
  const userBEmail = `p8_userb_${ts}@truthledger.local`;
  const resEmail = `p8_res_${ts}@truthledger.local`;
  const invEmail = `p8_inv_${ts}@truthledger.local`;
  const admEmail = `p8_adm_${ts}@truthledger.local`;
  const password = "Phase8!StrongPassword";

  let userAId = "";
  let userBId = "";
  let resId = "";
  let invId = "";
  let admId = "";
  let tokenA = "";
  let tokenB = "";
  let tokenRes = "";
  let tokenInv = "";
  let tokenAdm = "";
  let mediaAId = "";
  let analysisAId = "";
  let reportAId = "";

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-phase8-"));
  const createdFiles: string[] = [];

  beforeAll(async () => {
    const [rA, rB, rRes, rInv, rAdm] = await Promise.all([
      request(app).post("/api/v1/auth/register").send({ email: userAEmail, fullName: "P8 User A", password }),
      request(app).post("/api/v1/auth/register").send({ email: userBEmail, fullName: "P8 User B", password }),
      request(app).post("/api/v1/auth/register").send({ email: resEmail, fullName: "P8 Researcher", password }),
      request(app).post("/api/v1/auth/register").send({ email: invEmail, fullName: "P8 Investigator", password }),
      request(app).post("/api/v1/auth/register").send({ email: admEmail, fullName: "P8 Admin", password }),
    ]);
    userAId = rA.body.user.id;
    userBId = rB.body.user.id;
    resId = rRes.body.user.id;
    invId = rInv.body.user.id;
    admId = rAdm.body.user.id;

    const [roleRes, roleInv, roleAdm] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { name: RoleName.RESEARCHER } }),
      prisma.role.findUniqueOrThrow({ where: { name: RoleName.INVESTIGATOR } }),
      prisma.role.findUniqueOrThrow({ where: { name: RoleName.ADMIN } }),
    ]);

    await Promise.all([
      prisma.user.update({ where: { id: resId }, data: { roleId: roleRes.id } }),
      prisma.user.update({ where: { id: invId }, data: { roleId: roleInv.id } }),
      prisma.user.update({ where: { id: admId }, data: { roleId: roleAdm.id } }),
    ]);

    const [lA, lB, lRes, lInv, lAdm] = await Promise.all([
      request(app).post("/api/v1/auth/login").send({ email: userAEmail, password }),
      request(app).post("/api/v1/auth/login").send({ email: userBEmail, password }),
      request(app).post("/api/v1/auth/login").send({ email: resEmail, password }),
      request(app).post("/api/v1/auth/login").send({ email: invEmail, password }),
      request(app).post("/api/v1/auth/login").send({ email: admEmail, password }),
    ]);
    tokenA = lA.body.accessToken;
    tokenB = lB.body.accessToken;
    tokenRes = lRes.body.accessToken;
    tokenInv = lInv.body.accessToken;
    tokenAdm = lAdm.body.accessToken;

    const sampleFile = path.join(tmpDir, "phase8_probe.jpg");
    const bytes = crypto.randomBytes(128);
    fs.writeFileSync(sampleFile, bytes);
    createdFiles.push(sampleFile);
    const sha256Hash = crypto.createHash("sha256").update(bytes).digest("hex");

    const media = await prisma.media.create({
      data: {
        userId: userAId,
        originalFilename: `phase8_probe_${ts}.jpg`,
        storagePath: sampleFile,
        modality: MediaModality.IMAGE,
        detectedMime: "image/jpeg",
        claimedExtension: ".jpg",
        fileSizeBytes: BigInt(bytes.length),
        sha256Hash,
        forensicsJson: { fileName: "phase8_probe.jpg", gpsLatitude: 37.77 },
      },
    });
    mediaAId = media.id;

    const analysis = await prisma.analysis.create({
      data: {
        mediaId: mediaAId,
        userId: userAId,
        modality: MediaModality.IMAGE,
        status: AnalysisStatus.COMPLETED,
        progress: 100,
        prediction: PredictionLabel.REAL,
        confidence: 0.89,
        fakeProbability: 0.11,
        realProbability: 0.89,
        uncertaintyStatus: "CONFIDENT",
        processingTimeMs: 42,
        deviceUsed: "cpu",
        completedAt: new Date(),
      },
    });
    analysisAId = analysis.id;
  });

  afterAll(async () => {
    const reports = await prisma.report.findMany({ where: { userId: { in: [userAId, userBId, admId] } } });
    for (const r of reports) {
      if (r.pdfPath && fs.existsSync(r.pdfPath)) {
        try { fs.unlinkSync(r.pdfPath); } catch { /* ignore */ }
      }
    }
    await prisma.user.deleteMany({
      where: { id: { in: [userAId, userBId, resId, invId, admId].filter(Boolean) } },
    });
    for (const f of createdFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ }
    }
    try { fs.rmdirSync(tmpDir); } catch { /* ignore */ }
  });

  it("renders all 9 responsive HTML and text email templates without private keys or GPS leaks", () => {
    const rendered = [
      renderEmailTemplate({ kind: "welcome", fullName: "Alice" }),
      renderEmailTemplate({ kind: "email_verification", fullName: "Alice", verifyUrl: "http://localhost:5173/login?verifyToken=tok", token: "tok123" }),
      renderEmailTemplate({ kind: "password_reset", fullName: "Alice", resetUrl: "http://localhost:5173/forgot-password?resetToken=tok", token: "tok123" }),
      renderEmailTemplate({ kind: "analysis_completed", filename: "probe.jpg", modality: "IMAGE", analysisId: "an1", sha256Hash: "a".repeat(64), prediction: "REAL", uncertaintyStatus: "CONFIDENT", confidence: 0.91 }),
      renderEmailTemplate({ kind: "analysis_failed", filename: "bad.jpg", modality: "IMAGE", analysisId: "an2", reason: "Corrupted file" }),
      renderEmailTemplate({ kind: "forensics_completed", filename: "probe.jpg", modality: "IMAGE", forensicRecordId: "fr1", summaryClassification: "CONSISTENT" }),
      renderEmailTemplate({ kind: "blockchain_update", filename: "probe.jpg", sha256Hash: "a".repeat(64), status: "CONFIRMED", network: "hardhat-local", chainId: 31337, transactionHash: "0x" + "b".repeat(64) }),
      renderEmailTemplate({ kind: "report_ready", reportCode: "TL-RPT-1", filename: "probe.jpg", reportId: "rp1", sha256Hash: "a".repeat(64), pdfSha256Hash: "c".repeat(64) }),
      renderEmailTemplate({ kind: "security_alert", fullName: "Alice", eventSummary: "2FA Enabled", actionTimeIso: "2026-12-13T08:30:00Z" }),
    ];

    for (const r of rendered) {
      expect(r.subject.length).toBeGreaterThan(5);
      expect(r.text.length).toBeGreaterThan(20);
      expect(r.html).toContain("TruthLedger");
      expect(r.html.toLowerCase()).not.toContain("100% authentic");
      expect(r.text.toLowerCase()).not.toContain("gpslatitude");
    }
  });

  it("enforces role boundaries across User, Researcher, Investigator, and Admin analytics & dashboards", async () => {
    const [userDash, userActivity, userAnalytics] = await Promise.all([
      request(app).get("/api/v1/dashboard/overview").set("Authorization", `Bearer ${tokenA}`),
      request(app).get("/api/v1/dashboard/activity").set("Authorization", `Bearer ${tokenA}`),
      request(app).get("/api/v1/analytics/overview?window=30d&modality=IMAGE").set("Authorization", `Bearer ${tokenA}`),
    ]);
    expect(userDash.status).toBe(200);
    expect(userDash.body.stats.completedCount).toBe(1);
    expect(userActivity.status).toBe(200);
    expect(userActivity.body.activity.length).toBeGreaterThanOrEqual(2);
    expect(userAnalytics.status).toBe(200);
    expect(userAnalytics.body.scopedToSelf).toBe(true);
    expect(userAnalytics.body.metrics.totalUsers).toBeUndefined();
    expect(userAnalytics.body.accuracyDisclaimer).toContain("ground-truth benchmarks");

    // User B has 0 records; cannot view admin/researcher/investigator dashboards
    const dashB = await request(app).get("/api/v1/dashboard/overview").set("Authorization", `Bearer ${tokenB}`);
    expect(dashB.body.stats.analysesCount).toBe(0);
    expect((await request(app).get("/api/v1/research/overview").set("Authorization", `Bearer ${tokenA}`)).status).toBe(403);
    expect((await request(app).get("/api/v1/cases").set("Authorization", `Bearer ${tokenA}`)).status).toBe(403);
    expect((await request(app).get("/api/v1/admin/dashboard").set("Authorization", `Bearer ${tokenA}`)).status).toBe(403);
    expect((await request(app).get("/api/v1/audit-logs").set("Authorization", `Bearer ${tokenA}`)).status).toBe(403);

    // Researcher accesses anonymized stats + CSV export, but NEVER admin system-health or cases
    const resOverview = await request(app).get("/api/v1/research/overview").set("Authorization", `Bearer ${tokenRes}`);
    expect(resOverview.status).toBe(200);
    expect(resOverview.body.anonymized).toBe(true);
    const resExport = await request(app).get("/api/v1/research/export?format=csv").set("Authorization", `Bearer ${tokenRes}`);
    expect(resExport.status).toBe(200);
    expect(resExport.text).toContain("section,key,count");
    expect((await request(app).get("/api/v1/admin/system-health").set("Authorization", `Bearer ${tokenRes}`)).status).toBe(403);

    // Investigator accesses cases and scoped audit logs, but not admin dashboard
    expect((await request(app).get("/api/v1/cases").set("Authorization", `Bearer ${tokenInv}`)).status).toBe(200);
    const invAudit = await request(app).get("/api/v1/audit-logs").set("Authorization", `Bearer ${tokenInv}`);
    expect(invAudit.status).toBe(200);
    expect(invAudit.body.scopedToInvestigatorEvidence).toBe(true);
    expect((await request(app).get("/api/v1/admin/dashboard").set("Authorization", `Bearer ${tokenInv}`)).status).toBe(403);

    // Admin accesses full system health & notification delivery monitoring
    const [admDash, admHealth, admAnalytic] = await Promise.all([
      request(app).get("/api/v1/admin/dashboard").set("Authorization", `Bearer ${tokenAdm}`),
      request(app).get("/api/v1/admin/system-health").set("Authorization", `Bearer ${tokenAdm}`),
      request(app).get("/api/v1/analytics/overview?window=7d").set("Authorization", `Bearer ${tokenAdm}`),
    ]);
    expect(admDash.status).toBe(200);
    expect(admDash.body.stats.notifications).toBeDefined();
    expect(admHealth.status).toBe(200);
    expect(admHealth.body.expressApi.connected).toBe(true);
    expect(admAnalytic.status).toBe(200);
    expect(admAnalytic.body.metrics.totalUsers).toBeGreaterThanOrEqual(5);
  });

  it("generates versioned PDFs with SHA-256 checksums, blocks tampering/IDOR/traversal, and verifies download audit logs", async () => {
    const gen1 = await request(app)
      .post("/api/v1/reports/generate")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ analysisId: analysisAId });
    expect(gen1.status).toBe(201);
    reportAId = gen1.body.report.id;
    expect(gen1.body.report.version).toBe(1);
    expect(gen1.body.report.pdfSha256Hash).toMatch(/^[0-9a-f]{64}$/);
    expect(gen1.body.report.pdfPath).toBeUndefined();

    // Generate v2 via evidenceId alias route
    const gen2 = await request(app)
      .post(`/api/v1/reports/${mediaAId}/generate`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(gen2.status).toBe(201);
    expect(gen2.body.report.version).toBe(2);

    // Cross-user IDOR denied (403)
    expect((await request(app).get(`/api/v1/reports/${reportAId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).get(`/api/v1/reports/${reportAId}/download`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);

    // Path traversal / invalid ID blocked (400)
    expect((await request(app).get("/api/v1/reports/..%2F..%2Fetc/download").set("Authorization", `Bearer ${tokenA}`)).status).toBe(400);

    // Authorized download returns binary PDF + X-Report-SHA256 matching stored checksum
    const dl = await request(app)
      .get(`/api/v1/reports/${reportAId}/download`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(dl.status).toBe(200);
    expect(dl.headers["x-report-sha256"]).toBe(gen1.body.report.pdfSha256Hash);
    const decoded = decodePdfText(dl.body);
    expect(decoded.toLowerCase()).not.toContain("100% authentic");
    expect(decoded).toContain("Disclaimer:");
    expect(decoded).toContain("Final Findings");

    // Verify downloadCount incremented & REPORT_DOWNLOADED audit event recorded
    const detail = await request(app).get(`/api/v1/reports/${reportAId}`).set("Authorization", `Bearer ${tokenA}`);
    expect(detail.body.report.downloadCount).toBe(1);

    // Verify stored checksum mismatch protection blocks download cleanly (500 REPORT_INTEGRITY_MISMATCH)
    await prisma.report.update({ where: { id: reportAId }, data: { pdfSha256Hash: "f".repeat(64) } });
    const blockedTamper = await request(app)
      .get(`/api/v1/reports/${reportAId}/download`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(blockedTamper.status).toBe(500);
    expect(blockedTamper.body.error.code).toBe("REPORT_INTEGRITY_MISMATCH");
  });

  it("manages in-app notifications, eventKey deduplication, preferences persistence, and mandatory security lock", async () => {
    // Idempotent duplicate creation guard
    const first = await dispatchNotification({
      userId: userAId,
      userEmail: userAEmail,
      type: "TEST_DEDUP",
      category: "ANALYSIS",
      preferenceKey: "analysisCompleted",
      title: "Analysis Test",
      message: "Deduplication check message",
      eventKey: `p8-dedup-${ts}`,
    });
    const second = await dispatchNotification({
      userId: userAId,
      userEmail: userAEmail,
      type: "TEST_DEDUP",
      category: "ANALYSIS",
      preferenceKey: "analysisCompleted",
      title: "Analysis Test",
      message: "Deduplication check message",
      eventKey: `p8-dedup-${ts}`,
    });
    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    const notifId = first.notification!.id;

    // Cross-user notification mark-read is 403
    expect(
      (await request(app).patch(`/api/v1/notifications/${notifId}/read`).set("Authorization", `Bearer ${tokenB}`)).status
    ).toBe(403);

    // Unread count & mark read
    const unreadBefore = await request(app).get("/api/v1/notifications/unread-count").set("Authorization", `Bearer ${tokenA}`);
    expect(unreadBefore.status).toBe(200);
    expect(unreadBefore.body.unreadCount).toBeGreaterThanOrEqual(1);

    const markOne = await request(app).patch(`/api/v1/notifications/${notifId}/read`).set("Authorization", `Bearer ${tokenA}`);
    expect(markOne.status).toBe(200);
    expect(markOne.body.notification.isRead).toBe(true);

    // Preferences cannot disable critical securityAlerts
    const badPref = await request(app)
      .patch("/api/v1/notifications/preferences")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ securityAlerts: false });
    expect(badPref.status).toBe(400);
    expect(badPref.body.error.code).toBe("SECURITY_ALERTS_MANDATORY");

    // Disable analysisCompleted and verify new non-security notifications skip cleanly
    const prefOk = await request(app)
      .patch("/api/v1/notifications/preferences")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ analysisCompleted: false, emailEnabled: false });
    expect(prefOk.status).toBe(200);
    expect(prefOk.body.preferences.analysisCompleted).toBe(false);

    const skipped = await dispatchNotification({
      userId: userAId,
      userEmail: userAEmail,
      type: "ANALYSIS_COMPLETED",
      category: "ANALYSIS",
      preferenceKey: "analysisCompleted",
      title: "Should Be Skipped",
      message: "Muted",
      eventKey: `p8-skip-${ts}`,
    });
    expect(skipped.skippedByPreference).toBe(true);

    // Mandatory security event still creates notification despite muted email/analysis prefs
    const secNotif = await dispatchNotification({
      userId: userAId,
      userEmail: userAEmail,
      type: "TWO_FACTOR_ENABLED",
      category: "SECURITY",
      preferenceKey: "securityAlerts",
      mandatorySecurity: true,
      title: "Mandatory Security Alert",
      message: "Security alert persisted",
      eventKey: `p8-sec-${ts}`,
    });
    expect(secNotif.notification).toBeTruthy();
  });

  it("supports server-side pagination, search filtering, and report audit logs cleanly", async () => {
    const histSearch = await request(app)
      .get(`/api/v1/analysis/history?q=phase8_probe_${ts}&page=1&limit=5&modality=IMAGE&prediction=REAL`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(histSearch.status).toBe(200);
    expect(histSearch.body.analyses.length).toBe(1);
    expect(histSearch.body.pagination.total).toBe(1);

    const detail = await request(app)
      .get(`/api/v1/analysis/${analysisAId}`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(detail.status).toBe(200);
    expect(detail.body.analysis.media.storagePath).toBeUndefined();

    const auditResp = await request(app)
      .get("/api/v1/admin/audit-logs?q=REPORT_DOWNLOADED&page=1&limit=10")
      .set("Authorization", `Bearer ${tokenAdm}`);
    expect(auditResp.status).toBe(200);
    expect(auditResp.body.auditLogs.some((l: { action: string }) => l.action === "REPORT_DOWNLOADED")).toBe(true);
  });

  it("records FAILED emailStatus cleanly when SMTP delivery fails without crashing notification flow", async () => {
    const spy = vi
      .spyOn(emailService, "sendMail")
      .mockResolvedValueOnce({ delivered: false, error: "SMTP_TEST_TIMEOUT" });
    try {
      const failedDispatch = await dispatchNotification({
        userId: userAId,
        userEmail: userAEmail,
        type: "TWO_FACTOR_ENABLED",
        category: "SECURITY",
        preferenceKey: "securityAlerts",
        mandatorySecurity: true,
        forceDirectEmail: true,
        title: "Security Alert Retryable",
        message: "Forced direct email failure check",
        eventKey: `p8-email-fail-${ts}`,
        emailTemplate: {
          kind: "security_alert",
          fullName: "P8 User A",
          eventSummary: "SMTP Failure Verification",
          actionTimeIso: new Date().toISOString(),
        },
      });
      expect(failedDispatch.delivered).toBe(false);
      expect(failedDispatch.notification?.emailStatus).toBe("FAILED");
      expect(failedDispatch.notification?.emailError).toBe("SMTP_TEST_TIMEOUT");
    } finally {
      spy.mockRestore();
    }
  });
});
