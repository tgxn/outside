// Synthetic tracks for the pipeline tests (no real locations: CLAUDE.md, example-data is private).
import { enu } from "../src/geo";
import type { RawPoint } from "../src/types";

export const ORIGIN = { lat: -33.87, lon: 151.2 };
export const T0 = Date.UTC(2024, 5, 1, 0, 0, 0);
const frame = enu(ORIGIN.lat, ORIGIN.lon);

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pt(x: number, y: number, ts: number, extra: Partial<RawPoint> = {}): RawPoint {
  const [lat, lon] = frame.toLatLon(x, y);
  return { ts, lat, lon, acc: 10, ...extra };
}

/** Builds a track leg by leg; positions are metres east/north of ORIGIN. */
export class TrackBuilder {
  points: RawPoint[] = [];
  x = 0;
  y = 0;
  t = T0;

  /** Stand still for `s` seconds, a fix every `every` s, jittering within `jitterM`. */
  stay(s: number, every = 30, jitterM = 15, seed = 1, extra: Partial<RawPoint> = {}): this {
    const r = rng(seed);
    for (let e = 0; e < s; e += every) {
      this.points.push(pt(this.x + (r() - 0.5) * 2 * jitterM, this.y + (r() - 0.5) * 2 * jitterM, this.t, extra));
      this.t += every * 1000;
    }
    return this;
  }

  /** Travel to (x, y) at `mps`, a fix every `every` s. */
  go(x: number, y: number, mps: number, every = 10, extra: Partial<RawPoint> = {}): this {
    const d = Math.hypot(x - this.x, y - this.y);
    const steps = Math.max(1, Math.round(d / mps / every));
    const x0 = this.x;
    const y0 = this.y;
    for (let i = 1; i <= steps; i++) {
      this.t += every * 1000;
      this.points.push(pt(x0 + ((x - x0) * i) / steps, y0 + ((y - y0) * i) / steps, this.t, extra));
    }
    this.x = x;
    this.y = y;
    return this;
  }

  /** No fixes for `s` seconds (then teleport to x, y when given). */
  gap(s: number, x = this.x, y = this.y): this {
    this.t += s * 1000;
    this.x = x;
    this.y = y;
    return this;
  }

  /** One extra fix at an arbitrary position (doesn't move the builder). */
  glitch(dx: number, dy: number, afterS = 10, extra: Partial<RawPoint> = {}): this {
    this.t += afterS * 1000;
    this.points.push(pt(this.x + dx, this.y + dy, this.t, extra));
    return this;
  }
}

export const xy = (p: { lat: number; lon: number }): [number, number] => frame.toXY(p.lat, p.lon);
