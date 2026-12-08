import chain from "stream-chain";
import { none } from "stream-chain/defs.js";
import Assembler from "stream-json/assembler.js";
import { parser } from "stream-json";
import { pick } from "stream-json/filters/pick.js";
import type { Token } from "stream-json/parser.js";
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

/** One top-level member of a JSON object (see `jsonMembers`). */
export interface JsonMember {
  key: string;
  /** The member's value, or for an array, one of its elements. */
  value: unknown;
  /** True when `value` is an element of the top-level array `key`. */
  item: boolean;
}

/**
 * Stream a JSON object's top-level members in one pass, in file order: scalars and objects whole,
 * arrays one element at a time. A file with several large arrays is read once, in bounded memory.
 */
export async function* jsonMembers(file: ImportFile, onBytes?: (n: number) => void): AsyncGenerator<JsonMember> {
  let depth = 0; // containers open around the current token (root object = 1, a top-level array = 2)
  let key = "";
  let asm: Assembler | null = null;
  let item = false;
  const scalar = (value: unknown): JsonMember | typeof none =>
    depth === 1 || depth === 2 ? { key, value, item: depth === 2 } : none;

  // Runs once per token inside the stream, so only finished members cross into the loop below.
  const step = (t: Token): JsonMember | typeof none => {
    if (asm) {
      asm.consume(t);
      if (!asm.done) return none;
      const value = asm.current;
      asm = null;
      return { key, value, item };
    }
    switch (t.name) {
      case "startObject":
      case "startArray":
        if (depth === 0 && t.name === "startArray") throw new Error("Expected a JSON object, found an array");
        if (depth === 0 || (depth === 1 && t.name === "startArray")) {
          depth++;
          return none;
        }
        // An object member, or an array element that is itself an object or array: assemble it whole.
        item = depth === 2;
        asm = new Assembler();
        asm.consume(t);
        return none;
      case "endObject":
      case "endArray":
        depth--;
        return none;
      case "keyValue":
        if (depth === 1) key = t.value;
        return none;
      case "stringValue":
        return scalar(t.value);
      case "numberValue":
        return scalar(Number(t.value));
      case "nullValue":
        return scalar(null);
      case "trueValue":
        return scalar(true);
      case "falseValue":
        return scalar(false);
      default:
        return none;
    }
  };

  const pipeline = chain([openFile(file, onBytes), parser({ streamValues: false }), step] as Parameters<
    typeof chain
  >[0]);
  try {
    for await (const m of pipeline as AsyncIterable<JsonMember>) yield m;
  } finally {
    pipeline.destroy();
  }
}
