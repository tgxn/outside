// Notes on the web: points with a time, in collections like places (docs/adr/0018-tracks-and-collections.md).
// Phones write them through /sync; every write here bumps seq so phones pull it (last write wins).
import type { NoteListResponse, NoteRow } from "@outside/shared";
import { type Request, Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { bodyOf, idParam, optNullableStr, queryInt, queryStr } from "../../lib/body";
import { badRequest, notFound } from "../../lib/errors";
import { isUuid, newId } from "../../lib/ids";
import {
  checkTags,
  coord,
  idList,
  like,
  LIVE_TAG_IDS,
  MAX_BULK,
  myPlacesTagId,
  parseStyle,
  setTags,
  TOUCH,
  TS,
} from "./common";

const NOTE_COLS = `n.id, n.title, n.body, n.ts, n.place_id AS "placeId", n.style,
  n.created_at AS "createdAt", n.updated_at AS "updatedAt",
  ST_Y(n.geom) AS lat, ST_X(n.geom) AS lon, ${LIVE_TAG_IDS("n.tag_ids")} AS "tagIds"`;

type NoteDbRow = Omit<NoteRow, "ts" | "createdAt" | "updatedAt"> & { ts: Date; createdAt: Date; updatedAt: Date };
const toNote = (r: NoteDbRow): NoteRow => ({
  ...r,
  ts: r.ts.getTime(),
  createdAt: r.createdAt.getTime(),
  updatedAt: r.updatedAt.getTime(),
});

function optTs(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw badRequest("ts must be epoch milliseconds");
  return v;
}

export function noteRoutes(ctx: AppContext): Router {
  const r = Router();

  async function getNote(ownerId: string, id: string): Promise<NoteRow> {
    const { rows } = await ctx.pool.query<NoteDbRow>(
      `SELECT ${NOTE_COLS} FROM notes n WHERE n.id = $1 AND n.owner_id = $2 AND n.deleted_at IS NULL`,
      [id, ownerId],
    );
    if (!rows[0]) throw notFound("Note");
    return toNote(rows[0]);
  }

  /** Newest first: search title and text, by collection (or `none`) or folder. */
  r.get("/notes/list", requireUser, async (req: Request, res) => {
    const user = userOf(req);
    const where = ["n.owner_id = $1", "n.deleted_at IS NULL"];
    const params: unknown[] = [user.id];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll("?", `$${params.length}`));
    };
    const q = queryStr(req, "q")?.trim();
    const tag = queryStr(req, "tag");
    const group = queryStr(req, "tagGroup");
    if (q) add("(n.title ILIKE ? OR n.body ILIKE ?)", like(q));
    if (tag === "none")
      where.push("NOT EXISTS (SELECT 1 FROM tags t WHERE t.id = ANY(n.tag_ids) AND t.deleted_at IS NULL)");
    else if (tag) {
      if (!isUuid(tag)) throw badRequest("Invalid collection");
      add("n.tag_ids @> ARRAY[?::uuid]", tag);
    }
    if (group) {
      if (!isUuid(group)) throw badRequest("Invalid folder");
      add("n.tag_ids && ARRAY(SELECT id FROM tags WHERE group_id = ?::uuid AND deleted_at IS NULL)", group);
    }
    const limit = Math.min(Math.max(queryInt(req, "limit") ?? 100, 1), 500);
    const offset = Math.max(queryInt(req, "offset") ?? 0, 0);
    const w = where.join(" AND ");
    const [items, total] = await Promise.all([
      ctx.pool.query<NoteDbRow>(
        `SELECT ${NOTE_COLS} FROM notes n WHERE ${w} ORDER BY n.ts DESC, n.id OFFSET ${offset} LIMIT ${limit}`,
        params,
      ),
      ctx.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM notes n WHERE ${w}`, params),
    ]);
    const body: NoteListResponse = { items: items.rows.map(toNote), total: total.rows[0]!.n };
    res.json(body);
  });

  r.get("/notes/:id", requireUser, async (req, res) => {
    res.json(await getNote(userOf(req).id, idParam(req, "id", "Note")));
  });

  /** A new note goes in the collections it names, or in My places. */
  r.post("/notes", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const title = optNullableStr(b, "title", { max: 200 }) ?? null;
    const body = optNullableStr(b, "body", { max: 50_000 }) ?? null;
    if (!title && !body) throw badRequest("A note needs a title or some text");
    const lat = coord(b, "lat");
    const lon = coord(b, "lon");
    const ts = optTs(b.ts) ?? Date.now();
    let tagIds = idList(b, "tagIds", 100) ?? [];
    await checkTags(ctx, user.id, tagIds);
    if (tagIds.length === 0) tagIds = [await myPlacesTagId(ctx.pool, user.id)];
    const id = newId();
    await ctx.pool.query(
      `INSERT INTO notes (id, owner_id, updated_at, ts, geom, title, body, tag_ids)
       VALUES ($1, $2, now(), ${TS("$3")}, ST_SetSRID(ST_MakePoint($4, $5), 4326), $6, $7, $8::uuid[])`,
      [id, user.id, ts, lon, lat, title, body, tagIds],
    );
    res.status(201).json(await getNote(user.id, id));
  });

  r.patch("/notes/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Note");
    await getNote(user.id, id);
    const b = bodyOf(req);
    const sets: string[] = [];
    const params: unknown[] = [id, user.id];
    const set = (col: string, v: unknown, cast = "") => {
      params.push(v);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    const title = optNullableStr(b, "title", { max: 200 });
    if (title !== undefined) set("title", title);
    const body = optNullableStr(b, "body", { max: 50_000 });
    if (body !== undefined) set("body", body);
    const ts = optTs(b.ts);
    if (ts !== undefined) {
      params.push(ts);
      sets.push(`ts = ${TS(`$${params.length}`)}`);
    }
    if (b.lat !== undefined || b.lon !== undefined) {
      const lat = coord(b, "lat");
      const lon = coord(b, "lon");
      params.push(lon, lat);
      sets.push(`geom = ST_SetSRID(ST_MakePoint($${params.length - 1}, $${params.length}), 4326)`);
    }
    const style = parseStyle(b.style, ["color", "icon", "size", "opacity"]);
    if (style !== undefined) set("style", style === null ? null : JSON.stringify(style), "::jsonb");
    if (sets.length > 0)
      await ctx.pool.query(`UPDATE notes SET ${sets.join(", ")}, ${TOUCH} WHERE id = $1 AND owner_id = $2`, params);
    res.json(await getNote(user.id, id));
  });

  r.delete("/notes/:id", requireUser, async (req, res) => {
    const user = userOf(req);
    const id = idParam(req, "id", "Note");
    const { rowCount } = await ctx.pool.query(
      `UPDATE notes SET deleted_at = now(), ${TOUCH} WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
      [id, user.id],
    );
    if (!rowCount) throw notFound("Note");
    res.status(204).end();
  });

  r.post("/notes/tags", requireUser, async (req, res) => {
    const user = userOf(req);
    const b = bodyOf(req);
    const noteIds = idList(b, "noteIds", MAX_BULK);
    if (!noteIds?.length) throw badRequest("noteIds is required");
    // keepInOne: never take anything out of its only collection (the web always asks for this).
    const result = await setTags(
      ctx,
      "notes",
      user.id,
      noteIds,
      idList(b, "add", 100) ?? [],
      idList(b, "remove", 100) ?? [],
      b.keepInOne === true,
    );
    res.json(result);
  });

  return r;
}
