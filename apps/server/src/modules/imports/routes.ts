// Imports API (docs/06-api.md#imports). Uploads stream to disk; analyse/run/undo happen in the worker.
import { IMPORTERS, importerInfo } from "@outside/importers";
import {
  type ListResponse,
  type RunImportRequest,
  type RunSection,
  type SourceTarget,
  TRACK_SOURCE_TYPES,
} from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { imports } from "../../db/schema";
import { requireAdmin, requireUploader, userOf } from "../../http/auth";
import { enqueueImport } from "../../jobs/queues";
import {
  type Body,
  bodyOf,
  COLOR_RE,
  idParam,
  objectAt,
  optBool,
  optEnum,
  optStr,
  str,
  uuidField,
} from "../../lib/body";
import { badRequest, conflict, forbidden } from "../../lib/errors";
import { newId } from "../../lib/ids";
import { requireTrackAccess } from "../tracks/service";
import {
  cancelImport,
  deleteImport,
  importDto,
  listImports,
  requireImport,
  retryImport,
  updateImport,
  type StoredAnalysis,
} from "./service";
import { inboxFiles, listInbox, receiveUpload } from "./storage";

/** A section's target for one source: a new track, an existing one, or skip (the fallback can't be new). */
function parseTarget(v: unknown, label: string, allowNew: boolean): SourceTarget {
  const t = objectAt(v, label);
  const kind = optEnum(t, "kind", allowNew ? (["new", "existing", "skip"] as const) : (["existing", "skip"] as const));
  if (kind === "new") {
    const sourceType = optEnum(t, "sourceType", TRACK_SOURCE_TYPES);
    if (!sourceType) throw badRequest(`${label}.sourceType is required`);
    return {
      kind,
      name: str(t, "name", { min: 1, max: 100, label: `${label}.name` }),
      sourceType,
      color: optStr(t, "color", { pattern: COLOR_RE, label: `${label}.color` }),
      group: optStr(t, "group", { max: 64, label: `${label}.group` }),
    };
  }
  if (kind === "existing") return { kind, trackId: uuidField(t, "trackId") };
  if (kind === "skip") return { kind };
  throw badRequest(`${label}.kind is required`);
}

/** The run request from the Imports page: our own client, so shape checks rather than zod (ADR 0013). */
function parseRun(b: Body): RunImportRequest {
  if (!Array.isArray(b.sections) || b.sections.length > 50) throw badRequest("sections must be a list of at most 50");
  const sections = (b.sections as unknown[]).map((raw, i): RunSection => {
    const label = `sections[${i}]`;
    const s = objectAt(raw, label);
    // Keys come from the request, so the objects are built with Object.fromEntries: every key becomes a
    // plain own property (a `__proto__` key can't swap an object's prototype, as `obj[key] = …` would).
    const mapping: RunSection["mapping"] = Object.fromEntries(
      Object.entries(objectAt(s.mapping ?? {}, `${label}.mapping`)).map(([key, t]) => {
        if (key.length > 300) throw badRequest(`${label}.mapping has a source key that's too long`);
        return [key, parseTarget(t, `${label}.mapping`, true)];
      }),
    );
    const options: RunSection["options"] = Object.fromEntries(
      Object.entries(objectAt(s.options ?? {}, `${label}.options`)).map(([key, v]) => {
        const ok = typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 1000);
        if (key.length > 64 || !ok) throw badRequest(`${label}.options.${key.slice(0, 64)} is invalid`);
        return [key, v as string | number | boolean];
      }),
    );
    return {
      importerId: str(s, "importerId", { max: 64, label: `${label}.importerId` }),
      skip: optBool(s, "skip"),
      mapping,
      // Records without a device never get a new track of their own (docs/adr/0016-tracks-hold-points.md).
      defaultTarget:
        s.defaultTarget === undefined
          ? undefined
          : (parseTarget(s.defaultTarget, `${label}.defaultTarget`, false) as RunSection["defaultTarget"]),
      options,
    };
  });
  const time = (key: "from" | "to"): number | null | undefined => {
    const v = b[key];
    if (v === undefined || v === null) return v;
    if (typeof v !== "number" || !Number.isInteger(v)) throw badRequest(`${key} must be an integer (epoch ms)`);
    return v;
  };
  return { sections, from: time("from"), to: time("to") };
}

export function importRoutes(ctx: AppContext): Router {
  const r = Router();

  r.get("/importers", requireUploader, (_req, res) => {
    const body: ListResponse<ReturnType<typeof importerInfo>> = { items: IMPORTERS.map(importerInfo) };
    res.json(body);
  });

  r.get("/imports", requireUploader, async (req, res) => {
    res.json({ items: await listImports(ctx, userOf(req).id) });
  });

  r.get("/imports/inbox", requireAdmin, async (_req, res) => {
    res.json({ items: await listInbox(ctx.config) });
  });

  /** Multipart upload (any uploader), or `{ inboxPath }` (admins) for files already on the server. */
  r.post("/imports", requireUploader, async (req, res) => {
    const user = userOf(req);
    const id = newId();
    let files;
    if (req.is("application/json")) {
      if (user.role !== "admin" || req.auth?.kind !== "session")
        throw forbidden("Only admins can import from the inbox");
      files = await inboxFiles(ctx.config, str(bodyOf(req), "inboxPath", { max: 1000 }));
    } else {
      files = await receiveUpload(req, ctx.config, id);
    }
    const [row] = await ctx.db.insert(imports).values({ id, ownerId: user.id, files, status: "uploaded" }).returning();
    await enqueueImport(ctx.queues, id, "analyse");
    res.status(201).json(await importDto(ctx, row!));
  });

  r.get("/imports/:id", requireUploader, async (req, res) => {
    const row = await requireImport(ctx, userOf(req).id, idParam(req, "id", "Import"));
    res.json(await importDto(ctx, row));
  });

  r.post("/imports/:id/run", requireUploader, async (req, res) => {
    const user = userOf(req);
    const row = await requireImport(ctx, user.id, idParam(req, "id", "Import"));
    if (row.status !== "ready") throw conflict(`Import is ${row.status}, not ready to run`);
    const request = parseRun(bodyOf(req));
    const known = new Set((row.analysis as StoredAnalysis | null)?.sections.map((s) => s.importerId) ?? []);
    for (const s of request.sections) {
      if (!known.has(s.importerId)) throw badRequest(`This import has no ${s.importerId} section`);
      // Check write access to chosen tracks now, rather than failing halfway through the run.
      for (const t of [...Object.values(s.mapping), ...(s.defaultTarget ? [s.defaultTarget] : [])]) {
        if (t.kind === "existing") await requireTrackAccess(ctx, user, t.trackId, "write");
      }
    }
    const next = await updateImport(ctx, row, {
      status: "running",
      options: request,
      startedAt: new Date(),
      progress: { phase: "queued" },
    });
    await enqueueImport(ctx.queues, row.id, "run");
    res.json(await importDto(ctx, next));
  });

  /** Stop it; a run takes back what it had written. The files stay, to try again or delete. */
  r.post("/imports/:id/cancel", requireUploader, async (req, res) => {
    const row = await requireImport(ctx, userOf(req).id, idParam(req, "id", "Import"));
    res.json(await importDto(ctx, await cancelImport(ctx, row)));
  });

  /** A cancelled import goes back to `ready` (or to analysing) to run again with other choices. */
  r.post("/imports/:id/retry", requireUploader, async (req, res) => {
    const row = await requireImport(ctx, userOf(req).id, idParam(req, "id", "Import"));
    res.json(await importDto(ctx, await retryImport(ctx, row)));
  });

  /** Remove the record and its files. Only once it holds no data (undone, cancelled, failed before running). */
  r.delete("/imports/:id", requireUploader, async (req, res) => {
    const row = await requireImport(ctx, userOf(req).id, idParam(req, "id", "Import"));
    await deleteImport(ctx, row);
    res.status(204).end();
  });

  /** Undo: removes everything the import wrote (runs in the worker; watch status → "undone"). */
  r.delete("/imports/:id/data", requireUploader, async (req, res) => {
    const row = await requireImport(ctx, userOf(req).id, idParam(req, "id", "Import"));
    if (!["done", "failed", "cancelled"].includes(row.status)) {
      throw conflict(`Import is ${row.status}; only finished imports can be undone`);
    }
    const next = await updateImport(ctx, row, { progress: { phase: "undo queued" } });
    await enqueueImport(ctx.queues, row.id, "undo");
    res.status(202).json(await importDto(ctx, next));
  });

  return r;
}
