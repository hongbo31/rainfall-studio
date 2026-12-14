import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `export { Repository } from './src/core/database';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Repository } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("legacy scheduler reads only enabled plans from the partial index with 10k stored plans", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const count = 10_000;
  repo.transaction(() => {
    for (let index = 0; index < count; index++) {
      const id = `legacy-plan-${String(index).padStart(5, "0")}`;
      repo.save("plans", { id, enabled: index === count - 1, timezone: "Asia/Shanghai", time: "06:00" });
    }
  });

  const index = "plans_legacy_enabled_schedule_idx";
  const sql = `SELECT data FROM plans INDEXED BY ${index}
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.enabled') END=1 ORDER BY rowid`;
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(index));

  const rows = repo.enabledLegacySchedulePlans();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "legacy-plan-09999");
  assert.deepEqual(samples.at(-1), {
    name: "plans.legacy-schedule-enabled", operation: "read", rows: 1,
    durationMs: samples.at(-1).durationMs, sqlMs: samples.at(-1).sqlMs, jsonMs: samples.at(-1).jsonMs,
  });

  repo.db.exec(`DROP INDEX ${index}`);
  repo.deferredIndexes.add(index);
  assert.equal(repo.enabledLegacySchedulePlans().length, 1,
    "existing databases must keep working while the large partial index is built asynchronously");
  repo.deferredIndexes.delete(index);
  repo.db.exec(`CREATE INDEX ${index} ON plans(id)
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.enabled') END=1`);

  const durations = [];
  for (let sample = 0; sample < 30; sample++) {
    const startedAt = performance.now();
    const result = repo.enabledLegacySchedulePlans();
    durations.push(performance.now() - startedAt);
    assert.equal(result.length, 1);
  }
  const p95Ms = percentile95(durations);
  t.diagnostic(`synthetic ${count} legacy plans with 1 enabled: indexed scheduler read P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 25, `indexed enabled-plan read P95 ${p95Ms.toFixed(2)}ms exceeds 25ms`);
});
