// Watch and fitness-tracker imports: GPX, TCX, FIT and Strava bulk exports.
// Each workout becomes an activity on a per-device track, with its points; heart rate, cadence and power
// become the importing user's health records (docs/adr/0022-fixes-readings-and-health.md).
import path from "node:path";
import type { ImporterHowTo, ImporterOption } from "@outside/shared";
import { parse as parseCsv } from "csv-parse/sync";
import type { FileProbe, Importer, ImportFile, RunContext } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { readText, throwIfAborted } from "../util/files";
import { activityKey, healthSeries, normaliseSport } from "../util/workout";
import { parseFit, parseGpx, parserFor, parseTcx, type Parsed } from "./parsers";

const CHUNK = 5000;

interface WorkoutDef {
  id: string;
  label: string;
  howTo: ImporterHowTo;
  options?: ImporterOption[];
  detect: Importer["detect"];
  parse(f: ImportFile, options: RunContext["options"]): Promise<Parsed>;
}

function workoutImporter(def: WorkoutDef): Importer {
  return {
    id: def.id,
    label: def.label,
    produces: ["activities", "points", "features", "health"],
    sourceType: "watch",
    howTo: def.howTo,
    options: def.options,
    detect: def.detect,
    async analyse(files, ctx) {
      const a = new AnalysisBuilder("watch");
      const defaults = Object.fromEntries((def.options ?? []).map((o) => [o.key, o.default ?? ""]));
      let i = 0;
      for (const f of files) {
        throwIfAborted(ctx.signal);
        ctx.progress({ phase: "analysing", rows: ++i });
        let parsed: Parsed;
        try {
          parsed = await def.parse(f, defaults);
        } catch (err) {
          a.count("skipped");
          a.warn(`${f.relPath}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        for (const w of parsed.workouts) {
          const src = a.source(w.sourceKey, w.sourceLabel);
          for (const p of w.points) a.point(w.sourceKey, w.sourceLabel, p.ts, p.lon, p.lat);
          if (w.activity) {
            src.activities = (src.activities ?? 0) + 1;
            a.range(src, w.activity.startTs, w.activity.endTs);
            a.count("activities");
          }
        }
        if (parsed.features.length > 0) a.count("features", parsed.features.length);
      }
      return a.build();
    },
    async run(files, sink, ctx) {
      let i = 0;
      for (const f of files) {
        throwIfAborted(ctx.signal);
        ctx.progress({ phase: "importing", rows: ++i });
        let parsed: Parsed;
        try {
          parsed = await def.parse(f, ctx.options);
        } catch (err) {
          sink.rejected("unreadable_file", `${f.relPath}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        for (const w of parsed.workouts) {
          for (let j = 0; j < w.points.length; j += CHUNK) await sink.points(w.sourceKey, w.points.slice(j, j + CHUNK));
          for (let j = 0; j < w.readings.length; j += CHUNK)
            await sink.readings(w.sourceKey, w.readings.slice(j, j + CHUNK));
          if (w.activity) {
            await sink.activity(w.sourceKey, w.activity);
            const health = healthSeries(w.samples, activityKey(w.activity));
            if (health.length > 0) await sink.health(w.sourceKey, health);
          }
        }
        // Untimed routes, waypoints and tracks: one collection per file, in a folder named after the format.
        if (parsed.features.length > 0)
          await sink.features(
            { folder: def.id.toUpperCase(), collection: parsed.mapName, placeSource: def.id },
            parsed.features,
          );
      }
    },
  };
}

const xmlRoot = (f: FileProbe, root: string): boolean => new RegExp(`<(\\w+:)?${root}[\\s>]`).test(f.text);

export const gpx = workoutImporter({
  id: "gpx",
  label: "GPX tracks, routes & waypoints",
  howTo: {
    source: "Most apps and devices: Garmin Connect, Strava, Komoot, OsmAnd, hiking and GPS logger apps",
    files: ".gpx files (or .gpx.gz)",
    notes: [
      "Timed tracks become activities with their points (heart rate, cadence and power go to your health data).",
      "Routes, waypoints and tracks without times go to a collection named after the file, in the “GPX” folder (waypoints become places there); choose “Collection” to import everything that way.",
    ],
    verified: false,
  },
  options: [
    {
      key: "as",
      label: "Import as",
      type: "enum",
      values: [
        { value: "points", label: "Track points & activities" },
        { value: "collection", label: "Collection" },
      ],
      default: "points",
    },
  ],
  detect: (f) => (f.ext === "gpx" && xmlRoot(f, "gpx") ? 0.95 : f.ext === "gpx" ? 0.6 : 0),
  parse: (f, o) => parseGpx(f, o.as === "collection"),
});

export const tcx = workoutImporter({
  id: "tcx",
  label: "TCX workouts (Garmin Training Center)",
  howTo: {
    source: "Garmin Connect (Export to TCX), older Garmin devices, Polar, TrainingPeaks",
    files: ".tcx files (or .tcx.gz)",
    notes: ["Laps are counted; heart rate, cadence and power go to your health data."],
    verified: false,
  },
  detect: (f) =>
    f.ext === "tcx" || xmlRoot(f, "TrainingCenterDatabase") ? (xmlRoot(f, "TrainingCenterDatabase") ? 0.95 : 0.6) : 0,
  parse: (f) => parseTcx(f),
});

const isFitHeader = (head: Buffer): boolean => head.length >= 12 && head.subarray(8, 12).toString("latin1") === ".FIT";

export const fit = workoutImporter({
  id: "fit",
  label: "FIT activities (Garmin, Wahoo, Coros, Suunto…)",
  howTo: {
    source:
      "The watch itself (GARMIN/Activity folder over USB), Garmin Connect “Export original”, Wahoo, Coros, Suunto, Zwift",
    files: ".fit files (or .fit.gz)",
    notes: ["Each watch (by manufacturer and serial number) becomes its own track."],
    verified: false,
  },
  detect: (f) => (isFitHeader(f.head) ? 0.95 : 0),
  parse: (f) => parseFit(f),
});

// ---------------------------------------------------------------------------------------------
// Strava bulk export: activities.csv + activities/<id>.(gpx|tcx|fit)[.gz]

interface StravaRow {
  "Activity ID"?: string;
  "Activity Name"?: string;
  "Activity Type"?: string;
  "Activity Description"?: string;
  Filename?: string;
}

const isStravaCsv = (f: FileProbe): boolean =>
  f.name === "activities.csv" && /Activity ID/.test(f.text) && /Activity Type/.test(f.text);

/** "export_123/activities/456.fit.gz" belongs to the activities.csv in "export_123/". */
const exportRoot = (relPath: string): string => {
  const i = relPath.toLowerCase().lastIndexOf("activities/");
  if (i >= 0) return relPath.slice(0, i);
  const dir = path.posix.dirname(relPath);
  return dir === "." ? "" : `${dir}/`;
};

async function stravaIndex(files: ImportFile[]): Promise<Map<string, StravaRow>> {
  const rows = new Map<string, StravaRow>();
  for (const f of files.filter((x) => /(^|\/)activities\.csv$/i.test(x.relPath))) {
    const root = exportRoot(f.relPath);
    const parsed = parseCsv(await readText(f), {
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      relax_quotes: true,
    }) as StravaRow[];
    for (const r of parsed) if (r.Filename) rows.set(`${root}${r.Filename}`.toLowerCase(), r);
  }
  return rows;
}

async function parseStrava(f: ImportFile, index: Map<string, StravaRow>): Promise<Parsed> {
  const parser = parserFor(f.relPath);
  if (!parser) throw new Error("not an activity file");
  const parsed = await parser(f);
  const row = index.get(f.relPath.toLowerCase());
  for (const w of parsed.workouts) {
    w.sourceKey = "strava";
    w.sourceLabel = "Strava";
    if (w.activity && row) {
      w.activity.name = row["Activity Name"] || w.activity.name;
      w.activity.sport = normaliseSport(row["Activity Type"] ?? w.activity.sport);
      if (row["Activity ID"]) w.activity.externalId = `strava:${row["Activity ID"]}`;
      w.activity.stats = {
        ...w.activity.stats,
        stravaType: row["Activity Type"],
        description: row["Activity Description"] || undefined,
      };
    }
  }
  return parsed;
}

const stravaDef: Omit<WorkoutDef, "parse"> = {
  id: "strava-export",
  label: "Strava bulk export",
  howTo: {
    source: "strava.com → Settings → My Account → Download or Delete Your Account → Request your archive",
    files: "The export zip (activities.csv plus the activities/ folder)",
    notes: ["Activity names and types come from activities.csv; everything lands on one “Strava” track."],
    verified: false,
  },
  detect: (f, all) => {
    if (isStravaCsv(f)) return 0.97;
    if (/(^|\/)activities\/[^/]+\.(gpx|tcx|fit)(\.gz)?$/i.test(f.relPath)) {
      const root = exportRoot(f.relPath);
      if (all.some((o) => isStravaCsv(o) && exportRoot(o.relPath) === root)) return 0.97;
    }
    return 0;
  },
};

const activityFiles = (files: ImportFile[]): ImportFile[] => files.filter((f) => parserFor(f.relPath) !== null);

/** Strava needs activities.csv read first, so each call builds the generic importer around that index. */
async function withStravaIndex(files: ImportFile[]): Promise<Importer> {
  const index = await stravaIndex(files);
  return workoutImporter({ ...stravaDef, parse: (f) => parseStrava(f, index) });
}

export const stravaExport: Importer = {
  ...workoutImporter({ ...stravaDef, parse: () => Promise.reject(new Error("needs activities.csv")) }),
  async analyse(files, ctx) {
    return (await withStravaIndex(files)).analyse(activityFiles(files), ctx);
  },
  async run(files, sink, ctx) {
    return (await withStravaIndex(files)).run(activityFiles(files), sink, ctx);
  },
};
