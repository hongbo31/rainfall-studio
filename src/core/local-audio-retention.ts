import fs from "node:fs";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";
import { assetPath } from "./assets";
import type { Row } from "./database";
import type { Studio } from "./studio";

const pendingPrefix = "local-audio-retention:pending:";
const slots = ["audio_A", "audio_B"] as const;
const writerSliceBudgetMs = 25;

function fileIdentity(stat: fs.Stats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

function protectedWorks(s: Studio) {
  const protectedIds = new Set<string>();
  const activeRuns = new Set(s.repo.activePlanCenterRuns().map(row => row.value.id));
  const unsettledItems = new Set(s.repo.settingsByPrefix("plan-center:publish:")
    .filter(({ value }) => ["dispatching", "submitted", "reviewing", "unknown"].includes(value.state))
    .map(({ value }) => value.itemId));
  for (const { value: item } of s.repo.settingsByPrefix("plan-center:item:")) {
    // A completed song can expire independently of other songs in the same run.
    const unfinishedInActiveRun = item.state !== "completed" && activeRuns.has(item.runId);
    if (item.workId && (unfinishedInActiveRun || unsettledItems.has(item.id) || item.state === "unknown"))
      protectedIds.add(item.workId);
  }
  const pendingPublications = [
    "simple-publishing:request:v1:", "unified-publication:v1:",
    "tme-ai-prepare:job:", "tme-ai-submission:",
  ];
  const finished = new Set(["published", "succeeded", "completed", "rejected", "cancelled", "stopped"]);
  for (const prefix of pendingPublications) {
    for (const { value: job } of s.repo.settingsByPrefix(prefix)) {
      if (job?.workId && !finished.has(job.state)) protectedIds.add(job.workId);
    }
  }
  for (const run of s.all("runs")) {
    if (run.workId && !finished.has(run.state)) protectedIds.add(run.workId);
  }
  return protectedIds;
}

function createSweep(s: Studio, now: number) {
  const report = { works: 0, files: 0, bytes: 0, failures: 0 };
  if (s.mode !== "production" || s.closing) return { report, step: () => true };
  // Check the resolved media root too; a junction must not move the cleanup into another library.
  const root = fs.realpathSync.native(s.root);
  const ownedMedia = path.join(root, "media", "sha256");
  const cutoff = now - diagnosticRetentionMs;
  const inspect = (asset: Row) => {
    const file = assetPath(s, asset);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    const resolved = fs.realpathSync.native(file);
    const relative = path.relative(ownedMedia, resolved);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== asset.bytes ||
        relative !== path.join(asset.sha256.slice(0, 2), path.basename(file))) throw Error("ASSET_PATH_REJECTED");
    return { file, stat };
  };
  const removeRetiredFile = (id: string) => {
    try {
      s.repo.transaction(() => {
        const current = s.repo.maybe("settings", id);
        if (!current) return;
        const asset = current.value;
        // An import could have reused this content since a previous attempt at unlinking.
        if (!s.repo.assetsBySha256(asset.sha256).some(other => other.ext === asset.ext)) {
          const target = inspect(asset);
          if (target && fileIdentity(target.stat) === asset.identity) {
            fs.unlinkSync(target.file);
            report.files++;
            report.bytes += target.stat.size;
          }
        }
        s.db.prepare("DELETE FROM settings WHERE id=?").run(id);
      });
    } catch { report.failures++; }
  };
  const pendingIds = s.repo.settingsByPrefix(pendingPrefix).map(row => row.id);
  let pendingOffset = 0, offset = 0;
  let workIds: string[] | undefined;
  let version: string | undefined;
  const externalVersion = (value: string) => value.split(":", 1)[0];
  let worksById = new Map<string, Row>();
  let protectedIds = new Set<string>();
  let owners = new Map<string, number>();
  function refreshWorks() {
    const works = s.all("works");
    worksById = new Map(works.map(work => [work.id, work]));
    workIds ??= works.map(work => work.id);
    protectedIds = protectedWorks(s);
    owners = new Map<string, number>();
    for (const work of works) {
      const refs = new Set<string>([...Object.values<string>(work.assets ?? {}), ...(work.assetHistory ?? [])]);
      for (const id of refs) owners.set(id, (owners.get(id) ?? 0) + 1);
    }
  }
  function expire(work: Row, snapshotVersion: string) {
    if (work.source !== "external" || !Array.isArray(work.providerSongIds) ||
        !Array.isArray(work.audioVersions) || protectedIds.has(work.id)) return;
    const recordings = slots.flatMap(slot => work.assets?.[slot] ? [[slot, work.assets[slot]] as const] : []);
    if (!recordings.length) return;
    try {
      const retired: Row[] = [];
      const ids = new Set(recordings.map(([, id]) => id));
      for (const id of ids) {
        const asset = s.repo.maybe("assets", id);
        const confirmed = asset && work.audioVersions.some((version: Row) => version.assetId === id &&
          typeof version.providerSongId === "string" && version.providerSongId.length > 0 &&
          work.providerSongIds.includes(version.providerSongId));
        if (!asset || asset.kind !== "audio" || !confirmed || owners.get(id) !== 1 ||
            !Number.isFinite(Date.parse(asset.createdAt)) || Date.parse(asset.createdAt) >= cutoff ||
            s.repo.assetsBySha256(asset.sha256).some(other => other.id !== id && other.ext === asset.ext)) break;
        const target = inspect(asset);
        if (target && target.stat.mtimeMs >= cutoff) break;
        retired.push({ id: pendingPrefix + id, value: {
          id, sha256: asset.sha256, ext: asset.ext, bytes: asset.bytes,
          identity: target ? fileIdentity(target.stat) : null,
        } });
      }
      if (retired.length !== ids.size) return;
      const assets = { ...work.assets };
      for (const [slot] of recordings) delete assets[slot];
      const committed = s.repo.transaction(() => {
        // Other connections can write during file inspection. Take the write lock
        // before validating the snapshot and keep the pending unlink durable.
        if (externalVersion(s.repo.changeVersion()) !== snapshotVersion) return false;
        s.save("works", { ...work, assets, assetHistory: (work.assetHistory ?? []).filter((id: string) => !ids.has(id)),
          revision: work.revision + 1, localAudioExpiredAt: new Date(now).toISOString(), lyricsConfirmation: null });
        for (const row of retired) {
          s.save("settings", row);
          s.db.prepare("DELETE FROM assets WHERE id=?").run(row.value.id);
        }
        return true;
      });
      if (!committed) return false;
      report.works++;
      for (const row of retired) removeRetiredFile(row.id);
    } catch { report.failures++; }
  }
  function step() {
    const deadline = performance.now() + writerSliceBudgetMs;
    // Delayed deletion must use the current pending record, not one captured before a yield.
    while (pendingOffset < pendingIds.length) {
      removeRetiredFile(pendingIds[pendingOffset++]);
      if (performance.now() >= deadline) return false;
    }
    const startVersion = s.repo.changeVersion();
    if (version !== startVersion) refreshWorks();
    const ids = workIds ?? [];
    const snapshotVersion = externalVersion(startVersion);
    while (offset < ids.length) {
      const work = worksById.get(ids[offset]);
      if (work && expire(work, snapshotVersion) === false) {
        version = undefined;
        return false;
      }
      offset++;
      if (performance.now() >= deadline) break;
    }
    const endVersion = s.repo.changeVersion();
    // Our own retirements update the writer connection. If another connection committed
    // during this slice, do not carry its ownership snapshot into the next slice.
    version = snapshotVersion === externalVersion(endVersion) ? endVersion : undefined;
    return offset === ids.length;
  }
  return { report, step };
}

/** Expire generated recordings, yielding between writer slices so foreground work can proceed. */
export async function cleanupLocalSongAudioInSlices(s: Studio, checkpoint: <T>(run: () => T) => Promise<T>,
  canContinue: () => boolean, now = s.now().getTime()) {
  const sweep = await checkpoint(() => canContinue() ? createSweep(s, now) : undefined);
  if (!sweep) return { deferred: true };
  while (true) {
    const state = await checkpoint(() => canContinue() ? sweep.step() : "deferred");
    if (state === "deferred") return { ...sweep.report, deferred: true };
    if (state) return sweep.report;
    await nextTurn();
  }
}
