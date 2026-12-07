import path from "node:path";
import { DEFAULT_MAP_CONFIG, type MapConfig } from "@outside/map-styles";
import { z } from "zod";

// Env config is an edge: validated with zod and fails fast (docs/adr/0013-validation-at-edges.md).
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  PUBLIC_URL: z.url(),
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters"),
  DATA_DIR: z.string().default("./data"),
  ROLE: z.enum(["api", "worker", "all"]).default("all"),
  TRUST_PROXY: z.stringbool().default(true),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  SESSION_TTL_DAYS: z.coerce.number().positive().default(30),
  UPLOAD_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(20 * 1024 ** 3),
  KEEP_VERSIONS: z.coerce.number().int().min(0).default(2),
  TLS_PIN_SHA256: z.string().optional(),
  MAP_VECTOR_TILEJSON: z.string().default(DEFAULT_MAP_CONFIG.vectorTileJson),
  MAP_GLYPHS: z.string().default(DEFAULT_MAP_CONFIG.glyphs),
  MAP_SPRITE: z.string().default(DEFAULT_MAP_CONFIG.sprite),
  MAP_RASTER_OSM: z.string().default(DEFAULT_MAP_CONFIG.rasterOsm),
  /** Directory with the built web app (production image sets this). Unset in dev: Vite serves the UI. */
  WEB_DIST: z.string().optional(),
  /** Override for the drizzle migrations folder (production image sets this). */
  MIGRATIONS_DIR: z.string().optional(),
  APP_VERSION: z.string().default("0.0.0-dev"),
});

export interface Config {
  nodeEnv: "development" | "production" | "test";
  port: number;
  databaseUrl: string;
  redisUrl: string;
  publicUrl: string;
  appSecret: string;
  dataDir: string;
  role: "api" | "worker" | "all";
  trustProxy: boolean;
  logLevel: string;
  sessionTtlMs: number;
  uploadMaxBytes: number;
  keepVersions: number;
  tlsPinSha256: string | undefined;
  map: MapConfig;
  webDist: string | undefined;
  migrationsDir: string | undefined;
  version: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = envSchema.safeParse(env);
  if (!r.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(r.error)}`);
  }
  const e = r.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    publicUrl: e.PUBLIC_URL.replace(/\/+$/, ""),
    appSecret: e.APP_SECRET,
    dataDir: path.resolve(e.DATA_DIR),
    role: e.ROLE,
    trustProxy: e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    sessionTtlMs: e.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    uploadMaxBytes: e.UPLOAD_MAX_BYTES,
    keepVersions: e.KEEP_VERSIONS,
    tlsPinSha256: e.TLS_PIN_SHA256,
    map: {
      vectorTileJson: e.MAP_VECTOR_TILEJSON,
      glyphs: e.MAP_GLYPHS,
      sprite: e.MAP_SPRITE,
      rasterOsm: e.MAP_RASTER_OSM,
    },
    // Absolute paths: express.static/sendFile and the migrator need them.
    webDist: e.WEB_DIST ? path.resolve(e.WEB_DIST) : undefined,
    migrationsDir: e.MIGRATIONS_DIR ? path.resolve(e.MIGRATIONS_DIR) : undefined,
    version: e.APP_VERSION,
  };
}
