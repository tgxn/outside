import { isValidTimeZone, ROLES, type UserDirectoryEntry } from "@outside/shared";
import { and, asc, count, eq, isNull, ne } from "drizzle-orm";
import { Router } from "express";
import type { AppContext } from "../../context";
import { users } from "../../db/schema";
import { requireAdmin, requireSession, userOf } from "../../http/auth";
import { bodyOf, idParam, optBool, optEnum, optNullableStr, optStr, str } from "../../lib/body";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { assertPasswordPolicy, hashPassword } from "../../lib/passwords";
import { createUser, destroyAllSessions, toUserDto } from "../auth/service";
import { requestOwnerRuns } from "../processing/service";

export function userRoutes(ctx: AppContext): Router {
  const r = Router();

  // Who can I share a track with? Active users other than me, names only (any signed-in user).
  r.get("/users/directory", requireSession, async (req, res) => {
    const me = userOf(req);
    const rows = await ctx.db
      .select({ id: users.id, username: users.username, displayName: users.displayName })
      .from(users)
      .where(and(isNull(users.disabledAt), ne(users.id, me.id)))
      .orderBy(asc(users.username));
    const items: UserDirectoryEntry[] = rows;
    res.json({ items });
  });

  r.get("/users", requireAdmin, async (_req, res) => {
    const rows = await ctx.db.select().from(users).orderBy(asc(users.createdAt));
    res.json({ items: rows.map(toUserDto) });
  });

  r.post("/users", requireAdmin, async (req, res) => {
    const b = bodyOf(req);
    const role = optEnum(b, "role", ROLES) ?? "user";
    const user = await createUser(ctx, {
      username: str(b, "username"),
      password: str(b, "password", { max: 512 }),
      displayName: optStr(b, "displayName", { max: 100 }) ?? null,
      timezone: optStr(b, "timezone", { max: 64 }),
      role,
      canUpload: optBool(b, "canUpload") ?? role === "admin",
    });
    res.status(201).json(toUserDto(user));
  });

  r.patch("/users/:id", requireAdmin, async (req, res) => {
    const id = idParam(req, "id", "User");
    const me = userOf(req);
    const b = bodyOf(req);
    const role = optEnum(b, "role", ROLES);
    const disabled = optBool(b, "disabled");
    const timezone = optStr(b, "timezone", { max: 64 });
    if (timezone && !isValidTimeZone(timezone)) throw badRequest(`Unknown timezone: ${timezone}`);

    // Never lock out the last active admin.
    if ((role === "user" || disabled === true) && id === me.id) {
      const [others] = await ctx.db
        .select({ n: count() })
        .from(users)
        .where(and(eq(users.role, "admin"), isNull(users.disabledAt), ne(users.id, id)));
      if (!others || others.n === 0) throw conflict("Cannot demote or disable the last admin");
    }
    const [before] = timezone
      ? await ctx.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, id))
      : [];

    const [row] = await ctx.db
      .update(users)
      .set({
        displayName: optNullableStr(b, "displayName", { max: 100 }),
        role,
        canUpload: optBool(b, "canUpload"),
        timezone,
        disabledAt: disabled === undefined ? undefined : disabled ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, id))
      .returning();
    if (!row) throw notFound("User");
    if (disabled) await destroyAllSessions(ctx, id);
    // Their days now start at a different hour: rebuild the day summaries.
    if (before && before.timezone !== row.timezone) await requestOwnerRuns(ctx, id);
    res.json(toUserDto(row));
  });

  r.post("/users/:id/reset-password", requireAdmin, async (req, res) => {
    const id = idParam(req, "id", "User");
    const password = str(bodyOf(req), "password", { max: 512 });
    assertPasswordPolicy(password);
    const [row] = await ctx.db
      .update(users)
      .set({ passwordHash: await hashPassword(password), updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning({ id: users.id });
    if (!row) throw notFound("User");
    await destroyAllSessions(ctx, id);
    res.status(204).end();
  });

  return r;
}
