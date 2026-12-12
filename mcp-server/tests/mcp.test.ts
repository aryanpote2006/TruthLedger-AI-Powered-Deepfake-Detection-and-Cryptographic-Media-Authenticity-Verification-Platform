import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createTruthLedgerMcpServer } from "../src/server";

describe("TruthLedger MCP Server", () => {
  let client: Client;

  beforeAll(async () => {
    const server = createTruthLedgerMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "vitest-mcp-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
  });

  it("exposes all 7 required TruthLedger MCP tools", async () => {
    const result = await client.listTools();
    const names = result.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "get_ai_model_information",
      "get_analysis_report",
      "get_analysis_statistics",
      "get_analysis_status",
      "get_blockchain_record",
      "get_system_health",
      "verify_file_hash",
    ]);
  });

  it("rejects invalid SHA-256 hash parameters via schema validation", async () => {
    const res = await client.callTool({
      name: "verify_file_hash",
      arguments: {
        apiToken: process.env.MCP_API_TOKEN || "test-token-value",
        sha256Hash: "not-a-valid-sha256",
      },
    });
    expect(res.isError).toBe(true);
  });

  it("rejects invalid MCP API tokens", async () => {
    const res = await client.callTool({
      name: "get_system_health",
      arguments: {
        apiToken: "wrong-invalid-token-value",
      },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("UNAUTHORIZED");
  });
});
