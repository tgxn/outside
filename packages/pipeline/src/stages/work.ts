import type { PointFlag, RawPoint } from "../types";

/** A raw point on its way through the stages. */
export interface WorkPoint extends RawPoint {
  /** Effective accuracy: raw, or the preset's assumed accuracy. */
  eacc: number;
  /** Inside an "include" override: gates never drop it. */
  protect: boolean;
  /** Set by `speed` when the point follows an accepted long jump (metres). */
  jumpM?: number;
  /** Output position (smoothed or stay centroid); starts as the raw position. */
  outLat: number;
  outLon: number;
  state: "moving" | "stationary";
  seg: number;
}

export type Flags = PointFlag[];

export const round1 = (v: number): number => Math.round(v * 10) / 10;
