import {
  DEFAULT_DEVICE_CONFIG,
  DEVICE_TOKEN_PREFIX,
  type Device,
  type DeviceState,
  type PairingCode,
  type PairResult,
} from "@outside/shared";
import { eq } from "drizzle-orm";
import type { AppContext } from "../../context";
import { addTrackToPersonalMap } from "../maps/service";
import { devices, type DeviceRow, type TrackRow } from "../../db/schema";
import { notFound } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { pairingCode, randomToken, sha256 } from "../../lib/tokens";
import { keys } from "../../redis";
import { insertTrack } from "../tracks/service";

const PAIRING_TTL_S = 10 * 60;

interface PairingRecord {
  deviceId: string;
}

export function deviceState(d: DeviceRow): DeviceState {
  if (d.revokedAt) return "revoked";
  return d.tokenHash ? "active" : "pending";
}

export function toDeviceDto(d: DeviceRow): Device {
  return {
    id: d.id,
    userId: d.userId,
    name: d.name,
    platform: d.platform,
    trackId: d.trackId,
    state: deviceState(d),
    config: d.config,
    configRev: d.configRev,
    pairedAt: d.pairedAt?.getTime() ?? null,
    lastSeenAt: d.lastSeenAt?.getTime() ?? null,
    lastStatus: d.lastStatus,
    createdAt: d.createdAt.getTime(),
    revokedAt: d.revokedAt?.getTime() ?? null,
  };
}

/**
 * A device owns exactly one track: create both together. The device starts "pending" (no token)
 * until a phone redeems a pairing code.
 */
export async function createDeviceWithTrack(
  ctx: AppContext,
  input: { userId: string; name: string; platform?: string | null },
): Promise<{ device: DeviceRow; track: TrackRow }> {
  const created = await ctx.db.transaction(async (tx) => {
    const track = await insertTrack(tx, input.userId, { name: input.name, sourceType: "phone" });
    const [device] = await tx
      .insert(devices)
      .values({
        id: newId(),
        userId: input.userId,
        trackId: track.id,
        name: input.name,
        platform: input.platform ?? null,
        config: DEFAULT_DEVICE_CONFIG,
      })
      .returning();
    return { device: device!, track };
  });
  // A new phone shows up on its owner's personal map.
  await addTrackToPersonalMap(ctx, input.userId, created.track.id);
  return created;
}

/** One-time code that pairs a phone to this device (first pairing or re-pairing). */
export async function createPairingCode(ctx: AppContext, deviceId: string): Promise<PairingCode> {
  const code = pairingCode();
  const rec: PairingRecord = { deviceId };
  await ctx.redis.set(keys.pairing(code), JSON.stringify(rec), "EX", PAIRING_TTL_S);
  const qs = new URLSearchParams({ server: ctx.config.publicUrl, code });
  if (ctx.config.tlsPinSha256) qs.set("pin", ctx.config.tlsPinSha256);
  return { code, qrUri: `outside://pair?${qs}`, expiresAt: Date.now() + PAIRING_TTL_S * 1000 };
}

/** Consume a pairing code; returns the device id or null if invalid/expired. Single use. */
export async function consumePairingCode(ctx: AppContext, code: string): Promise<string | null> {
  const raw = await ctx.redis.getdel(keys.pairing(code.trim().toUpperCase()));
  return raw ? (JSON.parse(raw) as PairingRecord).deviceId : null;
}

/**
 * Issue a fresh token for the device. Any previous token stops working, and a revoked device becomes
 * active again. The device keeps its track, so a reinstalled or replacement phone continues the
 * same history.
 */
export async function issueDeviceToken(
  ctx: AppContext,
  deviceId: string,
  info: { platform?: string; appVersion?: string },
): Promise<{ device: DeviceRow; token: string }> {
  const token = randomToken(DEVICE_TOKEN_PREFIX);
  const [device] = await ctx.db
    .update(devices)
    .set({
      tokenHash: sha256(token),
      pairedAt: new Date(),
      revokedAt: null,
      platform: info.platform,
      lastStatus: info.appVersion ? { appVersion: info.appVersion } : undefined,
    })
    .where(eq(devices.id, deviceId))
    .returning();
  if (!device) throw notFound("Device");
  return { device, token };
}

export function pairResult(d: DeviceRow, token: string): PairResult {
  return { deviceId: d.id, token, trackId: d.trackId, config: d.config, configRev: d.configRev };
}
