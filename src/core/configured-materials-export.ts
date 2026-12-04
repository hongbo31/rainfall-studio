import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeCheckedZip } from "./checked-zip";
import { assetPath } from "./assets";
import { digestExportFile, exportDirectoryIdentity, exportPathKey, inspectExportFile, publishConfiguredExport,
  readCheckedExportFile, sameExportInode, type ConfiguredExportControl, type ExportFileState } from "./configured-export-files";
import { hash } from "./database";
import { readDownloadArchiveRootConfiguration, resolveConfiguredDownloadArchiveRoot, type PlanArchiveCheckpoint } from "./download-archive";
import { materialEntries } from "./materials";
import type { Studio } from "./studio";

const archiveChanged = "DOWNLOAD_ARCHIVE_CHANGED";
const assetCorrupt = "ASSET_MISSING_OR_CORRUPT";
type Source = { state: ExportFileState; sha256: string };
type ArchiveInput = { file: ExportFileState; date: Date; sha256?: string };

function captureMaterials(s: Studio, batchId: string, exportedAt: Date) {
  const sources = new Map<string, Source>();
  const assets = new Map<string, ReturnType<Studio["locate"]>>();
  const view = Object.create(s) as Studio;
  // A completed pack will have verified every attachment. Legacy payloads may
  // use those identities while being built, without reading the binaries on Core's writer.
  view.locate = id => {
    const known = assets.get(id);
    if (known) return known;
    const asset = s.get("assets", id);
    const file = assetPath(s, asset);
    const state = sources.get(file)?.state ?? inspectExportFile(file);
    if (!state.stat?.isFile() || Number(state.stat.size) !== asset.bytes) throw Error(assetCorrupt);
    sources.set(file, { state, sha256: asset.sha256 });
    const location = { file, mime: asset.mime, bytes: asset.bytes };
    assets.set(id, location);
    return location;
  };
  const entries = materialEntries(view, batchId, exportedAt);
  return { entries, sources, stamp: hash([entries, [...sources].map(([file, source]) =>
    [file, source.state.stamp, source.sha256])]) };
}

async function* readArchiveInput(input: ArchiveInput, signal: AbortSignal) {
  const digest = input.sha256 ? createHash("sha256") : undefined;
  for await (const chunk of readCheckedExportFile(input.file, digest ? assetCorrupt : archiveChanged, signal)) {
    digest?.update(chunk);
    yield chunk;
  }
  if (digest && digest.digest("hex") !== input.sha256) throw Error(assetCorrupt);
}

export async function exportConfiguredMaterials(s: Studio, batchId: string, control: ConfiguredExportControl = {}) {
  const { checkpoint = async step => step(), signal, expectedDownloadRoot } = control;
  const repo = s.repo;
  const started = performance.now();
  const checked: PlanArchiveCheckpoint = step => checkpoint(() => {
    if (s.closing || s.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
    return step();
  });

  const readRoot = () => {
    const settings = readDownloadArchiveRootConfiguration(repo);
    const root = resolveConfiguredDownloadArchiveRoot(settings);
    if (!root) throw Error("DOWNLOAD_ROOT_REQUIRED");
    if (expectedDownloadRoot !== undefined && exportPathKey(path.resolve(expectedDownloadRoot)) !== exportPathKey(root))
      throw Error(archiveChanged);
    return { root, stamp: hash(settings) };
  };
  const initial = await checked(() => {
    const exportedAt = s.now();
    const root = readRoot();
    const materials = captureMaterials(s, batchId, exportedAt);
    const identity = exportDirectoryIdentity(root.root);
    let directory: string;
    try { directory = fs.mkdtempSync(path.join(root.root, ".rainfall-download-")); }
    catch { throw Error("DOWNLOAD_WRITE_FAILED"); }
    return { root, identity, exportedAt, materials, directory, stageIdentity: exportDirectoryIdentity(directory) };
  });
  const assertStage = () => {
    if (exportDirectoryIdentity(initial.root.root) !== initial.identity ||
        exportDirectoryIdentity(initial.directory) !== initial.stageIdentity) throw Error(archiveChanged);
  };
  const ownedFiles = new Map<string, fs.BigIntStats>();
  const captureFile = async (name: string, write: (handle: fs.promises.FileHandle) => Promise<void>) => {
    signal?.throwIfAborted();
    assertStage();
    const file = path.join(initial.directory, name);
    const handle = await fs.promises.open(file, "wx");
    let created: fs.BigIntStats;
    try {
      created = await handle.stat({ bigint: true });
      ownedFiles.set(file, created);
      assertStage();
      await write(handle);
    } finally {
      await handle.close();
    }
    const state = inspectExportFile(file);
    if (!state.stat?.isFile() || !sameExportInode(created, state.stat)) throw Error(archiveChanged);
    return state;
  };

  try {
    const inputs = new Map<string, ArchiveInput>();
    const { entries } = initial.materials;
    const references = new Map<string, number>();
    for (const { file } of entries) {
      if (file) references.set(file, (references.get(file) ?? 0) + 1);
    }
    for (const [file, { state, sha256 }] of initial.materials.sources) {
      if (!state.stat) throw Error(assetCorrupt);
      const date = state.stat.mtime;
      // Single-use assets are checked as they enter the ZIP. Only repeated
      // entries need a verified private snapshot to avoid reopening the source.
      if (references.get(file) === 1) {
        inputs.set(file, { file: state, date, sha256 });
        continue;
      }
      const snapshot = await captureFile(`asset-${inputs.size}`, async handle => {
        for await (const chunk of readCheckedExportFile(state, assetCorrupt, signal))
          await handle.writeFile(chunk);
      });
      if (snapshot.stat?.size !== state.stat.size ||
          await digestExportFile(snapshot, assetCorrupt, signal) !== sha256) throw Error(assetCorrupt);
      inputs.set(file, { file: snapshot, date });
    }

    const zip = await captureFile("materials.zip", handle =>
      writeCheckedZip(handle.createWriteStream(), function* (writing) {
        for (const { file, name, text } of entries) {
          const input = file && inputs.get(file);
          if (file && !input) throw Error(assetCorrupt);
          if (input) yield { name, date: input.date, chunks: readArchiveInput(input, writing) };
          else yield { name, date: initial.exportedAt, text };
        }
      }, "MATERIALS_ARCHIVE_ENTRY_INVALID", signal));
    const outputStem = path.join(initial.root.root, `Rainfall-materials-${initial.exportedAt.getTime()}`);
    let zipDigest: string | undefined;
    retry: for (let attempt = 0; attempt < 4; attempt++) {
      const observed = [inspectExportFile(outputStem + ".zip")];
      if (observed[0].stat) {
        zipDigest ??= await digestExportFile(zip, archiveChanged, signal);
        observed.push(inspectExportFile(`${outputStem} ${zipDigest.slice(0, 8)}.zip`));
      }
      let selected: ExportFileState | undefined;
      for (const candidate of observed) {
        if (!candidate.stat) { selected = candidate; break; }
        if (!candidate.stat.isFile() || candidate.stat.size !== zip.stat?.size) continue;
        try {
          if (await digestExportFile(candidate, "DOWNLOAD_TARGET_CHANGED", signal) === zipDigest) {
            selected = candidate;
            break;
          }
        } catch (error) {
          if ((error as Error).message === "DOWNLOAD_TARGET_CHANGED") continue retry;
          throw error;
        }
      }
      if (!selected) throw Error("DOWNLOAD_FILE_CONFLICT");
      const destination = selected;
      const published = await checked(() => {
        assertStage();
        if (readRoot().stamp !== initial.root.stamp ||
            captureMaterials(s, batchId, initial.exportedAt).stamp !== initial.materials.stamp ||
            inspectExportFile(zip.file).stamp !== zip.stamp) throw Error(archiveChanged);
        if (observed.some(previous => inspectExportFile(previous.file).stamp !== previous.stamp)) return false;
        return !!destination.stat || publishConfiguredExport(zip.file, destination.file);
      });
      if (published) {
        s.recordCorePerformance?.({ kind: "query-phase", label: "materials.export",
          durationMs: performance.now() - started, count: inputs.size });
        return { path: destination.file, uploaded: false };
      }
    }
    throw Error("DOWNLOAD_FILE_CONFLICT");
  } catch (error) {
    if (s.closing || s.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
    throw error;
  } finally {
    try {
      assertStage();
      for (const [file, created] of ownedFiles) {
        const state = inspectExportFile(file).stat;
        if (state?.isFile() && sameExportInode(created, state)) fs.unlinkSync(file);
      }
      fs.rmdirSync(initial.directory);
    } catch {
      // Do not delete a replacement directory or file.
    }
  }
}
