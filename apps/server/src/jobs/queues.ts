// Bee-Queue queues (docs/adr/0004-bee-queue-and-node-cron.md). API processes only enqueue; the
// worker role processes. Keys live under bq:<queue>:* in Redis.
import BeeQueue from "bee-queue";

export type ImportJobKind = "analyse" | "run" | "undo";

export interface ImportJob {
  importId: string;
  kind: ImportJobKind;
}

/** A full processing re-run of a track (docs/09-processing.md#full-re-run). */
export interface ProcessJob {
  trackId: string;
}

export interface Queues {
  imports: BeeQueue<ImportJob>;
  process: BeeQueue<ProcessJob>;
}

function queue<T>(name: string, redisUrl: string, isWorker: boolean): BeeQueue<T> {
  return new BeeQueue<T>(name, {
    prefix: "bq",
    redis: { url: redisUrl },
    isWorker,
    getEvents: false,
    sendEvents: false,
    removeOnSuccess: true,
    removeOnFailure: true,
    // Imports can stream for minutes; the worker heartbeats every stallInterval while busy.
    stallInterval: 30_000,
  });
}

/** Producer-side queues (every process). */
export function createQueues(redisUrl: string): Queues {
  return {
    imports: queue<ImportJob>("import", redisUrl, false),
    process: queue<ProcessJob>("process", redisUrl, false),
  };
}

export function importWorkerQueue(redisUrl: string): BeeQueue<ImportJob> {
  return queue<ImportJob>("import", redisUrl, true);
}

export function processWorkerQueue(redisUrl: string): BeeQueue<ProcessJob> {
  return queue<ProcessJob>("process", redisUrl, true);
}

export async function closeQueues(q: Queues): Promise<void> {
  await q.imports.close(5_000).catch(() => undefined);
  await q.process.close(5_000).catch(() => undefined);
}

/**
 * One queued full run per track (a duplicate id is ignored). Use requestFullRun(), which also
 * records the request so a run already in progress goes round again.
 */
export async function enqueueProcess(q: Queues, trackId: string): Promise<void> {
  await q.process.createJob({ trackId }).setId(`full:${trackId}`).save();
}

/** One job per import and kind at a time (a duplicate id is ignored by Bee-Queue). */
export async function enqueueImport(q: Queues, importId: string, kind: ImportJobKind): Promise<void> {
  await q.imports.createJob({ importId, kind }).setId(`${kind}:${importId}`).save();
}
