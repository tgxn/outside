import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IngestPoint } from "@outside/shared";
import type {
  GeoFeature,
  ImportContext,
  ImportFile,
  ImportSink,
  MapRequestItem,
  NormalisedActivity,
  NormalisedPlace,
  NormalisedSegment,
  RunContext,
} from "../src/types";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

/** Every file under fixtures/<dir>, as ImportFiles with paths relative to that folder. */
export async function fixtureFiles(dir: string): Promise<ImportFile[]> {
  const root = path.join(FIXTURES, dir);
  const out: ImportFile[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) await walk(abs);
      else
        out.push({
          relPath: path.relative(root, abs).split(path.sep).join("/"),
          absPath: abs,
          size: (await stat(abs)).size,
        });
    }
  };
  await walk(root);
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export const fixturePath = (...p: string[]): string => path.join(FIXTURES, ...p);

export function ctx(options: RunContext["options"] = {}): RunContext & ImportContext {
  return {
    signal: new AbortController().signal,
    progress: () => undefined,
    log: { info: () => undefined, warn: () => undefined },
    options,
    filter: {},
  };
}

/** In-memory sink that records everything an importer emits. */
export class MemorySink implements ImportSink {
  points_ = new Map<string, IngestPoint[]>();
  segments_: { key: string | null; seg: NormalisedSegment }[] = [];
  activities: { key: string; a: NormalisedActivity }[] = [];
  places_: NormalisedPlace[] = [];
  features_ = new Map<string, GeoFeature[]>();
  unresolved_: { label: string; reason: string }[] = [];
  maps_: { name: string; items: MapRequestItem[] }[] = [];
  rejected_: { reason: string; detail?: string }[] = [];

  async points(key: string, batch: IngestPoint[]) {
    this.points_.set(key, [...(this.points_.get(key) ?? []), ...batch]);
  }
  async segments(key: string | null, batch: NormalisedSegment[]) {
    for (const seg of batch) this.segments_.push({ key, seg });
  }
  async activity(key: string, a: NormalisedActivity) {
    this.activities.push({ key, a });
  }
  async places(batch: NormalisedPlace[]) {
    this.places_.push(...batch);
  }
  async features(name: string, batch: GeoFeature[]) {
    this.features_.set(name, [...(this.features_.get(name) ?? []), ...batch]);
  }
  async map(name: string, items: MapRequestItem[]) {
    this.maps_.push({ name, items });
  }
  unresolved(label: string, reason: string) {
    this.unresolved_.push({ label, reason });
  }
  rejected(reason: string, detail?: string) {
    this.rejected_.push({ reason, detail });
  }
  allPoints(): IngestPoint[] {
    return [...this.points_.values()].flat();
  }
}
