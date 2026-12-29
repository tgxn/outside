import type { Server } from "node:http";
import { loadConfig } from "./config";
import { closeContext, createContext } from "./context";
import { runMigrations } from "./db/client";
import { createApp } from "./http/app";
import { createLogger } from "./lib/logger";
import { startWorker } from "./worker";

async function main() {
  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const ctx = await createContext(config, log);

  // A database this server can't migrate (e.g. one made by Outside 0.3 or earlier) stops it here: exit 1.
  await runMigrations(ctx.db, config.migrationsDir).catch((err: unknown) => {
    throw new Error("database migration failed", { cause: err });
  });
  log.info("migrations applied");

  let server: Server | undefined;
  if (config.role !== "worker") {
    const app = createApp(ctx);
    server = app.listen(config.port, () => log.info({ port: config.port, role: config.role }, "api listening"));
  }
  const worker = config.role !== "api" ? await startWorker(ctx) : undefined;

  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutting down");
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await worker?.stop();
    await closeContext(ctx);
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
