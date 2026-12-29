import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { API_PREFIX } from "@outside/shared";
import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import { pinoHttp } from "pino-http";
import type { AppContext } from "../context";
import { notFound } from "../lib/errors";
import { authRoutes } from "../modules/auth/routes";
import { healthRoutes } from "../modules/health/routes";
import { importRoutes } from "../modules/imports/routes";
import { collectionRoutes } from "../modules/places/collections";
import { featureRoutes } from "../modules/places/features";
import { noteRoutes } from "../modules/places/notes";
import { placesRoutes } from "../modules/places/routes";
import { rangeRoutes } from "../modules/ranges/routes";
import { deviceRoutes } from "../modules/devices/routes";
import { ingestRoutes } from "../modules/ingest/routes";
import { liveRoutes } from "../modules/live/routes";
import { processingRoutes } from "../modules/processing/routes";
import { queryRoutes } from "../modules/query/routes";
import { syncRoutes } from "../modules/sync/routes";
import { systemRoutes } from "../modules/system/routes";
import { trackRoutes } from "../modules/tracks/routes";
import { userRoutes } from "../modules/users/routes";
import { csrfGuard, resolveAuth } from "./auth";
import { errorHandler } from "./errors";
import { OPEN_ROUTES, openRouteLimiter } from "./rateLimit";
import "./types";

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", ctx.config.trustProxy);

  app.use(
    pinoHttp({
      logger: ctx.log,
      genReqId: (req, res) => {
        const id = (req.headers["x-request-id"] as string | undefined) ?? randomUUID();
        res.setHeader("X-Request-Id", id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === `${API_PREFIX}/health` },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? "error" : "info"),
    }),
  );

  const api = express.Router();
  api.use(cookieParser());
  // Parsing JSON blocks the whole process, so strangers get little of it: the routes that need no sign-in
  // are limited per client and take small bodies, and any other body is read only once the caller is known
  // (without that it stays unread, and the route's guard answers 401). Our clients never compress, and a few
  // compressed bytes can hold megabytes of JSON, so `inflate` is off.
  api.post(OPEN_ROUTES, openRouteLimiter(ctx.config), express.json({ limit: "16kb", inflate: false }));
  api.use(resolveAuth(ctx));
  api.use(csrfGuard);
  const signedInBody = express.json({ limit: "5mb", inflate: false });
  api.use((req, res, next) => (req.auth ? signedInBody(req, res, next) : next()));
  api.use(systemRoutes(ctx));
  api.use(authRoutes(ctx));
  api.use(userRoutes(ctx));
  api.use(trackRoutes(ctx));
  api.use(processingRoutes(ctx));
  api.use(deviceRoutes(ctx));
  api.use(ingestRoutes(ctx));
  api.use(queryRoutes(ctx));
  api.use(healthRoutes(ctx));
  api.use(liveRoutes(ctx));
  api.use(syncRoutes(ctx));
  api.use(importRoutes(ctx));
  api.use(collectionRoutes(ctx));
  api.use(placesRoutes(ctx));
  api.use(noteRoutes(ctx));
  api.use(featureRoutes(ctx));
  api.use(rangeRoutes(ctx));
  api.use((_req, _res, next) => next(notFound("Endpoint")));
  app.use(API_PREFIX, api);

  // Production: serve the built web app with an SPA fallback.
  const webDist = ctx.config.webDist;
  if (webDist && existsSync(path.join(webDist, "index.html"))) {
    app.use(express.static(webDist, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      // Only client routes fall back to index.html; a missing asset (e.g. an old chunk after a
      // redeploy) must 404 rather than return HTML.
      if (req.method !== "GET" || req.path.startsWith("/api/") || path.extname(req.path)) return next();
      res.sendFile(path.join(webDist, "index.html"));
    });
  }

  app.use(errorHandler);
  return app;
}
