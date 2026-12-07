// Where import files live: uploads stream to DATA_DIR/uploads/<importId>/files/, zips are extracted
// to DATA_DIR/uploads/<importId>/x/, and admins can import straight from DATA_DIR/inbox/.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extractZip, isZip, type ImportFile } from "@outside/importers";
import type { InboxEntry } from "@outside/shared";
import busboy from "busboy";
import type { Request } from "express";
import type { Config } from "../../config";
import { badRequest, notFound, tooLarge } from "../../lib/errors";

/** A file as stored on the import row (imports.files). */
export interface StoredFile {
  name: string;
  size: number;
  path: string;
  sha256: string;
}

const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/i;

export const uploadDir = (config: Config, importId: string): string => path.join(config.dataDir, "uploads", importId);
export const inboxDir = (config: Config): string => path.join(config.dataDir, "inbox");

/** "../a\\b/./c.json" → "a/b/c.json". Keeps folders (folder uploads), drops anything that climbs. */
export function safeRelPath(name: string): string {
  const parts = name
    .split(/[\\/]+/)
    .filter((p) => p !== "" && p !== "." && p !== "..")
    .map((p) => p.replace(/[\0:*?"<>|]/g, "_"));
  return parts.join("/") || "file";
}

/**
 * Stream a multipart upload to disk, hashing as it goes. Rejects (and cleans up) if the total
 * exceeds UPLOAD_MAX_BYTES.
 */
export async function receiveUpload(req: Request, config: Config, importId: string): Promise<StoredFile[]> {
  const dir = path.join(uploadDir(config, importId), "files");
  await mkdir(dir, { recursive: true });
  const files: StoredFile[] = [];
  const max = config.uploadMaxBytes;
  let total = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      let bb: busboy.Busboy;
      try {
        bb = busboy({ headers: req.headers, preservePath: true, limits: { fileSize: max, files: 10_000 } });
      } catch {
        reject(badRequest("Expected a multipart/form-data upload"));
        return;
      }
      const writes: Promise<void>[] = [];
      const names = new Set<string>();
      let failed: Error | null = null;
      const fail = (err: Error) => {
        if (!failed) {
          failed = err;
          req.unpipe(bb);
          req.resume();
          reject(err);
        }
      };
      bb.on("file", (_field, stream, info) => {
        if (failed) return stream.resume();
        let rel = safeRelPath(info.filename ?? "file");
        if (JUNK.test(rel)) return stream.resume();
        while (names.has(rel)) rel = rel.replace(/(\.[^./]*)?$/, (ext) => `-1${ext}`);
        names.add(rel);
        const target = path.join(dir, rel);
        const hash = createHash("sha256");
        let size = 0;
        const counter = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            size += chunk.length;
            total += chunk.length;
            if (total > max) return cb(tooLarge(`Upload exceeds ${max} bytes`));
            hash.update(chunk);
            cb(null, chunk);
          },
        });
        stream.on("limit", () => fail(tooLarge(`Upload exceeds ${max} bytes`)));
        writes.push(
          mkdir(path.dirname(target), { recursive: true })
            .then(() => pipeline(stream, counter, createWriteStream(target)))
            .then(() => {
              files.push({ name: rel, size, path: target, sha256: hash.digest("hex") });
            })
            .catch((err: unknown) => fail(err instanceof Error ? err : new Error(String(err)))),
        );
      });
      bb.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
      bb.on("close", () => {
        void Promise.all(writes).then(() => {
          if (!failed) resolve();
        });
      });
      req.pipe(bb);
    });
  } catch (err) {
    await rm(uploadDir(config, importId), { recursive: true, force: true });
    throw err;
  }
  if (files.length === 0) {
    await rm(uploadDir(config, importId), { recursive: true, force: true });
    throw badRequest("No files in the upload");
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

async function walk(dir: string, rel: string, out: StoredFile[]): Promise<void> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (JUNK.test(r)) continue;
    // stat() follows symlinks, so linked files and folders inside the inbox work too.
    const st = await stat(abs).catch(() => null);
    if (st?.isDirectory()) await walk(abs, r, out);
    else if (st?.isFile()) out.push({ name: r, size: st.size, path: abs, sha256: "" });
  }
}

/**
 * Resolve a path inside the inbox. The request can't climb out (".." is stripped and the result
 * must stay under the inbox); symlinks an admin placed in the inbox are followed on purpose.
 */
async function resolveInbox(config: Config, rel: string): Promise<string> {
  const root = path.resolve(inboxDir(config));
  if (!(await stat(root).catch(() => null))?.isDirectory()) throw notFound("Import inbox");
  const target = path.resolve(root, safeRelPath(rel));
  if (!target.startsWith(root + path.sep)) throw badRequest("Path is outside the inbox");
  if (!(await stat(target).catch(() => null))) throw notFound("Inbox path");
  return target;
}

/** Files for an inbox import: one file, or everything under a folder. Hashes are filled in by the analyse job. */
export async function inboxFiles(config: Config, rel: string): Promise<StoredFile[]> {
  const target = await resolveInbox(config, rel);
  const st = await stat(target);
  const name = path.basename(target);
  if (st.isFile()) return [{ name, size: st.size, path: target, sha256: "" }];
  const out: StoredFile[] = [];
  await walk(target, name, out);
  if (out.length === 0) throw badRequest("That folder is empty");
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function listInbox(config: Config): Promise<InboxEntry[]> {
  const root = inboxDir(config);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const out: InboxEntry[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const st = await stat(path.join(root, e.name)).catch(() => null);
    if (!st) continue;
    out.push({ path: e.name, size: st.isFile() ? st.size : 0, isDir: st.isDirectory() });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * The files importers see: stored files, with .zip files replaced by their extracted contents
 * (KMZ stays whole; the KML importer opens it itself).
 */
export async function expandFiles(
  config: Config,
  importId: string,
  stored: StoredFile[],
  signal: AbortSignal,
): Promise<ImportFile[]> {
  const out: ImportFile[] = [];
  const xRoot = path.join(uploadDir(config, importId), "x");
  let i = 0;
  for (const f of stored) {
    const lower = f.name.toLowerCase();
    if (!lower.endsWith(".kmz") && (lower.endsWith(".zip") || (await isZip(f.path)))) {
      const prefix = f.name.replace(/\.zip$/i, "");
      const dest = path.join(xRoot, String(i++));
      await rm(dest, { recursive: true, force: true });
      out.push(...(await extractZip(f.path, dest, prefix, { maxBytes: config.uploadMaxBytes, signal })));
    } else {
      out.push({ relPath: f.name, absPath: f.path, size: f.size });
    }
  }
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

/** Remove what we stored for an import (never touches inbox originals). */
export async function cleanupFiles(config: Config, importId: string): Promise<void> {
  await rm(uploadDir(config, importId), { recursive: true, force: true });
}
