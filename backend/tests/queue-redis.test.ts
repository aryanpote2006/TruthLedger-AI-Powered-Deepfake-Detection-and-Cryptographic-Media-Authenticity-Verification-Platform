import { describe, it, expect, afterAll } from "vitest";
import { Queue } from "bullmq";
import IORedis from "ioredis";

describe("WSL2 Redis 8 & BullMQ Background Queue Integration", () => {
  const host = process.env.REDIS_HOST || "127.0.0.1";
  const port = Number(process.env.REDIS_PORT || 6379);
  const redis = new IORedis({ host, port, maxRetriesPerRequest: null, lazyConnect: true });
  const testQueueName = `truthledger-test-${Date.now()}`;
  let queue: Queue | null = null;

  afterAll(async () => {
    if (queue) {
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close().catch(() => undefined);
    }
    await redis.quit().catch(() => undefined);
  });

  it("connects to WSL2 Redis 8 and responds to PING", async () => {
    await redis.connect();
    const pong = await redis.ping();
    expect(pong).toBe("PONG");
  });

  it("enqueues BullMQ job and prevents duplicate jobId creation", async () => {
    queue = new Queue(testQueueName, { connection: redis });
    const job1 = await queue.add("test-job", { mediaId: "m1" }, { jobId: "dedup-key-1" });
    const job2 = await queue.add("test-job", { mediaId: "m1" }, { jobId: "dedup-key-1" });
    expect(job1.id).toBe("dedup-key-1");
    expect(job2.id).toBe("dedup-key-1");
    const counts = await queue.getJobCounts("waiting");
    expect(counts.waiting).toBe(1);
  });
});
