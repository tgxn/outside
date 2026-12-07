// Import lifecycle (docs/08-importers.md#lifecycle):
// uploaded → analysing → ready → running → done | failed | cancelled → undone.
// The API creates rows and enqueues jobs; the worker runs analyse / run / undo.
import { getImporter, planSections, type ImportFile } from "@outside/importers";
import type {
  ImportAnalysis,
  ImportDto,
  ImportProgress,
  ImportSection,
  ImportStats,
  ImportStatus,
  RunImportRequest,
} from "@outside/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { AppContext } from "../../context";
import { imports, trackOrigins, users, type ImportRow, type UserRow } from "../../db/schema";
import type { ImportJob } from "../../jobs/queues";
import { addTrackToPersonalMap } from "../maps/service";
import { requestFullRun } from "../processing/service";
import { notFound } from "../../lib/errors";
import { keys } from "../../redis";
import { RunState, ServerSink } from "./sink";
import { cleanupFiles, expandFiles, sha256File, type StoredFile } from "./storage";

/** imports.analysis as stored: the public sections plus what the run job needs to find the files again. */
export interface StoredAnalysis {
  sections: ImportSection[];
  unrecognised: string[];
  fileIndex: ImportFile[];
}

const ms = (d: Date | null): number | null => d?.getTime() ?? null;

export function toImportDto(row: ImportRow, duplicateOf: string[] = []): ImportDto {
  const analysis = row.analysis as StoredAnalysis | null;
  return {
    id: row.id,
    ownerId: row.ownerId,
    status: row.status,
    files: row.files.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256 })),
    sections: analysis?.sections ?? [],
    unrecognised: analysis?.unrecognised ?? [],
    run: (row.options as RunImportRequest | null) ?? null,
    progress: (row.progress as ImportProgress | null) ?? null,
    stats: (row.stats as ImportStats | null) ?? null,
    error: row.error,
    duplicateOf,
    createdAt: row.createdAt.getTime(),
    startedAt: ms(row.startedAt),
    finishedAt: ms(row.finishedAt),
  };
}

/** Earlier, not-undone imports of this owner that had a file with the same hash. */
export async function duplicatesOf(ctx: AppContext, row: ImportRow): Promise<string[]> {
  const hashes = row.files.map((f) => f.sha256).filter((h) => h !== "");
  if (hashes.length === 0) return [];
  const { rows } = await ctx.pool.query<{ id: string }>(
    `SELECT id FROM imports
      WHERE owner_id = $1 AND id <> $2 AND status <> 'undone' AND created_at < $3
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(files) f WHERE f->>'sha256' = ANY($4::text[]))`,
    [row.ownerId, row.id, row.createdAt, hashes],
  );
  return rows.map((r) => r.id);
}

export async function importDto(ctx: AppContext, row: ImportRow): Promise<ImportDto> {
  return toImportDto(row, await duplicatesOf(ctx, row));
}

export async function listImports(ctx: AppContext, ownerId: string): Promise<ImportDto[]> {
  const rows = await ctx.db
    .select()
    .from(imports)
    .where(eq(imports.ownerId, ownerId))
    .orderBy(desc(imports.createdAt))
    .limit(200);
  return Promise.all(rows.map((r) => importDto(ctx, r)));
}

/** An import the user owns, or 404. */
export async function requireImport(ctx: AppContext, ownerId: string, id: string): Promise<ImportRow> {
  const [row] = await ctx.db
    .select()
    .from(imports)
    .where(and(eq(imports.id, id), eq(imports.ownerId, ownerId)));
  if (!row) throw notFound("Import");
  return row;
}

async function loadImport(ctx: AppContext, id: string): Promise<ImportRow> {
  const [row] = await ctx.db.select().from(imports).where(eq(imports.id, id));
  if (!row) throw notFound("Import");
  return row;
}

type ImportPatch = Partial<
  Pick<
    ImportRow,
    "status" | "analysis" | "options" | "progress" | "stats" | "error" | "startedAt" | "finishedAt" | "files"
  >
>;

/** Update the row and tell the owner's open pages. */
export async function updateImport(ctx: AppContext, row: ImportRow, patch: ImportPatch): Promise<ImportRow> {
  const [next] = await ctx.db.update(imports).set(patch).where(eq(imports.id, row.id)).returning();
  const r = next ?? { ...row, ...patch };
  await ctx.live
    .publishImport({
      importId: r.id,
      ownerId: r.ownerId,
      status: r.status,
      progress: (r.progress as ImportProgress | null) ?? null,
    })
    .catch(() => undefined);
  return r;
}

/** Writes progress at most once a second (and always the last one). */
class ProgressWriter {
  private last = 0;
  private pending: ImportProgress | null = null;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly ctx: AppContext,
    private row: ImportRow,
  ) {}

  report = (p: ImportProgress): void => {
    this.pending = p;
    const now = Date.now();
    if (now - this.last < 1000) return;
    this.last = now;
    this.flush();
  };

  flush(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.writing = this.writing.then(() =>
      updateImport(this.ctx, this.row, { progress: p }).then((r) => (this.row = r)),
    );
  }

  async done(): Promise<void> {
    this.flush();
    await this.writing.catch(() => undefined);
  }
}

class CancelledError extends Error {
  constructor() {
    super("Import cancelled");
    this.name = "CancelledError";
  }
}

/** An AbortSignal that fires when someone sets job:cancel:<id> (checked every second). */
function cancelWatcher(ctx: AppContext, importId: string): { signal: AbortSignal; stop: () => void } {
  const ac = new AbortController();
  const timer = setInterval(() => {
    void ctx.redis.exists(keys.importCancel(importId)).then((n) => {
      if (n > 0) ac.abort(new CancelledError());
    });
  }, 1000);
  timer.unref();
  return { signal: ac.signal, stop: () => clearInterval(timer) };
}

const isCancel = (err: unknown, signal: AbortSignal): boolean =>
  err instanceof CancelledError || (signal.aborted && signal.reason instanceof CancelledError);

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 2000);

// ---------------------------------------------------------------------------------------------
// Jobs

export async function processImportJob(ctx: AppContext, job: ImportJob): Promise<void> {
  const row = await loadImport(ctx, job.importId);
  if (job.kind === "analyse") return analyse(ctx, row);
  if (job.kind === "run") return runImport(ctx, row);
  return undo(ctx, row);
}

async function analyse(ctx: AppContext, start: ImportRow): Promise<void> {
  if (start.status !== "uploaded" && start.status !== "analysing") return;
  let row = await updateImport(ctx, start, { status: "analysing", progress: { phase: "preparing" }, error: null });
  const progress = new ProgressWriter(ctx, row);
  const cancel = cancelWatcher(ctx, row.id);
  try {
    // Inbox imports arrive without hashes; fill them in (used to warn about re-imports).
    let files: StoredFile[] = row.files;
    if (files.some((f) => f.sha256 === "")) {
      progress.report({ phase: "hashing" });
      files = [];
      for (const f of row.files) files.push(f.sha256 ? f : { ...f, sha256: await sha256File(f.path) });
      row = await updateImport(ctx, row, { files });
    }
    progress.report({ phase: "unpacking" });
    const fileIndex = await expandFiles(ctx.config, row.id, files, cancel.signal);
    const plan = await planSections(fileIndex);
    const sections: ImportSection[] = [];
    for (const s of plan.sections) {
      const importer = getImporter(s.importerId)!;
      const section: ImportSection = { importerId: s.importerId, files: s.files.map((f) => f.relPath), analysis: null };
      try {
        section.analysis = await importer.analyse(s.files, {
          signal: cancel.signal,
          log: ctx.log,
          progress: (p) => progress.report({ ...p, section: importer.label }),
        });
        await markExistingTracks(ctx, row.ownerId, section.analysis);
      } catch (err) {
        if (isCancel(err, cancel.signal)) throw err;
        section.error = errMessage(err);
        ctx.log.warn({ err, importId: row.id, importer: s.importerId }, "import analyse failed");
      }
      sections.push(section);
    }
    const analysis: StoredAnalysis = { sections, unrecognised: plan.unknown.map((f) => f.relPath), fileIndex };
    await progress.done();
    await updateImport(ctx, row, { status: "ready", analysis, progress: null });
  } catch (err) {
    await progress.done();
    const cancelled = isCancel(err, cancel.signal);
    await updateImport(ctx, row, {
      status: cancelled ? "cancelled" : "failed",
      error: cancelled ? null : errMessage(err),
      progress: null,
      finishedAt: new Date(),
    });
    await cleanupFiles(ctx.config, row.id);
    if (!cancelled) ctx.log.error({ err, importId: row.id }, "import analyse failed");
  } finally {
    cancel.stop();
    await ctx.redis.del(keys.importCancel(row.id));
  }
}

/** Point sources at tracks that already exist (re-import of a newer export). */
async function markExistingTracks(ctx: AppContext, ownerId: string, a: ImportAnalysis): Promise<void> {
  const keysWanted = a.sources.map((s) => s.key);
  if (keysWanted.length === 0) return;
  const rows = await ctx.db
    .select({ id: trackOrigins.trackId, originKey: trackOrigins.originKey })
    .from(trackOrigins)
    .where(and(eq(trackOrigins.ownerId, ownerId), inArray(trackOrigins.originKey, keysWanted)));
  const byKey = new Map(rows.map((r) => [r.originKey, r.id]));
  for (const s of a.sources) s.existingTrackId = byKey.get(s.key) ?? null;
}

async function runImport(ctx: AppContext, start: ImportRow): Promise<void> {
  if (start.status !== "running") return;
  const t0 = Date.now();
  const request = start.options as RunImportRequest;
  const stored = start.analysis as StoredAnalysis;
  const [owner] = await ctx.db.select().from(users).where(eq(users.id, start.ownerId));
  let row = await updateImport(ctx, start, { progress: { phase: "starting" } });
  const progress = new ProgressWriter(ctx, row);
  const cancel = cancelWatcher(ctx, row.id);
  const state = new RunState(ctx, row.id, owner as UserRow, {
    from: request.from ?? undefined,
    to: request.to ?? undefined,
  });
  const files = new Map(stored.fileIndex.map((f) => [f.relPath, f]));
  let status: ImportStatus = "done";
  let error: string | null = null;
  try {
    for (const rs of request.sections) {
      if (rs.skip) continue;
      const section = stored.sections.find((s) => s.importerId === rs.importerId);
      const importer = getImporter(rs.importerId);
      if (!section || !importer) continue;
      const labels = new Map((section.analysis?.sources ?? []).map((s) => [s.key, s.label]));
      const sink = new ServerSink(state, rs, labels, importer.sourceType, importer.preset);
      await importer.run(
        section.files.map((p) => files.get(p)).filter((f): f is ImportFile => f !== undefined),
        sink,
        {
          signal: cancel.signal,
          log: ctx.log,
          progress: (p) => progress.report({ ...p, section: importer.label }),
          options: rs.options,
          filter: state.filter,
        },
      );
    }
  } catch (err) {
    if (isCancel(err, cancel.signal)) status = "cancelled";
    else {
      status = "failed";
      error = errMessage(err);
      ctx.log.error({ err, importId: row.id }, "import run failed");
    }
  } finally {
    cancel.stop();
    await ctx.redis.del(keys.importCancel(row.id));
  }
  await progress.done();
  row = await updateImport(ctx, row, { progress: { phase: "updating tracks" } });
  await refreshTrackStats(ctx, state.stats.trackIds);
  // Re-process every touched track (cleaning, stays, day summaries), and put new tracks on the
  // owner's personal map.
  for (const id of state.stats.trackIds) await requestFullRun(ctx, id);
  for (const id of state.stats.createdTrackIds) await addTrackToPersonalMap(ctx, start.ownerId, id);
  state.stats.durationMs = Date.now() - t0;
  await updateImport(ctx, row, {
    status,
    error,
    stats: state.stats,
    progress: null,
    finishedAt: new Date(),
  });
  await cleanupFiles(ctx.config, row.id);
}

/** Recompute cached point stats for tracks an import touched. */
export async function refreshTrackStats(ctx: AppContext, trackIds: string[]): Promise<void> {
  for (const id of trackIds) {
    await ctx.pool.query(
      `UPDATE tracks t
          SET point_count = s.n, first_ts = s.a, last_ts = s.b, updated_at = now()
         FROM (SELECT count(*)::int AS n, min(ts) AS a, max(ts) AS b FROM points WHERE track_id = $1) s
        WHERE t.id = $1`,
      [id],
    );
  }
}

/**
 * Undo: delete everything the import wrote. Synced content (places, tags) is soft-deleted with a
 * new seq so phones remove it too. Tracks the import created that end up empty are deleted.
 */
async function undo(ctx: AppContext, start: ImportRow): Promise<void> {
  if (start.status === "undone") return;
  const row = await updateImport(ctx, start, { progress: { phase: "undoing" } });
  const id = row.id;
  const q = (sql: string) => ctx.pool.query(sql, [id]);
  await q("DELETE FROM points WHERE import_id = $1");
  await q("DELETE FROM segments WHERE import_id = $1");
  await q("DELETE FROM activities WHERE import_id = $1");
  for (const table of ["places", "notes", "tags", "tag_groups"]) {
    await q(
      `UPDATE ${table} SET deleted_at = now(), updated_at = now(), seq = nextval('sync_seq')
        WHERE import_id = $1 AND deleted_at IS NULL`,
    );
  }
  // Maps the import created, then anything on any map that pointed at what's being removed.
  await q("DELETE FROM maps WHERE import_id = $1");
  await q("DELETE FROM map_items WHERE kind = 'layer' AND ref_id IN (SELECT id FROM layers WHERE import_id = $1)");
  await q("DELETE FROM layers WHERE import_id = $1");
  const stats = row.stats as ImportStats | null;
  await refreshTrackStats(ctx, stats?.trackIds ?? []);
  for (const id of stats?.trackIds ?? []) await requestFullRun(ctx, id);
  // Tracks it created that are now empty go too. Processed output (versions, pipeline segments)
  // doesn't count: it's derived, and goes with the track.
  const created = stats?.createdTrackIds ?? [];
  if (created.length > 0) {
    await ctx.pool.query(
      `DELETE FROM map_items WHERE kind IN ('track', 'segments') AND ref_id IN (
         SELECT t.id FROM tracks t WHERE t.id = ANY($1::uuid[]) AND t.point_count = 0
            AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.track_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.track_id = t.id AND s.version_id IS NULL)
            AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.track_id = t.id))`,
      [created],
    );
    await ctx.pool.query(
      `DELETE FROM tracks t
        WHERE t.id = ANY($1::uuid[]) AND t.point_count = 0
          AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.track_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM points p WHERE p.track_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.track_id = t.id AND s.version_id IS NULL)
          AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.track_id = t.id)`,
      [created],
    );
  }
  await updateImport(ctx, row, { status: "undone", progress: null, finishedAt: new Date() });
  await cleanupFiles(ctx.config, id);
}

/** Ask a queued or running job to stop; an import that's only waiting is cancelled straight away. */
export async function cancelImport(ctx: AppContext, row: ImportRow): Promise<ImportRow> {
  if (row.status === "analysing" || row.status === "running") {
    await ctx.redis.set(keys.importCancel(row.id), "1", "EX", 24 * 60 * 60);
    return row;
  }
  if (row.status === "uploaded" || row.status === "ready") {
    await ctx.redis.set(keys.importCancel(row.id), "1", "EX", 24 * 60 * 60);
    const next = await updateImport(ctx, row, { status: "cancelled", finishedAt: new Date(), progress: null });
    await cleanupFiles(ctx.config, row.id);
    return next;
  }
  return row;
}
