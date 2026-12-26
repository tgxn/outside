import {
  type CreateDeviceResult,
  type DeviceConfig,
  type DeviceConfigResponse,
  type DeviceStatus,
  withConfigDefaults,
} from "@outside/shared";
import { asc, eq, sql } from "drizzle-orm";
import { type Request, Router } from "express";
import type { AppContext } from "../../context";
import { devices, users, type UserRow } from "../../db/schema";
import { canUpload, deviceOf, requireDevice, requireSession, requireUploader, userOf } from "../../http/auth";
import { bodyOf, idParam, optStr, optUuidField, queryStr, str } from "../../lib/body";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { isUuid } from "../../lib/ids";
import { renameDeviceAndTrack, toTrackDto } from "../tracks/service";
import {
  consumePairingCode,
  createDeviceWithTrack,
  createPairingCode,
  issueDeviceToken,
  pairResult,
  toDeviceDto,
} from "./service";

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

// Lifecycle: POST /devices (device + its track, state "pending") → POST /devices/pair with the code
// ("active") → re-pair any time via POST /devices/:id/pairing-code → revoke (token withdrawn) /
// delete (device gone, track and data kept). Devices are private to their user; sharing is per track.
export function deviceRoutes(ctx: AppContext): Router {
  const r = Router();

  async function userById(id: string): Promise<UserRow> {
    const [u] = await ctx.db.select().from(users).where(eq(users.id, id));
    if (!u) throw notFound("User");
    return u;
  }

  /** Load a device the session user may manage (own, or any for admins). */
  async function manageable(req: Request) {
    const user = userOf(req);
    const id = idParam(req, "id", "Device");
    const [d] = await ctx.db.select().from(devices).where(eq(devices.id, id));
    if (!d || (d.userId !== user.id && user.role !== "admin")) throw notFound("Device");
    return d;
  }

  r.get("/devices", requireSession, async (req, res) => {
    const user = userOf(req);
    let userId = user.id;
    const requested = queryStr(req, "userId");
    if (requested && requested !== user.id) {
      if (user.role !== "admin") throw forbidden();
      if (!isUuid(requested)) throw notFound("User");
      userId = requested;
    }
    const rows = await ctx.db.select().from(devices).where(eq(devices.userId, userId)).orderBy(asc(devices.createdAt));
    res.json({ items: rows.map(toDeviceDto) });
  });

  // Create a device; its track is created with it and named after it.
  r.post("/devices", requireSession, requireUploader, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    let owner = user;
    const requested = optUuidField(b, "userId");
    if (requested && requested !== user.id) {
      if (user.role !== "admin") throw forbidden("Only admins can create devices for other users");
      owner = await userById(requested);
      if (!canUpload(owner)) throw badRequest(`${owner.username} doesn't have upload permission`);
    }
    const { device, track } = await createDeviceWithTrack(ctx, {
      userId: owner.id,
      name: str(b, "name", { min: 1, max: 100 }),
    });
    const body: CreateDeviceResult = {
      device: toDeviceDto(device),
      track: toTrackDto(track, owner.id === user.id ? "owner" : "read", device.id),
      pairing: await createPairingCode(ctx, device.id),
    };
    res.status(201).json(body);
  });

  // New one-time code: first pairing, or re-pairing (new phone / reinstall / after revoke).
  r.post("/devices/:id/pairing-code", requireSession, async (req, res) => {
    const d = await manageable(req);
    if (!canUpload(await userById(d.userId))) throw forbidden("The device owner doesn't have upload permission");
    res.status(201).json(await createPairingCode(ctx, d.id));
  });

  // The phone redeems the code (no auth: the single-use code is the credential).
  r.post("/devices/pair", async (req, res) => {
    const b = bodyOf(req);
    const deviceId = await consumePairingCode(ctx, str(b, "code", { max: 16 }));
    if (!deviceId) throw notFound("Pairing code (invalid or expired)");
    const [d] = await ctx.db.select().from(devices).where(eq(devices.id, deviceId));
    if (!d) throw notFound("Device");
    const owner = await userById(d.userId);
    if (owner.disabledAt) throw forbidden("User is disabled");

    const { device, token } = await issueDeviceToken(ctx, d.id, {
      platform: optStr(b, "platform", { max: 32 }),
      appVersion: optStr(b, "appVersion", { max: 32 }),
    });
    res.status(201).json(pairResult(device, token));
  });

  r.patch("/devices/:id", requireSession, async (req, res) => {
    const d = await manageable(req);
    const b = bodyOf(req);
    const name = optStr(b, "name", { min: 1, max: 100 });
    let config: DeviceConfig | undefined;
    if (b.config !== undefined) {
      if (!isObject(b.config)) throw badRequest("config must be an object");
      config = { ...d.config, ...(b.config as Partial<DeviceConfig>) };
    }
    const row = await ctx.db.transaction(async (tx) => {
      if (name !== undefined) await renameDeviceAndTrack(tx, d.trackId, name); // device + track share a name
      if (config) {
        await tx
          .update(devices)
          .set({ config, configRev: sql`${devices.configRev} + 1` })
          .where(eq(devices.id, d.id));
      }
      const [updated] = await tx.select().from(devices).where(eq(devices.id, d.id));
      return updated!;
    });
    res.json(toDeviceDto(row));
  });

  // Withdraw the token. The device and its track stay; re-pair to use it again.
  r.post("/devices/:id/revoke", requireSession, async (req, res) => {
    const d = await manageable(req);
    const [row] = await ctx.db
      .update(devices)
      .set({ tokenHash: null, revokedAt: d.revokedAt ?? new Date() })
      .where(eq(devices.id, d.id))
      .returning();
    res.json(toDeviceDto(row!));
  });

  // Delete the device. Its track and all recorded data are kept (delete the track separately).
  r.delete("/devices/:id", requireSession, async (req, res) => {
    const d = await manageable(req);
    await ctx.db.delete(devices).where(eq(devices.id, d.id));
    res.status(204).end();
  });

  // ---- endpoints used by the phone itself ----

  r.get("/device/config", requireDevice, (req, res) => {
    const d = deviceOf(req);
    const body: DeviceConfigResponse = {
      trackId: d.trackId,
      config: withConfigDefaults(d.config),
      configRev: d.configRev,
      serverTime: Date.now(),
    };
    res.json(body);
  });

  // The phone saves changes made in its own Settings (mode, upload policy). Bumps configRev so other
  // copies (web editor, other sessions) can tell it changed.
  r.patch("/device/config", requireDevice, async (req, res) => {
    const d = deviceOf(req);
    const b = bodyOf(req);
    if (!isObject(b.config)) throw badRequest("config must be an object");
    const config = { ...d.config, ...(b.config as Partial<DeviceConfig>) };
    const [row] = await ctx.db
      .update(devices)
      .set({ config, configRev: sql`${devices.configRev} + 1` })
      .where(eq(devices.id, d.id))
      .returning();
    const body: DeviceConfigResponse = {
      trackId: row!.trackId,
      config: withConfigDefaults(row!.config),
      configRev: row!.configRev,
      serverTime: Date.now(),
    };
    res.json(body);
  });

  r.post("/device/heartbeat", requireDevice, async (req, res) => {
    const d = deviceOf(req);
    const b = bodyOf(req);
    const status: DeviceStatus = {};
    if (typeof b.battery === "number") status.battery = b.battery;
    if (isObject(b.queue)) status.queue = b.queue as DeviceStatus["queue"];
    if (isObject(b.permissions)) status.permissions = b.permissions as Record<string, boolean>;
    if (typeof b.mode === "string") status.mode = b.mode as DeviceStatus["mode"];
    if (typeof b.appVersion === "string") status.appVersion = b.appVersion.slice(0, 32);
    await ctx.db.update(devices).set({ lastStatus: status, lastSeenAt: new Date() }).where(eq(devices.id, d.id));
    res.status(204).end();
  });

  return r;
}
