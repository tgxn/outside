import { CLIENT_HEADER } from "@outside/shared";
import type { Express } from "express";
import request from "supertest";
import { loadConfig } from "../src/config";
import { type AppContext, closeContext, createContext } from "../src/context";
import { runMigrations } from "../src/db/client";
import { createApp } from "../src/http/app";
import { createLogger } from "../src/lib/logger";

// Requires `yarn db:up` (docker/compose.dev.yml creates the outside_test database).
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://outside:outside@localhost:55432/outside_test";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379/1";

export interface TestEnv {
  ctx: AppContext;
  app: Express;
  close: () => Promise<void>;
}

export async function setupTestEnv(extraEnv: Record<string, string> = {}): Promise<TestEnv> {
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    PUBLIC_URL: "http://localhost:5173",
    APP_SECRET: "test-secret-0123456789abcdef0123456789",
    LOG_LEVEL: "silent",
    TRUST_PROXY: "false",
    // Test files sign in more often than a person would; rate-limit.test.ts checks the real limit.
    AUTH_RATE_LIMIT: "1000",
    ...extraEnv,
  });
  const ctx = await createContext(config, createLogger("silent"));
  await runMigrations(ctx.db);
  await resetData(ctx);
  return { ctx, app: createApp(ctx), close: () => closeContext(ctx) };
}

export async function resetData(ctx: AppContext): Promise<void> {
  const { rows } = await ctx.pool.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public' and tablename <> 'spatial_ref_sys'",
  );
  await ctx.pool.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} CASCADE`);
  await ctx.redis.flushdb();
}

/** A logged-in web agent (cookie jar) that sends the CSRF header on writes. */
export function webAgent(app: Express) {
  const agent = request.agent(app);
  return {
    agent,
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) =>
      agent
        .post(url)
        .set(CLIENT_HEADER, "web")
        .send(body ?? {}),
    patch: (url: string, body?: object) =>
      agent
        .patch(url)
        .set(CLIENT_HEADER, "web")
        .send(body ?? {}),
    put: (url: string, body?: object) =>
      agent
        .put(url)
        .set(CLIENT_HEADER, "web")
        .send(body ?? {}),
    del: (url: string) => agent.delete(url).set(CLIENT_HEADER, "web"),
  };
}
