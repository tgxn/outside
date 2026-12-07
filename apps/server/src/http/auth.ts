import { CLIENT_HEADER, DEVICE_TOKEN_PREFIX, SESSION_COOKIE } from "@outside/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppContext } from "../context";
import type { DeviceRow, UserRow } from "../db/schema";
import { forbidden, unauthorized } from "../lib/errors";
import { findDeviceByToken, getSession, touchDevice } from "../modules/auth/service";
import type { AuthInfo } from "./types";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function bearerToken(req: Request): string | undefined {
  const h = req.headers.authorization;
  if (!h) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m?.[1];
}

/**
 * Resolves the caller from a session cookie, a Bearer session token or a Bearer device token.
 * Never rejects by itself: a bad credential is stored on req.authError so public endpoints
 * (e.g. /health used as a reachability probe) keep working; guards rethrow it.
 */
export function resolveAuth(ctx: AppContext): RequestHandler {
  return async (req, _res, next) => {
    const bearer = bearerToken(req);
    const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    const token = bearer ?? cookie;
    if (!token) return next();

    if (token.startsWith(DEVICE_TOKEN_PREFIX)) {
      const found = await findDeviceByToken(ctx, token);
      if (!found) {
        req.authError = unauthorized("Invalid or revoked device token");
      } else if (found.user.disabledAt) {
        req.authError = forbidden("User is disabled");
      } else {
        req.auth = { kind: "device", user: found.user, device: found.device };
        await touchDevice(ctx, found.device.id);
      }
      return next();
    }

    const session = await getSession(ctx, token);
    if (!session) {
      req.authError = unauthorized("Session expired");
    } else if (session.user.disabledAt) {
      req.authError = forbidden("User is disabled");
    } else {
      req.auth = { kind: "session", user: session.user, tokenHash: session.tokenHash };
    }
    next();
  };
}

/** CSRF guard: cookie-authenticated writes must carry X-Outside-Client (a cross-site form can't). */
export const csrfGuard: RequestHandler = (req, _res, next) => {
  const hasCookie = Boolean((req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE]);
  if (hasCookie && !bearerToken(req) && !SAFE_METHODS.has(req.method) && !req.get(CLIENT_HEADER)) {
    return next(forbidden(`Missing ${CLIENT_HEADER} header`));
  }
  next();
};

export const canUpload = (u: UserRow): boolean => u.role === "admin" || u.canUpload;

function guard(check: (a: AuthInfo) => Error | null): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(req.authError ?? unauthorized());
    next(check(req.auth) ?? undefined);
  };
}

export const requireUser = guard(() => null);
export const requireSession = guard((a) => (a.kind === "session" ? null : forbidden("Requires a user session")));
export const requireDevice = guard((a) => (a.kind === "device" ? null : forbidden("Requires a device token")));
export const requireAdmin = guard((a) =>
  a.kind === "session" && a.user.role === "admin" ? null : forbidden("Requires an admin session"),
);
export const requireUploader = guard((a) => (canUpload(a.user) ? null : forbidden("Upload permission required")));

/** The authenticated user (call after a guard). */
export function userOf(req: Request): UserRow {
  if (!req.auth) throw unauthorized();
  return req.auth.user;
}

export function deviceOf(req: Request): DeviceRow {
  if (req.auth?.kind !== "device") throw forbidden("Requires a device token");
  return req.auth.device;
}
