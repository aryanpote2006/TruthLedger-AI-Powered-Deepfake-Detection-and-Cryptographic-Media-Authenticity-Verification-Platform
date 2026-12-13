import { BlockchainStatus } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { recordAuditLog } from "./auditService";
import {
  verifyFingerprintOnChain,
  verifyTransactionByHash,
} from "./blockchainService";
import { sanitizeSecretText } from "./blockchainSigner";

export interface ReconciliationSummary {
  runAt: string;
  checkedCount: number;
  recoveredConfirmed: number;
  stillPending: number;
  markedReverted: number;
  markedReorged: number;
  mismatchesDetected: number;
  rpcUnavailable: boolean;
  lastError: string | null;
}

let lastReconciliationSummary: ReconciliationSummary | null = null;
let reconciliationInFlight = false;

export function getLastReconciliationSummary(): ReconciliationSummary | null {
  return lastReconciliationSummary;
}

export async function reconcileBlockchainRecords(actorUserId?: string): Promise<ReconciliationSummary> {
  if (reconciliationInFlight && lastReconciliationSummary) {
    return lastReconciliationSummary;
  }
  reconciliationInFlight = true;
  try {
    const summary: ReconciliationSummary = {
      runAt: new Date().toISOString(),
      checkedCount: 0,
      recoveredConfirmed: 0,
      stillPending: 0,
      markedReverted: 0,
      markedReorged: 0,
      mismatchesDetected: 0,
      rpcUnavailable: false,
      lastError: null,
    };

    if (!env.blockchainEnabled) {
      summary.lastError = "Blockchain integration disabled";
      lastReconciliationSummary = summary;
      return summary;
    }

    // 1. Prioritize active PENDING/SUBMITTED/CONFIRMING rows separately so UNKNOWN backlog cannot starve live registrations
    const [activePending, uncertainRows, recentConfirmed] = await Promise.all([
      prisma.blockchainRecord.findMany({
        where: {
          status: {
            in: [
              BlockchainStatus.PENDING,
              BlockchainStatus.SUBMITTED,
              BlockchainStatus.CONFIRMING,
            ],
          },
        },
        orderBy: { createdAt: "asc" },
        take: 40,
      }),
      prisma.blockchainRecord.findMany({
        where: { status: BlockchainStatus.UNKNOWN },
        orderBy: { createdAt: "asc" },
        take: 15,
      }),
      prisma.blockchainRecord.findMany({
        where: { status: BlockchainStatus.CONFIRMED },
        orderBy: { verifiedOnChainAt: "asc" },
        take: 25,
      }),
    ]);

    const unsettled = [...activePending, ...uncertainRows];

  const now = new Date();

  for (const rec of [...unsettled, ...recentConfirmed]) {
    summary.checkedCount += 1;

    try {
      if (rec.transactionHash) {
        const txCheck = await verifyTransactionByHash({
          txHash: rec.transactionHash,
          expectedSha256: rec.sha256Hash,
          expectedContractAddress: rec.contractAddress !== "unconfigured" ? rec.contractAddress : null,
        });

        if (txCheck.outcome === "RPC_UNAVAILABLE") {
          summary.rpcUnavailable = true;
          summary.lastError = txCheck.reason || "RPC unavailable during reconciliation";
          break;
        }

        if (txCheck.outcome === "REGISTERED_AND_VERIFIED") {
          if (rec.status !== BlockchainStatus.CONFIRMED) {
            summary.recoveredConfirmed += 1;
          }
          const blockHashChanged =
            Boolean(rec.blockHash && txCheck.blockHash && rec.blockHash !== txCheck.blockHash);
          if (blockHashChanged) {
            summary.markedReorged += 1;
          }
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: blockHashChanged ? BlockchainStatus.REORGED : BlockchainStatus.CONFIRMED,
              blockNumber: txCheck.blockNumber,
              blockHash: txCheck.blockHash,
              blockTimestamp: txCheck.blockTimestamp ? new Date(txCheck.blockTimestamp) : rec.blockTimestamp,
              confirmations: txCheck.confirmations,
              gasUsed: txCheck.gasUsed,
              effectiveGasPrice: txCheck.effectiveGasPrice,
              registrarAddress: txCheck.registrar ?? rec.registrarAddress,
              contractAddress: txCheck.contractAddress ?? rec.contractAddress,
              chainId: txCheck.chainId,
              eventVerified: true,
              verificationStatus: txCheck.outcome,
              failureCode: null,
              errorMessage: blockHashChanged
                ? `Block hash changed (${rec.blockHash} -> ${txCheck.blockHash}) indicating chain reorganization`
                : null,
              verifiedOnChainAt: rec.verifiedOnChainAt ?? now,
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        } else if (txCheck.outcome === "TRANSACTION_PENDING") {
          summary.stillPending += 1;
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: BlockchainStatus.CONFIRMING,
              verificationStatus: "TRANSACTION_PENDING",
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        } else if (txCheck.outcome === "TRANSACTION_FAILED") {
          summary.markedReverted += 1;
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: BlockchainStatus.REVERTED,
              blockNumber: txCheck.blockNumber,
              blockHash: txCheck.blockHash,
              gasUsed: txCheck.gasUsed,
              eventVerified: false,
              verificationStatus: txCheck.outcome,
              failureCode: txCheck.outcome,
              errorMessage: txCheck.reason || "Transaction reverted on-chain",
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        } else if (txCheck.outcome === "NOT_REGISTERED" && rec.status === BlockchainStatus.CONFIRMED) {
          summary.markedReorged += 1;
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: BlockchainStatus.REORGED,
              eventVerified: false,
              verificationStatus: "NOT_REGISTERED",
              failureCode: "TX_MISSING_AFTER_CONFIRMATION",
              errorMessage: "Previously confirmed transaction no longer exists on active chain (node reset or reorg)",
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        } else if (
          txCheck.outcome === "FINGERPRINT_MISMATCH" ||
          txCheck.outcome === "EVENT_MISMATCH" ||
          txCheck.outcome === "WRONG_CONTRACT"
        ) {
          summary.mismatchesDetected += 1;
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: BlockchainStatus.MISMATCH,
              eventVerified: txCheck.eventVerified,
              verificationStatus: txCheck.outcome,
              failureCode: txCheck.outcome,
              errorMessage: txCheck.reason || "On-chain state disagrees with database record",
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        } else {
          // Pending/unknown without confirmed tx yet
          summary.stillPending += 1;
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              verificationStatus: txCheck.outcome,
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        }
      } else {
        // PENDING record with no transactionHash — inspect contract mapping by sha256Hash
        const chainState = await verifyFingerprintOnChain(rec.sha256Hash);
        if (chainState.outcome === "RPC_UNAVAILABLE") {
          summary.rpcUnavailable = true;
          summary.lastError = chainState.reason || "RPC unavailable during reconciliation";
          break;
        }
        if (chainState.outcome === "REGISTERED_AND_VERIFIED" && chainState.transactionHash) {
          summary.recoveredConfirmed += 1;
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: BlockchainStatus.CONFIRMED,
              transactionHash: chainState.transactionHash,
              blockNumber: chainState.blockNumber,
              blockHash: chainState.blockHash,
              blockTimestamp: chainState.timestamp ? new Date(chainState.timestamp) : null,
              registrarAddress: chainState.registrar,
              contractAddress: chainState.contractAddress ?? rec.contractAddress,
              chainId: chainState.chainId,
              eventVerified: true,
              verificationStatus: "REGISTERED_AND_VERIFIED",
              failureCode: null,
              errorMessage: null,
              verifiedOnChainAt: now,
              lastVerifiedAt: now,
              reconciledAt: now,
            },
          });
        } else {
          // Stale PENDING > 2 minutes without txHash marks FAILED/UNKNOWN safely so retries remain explicit
          const ageMs = now.getTime() - rec.createdAt.getTime();
          const newStatus = ageMs > 120_000 ? BlockchainStatus.UNKNOWN : rec.status;
          if (newStatus === BlockchainStatus.PENDING || newStatus === BlockchainStatus.SUBMITTED) {
            summary.stillPending += 1;
          }
          await prisma.blockchainRecord.update({
            where: { id: rec.id },
            data: {
              status: newStatus,
              verificationStatus: chainState.outcome,
              lastVerifiedAt: now,
              reconciledAt: now,
              ...(newStatus === BlockchainStatus.UNKNOWN
                ? {
                    failureCode: "ORPHANED_PENDING_NO_TX",
                    errorMessage: "Pending record had no transaction hash and was not found on-chain during reconciliation",
                  }
                : {}),
            },
          });
        }
      }
    } catch (err) {
      summary.lastError = sanitizeSecretText(err instanceof Error ? err.message : String(err));
    }
  }

  lastReconciliationSummary = summary;

    await recordAuditLog({
      actorUserId: actorUserId ?? null,
      actorType: actorUserId ? "USER" : "SYSTEM",
      action: "BLOCKCHAIN_RECONCILIATION_RUN",
      resourceType: "BlockchainRecord",
      details: { ...summary },
    }).catch(() => undefined);

    return summary;
  } finally {
    reconciliationInFlight = false;
  }
}
