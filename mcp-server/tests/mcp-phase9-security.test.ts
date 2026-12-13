import crypto from "crypto";
import path from "path";
import dotenv from "dotenv";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PrismaClient, RoleName } from "@prisma/client";
import { createTruthLedgerMcpServer } from "../src/server";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

describe("TruthLedger MCP Server Phase 9 RBAC & Tenant Security", () => {
  const prisma = new PrismaClient();
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  let client: Client;
  let ownerId = "";
  let thirdPartyId = "";
  let thirdPartyEmail = "";
  let ownerMediaId = "";
  let ownerAnalysisId = "";
  let ownerReportId = "";
  const mcpToken = process.env.MCP_API_TOKEN || "";

  beforeAll(async () => {
    const userRole = await prisma.role.findUniqueOrThrow({ where: { name: RoleName.USER } });
    const owner = await prisma.user.create({
      data: {
        email: `mcp_owner_${suffix}@truthledger.local`,
        passwordHash: "hash",
        fullName: "MCP Owner",
        roleId: userRole.id,
        emailVerified: true,
      },
    });
    const peer = await prisma.user.create({
      data: {
        email: `mcp_peer_${suffix}@truthledger.local`,
        passwordHash: "hash",
        fullName: "MCP Peer",
        roleId: userRole.id,
        emailVerified: true,
      },
    });
    ownerId = owner.id;
    thirdPartyId = peer.id;
    thirdPartyEmail = peer.email;

    const digest = crypto.randomBytes(32).toString("hex");
    const media = await prisma.media.create({
      data: {
        userId: ownerId,
        originalFilename: "mcp_test.png",
        storagePath: `D:/TruthLedgerData/storage/evidence/mcp_nonexistent_${suffix}.png`,
        modality: "IMAGE",
        detectedMime: "image/png",
        fileSizeBytes: BigInt(128),
        sha256Hash: digest,
        forensicsJson: {},
      },
    });
    ownerMediaId = media.id;

    const analysis = await prisma.analysis.create({
      data: {
        userId: ownerId,
        mediaId: ownerMediaId,
        modality: "IMAGE",
        status: "COMPLETED",
        prediction: "REAL",
        uncertaintyStatus: "CONFIDENT",
      },
    });
    ownerAnalysisId = analysis.id;

    const report = await prisma.report.create({
      data: {
        reportCode: `TL-MCP-${Date.now()}-${Math.floor(Math.random() * 999)}`,
        userId: ownerId,
        mediaId: ownerMediaId,
        analysisId: ownerAnalysisId,
        title: "MCP Test Report",
        aiAssessmentJson: {},
        cryptoIntegrityJson: {},
        blockchainStatusJson: {},
        forensicsSummaryJson: {},
        limitationsText: "Test limitation",
      },
    });
    ownerReportId = report.id;

    const server = createTruthLedgerMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "truthledger-mcp-p9-test", version: "1.0.0" });
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    if (ownerReportId) {
      await prisma.report.deleteMany({ where: { id: ownerReportId } });
    }
    if (ownerAnalysisId) {
      await prisma.analysis.deleteMany({ where: { id: ownerAnalysisId } });
    }
    if (ownerMediaId) {
      await prisma.media.deleteMany({ where: { id: ownerMediaId } });
    }
    const uids = [ownerId, thirdPartyId].filter(Boolean);
    if (uids.length > 0) {
      await prisma.auditLog.deleteMany({ where: { actorUserId: { in: uids } } });
      await prisma.user.deleteMany({ where: { id: { in: uids } } });
    }
    await prisma.$disconnect();
  });

  it("rejects omitted actorEmail even when apiToken is valid (no admin fallback impersonation)", async () => {
    expect(mcpToken.length).toBeGreaterThan(0);
    const res = await client.callTool({
      name: "get_system_health",
      arguments: { apiToken: mcpToken },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("UNAUTHORIZED");
  });

  it("denies USER access to get_system_health and get_analysis_statistics", async () => {
    const healthRes = await client.callTool({
      name: "get_system_health",
      arguments: { apiToken: mcpToken, actorEmail: thirdPartyEmail },
    });
    expect(healthRes.isError).toBe(true);
    expect(JSON.stringify(healthRes.content)).toContain("FORBIDDEN");

    const statsRes = await client.callTool({
      name: "get_analysis_statistics",
      arguments: { apiToken: mcpToken, actorEmail: thirdPartyEmail },
    });
    expect(statsRes.isError).toBe(true);
    expect(JSON.stringify(statsRes.content)).toContain("FORBIDDEN");
  });

  it("enforces ownership on get_analysis_status and get_analysis_report and rejects traversal IDs", async () => {
    const idorAnalysis = await client.callTool({
      name: "get_analysis_status",
      arguments: {
        apiToken: mcpToken,
        actorEmail: thirdPartyEmail,
        analysisId: ownerAnalysisId,
      },
    });
    expect(idorAnalysis.isError).toBe(true);
    expect(JSON.stringify(idorAnalysis.content)).toContain("FORBIDDEN");

    const idorReport = await client.callTool({
      name: "get_analysis_report",
      arguments: {
        apiToken: mcpToken,
        actorEmail: thirdPartyEmail,
        reportId: ownerReportId,
      },
    });
    expect(idorReport.isError).toBe(true);
    expect(JSON.stringify(idorReport.content)).toContain("FORBIDDEN");

    const badId = await client.callTool({
      name: "get_analysis_status",
      arguments: {
        apiToken: mcpToken,
        actorEmail: thirdPartyEmail,
        analysisId: "../../etc/passwd",
      },
    });
    expect(badId.isError).toBe(true);
  });
});
