import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({
  stdin: { contents: `export { Repository } from './src/core/database';`, resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  format: "cjs",
});
const mod = { exports: {} };
new Function("module", "exports", "require", bundle.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url));
const { Repository } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("publication task run history and request idempotency avoid scanning unrelated task history", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const targetTaskId = "synthetic-target-task";
  const historyRows = 25_000;
  const baseTime = Date.UTC(2025, 0, 1);
  repo.transaction(() => {
    for (let index = 0; index < historyRows; index++) {
      const id = `publication-task:run:synthetic-${String(index).padStart(6, "0")}`;
      const taskId = index < 16 ? targetTaskId : `synthetic-task-${Math.floor(index / 16)}`;
      const startedAt = new Date(baseTime + index * 1000).toISOString();
      repo.save("settings", { id, value: {
        id: `run-${index}`,
        taskId,
        requestId: index < 16 ? `manual-request-${index}` : `request-${index}`,
        source: index % 2 ? "scheduled" : "manual",
        state: "completed",
        startedAt,
        updatedAt: startedAt,
        linked: [],
      } });
    }
  });

  const taskPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT rowid, data FROM settings INDEXED BY settings_latest_publication_task_run_idx
    WHERE id GLOB 'publication-task:run:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.taskId') END=?
    ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.startedAt') END DESC, rowid DESC`).all(targetTaskId);
  assert.match(taskPlan.map(row => row.detail).join(" "), /settings_latest_publication_task_run_idx/);
  const requestPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_manual_publication_task_request_idx
    WHERE id GLOB 'publication-task:run:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.source') END='manual'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END=?
    ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.startedAt') END DESC, rowid DESC LIMIT 1`).all("manual-request-0");
  assert.match(requestPlan.map(row => row.detail).join(" "), /settings_manual_publication_task_request_idx/);

  const expected = repo.settingsByPrefix("publication-task:run:", {
    path: "$.value.taskId", values: [targetTaskId],
  }).map(row => row.value).reverse().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  assert.equal(expected.length, 16);
  assert.equal(repo.publicationTaskRunByRequestId("manual-request-0")?.value.id, "run-0");

  let broadPrefixReads = 0;
  const settingsByPrefix = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    if (args[0] === "publication-task:run:") broadPrefixReads++;
    return settingsByPrefix(...args);
  });
  const indexed = repo.publicationTaskRunsByTaskId(targetTaskId).map(row => row.value);
  assert.deepEqual(indexed.map(row => row.id), expected.map(row => row.id));
  assert.equal(broadPrefixReads, 0);

  const legacySamples = [];
  const indexedSamples = [];
  for (let sample = 0; sample < 30; sample++) {
    let startedAt = performance.now();
    settingsByPrefix("publication-task:run:", { path: "$.value.taskId", values: [targetTaskId] });
    legacySamples.push(performance.now() - startedAt);
    startedAt = performance.now();
    repo.publicationTaskRunsByTaskId(targetTaskId);
    indexedSamples.push(performance.now() - startedAt);
  }
  const legacyP95Ms = percentile95(legacySamples);
  const indexedP95Ms = percentile95(indexedSamples);
  t.diagnostic(`synthetic 25k task runs: prefix-scan P95 ${legacyP95Ms.toFixed(2)}ms; task-index P95 ${indexedP95Ms.toFixed(2)}ms`);
  assert.ok(indexedP95Ms < legacyP95Ms,
    `indexed P95 ${indexedP95Ms.toFixed(2)}ms should beat the 25k-row prefix scan ${legacyP95Ms.toFixed(2)}ms`);
  assert.ok(indexedP95Ms <= 100, `indexed P95 ${indexedP95Ms.toFixed(2)}ms exceeds 100ms`);
});
