import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { mediaFileIdentity, mediaReadFlags } from "../shared/media-file-identity";
import type { PlanArchiveCheckpoint } from "./download-archive";

export type ConfiguredExportControl = {
  checkpoint?: PlanArchiveCheckpoint;
  signal?: AbortSignal;
  expectedDownloadRoot?: string;
};

export type ExportFileState = { file: string; stat?: fs.BigIntStats; stamp?: string };
const hardLinkUnavailable = new Set(["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"]);

export function inspectExportFile(file: string): ExportFileState {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return { file, stat, stamp: stat && mediaFileIdentity(stat) };
}

export const exportPathKey = (file: string) => process.platform === "win32" ? file.toLowerCase() : file;
export const sameExportInode = (a: fs.BigIntStats, b: fs.BigIntStats) => a.dev === b.dev && a.ino === b.ino;

export function exportDirectoryIdentity(directory: string) {
  const stat = fs.lstatSync(directory, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isDirectory() || exportPathKey(fs.realpathSync.native(directory)) !== exportPathKey(directory))
    throw Error("DOWNLOAD_ARCHIVE_CHANGED");
  return `${stat.dev}:${stat.ino}`;
}

// The iterator pins the file descriptor and rechecks both the open file and its original name.
export async function* readCheckedExportFile(state: ExportFileState, changed: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const handle = await fs.promises.open(state.file, mediaReadFlags).catch(error => {
    if (error.code === "ENOENT" || error.code === "ELOOP") throw Error(changed);
    throw error;
  });
  try {
    const initial = await handle.stat({ bigint: true });
    if (!initial.isFile() || mediaFileIdentity(initial) !== state.stamp) throw Error(changed);
    signal?.throwIfAborted();
    if (initial.size > 0n) {
      const stream = handle.createReadStream({ start: 0, end: Number(initial.size) - 1, autoClose: false,
        highWaterMark: 1024 * 1024, signal });
      for await (const chunk of stream) yield chunk as Buffer;
    }
    if (mediaFileIdentity(await handle.stat({ bigint: true })) !== state.stamp) throw Error(changed);
  } finally {
    await handle.close();
  }
  if (inspectExportFile(state.file).stamp !== state.stamp) throw Error(changed);
}

export async function digestExportFile(state: ExportFileState, changed: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of readCheckedExportFile(state, changed, signal)) hash.update(chunk);
  return hash.digest("hex");
}

/** Publish on the same volume, retaining exclusive copy for filesystems without hard links. */
export function publishConfiguredExport(staged: string, destination: string) {
  try {
    try { fs.linkSync(staged, destination); }
    catch (error) {
      if (!hardLinkUnavailable.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      fs.copyFileSync(staged, destination, fs.constants.COPYFILE_EXCL);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw Error("DOWNLOAD_WRITE_FAILED");
  }
}
