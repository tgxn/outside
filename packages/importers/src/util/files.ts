import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { createGunzip, gunzipSync } from "node:zlib";
import type { FileProbe, ImportFile } from "../types";

const HEAD_BYTES = 64 * 1024;

export function baseName(relPath: string): { name: string; ext: string; gz: boolean } {
  let name = path.posix.basename(relPath).toLowerCase();
  const gz = name.endsWith(".gz");
  if (gz) name = name.slice(0, -3);
  const dot = name.lastIndexOf(".");
  return { name, ext: dot >= 0 ? name.slice(dot + 1) : "", gz };
}

/** Read the first 64 KB (decompressed for .gz) so importers can sniff the format. */
export async function probeFile(f: ImportFile): Promise<FileProbe> {
  const { name, ext, gz } = baseName(f.relPath);
  const fh = await open(f.absPath, "r");
  let head: Buffer;
  try {
    const buf = Buffer.alloc(Math.min(HEAD_BYTES, f.size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    head = buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
  if (gz) {
    try {
      head = gunzipSync(head, { finishFlush: 2 /* Z_SYNC_FLUSH: tolerate a truncated stream */ }).subarray(
        0,
        HEAD_BYTES,
      );
    } catch {
      head = Buffer.alloc(0);
    }
  }
  return { ...f, name, ext, gz, head, text: head.toString("utf8") };
}

/** A byte stream of the file, decompressed when it ends in .gz. `onBytes` counts raw bytes read. */
export function openFile(f: ImportFile, onBytes?: (n: number) => void): Readable {
  const raw = createReadStream(f.absPath, { highWaterMark: 1 << 20 });
  if (onBytes) raw.on("data", (chunk) => onBytes((chunk as Buffer).length));
  return baseName(f.relPath).gz ? raw.pipe(createGunzip()) : raw;
}

export async function readText(f: ImportFile): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of openFile(f)) chunks.push(c as Buffer);
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/^\uFEFF/, "");
}

export async function readJson<T = unknown>(f: ImportFile): Promise<T> {
  return JSON.parse(await readText(f)) as T;
}

/** Tracks bytes read across files for progress reporting. */
export class ByteCounter {
  done = 0;
  constructor(readonly total: number) {}
  add = (n: number): void => {
    this.done += n;
  };
}

export const totalSize = (files: ImportFile[]): number => files.reduce((s, f) => s + f.size, 0);

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Import cancelled");
}
