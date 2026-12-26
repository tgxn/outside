// Workout file parsers (GPX, TCX, FIT). Each returns workouts (activity + timed points) and any
// untimed geometry (routes, waypoints) as a collection. docs/08-importers.md#watches-and-fitness-trackers
import path from "node:path";
import { Decoder, Stream } from "@garmin/fitsdk";
import type { DeviceReading, IngestPoint } from "@outside/shared";
import type { GeoFeature, ImportFile } from "../types";
import { openFile } from "../util/files";
import { compact, parseTime, point, semicircles, validLatLon } from "../util/geo";
import { activityFromPoints, metrics, normaliseSport, type SensorSample, type Workout } from "../util/workout";
import { child, descendants, find, kids, numOf, parseXmlFile, textOf, type XmlNode } from "../util/xml";

export interface Parsed {
  workouts: Workout[];
  features: GeoFeature[];
  /** Name of the collection `features` go into (everything, as a collection). */
  mapName: string;
}

const fileTitle = (f: ImportFile): string =>
  path.posix.basename(f.relPath).replace(/(\.(gpx|tcx|fit|kml|kmz|json|geojson))?(\.gz)?$/i, "");

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "unknown";

// ---------------------------------------------------------------------------------------------
// GPX

/** A point's sensor values: the body's (hr, cad, power) and the device's (temp). */
function gpxSensors(pt: XmlNode): { body?: Record<string, number>; device?: Record<string, number> } {
  const ext = child(pt, "extensions");
  if (!ext) return {};
  const get = (...names: string[]) => {
    for (const n of names) {
      const d = descendants(ext, n)[0];
      const v = numOf(d);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  return {
    body: metrics({
      hr: get("hr", "heartrate"),
      cad: get("cad", "cadence"),
      power: get("power", "PowerInWatts"),
    }),
    device: metrics({ temp: get("atemp", "temp", "wtemp") }),
  };
}

/** Add a record's body sensors to `samples`, if it has any. */
function addSample(samples: SensorSample[], ts: number, values: Record<string, number> | undefined): void {
  if (values) samples.push({ ts, ...values });
}

function gpxPoint(pt: XmlNode): IngestPoint | null {
  const lat = Number(pt.attrs.lat);
  const lon = Number(pt.attrs.lon);
  const ts = parseTime(textOf(pt, "time"));
  if (ts === null || !validLatLon(lat, lon)) return null;
  const speed = numOf(find(child(pt, "extensions"), "speed"));
  return point({ ts, lat, lon, alt: numOf(pt, "ele"), spd: speed, src: "gps", metrics: gpxSensors(pt).device });
}

const coordsOf = (pts: XmlNode[]): [number, number][] =>
  pts
    .map((p) => [Number(p.attrs.lon), Number(p.attrs.lat)] as [number, number])
    .filter(([lon, lat]) => validLatLon(lat, lon));

export async function parseGpx(f: ImportFile, layerOnly = false): Promise<Parsed> {
  const root = await parseXmlFile(f);
  const gpx = child(root, "gpx");
  const creator = gpx?.attrs.creator?.trim() || "GPX files";
  const meta = child(gpx, "metadata");
  const mapName = textOf(meta, "name") ?? fileTitle(f);
  const features: GeoFeature[] = [];
  const workouts: Workout[] = [];

  for (const trk of kids(gpx, "trk")) {
    const name = textOf(trk, "name") ?? textOf(meta, "name") ?? fileTitle(f);
    const segs = kids(trk, "trkseg");
    const pts = segs.flatMap((s) => kids(s, "trkpt"));
    const timed = layerOnly ? [] : pts.map(gpxPoint).filter((p): p is IngestPoint => p !== null);
    if (timed.length >= 2) {
      const samples: SensorSample[] = [];
      for (const pt of pts) {
        const ts = parseTime(textOf(pt, "time"));
        if (ts !== null) addSample(samples, ts, gpxSensors(pt).body);
      }
      workouts.push({
        sourceKey: `gpx:${slug(creator)}`,
        sourceLabel: creator,
        points: timed,
        samples,
        readings: [],
        activity: activityFromPoints(
          timed,
          {
            name,
            sport: normaliseSport(textOf(trk, "type")),
            sourceFile: f.relPath,
            stats: compact({ type: textOf(trk, "type") }),
          },
          samples,
        ),
      });
    } else {
      for (const s of segs) {
        const c = coordsOf(kids(s, "trkpt"));
        if (c.length >= 2)
          features.push({
            geometry: { type: "LineString", coordinates: c },
            properties: compact({ name, kind: "track" }),
          });
      }
    }
  }
  for (const rte of kids(gpx, "rte")) {
    const c = coordsOf(kids(rte, "rtept"));
    if (c.length >= 2)
      features.push({
        geometry: { type: "LineString", coordinates: c },
        properties: compact({ name: textOf(rte, "name"), kind: "route" }),
      });
  }
  for (const w of kids(gpx, "wpt")) {
    const c = coordsOf([w]);
    if (c.length === 1)
      features.push({
        geometry: { type: "Point", coordinates: c[0] },
        properties: compact({
          name: textOf(w, "name"),
          description: textOf(w, "desc"),
          ele: numOf(w, "ele"),
          kind: "waypoint",
        }),
      });
  }
  return { workouts, features, mapName };
}

// ---------------------------------------------------------------------------------------------
// TCX

export async function parseTcx(f: ImportFile): Promise<Parsed> {
  const root = await parseXmlFile(f);
  const db = child(root, "TrainingCenterDatabase");
  const workouts: Workout[] = [];
  for (const act of descendants(db ?? root, "Activity")) {
    const creator = child(act, "Creator");
    const device = textOf(creator, "Name") ?? "TCX files";
    const unit = textOf(creator, "UnitId");
    const points: IngestPoint[] = [];
    const samples: SensorSample[] = [];
    const readings: DeviceReading[] = [];
    let distance = 0;
    let time = 0;
    let calories = 0;
    const laps = kids(act, "Lap");
    for (const lap of laps) {
      distance += numOf(lap, "DistanceMeters") ?? 0;
      time += numOf(lap, "TotalTimeSeconds") ?? 0;
      calories += numOf(lap, "Calories") ?? 0;
      for (const tp of descendants(lap, "Trackpoint")) {
        const pos = child(tp, "Position");
        const lat = numOf(pos, "LatitudeDegrees");
        const lon = numOf(pos, "LongitudeDegrees");
        const ts = parseTime(textOf(tp, "Time"));
        if (ts === null) continue;
        const tpx = find(child(tp, "Extensions"), "TPX");
        addSample(
          samples,
          ts,
          metrics({
            hr: numOf(child(tp, "HeartRateBpm"), "Value"),
            cad: numOf(tp, "Cadence") ?? numOf(tpx, "RunCadence"),
            power: numOf(tpx, "Watts"),
          }),
        );
        const device = metrics({ dist: numOf(tp, "DistanceMeters") });
        if (lat === undefined || lon === undefined || !validLatLon(lat, lon)) {
          if (device) readings.push({ ts, data: device });
          continue;
        }
        points.push(
          point({
            ts,
            lat,
            lon,
            alt: numOf(tp, "AltitudeMeters"),
            spd: numOf(tpx, "Speed"),
            src: "gps",
            metrics: device,
          }),
        );
      }
    }
    const id = textOf(act, "Id");
    const start = parseTime(id) ?? parseTime(laps[0]?.attrs.StartTime);
    const base = {
      externalId: id ? `tcx:${id}` : null,
      name: textOf(act, "Notes") ?? fileTitle(f),
      sport: normaliseSport(act.attrs.Sport),
      distanceM: distance || null,
      durationS: time || null,
      sourceFile: f.relPath,
      stats: compact({ sport: act.attrs.Sport, laps: laps.length, calories: calories || undefined }),
    };
    const activity =
      activityFromPoints(points, base, samples) ??
      (start !== null ? { ...base, startTs: start, endTs: start + time * 1000 } : null);
    workouts.push({
      sourceKey: `tcx:${slug(device)}${unit ? `:${unit}` : ""}`,
      sourceLabel: device,
      activity,
      points,
      samples,
      readings,
    });
  }
  return { workouts, features: [], mapName: fileTitle(f) };
}

// ---------------------------------------------------------------------------------------------
// FIT

interface FitRecord {
  timestamp?: Date;
  positionLat?: number;
  positionLong?: number;
  altitude?: number;
  enhancedAltitude?: number;
  speed?: number;
  enhancedSpeed?: number;
  heartRate?: number;
  cadence?: number;
  power?: number;
  temperature?: number;
  distance?: number;
}

export async function readBytes(f: ImportFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of openFile(f)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function parseFit(f: ImportFile): Promise<Parsed> {
  const stream = Stream.fromBuffer(new Uint8Array(await readBytes(f)));
  if (!Decoder.isFIT(stream)) throw new Error(`${f.relPath} is not a FIT file`);
  const { messages, errors } = new Decoder(stream).read({ convertDateTimesToDates: true, convertTypesToStrings: true });
  if (errors.length > 0 && !messages.recordMesgs?.length && !messages.sessionMesgs?.length) {
    throw new Error(`${f.relPath}: ${errors[0]!.message}`);
  }
  const fileId = messages.fileIdMesgs?.[0] as
    | {
        manufacturer?: string | number;
        serialNumber?: number;
        garminProduct?: string | number;
        productName?: string;
        product?: number;
      }
    | undefined;
  const manufacturer = String(fileId?.manufacturer ?? "unknown");
  const product =
    fileId?.productName ?? (fileId?.garminProduct !== undefined ? String(fileId.garminProduct) : undefined);
  const serial = fileId?.serialNumber;
  const label = [manufacturer.charAt(0).toUpperCase() + manufacturer.slice(1), product].filter(Boolean).join(" ");

  const points: IngestPoint[] = [];
  const samples: SensorSample[] = [];
  const readings: DeviceReading[] = [];
  for (const r of (messages.recordMesgs ?? []) as FitRecord[]) {
    if (!r.timestamp) continue;
    const ts = r.timestamp.getTime();
    addSample(samples, ts, metrics({ hr: r.heartRate, cad: r.cadence, power: r.power }));
    const device = metrics({ temp: r.temperature, dist: r.distance });
    const lat = r.positionLat === undefined ? NaN : semicircles(r.positionLat);
    const lon = r.positionLong === undefined ? NaN : semicircles(r.positionLong);
    if (!validLatLon(lat, lon)) {
      if (device) readings.push({ ts, data: device });
      continue;
    }
    points.push(
      point({
        ts,
        lat,
        lon,
        alt: r.enhancedAltitude ?? r.altitude,
        spd: r.enhancedSpeed ?? r.speed,
        src: "gps",
        metrics: device,
      }),
    );
  }
  const s = messages.sessionMesgs?.[0] as
    | {
        sport?: string;
        subSport?: string;
        startTime?: Date;
        totalElapsedTime?: number;
        totalTimerTime?: number;
        totalDistance?: number;
        totalAscent?: number;
        avgHeartRate?: number;
        maxHeartRate?: number;
        totalCalories?: number;
      }
    | undefined;
  const start = s?.startTime?.getTime() ?? points[0]?.ts;
  const base = {
    externalId: start !== undefined ? `fit:${serial ?? manufacturer}:${start}` : null,
    name: fileTitle(f),
    sport: normaliseSport(s?.subSport && s.subSport !== "generic" ? `${s.subSport} ${s.sport}` : s?.sport),
    distanceM: s?.totalDistance ?? null,
    durationS: s?.totalElapsedTime ?? null,
    movingS: s?.totalTimerTime ?? null,
    elevationGainM: s?.totalAscent ?? null,
    sourceFile: f.relPath,
    stats: compact({
      sport: s?.sport,
      subSport: s?.subSport,
      avgHr: s?.avgHeartRate,
      maxHr: s?.maxHeartRate,
      calories: s?.totalCalories,
      laps: messages.lapMesgs?.length,
    }),
  };
  const activity =
    activityFromPoints(points, base, samples) ??
    (start !== undefined ? { ...base, startTs: start, endTs: start + (s?.totalElapsedTime ?? 0) * 1000 } : null);
  return {
    workouts: [
      {
        sourceKey: `fit:${slug(manufacturer)}:${serial ?? "unknown"}`,
        sourceLabel: label || "FIT files",
        activity,
        points,
        samples,
        readings,
      },
    ],
    features: [],
    mapName: fileTitle(f),
  };
}

/** Pick a parser by extension (".gz" allowed). */
export function parserFor(relPath: string): ((f: ImportFile) => Promise<Parsed>) | null {
  const p = relPath.toLowerCase().replace(/\.gz$/, "");
  if (p.endsWith(".gpx")) return (f) => parseGpx(f);
  if (p.endsWith(".tcx")) return parseTcx;
  if (p.endsWith(".fit")) return parseFit;
  return null;
}
