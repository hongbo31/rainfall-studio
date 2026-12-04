import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { ZipArchive } from "archiver";
import Database from "better-sqlite3";
import { seedBackupWavRecords } from "./backup-export-journey.mjs";
import { measureOverlappingExport } from "./materials-export-journey.mjs";
import { hashFile } from "./work-audio-export-journey.mjs";

export const backupRestoreBudgetsMs = Object.freeze({ restoreMs: 5_000, concurrentRevisionMs: 250 });
const archiveName = "performance-workspace-restore.zip";

export async function seedBackupRestore(studio, Studio, artistId, accountId, outputRoot) {
  const donorRoot = path.join(path.dirname(studio.root), "restore-donor");
  const sourceDatabase = path.join(donorRoot, "production", "library.sqlite");
  fs.mkdirSync(path.dirname(sourceDatabase), { recursive: true });
  await studio.db.backup(path.toNamespacedPath(sourceDatabase));
  const donor = new Studio(donorRoot, "production");
  const archive = path.join(outputRoot, archiveName);
  const originalMarker = { id: "performance-restore-original-only", value: randomUUID() };
  const restoredMarker = { id: "performance-restore-archived-only", value: randomUUID() };
  const account = { ...studio.get("accounts", accountId), authStatus: "connected", scopes: ["synthetic-read"] };
  const receipt = studio.get("settings", "tme-ai-submission:tme-client-0000");
  let works, media, plans;
  try {
    works = seedBackupWavRecords(donor, artistId);
    donor.save("accounts", account);
    donor.save("approvals", { id: randomUUID(), approved: true });
    donor.save("settings", restoredMarker);
    plans = ["plan-center:plan:", "publication-task:definition:"].map(prefix => {
      const row = donor.repo.db.prepare("SELECT data FROM settings WHERE id >= ? AND id < ? ORDER BY id LIMIT 1")
        .get(prefix, `${prefix}\uffff`);
      const record = JSON.parse(row.data);
      return donor.save("settings", { ...record, value: { ...record.value, enabled: true } });
    });
    media = donor.all("assets").map(asset => {
      const name = `media/sha256/${asset.sha256.slice(0, 2)}/${asset.sha256}.${asset.ext}`;
      return { name, asset, source: path.join(donorRoot, name), target: path.join(studio.root, name) };
    });
  } finally {
    donor.close();
  }
  assert.equal(media.length, 5, "restore fixture must contain only the five archived WAVs");
  const databaseSha256 = await hashFile(sourceDatabase);
  const manifest = { formatVersion: 1, schemaVersion: 3, appVersion: "0.2.0", mode: "production", createdAt: new Date().toISOString(), files: [
    { name: "database.sqlite", bytes: fs.statSync(sourceDatabase).size, sha256: databaseSha256 },
    ...media.map(({ name, asset }) => ({ name, bytes: asset.bytes, sha256: asset.sha256 })),
  ] };
  const zip = new ZipArchive({ zlib: { level: 6 } });
  const written = pipeline(zip, fs.createWriteStream(archive, { flags: "wx" }));
  zip.file(sourceDatabase, { name: "database.sqlite" });
  for (const { name, source } of media) zip.file(source, { name });
  zip.append(JSON.stringify(manifest), { name: "manifest.json" });
  await Promise.all([zip.finalize(), written]);
  const archiveSha256 = await hashFile(archive);
  studio.save("settings", originalMarker);
  const sentinel = path.join(studio.root, "performance-restore-keep.txt");
  fs.writeFileSync(sentinel, "synthetic original workspace file\n", { flag: "wx" });
  fs.writeFileSync(path.join(studio.root, "performance-backup-restore.json"), JSON.stringify("restore"), { flag: "wx" });
  return { liveDatabase: studio.repo.filename, sourceDatabase, databaseSha256, archive, archiveSha256,
    sentinel, receipt, account, plans, originalMarker, restoredMarker, works, media };
}

export function backupRestoreCoverage(fixture) {
  if (!fixture) return {};
  return { backupRestorePaths: fixture.media.map(({ name, asset }) => ({ name, bytes: asset.bytes }))
    .sort((left, right) => left.name.localeCompare(right.name)) };
}

function withDatabase(file, read) {
  const db = new Database(path.toNamespacedPath(file), { readonly: true, fileMustExist: true });
  try {
    return read(db, (table, id) => JSON.parse(db.prepare(`SELECT data FROM ${table} WHERE id = ?`).get(id)?.data ?? "null"));
  } finally {
    db.close();
  }
}

export async function verifyRestoredWorkspace(fixture, result) {
  const { liveDatabase, media, works, account, receipt, plans, originalMarker, restoredMarker, archiveSha256 } = fixture;
  assert.equal(result?.restored, true, "restore receipt");
  assert.equal(result.plansDisabled, true, "restore receipt must suspend plans");
  assert.equal(result.accountsRequireAuthorization, true, "restore receipt must require account authorization");
  const previous = typeof result.previous === "string" && fs.existsSync(result.previous) ? fs.realpathSync(result.previous) : null;
  assert.ok(previous && path.dirname(previous) === path.dirname(liveDatabase) &&
    path.basename(previous).startsWith(`${path.basename(liveDatabase)}.previous-`), "previous workspace must remain beside the target database");
  withDatabase(previous, (_db, read) => {
    assert.deepEqual(read("settings", originalMarker.id), originalMarker, "previous workspace original marker");
    assert.deepEqual(read("settings", receipt.id), receipt, "previous workspace publication receipt");
    assert.equal(read("settings", restoredMarker.id), null, "previous workspace remained original");
  });
  const targetWal = `${liveDatabase}-wal`;
  const walBytes = fs.statSync(targetWal, { throwIfNoEntry: false })?.size ?? 0;
  assert.ok(walBytes > 0, "restored workspace has an active WAL");
  withDatabase(liveDatabase, (db, read) => {
    assert.equal(db.pragma("journal_mode", { simple: true }), "wal", "restored workspace SQLite journal mode");
    assert.equal(db.pragma("quick_check", { simple: true }), "ok", "restored SQLite integrity");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM approvals").get().count, 0, "restored approvals are cleared");
    const audit = db.prepare("SELECT data FROM audit WHERE json_extract(data, '$.type') = 'backup.restore' ORDER BY rowid DESC LIMIT 1").get();
    assert.equal(JSON.parse(audit?.data ?? "null")?.details?.sourceHash, archiveSha256, "restore audit source hash");
    assert.deepEqual(read("settings", receipt.id), receipt, "restored publication receipt");
    assert.deepEqual(read("settings", restoredMarker.id), restoredMarker, "restored workspace marker");
    assert.equal(read("settings", originalMarker.id), null, "target database was replaced by restored workspace");
    assert.deepEqual(read("accounts", account.id), { ...account, authStatus: "reauth_required", scopes: [] }, "restored account needs authorization");
    for (const plan of plans) assert.equal(read("settings", plan.id)?.value.enabled, false, "restored plan is disabled");
    for (const { asset } of media) assert.deepEqual(read("assets", asset.id), asset, "restored asset metadata");
    for (const work of works) {
      const { id, title, assets, revision } = read("works", work.id) ?? {};
      assert.deepEqual({ id, title, assets, revision }, work, "restored work record");
    }
  });
  for (const { asset, target } of media) {
    assert.equal(fs.statSync(target, { throwIfNoEntry: false })?.size, asset.bytes, "restored media length");
    assert.equal(await hashFile(target), asset.sha256, "restored media SHA-256");
  }
  return { restoredMedia: media.length, walBytes, receiptPreserved: true, previousWorkspacePreserved: true,
    accountsRequireAuthorization: true, plansDisabled: true, auditSourceHashVerified: true };
}

export async function exerciseBackupRestore(fixture, invoke, readRevision, readWorks, measureBaseline = false) {
  const { liveDatabase, sourceDatabase, databaseSha256, archive, archiveSha256, works, media } = fixture;
  assert.equal(await hashFile(archive), archiveSha256, "fixture archive SHA-256");
  const sentinel = await hashFile(fixture.sentinel);
  const active = await readWorks(works.map(work => work.id));
  assert.ok(active?.ok);
  assert.deepEqual(active.value, [], "archived works must be absent before restore");
  assert.ok(media.every(({ target }) => !fs.existsSync(target)), "archived media must be absent before restore");
  withDatabase(liveDatabase, (_db, read) => assert.deepEqual(read("settings", fixture.originalMarker.id), fixture.originalMarker));
  const rejected = [["backup", archive], ["backup", liveDatabase], ["legacy"], ["audio_A"]];
  for (const [role, workId] of rejected) {
    const result = await invoke(role, workId);
    assert.equal(result?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", `rejected ${role} picker invocation`);
  }

  const { result, exportMs: restoreMs, concurrentRevisionMs, exportStillPending: restoreStillPending,
    revisionCompletedDuringExport: revisionCompletedDuringRestore } =
    await measureOverlappingExport(() => invoke("backup"), readRevision);
  assert.equal(result?.ok, true, JSON.stringify(result?.error));
  const report = await verifyRestoredWorkspace(fixture, result.value);
  const reopened = await readWorks(works.map(work => work.id));
  assert.ok(reopened?.ok);
  const byId = (left, right) => left.id.localeCompare(right.id);
  assert.deepEqual(reopened.value.map(({ id, title, assets, revision }) => ({ id, title, assets, revision })).sort(byId),
    works.slice().sort(byId), "restored works read back through the bridge");
  assert.equal(await hashFile(archive), archiveSha256, "source archive preserved");
  assert.equal(await hashFile(sourceDatabase), databaseSha256, "source SQLite preserved");
  assert.equal(await hashFile(fixture.sentinel), sentinel, "original workspace sentinel preserved");
  for (const { asset, source } of media) assert.equal(await hashFile(source), asset.sha256, "original donor media preserved");

  const timings = { restoreMs, concurrentRevisionMs };
  const failures = Object.entries(timings).filter(([name, ms]) => !measureBaseline && ms > backupRestoreBudgetsMs[name])
    .map(([name, measured]) => ({ name: `backupRestore.${name}`, measured, budget: backupRestoreBudgetsMs[name] }));
  if (!measureBaseline && (!restoreStillPending || !revisionCompletedDuringRestore))
    failures.push({ name: "backupRestore.concurrentRevisionOverlap", restoreStillPending, revisionCompletedDuringRestore });
  return { ...report, ...timings, revisionCompletedDuringRestore, sourcePreserved: true, archiveSha256, databaseSha256,
    rejectedInvocations: rejected.length, measurementBaseline: measureBaseline, budgetsMs: backupRestoreBudgetsMs, failures };
}

export function recordBackupRestoreTelemetry(report, events, expectedMedia, measureBaseline = false) {
  const main = events.filter(row => row.source === "main" && row.kind === "main-rpc" && row.name === "internal.import");
  const core = events.filter(row => row.source === "core" && row.kind === "core-request" && row.name === "internal.import");
  report.mainRestoreMs = main[0]?.durationMs;
  report.coreRestoreMs = core[0]?.durationMs;
  report.coreRestoreQueueWaitMs = core[0]?.queueWaitMs;
  if (main.length !== 1 || core.length !== 1 || [...main, ...core].some(row => !Number.isFinite(row.durationMs)))
    report.failures.push({ name: "backupRestore.transportCalls", main: main.length, core: core.length });
  const phases = events.filter(row => row.source === "core" && row.kind === "core-query-phase" && row.name === "backup.restore");
  const stages = events.filter(row => row.source === "core" && row.kind === "core-query-phase" &&
    row.name.startsWith("backup.restore.") && Number.isFinite(row.durationMs));
  if (stages.length) report.coreRestorePhasesMs = Object.fromEntries(stages.map(({ name, durationMs }) => [name.slice("backup.restore.".length), durationMs]));
  report.verifiedUniqueMedia = phases.length === 1 ? phases[0].count : null;
  if (!measureBaseline || phases.length) {
    if (report.verifiedUniqueMedia !== expectedMedia || !Number.isFinite(phases[0]?.durationMs))
      report.failures.push({ name: "backupRestore.uniqueMedia", measured: report.verifiedUniqueMedia, expected: expectedMedia });
    else report.coreRestorePhaseMs = phases[0].durationMs;
  }
}
