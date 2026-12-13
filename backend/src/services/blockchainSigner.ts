import { ethers } from "ethers";
import { env } from "../config/env";

const HARDHAT_WELL_KNOWN_DEV_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export function sanitizeSecretText(message: string): string {
  // Never leak private keys or long 64-char hex secret payloads if they ever appear in error strings
  let out = message;
  if (env.blockchainSignerPrivateKey && env.blockchainSignerPrivateKey.length >= 16) {
    out = out.split(env.blockchainSignerPrivateKey).join("[REDACTED_SIGNER_KEY]");
    const bare = env.blockchainSignerPrivateKey.replace(/^0x/i, "");
    if (bare.length >= 16) {
      out = out.split(bare).join("[REDACTED_SIGNER_KEY]");
    }
  }
  return out;
}

export interface BlockchainSignerProvider {
  readonly kind: string;
  getAddress(): Promise<string>;
  getEthersSigner(provider: ethers.Provider): ethers.Signer;
  validatePolicy(targetNetwork: string, nodeEnv: string): void;
}

/**
 * Local development / server-env signer abstraction.
 * Plain .env keys are intended strictly for local Hardhat or isolated development testnets,
 * NOT a substitute for a production HSM / KMS vault.
 */
export class LocalEnvSignerProvider implements BlockchainSignerProvider {
  public readonly kind = "LOCAL_ENV_SIGNER";
  private readonly normalizedKey: string;

  constructor(privateKeyRaw: string) {
    const trimmed = privateKeyRaw.trim();
    if (!trimmed) {
      throw new Error("BLOCKCHAIN_SIGNER_PRIVATE_KEY is not configured in .env");
    }
    const withPrefix = trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed : `0x${trimmed}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(withPrefix)) {
      throw new Error("Configured signer key format is invalid (expected 64-character hex private key)");
    }
    this.normalizedKey = withPrefix;
  }

  validatePolicy(targetNetwork: string, nodeEnv: string): void {
    const low = this.normalizedKey.toLowerCase();
    const netLow = targetNetwork.trim().toLowerCase();
    const isLocalNet = netLow === "hardhat-local" || netLow === "localhost";
    if (
      low === HARDHAT_WELL_KNOWN_DEV_KEY &&
      (nodeEnv === "production" || !isLocalNet)
    ) {
      throw new Error(
        "Security Policy Violation: Refusing to use public Hardhat development account #0 outside local hardhat-local development mode"
      );
    }
    if (low === HARDHAT_WELL_KNOWN_DEV_KEY && env.blockchainRpcUrl) {
      try {
        const rpcHost = new URL(env.blockchainRpcUrl).hostname.toLowerCase();
        if (!["127.0.0.1", "localhost", "::1"].includes(rpcHost)) {
          throw new Error("Refusing to send Hardhat dev key transactions to a non-loopback RPC endpoint");
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes("non-loopback")) throw e;
      }
    }
    if (
      (netLow === "polygon" || netLow === "polygon-mainnet" || env.blockchainChainId === 137) &&
      nodeEnv !== "production" &&
      process.env.ALLOW_MAINNET_TX !== "true"
    ) {
      throw new Error(
        "Mainnet protection active: mainnet transactions require explicit production authorization"
      );
    }
  }

  getEthersSigner(provider: ethers.Provider): ethers.Signer {
    return new ethers.Wallet(this.normalizedKey, provider);
  }

  async getAddress(): Promise<string> {
    return new ethers.Wallet(this.normalizedKey).address;
  }
}

export function createConfiguredSignerProvider(): BlockchainSignerProvider {
  const provider = new LocalEnvSignerProvider(env.blockchainSignerPrivateKey);
  provider.validatePolicy(env.blockchainNetwork, env.nodeEnv);
  return provider;
}
