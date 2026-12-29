import type { AppContext } from "./context";
import { processWorkerQueue, importWorkerQueue } from "./jobs/queues";
import { processImportJob, resumeImports } from "./modules/imports/service";
import { processDirty, queueOutdated, runFull } from "./modules/processing/service";

const DIRTY_TICK_MS = 30_000;
/** Matches the queues' stallInterval: a job is retried after missing about two heartbeats. */
const STALL_CHECK_MS = 30_000;

/**
 * Worker role: processes Bee-Queue jobs. Imports run one at a time (they're I/O and DB heavy);
 * full processing runs one track at a time; every 30 s, tracks live ingest touched get an
 * incremental run (docs/09-processing.md#versions-and-runs).
 */
export async function startWorker(ctx: AppContext): Promise<{ stop: () => Promise<void> }> {
  const imports = importWorkerQueue(ctx.config.redisUrl);
  imports.on("error", (err) => ctx.log.error({ err }, "import queue error"));
  imports.on("failed", (job, err) => ctx.log.error({ err, job: job.data }, "import job failed"));
  imports.on("stalled", (jobId) => ctx.log.warn({ jobId }, "import job was cut short; running it again"));
  imports.process(1, async (job) => {
    ctx.log.info({ job: job.data }, "import job started");
    await processImportJob(ctx, job.data);
    ctx.log.info({ job: job.data }, "import job finished");
  });

  const processing = processWorkerQueue(ctx.config.redisUrl);
  processing.on("error", (err) => ctx.log.error({ err }, "process queue error"));
  processing.on("failed", (job, err) => ctx.log.error({ err, job: job.data }, "processing job failed"));
  processing.process(1, async (job) => {
    await runFull(ctx, job.data.trackId);
  });

  await Promise.all([imports.ready(), processing.ready()]);

  // An import job whose worker went away (a restart mid-run) goes back in the queue instead of
  // leaving its import stuck; analyse, run and undo each cope with running again.
  imports.checkStalledJobs(STALL_CHECK_MS).catch((err: unknown) => ctx.log.warn({ err }, "stalled job check failed"));
  // And one whose job is gone altogether gets it back.
  const resumed = await resumeImports(ctx);
  if (resumed > 0) ctx.log.info({ imports: resumed }, "checked unfinished imports for lost jobs");

  // Tracks never processed (or processed by an older pipeline, or still on the raw placeholder).
  const outdated = await queueOutdated(ctx);
  if (outdated > 0) ctx.log.info({ tracks: outdated }, "queued full processing runs");

  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    void processDirty(ctx)
      .catch((err: unknown) => ctx.log.warn({ err }, "processing tick failed"))
      .finally(() => (ticking = false));
  }, DIRTY_TICK_MS);
  timer.unref();

  ctx.log.info("worker started: consuming the import and process queues");
  return {
    stop: async () => {
      clearInterval(timer);
      await imports.close(30_000).catch(() => undefined);
      await processing.close(30_000).catch(() => undefined);
    },
  };
}
