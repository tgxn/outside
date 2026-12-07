import chain from "stream-chain";
import { parser } from "stream-json";
import { pick } from "stream-json/filters/pick.js";
import { streamArray } from "stream-json/streamers/stream-array.js";
import type { ImportFile } from "../types";
import { openFile } from "./files";

/**
 * Stream the elements of one array inside a (possibly multi-GB) JSON file, one object at a time.
 * `path` is the property holding the array ("locations"), or null for a top-level array.
 * `streamValues: false` makes the parser emit whole values, which is about 3× faster.
 */
export async function* jsonArrayItems<T = unknown>(
  file: ImportFile,
  path: string | null,
  onBytes?: (n: number) => void,
): AsyncGenerator<T> {
  const stages: unknown[] = [openFile(file, onBytes), parser({ streamValues: false })];
  if (path) stages.push(pick({ filter: path }));
  stages.push(streamArray());
  const pipeline = chain(stages as Parameters<typeof chain>[0]);
  try {
    for await (const item of pipeline as AsyncIterable<{ key: number; value: T }>) yield item.value;
  } finally {
    pipeline.destroy();
  }
}
