import { isIP } from "node:net";
import path from "node:path";
import { DEFAULT_MAP_CONFIG, type MapConfig } from "@outside/map-styles";
import { z } from "zod";

/** Express's names for address ranges, usable in TRUST_PROXY. */
const PROXY_RANGES = new Set(["loopback", "linklocal", "uniquelocal"]);

/**
 * TRUST_PROXY, for Express's `trust proxy`: `true`/`false`, a number of proxy hops, or the proxies
 * themselves as a comma-separated list of addresses, subnets (CIDR) and range names (`loopback`,
 * `linklocal`, `uniquelocal`). Throws on anything else, so a typo stops startup instead of trusting
 * the wrong peer.
 */
export function parseTrustProxy(raw: string): boolean | number | string {
  const v = raw.trim().toLowerCase();
  if (["", "false", "no", "off"].includes(v)) return false;
  if (["true", "yes", "on"].includes(v)) return true;
  if (/^\d+$/.test(v)) return Number(v);
  const parts = v
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  for (const p of parts) {
    const [addr = "", bits, extra] = p.split("/");
    const family = isIP(addr);
    const okBits = bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128));
    if (!PROXY_RANGES.has(p) && (family === 0 || extra !== undefined || !okBits)) {
      throw new Error(`"${p}" is not an address, a subnet or one of ${[...PROXY_RANGES].join(", ")}`);
    }
  }
  return parts.join(", ");
}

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
  // Off unless told: a wrongly trusted header lets a client pick the address it's counted by.
  TRUST_PROXY: z
    .string()
    .default("false")
    .transform((s, ctx) => {
      try {
        return parseTrustProxy(s);
      } catch (err) {
        ctx.addIssue({ code: "custom", message: (err as Error).message });
        return z.NEVER;
      }
    }),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  SESSION_TTL_DAYS: z.coerce.number().positive().default(30),
  UPLOAD_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(20 * 1024 ** 3),
  KEEP_VERSIONS: z.coerce.number().int().min(0).default(2),
  /** Attempts per minute per client on login, setup and pairing; 0 turns the limit off. */
  AUTH_RATE_LIMIT: z.coerce.number().int().min(0).default(10),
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
  /** Express `trust proxy`: every hop (true), none (false), a hop count, or the proxies' addresses. */
  trustProxy: boolean | number | string;
  logLevel: string;
  sessionTtlMs: number;
  uploadMaxBytes: number;
  keepVersions: number;
  authRateLimit: number;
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
    authRateLimit: e.AUTH_RATE_LIMIT,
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
