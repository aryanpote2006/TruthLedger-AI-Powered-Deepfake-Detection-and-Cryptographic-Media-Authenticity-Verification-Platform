import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
if (!process.env.NO_PROXY) {
  process.env.NO_PROXY = "127.0.0.1,localhost";
}

function requireString(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.BACKEND_PORT || 5000),
  appUrl: process.env.APP_URL || "http://localhost:5173",
  apiPublicUrl: process.env.API_PUBLIC_URL || "http://localhost:5000",

  databaseUrl: requireString("DATABASE_URL"),

  redisHost: process.env.REDIS_HOST || "127.0.0.1",
  redisPort: Number(process.env.REDIS_PORT || 6379),
  redisPassword: process.env.REDIS_PASSWORD || undefined,

  jwtAccessSecret: requireString("JWT_ACCESS_SECRET"),
  jwtRefreshSecret: requireString("JWT_REFRESH_SECRET"),
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || "15m",
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  appEncryptionKey: requireString("APP_ENCRYPTION_KEY"),
  cookieSecure: process.env.COOKIE_SECURE === "true",

  aiServiceUrl: process.env.AI_SERVICE_URL || "http://127.0.0.1:8000",
  internalAiApiKey: requireString("INTERNAL_AI_API_KEY"),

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

  n8nEnabled: process.env.N8N_ENABLED === "true",
  n8nBaseUrl: process.env.N8N_BASE_URL || "http://127.0.0.1:5678",
  n8nWebhookSecret: process.env.N8N_WEBHOOK_SECRET || "",
  n8nApiKey: process.env.N8N_API_KEY || "",

  mcpApiToken: process.env.MCP_API_TOKEN || "",
  openclawEnabled: process.env.OPENCLAW_ENABLED === "true",
  openclawGatewayUrl: process.env.OPENCLAW_GATEWAY_URL || "http://127.0.0.1:18789",
  openclawApiToken: process.env.OPENCLAW_API_TOKEN || "",
};
