import type pg from "pg";
import type { Config } from "./config";
import { createDb, type Db } from "./db/client";
import { closeQueues, createQueues, type Queues } from "./jobs/queues";
import type { Logger } from "./lib/logger";
import { LiveHub } from "./live/hub";
import { createRedis, type Redis } from "./redis";

/** Everything a request handler or job needs. Built once per process (and per test suite). */
export interface AppContext {
  config: Config;
  log: Logger;
  db: Db;
  pool: pg.Pool;
  redis: Redis;
  live: LiveHub;
  queues: Queues;
  startedAt: number;
}

export async function createContext(config: Config, log: Logger): Promise<AppContext> {
  const { pool, db } = createDb(config.databaseUrl);
  const redis = createRedis(config.redisUrl);
  const live = new LiveHub(redis, redis.duplicate(), log);
  await live.start();
  const queues = createQueues(config.redisUrl);
  return { config, log, db, pool, redis, live, queues, startedAt: Date.now() };
}

export async function closeContext(ctx: AppContext): Promise<void> {
  await ctx.live.stop();
  await closeQueues(ctx.queues);
  await ctx.redis.quit().catch(() => undefined);
  await ctx.pool.end();
}
