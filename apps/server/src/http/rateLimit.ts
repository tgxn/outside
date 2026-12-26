import type { Request, RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Config } from "../config";
import { AppError } from "../lib/errors";

/** Routes anyone can call without signing in. Each login costs an argon2 verification. */
export const OPEN_ROUTES = ["/auth/login", "/auth/device-login", "/auth/setup", "/devices/pair"];

/**
 * The address to count a client by. With `TRUST_PROXY` set to the proxies (or a hop count), Express's
 * `req.ip` already walks back past them to the client. With `true` it trusts every hop, so `req.ip` is
 * the leftmost X-Forwarded-For entry, which the client writes itself; there the rightmost entry, the one
 * our own proxy added, is used instead.
 */
export function clientAddress(req: Request): string {
  const ip = req.app.get("trust proxy") === true ? (req.ips.at(-1) ?? req.ip) : req.ip;
  return ip ?? req.socket.remoteAddress ?? "unknown";
}

/** The client as a counter key: its address, or its network for IPv6 (one client has many addresses there). */
export const clientKey = (req: Request): string => ipKeyGenerator(clientAddress(req));

/**
 * Attempts per minute per client on the open routes (`AUTH_RATE_LIMIT`; 0 turns it off), on top of the
 * per-username slowdown of failed logins (docs/05-auth-and-permissions.md#threat-notes). One budget is
 * shared by all of them.
 */
export function openRouteLimiter(config: Config): RequestHandler {
  if (config.authRateLimit === 0) return (_req, _res, next) => next();
  return rateLimit({
    windowMs: 60_000,
    limit: config.authRateLimit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: clientKey,
    // clientAddress picks the trustworthy address itself, so the library's proxy checks don't apply.
    validate: { trustProxy: false, xForwardedForHeader: false },
    handler: (_req, _res, next) =>
      next(new AppError(429, "rate_limited", "Too many attempts. Wait a minute and try again.")),
  });
}
