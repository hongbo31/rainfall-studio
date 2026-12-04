import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import test from "node:test";
import { ZipArchive } from "archiver";
import Database from "better-sqlite3";
import { recordBackupExportTelemetry, verifyWorkspaceBackup } from "../../scripts/performance/backup-export-journey.mjs";

const sha256 = value => createHash("sha256").update(value).digest("hex");

async function archiveFixture(t, { approval = false, deletedApproval = false, eraseApproval = false, changeEntry } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rainfall-backup-export-test-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const dbFile = path.join(root, "source.sqlite");
  const database = new Database(dbFile);
  const bytes = Buffer.from("managed audio"), hash = sha256(bytes);
  const asset = { id: "asset", sha256: hash, bytes: bytes.length, ext: "wav", kind: "audio", mime: "audio/wav" };
  const mediaPath = `media/sha256/${hash.slice(0, 2)}/${hash}.wav`;
  const work = { id: "work", title: "synthetic work", assets: { audio_A: "asset" }, revision: 1 };
  database.exec("CREATE TABLE assets(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE works(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE approvals(id TEXT PRIMARY KEY, data TEXT);");
  database.prepare("INSERT INTO assets VALUES (?,?)").run(asset.id, JSON.stringify(asset));
  database.prepare("INSERT INTO works VALUES (?,?)").run(work.id, JSON.stringify(work));
  const approvalMarker = "backup-approval-c9ce99d1";
  if (approval || deletedApproval) database.prepare("INSERT INTO approvals VALUES (?,?)").run(approvalMarker, '{"approved":true}');
  if (deletedApproval) {
    database.pragma(`secure_delete=${eraseApproval ? "ON" : "OFF"}`);
    database.prepare("DELETE FROM approvals").run();
  }
  database.close();
  const sqlite = fs.readFileSync(dbFile);
  const manifest = { formatVersion: 1, schemaVersion: 3, appVersion: "0.2.0", mode: "production", createdAt: "2026-12-03T00:00:00.000Z",
    files: [{ name: "database.sqlite", bytes: sqlite.length, sha256: sha256(sqlite) }, { name: mediaPath, bytes: bytes.length, sha256: hash }] };
  const entries = new Map([["database.sqlite", sqlite], [mediaPath, bytes], ["manifest.json", JSON.stringify(manifest)]]);
  changeEntry?.(entries, manifest, mediaPath);
  const output = path.join(root, "backup.zip");
  const archive = new ZipArchive();
  const writer = fs.createWriteStream(output);
  const done = finished(writer);
  archive.pipe(writer);
  for (const [name, value] of entries) archive.append(value, { name });
  await archive.finalize();
  await done;
  return { output, fixture: { verificationRoot: root, media: [{ name: mediaPath, asset }], works: [work], approval: { id: approvalMarker } }, dbHash: sha256(sqlite) };
}

test("backup verifier checks the database against the archive SHA, reads actual SQLite, and validates media", async t => {
  const { output, fixture, dbHash } = await archiveFixture(t);
  const result = await verifyWorkspaceBackup(output, fixture);
  assert.equal(result.databaseSha256, dbHash);
  assert.equal(result.entries, 3);
  assert.equal(result.approvalsExcluded, true);
});

test("backup verifier rejects leaked approvals, wrong database digest, corrupt media, and foreign entries", async t => {
  const cases = [
    [{ approval: true }, /backup excludes approvals/u],
    [{ changeEntry: (entries, manifest) => {
      manifest.files.find(item => item.name === "database.sqlite").sha256 = "0".repeat(64);
      entries.set("manifest.json", JSON.stringify(manifest));
    } }, /backup manifest file digests/u],
    [{ changeEntry: (entries, _, name) => entries.set(name, Buffer.alloc(entries.get(name).length)) }, /backup media SHA-256/u],
    [{ changeEntry: entries => entries.set("credentials.json", "private") }, /unexpected backup entry/u],
  ];
  for (const [options, message] of cases) {
    const { output, fixture } = await archiveFixture(t, options);
    await assert.rejects(verifyWorkspaceBackup(output, fixture), message);
  }
});

test("backup verifier distinguishes logically deleted approval rows from full removal of their bytes", async t => {
  for (const eraseApproval of [false, true]) {
    const { output, fixture } = await archiveFixture(t, { deletedApproval: true, eraseApproval });
    const result = await verifyWorkspaceBackup(output, fixture);
    assert.equal(result.approvalsExcluded, true);
    assert.equal(result.approvalBytesRetained, !eraseApproval);
  }
});

test("backup metrics require a single Main/Core export and a phase covering the unique media", () => {
  const main = { source: "main", kind: "main-rpc", name: "internal.export", durationMs: 7 };
  const core = { ...main, source: "core", kind: "core-request" };
  const phase = { ...core, kind: "core-query-phase", name: "backup.export", count: 5 };
  const report = { failures: [] };
  recordBackupExportTelemetry(report, [main, core, phase], 5);
  assert.equal(report.verifiedUniqueMedia, 5);
  assert.deepEqual(report.failures, []);
  const missing = { failures: [] };
  recordBackupExportTelemetry(missing, [main, core], 5);
  assert.deepEqual(missing.failures.map(({ name }) => name), ["backupExport.uniqueMedia"]);
});
