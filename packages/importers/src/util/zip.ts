import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import type { ImportFile } from "../types";

export interface ExtractOptions {
  /** Stop when the extracted size would exceed this (zip-bomb guard). */
  maxBytes: number;
  signal?: AbortSignal;
}

/** Entries we never import: OS metadata. */
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => (err ? reject(err) : resolve(zip))),
  );
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) =>
    zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream))),
  );
}

/**
 * Extract a zip into `destDir` (files land at destDir/<entry path>). Rejects entries that would
 * escape destDir. Returns the extracted files with relPath = `<prefix>/<entry path>`.
 */
export async function extractZip(
  zipPath: string,
  destDir: string,
  prefix: string,
  opts: ExtractOptions,
): Promise<ImportFile[]> {
  const zip = await openZip(zipPath);
  const out: ImportFile[] = [];
  let total = 0;
  const root = path.resolve(destDir);
  await new Promise<void>((resolve, reject) => {
    const fail = (err: unknown) => {
      zip.close();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    zip.on("error", fail);
    zip.on("end", () => resolve());
    zip.on("entry", (entry: yauzl.Entry) => {
      void (async () => {
        if (opts.signal?.aborted) throw new Error("Import cancelled");
        const name = entry.fileName.replace(/\\/g, "/");
        if (name.endsWith("/") || JUNK.test(name)) return;
        const target = path.resolve(root, name);
        if (!target.startsWith(root + path.sep)) throw new Error(`Unsafe path in zip: ${name}`);
        total += entry.uncompressedSize;
        if (total > opts.maxBytes) throw new Error("Zip contents exceed the upload size limit");
        await mkdir(path.dirname(target), { recursive: true });
        await pipeline(await openEntry(zip, entry), createWriteStream(target));
        out.push({ relPath: `${prefix}/${name}`, absPath: target, size: entry.uncompressedSize });
      })().then(() => zip.readEntry(), fail);
    });
    zip.readEntry();
  });
  return out;
}

export async function isZip(file: string): Promise<boolean> {
  const { open } = await import("node:fs/promises");
  const fh = await open(file, "r");
  try {
    const b = Buffer.alloc(4);
    await fh.read(b, 0, 4, 0);
    return b.readUInt32LE(0) === 0x04034b50;
  } finally {
    await fh.close();
  }
}

/** Read every entry of a small zip into memory (KMZ). */
export async function readZipEntries(zipPath: string, match: RegExp): Promise<Map<string, Buffer>> {
  const zip = await openZip(zipPath);
  const out = new Map<string, Buffer>();
  await new Promise<void>((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", () => resolve());
    zip.on("entry", (entry: yauzl.Entry) => {
      if (!match.test(entry.fileName)) return zip.readEntry();
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const c of await openEntry(zip, entry)) chunks.push(c as Buffer);
        out.set(entry.fileName, Buffer.concat(chunks));
      })().then(() => zip.readEntry(), reject);
    });
    zip.readEntry();
  });
  return out;
}
