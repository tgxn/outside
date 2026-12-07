import type { Health } from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser } from "../../http/auth";

export function systemRoutes(ctx: AppContext): Router {
  const r = Router();

  // Public: uptime checks and the phone's reachability probe.
  r.get("/health", async (_req, res) => {
    const [db, redis] = await Promise.all([
      ctx.pool.query("select 1").then(
        () => true,
        () => false,
      ),
      ctx.redis.ping().then(
        (p) => p === "PONG",
        () => false,
      ),
    ]);
    const body: Health = {
      ok: db && redis,
      db,
      redis,
      version: ctx.config.version,
      uptimeS: Math.round((Date.now() - ctx.startedAt) / 1000),
    };
    res.status(body.ok ? 200 : 503).json(body);
  });

  r.get("/map-config", requireUser, (_req, res) => {
    res.json(ctx.config.map);
  });

  return r;
}
