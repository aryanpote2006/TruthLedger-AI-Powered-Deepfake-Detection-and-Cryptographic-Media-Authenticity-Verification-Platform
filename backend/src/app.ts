import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import swaggerJsdoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { correlationMiddleware } from "./middleware/correlation";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { apiRateLimiter } from "./middleware/rateLimit";
import { adminRouter } from "./routes/admin";
import { analyzeRouter } from "./routes/analyze";
import { authRouter } from "./routes/auth";
import { blockchainRouter } from "./routes/blockchain";
import { casesRouter } from "./routes/cases";
import { miscRouter } from "./routes/health";
import { integrationsRouter } from "./routes/integrations";
import { mediaRouter } from "./routes/media";
import { reportsRouter } from "./routes/reports";
import { researchRouter } from "./routes/research";
import { verificationRouter } from "./routes/verification";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );
  app.use(
    cors({
      origin: [env.appUrl, "http://localhost:5173", "http://127.0.0.1:5173"],
      credentials: true,
    })
  );
  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));
  app.use(correlationMiddleware);
  app.use("/api", apiRateLimiter);

  const openApiSpec = swaggerJsdoc({
    definition: {
      openapi: "3.0.3",
      info: {
        title: "TruthLedger REST API",
        version: "1.0.0",
        description:
          "AI-Powered Deepfake Detection, SHA-256 Cryptography, Digital Forensics, Blockchain Anchoring, and Practical AI Integration API.",
      },
      servers: [{ url: `${env.apiPublicUrl}/api/v1` }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
          },
        },
      },
    },
    apis: [],
  });

  app.get("/api/openapi.json", (_req, res) => {
    res.json(openApiSpec);
  });
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use("/api/v1/auth", authRouter);
  app.use("/api/v1/media", mediaRouter);
  app.use("/api/v1/analyze", analyzeRouter);
  app.use("/api/v1/verification", verificationRouter);
  app.use("/api/v1/blockchain", blockchainRouter);
  app.use("/api/v1/reports", reportsRouter);
  app.use("/api/v1/admin", adminRouter);
  app.use("/api/v1/cases", casesRouter);
  app.use("/api/v1/research", researchRouter);
  app.use("/api/v1", integrationsRouter);
  app.use("/api/v1", miscRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
