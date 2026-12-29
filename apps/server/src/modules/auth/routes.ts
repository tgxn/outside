import { type MeResponse, SESSION_COOKIE, type SetupStatus } from "@outside/shared";
import { and, eq, isNull } from "drizzle-orm";
import { type Request, type Response, Router } from "express";
import type { AppContext } from "../../context";
import { devices, trackAccess, tracks, type UserRow, users } from "../../db/schema";
import { canUpload, requireSession, requireUser, userOf } from "../../http/auth";
import { clientKey } from "../../http/rateLimit";
import { bodyOf, optStr, optUuidField, shareFieldsIn, str } from "../../lib/body";
import { conflict, forbidden, notFound, unauthorized } from "../../lib/errors";
import { assertPasswordPolicy, hashPassword, verifyPassword } from "../../lib/passwords";
import { createDeviceWithTrack, issueDeviceToken, pairResult, toDeviceDto } from "../devices/service";
import { checkLogin, countUsers, createSession, createUser, destroySession, toUserDto } from "./service";

export function authRoutes(ctx: AppContext): Router {
  const r = Router();

  const setCookie = (res: Response, token: string) =>
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: ctx.config.publicUrl.startsWith("https://"),
      maxAge: ctx.config.sessionTtlMs,
      path: "/",
    });

  const signIn = (req: Request) => {
    const b = bodyOf(req);
    return checkLogin(ctx, str(b, "username", { max: 64 }), str(b, "password", { max: 512 }), clientKey(req));
  };

  const me = (user: UserRow): MeResponse => ({
    user: toUserDto(user),
    device: null,
    shareFields: user.shareFields,
  });

  r.get("/auth/setup", async (_req, res) => {
    const body: SetupStatus = { needed: (await countUsers(ctx)) === 0 };
    res.json(body);
  });

  // First-run: create the first admin. Only while no users exist.
  r.post("/auth/setup", async (req, res) => {
    if ((await countUsers(ctx)) > 0) throw conflict("Setup already completed");
    const b = bodyOf(req);
    const user = await createUser(ctx, {
      username: str(b, "username"),
      password: str(b, "password", { max: 512 }),
      displayName: optStr(b, "displayName", { max: 100 }) ?? null,
      timezone: optStr(b, "timezone", { max: 64 }),
      role: "admin",
      canUpload: true,
    });
    setCookie(res, await createSession(ctx, user.id));
    res.status(201).json(me(user));
  });

  r.post("/auth/login", async (req, res) => {
    const user = await signIn(req);
    if (!user) throw unauthorized("Invalid username or password");
    if (user.disabledAt) throw forbidden("User is disabled");
    setCookie(res, await createSession(ctx, user.id));
    res.json(me(user));
  });

  r.post("/auth/logout", async (req, res) => {
    if (req.auth?.kind === "session") await destroySession(ctx, req.auth.tokenHash, req.auth.user.id);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.status(204).end();
  });

  r.get("/auth/me", requireUser, (req, res) => {
    const a = req.auth!;
    const body: MeResponse = {
      user: toUserDto(a.user),
      device: a.kind === "device" ? toDeviceDto(a.device) : null,
      shareFields: a.user.shareFields,
    };
    res.json(body);
  });

  // Your own settings: for now, what your shares show by default. Shares with their own choice keep it.
  r.patch("/auth/me", requireSession, async (req, res) => {
    const shareFields = shareFieldsIn(bodyOf(req), "shareFields");
    const [user] = await ctx.db
      .update(users)
      .set({ shareFields, updatedAt: new Date() })
      .where(eq(users.id, userOf(req).id))
      .returning();
    const following = await ctx.db
      .selectDistinct({ userId: trackAccess.userId })
      .from(trackAccess)
      .innerJoin(tracks, eq(tracks.id, trackAccess.trackId))
      .where(and(eq(tracks.ownerId, user!.id), isNull(trackAccess.fields)));
    await ctx.live.publishAccess(following.map((f) => f.userId));
    res.json(me(user!));
  });

  r.post("/auth/password", requireSession, async (req, res) => {
    const b = bodyOf(req);
    const user = req.auth!.user;
    const current = str(b, "currentPassword", { max: 512 });
    const next = str(b, "newPassword", { max: 512 });
    if (!(await verifyPassword(user.passwordHash, current))) throw forbidden("Current password is incorrect");
    assertPasswordPolicy(next);
    await ctx.db
      .update(users)
      .set({ passwordHash: await hashPassword(next), updatedAt: new Date() })
      .where(eq(users.id, user.id));
    res.status(204).end();
  });

  // Mobile: log in from the app and create a device (docs/05-auth-and-permissions.md#pairing).
  r.post("/auth/device-login", async (req, res) => {
    const b = bodyOf(req);
    const user = await signIn(req);
    if (!user) throw unauthorized("Invalid username or password");
    if (user.disabledAt) throw forbidden("User is disabled");
    if (!canUpload(user)) throw forbidden("Upload permission required to register a device");

    // Re-pair an existing device (same track), or create a new device with its own track.
    let deviceId = optUuidField(b, "deviceId");
    if (deviceId) {
      const [d] = await ctx.db.select({ userId: devices.userId }).from(devices).where(eq(devices.id, deviceId));
      if (!d || d.userId !== user.id) throw notFound("Device");
    } else {
      deviceId = (await createDeviceWithTrack(ctx, { userId: user.id, name: str(b, "name", { min: 1, max: 100 }) }))
        .device.id;
    }
    const { device, token } = await issueDeviceToken(ctx, deviceId, {
      platform: optStr(b, "platform", { max: 32 }),
      appVersion: optStr(b, "appVersion", { max: 32 }),
    });
    res.status(201).json(pairResult(device, token));
  });

  return r;
}
