import crypto from "crypto";
import path from "path";
import dotenv from "dotenv";
import axios from "axios";
import { PrismaClient, RoleName } from "@prisma/client";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const prisma = new PrismaClient();

const MCP_TOKEN = process.env.MCP_API_TOKEN || "";
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://127.0.0.1:8000";
const INTERNAL_AI_KEY = process.env.INTERNAL_AI_API_KEY || "";

interface McpAuthContext {
  token: string;
  actorEmail?: string;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

async function authorizeAndLog(
  toolName: string,
  auth: McpAuthContext,
  allowedRoles: RoleName[],
  paramsSummary: Record<string, unknown>,
  fn: (actor: { id: string; email: string; role: RoleName }) => Promise<unknown>
) {
  const t0 = Date.now();
  const correlationId = crypto.randomUUID();

  if (!MCP_TOKEN || !auth.token || !safeEqual(auth.token, MCP_TOKEN)) {
    await prisma.mCPExecution
      .create({
        data: {
          toolName,
          correlationId,
          paramsSummaryJson: paramsSummary as object,
          status: "UNAUTHORIZED",
          durationMs: Date.now() - t0,
          errorMessage: "Invalid MCP API token",
        },
      })
      .catch(() => undefined);
    throw new Error("UNAUTHORIZED: Invalid MCP_API_TOKEN");
  }

  const actorEmail = (auth.actorEmail || "").toLowerCase().trim();
  if (!actorEmail) {
    await prisma.mCPExecution
      .create({
        data: {
          toolName,
          correlationId,
          paramsSummaryJson: paramsSummary as object,
          status: "UNAUTHORIZED",
          durationMs: Date.now() - t0,
          errorMessage: "actorEmail is required",
        },
      })
      .catch(() => undefined);
    throw new Error("UNAUTHORIZED: Explicit actorEmail is required");
  }
  const user = await prisma.user.findUnique({
    where: { email: actorEmail },
    include: { role: true },
  });

  if (!user || user.isSuspended) {
    await prisma.mCPExecution
      .create({
        data: {
          toolName,
          actorUserId: user?.id ?? null,
          correlationId,
          paramsSummaryJson: paramsSummary as object,
          status: "UNAUTHORIZED",
          durationMs: Date.now() - t0,
          errorMessage: "Actor account missing or suspended",
        },
      })
      .catch(() => undefined);
    throw new Error("UNAUTHORIZED: Actor account missing or suspended");
  }

  if (!allowedRoles.includes(user.role.name)) {
    await prisma.mCPExecution
      .create({
        data: {
          toolName,
          actorUserId: user.id,
          roleName: user.role.name,
          correlationId,
          paramsSummaryJson: paramsSummary as object,
          status: "FORBIDDEN",
          durationMs: Date.now() - t0,
          errorMessage: `Role ${user.role.name} not allowed for ${toolName}`,
        },
      })
      .catch(() => undefined);
    throw new Error(`FORBIDDEN: Role ${user.role.name} cannot invoke ${toolName}`);
  }

  try {
    const result = await fn({ id: user.id, email: user.email, role: user.role.name });
    await prisma.mCPExecution.create({
      data: {
        toolName,
        actorUserId: user.id,
        roleName: user.role.name,
        correlationId,
        paramsSummaryJson: paramsSummary as object,
        status: "SUCCESS",
        durationMs: Date.now() - t0,
      },
    });
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg =
      rawMsg.startsWith("FORBIDDEN:") ||
      rawMsg.startsWith("UNAUTHORIZED:") ||
      rawMsg.endsWith("not found")
        ? rawMsg
        : "MCP tool execution failed";
    await prisma.mCPExecution
      .create({
        data: {
          toolName,
          actorUserId: user.id,
          roleName: user.role.name,
          correlationId,
          paramsSummaryJson: paramsSummary as object,
          status: "ERROR",
          durationMs: Date.now() - t0,
          errorMessage: rawMsg.slice(0, 500),
        },
      })
      .catch(() => undefined);
    throw new Error(safeMsg);
  }
}

export function createTruthLedgerMcpServer() {
  const server = new McpServer({
    name: "truthledger-mcp-server",
    version: "1.0.0",
  });

  const authSchema = {
    apiToken: z.string().min(8).max(256).describe("TruthLedger MCP API bearer token"),
    actorEmail: z.string().email().max(200).optional().describe("Authorized TruthLedger user email"),
  };

  const registerTool = server.tool.bind(server) as (
    name: string,
    description: string,
    paramsSchema: Record<string, z.ZodTypeAny>,
    cb: (args: any) => Promise<{ content: Array<{ type: "text"; text: string }> }>
  ) => void;

  registerTool(
    "get_system_health",
    "Retrieve authorized TruthLedger system health across PostgreSQL and AI service",
    authSchema,
    async (args) =>
      authorizeAndLog(
        "get_system_health",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER],
        {},
        async () => {
          const dbOk = await prisma.$queryRaw`SELECT 1 as ok`.then(() => true).catch(() => false);
          const aiHealth = await axios
            .get(`${AI_SERVICE_URL}/health`, { timeout: 3000, proxy: false })
            .then((r) => r.data)
            .catch(() => ({ status: "unreachable" }));
          return { database: dbOk ? "connected" : "disconnected", aiService: aiHealth };
        }
      )
  );

  registerTool(
    "get_analysis_status",
    "Retrieve status and probabilistic result summary of an authorized analysis",
    {
      ...authSchema,
      analysisId: z.string().regex(SAFE_ID_REGEX, "Invalid analysis identifier"),
    },
    async (args) =>
      authorizeAndLog(
        "get_analysis_status",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.USER, RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN],
        { analysisId: args.analysisId },
        async (actor) => {
          const analysis = await prisma.analysis.findUnique({
            where: { id: args.analysisId },
            select: {
              id: true,
              userId: true,
              modality: true,
              status: true,
              progress: true,
              prediction: true,
              confidence: true,
              uncertaintyStatus: true,
              processingTimeMs: true,
              completedAt: true,
              createdAt: true,
            },
          });
          if (!analysis) throw new Error("Analysis not found");
          const isPriv = actor.role === RoleName.ADMIN || actor.role === RoleName.INVESTIGATOR;
          if (!isPriv && analysis.userId !== actor.id) {
            throw new Error("FORBIDDEN: Cannot access another user's analysis");
          }
          return analysis;
        }
      )
  );

  registerTool(
    "get_analysis_report",
    "Retrieve authorized forensic report sections (AI, SHA-256, blockchain, forensics)",
    {
      ...authSchema,
      reportId: z.string().regex(SAFE_ID_REGEX, "Invalid report identifier"),
    },
    async (args) =>
      authorizeAndLog(
        "get_analysis_report",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.USER, RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN],
        { reportId: args.reportId },
        async (actor) => {
          const report = await prisma.report.findFirst({
            where: { OR: [{ id: args.reportId }, { reportCode: args.reportId }] },
            select: {
              id: true,
              reportCode: true,
              userId: true,
              mediaId: true,
              analysisId: true,
              title: true,
              aiAssessmentJson: true,
              cryptoIntegrityJson: true,
              blockchainStatusJson: true,
              limitationsText: true,
              createdAt: true,
            },
          });
          if (!report) throw new Error("Report not found");
          const isPriv = actor.role === RoleName.ADMIN || actor.role === RoleName.INVESTIGATOR;
          if (!isPriv && report.userId !== actor.id) {
            throw new Error("FORBIDDEN: Cannot access another user's report");
          }
          return report;
        }
      )
  );

  registerTool(
    "verify_file_hash",
    "Verify a 64-character SHA-256 digest against TruthLedger hash and blockchain records",
    {
      ...authSchema,
      sha256Hash: z.string().regex(/^[0-9a-fA-F]{64}$/, "Must be a 64-hex SHA-256 digest"),
    },
    async (args) =>
      authorizeAndLog(
        "verify_file_hash",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.USER, RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN],
        { sha256Hash: args.sha256Hash.toLowerCase() },
        async () => {
          const digest = args.sha256Hash.toLowerCase();
          const [hashes, chainRecords] = await Promise.all([
            prisma.mediaHash.findMany({
              where: { sha256Hash: digest },
              select: { id: true, sha256Hash: true, isTrustedReference: true, label: true, createdAt: true },
              take: 10,
            }),
            prisma.blockchainRecord.findMany({
              where: { sha256Hash: digest },
              select: { id: true, network: true, status: true, transactionHash: true, blockNumber: true, blockTimestamp: true },
              take: 5,
            }),
          ]);
          return {
            sha256Hash: digest,
            foundInDatabase: hashes.length > 0,
            matchCount: hashes.length,
            hashes,
            blockchainRecords: chainRecords,
            disclaimer: "SHA-256 matching establishes byte-level file identity relative to prior records; it does not establish original media truth.",
          };
        }
      )
  );

  registerTool(
    "get_ai_model_information",
    "Retrieve TruthLedger pretrained AI model metadata, versions, licenses, and availability",
    authSchema,
    async (args) =>
      authorizeAndLog(
        "get_ai_model_information",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.USER, RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN],
        {},
        async () => {
          const dbModels = await prisma.aIModel.findMany({
            orderBy: { modality: "asc" },
          });
          const liveModels = await axios
            .get(`${AI_SERVICE_URL}/internal/models`, {
              headers: { "X-Internal-API-Key": INTERNAL_AI_KEY },
              timeout: 3000,
            })
            .then((r) => r.data)
            .catch(() => null);
          return { catalog: dbModels, liveRuntime: liveModels };
        }
      )
  );

  registerTool(
    "get_blockchain_record",
    "Retrieve blockchain fingerprint registration record by SHA-256 hash or transaction hash",
    {
      ...authSchema,
      query: z.string().min(8).max(128),
    },
    async (args) =>
      authorizeAndLog(
        "get_blockchain_record",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.USER, RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN],
        { query: args.query },
        async () => {
          const q = args.query.trim();
          const record = await prisma.blockchainRecord.findFirst({
            where: q.startsWith("0x") ? { transactionHash: q } : { sha256Hash: q.toLowerCase() },
            select: {
              id: true,
              sha256Hash: true,
              network: true,
              chainId: true,
              contractAddress: true,
              transactionHash: true,
              blockNumber: true,
              blockTimestamp: true,
              status: true,
              verifiedOnChainAt: true,
            },
          });
          return { found: Boolean(record), record };
        }
      )
  );

  registerTool(
    "get_analysis_statistics",
    "Retrieve authorized aggregate TruthLedger analysis statistics",
    authSchema,
    async (args) =>
      authorizeAndLog(
        "get_analysis_statistics",
        { token: args.apiToken, actorEmail: args.actorEmail },
        [RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN],
        {},
        async () => {
          const [total, byModality, byPrediction, byStatus] = await Promise.all([
            prisma.analysis.count(),
            prisma.analysis.groupBy({ by: ["modality"], _count: { _all: true } }),
            prisma.analysis.groupBy({ by: ["prediction"], _count: { _all: true } }),
            prisma.analysis.groupBy({ by: ["status"], _count: { _all: true } }),
          ]);
          return { totalAnalyses: total, byModality, byPrediction, byStatus };
        }
      )
  );

  return server;
}

async function runStdio() {
  const server = createTruthLedgerMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (require.main === module) {
  runStdio().catch((err) => {
    console.error("TruthLedger MCP Server fatal error:", err);
    process.exit(1);
  });
}
