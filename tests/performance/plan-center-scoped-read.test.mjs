import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({
  stdin: { contents: `export { Repository } from './src/core/database'; export { CenterStore } from './src/core/plan-center/storage';`, resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  format: "cjs",
});
const mod = { exports: {} };
new Function("module", "exports", "require", bundle.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url));
const { Repository, CenterStore } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("Plan Center run-scoped reads use indexes and avoid scanning synthetic history", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = "2026-12-02T00:00:00.000Z";
  const targetRunId = "synthetic-active-run";
  const historyRows = 25_000;
  repo.transaction(() => {
    for (let index = 0; index < historyRows; index++) {
      const id = `plan-center:stage:synthetic-${String(index).padStart(6, "0")}`;
      const runId = index < 12 ? targetRunId : `synthetic-history-${Math.floor(index / 12)}`;
      const attemptId = `attempt-${index}`;
      repo.save("settings", { id, value: {
        id: attemptId,
        runId,
        itemId: `item-${index}`,
        stage: "lyric_write",
        ordinal: 1,
        idempotencyKey: attemptId,
        requestHash: attemptId,
        state: "succeeded",
        createdAt: now,
        updatedAt: now,
      } });
    }
  });
  const store = new CenterStore(repo);
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT rowid, data FROM settings INDEXED BY settings_plan_center_stage_run_item_idx
    WHERE id GLOB 'plan-center:stage:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END IN (?)`).all(targetRunId);
  assert.match(queryPlan.map(row => row.detail).join(" "), /settings_plan_center_stage_run_item_idx/);
  const itemQueryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT rowid, data FROM settings INDEXED BY settings_plan_center_stage_run_item_idx
    WHERE id GLOB 'plan-center:stage:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END = ?
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.itemId') END = ?`).all(targetRunId, "item-0");
  assert.match(itemQueryPlan.map(row => row.detail).join(" "), /settings_plan_center_stage_run_item_idx/);
  const expected = repo.settingsByPrefix("plan-center:stage:", {
    path: "$.value.runId",
    values: [targetRunId],
  }).map(row => row.value);
  assert.equal(expected.length, 12);

  let broadPrefixReads = 0;
  const settingsByPrefix = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    if (args[0] === "plan-center:stage:") broadPrefixReads++;
    return settingsByPrefix(...args);
  });
  const indexed = store.all("stage", { field: "runId", values: [targetRunId] });
  assert.deepEqual(indexed.map(row => row.id), expected.map(row => row.id));
  assert.deepEqual(store.stagesForRunItem(targetRunId, "item-0").map(row => row.itemId), ["item-0"]);
  assert.equal(broadPrefixReads, 0, "run-scoped CenterStore reads must not fall back to prefix scans");

  const legacySamples = [];
  const indexedSamples = [];
  for (let sample = 0; sample < 30; sample++) {
    let startedAt = performance.now();
    settingsByPrefix("plan-center:stage:", { path: "$.value.runId", values: [targetRunId] });
    legacySamples.push(performance.now() - startedAt);
    startedAt = performance.now();
    store.all("stage", { field: "runId", values: [targetRunId] });
    indexedSamples.push(performance.now() - startedAt);
  }
  const legacyP95Ms = percentile95(legacySamples);
  const indexedP95Ms = percentile95(indexedSamples);
  t.diagnostic(`synthetic 25k stage rows: prefix-scan P95 ${legacyP95Ms.toFixed(2)}ms; run-index P95 ${indexedP95Ms.toFixed(2)}ms`);
  assert.ok(indexedP95Ms < legacyP95Ms,
    `indexed P95 ${indexedP95Ms.toFixed(2)}ms should beat the 25k-row prefix scan ${legacyP95Ms.toFixed(2)}ms`);
  assert.ok(indexedP95Ms <= 100, `indexed P95 ${indexedP95Ms.toFixed(2)}ms exceeds 100ms`);
});
