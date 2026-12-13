import net from "net";
import request from "supertest";
import { describe, it, expect, afterAll } from "vitest";
import { Queue, QueueEvents, Worker } from "bullmq";
import { createApp } from "../src/app";
import { closeQueues, ensureQueuesReady } from "../src/services/queueService";
import {
  attachRedisLifecycleListeners,
  buildIORedisOptions,
  closeRedisClient,
  createRedisClient,
  createRedisRetryStrategy,
  verifyRedisConnection,
} from "../src/config/redis";
import { getActiveWorkers, startWorkers, stopWorkers } from "../src/workers";

function startTcpRelay(targetHost: string, targetPort: number): Promise<{
  server: net.Server;
  port: number;
  closeConnections: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((clientSock) => {
      const upstreamSock = net.createConnection({ host: targetHost, port: targetPort });
      sockets.add(clientSock);
      sockets.add(upstreamSock);

      clientSock.pipe(upstreamSock);
      upstreamSock.pipe(clientSock);

      const cleanup = () => {
        sockets.delete(clientSock);
        sockets.delete(upstreamSock);
        clientSock.destroy();
        upstreamSock.destroy();
      };
      clientSock.on("error", cleanup);
      upstreamSock.on("error", cleanup);
      clientSock.on("close", cleanup);
      upstreamSock.on("close", cleanup);
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed binding relay port"));
        return;
      }
      resolve({
        server,
        port: addr.port,
        closeConnections: async () => {
          for (const s of sockets) s.destroy();
          sockets.clear();
          await new Promise<void>((res) => server.close(() => res()));
        },
      });
    });
  });
}

describe("WSL2 Redis 8 & BullMQ Background Queue Integration", () => {
  const testQueueName = `truthledger-test-${Date.now()}`;
  const clientsToClose: ReturnType<typeof createRedisClient>[] = [];
  const queuesToClose: Queue[] = [];
  const workersToClose: Worker[] = [];
  const eventsToClose: QueueEvents[] = [];

  afterAll(async () => {
    await closeQueues().catch(() => undefined);
    await stopWorkers().catch(() => undefined);
    await Promise.allSettled(eventsToClose.map((qe) => qe.close()));
    await Promise.allSettled(workersToClose.map((w) => w.close()));
    await Promise.allSettled(
      queuesToClose.map(async (q) => {
        await q.obliterate({ force: true }).catch(() => undefined);
        await q.close().catch(() => undefined);
      })
    );
    await Promise.allSettled(clientsToClose.map((c) => closeRedisClient(c)));
  });

  it("enforces bounded exponential reconnection backoff and stops infinite retry loops", () => {
    const retry = createRedisRetryStrategy("backoff-unit", {
      baseDelayMs: 250,
      maxDelayMs: 4000,
      maxAttempts: 5,
    });
    expect(retry(1)).toBe(250);
    expect(retry(2)).toBe(500);
    expect(retry(3)).toBe(1000);
    expect(retry(4)).toBe(2000);
    expect(retry(5)).toBe(4000);
    expect(retry(6)).toBeNull();
  });

  it("attaches lifecycle listeners once per client without duplicating listeners", async () => {
    const client = createRedisClient("dedup-listeners", { lazyConnect: true });
    clientsToClose.push(client);
    attachRedisLifecycleListeners(client, "dedup-listeners");
    attachRedisLifecycleListeners(client, "dedup-listeners");
    expect(client.listenerCount("error")).toBe(1);
    expect(client.listenerCount("connect")).toBe(1);
    expect(client.listenerCount("ready")).toBe(1);
    expect(client.listenerCount("reconnecting")).toBe(1);
    expect(client.listenerCount("close")).toBe(1);
    expect(client.listenerCount("end")).toBe(1);
  });

  it("connects to WSL2 Redis 8 via centralized factory and responds to PING", async () => {
    const client = createRedisClient("ping-test", { lazyConnect: true });
    clientsToClose.push(client);
    expect(client.options.maxRetriesPerRequest).toBeNull();

    const latencyMs = await verifyRedisConnection(client, 5000);
    expect(latencyMs).toBeGreaterThanOrEqual(0);
    expect(await client.ping()).toBe("PONG");
  });

  it("fails fast on verifyRedisConnection when Redis endpoint is unreachable", async () => {
    // Grab an unused ephemeral port then immediately close it so connection fails cleanly
    const unusedPort = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const p = typeof addr === "object" && addr ? addr.port : 0;
        srv.close(() => resolve(p));
      });
      srv.on("error", reject);
    });

    const badClient = createRedisClient("unreachable-test", {
      host: "127.0.0.1",
      port: unusedPort,
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeoutMs: 1000,
      maxAttempts: 1,
      baseDelayMs: 50,
    });
    clientsToClose.push(badClient);

    await expect(verifyRedisConnection(badClient, 2500)).rejects.toThrow();
    await closeRedisClient(badClient);
  });

  it("enqueues BullMQ job and prevents duplicate jobId creation", async () => {
    const queueClient = createRedisClient("dedup-queue", {
      lazyConnect: false,
      enableOfflineQueue: false,
    });
    clientsToClose.push(queueClient);
    await verifyRedisConnection(queueClient, 5000);

    const queue = new Queue(testQueueName, { connection: queueClient });
    queuesToClose.push(queue);

    const job1 = await queue.add("test-job", { mediaId: "m1" }, { jobId: "dedup-key-1" });
    const job2 = await queue.add("test-job", { mediaId: "m1" }, { jobId: "dedup-key-1" });
    expect(job1.id).toBe("dedup-key-1");
    expect(job2.id).toBe("dedup-key-1");
    const counts = await queue.getJobCounts("waiting");
    expect(counts.waiting).toBe(1);
  });

  it("processes a real BullMQ job to completion and shuts down connections gracefully", async () => {
    const procQueueName = `truthledger-proc-${Date.now()}`;
    const qClient = createRedisClient("proc-queue", { lazyConnect: false });
    const wClient = createRedisClient("proc-worker", { lazyConnect: false });
    const qeClient = createRedisClient("proc-events", { lazyConnect: false });
    clientsToClose.push(qClient, wClient, qeClient);

    await Promise.all([
      verifyRedisConnection(qClient, 5000),
      verifyRedisConnection(wClient, 5000),
      verifyRedisConnection(qeClient, 5000),
    ]);

    const queue = new Queue(procQueueName, { connection: qClient });
    const queueEvents = new QueueEvents(procQueueName, { connection: qeClient });
    queuesToClose.push(queue);
    eventsToClose.push(queueEvents);
    await queueEvents.waitUntilReady();

    const worker = new Worker(
      procQueueName,
      async (job) => ({ processed: true, echo: job.data.sample }),
      { connection: wClient, concurrency: 1 }
    );
    workersToClose.push(worker);
    await worker.waitUntilReady();

    const job = await queue.add("verify-echo", { sample: "real-bullmq-ok" });
    const result = await job.waitUntilFinished(queueEvents, 8000);
    expect(result).toEqual({ processed: true, echo: "real-bullmq-ok" });

    await worker.close();
    await queueEvents.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await closeRedisClient(qClient);
    await closeRedisClient(wClient);
    await closeRedisClient(qeClient);
    expect(qClient.status).toBe("end");
    expect(wClient.status).toBe("end");
  });

  it("initializes and gracefully stops all 6 TruthLedger workers via startWorkers/stopWorkers", async () => {
    const started = await startWorkers({ connectTimeoutMs: 5000 });
    expect(started).toHaveLength(6);
    expect(started.map((w) => w.name)).toEqual([
      "image-analysis",
      "video-analysis",
      "audio-analysis",
      "report-generation",
      "blockchain-registration",
      "email-notifications",
    ]);
    for (const w of started) {
      expect(w.isRunning()).toBe(true);
    }

    await stopWorkers();
    expect(getActiveWorkers()).toHaveLength(0);
  });

  it("initializes API queues and reports live Redis connection state on GET /api/v1/health", async () => {
    const initialized = await ensureQueuesReady(5000);
    expect(Object.keys(initialized)).toHaveLength(6);

    const app = createApp();
    const res = await request(app).get("/api/v1/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.components.database).toBe("connected");
    expect(res.body.components.redis).toBe("connected");
    expect(res.body.diagnostics.queuesReady).toBe(6);
    expect(res.body.diagnostics.redisState).toBe("ready");
    expect(res.body.diagnostics.redisPingLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it(
    "recovers automatically after Redis interruption and resumes BullMQ job processing",
    async () => {
      const target = buildIORedisOptions("relay-target");
      const relay1 = await startTcpRelay(target.host || "127.0.0.1", target.port || 6379);
      const relayPort = relay1.port;

      const reconnectQueueName = `truthledger-reconn-${Date.now()}`;
      const reconnectingClient = createRedisClient("reconnect-probe", {
        host: "127.0.0.1",
        port: relayPort,
        lazyConnect: false,
        baseDelayMs: 150,
        maxDelayMs: 1000,
        maxAttempts: 15,
      });
      const workerClient = createRedisClient("reconnect-worker", {
        host: "127.0.0.1",
        port: relayPort,
        lazyConnect: false,
        baseDelayMs: 150,
        maxDelayMs: 1000,
        maxAttempts: 15,
      });
      clientsToClose.push(reconnectingClient, workerClient);

      let closedCount = 0;
      let reconnectingCount = 0;
      reconnectingClient.on("close", () => {
        closedCount += 1;
      });
      reconnectingClient.on("reconnecting", () => {
        reconnectingCount += 1;
      });

      await verifyRedisConnection(reconnectingClient, 5000);
      await verifyRedisConnection(workerClient, 5000);

      const queue = new Queue(reconnectQueueName, { connection: reconnectingClient });
      const worker = new Worker(
        reconnectQueueName,
        async (job) => ({ phase: job.data.phase, ok: true }),
        { connection: workerClient, concurrency: 1 }
      );
      worker.on("error", () => undefined);
      queuesToClose.push(queue);
      workersToClose.push(worker);
      await worker.waitUntilReady();

      // Job 1 before interruption
      let completedCount = 0;
      worker.on("completed", () => {
        completedCount += 1;
      });
      await queue.add("job-before", { phase: "before" });
      for (let i = 0; i < 40 && completedCount < 1; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(completedCount).toBe(1);

      // Simulate transient Redis outage
      await relay1.closeConnections();
      await new Promise((r) => setTimeout(r, 600));
      expect(closedCount).toBeGreaterThanOrEqual(1);
      expect(reconnectingCount).toBeGreaterThanOrEqual(1);

      // Restore Redis endpoint on the same port
      const relay2 = await new Promise<Awaited<ReturnType<typeof startTcpRelay>>>((resolve, reject) => {
        const sockets = new Set<net.Socket>();
        const server = net.createServer((clientSock) => {
          const upstreamSock = net.createConnection({
            host: target.host || "127.0.0.1",
            port: target.port || 6379,
          });
          sockets.add(clientSock);
          sockets.add(upstreamSock);
          clientSock.pipe(upstreamSock);
          upstreamSock.pipe(clientSock);
          const cleanup = () => {
            sockets.delete(clientSock);
            sockets.delete(upstreamSock);
            clientSock.destroy();
            upstreamSock.destroy();
          };
          clientSock.on("error", cleanup);
          upstreamSock.on("error", cleanup);
          clientSock.on("close", cleanup);
          upstreamSock.on("close", cleanup);
        });
        server.on("error", reject);
        server.listen(relayPort, "127.0.0.1", () => {
          resolve({
            server,
            port: relayPort,
            closeConnections: async () => {
              for (const s of sockets) s.destroy();
              sockets.clear();
              await new Promise<void>((res) => server.close(() => res()));
            },
          });
        });
      });

      try {
        await verifyRedisConnection(reconnectingClient, 8000);
        await verifyRedisConnection(workerClient, 8000);
        await queue.add("job-after", { phase: "after" });
        for (let i = 0; i < 60 && completedCount < 2; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(completedCount).toBe(2);
      } finally {
        await worker.close().catch(() => undefined);
        await queue.obliterate({ force: true }).catch(() => undefined);
        await queue.close().catch(() => undefined);
        await closeRedisClient(reconnectingClient);
        await closeRedisClient(workerClient);
        await relay2.closeConnections().catch(() => undefined);
      }
    },
    20_000
  );
});
