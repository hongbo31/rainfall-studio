import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { assetPath, assetVerificationIdentity, assertVersionCover, digestAsync, importAudioVideoMetadata, inspectImportImage,
  locateAsync, probeAsync } from "./assets";
import type { Row } from "./database";
import { assertPlanCoverWork } from "./plan-cover-work";
import type { Studio } from "./studio";

type ManagedImportRole = "audio_A" | "audio_B" | "cover" | "cover_B" | "rights";
type Checkpoint = <T>(step: () => T) => Promise<T>;
type AssetKind = "audio" | "image" | "document";
type AssetFormat = { ext: string; mime: string; metadata: any };
type ManagedCoverImport<T> = {
  expectedSourceStamp?: string;
  inspect: (file: string, format: AssetFormat) => Promise<void>;
  commit: (asset: Row, format: AssetFormat) => T;
};
type Candidate = { sha256: string; kind: AssetKind; bytes: number; format?: AssetFormat };
type Target = { asset: Row | undefined; file: string; stamp: string | undefined };
type Staging = { parent: string; parentIdentity: string; directory: string; identity: string; file: string };
const megabyte = 1024 ** 2;
const hardLinkUnavailable = new Set(["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"]);

export function isManagedImportRole(role: unknown): role is ManagedImportRole {
  return role === "audio_A" || role === "audio_B" || role === "cover" || role === "cover_B" || role === "rights";
}

function fileIdentity(state: fs.BigIntStats) {
  return [state.dev, state.ino, state.size, state.mtimeNs, state.ctimeNs].join(":");
}

function directoryIdentity(directory: string) {
  const stat = fs.lstatSync(directory, { bigint: true, throwIfNoEntry: false });
  return stat?.isDirectory() ? [stat.dev, stat.ino].join(":") : undefined;
}

async function sourceSelection(source: string, maxBytes: number) {
  if (typeof source !== "string" || source.startsWith("\\\\") || !path.isAbsolute(source)) throw Error("SOURCE_REJECTED");
  const initial = await fs.promises.lstat(source, { bigint: true });
  if (initial.isSymbolicLink()) throw Error("SOURCE_REJECTED");
  if (!initial.isFile()) throw Error("FILE_REQUIRED");
  if (initial.size === 0n || initial.size > BigInt(maxBytes)) throw Error("FILE_SIZE_LIMIT");
  return { initial, source, real: await fs.promises.realpath(source), bytes: Number(initial.size) };
}

function sourceChanged(error: unknown): never {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") throw Error("SOURCE_CHANGED");
  throw error;
}

async function captureSource(source: Awaited<ReturnType<typeof sourceSelection>>, file: string | undefined, signal?: AbortSignal) {
  const hash = createHash("sha256");
  const input = await fs.promises.open(source.real, "r").catch(sourceChanged);
  try {
    const expected = fileIdentity(source.initial);
    if (fileIdentity(await input.stat({ bigint: true })) !== expected) throw Error("SOURCE_CHANGED");
    signal?.throwIfAborted();
    const output = file && await fs.promises.open(file, "wx");
    try {
      const buffer = Buffer.allocUnsafe(megabyte);
      let remaining = source.bytes;
      while (remaining > 0) {
        signal?.throwIfAborted();
        const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, remaining), null);
        if (!bytesRead) throw Error("SOURCE_CHANGED");
        signal?.throwIfAborted();
        const chunk = buffer.subarray(0, bytesRead);
        if (output) await output.writeFile(chunk);
        hash.update(chunk);
        remaining -= bytesRead;
      }
      signal?.throwIfAborted();
      if (fileIdentity(await input.stat({ bigint: true })) !== expected ||
          fileIdentity(await fs.promises.lstat(source.source, { bigint: true }).catch(sourceChanged)) !== expected)
        throw Error("SOURCE_CHANGED");
      if (output) await output.datasync();
      return { sha256: hash.digest("hex"), stat: output ? await output.stat({ bigint: true }) : undefined };
    } finally {
      if (output) await output.close();
    }
  } finally {
    await input.close();
  }
}

function existingTarget(s: Studio, candidate: Candidate): Target {
  const rows = s.repo.assetsBySha256(candidate.sha256);
  const asset = rows.find(row => row.kind === candidate.kind) ?? (candidate.kind === "document" ? rows[0] : undefined);
  const format = candidate.format;
  if (!asset && !format) throw Error("DISK_SPACE");
  // Backups store each managed pathname once. A document with the media's
  // canonical extension already owns the pathname for these bytes.
  if (!asset && rows.some(row => row.ext === format?.ext)) throw Error("ASSET_ROLE");
  const file = assetPath(s, asset ?? { sha256: candidate.sha256, ext: format?.ext });
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if ((asset && (asset.bytes !== candidate.bytes || !stat)) ||
      (stat && (!stat.isFile() || stat.size !== BigInt(candidate.bytes)))) throw Error("ASSET_MISSING_OR_CORRUPT");
  return { asset, file, stamp: stat && fileIdentity(stat) };
}

async function makeStage(root: string): Promise<Staging> {
  const parent = path.join(root, "staging");
  await fs.promises.mkdir(parent, { recursive: true });
  const parentIdentity = directoryIdentity(parent);
  if (!parentIdentity) throw Error("ASSET_PATH_REJECTED");
  const directory = await fs.promises.mkdtemp(path.join(parent, "managed-import-"));
  const identity = directoryIdentity(directory);
  if (!identity) throw Error("ASSET_PATH_REJECTED");
  return { parent, parentIdentity, directory, identity, file: path.join(directory, "asset") };
}

function ownsStage(staging: Staging) {
  return directoryIdentity(staging.parent) === staging.parentIdentity && directoryIdentity(staging.directory) === staging.identity;
}

async function removeStage(staging: Staging | undefined) {
  try {
    if (staging && ownsStage(staging)) {
      await fs.promises.rm(staging.file, { force: true });
      await fs.promises.rmdir(staging.directory);
    }
  } catch {
    // A cleanup error does not undo a successful managed import.
    console.warn("MANAGED_IMPORT_STAGING_CLEANUP_FAILED");
  }
}

function assertStage(file: string, expected: fs.BigIntStats) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || fileIdentity(stat) !== fileIdentity(expected)) throw Error("ASSET_IMPORT_STAGE_CHANGED");
}

function publishStagedFile(staged: string, destination: string) {
  try {
    fs.linkSync(staged, destination);
    return "linked";
  } catch (error) {
    if (!hardLinkUnavailable.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  let placeholder: fs.BigIntStats | undefined;
  const stillOwned = () => {
    const current = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
    return placeholder && current?.isFile() && fileIdentity(current) === fileIdentity(placeholder);
  };
  try {
    const descriptor = fs.openSync(destination, "wx");
    try { placeholder = fs.fstatSync(descriptor, { bigint: true }); }
    finally { fs.closeSync(descriptor); }
    if (!stillOwned()) throw Error("ASSET_IMPORT_TARGET_CHANGED");
    fs.renameSync(staged, destination);
    return "renamed";
  } catch (error) {
    if (placeholder && stillOwned()) fs.unlinkSync(destination);
    throw error;
  }
}

async function inspectSnapshot(file: string, kind: AssetKind, source: string, signal?: AbortSignal): Promise<AssetFormat> {
  if (kind === "image") return inspectImportImage(file);
  if (kind === "document") return { metadata: {}, ext: "bin", mime: "application/octet-stream" };
  const details = importAudioVideoMetadata(await probeAsync(file, signal), "audio");
  if (details.metadata.format) details.metadata.format.filename = source;
  return details;
}

function legacyCompletionScope(s: Studio, work: Row | null, role: ManagedImportRole) {
  if (!work || (role !== "audio_A" && !work.assets?.audio_A) || (role !== "cover" && !work.assets?.cover) ||
      !s.legacyRunMayComplete(work)) return [];
  const ids: string[] = [];
  if (role !== "audio_A") ids.push(work.assets.audio_A);
  if (role !== "cover") ids.push(work.assets.cover);
  return [...new Set(ids)].map(id => ({ id, stamp: JSON.stringify(assetVerificationIdentity(s, id)) }));
}

/** Stages the selected bytes off the writer and links them only with a current work and repository. */
export function importManagedFile(
  s: Studio, source: string, role: ManagedImportRole, workId?: string, checkpoint: Checkpoint = async step => step(),
  signal?: AbortSignal,
) {
  return importManaged(s, source, role, workId, checkpoint, signal, asset => asset);
}

/** For the cover inbox, commit its receipt together with the staged asset. */
export function importManagedCover<T>(s: Studio, source: string, checkpoint: Checkpoint, options: ManagedCoverImport<T>) {
  return importManaged(s, source, "cover", undefined, checkpoint, undefined, options.commit, options);
}

async function importManaged<T>(
  s: Studio, source: string, role: ManagedImportRole, workId: string | undefined, checkpoint: Checkpoint,
  signal: AbortSignal | undefined, commit: (asset: Row, format: AssetFormat) => T,
  cover?: Pick<ManagedCoverImport<T>, "inspect" | "expectedSourceStamp">,
) {
  const repo = s.repo;
  const root = s.root;
  const checked: Checkpoint = step => checkpoint(() => {
    if (s.closing || s.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
    return step();
  });
  if (!isManagedImportRole(role)) throw Error("ROLE");
  if (role === "cover_B" && !workId) throw Error("WORK_ID_REQUIRED");
  const kind: AssetKind = role === "rights" ? "document" : role === "cover" || role === "cover_B" ? "image" : "audio";
  const coverRole = role === "cover" || role === "cover_B" ? role : undefined;
  const readWork = () => {
    if (!workId) return null;
    if (coverRole && assertPlanCoverWork(s, workId)) throw Error("COVER_HANDOFF_REQUIRED");
    const work = s.get("works", workId);
    if (role === "cover_B" && !work.assets?.audio_B) throw Error("COVER_VERSION_AUDIO_REQUIRED");
    return work;
  };
  const targetSlot = (work: Row | null) => [work?.assets?.[role], role === "cover_B" ? work?.assets?.audio_B : undefined].join(":");
  const expectedWork = await checked(() => targetSlot(readWork()));
  const startedAt = performance.now();
  let owned: Staging | undefined;
  try {
    const selected = await sourceSelection(source, (kind === "audio" ? 2048 : 50) * megabyte);
    if (cover?.expectedSourceStamp !== undefined && fileIdentity(selected.initial) !== cover.expectedSourceStamp)
      throw Error("SOURCE_CHANGED");
    signal?.throwIfAborted();
    const disk = await fs.promises.statfs(root);
    let staged: { file: string; stat: fs.BigIntStats; sha256: string; format: AssetFormat } | undefined;
    if (Number(disk.bavail) * Number(disk.bsize) >= selected.bytes + 50 * megabyte) {
      try {
        owned = await makeStage(root);
        if (!ownsStage(owned)) throw Error("ASSET_IMPORT_STAGE_CHANGED");
        const { file } = owned;
        const { sha256, stat } = await captureSource(selected, file, signal);
        if (!stat) throw Error("ASSET_IMPORT_STAGE_CHANGED");
        assertStage(file, stat);
        if (await digestAsync(file, signal) !== sha256) throw Error("ASSET_IMPORT_STAGE_CHANGED");
        const format = await inspectSnapshot(file, kind, selected.real, signal);
        await cover?.inspect(file, format);
        staged = { file, stat, sha256, format };
      } catch (error) {
        if (!["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await removeStage(owned);
        owned = undefined;
      }
    }
    // Existing verified bytes do not need an additional copy or the new-file reserve.
    const { sha256 } = staged ?? await captureSource(selected, undefined, signal);
    const candidate: Candidate = { sha256, kind, bytes: selected.bytes, format: staged?.format };
    s.recordCorePerformancePhase("internal.import.filePreparation", startedAt);
    const currentWork = () => {
      const work = readWork();
      if (targetSlot(work) !== expectedWork) throw Error("ASSET_IMPORT_TARGET_CHANGED");
      if (work && coverRole) assertVersionCover(s, work, coverRole, sha256);
      return work;
    };

    for (let attempt = 0; attempt < 3; attempt++) {
      const { existing, companions } = await checked(() => ({
        companions: legacyCompletionScope(s, currentWork(), role), existing: existingTarget(s, candidate),
      }));
      if (existing.stamp && await digestAsync(existing.file, signal) !== sha256) throw Error("ASSET_MISSING_OR_CORRUPT");
      const format = staged?.format ?? await inspectSnapshot(existing.file, kind, selected.real, signal);
      if (!staged) await cover?.inspect(existing.file, format);
      const verifiedCompanions = new Set<string>();
      await Promise.all(companions.map(async ({ id }) => {
        if (id === existing.asset?.id) return;
        try {
          await locateAsync(s, id, signal);
          verifiedCompanions.add(id);
        } catch {
          // A stable broken companion leaves legacy completion pending, as before.
        }
      }));
      const imported = await checked(() => {
        let created: string | undefined;
        try {
          return repo.transaction(() => {
            const work = currentWork();
            const current = existingTarget(s, candidate);
            if (current.asset?.id !== existing.asset?.id || current.file !== existing.file || current.stamp !== existing.stamp) return;
            if (JSON.stringify(legacyCompletionScope(s, work, role)) !== JSON.stringify(companions)) return;
            if (staged) {
              if (!owned || !ownsStage(owned)) throw Error("ASSET_IMPORT_STAGE_CHANGED");
              assertStage(staged.file, staged.stat);
            }
            if (cover) {
              const sourceNow = fs.lstatSync(selected.source, { bigint: true, throwIfNoEntry: false });
              if (!sourceNow?.isFile() || fileIdentity(sourceNow) !== fileIdentity(selected.initial)) throw Error("SOURCE_CHANGED");
            }

            let asset = current.asset;
            if (!asset) {
              if (!staged) throw Error("DISK_SPACE");
              asset = { ...staged.format, sha256, bytes: candidate.bytes, kind, id: randomUUID(),
                createdAt: s.now().toISOString(), source: "import", label: path.basename(selected.real) };
              if (!current.stamp) {
                fs.mkdirSync(path.dirname(current.file), { recursive: true });
                assetPath(s, asset);
                let publication;
                try { publication = publishStagedFile(staged.file, current.file); }
                catch (error) {
                  if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
                  throw error;
                }
                created = current.file;
                // Retire the staging alias before later requests can inspect the managed inode.
                if (publication === "linked") fs.unlinkSync(staged.file);
              }
              s.save("assets", asset);
            }
            if (work && workId) {
              work.assets = { ...work.assets, [role]: asset.id };
              if (role === "audio_A") work.lyricsConfirmation = null;
              work.assetHistory = [...new Set([...(work.assetHistory || []), asset.id])];
              s.save("works", work);
              repo.audit("asset.import", workId, { assetId: asset.id, role });
              s.refreshRunForWork(workId, id => {
                if (id !== asset.id && !verifiedCompanions.has(id)) throw Error("ASSET_MISSING_OR_CORRUPT");
              });
            }
            return { value: commit(asset, format) };
          });
        } catch (error) {
          if (created && staged && assetPath(s, { sha256, ext: staged.format.ext }) === created) {
            const state = fs.lstatSync(created, { bigint: true, throwIfNoEntry: false });
            if (state?.dev === staged.stat.dev && state.ino === staged.stat.ino) fs.unlinkSync(created);
          }
          throw error;
        }
      });
      if (imported) return imported.value;
    }
    throw Error("ASSET_IMPORT_TARGET_CHANGED");
  } catch (error) {
    if (signal?.aborted) throw Error("WORKSPACE_CHANGED");
    throw error;
  } finally {
    await removeStage(owned);
  }
}
