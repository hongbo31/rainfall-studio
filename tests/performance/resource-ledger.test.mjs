import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: 'export { Studio } from "./src/core/studio";' },
  platform: "node", packages: "external", bundle: true, format: "cjs", write: false,
});
const runtime = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  runtime, runtime.exports, createRequire(import.meta.url), process.cwd(),
);
const { Studio } = runtime.exports;
const prefix = "rainfall-core-perf-fixture-";

function fixture(t) {
  const root = createPerformanceFixture(prefix);
  let now = "2026-12-03T02:00:00Z";
  const studio = new Studio(root, "production", { now: () => new Date(now) });
  t.after(() => { studio.close(); removePerformanceFixture(root, prefix); });
  return { studio, root, advance: value => { now = value; } };
}

function rejectGlobalReads(t, studio) {
  const read = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, "all", table => {
    assert.ok(!["ledger", "buckets"].includes(table), `read entire ${table} table`);
    return read(table);
  });
}

test("workspace snapshot batches visible quota balances without decoding unrelated ledger history", t => {
  const { studio } = fixture(t);
  const old = studio.ensureBucket("cost", "workspace", "2026-12-02", 30_000);
  const current = studio.ensureBucket("cost", "workspace", "2026-12-03", 30_000);
  const first = studio.ensureBucket("submission_target", "alpha", "2026-11-30", 10);
  const second = studio.ensureBucket("submission_route", "beta", "2026-12-03", 5);
  studio.repo.transaction(() => {
    const insert = studio.db.prepare("INSERT INTO ledger(id,data,operationId,bucketId,eventKey) VALUES(?,?,?,?,?)");
    for (let i = 0; i < 10_000; i++) {
      const id = `unrelated-${i}`;
      insert.run(id, JSON.stringify({ id, bucketId: old.id, operationId: id, kind: "settle", amount: 1, reservedAmount: 0, eventKey: id }),
        id, old.id, id);
    }
  });
  studio.reserve("old-manual-charge", [{ id: first.id, amount: 2 }]);
  studio.settle("old-manual-charge", "old-event");
  studio.reserve("current-generation", [{ id: current.id, amount: 100 }]);
  studio.reserve("current-upload", [{ id: second.id, amount: 1 }]);

  rejectGlobalReads(t, studio);
  const read = studio.repo.ledgerForBuckets.bind(studio.repo);
  const ledger = t.mock.method(studio.repo, "ledgerForBuckets", ids => read(ids));
  const { resources } = studio.snapshot();
  assert.equal(ledger.mock.callCount(), 1);
  assert.deepEqual(ledger.mock.calls[0].arguments[0], [current.id, resources.candidate.id, first.id, second.id]);
  assert.deepEqual(resources.cost, { ...current, reserved: 100, spent: 0, available: 29_900 });
  assert.deepEqual(resources.submissions, [
    { ...first, reserved: 0, spent: 2, available: 8 },
    { ...second, reserved: 1, spent: 0, available: 4 },
  ]);
});

test("quota operations preserve unknown reconciliation, repeated requests, and the local date rollover", t => {
  const { studio, advance } = fixture(t);
  const current = studio.ensureBucket("cost", "generation", "2026-12-03", 30, "Asia/Shanghai");
  const duplicate = studio.save("buckets", { ...current, id: randomUUID(), limit: 77 });
  rejectGlobalReads(t, studio);
  assert.equal(studio.ensureBucket("cost", "generation", current.date, current.limit, current.timezone).id, current.id);
  assert.equal(studio.get("buckets", duplicate.id).limit, 77);
  const reserve = (op, amount) => studio.reserve(op, [{ id: current.id, amount }]);
  reserve("reconcile", 5);
  reserve("reconcile", 10);
  studio.markUnknown("reconcile");
  studio.markUnknown("reconcile");
  assert.equal(studio.balance(current.id).reserved, 5);
  assert.equal(studio.db.prepare("SELECT count(*) n FROM ledger WHERE eventKey=?").get(`reconcile:${current.id}:unknown`).n, 1);
  assert.throws(() => studio.release("reconcile", "unsent"), /RECONCILE_FIRST/);
  assert.throws(() => studio.rollover("reconcile"), /RECONCILE_FIRST/);
  studio.release("reconcile", "confirmed_not_submitted");
  assert.equal(studio.balance(current.id).reserved, 0);
  assert.throws(() => reserve("over-limit", 31), /QUOTA_EXCEEDED/);

  reserve("settled", 3);
  studio.settle("settled", "provider-event");
  studio.settle("settled", "repeated-provider-event");
  assert.throws(() => reserve("settled", 3), /OPERATION_ALREADY_SETTLED/);
  assert.equal(studio.balance(current.id).spent, 3);
  reserve("cross-midnight", 6);
  advance("2026-12-03T16:01:00Z");
  studio.rollover("cross-midnight");
  studio.rollover("cross-midnight");
  const tomorrow = studio.ensureBucket("cost", "generation", "2026-12-04", 30, "Asia/Shanghai");
  assert.equal(studio.balance(current.id).reserved, 0);
  assert.equal(studio.balance(tomorrow.id).reserved, 6);
});

test("repeated manual publication receipt settles each quota once without reading unrelated ledger entries", async t => {
  const { studio } = fixture(t);
  const accountId = randomUUID();
  const artistId = studio.all("artists")[0].id;
  const batchId = randomUUID();
  const id = randomUUID();
  const destination = { target: "qqmusic", kind: "original" };
  studio.save("accounts", { id: accountId, provider: "tme", dailyLimit: 10 });
  studio.save("batches", { id: batchId });
  studio.save("units", { id, batchId, artistId, accountId, state: "PAUSED", workId: randomUUID(), destinations: [destination], snapshot: { assets: {} } });
  const target = studio.ensureBucket("submission_target", `${accountId}:qqmusic:original`, "2026-12-03", 10);
  studio.reserve(id, [{ id: target.id, amount: 1 }]);
  rejectGlobalReads(t, studio);
  const input = { id, remoteId: "synthetic-approved", remoteUrl: "https://example.invalid/receipt", review: "approved", publication: "live",
    reason: "", evidence: "Synthetic offline receipt", observedAt: "2026-12-03T02:00:00.000Z" };
  assert.equal((await studio.call("publish.recordManual", input)).state, "SUBMITTED");
  await studio.call("publish.recordManual", input);
  const balances = studio.snapshot().resources.submissions;
  assert.deepEqual(balances.map(row => [row.kind, row.reserved, row.spent]), [
    ["submission_target", 0, 1], ["submission_route", 0, 1],
  ]);
});

test("manual publication receipts update only the selected claim, unit targets, and exceptions", async t => {
  const { studio } = fixture(t);
  const accountId = randomUUID();
  const artistId = studio.all("artists")[0].id;
  const batchId = randomUUID();
  const unitId = randomUUID();
  studio.save("accounts", { id: accountId, provider: "tme", dailyLimit: 10 });
  studio.save("batches", { id: batchId });
  studio.save("units", { id: unitId, batchId, artistId, accountId, state: "PAUSED", workId: randomUUID(),
    destinations: [{ target: "qqmusic", kind: "original" }], snapshot: { assets: {} } });
  studio.save("targets", { id: "selected-target", batchId, unitId, target: "qqmusic", kind: "original" });
  studio.save("exceptions", { id: "selected-exception", entityId: unitId, state: "open", code: "SYNTHETIC" });
  studio.repo.transaction(() => {
    const claim = studio.db.prepare("INSERT INTO claims(id,data,claimKey) VALUES(?,?,?)");
    const target = studio.db.prepare("INSERT INTO targets(id,data,batchId,unitId) VALUES(?,?,?,?)");
    const exception = studio.db.prepare("INSERT INTO exceptions(id,data) VALUES(?,?)");
    const unrelatedBatchId = randomUUID();
    const unrelatedUnitId = randomUUID();
    studio.save("batches", { id: unrelatedBatchId });
    studio.save("units", { id: unrelatedUnitId, batchId: unrelatedBatchId, artistId, accountId, state: "PAUSED",
      workId: randomUUID(), destinations: [], snapshot: { assets: {} } });
    for (let i = 0; i < 20_000; i++) {
      const key = `unrelated-claim-${i}`;
      claim.run(key, JSON.stringify({ id: key, claimKey: key, unitId: unrelatedUnitId }), key);
      const targetId = `unrelated-target-${i}`;
      target.run(targetId, JSON.stringify({ id: targetId, batchId: unrelatedBatchId, unitId: unrelatedUnitId }), unrelatedBatchId, unrelatedUnitId);
      const exceptionId = `unrelated-exception-${i}`;
      exception.run(exceptionId, JSON.stringify({ id: exceptionId, entityId: unrelatedUnitId, state: "resolved" }));
    }
  });

  const globalReads = [];
  const readAll = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, "all", table => {
    if (["claims", "targets", "exceptions"].includes(table)) globalReads.push(table);
    return readAll(table);
  });
  const claimByKey = studio.repo.claimByKey.bind(studio.repo);
  const targetsForUnit = studio.repo.targetsForUnit.bind(studio.repo);
  const exceptionsByEntityId = studio.repo.exceptionsByEntityId.bind(studio.repo);
  const claimLookup = t.mock.method(studio.repo, "claimByKey", key => claimByKey(key));
  const targetLookup = t.mock.method(studio.repo, "targetsForUnit", id => targetsForUnit(id));
  const exceptionLookup = t.mock.method(studio.repo, "exceptionsByEntityId", id => exceptionsByEntityId(id));
  const input = { id: unitId, remoteId: "manual-synthetic", remoteUrl: "https://example.invalid/receipt", review: "approved",
    publication: "live", reason: "", evidence: "Synthetic offline receipt", observedAt: "2026-12-03T02:00:00.000Z" };
  const durations = [];
  for (let i = 0; i < 3; i++) {
    const startedAt = performance.now();
    const result = await studio.call("publish.recordManual", input);
    durations.push(performance.now() - startedAt);
    assert.equal(result.state, "SUBMITTED");
  }
  durations.sort((left, right) => left - right);
  const p95Ms = Number(durations[Math.ceil(durations.length * 0.95) - 1].toFixed(2));
  assert.ok(p95Ms <= 100, `manual receipt Core P95 ${p95Ms}ms exceeds 100ms with 60,000 unrelated claim/target/exception rows`);
  console.info(`ℹ 60k unrelated publishing rows: manual receipt Core P95 ${p95Ms}ms`);
  assert.deepEqual(globalReads, []);
  assert.equal(claimLookup.mock.callCount(), durations.length);
  const claimKey = claimLookup.mock.calls[0].arguments[0];
  assert.match(claimKey, /^[\da-f]{64}$/);
  assert.ok(claimLookup.mock.calls.every(call => call.arguments[0] === claimKey));
  assert.deepEqual(targetLookup.mock.calls.map(call => call.arguments[0]), durations.map(() => unitId));
  assert.deepEqual(exceptionLookup.mock.calls.map(call => call.arguments[0]), durations.map(() => unitId));
  assert.equal(studio.get("targets", "selected-target").receipt.remoteId, input.remoteId);
  assert.equal(studio.get("exceptions", "selected-exception").state, "resolved");
  assert.equal(studio.get("targets", "unrelated-target-0").receipt, undefined);
  assert.equal(studio.repo.claimByKey(claimKey).unitId, unitId);
});

test("legacy quota rows remain readable while the two ledger indexes build", async t => {
  const { studio, root } = fixture(t);
  const bucket = studio.ensureBucket("cost", "migration", "2026-12-01", 100);
  const old = studio.ensureBucket("cost", "migration", "2026-11-30", 100);
  studio.reserve("original", [{ id: bucket.id, amount: 40 }]);
  studio.repo.transaction(() => {
    const stmt = studio.db.prepare("INSERT INTO ledger(id,data,operationId,bucketId,eventKey) VALUES(?,?,?,?,?)");
    for (let i = 0; i < 2_500; i++) {
      const id = `other-${i}`;
      stmt.run(id, JSON.stringify({ id, bucketId: old.id, operationId: id, kind: "settle", amount: 1, reservedAmount: 0, eventKey: id }),
        id, old.id, id);
    }
  });
  studio.db.exec("DROP INDEX ledger_bucket_idx; DROP INDEX ledger_operation_idx;");
  studio.close();
  const reopened = new Studio(root, "production");
  try {
    const balance = reopened.balance(bucket.id);
    assert.equal(balance.reserved, 40);
    reopened.settle("original", "synthetic-confirmation");
    await reopened.repo.waitForDeferredIndexMigration();
    assert.deepEqual(reopened.balance(bucket.id), { ...balance, reserved: 0, spent: 40 });
    for (const [column, value] of [["bucketId", bucket.id], ["operationId", "original"]]) {
      const plan = reopened.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM ledger WHERE ${column}=? ORDER BY rowid`).all(value);
      assert.ok(plan.some(row => /USING INDEX ledger_(bucket|operation)_idx/u.test(row.detail)), JSON.stringify(plan));
    }
    assert.equal(reopened.repo.filename, path.join(root, "production", "library.sqlite"));
  } finally { reopened.close(); }
});
