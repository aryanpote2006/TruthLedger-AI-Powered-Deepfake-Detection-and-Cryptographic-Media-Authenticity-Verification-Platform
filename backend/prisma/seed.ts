import path from "path";
import dotenv from "dotenv";
import { MediaModality, PrismaClient, RoleName } from "@prisma/client";
import { hashPassword } from "../src/utils/crypto";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const prisma = new PrismaClient();

async function main() {
  const permissionDefs = [
    { code: "media:upload", description: "Upload media for analysis" },
    { code: "media:read_own", description: "Read own uploaded media" },
    { code: "media:read_all", description: "Read all evidence media" },
    { code: "analysis:run", description: "Trigger AI analysis" },
    { code: "analysis:batch", description: "Run batch research analyses" },
    { code: "verification:run", description: "Compute and compare SHA-256 hashes" },
    { code: "blockchain:register", description: "Anchor SHA-256 fingerprint on-chain" },
    { code: "reports:generate", description: "Generate PDF forensic reports" },
    { code: "cases:manage", description: "Manage investigation cases and chain of custody" },
    { code: "admin:manage", description: "Manage users, roles, system health, and integrations" },
    { code: "openclaw:monitor", description: "Read-only administrative monitoring via OpenClaw" },
  ];

  const permMap: Record<string, string> = {};
  for (const p of permissionDefs) {
    const rec = await prisma.permission.upsert({
      where: { code: p.code },
      update: { description: p.description },
      create: p,
    });
    permMap[p.code] = rec.id;
  }

  const roleDefs: Array<{ name: RoleName; description: string; perms: string[] }> = [
    {
      name: RoleName.USER,
      description: "Standard verification user",
      perms: ["media:upload", "media:read_own", "analysis:run", "verification:run", "blockchain:register", "reports:generate"],
    },
    {
      name: RoleName.RESEARCHER,
      description: "AI researcher with batch analysis and dataset privileges",
      perms: ["media:upload", "media:read_own", "analysis:run", "analysis:batch", "verification:run", "reports:generate"],
    },
    {
      name: RoleName.INVESTIGATOR,
      description: "Forensic investigator with case and evidence management",
      perms: [
        "media:upload",
        "media:read_all",
        "analysis:run",
        "analysis:batch",
        "verification:run",
        "blockchain:register",
        "reports:generate",
        "cases:manage",
      ],
    },
    {
      name: RoleName.ADMIN,
      description: "Platform administrator",
      perms: Object.keys(permMap),
    },
  ];

  const roleMap: Record<RoleName, string> = {} as Record<RoleName, string>;
  for (const r of roleDefs) {
    const role = await prisma.role.upsert({
      where: { name: r.name },
      update: { description: r.description },
      create: { name: r.name, description: r.description },
    });
    roleMap[r.name] = role.id;
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: r.perms.map((code) => ({ roleId: role.id, permissionId: permMap[code] })),
    });
  }

  // Seed default demo/admin accounts (non-production dev accounts)
  const seedUsers = [
    {
      email: "admin@truthledger.local",
      fullName: "TruthLedger Admin",
      role: RoleName.ADMIN,
      password: process.env.SEED_ADMIN_PASSWORD || "TruthLedgerAdmin!2026",
      isServiceAccount: false,
    },
    {
      email: "investigator@truthledger.local",
      fullName: "Forensic Investigator",
      role: RoleName.INVESTIGATOR,
      password: process.env.SEED_DEMO_PASSWORD || "TruthLedgerDemo!2026",
      isServiceAccount: false,
    },
    {
      email: "researcher@truthledger.local",
      fullName: "ML Researcher",
      role: RoleName.RESEARCHER,
      password: process.env.SEED_DEMO_PASSWORD || "TruthLedgerDemo!2026",
      isServiceAccount: false,
    },
    {
      email: "analyst@truthledger.local",
      fullName: "Standard Analyst",
      role: RoleName.USER,
      password: process.env.SEED_DEMO_PASSWORD || "TruthLedgerDemo!2026",
      isServiceAccount: false,
    },
    {
      email: "openclaw-monitor@truthledger.local",
      fullName: "OpenClaw Restricted Monitor",
      role: RoleName.ADMIN,
      password: process.env.SEED_OPENCLAW_PASSWORD || "OpenClawRestricted!2026",
      isServiceAccount: true,
    },
  ];

  for (const u of seedUsers) {
    const passwordHash = await hashPassword(u.password);
    await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        email: u.email,
        fullName: u.fullName,
        passwordHash,
        roleId: roleMap[u.role],
        emailVerified: true,
        isServiceAccount: u.isServiceAccount,
      },
    });
  }

  // Seed AI models catalog
  const models = [
    {
      name: "dima806/deepfake_vs_real_image_detection",
      version: "vit-base-patch16-224-v1",
      modality: MediaModality.IMAGE,
      architecture: "ViTForImageClassification",
      license: "Apache-2.0",
      supportedFormats: ["JPG", "JPEG", "PNG", "WEBP"],
      knownLimitations: [
        "Resizes inputs to 224x224 RGB; fine details in very large images may be downsampled.",
        "Primarily trained on facial deepfake vs real photography datasets.",
      ],
    },
    {
      name: "local/video-deepfake-detector (VideoMAE)",
      version: "videomae-base-16frames-v1",
      modality: MediaModality.VIDEO,
      architecture: "VideoMAEForVideoClassification",
      license: "CC-BY-NC-4.0 / VideoMAE",
      supportedFormats: ["MP4", "MOV"],
      knownLimitations: [
        "Samples 16-frame temporal clips at 224x224.",
        "Zero-face or heavily compressed clips trigger uncertainty.",
      ],
    },
    {
      name: "facebook/wav2vec2-base (deepfake-audio-recognition)",
      version: "wav2vec2-base-16khz-v1",
      modality: MediaModality.AUDIO,
      architecture: "Wav2Vec2ForSequenceClassification",
      license: "Apache-2.0",
      supportedFormats: ["WAV", "MP3", "FLAC"],
      knownLimitations: [
        "Expects 16 kHz spoken speech; silence, music, and broadband noise are guarded as uncertain.",
      ],
    },
  ];

  for (const m of models) {
    await prisma.aIModel.upsert({
      where: { name_version: { name: m.name, version: m.version } },
      update: m,
      create: m,
    });
  }

  // Seed integrations
  for (const [key, displayName] of [
    ["n8n", "n8n Workflow Automation"],
    ["mcp", "TruthLedger MCP Server"],
    ["rag", "RAG Knowledge Assistant"],
    ["openclaw", "OpenClaw Administrative Agent"],
  ]) {
    await prisma.integration.upsert({
      where: { key },
      update: { displayName },
      create: { key, displayName },
    });
  }

  console.log("TruthLedger database seeded successfully.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
