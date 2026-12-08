// Imports API (docs/06-api.md#imports). Uploads stream to disk; analyse/run/undo happen in the worker.
import { IMPORTERS, importerInfo } from "@outside/importers";
import { TRACK_SOURCE_TYPES, type ListResponse, type RunImportRequest } from "@outside/shared";
import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../../context";
import { imports } from "../../db/schema";
import { requireAdmin, requireUploader, userOf } from "../../http/auth";
import { enqueueImport } from "../../jobs/queues";
import { bodyOf, idParam, str } from "../../lib/body";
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

const target = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("new"),
    name: z.string().trim().min(1).max(100),
    sourceType: z.enum(TRACK_SOURCE_TYPES as [string, ...string[]]),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    group: z.string().max(64).optional(),
  }),
  z.object({ kind: z.literal("existing"), trackId: z.uuid() }),
  z.object({ kind: z.literal("skip") }),
]);

const fallbackTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("existing"), trackId: z.uuid() }),
  z.object({ kind: z.literal("skip") }),
]);

const runSchema = z.object({
  sections: z
    .array(
      z.object({
        importerId: z.string().max(64),
        skip: z.boolean().optional(),
        mapping: z.record(z.string().max(300), target),
        // Records without a device never get a new track of their own (docs/adr/0016-tracks-hold-points.md).
        defaultTarget: fallbackTarget.optional(),
        options: z.record(z.string().max(64), z.union([z.string().max(1000), z.number(), z.boolean()])),
      }),
    )
    .max(50),
  from: z.number().int().nullable().optional(),
  to: z.number().int().nullable().optional(),
});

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
    const parsed = runSchema.safeParse(bodyOf(req));
    if (!parsed.success) {
      throw badRequest(
        "Invalid run request",
        parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
      );
    }
    const request = parsed.data as RunImportRequest;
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
