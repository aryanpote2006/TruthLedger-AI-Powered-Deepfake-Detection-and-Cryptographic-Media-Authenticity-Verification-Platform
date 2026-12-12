import path from "path";
import dotenv from "dotenv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

async function main() {
  const mcpToken = process.env.MCP_API_TOKEN || "";
  if (!mcpToken) {
    throw new Error("MCP_API_TOKEN is missing in .env");
  }

  const transport = new StdioClientTransport({
    command: process.platform === "win32" ? "npx.cmd" : "npx",
    args: ["tsx", path.resolve(__dirname, "server.ts")],
    env: { ...process.env } as Record<string, string>,
  });

  const client = new Client({
    name: "truthledger-mcp-demo-client",
    version: "1.0.0",
  });

  await client.connect(transport);
  console.log("Connected to TruthLedger MCP Server via Stdio.");

  const toolsList = await client.listTools();
  console.log(
    "Discovered MCP Tools:",
    toolsList.tools.map((t) => t.name)
  );

  const modelsRes = await client.callTool({
    name: "get_ai_model_information",
    arguments: {
      apiToken: mcpToken,
      actorEmail: "admin@truthledger.local",
    },
  });
  console.log("get_ai_model_information result:\n", modelsRes.content);

  const statsRes = await client.callTool({
    name: "get_analysis_statistics",
    arguments: {
      apiToken: mcpToken,
      actorEmail: "admin@truthledger.local",
    },
  });
  console.log("get_analysis_statistics result:\n", statsRes.content);

  await client.close();
}

main().catch((err) => {
  console.error("MCP Demo Client failed:", err);
  process.exit(1);
});
