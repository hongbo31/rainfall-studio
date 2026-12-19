import fs from "node:fs";
import path from "node:path";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";
import { assetPath } from "./assets";
import type { Row } from "./database";
import type { Studio } from "./studio";

const pendingPrefix = "local-audio-retention:pending:";
const slots = ["audio_A", "audio_B"] as const;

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

/** Expire generated recordings; work metadata and export locations are independent. */
export function cleanupLocalSongAudio(s: Studio, now = s.now().getTime()) {
  const report = { works: 0, files: 0, bytes: 0, failures: 0 };
  if (s.mode !== "production" || s.closing) return report;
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
  const removeRetiredFile = (row: Row) => {
    try {
      const asset = row.value;
      // An import could have reused this content since a previous attempt at unlinking.
      if (!s.repo.assetsBySha256(asset.sha256).some(other => other.ext === asset.ext)) {
        const target = inspect(asset);
        if (target && fileIdentity(target.stat) === asset.identity) {
          fs.unlinkSync(target.file);
          report.files++;
          report.bytes += target.stat.size;
        }
      }
      s.db.prepare("DELETE FROM settings WHERE id=?").run(row.id);
    } catch { report.failures++; }
  };
  for (const row of s.repo.settingsByPrefix(pendingPrefix)) removeRetiredFile(row);

  const works = s.all("works");
  const protectedIds = protectedWorks(s);
  const owners = new Map<string, number>();
  for (const work of works) {
    const refs = new Set<string>([...Object.values<string>(work.assets ?? {}), ...(work.assetHistory ?? [])]);
    for (const id of refs) owners.set(id, (owners.get(id) ?? 0) + 1);
  }
  for (const work of works) {
    if (work.source !== "external" || !Array.isArray(work.providerSongIds) ||
        !Array.isArray(work.audioVersions) || protectedIds.has(work.id)) continue;
    const recordings = slots.flatMap(slot => work.assets?.[slot] ? [[slot, work.assets[slot]] as const] : []);
    if (!recordings.length) continue;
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
      if (retired.length !== ids.size) continue;
      const assets = { ...work.assets };
      for (const [slot] of recordings) delete assets[slot];
      s.repo.transaction(() => {
        s.save("works", { ...work, assets, assetHistory: (work.assetHistory ?? []).filter((id: string) => !ids.has(id)),
          revision: work.revision + 1, localAudioExpiredAt: new Date(now).toISOString(), lyricsConfirmation: null });
        for (const row of retired) {
          s.save("settings", row);
          s.db.prepare("DELETE FROM assets WHERE id=?").run(row.value.id);
        }
      });
      report.works++;
      for (const row of retired) removeRetiredFile(row);
    } catch { report.failures++; }
  }
  return report;
}
