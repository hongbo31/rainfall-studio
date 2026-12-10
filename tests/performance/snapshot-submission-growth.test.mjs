import assert from "node:assert/strict";
import { createRequire } from "node:module";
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
const BUCKET_COUNT = 10_000;
const UNRELATED_LEDGER_COUNT = 100_000;
const SAMPLE_COUNT = 30;

function percentile(sorted, ratio) {
  return Number(sorted[Math.ceil(sorted.length * ratio) - 1].toFixed(2));
}

function sampleSnapshots(studio, count, read = () => studio.snapshot()) {
  const samples = [];
  let last;
  for (let i = 0; i < count; i++) {
    const started = performance.now();
    last = read();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return {
    p50Ms: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    minMs: Number(samples[0].toFixed(2)),
    maxMs: Number(samples.at(-1).toFixed(2)),
    payloadBytes: Buffer.byteLength(JSON.stringify(last)),
    last,
  };
}

test("full snapshot preserves 10k submission balances while workspace refresh stays bounded", async t => {
  const root = createPerformanceFixture(prefix);
  const studio = new Studio(root, "production", { now: () => new Date("2026-12-03T02:00:00Z") });
  t.after(() => { studio.close(); removePerformanceFixture(root, prefix); });

  // Each run uses only its own disposable library. The empty measurement is a
  // comparison point for this same machine, not a time-based CI assertion.
  studio.snapshot();
  const empty = sampleSnapshots(studio, SAMPLE_COUNT);
  const oldCost = studio.ensureBucket("cost", "historical-fixture", "2025-01-01", 100);

  studio.repo.transaction(() => {
    const insertBucket = studio.db.prepare("INSERT INTO buckets(id,data) VALUES(?,?)");
    const insertLedger = studio.db.prepare("INSERT INTO ledger(id,data,operationId,bucketId,eventKey) VALUES(?,?,?,?,?)");
    for (let i = 0; i < BUCKET_COUNT; i++) {
      const id = `submission-fixture-${String(i).padStart(5, "0")}`;
      const kind = i % 2 ? "submission_route" : "submission_target";
      const date = i % 3 ? "2026-12-03" : "2024-01-01";
      const bucket = { id, kind, scope: `fixture-${i}`, date, limit: 10 + i % 5, timezone: "Etc/UTC", unit: "count", scale: 0 };
      insertBucket.run(id, JSON.stringify(bucket));
      for (const [suffix, data] of [
        ["reserve", { kind: "reserve", amount: 3 }],
        ["settle", { kind: "settle", amount: 1 + i % 3, reservedAmount: 2 }],
      ]) {
        const entryId = `${id}-${suffix}`;
        const entry = { id: entryId, bucketId: id, operationId: id, eventKey: entryId, ...data };
        insertLedger.run(entryId, JSON.stringify(entry), id, id, entryId);
      }
    }
    for (let i = 0; i < UNRELATED_LEDGER_COUNT; i++) {
      const id = `unrelated-fixture-${i}`;
      const entry = { id, bucketId: oldCost.id, operationId: id, eventKey: id, kind: "settle", amount: 1, reservedAmount: 0 };
      insertLedger.run(id, JSON.stringify(entry), id, oldCost.id, id);
    }
  });

  // Warm the prepared statements and capture the repository's actual decoded
  // row counts. The old cost history must not enter this snapshot's balance.
  const queryRows = new Map();
  const reportQuery = studio.repo.reportQuery.bind(studio.repo);
  t.mock.method(studio.repo, "reportQuery", sample => {
    queryRows.set(sample.name, sample.rows);
    reportQuery(sample);
  });
  studio.snapshot();
  const loaded = sampleSnapshots(studio, SAMPLE_COUNT);
  const balances = loaded.last.resources.submissions;
  assert.equal(balances.length, BUCKET_COUNT);
  for (let i = 0; i < BUCKET_COUNT; i++) {
    const row = balances[i];
    assert.equal(row.id, `submission-fixture-${String(i).padStart(5, "0")}`, `bucket order at ${i}`);
    assert.equal(row.kind, i % 2 ? "submission_route" : "submission_target");
    assert.equal(row.date, i % 3 ? "2026-12-03" : "2024-01-01");
    assert.equal(row.reserved, 1, `reserved amount at ${i}`);
    assert.equal(row.spent, 1 + i % 3, `settled amount at ${i}`);
    assert.equal(row.available, 10 + i % 5 - 1 - (1 + i % 3), `available amount at ${i}`);
  }
  assert.equal(queryRows.get("buckets.submissions"), BUCKET_COUNT);
  assert.equal(queryRows.get("ledger.by-buckets"), BUCKET_COUNT * 2);
  assert.equal(studio.db.prepare("SELECT count(*) AS n FROM ledger").get().n, BUCKET_COUNT * 2 + UNRELATED_LEDGER_COUNT);
  const fullDecodedRows = {
    submissions: queryRows.get("buckets.submissions"),
    selectedLedger: queryRows.get("ledger.by-buckets"),
  };

  queryRows.clear();
  const workspace = sampleSnapshots(studio, SAMPLE_COUNT, () => studio.snapshotWorkspace());
  assert.equal(queryRows.has("buckets.submissions"), false, "workspace snapshot must not decode submission buckets");
  assert.ok((queryRows.get("ledger.by-buckets") ?? 0) <= 2, "workspace snapshot must not decode submission ledger");
  assert.deepEqual(workspace.last.resources.submissions, []);
  for (const key of ["cost", "candidate", "finished"])
    assert.deepEqual(workspace.last.resources[key], loaded.last.resources[key], `workspace resources.${key}`);
  for (const key of ["accounts", "artists", "platformConfigurations", "platformWorkflow", "publishSelection", "revisionToken"])
    assert.deepEqual(workspace.last[key], loaded.last[key], `workspace ${key}`);
  assert.equal((await studio.call("snapshot.workspace", {})).resources.submissions.length, 0, "RPC entry point");
  assert.ok(workspace.payloadBytes < 16 * 1024, `workspace payload ${workspace.payloadBytes} B`);
  assert.ok(workspace.p95Ms <= 20, `workspace P95 ${workspace.p95Ms} ms`);

  console.log(JSON.stringify({
    fixture: "snapshot-submission-growth", samples: SAMPLE_COUNT,
    submissionBuckets: BUCKET_COUNT, submissionLedger: BUCKET_COUNT * 2,
    unrelatedLedger: UNRELATED_LEDGER_COUNT,
    decodedRows: fullDecodedRows,
    empty: { p50Ms: empty.p50Ms, p95Ms: empty.p95Ms, payloadBytes: empty.payloadBytes },
    loaded: { p50Ms: loaded.p50Ms, p95Ms: loaded.p95Ms, minMs: loaded.minMs, maxMs: loaded.maxMs, payloadBytes: loaded.payloadBytes },
    workspace: { p50Ms: workspace.p50Ms, p95Ms: workspace.p95Ms, payloadBytes: workspace.payloadBytes },
  }));
});
