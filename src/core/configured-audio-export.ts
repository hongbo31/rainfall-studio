import fs from "node:fs";
import path from "node:path";
import { WorkAudioShareSchema } from "../shared/work-analysis";
import { assetPath } from "./assets";
import { digestExportFile as digest, exportDirectoryIdentity as directoryIdentity, exportPathKey as pathKey,
  inspectExportFile as inspect, publishConfiguredExport, readCheckedExportFile, sameExportInode as sameInode,
  type ConfiguredExportControl, type ExportFileState as FileState } from "./configured-export-files";
import { readDownloadArchiveRootConfiguration, resolveConfiguredDownloadArchiveRoot,
  resolveWorkDownloadFolder, type PlanArchiveCheckpoint } from "./download-archive";
import { ensureDownloadSubfolder } from "./download-filenames";
import type { Studio } from "./studio";
import { workAudioExportInfo } from "./work-audio-share";

type Stage = { directory: string; identity: string; file: string; opened?: fs.BigIntStats };

export async function exportConfiguredWorkAudio(s: Studio, input: unknown, control: ConfiguredExportControl = {}) {
  const { checkpoint = async step => step(), signal, expectedDownloadRoot } = control;
  const selection = WorkAudioShareSchema.parse(input);
  const repo = s.repo;
  const started = performance.now();
  const checked: PlanArchiveCheckpoint = step => checkpoint(() => {
    if (s.closing || s.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
    return step();
  });

  const readScope = () => {
    const { filename, version } = workAudioExportInfo(s, selection);
    const settings = readDownloadArchiveRootConfiguration(repo);
    const root = resolveConfiguredDownloadArchiveRoot(settings);
    if (!root) throw Error("DOWNLOAD_ROOT_REQUIRED");
    if (expectedDownloadRoot !== undefined && pathKey(path.resolve(expectedDownloadRoot)) !== pathKey(root))
      throw Error("DOWNLOAD_ARCHIVE_CHANGED");
    const folder = resolveWorkDownloadFolder(repo, selection.workId, version);
    const directory = folder ? path.join(root, ...folder) : root;
    const relative = path.relative(fs.realpathSync.native(s.root), directory);
    if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
      throw Error("SHARE_DESTINATION_IN_LIBRARY");

    const asset = s.get("assets", selection.assetId);
    const source = inspect(assetPath(s, asset));
    if (!source.stat?.isFile() || Number(source.stat.size) !== asset.bytes)
      throw Error("ASSET_MISSING_OR_CORRUPT");
    const sha256: string = asset.sha256;
    return { root, folder, directory, filename, version, source, sha256,
      stamp: JSON.stringify([settings, directory, filename, source.file, source.stamp, sha256]) };
  };

  const initial = await checked(() => {
    const scope = readScope();
    scope.folder?.reduce(ensureDownloadSubfolder, scope.root);
    return { ...scope, directoryStamp: directoryIdentity(scope.directory) };
  });
  const assertScope = () => {
    if (readScope().stamp !== initial.stamp || directoryIdentity(initial.directory) !== initial.directoryStamp)
      throw Error("DOWNLOAD_ARCHIVE_CHANGED");
  };
  const { name, ext } = path.parse(initial.filename);
  const destinations = [initial.filename, `${name} ${initial.sha256.slice(0, 8)}${ext}`];
  let stage: Stage | undefined;
  let copy: FileState | undefined;
  let sourceVerified = false;

  try {
    retry: for (let attempt = 0; attempt < 4; attempt++) {
      const observed = await checked(() => {
        assertScope();
        return destinations.map(filename => inspect(path.join(initial.directory, filename)));
      });
      let target: FileState | undefined;
      for (const candidate of observed) {
        if (!candidate.stat) {
          target = candidate;
          break;
        }
        if (!candidate.stat.isFile() || candidate.stat.size !== initial.source.stat!.size ||
            sameInode(candidate.stat, initial.source.stat!)) continue;
        let checksum: string;
        try { checksum = await digest(candidate, "DOWNLOAD_TARGET_CHANGED", signal); }
        catch (error) {
          if ((error as Error).message === "DOWNLOAD_TARGET_CHANGED") continue retry;
          throw error;
        }
        if (checksum === initial.sha256) {
          target = candidate;
          break;
        }
      }
      if (!target) throw Error("DOWNLOAD_FILE_CONFLICT");

      if (!target.stat && !copy) {
        stage = await checked(() => {
          assertScope();
          let directory: string;
          try { directory = fs.mkdtempSync(path.join(initial.directory, ".rainfall-download-")); }
          catch { throw Error("DOWNLOAD_WRITE_FAILED"); }
          return { directory, identity: directoryIdentity(directory), file: path.join(directory, "audio") };
        });
        const handle = await fs.promises.open(stage.file, "wx");
        try {
          stage.opened = await handle.stat({ bigint: true });
          if (directoryIdentity(stage.directory) !== stage.identity) throw Error("DOWNLOAD_ARCHIVE_CHANGED");
          for await (const chunk of readCheckedExportFile(initial.source, "ASSET_MISSING_OR_CORRUPT", signal))
            await handle.writeFile(chunk);
          await handle.datasync();
        } finally {
          await handle.close();
        }
        copy = inspect(stage.file);
        if (!copy.stat?.isFile() || !sameInode(copy.stat, stage.opened) || copy.stat.size !== initial.source.stat!.size ||
            await digest(copy, "ASSET_MISSING_OR_CORRUPT", signal) !== initial.sha256)
          throw Error("ASSET_MISSING_OR_CORRUPT");
        sourceVerified = true;
      } else if (!sourceVerified) {
        if (await digest(initial.source, "ASSET_MISSING_OR_CORRUPT", signal) !== initial.sha256)
          throw Error("ASSET_MISSING_OR_CORRUPT");
        sourceVerified = true;
      }

      const chosen = target;
      const published = await checked(() => {
        assertScope();
        if (observed.some(previous => inspect(previous.file).stamp !== previous.stamp)) return false;
        if (!chosen.stat && stage && copy) {
          if (directoryIdentity(stage.directory) !== stage.identity || inspect(stage.file).stamp !== copy.stamp)
            throw Error("DOWNLOAD_ARCHIVE_CHANGED");
          return publishConfiguredExport(stage.file, chosen.file);
        }
        return true;
      });
      if (published) {
        s.recordCorePerformance({ kind: "query-phase", label: "workAudio.export", durationMs: performance.now() - started, count: 1 });
        return { path: chosen.file, notice: `已保存 ${initial.version} 版原始音频` };
      }
    }
    throw Error("DOWNLOAD_FILE_CONFLICT");
  } catch (error) {
    if (signal?.aborted || s.closing || s.repo !== repo) throw Error("WORKSPACE_CHANGED");
    throw error;
  } finally {
    if (stage) {
      try {
        if (directoryIdentity(initial.directory) === initial.directoryStamp && directoryIdentity(stage.directory) === stage.identity) {
          const file = inspect(stage.file).stat;
          if (stage.opened && file?.isFile() && sameInode(file, stage.opened)) fs.unlinkSync(stage.file);
          fs.rmdirSync(stage.directory);
        }
      } catch {
        // The directory may have moved. Do not clean up through a replacement path.
      }
    }
  }
}
