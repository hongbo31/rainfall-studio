import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { mediaFileIdentity, mediaReadFlags } from "../shared/media-file-identity";
import { exportPathKey, inspectExportFile, sameExportInode, type ExportFileState } from "./configured-export-files";

const mediaName = /^media\/sha256\/([a-f0-9]{2})\/([a-f0-9]{64})\.[a-z0-9]+$/u;
const maxArchiveBytes = 500 * 1024 ** 3;
const maxManifestBytes = 32 * 1024 ** 2;
const maxEntries = 100_000;

function validMediaName(name: string) {
  const match = mediaName.exec(name);
  return Boolean(match && match[2].startsWith(match[1]));
}

export function restoreDirectoryIdentity(directory: string) {
  const state = inspectExportFile(directory);
  if (!state.stat?.isDirectory()) throw Error("RESTORE_WORKSPACE_CHANGED");
  canonicalRestoreDirectory(directory);
  return `${state.stat.dev}:${state.stat.ino}`;
}

export function assertRestoreFile(state: ExportFileState, changed: string) {
  if (!state.stat?.isFile() || inspectExportFile(state.file).stamp !== state.stamp) throw Error(changed);
}

export function createRestoreStage(parent: string) {
  const root = path.join(parent, "restore-" + randomUUID());
  const dirs = new Map<string, string>();
  const files = new Map<string, fs.BigIntStats>();
  fs.mkdirSync(root, { mode: 0o700 });
  dirs.set(root, restoreDirectoryIdentity(root));
  const createDirectory = (directory: string) => {
    const captured = dirs.get(directory);
    if (captured) {
      if (restoreDirectoryIdentity(directory) !== captured) throw Error("RESTORE_STAGE_CHANGED");
      return;
    }
    createDirectory(path.dirname(directory));
    fs.mkdirSync(directory, { mode: 0o700 });
    dirs.set(directory, restoreDirectoryIdentity(directory));
  };
  return {
    root, files, createDirectory,
    cleanup() {
      if (!stillOwnDirectory(root)) return;
      for (const [file, owner] of files) {
        try {
          if (!stillOwnDirectory(path.dirname(file))) continue;
          const current = inspectExportFile(file).stat;
          if (current?.isFile() && sameExportInode(owner, current)) fs.unlinkSync(file);
        } catch { /* Preserve staging when its ownership or cleanup is uncertain. */ }
      }
      for (const directory of [...dirs.keys()].reverse()) {
        try { if (stillOwnDirectory(directory)) fs.rmdirSync(directory); }
        catch { /* Foreign files and directories are left untouched. */ }
      }
    },
  };
  function stillOwnDirectory(directory: string) {
    try { return restoreDirectoryIdentity(directory) === dirs.get(directory); }
    catch { return false; }
  }
}

type RestoreStage = ReturnType<typeof createRestoreStage>;
type ExtractedFile = { state: ExportFileState; sha256: string; bytes: number };

export async function extractRestoreArchive(source: string, stage: RestoreStage, mode: string, signal?: AbortSignal) {
  const selected = inspectExportFile(path.toNamespacedPath(path.resolve(source)));
  if (!selected.stat?.isFile() || selected.stat.size <= 0n || selected.stat.size > BigInt(maxArchiveBytes))
    throw Error("ARCHIVE_LIMIT");
  const archive = await fs.promises.open(selected.file, mediaReadFlags);
  const extracted = new Map<string, ExtractedFile>();
  let sourceHash: string;
  try {
    if (mediaFileIdentity(await archive.stat({ bigint: true })) !== selected.stamp)
      throw Error("RESTORE_SOURCE_CHANGED");
    const size = Number(selected.stat.size);
    async function* readRange(start: number, end: number) {
      for (let position = start; position < end;) {
        signal?.throwIfAborted();
        const buffer = Buffer.allocUnsafe(Math.min(end - position, 1024 * 1024));
        const { bytesRead } = await archive.read(buffer, 0, buffer.length, position);
        if (!bytesRead) throw Error("RESTORE_SOURCE_CHANGED");
        position += bytesRead;
        yield buffer.subarray(0, bytesRead);
      }
    }
    const hash = createHash("sha256");
    for await (const chunk of readRange(0, size)) hash.update(chunk);
    sourceHash = hash.digest("hex");

    // The same open ZIP is used for both the audit hash and extraction.
    const reader = new class extends yauzl.RandomAccessReader {
      _readStreamForRange(start: number, end: number) {
        // yauzl destroys each range stream. The archive file stays open for the remaining entries.
        return Readable.from(readRange(start, end), { objectMode: false });
      }
    }();
    const zip = await yauzl.fromRandomAccessReaderPromise(reader, size, { autoClose: false, strictFileNames: true, validateEntrySizes: true });
    try {
      if (zip.entryCount > maxEntries) throw Error("ARCHIVE_LIMIT");
      let total = 0;
      for await (const entry of zip.eachEntry()) {
        signal?.throwIfAborted();
        const name = entry.fileName;
        if (extracted.has(name) || ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000)
          throw Error("ARCHIVE_PATH_REJECTED");
        if (name !== "manifest.json" && name !== "database.sqlite" && !validMediaName(name))
          throw Error("ARCHIVE_ENTRY_REJECTED");
        total += entry.uncompressedSize;
        const free = await fs.promises.statfs(stage.root);
        if (total > maxArchiveBytes || entry.uncompressedSize > free.bavail * free.bsize - 20 * 1024 ** 2 ||
            (name === "manifest.json" && entry.uncompressedSize > maxManifestBytes)) throw Error("ARCHIVE_LIMIT");
        const file = path.join(stage.root, name);
        stage.createDirectory(path.dirname(file));
        const out = await fs.promises.open(file, "wx", 0o600);
        const digest = createHash("sha256");
        try {
          stage.files.set(file, await out.stat({ bigint: true }));
          const stream = await zip.openReadStreamPromise(entry);
          await pipeline(stream, new Transform({
            transform(chunk: Buffer, _encoding, callback) { digest.update(chunk); callback(null, chunk); },
          }), out.createWriteStream(), { signal });
        } finally {
          await out.close();
        }
        const state = inspectExportFile(file);
        if (!state.stat?.isFile() || !sameExportInode(state.stat, stage.files.get(file)!)) throw Error("RESTORE_STAGE_CHANGED");
        extracted.set(name, { state, sha256: digest.digest("hex"), bytes: entry.uncompressedSize });
      }
    } finally {
      zip.close();
    }
    if (mediaFileIdentity(await archive.stat({ bigint: true })) !== selected.stamp) throw Error("RESTORE_SOURCE_CHANGED");
    assertRestoreFile(selected, "RESTORE_SOURCE_CHANGED");
  } finally {
    await archive.close();
  }
  const index = extracted.get("manifest.json");
  if (!index) throw Error("MANIFEST_MISSING");
  assertRestoreFile(index.state, "RESTORE_STAGE_CHANGED");
  const rawManifest = await fs.promises.readFile(index.state.file, { signal });
  if (createHash("sha256").update(rawManifest).digest("hex") !== index.sha256) throw Error("RESTORE_STAGE_CHANGED");
  const manifest = JSON.parse(rawManifest.toString("utf8"));
  if (manifest?.formatVersion !== 1 || ![1, 2, 3].includes(manifest.schemaVersion) || manifest.mode !== mode ||
      !Array.isArray(manifest.files)) throw Error("BACKUP_VERSION_OR_MODE");
  const names = new Set<string>();
  const media: { name: string; entry: ExtractedFile }[] = [];
  for (const f of manifest.files) {
    if (typeof f?.name !== "string" || (f.name !== "database.sqlite" && !validMediaName(f.name)) || names.has(f.name))
      throw Error("MANIFEST_PATH");
    names.add(f.name);
    const entry = extracted.get(f.name);
    if (!entry || entry.bytes !== f.bytes || entry.sha256 !== f.sha256 ||
        (f.name !== "database.sqlite" && mediaName.exec(f.name)?.[2] !== f.sha256)) throw Error("BACKUP_HASH");
    if (f.name !== "database.sqlite") media.push({ name: f.name, entry });
  }
  const database = extracted.get("database.sqlite");
  if (!database || !names.has("database.sqlite")) throw Error("DATABASE_MISSING");
  return { database: database.state, media, mediaNames: new Set(media.map(({ name }) => name)), sourceHash };
}

export function canonicalRestoreDirectory(directory: string) {
  const normal = path.toNamespacedPath(fs.realpathSync.native(directory));
  if (exportPathKey(path.toNamespacedPath(directory)) !== exportPathKey(normal))
    throw Error("RESTORE_WORKSPACE_CHANGED");
  return normal;
}
