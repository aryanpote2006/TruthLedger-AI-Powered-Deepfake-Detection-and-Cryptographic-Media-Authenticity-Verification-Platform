const path = require("path");
const { spawnSync } = require("child_process");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const prismaEntry = require.resolve("prisma/build/index.js", {
  paths: [path.resolve(__dirname, "..")],
});

const args = process.argv.slice(2);
const result = spawnSync(process.execPath, [prismaEntry, ...args], {
  stdio: "inherit",
  cwd: path.resolve(__dirname, ".."),
  env: process.env,
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
