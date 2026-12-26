// Importer contract (docs/08-importers.md#interface). Importers only parse and normalise; the
// server's sink decides tracks, de-duplication and writes.
import type {
  DeviceReading,
  HealthRecordData,
  ImportAnalysis,
  ImporterHowTo,
  ImporterOption,
  ImportProgress,
  ImportRecordKind,
  IngestPoint,
  MarkerIcon,
  TrackSourceType,
} from "@outside/shared";

/** A file on disk, already extracted if it came from a zip. */
export interface ImportFile {
  /** Path inside the upload, with "/" separators (zip entries keep their folders). */
  relPath: string;
  absPath: string;
  size: number;
}

/** What detect() sees: the file plus the start of its (decompressed) content. */
export interface FileProbe extends ImportFile {
  /** Lower-cased basename without a trailing ".gz". */
  name: string;
  /** Lower-cased extension without the dot and without ".gz", e.g. "json", "fit". */
  ext: string;
  gz: boolean;
  /** First 64 KB, decompressed. */
  head: Buffer;
  /** `head` as UTF-8 text. */
  text: string;
}

export interface GeoGeometry {
  type: "Point" | "LineString" | "Polygon" | "MultiPoint" | "MultiLineString" | "MultiPolygon";
  coordinates: unknown;
}

export interface GeoFeature {
  geometry: GeoGeometry;
  properties: Record<string, unknown>;
  /** How the source draws it, in our terms (e.g. a My Maps pin's colour and icon); becomes its own style. */
  style?: { color?: string; icon?: MarkerIcon };
}

export interface NormalisedPlace {
  name: string;
  notes?: string | null;
  lat: number;
  lon: number;
  radiusM?: number | null;
  /** e.g. "google-visit", "google-saved", "owntracks-waypoint". */
  source: string;
  /** Stable IDs from the source; `googlePlaceId` is used to de-duplicate. */
  externalIds?: Record<string, string>;
  /** Collections to put it in, by folder and name, created on demand. */
  collections?: { folder: string; collection: string }[];
  /** The source's own record for the place, kept whole (importers don't drop fields). */
  details?: Record<string, unknown>;
  /** When the source says it was saved, reviewed or labelled (epoch ms), if it says. */
  ts?: number | null;
  /** The marker's own style (e.g. a My Maps pin's colour and icon); unset follows its collection. */
  style?: { color?: string; icon?: MarkerIcon } | null;
}

/** The collection an untimed file's contents go into (docs/adr/0018-tracks-and-collections.md). */
export interface CollectionTarget {
  /** Folder, e.g. "My Maps". */
  folder: string;
  /** Collection, e.g. the file's name. */
  collection: string;
  /** `source` of the places its points become, e.g. "kml". */
  placeSource: string;
}

export interface NormalisedSegment {
  kind: "stay" | "move";
  startTs: number;
  endTs: number;
  geom?: GeoGeometry | null;
  mode?: string | null;
  modeConfidence?: number | null;
  distanceM?: number | null;
  /** The visited place, upserted first and linked by place_id. */
  place?: NormalisedPlace | null;
  stats?: Record<string, unknown>;
}

export interface NormalisedActivity {
  externalId?: string | null;
  name?: string | null;
  sport: string;
  startTs: number;
  endTs: number;
  distanceM?: number | null;
  durationS?: number | null;
  movingS?: number | null;
  elevationGainM?: number | null;
  stats?: Record<string, unknown>;
  sourceFile?: string | null;
}

/** What a file says about a track itself, beyond its data (an Outside track export). */
export interface TrackSettings {
  color?: string | null;
  icon?: string | null;
  /** A `ProcessingConfig` from the file: checked and normalised by the sink. */
  processing?: unknown;
  /** Other import source keys that should find this track (e.g. "google:deviceTag:123"). */
  origins?: string[];
  /** Manual corrections (track_overrides). */
  overrides?: { fromTs: number; toTs: number; action: "exclude" | "include"; note: string | null }[];
}

/** Where importers send records. Implemented by the server (apps/server/src/modules/imports/sink.ts). */
export interface ImportSink {
  /**
   * Settings for a source's track, from a file that describes the track (an Outside track export).
   * They apply only when this run creates the track; a track the source lands on that already existed
   * keeps its own. Call before the source's data.
   */
  trackSettings(sourceKey: string, s: TrackSettings): Promise<void>;
  points(sourceKey: string, batch: IngestPoint[]): Promise<void>;
  /** sourceKey null → the run's default target. */
  segments(sourceKey: string | null, batch: NormalisedSegment[]): Promise<void>;
  activity(sourceKey: string, a: NormalisedActivity): Promise<void>;
  /** Phone or watch readings that have no fix of their own (a point's `batt`, `metrics` … come with it). */
  readings(sourceKey: string, batch: DeviceReading[]): Promise<void>;
  /**
   * Heart rate, cadence, power: they go to the importing user, not the source's track
   * (docs/adr/0022-fixes-readings-and-health.md), but a skipped source's are skipped with it.
   */
  health(sourceKey: string, batch: HealthRecordData[]): Promise<void>;
  places(batch: NormalisedPlace[]): Promise<void>;
  /**
   * An untimed file's contents for one collection (created on first use). Points become places in it
   * (named by `properties.name`, notes from `description`, the whole record kept, `color` as their
   * style); lines and areas belong to it. Identical repeats count as duplicates.
   */
  features(target: CollectionTarget, batch: GeoFeature[]): Promise<void>;
  /** A record that can't be placed (e.g. a saved place without coordinates). */
  unresolved(label: string, reason: string): void;
  /** A record that's malformed. */
  rejected(reason: string, detail?: string): void;
}

export interface ImportLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

export interface ImportContext {
  signal: AbortSignal;
  /** Throttled by the caller; call as often as you like. */
  progress(p: ImportProgress): void;
  log: ImportLogger;
}

export interface RunContext extends ImportContext {
  options: Record<string, string | number | boolean>;
  /** Records outside [from, to] are dropped by the sink; importers may skip early. */
  filter: { from?: number; to?: number };
}

export interface Importer {
  id: string;
  label: string;
  produces: ImportRecordKind[];
  howTo: ImporterHowTo;
  options?: ImporterOption[];
  /** Track type suggested for new tracks from this importer. */
  sourceType: TrackSourceType;
  /** Processing preset for the tracks it creates, when the source type's default doesn't fit. */
  preset?: string;
  /** 0..1 confidence that this importer handles the file. `all` lets a file be judged in context. */
  detect(file: FileProbe, all: readonly FileProbe[]): number;
  /** Dry run: what's in the files. Must not write anything. */
  analyse(files: ImportFile[], ctx: ImportContext): Promise<ImportAnalysis>;
  run(files: ImportFile[], sink: ImportSink, ctx: RunContext): Promise<void>;
}
