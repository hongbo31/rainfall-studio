import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { recordBackupRestoreTelemetry, verifyRestoredWorkspace } from "../../scripts/performance/backup-restore-journey.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");

function restoredFixture(t, mutate) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rainfall-backup-restore-test-"));
  const liveDatabase = path.join(root, "library.sqlite");
  const previous = `${liveDatabase}.previous-1`;
  const original = new Database(previous), live = new Database(liveDatabase);
  t.after(() => { live.close(); original.close(); fs.rmSync(root, { recursive: true }); });
  for (const db of [original, live]) {
    db.exec(["works", "assets", "settings", "accounts", "approvals", "audit"].map(table => `CREATE TABLE ${table}(id TEXT PRIMARY KEY, data TEXT);`).join(""));
    db.pragma("journal_mode=WAL");
  }
  const save = (db, table, row) => db.prepare(`INSERT INTO ${table} VALUES (?,?)`).run(row.id, JSON.stringify(row));
  const work = { id: "work", title: "restored work", assets: { audio_A: "asset" }, revision: 1 };
  const plan = { id: "plan-center:plan:p", value: { enabled: true } };
  const task = { id: "publication-task:definition:t", value: { enabled: true } };
  const receipt = { id: "receipt", value: { submissionByClient: true, receipt: { remoteId: "synthetic" } } };
  const account = { id: "account", authStatus: "connected", scopes: ["read"] };
  const originalMarker = { id: "original", value: "original live workspace" };
  const restoredMarker = { id: "restored", value: "archived workspace" };
  const mediaBytes = Buffer.from("restored bytes");
  const asset = { id: "asset", sha256: digest(mediaBytes), ext: "wav", bytes: mediaBytes.length };
  const target = path.join(root, "restored.wav");
  fs.writeFileSync(target, mediaBytes);
  save(original, "settings", originalMarker);
  save(original, "settings", receipt);
  original.pragma("wal_checkpoint(TRUNCATE)");
  save(live, "settings", { ...plan, value: { enabled: false } });
  save(live, "settings", { ...task, value: { enabled: false } });
  save(live, "settings", receipt);
  save(live, "settings", restoredMarker);
  save(live, "works", work);
  save(live, "assets", asset);
  save(live, "accounts", { ...account, authStatus: "reauth_required", scopes: [] });
  const archiveSha256 = digest("expected archive");
  save(live, "audit", { id: "restore-audit", type: "backup.restore", details: { sourceHash: archiveSha256 } });
  const fixture = { liveDatabase, works: [work], media: [{ asset, target }], receipt, account, archiveSha256,
    plans: [plan, task], originalMarker, restoredMarker };
  const result = { restored: true, previous, plansDisabled: true, accountsRequireAuthorization: true };
  mutate?.({ live, fixture, result });
  return { fixture, result };
}

test("restore verifier checks the active WAL, restored media and records, suspended authorization, and previous library", async t => {
  const { fixture, result } = restoredFixture(t);
  const report = await verifyRestoredWorkspace(fixture, result);
  assert.equal(report.restoredMedia, 1);
  assert.ok(report.walBytes > 0);
  assert.equal(report.receiptPreserved, true);
});

test("restore verifier rejects a foreign previous library, enabled plan, and changed restored media", async t => {
  for (const [mutate, message] of [
    [({ result }) => { result.previous += "-missing"; }, /previous workspace/u],
    [({ live, fixture }) => live.prepare("UPDATE settings SET data=? WHERE id=?").run(JSON.stringify(fixture.plans[0]), fixture.plans[0].id), /restored plan is disabled/u],
    [({ fixture }) => { fixture.archiveSha256 = digest("changed"); }, /restore audit source hash/u],
    [({ fixture }) => fs.writeFileSync(fixture.media[0].target, "wrong restore bytes"), /restored media/u],
  ]) {
    const { fixture, result } = restoredFixture(t, mutate);
    await assert.rejects(verifyRestoredWorkspace(fixture, result), message);
  }
});

test("restore telemetry requires a real Main and Core import", () => {
  const main = { source: "main", kind: "main-rpc", name: "internal.import", durationMs: 7 };
  const core = { ...main, source: "core", kind: "core-request", queueWaitMs: 0 };
  const phase = { ...core, kind: "core-query-phase", name: "backup.restore", count: 5 };
  const report = { failures: [] };
  recordBackupRestoreTelemetry(report, [main, core, phase], 5);
  assert.deepEqual(report.failures, []);
  const missing = { failures: [] };
  recordBackupRestoreTelemetry(missing, [main, core], 5);
  assert.deepEqual(missing.failures.map(({ name }) => name), ["backupRestore.uniqueMedia"]);
  const baseline = { failures: [] };
  recordBackupRestoreTelemetry(baseline, [main, core], 5, true);
  assert.deepEqual(baseline.failures, []);
});
