import express from "express";
import rateLimit, { type Options } from "express-rate-limit";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { validateProductionEnv } from "../src/config/env";
import { closeRedisClient, createRedisClient, verifyRedisConnection } from "../src/config/redis";
import { getDatabaseHealth } from "../src/db/prisma";
import { pingAiServiceHealth } from "../src/services/aiClient";
import {
  RedisFallbackRateLimitStore,
  type RedisRateLimitClient,
} from "../src/middleware/rateLimit";

function buildValidProdEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    APP_URL: "https://app.truthledger.example",
    CORS_ORIGINS: "https://app.truthledger.example",
    DATABASE_URL: "postgresql://truthledger_app:SuperStrongDbSecret_2026_Prod@127.0.0.1:5432/truthledger?schema=truthledger_app",
    JWT_ACCESS_SECRET: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6",
    JWT_REFRESH_SECRET: "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    INTERNAL_AI_API_KEY: "ai_prod_internal_key_with_high_entropy_32plus_chars",
    INTERNAL_RAG_API_KEY: "rag_prod_internal_key_with_high_entropy_32plus_chars",
    MCP_API_TOKEN: "mcp_prod_internal_key_with_high_entropy_32plus_chars",
    N8N_ENABLED: "false",
    COOKIE_SECURE: "true",
    REQUIRE_EMAIL_VERIFICATION: "true",
    SMTP_HOST: "smtp.example.org",
    SMTP_PORT: "465",
    SMTP_USER: "postmaster@truthledger.example",
    SMTP_PASS: "smtp_app_password_strong_secret",
    REDIS_PASSWORD: "redis_strong_password_123",
    BLOCKCHAIN_NETWORK: "polygon-amoy",
    BLOCKCHAIN_CHAIN_ID: "80002",
  };
}

describe("Phase 10.2 Production Environment Validation & Distributed Rate Limiting", () => {
  it("accepts a hardened production environment configuration", () => {
    const res = validateProductionEnv(buildValidProdEnv());
    expect(res.warnings).toEqual([]);
  });

  it("rejects placeholder, missing, or short production secrets and identical JWT secrets", () => {
    const withPlaceholder = buildValidProdEnv();
    withPlaceholder.INTERNAL_RAG_API_KEY = "CHANGE_ME_INTERNAL_RAG_SERVICE_KEY";
    expect(() => validateProductionEnv(withPlaceholder)).toThrow(/INTERNAL_RAG_API_KEY/);

    const withShortMcp = buildValidProdEnv();
    withShortMcp.MCP_API_TOKEN = "short-token";
    expect(() => validateProductionEnv(withShortMcp)).toThrow(/MCP_API_TOKEN/);

    const withIdenticalJwt = buildValidProdEnv();
    withIdenticalJwt.JWT_REFRESH_SECRET = withIdenticalJwt.JWT_ACCESS_SECRET;
    expect(() => validateProductionEnv(withIdenticalJwt)).toThrow(/distinct/i);

    const withN8nPlaceholder = buildValidProdEnv();
    withN8nPlaceholder.N8N_ENABLED = "true";
    withN8nPlaceholder.N8N_WEBHOOK_SECRET = "REPLACE_WITH_SECRET";
    expect(() => validateProductionEnv(withN8nPlaceholder)).toThrow(/N8N_WEBHOOK_SECRET/);
  });

  it("rejects insecure CORS wildcards, non-TLS origins, disabled email verification, and Mailpit in production", () => {
    const withWildcardCors = buildValidProdEnv();
    withWildcardCors.CORS_ORIGINS = "*";
    expect(() => validateProductionEnv(withWildcardCors)).toThrow(/Wildcard/);

    const withHttpPublic = buildValidProdEnv();
    withHttpPublic.APP_URL = "http://app.truthledger.example";
    expect(() => validateProductionEnv(withHttpPublic)).toThrow(/HTTPS/i);

    const withUnverifiedEmail = buildValidProdEnv();
    withUnverifiedEmail.REQUIRE_EMAIL_VERIFICATION = "false";
    expect(() => validateProductionEnv(withUnverifiedEmail)).toThrow(/REQUIRE_EMAIL_VERIFICATION/);

    const withMailpit = buildValidProdEnv();
    withMailpit.SMTP_HOST = "127.0.0.1";
    withMailpit.SMTP_PORT = "1025";
    expect(() => validateProductionEnv(withMailpit)).toThrow(/Mailpit/);

    const withHardhatNet = buildValidProdEnv();
    withHardhatNet.BLOCKCHAIN_NETWORK = "hardhat-local";
    expect(() => validateProductionEnv(withHardhatNet)).toThrow(/hardhat-local/);

    const withHardhatZeroKey = buildValidProdEnv();
    withHardhatZeroKey.BLOCKCHAIN_SIGNER_PRIVATE_KEY =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    expect(() => validateProductionEnv(withHardhatZeroKey)).toThrow(/signer key #0/);
  });

  it("increments and expires keys in Redis when ready and falls back to MemoryStore when Redis fails", async () => {
    const storeMap = new Map<string, { hits: number; ttlMs: number }>();
    let shouldFail = false;

    const fakeRedis: RedisRateLimitClient = {
      status: "ready",
      async incr(key: string) {
        if (shouldFail) throw new Error("Simulated Redis disconnect");
        const entry = storeMap.get(key) ?? { hits: 0, ttlMs: -1 };
        entry.hits += 1;
        storeMap.set(key, entry);
        return entry.hits;
      },
      async pttl(key: string) {
        return storeMap.get(key)?.ttlMs ?? -1;
      },
      async pexpire(key: string, ms: number) {
        const entry = storeMap.get(key);
        if (entry) entry.ttlMs = ms;
        return 1;
      },
      async decr(key: string) {
        const entry = storeMap.get(key);
        if (!entry) return 0;
        entry.hits = Math.max(0, entry.hits - 1);
        return entry.hits;
      },
      async del(key: string) {
        return storeMap.delete(key) ? 1 : 0;
      },
    };

    const store = new RedisFallbackRateLimitStore("tl:rl:test:", 60_000, () => fakeRedis);
    store.init({ windowMs: 60_000 } as Options);

    const first = await store.increment("198.51.100.10");
    expect(first.totalHits).toBe(1);
    expect(storeMap.get("tl:rl:test:198.51.100.10")?.ttlMs).toBe(60_000);

    const second = await store.increment("198.51.100.10");
    expect(second.totalHits).toBe(2);

    await store.decrement("198.51.100.10");
    expect(storeMap.get("tl:rl:test:198.51.100.10")?.hits).toBe(1);

    await store.resetKey("198.51.100.10");
    expect(storeMap.has("tl:rl:test:198.51.100.10")).toBe(false);

    // Graceful availability fallback when Redis fails
    shouldFail = true;
    const fallbackOne = await store.increment("198.51.100.20");
    const fallbackTwo = await store.increment("198.51.100.20");
    expect(fallbackOne.totalHits).toBe(1);
    expect(fallbackTwo.totalHits).toBe(2);
    await store.shutdown();
  });

  it("reports database health latency and gracefully reports unreachable AI ping without throwing", async () => {
    const db = await getDatabaseHealth();
    expect(db.connected).toBe(true);
    expect(db.latencyMs).toBeGreaterThanOrEqual(0);

    const ping = await pingAiServiceHealth();
    expect(typeof ping.reachable).toBe("boolean");
    expect(typeof ping.status).toBe("string");
  });

  it("shares rate limits across two independent Express instances via live Redis and still enforces HTTP 429 on Redis failure", async () => {
    const clientA = createRedisClient("p10-rl-instance-a", { lazyConnect: true, maxRetriesPerRequest: null });
    const clientB = createRedisClient("p10-rl-instance-b", { lazyConnect: true, maxRetriesPerRequest: null });
    const testPrefix = `tl:rl:p10multi:${Date.now()}:`;
    const windowMs = 60_000;

    let storeA: RedisFallbackRateLimitStore | null = null;
    let storeB: RedisFallbackRateLimitStore | null = null;
    let storeFallback: RedisFallbackRateLimitStore | null = null;

    try {
      await Promise.all([verifyRedisConnection(clientA, 4000), verifyRedisConnection(clientB, 4000)]);

      storeA = new RedisFallbackRateLimitStore(testPrefix, windowMs, () => clientA as unknown as RedisRateLimitClient);
      storeB = new RedisFallbackRateLimitStore(testPrefix, windowMs, () => clientB as unknown as RedisRateLimitClient);

      const appA = express();
      appA.use(
        rateLimit({
          windowMs,
          max: 3,
          standardHeaders: true,
          legacyHeaders: false,
          store: storeA,
          message: { error: { code: "RATE_LIMIT_EXCEEDED" } },
        })
      );
      appA.get("/probe", (_req, res) => res.json({ instance: "A" }));

      const appB = express();
      appB.use(
        rateLimit({
          windowMs,
          max: 3,
          standardHeaders: true,
          legacyHeaders: false,
          store: storeB,
          message: { error: { code: "RATE_LIMIT_EXCEEDED" } },
        })
      );
      appB.get("/probe", (_req, res) => res.json({ instance: "B" }));

      expect((await request(appA).get("/probe")).status).toBe(200);
      expect((await request(appB).get("/probe")).status).toBe(200);
      expect((await request(appA).get("/probe")).status).toBe(200);

      // 4th request arriving at Instance B sees aggregate 3 hits in Redis and returns 429
      const blocked = await request(appB).get("/probe");
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMIT_EXCEEDED");

      // Redis failure fallback still enforces HTTP 429 rather than bypassing protection
      const brokenClient: RedisRateLimitClient = {
        status: "ready",
        async incr() {
          throw new Error("Simulated Redis outage mid-request");
        },
        async pttl() {
          return -1;
        },
        async pexpire() {
          return 0;
        },
        async decr() {
          return 0;
        },
        async del() {
          return 0;
        },
      };
      storeFallback = new RedisFallbackRateLimitStore("tl:rl:p10fallback:", windowMs, () => brokenClient);
      const appFallback = express();
      appFallback.use(
        rateLimit({
          windowMs,
          max: 2,
          standardHeaders: true,
          legacyHeaders: false,
          store: storeFallback,
          message: { error: { code: "RATE_LIMIT_EXCEEDED" } },
        })
      );
      appFallback.get("/probe", (_req, res) => res.json({ ok: true }));

      expect((await request(appFallback).get("/probe")).status).toBe(200);
      expect((await request(appFallback).get("/probe")).status).toBe(200);
      const fbBlocked = await request(appFallback).get("/probe");
      expect(fbBlocked.status).toBe(429);
      expect(fbBlocked.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
    } finally {
      await storeA?.shutdown();
      await storeB?.shutdown();
      await storeFallback?.shutdown();
      const keys = await clientA.keys(`${testPrefix}*`).catch(() => [] as string[]);
      if (keys.length > 0) {
        await clientA.del(...keys).catch(() => 0);
      }
      await closeRedisClient(clientA);
      await closeRedisClient(clientB);
    }
  });
});
