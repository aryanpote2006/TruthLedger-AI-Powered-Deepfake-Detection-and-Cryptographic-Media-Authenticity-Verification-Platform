import IORedis, { RedisOptions } from "ioredis";
import { env } from "./env";
import { logger } from "../utils/logger";

export interface RedisBackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxAttempts?: number;
}

export interface CreateRedisClientOptions extends RedisBackoffOptions {
  host?: string;
  port?: number;
  lazyConnect?: boolean;
  enableOfflineQueue?: boolean;
  enableReadyCheck?: boolean;
  connectTimeoutMs?: number;
  maxRetriesPerRequest?: number | null;
}

export interface RedisEndpointSummary {
  host: string;
  port: number;
  db: number;
  family?: 4 | 6;
  tls: boolean;
  viaUrl: boolean;
}

const DEFAULT_BASE_DELAY_MS = 250;
const DEFAULT_MAX_DELAY_MS = 15_000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 20;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;

const attachedClients = new WeakSet<IORedis>();

function parseRedisEndpoint(): {
  host: string;
  port: number;
  password?: string;
  username?: string;
  db: number;
  tls: boolean;
  viaUrl: boolean;
} {
  if (env.redisUrl) {
    const parsed = new URL(env.redisUrl);
    const dbMatch = parsed.pathname.replace("/", "");
    const parsedDb = dbMatch ? Number(dbMatch) : 0;
    return {
      host: parsed.hostname || env.redisHost,
      port: Number(parsed.port || env.redisPort || 6379),
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : env.redisPassword || undefined,
      db: Number.isFinite(parsedDb) ? parsedDb : 0,
      tls: parsed.protocol === "rediss:",
      viaUrl: true,
    };
  }

  return {
    host: env.redisHost,
    port: env.redisPort,
    password: env.redisPassword || undefined,
    db: 0,
    tls: false,
    viaUrl: false,
  };
}

export function getRedisEndpointSummary(): RedisEndpointSummary {
  const endpoint = parseRedisEndpoint();
  return {
    host: endpoint.host,
    port: endpoint.port,
    db: endpoint.db,
    family: endpoint.host === "127.0.0.1" ? 4 : undefined,
    tls: endpoint.tls,
    viaUrl: endpoint.viaUrl,
  };
}

/**
 * Bounded exponential reconnection delay for ioredis.
 * Returning null stops ioredis from running an unbounded reconnect loop.
 */
export function createRedisRetryStrategy(
  clientName: string,
  options: RedisBackoffOptions = {}
): (times: number) => number | null {
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;

  return (times: number): number | null => {
    if (times > maxAttempts) {
      logger.error("redis_reconnect_limit_reached", {
        client: clientName,
        attempts: times - 1,
        maxAttempts,
      });
      return null;
    }
    const delayMs = Math.min(Math.round(baseDelayMs * Math.pow(2, times - 1)), maxDelayMs);
    return delayMs;
  };
}

export function buildIORedisOptions(
  purpose: string,
  options: CreateRedisClientOptions = {}
): RedisOptions {
  const endpoint = parseRedisEndpoint();
  const host = options.host ?? endpoint.host;
  const port = options.port ?? endpoint.port;
  return {
    host,
    port,
    username: endpoint.username,
    password: endpoint.password,
    db: endpoint.db,
    ...(host === "127.0.0.1" ? { family: 4 } : {}),
    ...(endpoint.tls ? { tls: {} } : {}),
    connectionName: `truthledger:${purpose}`,
    maxRetriesPerRequest:
      options.maxRetriesPerRequest !== undefined ? options.maxRetriesPerRequest : null,
    enableReadyCheck: options.enableReadyCheck ?? true,
    enableOfflineQueue: options.enableOfflineQueue ?? true,
    lazyConnect: options.lazyConnect ?? false,
    connectTimeout: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    keepAlive: 10_000,
    noDelay: true,
    retryStrategy: createRedisRetryStrategy(purpose, {
      baseDelayMs: options.baseDelayMs,
      maxDelayMs: options.maxDelayMs,
      maxAttempts: options.maxAttempts,
    }),
  };
}

/**
 * Attaches connect, ready, reconnecting, error, close, and end handlers once per ioredis client.
 */
export function attachRedisLifecycleListeners(client: IORedis, clientName: string): IORedis {
  if (attachedClients.has(client)) {
    return client;
  }
  attachedClients.add(client);
  const host = client.options.host ?? getRedisEndpointSummary().host;
  const port = client.options.port ?? getRedisEndpointSummary().port;

  client.on("connect", () => {
    logger.info("redis_socket_connected", {
      client: clientName,
      host,
      port,
    });
  });

  client.on("ready", () => {
    logger.info("redis_ready", {
      client: clientName,
      host,
      port,
    });
  });

  client.on("reconnecting", (delayMs: number) => {
    logger.warn("redis_reconnecting", {
      client: clientName,
      delayMs,
      host,
      port,
    });
  });

  client.on("error", (err: Error & { code?: string }) => {
    logger.error("redis_connection_error", {
      client: clientName,
      code: err.code || "UNKNOWN",
      error: err.message,
      host,
      port,
    });
  });

  client.on("close", () => {
    logger.warn("redis_connection_closed", {
      client: clientName,
      host,
      port,
    });
  });

  client.on("end", () => {
    logger.info("redis_connection_ended", {
      client: clientName,
      host,
      port,
    });
  });

  return client;
}

export function createRedisClient(
  purpose: string,
  options: CreateRedisClientOptions = {}
): IORedis {
  const client = new IORedis(buildIORedisOptions(purpose, options));
  return attachRedisLifecycleListeners(client, purpose);
}

/**
 * Actively verifies TCP + Redis handshake and PING -> PONG within timeoutMs.
 */
export async function verifyRedisConnection(
  client: IORedis,
  timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS
): Promise<number> {
  const defaultEndpoint = getRedisEndpointSummary();
  const endpoint = {
    host: client.options.host ?? defaultEndpoint.host,
    port: client.options.port ?? defaultEndpoint.port,
  };
  let timer: NodeJS.Timeout | null = null;

  const checkPromise = (async () => {
    if (client.status === "wait") {
      await client.connect();
    } else if (client.status === "connecting" || client.status === "reconnecting") {
      await new Promise<void>((resolve, reject) => {
        const onReady = () => {
          cleanup();
          resolve();
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        const onEnd = () => {
          cleanup();
          reject(new Error(`Redis connection ended before becoming ready (${endpoint.host}:${endpoint.port})`));
        };
        const cleanup = () => {
          client.off("ready", onReady);
          client.off("error", onError);
          client.off("end", onEnd);
        };
        client.once("ready", onReady);
        client.once("error", onError);
        client.once("end", onEnd);
      });
    } else if (client.status === "end") {
      throw new Error(`Redis client is permanently closed (${endpoint.host}:${endpoint.port})`);
    }

    const t0 = Date.now();
    const pong = await client.ping();
    if (pong !== "PONG") {
      throw new Error(`Unexpected Redis PING response: ${String(pong)}`);
    }
    return Date.now() - t0;
  })();

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `Redis PING timed out after ${timeoutMs}ms (${endpoint.host}:${endpoint.port})`
        )
      );
    }, timeoutMs);
    timer.unref?.();
  });

  try {
    return await Promise.race([checkPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function closeRedisClient(
  client: IORedis,
  timeoutMs = 3_000
): Promise<void> {
  if (client.status === "end") {
    return;
  }
  if (client.status === "wait") {
    client.disconnect();
    return;
  }

  let timer: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      client.quit().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          client.disconnect();
          resolve();
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
