import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";
import { ownedDirectoryIdentity } from "../shared/owned-temp";
import { verifyPlanPuleAudioFile } from "../shared/plan-pule";

const uuid = z.uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const timestamp = z.string().refine(text => Number.isFinite(Date.parse(text)));
const version = z.object({ version: z.enum(["A", "B"]), assetId: uuid, sha256: hash, externalId: z.string() });
const submission = z.object({
  runId: uuid, itemId: z.string(), state: z.literal("succeeded"), updatedAt: timestamp,
  result: z.object({ trackingId: z.string(),
    songIds: z.tuple([z.string(), z.string()]),
    sunoWavs: z.object({ requestId: uuid, sha256: z.tuple([hash.nullable(), hash.nullable()]) }),
  }),
});
const completedItem = z.object({
  runId: uuid, state: z.literal("completed"), workId: uuid, updatedAt: timestamp, versions: z.array(version),
});
const completedArchive = z.object({
  state: z.literal("succeeded"), updatedAt: timestamp, evidenceId: uuid,
  result: z.object({ workId: uuid, versions: z.array(version) }),
});
const workSchema = z.object({ provider: z.literal("suno_cn"), assets: z.record(z.string(), uuid), providerSongIds: z.array(z.string()) });
const assetSchema = z.object({
  kind: z.literal("audio"), ext: z.literal("wav"), bytes: z.number().int().positive(), sha256: hash,
});

type Row = { data: string };
const readStat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const fingerprint = (stat: fs.BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(":");
const value = (row: Row | undefined) => row && JSON.parse(row.data).value;
const row = (record: Row | undefined) => record && JSON.parse(record.data);

/** Use immutable evidence from an already committed archive; do not mark incomplete runs for expiry. */
function archivedVersions(db: DatabaseSync, requestId: string, now: number) {
  const trackingId = "suno-cn:" + requestId;
  const matches = db.prepare(
    "SELECT data FROM settings WHERE id LIKE 'plan-center:stage:%' AND json_extract(data,'$.value.stage')='music_submit'" +
    " AND json_extract(data,'$.value.result.trackingId')=? LIMIT 2"
  ).all(trackingId) as Row[];
  if (matches.length !== 1) return;
  const prepared = submission.safeParse(value(matches[0]));
  if (!prepared.success) return;
  const identity = prepared.data;
  const { runId, itemId, result } = identity;
  if (result.sunoWavs.requestId !== requestId || !itemId.startsWith(runId + ":item:") || !/^[0-9]+$/u.test(itemId.slice(runId.length + 6)) ||
      result.songIds[0] !== requestId + ":A" || result.songIds[1] !== requestId + ":B") return;
  const attempts = db.prepare(
    "SELECT data FROM settings WHERE id GLOB ? AND json_extract(data,'$.value.stage') IN ('music_submit','music_assets')"
  ).all("plan-center:stage:" + runId + ":" + itemId + ":*") as Row[];
  if (!attempts.length || attempts.some(attempt => !["succeeded", "failed", "not_found"].includes(value(attempt)?.state))) return;
  const archives = attempts.filter(attempt => value(attempt)?.stage === "music_assets" && value(attempt)?.state === "succeeded");
  if (archives.length !== 1) return;
  const committed = completedArchive.safeParse(value(archives[0]));
  const getSetting = db.prepare("SELECT data FROM settings WHERE id=?");
  const item = completedItem.safeParse(value(getSetting.get("plan-center:item:" + itemId) as Row | undefined));
  if (!item.success || !committed.success || item.data.runId !== runId ||
      item.data.workId !== committed.data.result.workId || item.data.workId !== committed.data.evidenceId) return;
  if (now - Math.max(Date.parse(item.data.updatedAt), Date.parse(committed.data.updatedAt), Date.parse(identity.updatedAt)) <
      diagnosticRetentionMs) return;
  const work = workSchema.safeParse(row(db.prepare("SELECT data FROM works WHERE id=?").get(item.data.workId) as Row | undefined));
  if (!work.success) return;
  const getAsset = db.prepare("SELECT data FROM assets WHERE id=?");
  return committed.data.result.versions.flatMap(archived => {
    const index = archived.version === "A" ? 0 : 1;
    if (archived.sha256 !== result.sunoWavs.sha256[index] || archived.externalId !== result.songIds[index] ||
        work.data.assets["audio_" + archived.version] !== archived.assetId ||
        !work.data.providerSongIds.includes(archived.externalId) ||
        !item.data.versions.some(itemVersion =>
          itemVersion.version === archived.version && itemVersion.assetId === archived.assetId &&
          itemVersion.sha256 === archived.sha256 && itemVersion.externalId === archived.externalId)) return [];
    const asset = assetSchema.safeParse(row(getAsset.get(archived.assetId) as Row | undefined));
    return asset.success && asset.data.sha256 === archived.sha256 ? [{ ...archived, bytes: asset.data.bytes }] : [];
  });
}

/** Apply only while the offline caller holds the data-root workspace lease. */
export async function sweepArchivedSunoWaves(dataRoot: string, { now = Date.now(), dryRun = true } = {}) {
  const report = { scanned: 0, eligible: 0, removed: 0, bytesEligible: 0, bytesRemoved: 0, skipped: 0, errors: 0 };
  let db: DatabaseSync | undefined;
  try {
    if (!path.isAbsolute(dataRoot) || !Number.isFinite(now) || !ownedDirectoryIdentity(dataRoot)) return report;
    const root = path.resolve(dataRoot);
    const staging = path.join(root, "staging");
    const suno = path.join(staging, "suno-cn");
    const production = path.join(root, "production");
    const dbPath = path.join(production, "library.sqlite");
    const dbInfo = readStat(dbPath);
    if (!ownedDirectoryIdentity(suno) || !ownedDirectoryIdentity(production) ||
        !dbInfo?.isFile() || dbInfo.isSymbolicLink() || dbInfo.nlink !== 1n) return report;
    for (const request of await fs.promises.readdir(suno)) {
      if (!uuid.safeParse(request).success) continue;
      const directory = path.join(suno, request);
      const directoryIdentity = ownedDirectoryIdentity(directory);
      if (!directoryIdentity) continue;
      let proof: ReturnType<typeof archivedVersions>;
      let read = false;
      for (const take of ["A", "B"] as const) {
        const name = take + ".wav";
        const staged = path.join(directory, name);
        const stat = readStat(staged);
        if (!stat) continue;
        report.scanned++;
        try {
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n ||
              now - Number(stat.mtimeMs) < diagnosticRetentionMs) {
            report.skipped++;
            continue;
          }
          db ??= new DatabaseSync(dbPath, { readOnly: true });
          if (!read) {
            proof = archivedVersions(db, request, now);
            read = true;
          }
          const expected = proof?.filter(item => item.version === take);
          if (expected?.length !== 1) {
            report.skipped++;
            continue;
          }
          const evidence = expected[0];
          const media = path.join(root, "media", "sha256");
          const prefix = evidence.sha256.slice(0, 2);
          const archiveName = evidence.sha256 + ".wav";
          const archive = path.join(media, prefix, archiveName);
          const stored = readStat(archive);
          if (!ownedDirectoryIdentity(path.dirname(archive)) || !stored?.isFile() || stored.isSymbolicLink() ||
              stored.size !== stat.size || Number(stored.size) !== evidence.bytes || stored.ino === stat.ino && stored.dev === stat.dev) {
            report.skipped++;
            continue;
          }
          await verifyPlanPuleAudioFile(staging, ["suno-cn", request, name], evidence);
          await verifyPlanPuleAudioFile(media, [prefix, archiveName], evidence);
          report.eligible++;
          report.bytesEligible += evidence.bytes;
          if (dryRun) continue;
          const last = readStat(staged);
          const lastArchive = readStat(archive);
          if (ownedDirectoryIdentity(directory) !== directoryIdentity ||
              !last || !lastArchive || fingerprint(last) !== fingerprint(stat) ||
              fingerprint(lastArchive) !== fingerprint(stored)) {
            report.skipped++;
            continue;
          }
          fs.unlinkSync(staged);
          report.removed++;
          report.bytesRemoved += evidence.bytes;
        } catch { report.errors++; }
      }
    }
  } catch { report.errors++; }
  finally { db?.close(); }
  return report;
}
