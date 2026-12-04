import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { digestExportFile, inspectExportFile, sameExportInode, type ExportFileState } from "./configured-export-files";
import type { PlanArchiveCheckpoint } from "./download-archive";
import { assertRestoreFile, canonicalRestoreDirectory, createRestoreStage, extractRestoreArchive, restoreDirectoryIdentity } from "./restore-archive";
import { prepareRestoreCandidate } from "./restore-candidate";
import { assertRestoreEvidence, assertRestoreSafe } from "./restore-evidence";
import type { Studio } from "./studio";

type RestoreControl = { checkpoint?: PlanArchiveCheckpoint; signal?: AbortSignal; beforeSwap?: () => void };
const exclusiveCopyFallback = new Set(["EXDEV", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"]);
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";

function mediaDirectory(root: string, name: string, directories: Map<string, string>) {
  let directory = root;
  for (const component of name.split("/").slice(0, -1)) {
    directory = path.join(directory, component);
    const known = directories.get(directory);
    if (!known) {
      try { fs.mkdirSync(directory, { mode: 0o700 }); }
      catch (error) { if (errno(error) !== "EEXIST") throw error; }
    }
    const observed = restoreDirectoryIdentity(directory);
    if (known && known !== observed) throw Error("RESTORE_WORKSPACE_CHANGED");
    directories.set(directory, observed);
  }
  return directory;
}

async function prepareMedia(root: string, media: Awaited<ReturnType<typeof extractRestoreArchive>>["media"],
  checkWorkspace: () => void, signal?: AbortSignal,
) {
  const directories = new Map<string, string>();
  const files: ExportFileState[] = [];
  for (const { name, entry } of media) {
    checkWorkspace();
    const directory = mediaDirectory(root, name, directories);
    const destination = path.join(directory, path.posix.basename(name));
    let state = inspectExportFile(destination);
    let linked = false;
    if (!state.stat) {
      assertRestoreFile(entry.state, "RESTORE_STAGE_CHANGED");
      try {
        try {
          await fs.promises.link(entry.state.file, destination);
          linked = true;
        } catch (error) {
          if (!exclusiveCopyFallback.has(errno(error))) throw error;
          await fs.promises.copyFile(entry.state.file, destination, fs.constants.COPYFILE_EXCL);
        }
      } catch (error) {
        if (errno(error) !== "EEXIST") throw error;
      }
      state = inspectExportFile(destination);
    }
    if (!state.stat?.isFile() || state.stat.size !== BigInt(entry.bytes) ||
        (linked ? !sameExportInode(state.stat, entry.state.stat!) :
          await digestExportFile(state, "EXISTING_ASSET_CORRUPT", signal) !== entry.sha256))
      throw Error("EXISTING_ASSET_CORRUPT");
    files.push(state);
  }
  return { directories, files };
}

function swapDatabase(s: Studio, filename: string, database: ExportFileState, sourceHash: string) {
  const previous = filename + `.previous-${Date.now()}-${randomUUID()}`;
  const hasSidecars = () => ["-wal", "-shm", "-journal"].some(suffix => inspectExportFile(filename + suffix).stat);
  let movedPrevious = false;
  let installed = false;
  s.repo.close();
  try {
    if (hasSidecars()) throw Error("RESTORE_DATABASE_BUSY");
    fs.renameSync(filename, previous);
    movedPrevious = true;
    // Link exclusively to the verified candidate so an unexpected live file is never replaced.
    try { fs.linkSync(database.file, filename); }
    catch (error) {
      if (!exclusiveCopyFallback.has(errno(error)) || inspectExportFile(filename).stat) throw error;
      fs.renameSync(database.file, filename);
    }
    installed = true;
    s.repo = s.openRepository(filename);
    s.repo.audit("backup.restore", "workspace", { sourceHash });
  } catch (error) {
    try {
      if (installed) {
        s.repo.close();
        const current = inspectExportFile(filename).stat;
        if (!current?.isFile() || !sameExportInode(current, database.stat!) || hasSidecars())
          throw Error("RESTORE_ROLLBACK_REQUIRED");
        fs.unlinkSync(filename);
      }
      if (movedPrevious) {
        if (inspectExportFile(filename).stat) throw Error("RESTORE_ROLLBACK_REQUIRED");
        fs.renameSync(previous, filename);
      }
      s.repo = s.openRepository(filename);
    } catch (rollbackError) {
      throw new Error("RESTORE_ROLLBACK_REQUIRED", { cause: rollbackError });
    }
    throw error;
  }
  return { restored: true, previous, accountsRequireAuthorization: true, plansDisabled: true };
}

export async function restore(s: Studio, source: string, control: RestoreControl = {}) {
  const startedAt = performance.now();
  const checkpoint: PlanArchiveCheckpoint = control.checkpoint ?? (async step => step());
  const { signal } = control;
  const phase = async <T>(label: string, step: () => Promise<T>): Promise<T> => {
    const start = performance.now();
    try { return await step(); }
    finally { s.recordCorePerformance?.({ kind: "query-phase", label, durationMs: performance.now() - start }); }
  };
  const initial = await checkpoint(() => {
    signal?.throwIfAborted();
    if (s.closing) throw Error("WORKSPACE_CHANGED");
    const repo = s.repo;
    const root = canonicalRestoreDirectory(s.root);
    const parent = canonicalRestoreDirectory(path.dirname(repo.filename));
    const live = inspectExportFile(repo.filename).stat;
    if (!live?.isFile()) throw Error("RESTORE_WORKSPACE_CHANGED");
    return { repo, root, parent, live, rootIdentity: restoreDirectoryIdentity(root), parentIdentity: restoreDirectoryIdentity(parent),
      filename: repo.filename, version: repo.restoreChangeVersion() };
  });
  const checkWorkspace = () => {
    signal?.throwIfAborted();
    if (s.closing || s.repo !== initial.repo) throw Error("WORKSPACE_CHANGED");
  };
  const checkDirectories = () => {
    if (restoreDirectoryIdentity(initial.root) !== initial.rootIdentity ||
        restoreDirectoryIdentity(initial.parent) !== initial.parentIdentity)
      throw Error("RESTORE_WORKSPACE_CHANGED");
  };
  await phase("backup.restore.admission", () => assertRestoreSafe(initial.repo, checkWorkspace));
  checkWorkspace();
  checkDirectories();
  const stage = createRestoreStage(initial.parent);
  try {
    const archive = await phase("backup.restore.archive", () => extractRestoreArchive(source, stage, s.mode, signal));
    assertRestoreFile(archive.database, "RESTORE_STAGE_CHANGED");
    const candidate = await phase("backup.restore.candidate", () =>
      prepareRestoreCandidate(archive.database.file, () => s.now(), archive.mediaNames, initial.root, signal));
    const database = inspectExportFile(archive.database.file);
    if (!database.stat?.isFile() || !sameExportInode(database.stat, archive.database.stat!)) throw Error("RESTORE_STAGE_CHANGED");

    checkWorkspace();
    checkDirectories();
    const prepared = await phase("backup.restore.media", () => prepareMedia(initial.root, archive.media, checkWorkspace, signal));
    checkWorkspace();
    const checkedVersion = initial.repo.restoreChangeVersion();
    await phase("backup.restore.evidence", () => assertRestoreEvidence(initial.repo, candidate, checkWorkspace));
    const result = await phase("backup.restore.swap", () => checkpoint(() => {
      checkWorkspace();
      if (initial.repo.restoreChangeVersion() !== checkedVersion || checkedVersion !== initial.version)
        throw Error("RESTORE_WORKSPACE_CHANGED");
      checkDirectories();
      const live = inspectExportFile(initial.filename).stat;
      if (!live?.isFile() || !sameExportInode(initial.live, live)) throw Error("RESTORE_WORKSPACE_CHANGED");
      assertRestoreFile(database, "RESTORE_STAGE_CHANGED");
      for (const [directory, identity] of prepared.directories) {
        if (restoreDirectoryIdentity(directory) !== identity) throw Error("RESTORE_WORKSPACE_CHANGED");
      }
      for (const file of prepared.files) assertRestoreFile(file, "EXISTING_ASSET_CORRUPT");
      control.beforeSwap?.();
      return swapDatabase(s, initial.filename, database, archive.sourceHash);
    }));
    s.recordCorePerformance?.({ kind: "query-phase", label: "backup.restore", durationMs: performance.now() - startedAt, count: archive.media.length });
    return result;
  } finally {
    stage.cleanup();
  }
}
