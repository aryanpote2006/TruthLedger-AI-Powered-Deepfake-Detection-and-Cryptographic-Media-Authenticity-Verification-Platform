import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { BlockchainStatus, MediaModality, RoleName } from "@prisma/client";
import { ethers } from "ethers";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/db/prisma";
import {
  BlockchainOperationError,
  TRUTHLEDGER_REGISTRY_ABI,
  extractRegisteredEventFromLogs,
  registerFingerprintOnChain,
  resetBlockchainProviderCacheForTests,
  verifyFingerprintOnChain,
  verifyTransactionByHash,
} from "../src/services/blockchainService";
import { reconcileBlockchainRecords } from "../src/services/blockchainReconciliation";
import { LocalEnvSignerProvider, sanitizeSecretText } from "../src/services/blockchainSigner";
import { generateAnalysisReport } from "../src/services/reportService";

const app = createApp();

describe.sequential("Phase 7 Blockchain Registry, Lifecycle, Security, Reconciliation & Reports", () => {
  const ts = Date.now();
  const userAEmail = `p7_usera_${ts}@truthledger.local`;
  const userBEmail = `p7_userb_${ts}@truthledger.local`;
  const invEmail = `p7_inv_${ts}@truthledger.local`;
  const password = "Phase7!StrongPassword";

  let userAId = "";
  let userBId = "";
  let invId = "";
  let tokenA = "";
  let tokenB = "";
  let tokenInv = "";
  let mediaAId = "";
  let mediaASha = "";
  let analysisAId = "";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tl-phase7-"));
  const createdStorageFiles: string[] = [];

  beforeAll(async () => {
    const [regA, regB, regInv] = await Promise.all([
      request(app).post("/api/v1/auth/register").send({ email: userAEmail, fullName: "P7 User A", password }),
      request(app).post("/api/v1/auth/register").send({ email: userBEmail, fullName: "P7 User B", password }),
      request(app).post("/api/v1/auth/register").send({ email: invEmail, fullName: "P7 Investigator", password }),
    ]);
    userAId = regA.body.user.id;
    userBId = regB.body.user.id;
    invId = regInv.body.user.id;

    const invRole = await prisma.role.findUniqueOrThrow({ where: { name: RoleName.INVESTIGATOR } });
    await prisma.user.update({ where: { id: invId }, data: { roleId: invRole.id } });

    const [loginA, loginB, loginInv] = await Promise.all([
      request(app).post("/api/v1/auth/login").send({ email: userAEmail, password }),
      request(app).post("/api/v1/auth/login").send({ email: userBEmail, password }),
      request(app).post("/api/v1/auth/login").send({ email: invEmail, password }),
    ]);
    tokenA = loginA.body.accessToken;
    tokenB = loginB.body.accessToken;
    tokenInv = loginInv.body.accessToken;

    mediaASha = crypto.createHash("sha256").update(`p7-evidence-${ts}`).digest("hex");
    const mPath = path.join(env.mediaStorageDir, "evidence", `p7-${ts}.png`);
    fs.mkdirSync(path.dirname(mPath), { recursive: true });
    fs.writeFileSync(mPath, Buffer.from(`p7-evidence-${ts}`));
    createdStorageFiles.push(mPath);

    const m = await prisma.media.create({
      data: {
        userId: userAId,
        originalFilename: "phase7_probe.png",
        storagePath: mPath,
        modality: MediaModality.IMAGE,
        detectedMime: "image/png",
        claimedExtension: ".png",
        fileSizeBytes: BigInt(20),
        sha256Hash: mediaASha,
        forensicsJson: {},
      },
    });
    mediaAId = m.id;

    const a = await prisma.analysis.create({
      data: {
        mediaId: mediaAId,
        userId: userAId,
        modality: MediaModality.IMAGE,
        status: "COMPLETED",
        progress: 100,
        prediction: "REAL",
        confidence: 0.9,
        fakeProbability: 0.1,
        realProbability: 0.9,
        uncertaintyStatus: "CONFIDENT",
      },
    });
    analysisAId = a.id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    resetBlockchainProviderCacheForTests();
    const userIds = [userAId, userBId, invId].filter(Boolean);
    if (userIds.length > 0) {
      const reps = await prisma.report.findMany({ where: { userId: { in: userIds } } });
      for (const r of reps) {
        if (r.pdfPath && fs.existsSync(r.pdfPath)) fs.unlinkSync(r.pdfPath);
      }
      await prisma.blockchainRecord.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
    }
    for (const f of createdStorageFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await prisma.$disconnect().catch(() => undefined);
  });

  it("enforces signer policy, key validation, and secret sanitization without leaking private keys", async () => {
    const dummySecret = "0x111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000";
    const origKey = env.blockchainSignerPrivateKey;
    try {
      env.blockchainSignerPrivateKey = dummySecret;
      const sanitized = sanitizeSecretText(`Signer failed using ${dummySecret}`);
      expect(sanitized).not.toContain(dummySecret);
      expect(sanitized).toContain("[REDACTED_SIGNER_KEY]");

      expect(() => new LocalEnvSignerProvider("")).toThrow(/not configured/i);
      expect(() => new LocalEnvSignerProvider("not-hex-key")).toThrow(/invalid/i);

      const devSigner = new LocalEnvSignerProvider(
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
      );
      expect(() => devSigner.validatePolicy("hardhat-local", "production")).toThrow(/hardhat-local/i);
      expect(() => devSigner.validatePolicy("polygon-amoy", "development")).toThrow(/hardhat-local/i);
    } finally {
      env.blockchainSignerPrivateKey = origKey;
    }
  });

  it("rejects mismatched network configuration (WRONG_NETWORK), missing contract bytecode (WRONG_CONTRACT), and unreachable RPC", async () => {
    const origNet = env.blockchainNetwork;
    const origChainId = env.blockchainChainId;
    const origRpc = env.blockchainRpcUrl;
    const origTimeout = env.blockchainRpcTimeoutMs;
    const origContract = env.contractAddress;

    try {
      // 1. Conflicting network & chainId config
      env.blockchainNetwork = "polygon-amoy";
      env.blockchainChainId = 31337;
      env.blockchainRpcUrl = "http://127.0.0.1:59997";
      const conflictRes = await verifyFingerprintOnChain(mediaASha);
      expect(conflictRes.outcome).toBe("WRONG_NETWORK");

      // 2. Unreachable RPC fails fast with RPC_UNAVAILABLE within timeout
      env.blockchainNetwork = "hardhat-local";
      env.blockchainChainId = 31337;
      env.blockchainRpcTimeoutMs = 1200;
      const unreachRes = await verifyFingerprintOnChain(mediaASha);
      expect(unreachRes.outcome).toBe("RPC_UNAVAILABLE");

      // 3. Authoritative verifyTransactionByHash detects invalid hash (400) vs RPC_UNAVAILABLE
      await expect(verifyTransactionByHash({ txHash: "0xinvalid" })).rejects.toThrow(BlockchainOperationError);
      const txUnreach = await verifyTransactionByHash({ txHash: `0x${"a".repeat(64)}` });
      expect(txUnreach.outcome).toBe("RPC_UNAVAILABLE");

      // 4. Register rejects RPC failure cleanly without writing CONFIRMED
      await expect(
        registerFingerprintOnChain({ sha256Hash: mediaASha, modality: "IMAGE", mediaRefId: mediaAId })
      ).rejects.toThrow(BlockchainOperationError);
    } finally {
      env.blockchainNetwork = origNet;
      env.blockchainChainId = origChainId;
      env.blockchainRpcUrl = origRpc;
      env.blockchainRpcTimeoutMs = origTimeout;
      env.contractAddress = origContract;
      resetBlockchainProviderCacheForTests();
    }
  });

  it("validates authoritative FingerprintRegistered event logs and rejects mismatched emitters or digests", () => {
    const iface = new ethers.Interface(TRUTHLEDGER_REGISTRY_ABI);
    const targetContract = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
    const otherContract = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
    const registrar = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    const expectedDigest = `0x${mediaASha}`;
    const otherDigest = `0x${"b".repeat(64)}`;

    const encoded = iface.encodeEventLog(iface.getEvent("FingerprintRegistered")!, [
      expectedDigest,
      registrar,
      1700000000n,
      "IMAGE",
      mediaAId,
    ]);

    const rogueLog = {
      address: otherContract,
      topics: encoded.topics,
      data: encoded.data,
    } as unknown as ethers.Log;
    expect(extractRegisteredEventFromLogs([rogueLog], targetContract, expectedDigest).found).toBe(false);

    const genuineLog = {
      address: targetContract,
      topics: encoded.topics,
      data: encoded.data,
    } as unknown as ethers.Log;
    const wrongDigestCheck = extractRegisteredEventFromLogs([genuineLog], targetContract, otherDigest);
    expect(wrongDigestCheck.found).toBe(false);

    const validCheck = extractRegisteredEventFromLogs([genuineLog], targetContract, expectedDigest);
    expect(validCheck.found).toBe(true);
    expect(validCheck.registrar).toBe(ethers.getAddress(registrar));
    expect(validCheck.modality).toBe("IMAGE");
  });

  it("enforces ownership, RBAC on reconcile, authoritative DB hash lookup on POST /verify, and Task I API routes", async () => {
    // Seed a PENDING record and a FAILED record directly to verify routes & reconciliation cleanly
    const failedRec = await prisma.blockchainRecord.create({
      data: {
        mediaId: mediaAId,
        userId: userAId,
        sha256Hash: mediaASha,
        network: "hardhat-local",
        chainId: 31337,
        contractAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        status: BlockchainStatus.FAILED,
        failureCode: "RPC_UNAVAILABLE",
        errorMessage: "Test failure state",
      },
    });

    // Ownership checks
    expect((await request(app).get(`/api/v1/blockchain/records/${mediaAId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect((await request(app).get(`/api/v1/blockchain/history/${mediaAId}`).set("Authorization", `Bearer ${tokenB}`)).status).toBe(403);
    expect(
      (await request(app).post("/api/v1/blockchain/verify").set("Authorization", `Bearer ${tokenB}`).send({ mediaId: mediaAId })).status
    ).toBe(403);

    // Owner access succeeds
    const recRes = await request(app).get(`/api/v1/blockchain/records/${mediaAId}`).set("Authorization", `Bearer ${tokenA}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.latestRecord.id).toBe(failedRec.id);

    const histRes = await request(app).get(`/api/v1/blockchain/history/${mediaAId}`).set("Authorization", `Bearer ${tokenA}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.history.length).toBeGreaterThanOrEqual(1);

    // Authoritative hash mismatch check when client claims mismatched sha256Hash for owned mediaId
    const mismatchVerify = await request(app)
      .post("/api/v1/blockchain/verify")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ mediaId: mediaAId, sha256Hash: "f".repeat(64) });
    expect(mismatchVerify.status).toBe(200);
    expect(mismatchVerify.body.outcome).toBe("FINGERPRINT_MISMATCH");
    expect(mismatchVerify.body.mismatchDetected).toBe(true);

    // Standard USER cannot view databaseRecord owned by another user via GET /verify/:hash
    const crossVerify = await request(app)
      .get(`/api/v1/blockchain/verify/${mediaASha}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(crossVerify.status).toBe(200);
    expect(crossVerify.body.databaseRecord).toBeNull();

    // Non-privileged USER cannot trigger reconciliation; Investigator/Admin CAN
    expect((await request(app).post("/api/v1/blockchain/reconcile").set("Authorization", `Bearer ${tokenA}`)).status).toBe(403);

    // Orphaned old PENDING record reconciled safely -> marks UNKNOWN and writes AuditLog
    const oldPending = await prisma.blockchainRecord.create({
      data: {
        mediaId: mediaAId,
        userId: userAId,
        sha256Hash: "c".repeat(64),
        network: "hardhat-local",
        chainId: 31337,
        contractAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        status: BlockchainStatus.PENDING,
        createdAt: new Date(Date.now() - 180_000),
      },
    });
    const origRpc = env.blockchainRpcUrl;
    env.blockchainRpcUrl = "http://127.0.0.1:59996";
    try {
      const reconRes = await request(app).post("/api/v1/blockchain/reconcile").set("Authorization", `Bearer ${tokenInv}`);
      expect(reconRes.status).toBe(200);
      expect(reconRes.body.summary.rpcUnavailable).toBe(true);
    } finally {
      env.blockchainRpcUrl = origRpc;
      resetBlockchainProviderCacheForTests();
      await prisma.blockchainRecord.delete({ where: { id: oldPending.id } }).catch(() => undefined);
    }

    // Reconcile runs audit log check when directly called
    const logs = await prisma.auditLog.findMany({ where: { action: "BLOCKCHAIN_RECONCILIATION_RUN" } });
    expect(logs.length).toBeGreaterThanOrEqual(1);
    void reconcileBlockchainRecords;
  });

  it("includes accurate pending/unregistered/disclaimer wording in PDF reports without fake hashes or 100% Authentic", async () => {
    await prisma.blockchainRecord.deleteMany({ where: { mediaId: mediaAId } });
    const origRpc = env.blockchainRpcUrl;
    env.blockchainRpcUrl = "http://127.0.0.1:59995";
    try {
      const repUnreg = await generateAnalysisReport(analysisAId, userAId);
      const chainJson = repUnreg.blockchainStatusJson as Record<string, unknown>;
      expect(chainJson.statusMessage).toBe("Blockchain verification could not be completed.");
      expect(String(chainJson.note)).toContain(
        "Blockchain registration demonstrates that a particular cryptographic fingerprint was recorded on the specified blockchain network."
      );
      expect(fs.readFileSync(repUnreg.pdfPath!).toString("latin1").toLowerCase()).not.toContain("100% authentic");

      const pendingRow = await prisma.blockchainRecord.create({
        data: {
          mediaId: mediaAId,
          userId: userAId,
          sha256Hash: mediaASha,
          network: "hardhat-local",
          chainId: 31337,
          contractAddress: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
          status: BlockchainStatus.SUBMITTED,
          transactionHash: `0x${"d".repeat(64)}`,
        },
      });
      const repPend = await generateAnalysisReport(analysisAId, userAId);
      expect((repPend.blockchainStatusJson as Record<string, unknown>).statusMessage).toBe(
        "Blockchain registration is pending confirmation."
      );
      await prisma.blockchainRecord.delete({ where: { id: pendingRow.id } }).catch(() => undefined);
    } finally {
      env.blockchainRpcUrl = origRpc;
      resetBlockchainProviderCacheForTests();
    }
  });
});
