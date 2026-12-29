// What someone sees of a track shared with them (docs/adr/0023-read-only-shares.md): position, time,
// speed, altitude and heading always; everything else only if the share shows it. Every endpoint that
// serves a track's data passes it through here. Health data isn't handled: it's only ever read by its
// owner.
import {
  isShared,
  type LivePosition,
  metricInfo,
  METRICS,
  type PointDetail,
  type PointFlagOut,
  type PointsResponse,
  type RawPointOut,
  type ReadingData,
  type SegmentOut,
  type TrackContents,
} from "@outside/shared";

/** `null`: everything (the owner). Otherwise the `SHARE_OPTIONS` keys the share shows. */
export type Visibility = ReadonlySet<string> | null;

/** A share's own choice, or the owner's default while it has none. */
export const shareVisibility = (own: string[] | null, defaults: string[]): Visibility => new Set(own ?? defaults);

const sees = (v: Visibility, key: string): boolean => v === null || isShared(key, v);

type Point = PointsResponse["points"][number];

export function visiblePoints(v: Visibility, points: Point[]): Point[] {
  if (v === null) return points;
  const acc = sees(v, "acc");
  const src = sees(v, "src");
  const batt = sees(v, "batt");
  return points.map((p) => ({
    ...p,
    acc: acc ? p.acc : null,
    src: src ? p.src : null,
    batt: batt ? p.batt : null,
  }));
}

export function visibleRawPoints(v: Visibility, points: RawPointOut[]): RawPointOut[] {
  if (v === null) return points;
  const act = sees(v, "act");
  const extra = sees(v, "extra");
  const shown = visiblePoints(v, points) as RawPointOut[];
  return shown.map((p) => ({
    ...p,
    act: act ? p.act : null,
    actConf: act ? p.actConf : null,
    receivedAt: extra ? p.receivedAt : null,
    extra: extra ? p.extra : null,
  }));
}

/** Why a point was flagged is the owner's: the details quote its accuracy and when it arrived. */
export const visibleFlags = <T extends Pick<PointFlagOut, "detail">>(v: Visibility, flags: T[]): T[] =>
  v === null ? flags : flags.map((f) => ({ ...f, detail: null }));

export function visibleDetail(v: Visibility, d: PointDetail): PointDetail {
  if (v === null) return d;
  const acc = sees(v, "acc");
  const act = sees(v, "act");
  const extra = sees(v, "extra");
  return {
    ...d,
    raw: {
      ...d.raw,
      acc: acc ? d.raw.acc : null,
      vacc: sees(v, "vacc") ? d.raw.vacc : null,
      src: sees(v, "src") ? d.raw.src : null,
      act: act ? d.raw.act : null,
      actConf: act ? d.raw.actConf : null,
      receivedAt: extra ? d.raw.receivedAt : null,
      extra: extra ? d.raw.extra : null,
    },
    readings: d.readings.filter((r) => seesReading(v, r.key)),
    health: [],
    flags: visibleFlags(v, d.flags),
    segment: d.segment && visibleSegment(v, d.segment),
    import: extra ? d.import : null,
  };
}

const seesReading = (v: Visibility, key: string): boolean =>
  v === null || (metricInfo(key)?.store === "reading" && isShared(key, v));

/** A reading without the keys the share doesn't show; null if that leaves nothing. */
export function visibleReading(v: Visibility, data: ReadingData): ReadingData | null {
  if (v === null) return data;
  const shown = Object.entries(data).filter(([k]) => seesReading(v, k));
  return shown.length > 0 ? Object.fromEntries(shown) : null;
}

/** How a trip was made is activity; where and when are the track's own. */
export const visibleSegment = <T extends Pick<SegmentOut, "mode">>(v: Visibility, s: T): T =>
  sees(v, "act") ? s : { ...s, mode: null };

export const visibleLive = (v: Visibility, p: LivePosition): LivePosition =>
  v === null ? p : { ...p, acc: sees(v, "acc") ? p.acc : null, batt: sees(v, "batt") ? p.batt : null };

export const visibleContents = (v: Visibility, c: TrackContents): TrackContents =>
  v === null
    ? c
    : {
        ...c,
        readings: Object.keys(METRICS).some((k) => seesReading(v, k)) ? c.readings : null,
        imports: sees(v, "extra") ? c.imports : null,
      };
