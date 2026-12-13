import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
if (!process.env.NO_PROXY) {
  process.env.NO_PROXY = "127.0.0.1,localhost,::1";
}
if (!process.env.no_proxy) {
  process.env.no_proxy = process.env.NO_PROXY;
}

function requireString(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const nodeEnv = process.env.NODE_ENV || "development";
const jwtAccessSecret = requireString("JWT_ACCESS_SECRET");
const jwtRefreshSecret = requireString("JWT_REFRESH_SECRET");
const appEncryptionKey = requireString("APP_ENCRYPTION_KEY");
const internalAiApiKey = requireString("INTERNAL_AI_API_KEY");

function isPlaceholderSecret(val: string): boolean {
  const upper = val.toUpperCase();
  return (
    upper.startsWith("CHANGE_ME_") ||
    upper.startsWith("REPLACE_WITH_") ||
    upper.includes("YOUR_POSTGRES_PASSWORD")
  );
}

function isLoopbackHost(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

export function validateProductionEnv(rawEnv: NodeJS.ProcessEnv = process.env): { warnings: string[] } {
  const warnings: string[] = [];
  const requiredSecrets = [
    "JWT_ACCESS_SECRET",
    "JWT_REFRESH_SECRET",
    "APP_ENCRYPTION_KEY",
    "INTERNAL_AI_API_KEY",
    "INTERNAL_RAG_API_KEY",
  ];

  if (rawEnv.N8N_ENABLED === "true") {
    requiredSecrets.push("N8N_WEBHOOK_SECRET");
  }

  for (const keyName of requiredSecrets) {
    const val = (rawEnv[keyName] || "").trim();
    if (!val || isPlaceholderSecret(val) || val.length < 32) {
      throw new Error(`Insecure or missing ${keyName} configured for production deployment`);
    }
  }

  const mcpToken = (rawEnv.MCP_API_TOKEN || "").trim();
  if (mcpToken && (isPlaceholderSecret(mcpToken) || mcpToken.length < 32)) {
    throw new Error("Insecure MCP_API_TOKEN configured for production deployment");
  }

  if (rawEnv.JWT_ACCESS_SECRET === rawEnv.JWT_REFRESH_SECRET) {
    throw new Error("JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct in production");
  }

  const dbUrl = (rawEnv.DATABASE_URL || "").trim();
  if (!dbUrl || isPlaceholderSecret(dbUrl)) {
    throw new Error("Insecure or missing DATABASE_URL configured for production deployment");
  }

  if (rawEnv.REQUIRE_EMAIL_VERIFICATION === "false") {
    throw new Error("REQUIRE_EMAIL_VERIFICATION cannot be disabled in production");
  }

  if (rawEnv.COOKIE_SECURE === "false" && rawEnv.ALLOW_INSECURE_LOCAL_COOKIE !== "true") {
    throw new Error("COOKIE_SECURE cannot be false in production without ALLOW_INSECURE_LOCAL_COOKIE=true");
  }

  const appUrl = (rawEnv.APP_URL || "").trim();
  const extraCors = (rawEnv.CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origins = [appUrl, ...extraCors].filter(Boolean);
  if (origins.length === 0) {
    throw new Error("APP_URL or CORS_ORIGINS must specify at least one explicit origin in production");
  }
  for (const origin of origins) {
    if (origin === "*") {
      throw new Error("Wildcard '*' CORS_ORIGINS is prohibited in production");
    }
    if (!origin.startsWith("https://") && !(isLoopbackHost(origin) && rawEnv.ALLOW_INSECURE_HTTP === "true")) {
      if (isLoopbackHost(origin)) {
        warnings.push(`Loopback HTTP origin allowed without TLS: ${origin}`);
      } else {
        throw new Error(`Production origin must use HTTPS: ${origin}`);
      }
    }
  }

  const smtpHost = (rawEnv.SMTP_HOST || "127.0.0.1").trim();
  const smtpPort = Number(rawEnv.SMTP_PORT || 1025);
  if (
    (smtpHost === "127.0.0.1" || smtpHost === "localhost") &&
    smtpPort === 1025 &&
    rawEnv.ALLOW_LOCAL_SMTP !== "true"
  ) {
    throw new Error("Local Mailpit SMTP (127.0.0.1:1025) cannot be used in production without ALLOW_LOCAL_SMTP=true");
  }
  if (
    smtpHost !== "127.0.0.1" &&
    smtpHost !== "localhost" &&
    (!rawEnv.SMTP_USER || !rawEnv.SMTP_PASS) &&
    rawEnv.SMTP_ALLOW_UNAUTHENTICATED !== "true"
  ) {
    throw new Error("External production SMTP requires SMTP_USER and SMTP_PASS");
  }

  if (!rawEnv.REDIS_PASSWORD) {
    warnings.push("REDIS_PASSWORD is empty; ensure Redis binds strictly to private loopback/WSL interface");
  }

  const bcEnabled = rawEnv.BLOCKCHAIN_ENABLED !== "false";
  if (bcEnabled) {
    const bcNet = (rawEnv.BLOCKCHAIN_NETWORK || "hardhat-local").trim().toLowerCase();
    const bcKey = (rawEnv.BLOCKCHAIN_SIGNER_PRIVATE_KEY || "").trim().toLowerCase();
    const hardhatZeroKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    if (bcKey && (bcKey === hardhatZeroKey || bcKey === hardhatZeroKey.slice(2))) {
      throw new Error("Hardhat well-known test signer key #0 cannot be used in production");
    }
    if ((bcNet === "hardhat-local" || bcNet === "localhost") && rawEnv.ALLOW_LOCAL_BLOCKCHAIN !== "true") {
      throw new Error("BLOCKCHAIN_NETWORK cannot remain 'hardhat-local' in production without ALLOW_LOCAL_BLOCKCHAIN=true");
    }
  }

  return { warnings };
}

if (nodeEnv === "production") {
  validateProductionEnv(process.env);
}

const extraCorsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export const env = {
  nodeEnv,
  port: Number(process.env.BACKEND_PORT || 5000),
  appUrl: process.env.APP_URL || "http://localhost:5173",
  apiPublicUrl: process.env.API_PUBLIC_URL || "http://localhost:5000",
  corsOrigins: Array.from(
    new Set([
      process.env.APP_URL || "http://localhost:5173",
      ...extraCorsOrigins,
      ...(nodeEnv !== "production" ? ["http://localhost:5173", "http://127.0.0.1:5173"] : []),
    ])
  ),
  trustProxy: process.env.TRUST_PROXY === "true" || Number(process.env.TRUST_PROXY || 0) > 0,

  databaseUrl: requireString("DATABASE_URL"),

  redisUrl: process.env.REDIS_URL || "",
  redisHost: process.env.REDIS_HOST || "127.0.0.1",
  redisPort: Number(process.env.REDIS_PORT || 6379),
  redisPassword: process.env.REDIS_PASSWORD || undefined,

  jwtAccessSecret,
  jwtRefreshSecret,
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || "15m",
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  appEncryptionKey,
  cookieSecure: process.env.COOKIE_SECURE === "true" || nodeEnv === "production",
  requireEmailVerification:
    process.env.REQUIRE_EMAIL_VERIFICATION === "true" ||
    (nodeEnv === "production" && process.env.REQUIRE_EMAIL_VERIFICATION !== "false"),

  aiServiceUrl: process.env.AI_SERVICE_URL || "http://127.0.0.1:8000",
  internalAiApiKey,

  ragServiceUrl: process.env.RAG_SERVICE_URL || "http://127.0.0.1:8100",
  internalRagApiKey: process.env.INTERNAL_RAG_API_KEY || "",

  mediaStorageDir: process.env.MEDIA_STORAGE_DIR || "D:\\TruthLedgerData\\storage",
  tempProcessingDir: process.env.TEMP_PROCESSING_DIR || "D:\\TruthLedgerData\\temp_processing",
  reportsStorageDir: process.env.REPORTS_STORAGE_DIR || "D:\\TruthLedgerData\\reports",
  logsDir: process.env.LOGS_DIR || "D:\\TruthLedgerData\\logs",

  smtpHost: process.env.SMTP_HOST || "127.0.0.1",
  smtpPort: Number(process.env.SMTP_PORT || 1025),
  smtpSecure: process.env.SMTP_SECURE === "true",
  smtpUser: process.env.SMTP_USER || "",
  smtpPass: process.env.SMTP_PASS || "",
  smtpFrom: process.env.SMTP_FROM || "noreply@truthledger.local",

  blockchainEnabled: process.env.BLOCKCHAIN_ENABLED !== "false",
  blockchainNetwork: process.env.BLOCKCHAIN_NETWORK || "hardhat-local",
  blockchainChainId: Number(process.env.BLOCKCHAIN_CHAIN_ID || 31337),
  blockchainRpcUrl: process.env.BLOCKCHAIN_RPC_URL || "http://127.0.0.1:8545",
  blockchainSignerPrivateKey: process.env.BLOCKCHAIN_SIGNER_PRIVATE_KEY || "",
  contractAddress: process.env.CONTRACT_ADDRESS || "",
  blockchainConfirmations: Math.max(1, Number(process.env.BLOCKCHAIN_CONFIRMATIONS || 1)),
  blockchainRpcTimeoutMs: Math.max(1000, Number(process.env.BLOCKCHAIN_RPC_TIMEOUT_MS || 8000)),
  blockchainTxTimeoutMs: Math.max(5000, Number(process.env.BLOCKCHAIN_TX_TIMEOUT_MS || 45000)),
  polygonAmoyRpcUrl: process.env.POLYGON_AMOY_RPC_URL || "",
  polygonMainnetRpcUrl: process.env.POLYGON_MAINNET_RPC_URL || "",

  n8nEnabled: process.env.N8N_ENABLED === "true",
  n8nBaseUrl: process.env.N8N_BASE_URL || "http://127.0.0.1:5678",
  n8nWebhookSecret: process.env.N8N_WEBHOOK_SECRET || "",
  n8nApiKey: process.env.N8N_API_KEY || "",

  mcpApiToken: process.env.MCP_API_TOKEN || "",
  openclawEnabled: process.env.OPENCLAW_ENABLED === "true",
  openclawGatewayUrl: process.env.OPENCLAW_GATEWAY_URL || "http://127.0.0.1:18789",
  openclawApiToken: process.env.OPENCLAW_API_TOKEN || "",
};
