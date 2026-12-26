import { isValidTimeZone, type User } from "@outside/shared";
import { and, count, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { AppContext } from "../../context";
import { devices, type DeviceRow, users, type UserRow } from "../../db/schema";
import { USERNAME_RE } from "../../lib/body";
import { AppError, badRequest, conflict } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { assertPasswordPolicy, hashPassword, verifyPassword } from "../../lib/passwords";
import { randomToken, sha256 } from "../../lib/tokens";
import { keys } from "../../redis";
import { myPlacesId } from "../places/common";

export function toUserDto(u: UserRow): User {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    canUpload: u.canUpload,
    timezone: u.timezone,
    createdAt: u.createdAt.getTime(),
    disabledAt: u.disabledAt?.getTime() ?? null,
  };
}

// ---------- sessions (Redis) ----------

interface SessionRecord {
  userId: string;
  createdAt: number;
}

export async function createSession(ctx: AppContext, userId: string): Promise<string> {
  const token = randomToken();
  const hash = sha256(token);
  const ttl = ctx.config.sessionTtlMs;
  const rec: SessionRecord = { userId, createdAt: Date.now() };
  await ctx.redis
    .multi()
    .set(keys.session(hash), JSON.stringify(rec), "PX", ttl)
    .sadd(keys.userSessions(userId), hash)
    .pexpire(keys.userSessions(userId), ttl)
    .exec();
  return token;
}

export async function getSession(ctx: AppContext, token: string): Promise<{ user: UserRow; tokenHash: string } | null> {
  const hash = sha256(token);
  const raw = await ctx.redis.get(keys.session(hash));
  if (!raw) return null;
  const rec = JSON.parse(raw) as SessionRecord;
  const [user] = await ctx.db.select().from(users).where(eq(users.id, rec.userId));
  if (!user) {
    await ctx.redis.del(keys.session(hash));
    return null;
  }
  // Sliding expiry.
  await ctx.redis.pexpire(keys.session(hash), ctx.config.sessionTtlMs);
  return { user, tokenHash: hash };
}

export async function destroySession(ctx: AppContext, tokenHash: string, userId: string): Promise<void> {
  await ctx.redis.multi().del(keys.session(tokenHash)).srem(keys.userSessions(userId), tokenHash).exec();
}

/** Log a user out everywhere (password reset, disable), pages that are open on the live stream included. */
export async function destroyAllSessions(ctx: AppContext, userId: string): Promise<void> {
  const hashes = await ctx.redis.smembers(keys.userSessions(userId));
  const multi = ctx.redis.multi();
  for (const h of hashes) multi.del(keys.session(h));
  multi.del(keys.userSessions(userId));
  await multi.exec();
  await ctx.live.publishAccess([userId]);
}

// ---------- device tokens (Postgres) ----------

export async function findDeviceByToken(
  ctx: AppContext,
  token: string,
): Promise<{ device: DeviceRow; user: UserRow } | null> {
  const [row] = await ctx.db
    .select({ device: devices, user: users })
    .from(devices)
    .innerJoin(users, eq(users.id, devices.userId))
    .where(and(eq(devices.tokenHash, sha256(token)), isNull(devices.revokedAt)));
  return row ?? null;
}

/** Update last_seen_at at most every 30 s. */
export async function touchDevice(ctx: AppContext, deviceId: string): Promise<void> {
  await ctx.db
    .update(devices)
    .set({ lastSeenAt: new Date() })
    .where(
      and(
        eq(devices.id, deviceId),
        or(isNull(devices.lastSeenAt), lt(devices.lastSeenAt, sql`now() - interval '30 seconds'`)),
      ),
    );
}

// ---------- users ----------

export async function countUsers(ctx: AppContext): Promise<number> {
  const [r] = await ctx.db.select({ n: count() }).from(users);
  return r?.n ?? 0;
}

export interface NewUser {
  username: string;
  password: string;
  displayName?: string | null;
  role: "admin" | "user";
  canUpload: boolean;
  timezone?: string;
}

export async function createUser(ctx: AppContext, input: NewUser): Promise<UserRow> {
  if (!USERNAME_RE.test(input.username)) {
    throw badRequest("Username must be 3-64 characters: letters, digits, '.', '_' or '-'");
  }
  assertPasswordPolicy(input.password);
  const timezone = input.timezone ?? "UTC";
  if (!isValidTimeZone(timezone)) throw badRequest(`Unknown timezone: ${timezone}`);

  const [existing] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.username, input.username));
  if (existing) throw conflict("Username already taken");

  const [row] = await ctx.db
    .insert(users)
    .values({
      id: newId(),
      username: input.username,
      displayName: input.displayName ?? null,
      passwordHash: await hashPassword(input.password),
      role: input.role,
      canUpload: input.canUpload,
      timezone,
    })
    .returning();
  // Everyone has a "My places" collection from the start (docs/adr/0018-tracks-and-collections.md).
  await myPlacesId(ctx.pool, row!.id);
  return row!;
}

const FAIL_WINDOW_S = 15 * 60;
const FAIL_FREE = 5;
const KNOWN_CLIENT_S = 90 * 24 * 60 * 60;

/**
 * Verify credentials, slowing down guessing at one account (docs/05-auth-and-permissions.md#threat-notes).
 * An attempt counts before it's verified, and past the free ones they go one at a time, each after a delay:
 * sending many at once gains nothing. `client` (clientKey) is the caller's address: one that has signed in to
 * the account before is counted apart, so a stranger guessing can't keep the account's owner out.
 */
export async function checkLogin(
  ctx: AppContext,
  username: string,
  password: string,
  client: string,
): Promise<UserRow | null> {
  // No account can have such a name, and case folding outside ASCII could give one account several counters.
  if (!USERNAME_RE.test(username)) return null;

  const knownKey = keys.authKnown(username, client);
  const known = (await ctx.redis.exists(knownKey)) === 1;
  const who = known ? `${username.toLowerCase()}:${client}` : username.toLowerCase();
  const failKey = keys.authFail(who);
  const counted = await ctx.redis.multi().incr(failKey).expire(failKey, FAIL_WINDOW_S).exec();
  const attempts = Number(counted?.[0]?.[1] ?? 0);
  if (attempts > FAIL_FREE) {
    const delayMs = Math.min(10_000, (attempts - FAIL_FREE) * 1000);
    if ((await ctx.redis.set(keys.authTurn(who), "1", "PX", delayMs, "NX")) !== "OK") {
      throw new AppError(
        429,
        "rate_limited",
        "Too many failed sign-ins for this account. Wait a few seconds and try again.",
      );
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }

  const [user] = await ctx.db.select().from(users).where(eq(users.username, username));
  const ok = await verifyPassword(user?.passwordHash, password);
  if (!ok || !user) return null;
  await ctx.redis.multi().del(failKey).set(knownKey, "1", "EX", KNOWN_CLIENT_S).exec();
  return user;
}
