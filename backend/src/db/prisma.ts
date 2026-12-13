import { Prisma, PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

export async function getDatabaseHealth(): Promise<{
  connected: boolean;
  latencyMs: number;
  error?: string;
}> {
  const startedAt = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1 AS ok`;
    return {
      connected: true,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      connected: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Executes a bounded interactive transaction with a PostgreSQL local statement_timeout
 * so heavy forensic/analytics reads cannot monopolize the connection pool in production.
 */
export async function withStatementTimeout<T>(
  timeoutMs: number,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const clampedMs = Math.max(500, Math.min(60_000, Math.trunc(timeoutMs)));
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${clampedMs}`);
      return fn(tx);
    },
    { maxWait: 5_000, timeout: clampedMs + 2_000 }
  );
}
