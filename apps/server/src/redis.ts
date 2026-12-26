import { Redis } from "ioredis";

export type { Redis };

export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: 3 });
}

/** Redis keyspace (docs/04-data-model.md#redis-keyspace). */
export const keys = {
  session: (hash: string) => `sess:${hash}`,
  userSessions: (userId: string) => `usess:${userId}`,
  pairing: (code: string) => `pair:${code}`,
  live: (trackId: string) => `live:${trackId}`,
  /** Failed sign-ins; `who` is a username, or username + address for an address it has signed in from. */
  authFail: (who: string) => `authfail:${who}`,
  /** Held while a slowed-down sign-in waits: one at a time. */
  authTurn: (who: string) => `authturn:${who}`,
  /** This address has signed in to this account. */
  authKnown: (username: string, client: string) => `authknown:${username.toLowerCase()}:${client}`,
  /** Set to ask a running import job to stop. */
  importCancel: (importId: string) => `job:cancel:${importId}`,
  /** Hash trackId → earliest new point (ms) that needs (incremental) processing. */
  dirtyTracks: "summary:dirty",
  /** One processing run per track at a time. */
  procLock: (trackId: string) => `proc:lock:${trackId}`,
  /** Counter bumped by every full re-run request; a run that sees it change goes round again. */
  procFullReq: (trackId: string) => `proc:full:${trackId}`,
};

export const LIVE_CHANNEL = "live";
