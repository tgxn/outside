// All importers, and the dispatch that splits an upload into one section per importer
// (docs/08-importers.md#registry-and-zip-dispatch).
import type { ImporterInfo } from "@outside/shared";
import { googleMapsPlaces, googleSavedLists } from "./google-places";
import { googleRecords } from "./google-records";
import { googleSemantic } from "./google-semantic";
import { googleTimelineDevice } from "./google-timeline-device";
import { csvPoints, geojson, kml } from "./geo-files";
import { outsideTrack } from "./outside-track";
import { owntracks } from "./owntracks";
import { fit, gpx, stravaExport, tcx } from "./workouts";
import type { FileProbe, Importer, ImportFile } from "./types";
import { probeFile } from "./util/files";

/** Order matters: sections run in this order, so device tracks exist before visits attach to them. */
export const IMPORTERS: readonly Importer[] = [
  outsideTrack,
  googleRecords,
  googleSemantic,
  googleTimelineDevice,
  googleMapsPlaces,
  googleSavedLists,
  owntracks,
  stravaExport,
  fit,
  gpx,
  tcx,
  kml,
  geojson,
  csvPoints,
];

const BY_ID = new Map(IMPORTERS.map((i) => [i.id, i]));

export function getImporter(id: string): Importer | undefined {
  return BY_ID.get(id);
}

export function importerInfo(i: Importer): ImporterInfo {
  return { id: i.id, label: i.label, produces: i.produces, howTo: i.howTo, options: i.options ?? [] };
}

/** Minimum detect() score for a file to be picked up automatically. */
export const DETECT_THRESHOLD = 0.5;

export interface PlannedSection {
  importerId: string;
  files: ImportFile[];
}

/** Give each file to the importer that scores it highest; files nobody wants are returned as `unknown`. */
export async function planSections(
  files: ImportFile[],
): Promise<{ sections: PlannedSection[]; unknown: ImportFile[] }> {
  const probes: FileProbe[] = [];
  for (const f of files) probes.push(await probeFile(f));
  const groups = new Map<string, ImportFile[]>();
  const unknown: ImportFile[] = [];
  for (const p of probes) {
    let best: { id: string; score: number } | null = null;
    for (const imp of IMPORTERS) {
      const score = imp.detect(p, probes);
      if (score >= DETECT_THRESHOLD && (!best || score > best.score)) best = { id: imp.id, score };
    }
    const f: ImportFile = { relPath: p.relPath, absPath: p.absPath, size: p.size };
    if (!best) unknown.push(f);
    else (groups.get(best.id) ?? groups.set(best.id, []).get(best.id)!).push(f);
  }
  const sections = [...groups.entries()]
    .map(([importerId, fs]) => ({ importerId, files: fs.sort((a, b) => a.relPath.localeCompare(b.relPath)) }))
    .sort(
      (a, b) => IMPORTERS.findIndex((i) => i.id === a.importerId) - IMPORTERS.findIndex((i) => i.id === b.importerId),
    );
  return { sections, unknown };
}
