import request from "supertest";
import { describe, it, expect } from "vitest";
import { createApp } from "../src/app";
import {
  OPENCLAW_FORBIDDEN_ACTIONS,
  OPENCLAW_PERMITTED_TASKS,
} from "../src/services/openclawService";

const app = createApp();

describe("TruthLedger API Security Headers, Validation, Correlation, and OpenClaw Policy", () => {
  it("attaches X-Correlation-ID and Helmet security headers on responses", async () => {
    const res = await request(app).get("/api/openapi.json");
    expect(res.status).toBe(200);
    expect(res.headers["x-correlation-id"]).toBeTruthy();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBeTruthy();
  });

  it("propagates caller-provided X-Correlation-ID header", async () => {
    const customId = "tl-corr-12345";
    const res = await request(app)
      .get("/api/openapi.json")
      .set("X-Correlation-ID", customId);
    expect(res.headers["x-correlation-id"]).toBe(customId);
  });

  it("sets rate-limit headers on /api routes", async () => {
    const res = await request(app).get("/api/v1/health");
    expect(res.headers["ratelimit-limit"]).toBeTruthy();
    expect(res.headers["ratelimit-remaining"]).toBeTruthy();
  });

  it("validates registration payload with Zod before hitting database", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({
      email: "not-an-email",
      fullName: "A",
      password: "weak",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("validates contact form payload with Zod", async () => {
    const res = await request(app).post("/api/v1/contact").send({
      name: "X",
      email: "bad",
      subject: "hi",
      message: "short",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns 404 JSON error on unknown API routes without leaking stack traces", async () => {
    const res = await request(app).get("/api/v1/nonexistent-endpoint");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(JSON.stringify(res.body)).not.toContain("node_modules");
  });

  it("blocks unauthenticated access to all privileged endpoints", async () => {
    const endpoints = [
      ["get", "/api/v1/media"],
      ["get", "/api/v1/analyze/history"],
      ["get", "/api/v1/verification/history"],
      ["get", "/api/v1/blockchain/records"],
      ["get", "/api/v1/reports"],
      ["get", "/api/v1/admin/dashboard"],
      ["get", "/api/v1/cases"],
      ["get", "/api/v1/research/overview"],
      ["get", "/api/v1/integrations/status"],
      ["post", "/api/v1/rag/query"],
    ] as const;

    for (const [method, url] of endpoints) {
      const res = await request(app)[method](url);
      expect(res.status).toBe(401);
    }
  });

  it("enforces least-privilege separation in OpenClaw task policy", () => {
    expect(OPENCLAW_PERMITTED_TASKS).toContain("check_service_health");
    expect(OPENCLAW_FORBIDDEN_ACTIONS).toContain("delete_user_data");
    expect(OPENCLAW_FORBIDDEN_ACTIONS).toContain("deploy_smart_contract");
    expect(OPENCLAW_FORBIDDEN_ACTIONS).toContain("unrestricted_shell_execution");
  });
});
