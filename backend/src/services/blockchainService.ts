import fs from "fs";
import path from "path";
import { ethers } from "ethers";
import { env } from "../config/env";

export const TRUTHLEDGER_REGISTRY_ABI = [
  "function registerFingerprint(bytes32 sha256Hash, string modality, string mediaRefId) external returns (uint64)",
  "function verifyFingerprint(bytes32 sha256Hash) external view returns (bool exists, address registrar, uint64 timestamp, string modality, string mediaRefId)",
  "function compareFingerprint(bytes32 submittedHash, bytes32 expectedHash) external view returns (bool hashesMatch, bool submittedRegistered, bool expectedRegistered)",
  "function totalRegistered() external view returns (uint256)",
  "event FingerprintRegistered(bytes32 indexed sha256Hash, address indexed registrar, uint64 timestamp, string modality, string mediaRefId)",
];

export function normalizeSha256Bytes32(hexHash: string): string {
  const cleaned = hexHash.toLowerCase().replace(/^0x/, "").trim();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    throw new Error("Invalid SHA-256 hash: must be 64 hexadecimal characters");
  }
  return `0x${cleaned}`;
}

export function resolveContractAddress(): string | null {
  if (env.contractAddress && ethers.isAddress(env.contractAddress)) {
    return env.contractAddress;
  }
  const deploymentPath = path.resolve(
    __dirname,
    `../../../blockchain/deployments/${env.blockchainNetwork === "hardhat-local" ? "localhost" : env.blockchainNetwork}.json`
  );
  if (fs.existsSync(deploymentPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
      if (data.contractAddress && ethers.isAddress(data.contractAddress)) {
        return data.contractAddress;
      }
    } catch {
      return null;
    }
  }
  return null;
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
  error?: string;
}> {
  const contractAddress = resolveContractAddress();
  if (!env.blockchainEnabled) {
    return {
      enabled: false,
      connected: false,
      network: env.blockchainNetwork,
      chainId: env.blockchainChainId,
      rpcUrl: env.blockchainRpcUrl,
      contractAddress,
      blockNumber: null,
      totalRegistered: null,
      error: "Blockchain integration disabled by configuration",
    };
  }

  try {
    const provider = new ethers.JsonRpcProvider(env.blockchainRpcUrl, undefined, {
      staticNetwork: true,
    });
    const [net, blockNumber] = await Promise.all([
      provider.getNetwork(),
      provider.getBlockNumber(),
    ]);
    let totalRegistered: string | null = null;
    if (contractAddress) {
      const code = await provider.getCode(contractAddress);
      if (code !== "0x") {
        const contract = new ethers.Contract(contractAddress, TRUTHLEDGER_REGISTRY_ABI, provider);
        const total: bigint = await contract.totalRegistered();
        totalRegistered = total.toString();
      }
    }
    return {
      enabled: true,
      connected: true,
      network: env.blockchainNetwork,
      chainId: Number(net.chainId),
      rpcUrl: env.blockchainRpcUrl,
      contractAddress,
      blockNumber,
      totalRegistered,
    };
  } catch (err) {
    return {
      enabled: true,
      connected: false,
      network: env.blockchainNetwork,
      chainId: env.blockchainChainId,
      rpcUrl: env.blockchainRpcUrl,
      contractAddress,
      blockNumber: null,
      totalRegistered: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function registerFingerprintOnChain(params: {
  sha256Hash: string;
  modality: string;
  mediaRefId: string;
}): Promise<{
  transactionHash: string;
  blockNumber: number;
  blockTimestamp: Date;
  registrarAddress: string;
  contractAddress: string;
  chainId: number;
  network: string;
}> {
  const contractAddress = resolveContractAddress();
  if (!contractAddress) {
    throw new Error("TruthLedgerRegistry contract address is not deployed or configured");
  }
  if (!env.blockchainSignerPrivateKey) {
    throw new Error("BLOCKCHAIN_SIGNER_PRIVATE_KEY is not configured in .env");
  }

  const provider = new ethers.JsonRpcProvider(env.blockchainRpcUrl);
  const wallet = new ethers.Wallet(env.blockchainSignerPrivateKey, provider);
  const contract = new ethers.Contract(contractAddress, TRUTHLEDGER_REGISTRY_ABI, wallet);
  const digest = normalizeSha256Bytes32(params.sha256Hash);

  const tx = await contract.registerFingerprint(digest, params.modality, params.mediaRefId);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error("Blockchain transaction failed or reverted before confirmation");
  }

  const block = await provider.getBlock(receipt.blockNumber);
  const net = await provider.getNetwork();

  return {
    transactionHash: receipt.hash,
    blockNumber: Number(receipt.blockNumber),
    blockTimestamp: block ? new Date(Number(block.timestamp) * 1000) : new Date(),
    registrarAddress: wallet.address,
    contractAddress,
    chainId: Number(net.chainId),
    network: env.blockchainNetwork,
  };
}

export async function verifyFingerprintOnChain(sha256Hash: string): Promise<{
  exists: boolean;
  registrar: string | null;
  timestamp: string | null;
  modality: string | null;
  mediaRefId: string | null;
  contractAddress: string;
  network: string;
  chainId: number;
}> {
  const contractAddress = resolveContractAddress();
  if (!contractAddress) {
    throw new Error("TruthLedgerRegistry contract address is not deployed or configured");
  }
  const provider = new ethers.JsonRpcProvider(env.blockchainRpcUrl);
  const contract = new ethers.Contract(contractAddress, TRUTHLEDGER_REGISTRY_ABI, provider);
  const digest = normalizeSha256Bytes32(sha256Hash);

  const [exists, registrar, ts, modality, mediaRefId] = await contract.verifyFingerprint(digest);
  const net = await provider.getNetwork();
  const tsNum = Number(ts);

  return {
    exists: Boolean(exists),
    registrar: exists ? String(registrar) : null,
    timestamp: exists && tsNum > 0 ? new Date(tsNum * 1000).toISOString() : null,
    modality: exists ? String(modality) : null,
    mediaRefId: exists ? String(mediaRefId) : null,
    contractAddress,
    network: env.blockchainNetwork,
    chainId: Number(net.chainId),
  };
}
