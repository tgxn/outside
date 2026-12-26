// Live positions + SSE fan-out. Ingest writes the newest point to live:{trackId} and publishes on
// the Redis channel "live"; every API process subscribes and forwards to its SSE clients.
import type { LiveEvent, LivePosition } from "@outside/shared";
import type { Response } from "express";
import type { Logger } from "../lib/logger";
import { visibleLive, type Visibility } from "../modules/tracks/visibility";
import { keys, LIVE_CHANNEL, type Redis } from "../redis";

interface Client {
  res: Response;
  /** The tracks they may see, and what of each. */
  tracks: Map<string, Visibility>;
  userId: string;
}

/** `access` is between API processes only: those users' shares changed, so their streams start over. */
type HubMessage = LiveEvent | { type: "access"; data: { userIds: string[] } };

// Atomically store the position only if it is newer than the current one.
const SET_IF_NEWER = `
local cur = redis.call('HGET', KEYS[1], 'ts')
if cur and tonumber(cur) >= tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'ts', ARGV[1], 'pos', ARGV[2])
return 1`;

export class LiveHub {
  private readonly clients = new Set<Client>();
  private heartbeat: NodeJS.Timeout | undefined;

  constructor(
    private readonly redis: Redis,
    private readonly sub: Redis,
    private readonly log: Logger,
  ) {}

  async start(): Promise<void> {
    await this.sub.subscribe(LIVE_CHANNEL);
    this.sub.on("message", (_channel: string, message: string) => this.dispatch(message));
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) c.res.write(": ping\n\n");
    }, 25_000);
    this.heartbeat.unref();
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const c of this.clients) c.res.end();
    this.clients.clear();
    await this.sub.quit().catch(() => undefined);
  }

  /** Store + broadcast a position if it's newer than the current live one. */
  async publishPosition(pos: LivePosition): Promise<boolean> {
    const stored = await this.redis.eval(SET_IF_NEWER, 1, keys.live(pos.trackId), String(pos.ts), JSON.stringify(pos));
    if (stored !== 1) return false;
    const evt: LiveEvent = { type: "position", data: pos };
    await this.redis.publish(LIVE_CHANNEL, JSON.stringify(evt));
    return true;
  }

  /** A track's active version was replaced or updated: clients refetch its data. */
  async publishVersion(data: Extract<LiveEvent, { type: "version" }>["data"]): Promise<void> {
    const evt: LiveEvent = { type: "version", data };
    await this.redis.publish(LIVE_CHANNEL, JSON.stringify(evt));
  }

  /** Broadcast an import status/progress change to its owner's open pages. */
  async publishImport(data: Extract<LiveEvent, { type: "import" }>["data"]): Promise<void> {
    const evt: LiveEvent = { type: "import", data };
    await this.redis.publish(LIVE_CHANNEL, JSON.stringify(evt));
  }

  /** What these users may see changed: end their streams, so they reconnect with the new access. */
  async publishAccess(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    const msg: HubMessage = { type: "access", data: { userIds } };
    await this.redis.publish(LIVE_CHANNEL, JSON.stringify(msg));
  }

  async current(trackIds: string[]): Promise<LivePosition[]> {
    if (trackIds.length === 0) return [];
    const pipe = this.redis.pipeline();
    for (const id of trackIds) pipe.hget(keys.live(id), "pos");
    const res = (await pipe.exec()) ?? [];
    const out: LivePosition[] = [];
    for (const [err, v] of res) {
      if (!err && typeof v === "string") out.push(JSON.parse(v) as LivePosition);
    }
    return out;
  }

  /**
   * Attach an SSE response. `load` reads the tracks the viewer may see; the client is registered first,
   * so a share that changes meanwhile ends this stream too instead of leaving it on the old access.
   */
  async attach(res: Response, userId: string, load: () => Promise<Client["tracks"]>): Promise<void> {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write("retry: 5000\n\n");
    const client: Client = { res, tracks: new Map(), userId };
    this.clients.add(client);
    res.on("close", () => this.clients.delete(client));
    try {
      client.tracks = await load();
    } catch (err) {
      this.log.warn({ err }, "live: couldn't read a viewer's tracks");
      this.clients.delete(client);
      res.end(); // the browser tries again
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }

  private dispatch(message: string): void {
    let evt: HubMessage;
    try {
      evt = JSON.parse(message) as HubMessage;
    } catch {
      this.log.warn("live: ignoring malformed message");
      return;
    }
    if (evt.type === "access") {
      for (const c of this.clients) {
        if (!evt.data.userIds.includes(c.userId)) continue;
        this.clients.delete(c);
        c.res.end();
      }
      return;
    }
    const trackId = "trackId" in evt.data ? evt.data.trackId : undefined;
    const ownerId = evt.type === "import" ? evt.data.ownerId : undefined;
    const line = (data: unknown) => `event: ${evt.type}\ndata: ${JSON.stringify(data)}\n\n`;
    const whole = line(evt.data);
    for (const c of this.clients) {
      if (ownerId && c.userId !== ownerId) continue;
      const visible = trackId ? c.tracks.get(trackId) : null;
      if (visible === undefined) continue; // not a track of theirs
      c.res.write(evt.type === "position" && visible ? line(visibleLive(visible, evt.data)) : whole);
    }
  }
}
