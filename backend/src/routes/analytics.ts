import { Router, Request, Response, NextFunction } from "express";
import { requireAuth } from "../middleware/auth";
import {
  AnalyticsFilterInput,
  getScopedAnalyticsOverview,
  getTimeSeriesTrends,
} from "../services/analyticsService";

export const analyticsRouter = Router();

function extractFilters(query: Request["query"]): AnalyticsFilterInput {
  return {
    window: query.window ? String(query.window) : undefined,
    from: query.from ? String(query.from) : undefined,
    to: query.to ? String(query.to) : undefined,
    modality: query.modality ? String(query.modality) : undefined,
    status: query.status ? String(query.status) : undefined,
    prediction: query.prediction ? String(query.prediction) : undefined,
    blockchainStatus: query.blockchainStatus ? String(query.blockchainStatus) : undefined,
    role: query.role ? String(query.role) : undefined,
  };
}

analyticsRouter.get("/overview", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scopeToSelf = req.query.scope === "self";
    const data = await getScopedAnalyticsOverview(
      { id: req.user!.id, role: req.user!.role, scopeToSelf },
      extractFilters(req.query)
    );
    res.json(data);
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/trends", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scopeToSelf = req.query.scope === "self";
    const data = await getTimeSeriesTrends(
      { id: req.user!.id, role: req.user!.role, scopeToSelf },
      extractFilters(req.query)
    );
    res.json(data);
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/modalities", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scopeToSelf = req.query.scope === "self";
    const data = await getScopedAnalyticsOverview(
      { id: req.user!.id, role: req.user!.role, scopeToSelf },
      extractFilters(req.query)
    );
    res.json({
      window: data.window,
      byModality: data.breakdowns.byModality,
      byPrediction: data.breakdowns.byPrediction,
      accuracyDisclaimer: data.accuracyDisclaimer,
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/blockchain", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scopeToSelf = req.query.scope === "self";
    const data = await getScopedAnalyticsOverview(
      { id: req.user!.id, role: req.user!.role, scopeToSelf },
      extractFilters(req.query)
    );
    res.json({
      window: data.window,
      blockchainByStatus: data.breakdowns.blockchainByStatus,
      total: data.metrics.blockchainRegistrations,
      confirmed: data.metrics.verifiedFingerprints,
      failed: data.metrics.failedBlockchainTransactions,
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/reports", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scopeToSelf = req.query.scope === "self";
    const data = await getScopedAnalyticsOverview(
      { id: req.user!.id, role: req.user!.role, scopeToSelf },
      extractFilters(req.query)
    );
    res.json({
      window: data.window,
      generatedReports: data.metrics.generatedReports,
      totalDownloads: data.metrics.totalReportDownloads,
      reportsByStatus: data.breakdowns.reportsByStatus,
    });
  } catch (err) {
    next(err);
  }
});
