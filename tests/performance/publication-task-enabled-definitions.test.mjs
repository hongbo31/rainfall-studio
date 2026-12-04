import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { PublicationTaskService } from './src/core/publication-tasks';
`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Repository, PublicationTaskService } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("publication scheduler reads enabled task definitions from a partial index with 10k stored tasks", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const count = 10_000;
  repo.transaction(() => {
    for (let index = 0; index < count; index++) {
      const id = `synthetic-task-${String(index).padStart(5, "0")}`;
      repo.save("settings", { id: `publication-task:definition:${id}`, value: {
        id, enabled: index === count - 1, deleted: false, cursor: "", steps: [{ planIds: [] }],
      } });
    }
  });

  const index = "settings_publication_task_definition_enabled_idx";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${index}
    WHERE id GLOB 'publication-task:definition:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.enabled') END=1
      AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.deleted') END, 0)=0
    ORDER BY rowid`).all().map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(index));

  const rows = repo.enabledPublicationTaskDefinitions();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].value.id, "synthetic-task-09999");
  assert.equal(samples.at(-1).name, "publication-tasks.enabled-definitions");
  assert.equal(samples.at(-1).rows, 1);

  repo.db.exec(`DROP INDEX ${index}`);
  repo.deferredIndexes.add(index);
  assert.equal(repo.enabledPublicationTaskDefinitions().length, 1,
    "existing databases must keep returning enabled tasks while the index builds asynchronously");
  repo.deferredIndexes.delete(index);
  repo.db.exec(`CREATE INDEX ${index} ON settings(id)
    WHERE id GLOB 'publication-task:definition:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.enabled') END=1
      AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.deleted') END, 0)=0`);

  const durations = [];
  for (let sample = 0; sample < 30; sample++) {
    const startedAt = performance.now();
    const result = repo.enabledPublicationTaskDefinitions();
    durations.push(performance.now() - startedAt);
    assert.equal(result.length, 1);
  }
  const p95Ms = percentile95(durations);
  t.diagnostic(`synthetic ${count} task definitions with 1 enabled: indexed scheduler read P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 25, `indexed enabled-task read P95 ${p95Ms.toFixed(2)}ms exceeds 25ms`);
});

test("publication scheduler decodes no enabled manual definitions on a tick with 10k tasks", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const count = 10_000;
  const cursor = "2026-12-02T00:00:00.000Z";
  repo.transaction(() => {
    for (let index = 0; index < count; index++) {
      const id = `manual-task-${index}`;
      repo.save("settings", { id: `publication-task:definition:${id}`, value: {
        id, enabled: true, execution: { kind: "manual" }, cursor, steps: [{ planIds: [] }],
      } });
    }
  });
  samples.length = 0;
  const service = new PublicationTaskService(repo, { now: () => new Date(cursor) });
  const started = performance.now();
  service.tick();
  const decoded = samples.reduce((count, sample) => count + sample.rows, 0);
  t.diagnostic(`scheduler tick with ${count} enabled manual tasks: ${(performance.now() - started).toFixed(2)}ms, decoded ${decoded} rows`);
  assert.equal(decoded, 0);
  assert.equal(repo.enabledPublicationTaskDefinitions().length, count, "the broad repository call remains compatible");

  const value = { id: "scheduled-task", enabled: true, execution: { kind: "scheduled", unit: "hour", minute: 15 }, cursor };
  repo.save("settings", { id: "publication-task:definition:" + value.id, value });
  repo.save("settings", { id: "publication-task:definition:deleted", value: { ...value, deleted: true } });
  repo.save("settings", { id: "publication-task:definition:disabled", value: { ...value, enabled: false } });
  const index = "settings_publication_task_definition_scheduled_kind_idx";
  const matches = `WHERE id GLOB 'publication-task:definition:*'
    AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.enabled') END=1
    AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.deleted') END, 0)=0
    AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.execution.kind') END='scheduled'`;
  const plan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${index} ${matches} ORDER BY rowid`)
    .all().map(row => row.detail).join(" ");
  assert.match(plan, new RegExp(index));
  assert.doesNotMatch(plan, /TEMP B-TREE FOR ORDER BY/u);
  const scheduled = () => repo.enabledPublicationTaskDefinitions("scheduled").map(row => row.value.id);
  assert.deepEqual(scheduled(), [value.id]);
  repo.db.exec(`DROP INDEX ${index}`);
  repo.deferredIndexes.add(index);
  assert.deepEqual(scheduled(), [value.id], "the scheduled filter must stay correct while its index is building");
});
