import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({
  stdin: { contents: `
    export { Repository } from './src/core/database';
    export { PublicationTaskService } from './src/core/publication-tasks';
  `, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
new Function("module", "exports", "require", bundle.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url));
const { Repository, PublicationTaskService } = mod.exports;

function percentile95(samples) {
  return [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
}

test("retention sweep reads at most one indexed page per history family", t => {
  const querySamples = [];
  const repo = new Repository(":memory:", sample => querySamples.push(sample));
  t.after(() => repo.close());
  const historyRows = 25_000;
  const cutoff = Date.parse("2026-11-12T00:00:00.000Z");
  const recent = "2026-11-20T00:00:00.000Z", expired = "2026-11-11T00:00:00.000Z";
  const insert = repo.db.prepare("INSERT INTO settings(id, data) VALUES (?, ?)");
  const initialSettings = repo.count("settings");
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings
    WHERE id>=? AND id<? AND id>? ORDER BY id LIMIT ?`)
    .all("publication-task:run:", "publication-task:run;", "publication-task:run:", 50);
  assert.match(queryPlan.map(row => row.detail).join(" "), /USING INDEX sqlite_autoindex_settings_1/);
  repo.transaction(() => {
    for (let index = 0; index < historyRows; index++) {
      const suffix = String(index).padStart(6, "0");
      const runId = `publication-task:run:synthetic-${suffix}`;
      const runValue = {
        id: `synthetic-${suffix}`, taskId: "task", state: "completed", startedAt: recent,
        logs: index === 0 ? [{ at: expired }, { at: recent }] : [],
      };
      insert.run(runId, JSON.stringify({ id: runId, value: runValue }));
      const logId = `publication-task:execution-log:synthetic-${suffix}`;
      const logValue = {
        id: `log-${suffix}`, taskId: "task", runId: `run-${suffix}`, at: index < 100 ? expired : recent,
      };
      insert.run(logId, JSON.stringify({ id: logId, value: logValue }));
      const activityId = `plan-center:activity:synthetic-${suffix}`;
      const activityValue = {
        id: `activity-${suffix}`, at: index < 100 ? expired : recent,
      };
      insert.run(activityId, JSON.stringify({ id: activityId, value: activityValue }));
    }
  });
  const service = new PublicationTaskService(repo, {});
  const settingsByPrefix = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (prefix, ...rest) => {
    if (["publication-task:run:", "publication-task:execution-log:", "plan-center:activity:"].includes(prefix)) {
      assert.fail(`retention must not scan all rows under ${prefix}`);
    }
    return settingsByPrefix(prefix, ...rest);
  });

  const samples = [];
  let cursors = {};
  for (let pageIndex = 0; pageIndex < 30; pageIndex++) {
    const startedAt = performance.now();
    const page = service.pruneLogsBefore(cutoff, cursors, 50);
    samples.push(performance.now() - startedAt);
    cursors = page.cursors;
    assert.ok(page.scannedRuns <= 50);
    assert.ok(page.scannedLogs <= 50);
    assert.ok(page.scannedActivities <= 50);
    assert.equal(page.deletedLogs, pageIndex < 2 ? 50 : 0);
    assert.equal(page.deletedActivities, pageIndex < 2 ? 50 : 0);
  }

  const p95Ms = percentile95(samples);
  t.diagnostic(`synthetic 25k rows per history family: 50-row retention slice P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 100, `bounded retention slice P95 ${p95Ms.toFixed(2)}ms exceeds the 100ms budget`);
  assert.equal(querySamples.filter(sample => sample.name.startsWith("retention.")).length, 90);
  assert.ok(querySamples.filter(sample => sample.name.startsWith("retention.")).every(sample => sample.rows <= 50));
  assert.equal(repo.count("settings"), initialSettings + historyRows * 3 - 200);
});
