import {
  AnalysisStatus,
  BlockchainStatus,
  MediaModality,
  PredictionLabel,
  Prisma,
  RoleName,
} from "@prisma/client";
import { prisma } from "../db/prisma";

export type TimeWindowKey = "24h" | "7d" | "30d" | "90d" | "custom" | "all";

export interface AnalyticsFilterInput {
  window?: string;
  from?: string;
  to?: string;
  modality?: string;
  status?: string;
  prediction?: string;
  blockchainStatus?: string;
  role?: string;
}

export interface AnalyticsViewer {
  id: string;
  role: RoleName;
  scopeToSelf?: boolean;
}

export function resolveDateBounds(filters: AnalyticsFilterInput): {
  windowKey: TimeWindowKey;
  fromDate: Date | null;
  toDate: Date | null;
} {
  const w = (filters.window || "30d").toLowerCase() as TimeWindowKey;
  const now = new Date();
  if (w === "all") {
    return { windowKey: "all", fromDate: null, toDate: null };
  }
  if (w === "custom" || filters.from || filters.to) {
    const fromDate = filters.from ? new Date(filters.from) : null;
    const toDate = filters.to ? new Date(filters.to) : null;
    return {
      windowKey: "custom",
      fromDate: fromDate && !Number.isNaN(fromDate.getTime()) ? fromDate : null,
      toDate: toDate && !Number.isNaN(toDate.getTime()) ? toDate : null,
    };
  }
  const hours =
    w === "24h" ? 24 : w === "7d" ? 24 * 7 : w === "90d" ? 24 * 90 : 24 * 30;
  return {
    windowKey: w === "24h" || w === "7d" || w === "90d" ? w : "30d",
    fromDate: new Date(now.getTime() - hours * 60 * 60 * 1000),
    toDate: now,
  };
}

function buildCreatedAtRange(fromDate: Date | null, toDate: Date | null): Prisma.DateTimeFilter | undefined {
  if (!fromDate && !toDate) return undefined;
  return {
    ...(fromDate ? { gte: fromDate } : {}),
    ...(toDate ? { lte: toDate } : {}),
  };
}

export async function getScopedAnalyticsOverview(
  viewer: AnalyticsViewer,
  filters: AnalyticsFilterInput = {}
) {
  const { windowKey, fromDate, toDate } = resolveDateBounds(filters);
  const createdRange = buildCreatedAtRange(fromDate, toDate);
  const isAdmin = viewer.role === RoleName.ADMIN;
  const isPrivilegedAll =
    !viewer.scopeToSelf &&
    (viewer.role === RoleName.ADMIN ||
      viewer.role === RoleName.INVESTIGATOR ||
      viewer.role === RoleName.RESEARCHER);

  const userScope = isPrivilegedAll ? {} : { userId: viewer.id };
  const roleFilter =
    isPrivilegedAll &&
    filters.role &&
    ["USER", "RESEARCHER", "INVESTIGATOR", "ADMIN"].includes(filters.role.toUpperCase())
      ? { user: { role: { name: filters.role.toUpperCase() as RoleName } } }
      : {};

  const modalityFilter =
    filters.modality && ["IMAGE", "VIDEO", "AUDIO"].includes(filters.modality.toUpperCase())
      ? { modality: filters.modality.toUpperCase() as MediaModality }
      : {};

  const statusFilter =
    filters.status &&
    ["PENDING", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"].includes(filters.status.toUpperCase())
      ? { status: filters.status.toUpperCase() as AnalysisStatus }
      : {};

  const predictionFilter =
    filters.prediction &&
    ["REAL", "FAKE", "UNCERTAIN", "UNSUPPORTED"].includes(filters.prediction.toUpperCase())
      ? { prediction: filters.prediction.toUpperCase() as PredictionLabel }
      : {};

  const blockchainStatusFilter =
    filters.blockchainStatus &&
    [
      "PENDING",
      "SUBMITTED",
      "CONFIRMING",
      "CONFIRMED",
      "FAILED",
      "REVERTED",
      "MISMATCH",
      "UNKNOWN",
      "REORGED",
    ].includes(filters.blockchainStatus.toUpperCase())
      ? { status: filters.blockchainStatus.toUpperCase() as BlockchainStatus }
      : {};

  const analysisWhere: Prisma.AnalysisWhereInput = {
    ...userScope,
    ...roleFilter,
    ...modalityFilter,
    ...statusFilter,
    ...predictionFilter,
    ...(createdRange ? { createdAt: createdRange } : {}),
  };

  const mediaWhere: Prisma.MediaWhereInput = {
    isDeleted: false,
    ...userScope,
    ...roleFilter,
    ...modalityFilter,
    ...(createdRange ? { createdAt: createdRange } : {}),
  };

  const chainWhere: Prisma.BlockchainRecordWhereInput = {
    ...userScope,
    ...roleFilter,
    ...blockchainStatusFilter,
    ...(createdRange ? { createdAt: createdRange } : {}),
  };

  const reportWhere: Prisma.ReportWhereInput = {
    ...userScope,
    ...roleFilter,
    ...(createdRange ? { createdAt: createdRange } : {}),
  };

  const notificationWhere: Prisma.NotificationWhereInput = {
    ...(isAdmin && !viewer.scopeToSelf ? {} : { userId: viewer.id }),
    ...(createdRange ? { createdAt: createdRange } : {}),
  };

  const [
    totalUploads,
    analysesByStatus,
    analysesByModality,
    analysesByPrediction,
    blockchainByStatus,
    reportsCount,
    reportDownloadsAgg,
    reportsByStatus,
    verificationsCount,
    notificationsByEmailStatus,
    notificationsByCategory,
    notificationsTotal,
    userMetrics,
  ] = await Promise.all([
    prisma.media.count({ where: mediaWhere }),
    prisma.analysis.groupBy({ by: ["status"], where: analysisWhere, _count: { _all: true } }),
    prisma.analysis.groupBy({
      by: ["modality"],
      where: analysisWhere,
      _count: { _all: true },
      _avg: { processingTimeMs: true, confidence: true },
    }),
    prisma.analysis.groupBy({ by: ["prediction"], where: analysisWhere, _count: { _all: true } }),
    prisma.blockchainRecord.groupBy({ by: ["status"], where: chainWhere, _count: { _all: true } }),
    prisma.report.count({ where: reportWhere }),
    prisma.report.aggregate({ where: reportWhere, _sum: { downloadCount: true } }),
    prisma.report.groupBy({ by: ["status"], where: reportWhere, _count: { _all: true } }),
    prisma.verification.count({
      where: { ...userScope, ...(createdRange ? { createdAt: createdRange } : {}) },
    }),
    prisma.notification.groupBy({
      by: ["emailStatus"],
      where: notificationWhere,
      _count: { _all: true },
    }),
    prisma.notification.groupBy({
      by: ["category"],
      where: notificationWhere,
      _count: { _all: true },
    }),
    prisma.notification.count({ where: notificationWhere }),
    isAdmin && !viewer.scopeToSelf
      ? Promise.all([
          prisma.user.count(),
          prisma.user.count({ where: { isSuspended: false } }),
          prisma.user.count({ where: { isSuspended: true } }),
        ])
      : Promise.resolve(null),
  ]);

  const statusMap = new Map(analysesByStatus.map((s) => [s.status, s._count._all]));
  const predMap = new Map(analysesByPrediction.map((p) => [p.prediction ?? "PENDING", p._count._all]));
  const chainMap = new Map(blockchainByStatus.map((b) => [b.status, b._count._all]));
  const emailMap = new Map(
    notificationsByEmailStatus.map((e) => [e.emailStatus ?? "NOT_APPLICABLE", e._count._all])
  );

  const completedAnalyses = statusMap.get(AnalysisStatus.COMPLETED) ?? 0;
  const failedAnalyses = statusMap.get(AnalysisStatus.FAILED) ?? 0;
  const pendingAnalyses =
    (statusMap.get(AnalysisStatus.PENDING) ?? 0) + (statusMap.get(AnalysisStatus.QUEUED) ?? 0);
  const processingAnalyses = statusMap.get(AnalysisStatus.PROCESSING) ?? 0;
  const totalAnalyses = Array.from(statusMap.values()).reduce((a, b) => a + b, 0);

  const realCount = predMap.get(PredictionLabel.REAL) ?? 0;
  const fakeCount = predMap.get(PredictionLabel.FAKE) ?? 0;
  const uncertainCount = predMap.get(PredictionLabel.UNCERTAIN) ?? 0;
  const unsupportedCount = predMap.get(PredictionLabel.UNSUPPORTED) ?? 0;

  const confirmedChain = chainMap.get(BlockchainStatus.CONFIRMED) ?? 0;
  const failedChain =
    (chainMap.get(BlockchainStatus.FAILED) ?? 0) +
    (chainMap.get(BlockchainStatus.REVERTED) ?? 0) +
    (chainMap.get(BlockchainStatus.MISMATCH) ?? 0);
  const totalBlockchain = Array.from(chainMap.values()).reduce((a, b) => a + b, 0);

  return {
    window: windowKey,
    fromDate: fromDate?.toISOString() ?? null,
    toDate: toDate?.toISOString() ?? null,
    scopedToSelf: !isPrivilegedAll,
    anonymizedAggregate: viewer.role === RoleName.RESEARCHER && !viewer.scopeToSelf,
    metrics: {
      ...(userMetrics
        ? {
            totalUsers: userMetrics[0],
            activeUsers: userMetrics[1],
            suspendedUsers: userMetrics[2],
          }
        : {}),
      totalUploads,
      totalAnalyses,
      completedAnalyses,
      processingAnalyses,
      pendingAnalyses,
      failedAnalyses,
      imageAnalysisCount:
        analysesByModality.find((m) => m.modality === MediaModality.IMAGE)?._count._all ?? 0,
      videoAnalysisCount:
        analysesByModality.find((m) => m.modality === MediaModality.VIDEO)?._count._all ?? 0,
      audioAnalysisCount:
        analysesByModality.find((m) => m.modality === MediaModality.AUDIO)?._count._all ?? 0,
      realClassifications: realCount,
      fakeClassifications: fakeCount,
      uncertainClassifications: uncertainCount,
      unsupportedClassifications: unsupportedCount,
      uncertaintyRate:
        completedAnalyses > 0 ? Number((uncertainCount / completedAnalyses).toFixed(4)) : 0,
      verificationsCount,
      blockchainRegistrations: totalBlockchain,
      verifiedFingerprints: confirmedChain,
      failedBlockchainTransactions: failedChain,
      generatedReports: reportsCount,
      totalReportDownloads: reportDownloadsAgg._sum.downloadCount ?? 0,
      notificationsTotal,
      emailsSent: emailMap.get("SENT") ?? 0,
      emailsQueued: emailMap.get("QUEUED") ?? 0,
      emailsFailed: emailMap.get("FAILED") ?? 0,
      emailsSkippedByPref: emailMap.get("SKIPPED_PREF") ?? 0,
    },
    breakdowns: {
      byStatus: analysesByStatus.map((x) => ({ status: x.status, count: x._count._all })),
      byModality: analysesByModality.map((m) => ({
        modality: m.modality,
        count: m._count._all,
        avgProcessingTimeMs: m._avg.processingTimeMs ? Math.round(m._avg.processingTimeMs) : null,
        avgConfidence: m._avg.confidence ? Number(m._avg.confidence.toFixed(4)) : null,
      })),
      byPrediction: analysesByPrediction.map((p) => ({
        prediction: p.prediction ?? "PENDING",
        count: p._count._all,
      })),
      blockchainByStatus: blockchainByStatus.map((b) => ({ status: b.status, count: b._count._all })),
      reportsByStatus: reportsByStatus.map((r) => ({ status: r.status, count: r._count._all })),
      notificationsByDelivery: notificationsByEmailStatus.map((n) => ({
        emailStatus: n.emailStatus ?? "NOT_APPLICABLE",
        count: n._count._all,
      })),
      notificationsByCategory: notificationsByCategory.map((c) => ({
        category: c.category,
        count: c._count._all,
      })),
    },
    accuracyDisclaimer:
      "Production metrics report classification distribution and model uncertainty rate only. True model accuracy requires labeled ground-truth benchmarks, viewable under documented AIModel benchmarks.",
  };
}

export async function getTimeSeriesTrends(
  viewer: AnalyticsViewer,
  filters: AnalyticsFilterInput = {}
) {
  const { windowKey, fromDate, toDate } = resolveDateBounds(filters);
  const bucketUnit = windowKey === "24h" ? "hour" : "day";
  const effectiveFrom = fromDate ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const effectiveTo = toDate ?? new Date();

  const isPrivilegedAll =
    !viewer.scopeToSelf &&
    (viewer.role === RoleName.ADMIN ||
      viewer.role === RoleName.INVESTIGATOR ||
      viewer.role === RoleName.RESEARCHER);

  const userFilterSql = isPrivilegedAll
    ? Prisma.sql`TRUE`
    : Prisma.sql`"userId" = ${viewer.id}`;

  const modalitySql =
    filters.modality && ["IMAGE", "VIDEO", "AUDIO"].includes(filters.modality.toUpperCase())
      ? Prisma.sql`"modality"::text = ${filters.modality.toUpperCase()}`
      : Prisma.sql`TRUE`;

  const [analysisRows, chainRows, reportRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        bucket: Date;
        total: bigint;
        real_count: bigint;
        fake_count: bigint;
        uncertain_count: bigint;
        failed_count: bigint;
      }>
    >(Prisma.sql`
      SELECT
        DATE_TRUNC(${bucketUnit}, "createdAt") AS bucket,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE "prediction" = 'REAL') AS real_count,
        COUNT(*) FILTER (WHERE "prediction" = 'FAKE') AS fake_count,
        COUNT(*) FILTER (WHERE "prediction" = 'UNCERTAIN') AS uncertain_count,
        COUNT(*) FILTER (WHERE "status" = 'FAILED') AS failed_count
      FROM "Analysis"
      WHERE "createdAt" >= ${effectiveFrom} AND "createdAt" <= ${effectiveTo}
        AND ${userFilterSql}
        AND ${modalitySql}
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    prisma.$queryRaw<Array<{ bucket: Date; confirmed: bigint; failed: bigint }>>(Prisma.sql`
      SELECT
        DATE_TRUNC(${bucketUnit}, "createdAt") AS bucket,
        COUNT(*) FILTER (WHERE "status" = 'CONFIRMED') AS confirmed,
        COUNT(*) FILTER (WHERE "status" IN ('FAILED', 'REVERTED', 'MISMATCH')) AS failed
      FROM "BlockchainRecord"
      WHERE "createdAt" >= ${effectiveFrom} AND "createdAt" <= ${effectiveTo}
        AND ${userFilterSql}
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    prisma.$queryRaw<Array<{ bucket: Date; total: bigint }>>(Prisma.sql`
      SELECT
        DATE_TRUNC(${bucketUnit}, "createdAt") AS bucket,
        COUNT(*) AS total
      FROM "Report"
      WHERE "createdAt" >= ${effectiveFrom} AND "createdAt" <= ${effectiveTo}
        AND ${userFilterSql}
      GROUP BY 1
      ORDER BY 1 ASC
    `),
  ]);

  const merged = new Map<
    string,
    {
      bucket: string;
      label: string;
      analyses: number;
      real: number;
      fake: number;
      uncertain: number;
      failed: number;
      blockchainConfirmed: number;
      blockchainFailed: number;
      reportsGenerated: number;
    }
  >();

  const ensureBucket = (d: Date) => {
    const iso = new Date(d).toISOString();
    const label = bucketUnit === "hour" ? iso.slice(5, 16).replace("T", " ") : iso.slice(0, 10);
    let item = merged.get(iso);
    if (!item) {
      item = {
        bucket: iso,
        label,
        analyses: 0,
        real: 0,
        fake: 0,
        uncertain: 0,
        failed: 0,
        blockchainConfirmed: 0,
        blockchainFailed: 0,
        reportsGenerated: 0,
      };
      merged.set(iso, item);
    }
    return item;
  };

  for (const r of analysisRows) {
    const item = ensureBucket(r.bucket);
    item.analyses = Number(r.total);
    item.real = Number(r.real_count);
    item.fake = Number(r.fake_count);
    item.uncertain = Number(r.uncertain_count);
    item.failed = Number(r.failed_count);
  }
  for (const c of chainRows) {
    const item = ensureBucket(c.bucket);
    item.blockchainConfirmed = Number(c.confirmed);
    item.blockchainFailed = Number(c.failed);
  }
  for (const rep of reportRows) {
    const item = ensureBucket(rep.bucket);
    item.reportsGenerated = Number(rep.total);
  }

  return {
    window: windowKey,
    bucketUnit,
    series: Array.from(merged.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
  };
}
