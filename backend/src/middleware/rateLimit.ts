import rateLimit, {
  IncrementResponse,
  MemoryStore,
  Options,
  Store,
} from "express-rate-limit";
import { getRedisConnection } from "../services/queueService";
import { logger } from "../utils/logger";

export interface RedisRateLimitClient {
  status?: string;
  incr(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<number>;
  decr(key: string): Promise<number>;
  del(key: string): Promise<number>;
}

/**
 * Distributed Redis-backed express-rate-limit Store with automatic MemoryStore fallback.
 * Prevents single-process rate-limit reset across API restarts or multiple workers
 * without crashing requests if Redis experiences transient downtime.
 */
export class RedisFallbackRateLimitStore implements Store {
  public readonly prefix: string;
  public readonly localKeys = false;
  private windowMs: number;
  private readonly fallback = new MemoryStore();
  private readonly getClient: () => RedisRateLimitClient | null;
  private loggedFallback = false;

  constructor(
    prefix: string,
    windowMs: number,
    clientProvider?: () => RedisRateLimitClient | null
  ) {
    this.prefix = prefix;
    this.windowMs = windowMs;
    this.getClient =
      clientProvider ??
      (() => {
        if (process.env.NODE_ENV === "test" || process.env.RATE_LIMIT_REDIS_ENABLED === "false") {
          return null;
        }
        try {
          const client = getRedisConnection();
          return client.status === "ready" ? (client as unknown as RedisRateLimitClient) : null;
        } catch {
          return null;
        }
      });
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.fallback.init(options);
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`;
  }

  private snapshotFallback(res: IncrementResponse): IncrementResponse {
    return {
      totalHits: res.totalHits,
      resetTime: res.resetTime ? new Date(res.resetTime.getTime()) : undefined,
    };
  }

  async increment(key: string): Promise<IncrementResponse> {
    const client = this.getClient();
    if (!client || (client.status && client.status !== "ready")) {
      return this.snapshotFallback(await this.fallback.increment(key));
    }

    const rKey = this.fullKey(key);
    try {
      const totalHits = await client.incr(rKey);
      let ttlMs = await client.pttl(rKey);
      if (totalHits === 1 || ttlMs <= 0) {
        await client.pexpire(rKey, this.windowMs);
        ttlMs = this.windowMs;
      }
      this.loggedFallback = false;
      return {
        totalHits,
        resetTime: new Date(Date.now() + Math.max(1, ttlMs)),
      };
    } catch (err) {
      if (!this.loggedFallback) {
        this.loggedFallback = true;
        logger.warn("rate_limit_redis_fallback", {
          prefix: this.prefix,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return this.snapshotFallback(await this.fallback.increment(key));
    }
  }

  async decrement(key: string): Promise<void> {
    const client = this.getClient();
    if (client && (!client.status || client.status === "ready")) {
      try {
        await client.decr(this.fullKey(key));
        return;
      } catch {
        // Fallback below
      }
    }
    await this.fallback.decrement(key);
  }

  async resetKey(key: string): Promise<void> {
    const client = this.getClient();
    if (client && (!client.status || client.status === "ready")) {
      try {
        await client.del(this.fullKey(key));
      } catch {
        // Best-effort clear on Redis
      }
    }
    await this.fallback.resetKey(key);
  }

  async shutdown(): Promise<void> {
    this.fallback.shutdown();
  }
}

export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 400,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:api:", 15 * 60 * 1000),
  message: {
    error: {
      code: "RATE_LIMIT_EXCEEDED",
      message: "Too many requests from this IP. Please retry shortly.",
    },
  },
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:auth:", 15 * 60 * 1000),
  message: {
    error: {
      code: "AUTH_RATE_LIMIT_EXCEEDED",
      message: "Too many authentication attempts. Please wait before retrying.",
    },
  },
});

export const uploadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:upload:", 15 * 60 * 1000),
  message: {
    error: {
      code: "UPLOAD_RATE_LIMIT_EXCEEDED",
      message: "Upload quota reached for the current window.",
    },
  },
});

export const aiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:ai:", 15 * 60 * 1000),
  message: {
    error: {
      code: "AI_RATE_LIMIT_EXCEEDED",
      message: "AI analysis quota exceeded for this window. Please retry shortly.",
    },
  },
});

export const blockchainRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:blockchain:", 15 * 60 * 1000),
  message: {
    error: {
      code: "BLOCKCHAIN_RATE_LIMIT_EXCEEDED",
      message: "Blockchain write quota exceeded for this window.",
    },
  },
});

export const ragRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:rag:", 15 * 60 * 1000),
  message: {
    error: {
      code: "RAG_RATE_LIMIT_EXCEEDED",
      message: "Knowledge assistant query quota exceeded for this window.",
    },
  },
});

export const contactRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisFallbackRateLimitStore("tl:rl:contact:", 15 * 60 * 1000),
  message: {
    error: {
      code: "CONTACT_RATE_LIMIT_EXCEEDED",
      message: "Too many support inquiries sent from this IP. Please retry later.",
    },
  },
});
