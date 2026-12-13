import crypto from "crypto";
import fs from "fs";
import path from "path";
import { BlockchainStatus } from "@prisma/client";
import { ethers } from "ethers";
import { env } from "../config/env";
import { maskRpcUrl } from "../utils/securityHelpers";
import {
  BlockchainSignerProvider,
  createConfiguredSignerProvider,
  sanitizeSecretText,
} from "./blockchainSigner";
import { getRedisConnection } from "./queueService";

export const TRUTHLEDGER_REGISTRY_ABI = [
  "function registerFingerprint(bytes32 sha256Hash, string modality, string mediaRefId) external returns (uint64)",
  "function verifyFingerprint(bytes32 sha256Hash) external view returns (bool exists, address registrar, uint64 timestamp, string modality, string mediaRefId)",
  "function compareFingerprint(bytes32 submittedHash, bytes32 expectedHash) external view returns (bool hashesMatch, bool submittedRegistered, bool expectedRegistered)",
  "function isAuthorizedRegistrar(address account) external view returns (bool)",
  "function totalRegistered() external view returns (uint256)",
  "function owner() external view returns (address)",
  "function paused() external view returns (bool)",
  "function openRegistration() external view returns (bool)",
  "event FingerprintRegistered(bytes32 indexed sha256Hash, address indexed registrar, uint64 timestamp, string modality, string mediaRefId)",
];

const REGISTRY_INTERFACE = new ethers.Interface(TRUTHLEDGER_REGISTRY_ABI);

export type VerificationOutcome =
  | "REGISTERED_AND_VERIFIED"
  | "NOT_REGISTERED"
  | "FINGERPRINT_MISMATCH"
  | "WRONG_NETWORK"
  | "WRONG_CONTRACT"
  | "TRANSACTION_FAILED"
  | "TRANSACTION_PENDING"
  | "EVENT_MISMATCH"
  | "RPC_UNAVAILABLE"
  | "VERIFICATION_UNCERTAIN";

export class BlockchainOperationError extends Error {
  constructor(
    public readonly code: VerificationOutcome | "SIGNER_UNAVAILABLE" | "CONFIG_INVALID" | "INVALID_INPUT",
    public readonly httpStatus: number,
    message: string,
    public readonly failureStatus: BlockchainStatus = BlockchainStatus.FAILED,
    public readonly details?: {
      transactionHash?: string;
      blockNumber?: number;
      blockHash?: string;
      gasUsed?: string;
      expectedChainId?: number;
      actualChainId?: number;
    }
  ) {
    super(sanitizeSecretText(message));
    this.name = "BlockchainOperationError";
  }
}

export interface NetworkClassification {
  network: string;
  chainId: number;
  rpcUrl: string;
  isLocalDevelopmentChain: boolean;
  isPublicBlockchain: boolean;
  networkEnvironmentLabel: string;
}

export interface RegistrationResult {
  transactionHash: string;
  blockNumber: number;
  blockHash: string;
  blockTimestamp: Date;
  registrarAddress: string;
  contractAddress: string;
  chainId: number;
  network: string;
  gasUsed: string;
  effectiveGasPrice: string | null;
  confirmations: number;
  eventVerified: boolean;
  verificationStatus: VerificationOutcome;
}

// Reused RPC provider instances keyed by URL
const providerCache = new Map<string, ethers.JsonRpcProvider>();

// Process-wide signer nonce serialization queue
let signerMutexChain: Promise<void> = Promise.resolve();
// Concurrent duplicate-digest coalescing map
const inFlightRegistrations = new Map<string, Promise<RegistrationResult>>();

export function resetBlockchainProviderCacheForTests(): void {
  for (const p of providerCache.values()) {
    p.destroy();
  }
  providerCache.clear();
}

export function getBlockchainProvider(rpcUrl = env.blockchainRpcUrl): ethers.JsonRpcProvider {
  const url = rpcUrl.trim();
  if (!url) {
    throw new BlockchainOperationError(
      "RPC_UNAVAILABLE",
      503,
      "Blockchain RPC URL is not configured",
      BlockchainStatus.UNKNOWN
    );
  }
  let cached = providerCache.get(url);
  if (!cached) {
    cached = new ethers.JsonRpcProvider(url);
    providerCache.set(url, cached);
  }
  return cached;
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  code: VerificationOutcome = "RPC_UNAVAILABLE"
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new BlockchainOperationError(
              code,
              code === "TRANSACTION_PENDING" ? 202 : 504,
              timeoutMessage,
              code === "TRANSACTION_PENDING" ? BlockchainStatus.SUBMITTED : BlockchainStatus.UNKNOWN
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getNetworkClassification(chainIdOverride?: number): NetworkClassification {
  const cid = chainIdOverride ?? env.blockchainChainId;
  const isLocal = env.blockchainNetwork === "hardhat-local" || env.blockchainNetwork === "localhost" || cid === 31337;
  const isPublic = !isLocal && ["polygon", "mainnet", "ethereum"].includes(env.blockchainNetwork.toLowerCase());
  return {
    network: env.blockchainNetwork,
    chainId: cid,
    rpcUrl: maskRpcUrl(env.blockchainRpcUrl),
    isLocalDevelopmentChain: isLocal,
    isPublicBlockchain: isPublic,
    networkEnvironmentLabel: isLocal
      ? "Local Hardhat Development Network (Not Public Blockchain)"
      : env.blockchainNetwork.toLowerCase().includes("amoy") || cid === 80002
        ? "Polygon Amoy Testnet"
        : isPublic
          ? "Public EVM Network"
          : `Configured Network (${env.blockchainNetwork})`,
  };
}

export function normalizeSha256Bytes32(hexHash: string): string {
  const cleaned = hexHash.toLowerCase().replace(/^0x/, "").trim();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    throw new BlockchainOperationError(
      "INVALID_INPUT",
      400,
      "Invalid SHA-256 hash: must be 64 hexadecimal characters",
      BlockchainStatus.FAILED
    );
  }
  if (/^0+$/.test(cleaned)) {
    throw new BlockchainOperationError(
      "INVALID_INPUT",
      400,
      "All-zero SHA-256 digest is rejected by smart contract policy",
      BlockchainStatus.FAILED
    );
  }
  return `0x${cleaned}`;
}

export function resolveContractAddress(): string | null {
  if (env.contractAddress && ethers.isAddress(env.contractAddress)) {
    return ethers.getAddress(env.contractAddress);
  }
  const deploymentName = env.blockchainNetwork === "hardhat-local" ? "localhost" : env.blockchainNetwork;
  const deploymentPath = path.resolve(
    __dirname,
    `../../../blockchain/deployments/${deploymentName}.json`
  );
  if (fs.existsSync(deploymentPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
      if (data.contractAddress && ethers.isAddress(data.contractAddress)) {
        return ethers.getAddress(data.contractAddress);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function assertValidNetworkAndContract(
  provider: ethers.JsonRpcProvider,
  explicitContractAddress?: string | null
): Promise<{ contractAddress: string; chainId: number; blockNumber: number }> {
  if (!env.blockchainEnabled) {
    throw new BlockchainOperationError(
      "RPC_UNAVAILABLE",
      503,
      "Blockchain verification is disabled by configuration",
      BlockchainStatus.FAILED
    );
  }

  const expectedChainByNet: Record<string, number> = {
    "hardhat-local": 31337,
    localhost: 31337,
    "polygon-amoy": 80002,
    polygonAmoy: 80002,
    polygon: 137,
  };
  const mappedExpected = expectedChainByNet[env.blockchainNetwork];
  if (mappedExpected && env.blockchainChainId !== mappedExpected) {
    throw new BlockchainOperationError(
      "WRONG_NETWORK",
      500,
      `Blockchain configuration conflict: network '${env.blockchainNetwork}' requires chainId ${mappedExpected}, not ${env.blockchainChainId}`,
      BlockchainStatus.FAILED
    );
  }

  let net: ethers.Network;
  let blockNumber: number;
  try {
    [net, blockNumber] = await withTimeout(
      Promise.all([provider.getNetwork(), provider.getBlockNumber()]),
      env.blockchainRpcTimeoutMs,
      "Blockchain RPC timed out while checking network connectivity"
    );
  } catch (err) {
    if (err instanceof BlockchainOperationError) throw err;
    throw new BlockchainOperationError(
      "RPC_UNAVAILABLE",
      503,
      `Blockchain RPC unavailable: ${err instanceof Error ? err.message : String(err)}`,
      BlockchainStatus.UNKNOWN
    );
  }

  const actualChainId = Number(net.chainId);
  if (actualChainId !== env.blockchainChainId) {
    throw new BlockchainOperationError(
      "WRONG_NETWORK",
      409,
      `RPC network mismatch: expected chainId ${env.blockchainChainId} (${env.blockchainNetwork}), connected to chainId ${actualChainId}`,
      BlockchainStatus.FAILED,
      { expectedChainId: env.blockchainChainId, actualChainId }
    );
  }

  const contractAddress =
    explicitContractAddress && ethers.isAddress(explicitContractAddress)
      ? ethers.getAddress(explicitContractAddress)
      : resolveContractAddress();

  if (!contractAddress) {
    throw new BlockchainOperationError(
      "WRONG_CONTRACT",
      503,
      "TruthLedgerRegistry contract address is not deployed or configured for the active network",
      BlockchainStatus.FAILED
    );
  }

  const code = await withTimeout(
    provider.getCode(contractAddress),
    env.blockchainRpcTimeoutMs,
    "Timed out verifying smart contract bytecode"
  );
  if (!code || code === "0x") {
    throw new BlockchainOperationError(
      "WRONG_CONTRACT",
      503,
      `No TruthLedgerRegistry contract bytecode deployed at ${contractAddress} on chainId ${actualChainId}`,
      BlockchainStatus.FAILED
    );
  }

  return { contractAddress, chainId: actualChainId, blockNumber };
}

export function extractRegisteredEventFromLogs(
  logs: readonly ethers.Log[],
  expectedContractAddress: string,
  expectedDigestBytes32?: string
): {
  found: boolean;
  digest?: string;
  registrar?: string;
  timestamp?: bigint;
  modality?: string;
  mediaRefId?: string;
} {
  const normContract = expectedContractAddress.toLowerCase();
  for (const log of logs) {
    if (log.address.toLowerCase() !== normContract) continue;
    try {
      const parsed = REGISTRY_INTERFACE.parseLog({
        topics: [...log.topics],
        data: log.data,
      });
      if (parsed && parsed.name === "FingerprintRegistered") {
        const logDigest = String(parsed.args[0]).toLowerCase();
        if (expectedDigestBytes32 && logDigest !== expectedDigestBytes32.toLowerCase()) {
          return {
            found: false,
            digest: logDigest,
            registrar: String(parsed.args[1]),
          };
        }
        return {
          found: true,
          digest: logDigest,
          registrar: ethers.getAddress(String(parsed.args[1])),
          timestamp: BigInt(parsed.args[2]),
          modality: String(parsed.args[3]),
          mediaRefId: String(parsed.args[4]),
        };
      }
    } catch {
      // Skip logs belonging to unrelated ABIs
    }
  }
  return { found: false };
}

async function runWithSignerMutex<T>(task: () => Promise<T>): Promise<T> {
  const prev = signerMutexChain;
  let release!: () => void;
  signerMutexChain = new Promise<void>((res) => {
    release = res;
  });
  await prev;

  let redisClient: ReturnType<typeof getRedisConnection> | null = null;
  let lockToken: string | null = null;
  const lockKey = `truthledger:blockchain:signer-lock:${env.blockchainChainId}`;
  try {
    const candidate = getRedisConnection();
    if (candidate.status === "ready") {
      redisClient = candidate;
    } else if (candidate.status === "wait") {
      await Promise.race([
        candidate.ping(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("redis lock skip")), 300)),
      ]);
      redisClient = candidate;
    }
    if (redisClient) {
      const token = crypto.randomUUID();
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const acquired = await redisClient.set(lockKey, token, "PX", 60_000, "NX");
        if (acquired === "OK") {
          lockToken = token;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  } catch {
    // Offline unit tests or Redis fallback: retain local process mutex guarantees
    redisClient = null;
    lockToken = null;
  }

  try {
    return await task();
  } finally {
    if (redisClient && lockToken) {
      await redisClient
        .eval(
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
          1,
          lockKey,
          lockToken
        )
        .catch(() => undefined);
    }
    release();
  }
}

export async function getBlockchainHealth(): Promise<{
  enabled: boolean;
  connected: boolean;
  network: string;
  chainId: number;
  rpcUrl: string;
  contractAddress: string | null;
  blockNumber: number | null;
  totalRegistered: string | null;
  isLocalDevelopmentChain: boolean;
  isPublicBlockchain: boolean;
  networkEnvironmentLabel: string;
  contractPaused: boolean | null;
  errorCode?: string;
  error?: string;
}> {
  const contractAddress = resolveContractAddress();
  const netInfo = getNetworkClassification();

  if (!env.blockchainEnabled) {
    return {
      enabled: false,
      connected: false,
      ...netInfo,
      contractAddress,
      blockNumber: null,
      totalRegistered: null,
      contractPaused: null,
      errorCode: "RPC_UNAVAILABLE",
      error: "Blockchain integration disabled by configuration",
    };
  }

  try {
    const provider = getBlockchainProvider();
    const { contractAddress: verifiedAddr, chainId, blockNumber } = await assertValidNetworkAndContract(
      provider,
      contractAddress
    );
    const contract = new ethers.Contract(verifiedAddr, TRUTHLEDGER_REGISTRY_ABI, provider);
    const [total, isPaused]: [bigint, boolean] = await withTimeout(
      Promise.all([
        contract.totalRegistered(),
        contract.paused().catch(() => false),
      ]),
      env.blockchainRpcTimeoutMs,
      "Timed out reading TruthLedgerRegistry state"
    );
    return {
      enabled: true,
      connected: true,
      ...getNetworkClassification(chainId),
      contractAddress: verifiedAddr,
      blockNumber,
      totalRegistered: total.toString(),
      contractPaused: Boolean(isPaused),
    };
  } catch (err) {
    const opErr = err instanceof BlockchainOperationError ? err : null;
    return {
      enabled: true,
      connected: false,
      ...netInfo,
      contractAddress,
      blockNumber: null,
      totalRegistered: null,
      contractPaused: null,
      errorCode: opErr?.code || "RPC_UNAVAILABLE",
      error: sanitizeSecretText(err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function registerFingerprintOnChain(params: {
  sha256Hash: string;
  modality: string;
  mediaRefId: string;
  signerProvider?: BlockchainSignerProvider;
  onStatusUpdate?: (update: {
    status: BlockchainStatus;
    transactionHash?: string;
    registrarAddress?: string;
    contractAddress?: string;
    chainId?: number;
    network?: string;
    submittedAt?: Date;
  }) => Promise<void>;
}): Promise<RegistrationResult> {
  // 1. Validate signer & environment separation policy first (never leaks dev keys to non-local chains)
  const signerProvider = params.signerProvider ?? createConfiguredSignerProvider();
  const digest = normalizeSha256Bytes32(params.sha256Hash);
  const key = `${env.blockchainNetwork}:${digest}`;

  // Coalesce concurrent requests targeting the exact same digest cleanly
  const existingInFlight = inFlightRegistrations.get(key);
  if (existingInFlight) {
    return existingInFlight;
  }

  const executionPromise = runWithSignerMutex(async (): Promise<RegistrationResult> => {
    const provider = getBlockchainProvider();
    const { contractAddress, chainId } = await assertValidNetworkAndContract(provider);
    const wallet = signerProvider.getEthersSigner(provider);
    const registrarAddress = await wallet.getAddress();
    const contract = new ethers.Contract(contractAddress, TRUTHLEDGER_REGISTRY_ABI, wallet);

    // 2. Check on-chain state first to recover idempotently without wasting gas
    const [alreadyOnChain, onChainRegistrar, onChainTs]: [boolean, string, bigint] = await withTimeout(
      contract.verifyFingerprint(digest),
      env.blockchainRpcTimeoutMs,
      "Timed out checking existing on-chain registration state"
    );

    if (alreadyOnChain) {
      const latestBlock = await provider.getBlockNumber();
      const fromBlock = latestBlock > 50_000 ? latestBlock - 50_000 : 0;
      const logs = await contract.queryFilter(
        contract.filters.FingerprintRegistered(digest),
        fromBlock,
        latestBlock
      );
      const matchingLog = logs[logs.length - 1];
      if (matchingLog) {
        const receipt = await provider.getTransactionReceipt(matchingLog.transactionHash);
        const block = receipt ? await provider.getBlock(receipt.blockNumber) : null;
        if (receipt && receipt.status === 1) {
          const conf = Number(await receipt.confirmations());
          return {
            transactionHash: receipt.hash,
            blockNumber: Number(receipt.blockNumber),
            blockHash: receipt.blockHash,
            blockTimestamp: block ? new Date(Number(block.timestamp) * 1000) : new Date(Number(onChainTs) * 1000),
            registrarAddress: ethers.getAddress(onChainRegistrar),
            contractAddress,
            chainId,
            network: env.blockchainNetwork,
            gasUsed: receipt.gasUsed.toString(),
            effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
            confirmations: conf,
            eventVerified: true,
            verificationStatus: "REGISTERED_AND_VERIFIED",
          };
        }
      }
    }

    // 3. Estimate gas prior to signing/broadcasting
    try {
      await withTimeout(
        contract.registerFingerprint.estimateGas(digest, params.modality, params.mediaRefId),
        env.blockchainRpcTimeoutMs,
        "Gas estimation timed out for registerFingerprint"
      );
    } catch (gasErr) {
      const msg = sanitizeSecretText(gasErr instanceof Error ? gasErr.message : String(gasErr));
      const isRevert = msg.toLowerCase().includes("revert") || msg.includes("FingerprintAlreadyRegistered") || msg.includes("UnauthorizedRegistrar") || msg.includes("EnforcedPause");
      throw new BlockchainOperationError(
        isRevert ? "TRANSACTION_FAILED" : "RPC_UNAVAILABLE",
        isRevert ? 400 : 502,
        `Pre-flight gas estimation failed: ${msg}`,
        isRevert ? BlockchainStatus.REVERTED : BlockchainStatus.FAILED
      );
    }

    // 4. Broadcast transaction & persist SUBMITTED state immediately
    let tx: ethers.TransactionResponse;
    try {
      tx = await withTimeout(
        contract.registerFingerprint(digest, params.modality, params.mediaRefId),
        env.blockchainRpcTimeoutMs,
        "Timed out submitting transaction to blockchain RPC"
      );
    } catch (sendErr) {
      if (sendErr instanceof BlockchainOperationError) throw sendErr;
      throw new BlockchainOperationError(
        "TRANSACTION_FAILED",
        502,
        `Transaction submission rejected: ${sendErr instanceof Error ? sendErr.message : String(sendErr)}`,
        BlockchainStatus.FAILED
      );
    }

    await params.onStatusUpdate?.({
      status: BlockchainStatus.SUBMITTED,
      transactionHash: tx.hash,
      registrarAddress,
      contractAddress,
      chainId,
      network: env.blockchainNetwork,
      submittedAt: new Date(),
    });

    await params.onStatusUpdate?.({
      status: BlockchainStatus.CONFIRMING,
      transactionHash: tx.hash,
      registrarAddress,
      contractAddress,
      chainId,
      network: env.blockchainNetwork,
    });

    // 5. Wait for configured confirmations with timeout (preserving txHash if still pending!)
    const receipt = await withTimeout(
      tx.wait(env.blockchainConfirmations),
      env.blockchainTxTimeoutMs,
      `Transaction ${tx.hash} submitted but confirmation timed out after ${env.blockchainTxTimeoutMs}ms`,
      "TRANSACTION_PENDING"
    ).catch((waitErr) => {
      if (waitErr instanceof BlockchainOperationError) {
        throw new BlockchainOperationError(
          waitErr.code,
          waitErr.httpStatus,
          waitErr.message,
          BlockchainStatus.SUBMITTED,
          { transactionHash: tx.hash }
        );
      }
      throw new BlockchainOperationError(
        "TRANSACTION_FAILED",
        502,
        `Waiting for transaction receipt failed: ${waitErr instanceof Error ? waitErr.message : String(waitErr)}`,
        BlockchainStatus.REVERTED,
        { transactionHash: tx.hash }
      );
    });

    if (!receipt) {
      throw new BlockchainOperationError(
        "TRANSACTION_PENDING",
        202,
        `Transaction ${tx.hash} has no receipt yet and remains pending confirmation`,
        BlockchainStatus.SUBMITTED,
        { transactionHash: tx.hash }
      );
    }

    if (receipt.status !== 1) {
      throw new BlockchainOperationError(
        "TRANSACTION_FAILED",
        502,
        `Transaction ${receipt.hash} reverted on-chain`,
        BlockchainStatus.REVERTED,
        {
          transactionHash: receipt.hash,
          blockNumber: Number(receipt.blockNumber),
          blockHash: receipt.blockHash,
          gasUsed: receipt.gasUsed.toString(),
        }
      );
    }

    if ((receipt.to || "").toLowerCase() !== contractAddress.toLowerCase()) {
      throw new BlockchainOperationError(
        "WRONG_CONTRACT",
        409,
        `Transaction target mismatch: receipt targeted ${receipt.to}, expected ${contractAddress}`,
        BlockchainStatus.MISMATCH,
        { transactionHash: receipt.hash }
      );
    }

    // 6. Authoritative emitted event log verification
    const parsedEvt = extractRegisteredEventFromLogs(receipt.logs, contractAddress, digest);
    if (!parsedEvt.found || !parsedEvt.registrar) {
      throw new BlockchainOperationError(
        "EVENT_MISMATCH",
        409,
        `Receipt ${receipt.hash} succeeded but expected FingerprintRegistered event for ${digest} was missing or mismatched`,
        BlockchainStatus.MISMATCH,
        { transactionHash: receipt.hash, blockNumber: Number(receipt.blockNumber) }
      );
    }

    if (parsedEvt.registrar.toLowerCase() !== registrarAddress.toLowerCase()) {
      throw new BlockchainOperationError(
        "EVENT_MISMATCH",
        409,
        `Emitted registrar (${parsedEvt.registrar}) differs from authorized signer (${registrarAddress})`,
        BlockchainStatus.MISMATCH,
        { transactionHash: receipt.hash }
      );
    }

    const block = await withTimeout(
      provider.getBlock(receipt.blockNumber),
      env.blockchainRpcTimeoutMs,
      "Timed out retrieving mined block header"
    );
    const confirmations = Number(await receipt.confirmations());

    return {
      transactionHash: receipt.hash,
      blockNumber: Number(receipt.blockNumber),
      blockHash: receipt.blockHash,
      blockTimestamp: block ? new Date(Number(block.timestamp) * 1000) : new Date(),
      registrarAddress: parsedEvt.registrar,
      contractAddress,
      chainId,
      network: env.blockchainNetwork,
      gasUsed: receipt.gasUsed.toString(),
      effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
      confirmations,
      eventVerified: true,
      verificationStatus: "REGISTERED_AND_VERIFIED",
    };
  }).finally(() => {
    inFlightRegistrations.delete(key);
  });

  inFlightRegistrations.set(key, executionPromise);
  return executionPromise;
}

export async function verifyFingerprintOnChain(
  sha256Hash: string,
  expectedDbHash?: string | null
): Promise<{
  outcome: VerificationOutcome;
  exists: boolean;
  registrar: string | null;
  timestamp: string | null;
  modality: string | null;
  mediaRefId: string | null;
  transactionHash: string | null;
  blockNumber: number | null;
  blockHash: string | null;
  eventVerified: boolean;
  contractAddress: string | null;
  network: string;
  chainId: number;
  isLocalDevelopmentChain: boolean;
  verifiedAt: string;
  reason?: string;
}> {
  const verifiedAt = new Date().toISOString();
  const netInfo = getNetworkClassification();
  const digest = normalizeSha256Bytes32(sha256Hash);
  const cleanSubmitted = digest.slice(2).toLowerCase();

  if (expectedDbHash) {
    const cleanExpected = expectedDbHash.toLowerCase().replace(/^0x/, "").trim();
    if (cleanExpected && cleanExpected !== cleanSubmitted) {
      return {
        outcome: "FINGERPRINT_MISMATCH",
        exists: false,
        registrar: null,
        timestamp: null,
        modality: null,
        mediaRefId: null,
        transactionHash: null,
        blockNumber: null,
        blockHash: null,
        eventVerified: false,
        contractAddress: resolveContractAddress(),
        network: netInfo.network,
        chainId: netInfo.chainId,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        verifiedAt,
        reason: "Submitted digest differs from stored reference media SHA-256 fingerprint",
      };
    }
  }

  try {
    const provider = getBlockchainProvider();
    const { contractAddress, chainId } = await assertValidNetworkAndContract(provider);
    const contract = new ethers.Contract(contractAddress, TRUTHLEDGER_REGISTRY_ABI, provider);

    const [exists, registrar, ts, modality, mediaRefId]: [boolean, string, bigint, string, string] =
      await withTimeout(
        contract.verifyFingerprint(digest),
        env.blockchainRpcTimeoutMs,
        "Timed out calling verifyFingerprint on TruthLedgerRegistry"
      );

    if (!exists) {
      return {
        outcome: "NOT_REGISTERED",
        exists: false,
        registrar: null,
        timestamp: null,
        modality: null,
        mediaRefId: null,
        transactionHash: null,
        blockNumber: null,
        blockHash: null,
        eventVerified: false,
        contractAddress,
        network: netInfo.network,
        chainId,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        verifiedAt,
        reason: "Not registered on the configured blockchain network.",
      };
    }

    const latestBlock = await provider.getBlockNumber();
    const fromBlock = latestBlock > 50_000 ? latestBlock - 50_000 : 0;
    const logs = await withTimeout(
      contract.queryFilter(contract.filters.FingerprintRegistered(digest), fromBlock, latestBlock),
      env.blockchainRpcTimeoutMs,
      "Timed out fetching FingerprintRegistered contract event"
    );
    const latestLog = logs[logs.length - 1];
    let txHash: string | null = null;
    let blockNumber: number | null = null;
    let blockHash: string | null = null;
    let eventVerified = false;

    if (latestLog) {
      const receipt = await provider.getTransactionReceipt(latestLog.transactionHash);
      if (receipt && receipt.status === 1 && (receipt.to || "").toLowerCase() === contractAddress.toLowerCase()) {
        const parsed = extractRegisteredEventFromLogs(receipt.logs, contractAddress, digest);
        if (parsed.found) {
          txHash = receipt.hash;
          blockNumber = Number(receipt.blockNumber);
          blockHash = receipt.blockHash;
          eventVerified = true;
        }
      }
    }

    const tsNum = Number(ts);
    return {
      outcome: eventVerified ? "REGISTERED_AND_VERIFIED" : "EVENT_MISMATCH",
      exists: true,
      registrar: ethers.getAddress(String(registrar)),
      timestamp: tsNum > 0 ? new Date(tsNum * 1000).toISOString() : null,
      modality: String(modality),
      mediaRefId: String(mediaRefId),
      transactionHash: txHash,
      blockNumber,
      blockHash,
      eventVerified,
      contractAddress,
      network: netInfo.network,
      chainId,
      isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
      verifiedAt,
      ...(eventVerified ? {} : { reason: "On-chain mapping exists but matching FingerprintRegistered log could not be verified" }),
    };
  } catch (err) {
    const opErr = err instanceof BlockchainOperationError ? err : null;
    return {
      outcome: opErr && ["WRONG_NETWORK", "WRONG_CONTRACT", "RPC_UNAVAILABLE"].includes(opErr.code)
        ? (opErr.code as VerificationOutcome)
        : "VERIFICATION_UNCERTAIN",
      exists: false,
      registrar: null,
      timestamp: null,
      modality: null,
      mediaRefId: null,
      transactionHash: null,
      blockNumber: null,
      blockHash: null,
      eventVerified: false,
      contractAddress: resolveContractAddress(),
      network: netInfo.network,
      chainId: netInfo.chainId,
      isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
      verifiedAt,
      reason: sanitizeSecretText(err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function verifyTransactionByHash(params: {
  txHash: string;
  expectedSha256?: string | null;
  expectedContractAddress?: string | null;
}): Promise<{
  outcome: VerificationOutcome;
  transactionHash: string;
  blockNumber: number | null;
  blockHash: string | null;
  confirmations: number | null;
  gasUsed: string | null;
  effectiveGasPrice: string | null;
  contractAddress: string | null;
  chainId: number;
  network: string;
  isLocalDevelopmentChain: boolean;
  eventVerified: boolean;
  emittedDigest: string | null;
  registrar: string | null;
  modality: string | null;
  mediaRefId: string | null;
  blockTimestamp: string | null;
  reason?: string;
}> {
  const netInfo = getNetworkClassification();
  const txHash = params.txHash.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new BlockchainOperationError(
      "INVALID_INPUT",
      400,
      "Invalid transaction hash format (expected 0x-prefixed 64 hex bytes)"
    );
  }

  try {
    const provider = getBlockchainProvider();
    const { contractAddress, chainId } = await assertValidNetworkAndContract(
      provider,
      params.expectedContractAddress
    );

    const [tx, receipt] = await withTimeout(
      Promise.all([provider.getTransaction(txHash), provider.getTransactionReceipt(txHash)]),
      env.blockchainRpcTimeoutMs,
      "Timed out fetching transaction and receipt from RPC"
    );

    if (!tx && !receipt) {
      return {
        outcome: "NOT_REGISTERED",
        transactionHash: txHash,
        blockNumber: null,
        blockHash: null,
        confirmations: null,
        gasUsed: null,
        effectiveGasPrice: null,
        contractAddress,
        chainId,
        network: netInfo.network,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        eventVerified: false,
        emittedDigest: null,
        registrar: null,
        modality: null,
        mediaRefId: null,
        blockTimestamp: null,
        reason: "Transaction hash does not exist on the configured network",
      };
    }

    if (!receipt) {
      return {
        outcome: "TRANSACTION_PENDING",
        transactionHash: txHash,
        blockNumber: null,
        blockHash: null,
        confirmations: 0,
        gasUsed: null,
        effectiveGasPrice: null,
        contractAddress,
        chainId,
        network: netInfo.network,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        eventVerified: false,
        emittedDigest: null,
        registrar: tx?.from ? ethers.getAddress(tx.from) : null,
        modality: null,
        mediaRefId: null,
        blockTimestamp: null,
        reason: "Blockchain registration is pending confirmation.",
      };
    }

    if ((receipt.to || "").toLowerCase() !== contractAddress.toLowerCase()) {
      return {
        outcome: "WRONG_CONTRACT",
        transactionHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        blockHash: receipt.blockHash,
        confirmations: Number(await receipt.confirmations()),
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
        contractAddress,
        chainId,
        network: netInfo.network,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        eventVerified: false,
        emittedDigest: null,
        registrar: null,
        modality: null,
        mediaRefId: null,
        blockTimestamp: null,
        reason: `Transaction target (${receipt.to}) does not match expected TruthLedgerRegistry (${contractAddress})`,
      };
    }

    if (receipt.status !== 1) {
      return {
        outcome: "TRANSACTION_FAILED",
        transactionHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        blockHash: receipt.blockHash,
        confirmations: Number(await receipt.confirmations()),
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
        contractAddress,
        chainId,
        network: netInfo.network,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        eventVerified: false,
        emittedDigest: null,
        registrar: null,
        modality: null,
        mediaRefId: null,
        blockTimestamp: null,
        reason: "On-chain transaction reverted (receipt status = 0)",
      };
    }

    const parsedEvt = extractRegisteredEventFromLogs(receipt.logs, contractAddress);
    if (!parsedEvt.found || !parsedEvt.digest) {
      return {
        outcome: "EVENT_MISMATCH",
        transactionHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        blockHash: receipt.blockHash,
        confirmations: Number(await receipt.confirmations()),
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
        contractAddress,
        chainId,
        network: netInfo.network,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        eventVerified: false,
        emittedDigest: null,
        registrar: null,
        modality: null,
        mediaRefId: null,
        blockTimestamp: null,
        reason: "Transaction succeeded but did not emit FingerprintRegistered from TruthLedgerRegistry",
      };
    }

    const expectedBytes32 = params.expectedSha256
      ? normalizeSha256Bytes32(params.expectedSha256).toLowerCase()
      : null;
    if (expectedBytes32 && parsedEvt.digest.toLowerCase() !== expectedBytes32) {
      return {
        outcome: "FINGERPRINT_MISMATCH",
        transactionHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        blockHash: receipt.blockHash,
        confirmations: Number(await receipt.confirmations()),
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
        contractAddress,
        chainId,
        network: netInfo.network,
        isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
        eventVerified: true,
        emittedDigest: parsedEvt.digest.slice(2),
        registrar: parsedEvt.registrar ?? null,
        modality: parsedEvt.modality ?? null,
        mediaRefId: parsedEvt.mediaRefId ?? null,
        blockTimestamp: null,
        reason: "On-chain emitted fingerprint differs from expected evidence SHA-256",
      };
    }

    const block = await provider.getBlock(receipt.blockNumber);
    const confirmations = Number(await receipt.confirmations());
    return {
      outcome: "REGISTERED_AND_VERIFIED",
      transactionHash: receipt.hash,
      blockNumber: Number(receipt.blockNumber),
      blockHash: receipt.blockHash,
      confirmations,
      gasUsed: receipt.gasUsed.toString(),
      effectiveGasPrice: receipt.gasPrice ? receipt.gasPrice.toString() : null,
      contractAddress,
      chainId,
      network: netInfo.network,
      isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
      eventVerified: true,
      emittedDigest: parsedEvt.digest.slice(2),
      registrar: parsedEvt.registrar ?? null,
      modality: parsedEvt.modality ?? null,
      mediaRefId: parsedEvt.mediaRefId ?? null,
      blockTimestamp: block ? new Date(Number(block.timestamp) * 1000).toISOString() : null,
    };
  } catch (err) {
    const opErr = err instanceof BlockchainOperationError ? err : null;
    return {
      outcome: opErr && ["WRONG_NETWORK", "WRONG_CONTRACT", "RPC_UNAVAILABLE"].includes(opErr.code)
        ? (opErr.code as VerificationOutcome)
        : "VERIFICATION_UNCERTAIN",
      transactionHash: txHash,
      blockNumber: null,
      blockHash: null,
      confirmations: null,
      gasUsed: null,
      effectiveGasPrice: null,
      contractAddress: resolveContractAddress(),
      chainId: netInfo.chainId,
      network: netInfo.network,
      isLocalDevelopmentChain: netInfo.isLocalDevelopmentChain,
      eventVerified: false,
      emittedDigest: null,
      registrar: null,
      modality: null,
      mediaRefId: null,
      blockTimestamp: null,
      reason: sanitizeSecretText(err instanceof Error ? err.message : String(err)),
    };
  }
}
