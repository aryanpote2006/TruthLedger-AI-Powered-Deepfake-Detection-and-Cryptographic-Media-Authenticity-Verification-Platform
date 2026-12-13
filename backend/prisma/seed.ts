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
    const targetPermIds = r.perms.map((code) => permMap[code]);
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({
        where: {
          roleId: role.id,
          permissionId: { notIn: targetPermIds },
        },
      }),
      prisma.rolePermission.createMany({
        data: targetPermIds.map((permissionId) => ({
          roleId: role.id,
          permissionId,
        })),
        skipDuplicates: true,
      }),
    ]);
  }

  // Seed default demo/admin accounts (require explicit passwords in production)
  const isProd = process.env.NODE_ENV === "production";
  const adminPw = process.env.SEED_ADMIN_PASSWORD || (isProd ? "" : "TruthLedgerAdmin!2026");
  const demoPw = process.env.SEED_DEMO_PASSWORD || (isProd ? "" : "TruthLedgerDemo!2026");
  const openClawPw = process.env.SEED_OPENCLAW_PASSWORD || (isProd ? "" : "OpenClawRestricted!2026");

  if (isProd && (!adminPw || !demoPw || !openClawPw)) {
    throw new Error("SEED_ADMIN_PASSWORD, SEED_DEMO_PASSWORD, and SEED_OPENCLAW_PASSWORD must be explicitly configured in production");
  }

  const seedUsers = [
    {
      email: "admin@truthledger.local",
      fullName: "TruthLedger Admin",
      role: RoleName.ADMIN,
      password: adminPw,
      isServiceAccount: false,
    },
    {
      email: "investigator@truthledger.local",
      fullName: "Forensic Investigator",
      role: RoleName.INVESTIGATOR,
      password: demoPw,
      isServiceAccount: false,
    },
    {
      email: "researcher@truthledger.local",
      fullName: "ML Researcher",
      role: RoleName.RESEARCHER,
      password: demoPw,
      isServiceAccount: false,
    },
    {
      email: "analyst@truthledger.local",
      fullName: "Standard Analyst",
      role: RoleName.USER,
      password: demoPw,
      isServiceAccount: false,
    },
    {
      email: "openclaw-monitor@truthledger.local",
      fullName: "OpenClaw Restricted Monitor",
      role: RoleName.RESEARCHER,
      password: openClawPw,
      isServiceAccount: true,
    },
  ];

  for (const u of seedUsers) {
    const existing = await prisma.user.findUnique({
      where: { email: u.email },
      select: { id: true },
    });
    if (!existing) {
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
        "Evaluates 224x224 resized RGB images; fine spatial artifacts in very high-resolution images may be downsampled.",
        "Trained primarily on facial deepfake vs real photography datasets; non-face imagery is cross-checked by general detector.",
      ],
    },
    {
      name: "Ateeqq/ai-vs-human-image-detector",
      version: "siglip-base-patch16-224-v1",
      modality: MediaModality.IMAGE,
      architecture: "SiglipForImageClassification",
      license: "Apache-2.0",
      supportedFormats: ["JPG", "JPEG", "PNG", "WEBP"],
      knownLimitations: [
        "Trained on general AI-vs-human imagery; model card notes higher false-positive sensitivity on web-compressed photos.",
        "Used for general/non-portrait scene cross-checking; sharp disagreement with face detector triggers UNCERTAIN.",
      ],
    },
    {
      name: "Vansh180/VideoMae-ffc23-deepfake-detector",
      version: "videomae-base-16frames-v1",
      modality: MediaModality.VIDEO,
      architecture: "VideoMAEForVideoClassification",
      license: "MIT",
      supportedFormats: ["MP4", "MOV"],
      knownLimitations: [
        "Trained on FaceForensics++ c23 face-cropped 16-frame clips at 224x224.",
        "Zero-face or heavily compressed clips trigger uncertainty.",
      ],
    },
    {
      name: "deepthink8/Deeepfake-audio-Recognition",
      version: "wav2vec2-base-16khz-v1",
      modality: MediaModality.AUDIO,
      architecture: "Wav2Vec2ForSequenceClassification",
      license: "Apache-2.0",
      supportedFormats: ["WAV", "MP3", "FLAC"],
      knownLimitations: [
        "Expects 16 kHz spoken speech; silence, music, pure tones, and broadband noise are guarded as uncertain.",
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

  const [permCount, roleCount, rolePermCount, userCount, modelCount, integrationCount] =
    await Promise.all([
      prisma.permission.count(),
      prisma.role.count(),
      prisma.rolePermission.count(),
      prisma.user.count(),
      prisma.aIModel.count(),
      prisma.integration.count(),
    ]);

  console.log(
    `TruthLedger database seeded successfully (permissions=${permCount}, roles=${roleCount}, rolePermissions=${rolePermCount}, users=${userCount}, models=${modelCount}, integrations=${integrationCount}).`
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
