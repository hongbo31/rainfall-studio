import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate as yieldToCore } from "node:timers/promises";
import Database from "better-sqlite3";
import { assetPath } from "./assets";
import { writeCheckedZip, type CheckedZipEntry } from "./checked-zip";
import { digestExportFile, exportDirectoryIdentity, exportPathKey, inspectExportFile, publishConfiguredExport,
  readCheckedExportFile, sameExportInode, type ExportFileState } from "./configured-export-files";
import type { Row } from "./database";
import type { PlanArchiveCheckpoint } from "./download-archive";
import type { Studio } from "./studio";

const targetChanged = "BACKUP_DESTINATION_CHANGED";
const assetCorrupt = "ASSET_MISSING_OR_CORRUPT";
const protectedFolders = new Set(["production", "simulation", "media", "staging", "credentials", "runtime",
  "browser-sessions", "diagnostics"]);
type BackupTransfer = ReturnType<Studio["db"]["backup"]>;
type Target = { selected: string; parent: string; identity: string; state: ExportFileState };
type BackupControl = {
  signal?: AbortSignal;
  checkpoint?: PlanArchiveCheckpoint;
  target?: Target;
  trackDatabaseBackup?: (transfer: BackupTransfer) => BackupTransfer;
};
type Stage = { parent: string; parentIdentity: string; directory: string; identity: string; file: string;
  created?: fs.BigIntStats };

/** Pin the path accepted by the save dialog before any queued file work can change its meaning. */
export function captureBackupDestination(s: Studio, destination: string): Target {
  if (typeof destination !== "string" || !path.isAbsolute(destination)) throw Error("BACKUP_DESTINATION_INVALID");
  const selected = path.resolve(destination);
  const basename = path.basename(selected);
  if (!basename || /[<>:"/\\|?*\x00-\x1f]|[ .]$/u.test(basename) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(basename))
    throw Error("BACKUP_DESTINATION_INVALID");
  const parent = fs.realpathSync.native(path.dirname(selected));
  const file = path.join(parent, basename);
  const root = fs.realpathSync.native(s.root);
  const relative = path.relative(root, file);
  const [first] = relative.split(path.sep);
  const inside = first !== ".." && !path.isAbsolute(relative);
  const liveDb = s.repo.filename === ":memory:" ? "" : exportPathKey(fs.realpathSync.native(s.repo.filename));
  const key = exportPathKey(file);
  if ((inside && protectedFolders.has(exportPathKey(first))) ||
      (liveDb && ([liveDb, liveDb + "-wal", liveDb + "-shm", liveDb + "-journal"].includes(key) ||
        key.startsWith(liveDb + ".previous-"))))
    throw Error("BACKUP_DESTINATION_INVALID");
  const state = inspectExportFile(file);
  if (state.stat && (!state.stat.isFile() || state.stat.nlink > 1n))
    throw Error("BACKUP_DESTINATION_INVALID");
  return { selected, parent, identity: exportDirectoryIdentity(parent), state };
}

function assertTarget(target: Target) {
  try {
    if (exportPathKey(fs.realpathSync.native(path.dirname(target.selected))) === exportPathKey(target.parent) &&
        exportDirectoryIdentity(target.parent) === target.identity &&
        inspectExportFile(target.state.file).stamp === target.state.stamp) return;
  } catch { /* Parent removal or replacement also invalidates this selection. */ }
  throw Error(targetChanged);
}

function makeStage(parent: string, prefix: string, name: string): Stage {
  const parentIdentity = exportDirectoryIdentity(parent);
  // Windows mkdtemp rejects some long parents that support ordinary directory creation.
  const directory = path.join(parent, prefix + randomUUID());
  fs.mkdirSync(path.toNamespacedPath(directory), { mode: 0o700 });
  return { parent, parentIdentity, directory, identity: exportDirectoryIdentity(directory), file: path.join(directory, name) };
}

function assertStage(stage: Stage) {
  if (exportDirectoryIdentity(stage.parent) !== stage.parentIdentity ||
      exportDirectoryIdentity(stage.directory) !== stage.identity) throw Error(targetChanged);
}

function removeStage(stage: Stage | undefined) {
  if (!stage) return;
  try {
    assertStage(stage);
    const current = inspectExportFile(stage.file).stat;
    if (current?.isFile() && stage.created && sameExportInode(current, stage.created)) fs.unlinkSync(stage.file);
    fs.rmdirSync(stage.directory);
  } catch {
    // A replacement path or a file with unknown ownership must be preserved.
  }
}

async function snapshotAssetRows(file: string, signal?: AbortSignal) {
  const copy = new Database(path.toNamespacedPath(file), { fileMustExist: true });
  try {
    // This is a private SQLite snapshot. Only its approval state is cleared.
    copy.pragma("journal_mode=DELETE");
    copy.pragma("secure_delete=ON");
    copy.prepare("DELETE FROM approvals").run();
    const assets: Row[] = [];
    for (const row of copy.prepare("SELECT data FROM assets ORDER BY rowid").iterate() as Iterable<{ data: string }>) {
      assets.push(JSON.parse(row.data) as Row);
      if (assets.length % 256 === 0) {
        await yieldToCore();
        signal?.throwIfAborted();
      }
    }
    return assets;
  } finally { copy.close(); }
}

export async function backup(s: Studio, destination: string, control: BackupControl = {}) {
  const { checkpoint = async step => step(), signal, trackDatabaseBackup = transfer => transfer } = control;
  const repo = s.repo;
  const started = performance.now();
  const checked: PlanArchiveCheckpoint = step => checkpoint(() => {
    if (s.closing || s.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
    return step();
  });
  const target = control.target ?? captureBackupDestination(s, destination);
  let databaseStage: Stage | undefined;
  let archiveStage: Stage | undefined;

  try {
    databaseStage = await checked(() => {
      assertTarget(target);
      const staging = path.join(fs.realpathSync.native(s.root), "staging");
      fs.mkdirSync(staging, { recursive: true });
      return makeStage(staging, "backup-", "database.sqlite");
    });
    const dbStage = databaseStage;
    const marker = await fs.promises.open(dbStage.file, "wx", 0o600);
    try { dbStage.created = await marker.stat({ bigint: true }); }
    finally { await marker.close(); }
    assertStage(dbStage);
    signal?.throwIfAborted();
    // Register the real native transfer before yielding. Restore/close may wait
    // for its settlement, which never needs a writer checkpoint.
    const transferred = await trackDatabaseBackup(repo.db.backup(path.toNamespacedPath(dbStage.file), {
      progress() {
        signal?.throwIfAborted();
        return 64;
      },
    }));
    signal?.throwIfAborted();
    const copied = inspectExportFile(dbStage.file).stat;
    if (!transferred.totalPages || transferred.remainingPages || !copied?.isFile() || copied.size === 0n ||
        !sameExportInode(dbStage.created, copied)) throw Error("BACKUP_SNAPSHOT_INCOMPLETE");
    const exportedAt = s.now();
    const assets = await snapshotAssetRows(dbStage.file, signal);
    const files: { name: string; bytes: number; sha256: string }[] = [];

    async function* entries(writing: AbortSignal): AsyncGenerator<CheckedZipEntry> {
      const mode = s.mode;
      function* sources() {
        yield { name: "database.sqlite", file: dbStage.file };
        const seen = new Set<string>();
        for (const asset of assets) {
          const file = assetPath(s, asset);
          const name = path.relative(s.root, file).split(path.sep).join("/");
          if (seen.has(name)) continue;
          seen.add(name);
          yield { name, file, expectedHash: asset.sha256, expectedBytes: asset.bytes };
        }
      }
      for (const source of sources()) {
        writing.throwIfAborted();
        const { file, name, expectedBytes, expectedHash } = source;
        const state = inspectExportFile(file);
        if (!state.stat?.isFile() || (expectedBytes != null && Number(state.stat.size) !== expectedBytes)) throw Error(assetCorrupt);
        const size = Number(state.stat.size);
        async function* measured() {
          const sha = createHash("sha256");
          for await (const chunk of readCheckedExportFile(state, assetCorrupt, writing)) {
            sha.update(chunk);
            yield chunk;
          }
          const sha256 = sha.digest("hex");
          if (expectedHash && sha256 !== expectedHash) throw Error(assetCorrupt);
          files.push({ name, bytes: size, sha256 });
        }
        yield { name, date: state.stat.mtime, chunks: measured() };
      }
      yield { name: "manifest.json", date: exportedAt, text: JSON.stringify({
        formatVersion: 1, schemaVersion: 3, appVersion: "0.2.0", mode, createdAt: exportedAt.toISOString(), files,
      }, null, 2) };
    }

    assertTarget(target);
    archiveStage = makeStage(target.parent, ".rainfall-backup-", "workspace.zip");
    const zipStage = archiveStage;
    const archiveHandle = await fs.promises.open(zipStage.file, "wx", 0o600);
    try {
      zipStage.created = await archiveHandle.stat({ bigint: true });
      assertStage(zipStage);
      await writeCheckedZip(archiveHandle.createWriteStream(), entries, "BACKUP_ENTRY_INVALID", signal);
    } finally { await archiveHandle.close(); }
    const archive = inspectExportFile(zipStage.file);
    if (!archive.stat?.isFile() || !sameExportInode(zipStage.created, archive.stat)) throw Error(targetChanged);
    const sha256 = await digestExportFile(archive, targetChanged, signal);
    const distinctAssets = files.length - 1;
    return await checked(() => {
      assertTarget(target);
      assertStage(zipStage);
      if (inspectExportFile(archive.file).stamp !== archive.stamp) throw Error(targetChanged);
      if (target.state.stat) {
        // Preserve the previously approved file until the new archive is whole.
        fs.renameSync(archive.file, target.state.file);
      } else if (!publishConfiguredExport(archive.file, target.state.file)) throw Error(targetChanged);
      repo.audit("backup.export", "workspace", { assets: distinctAssets });
      s.recordCorePerformance?.({ kind: "query-phase", label: "backup.export",
        durationMs: performance.now() - started, count: distinctAssets });
      return { path: target.selected, assets: distinctAssets, sha256, secretsIncluded: false };
    });
  } catch (error) {
    if (s.closing || s.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
    throw error;
  } finally {
    removeStage(archiveStage);
    removeStage(databaseStage);
  }
}
