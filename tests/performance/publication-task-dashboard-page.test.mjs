import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { PublicationTaskService } from './src/core/publication-tasks';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(mod, mod.exports,
  createRequire(import.meta.url), process.cwd());
const { Repository, PublicationTaskService } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("task-center page reads 50 of 10k definitions without full-prefix API reads", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const count = 10_000;
  const rows = [];
  for (let index = 0; index < count; index++) {
    const taskId = `task-${String(index).padStart(5, "0")}`;
    const planId = `plan-${String(index).padStart(5, "0")}`;
    rows.push(
      { id: `plan-center:plan:${planId}`, value: { id: planId, title: index === count - 1 ? "唯一关联计划词条" : `合成计划 ${index}` } },
      { id: `publication-task:definition:${taskId}`, value: { id: taskId, title: `合成任务 ${String(index).padStart(5, "0")}`,
        enabled: true, deleted: false, steps: [{ kind: "plans", planIds: [planId] }] } },
    );
  }
  rows.push({ id: `publication-task:definition:task-${count}`, value: {
    id: `task-${count}`, title: "已删除合成任务", enabled: false, deleted: true, steps: [{ kind: "plans", planIds: [] }],
  } });
  rows.push({ id: "plan-center:run:run-00000", value: { id: "run-00000", planId: "plan-00000" } });
  repo.transaction(() => { for (const row of rows) repo.save("settings", row); });
  assert.deepEqual(repo.settingsByIds(["plan-center:plan:plan-00000", "plan-center:run:run-00000"])
    .map(row => row.id), ["plan-center:plan:plan-00000", "plan-center:run:run-00000"],
  "generic Plan Center ID lookups must not force the plan-definition-only partial index");

  const service = new PublicationTaskService(repo, {
    now: () => new Date("2026-12-02T00:00:00.000Z"), plans: () => [], scheduledPlanConflicts: () => [],
    startPlan: () => null, observePlan: () => undefined, stopPlan: () => {}, observePublication: () => ({ state: "completed", detail: "" }),
  });
  const legacy = repo.settingsByPrefix("publication-task:definition:");
  assert.equal(legacy.length, count + 1, "the compatibility prefix read still includes the deleted definition");
  const prefixRead = repo.settingsByPrefix.bind(repo);
  let definitionPrefixReads = 0;
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    if (args[0] === "publication-task:definition:") definitionPrefixReads++;
    return prefixRead(...args);
  });

  const result = service.listPage({ query: "", status: "", page: 3, pageSize: 50 });
  assert.equal(result.total, count);
  assert.equal(result.tasks.length, 50);
  assert.equal(result.tasks[0].task.title, "合成任务 00100");
  assert.ok(JSON.stringify(result.tasks).length < JSON.stringify(legacy).length / 20,
    "the dashboard response should stay page-sized rather than serializing every task definition");
  const definitionIndex = "settings_publication_task_definition_active_idx";
  const activePredicate = "COALESCE(CASE WHEN json_valid(task.data) THEN json_extract(task.data, '$.value.deleted') END, 0)=0";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT task.data FROM settings AS task INDEXED BY ${definitionIndex}
    WHERE task.id GLOB 'publication-task:definition:*' AND ${activePredicate}
    ORDER BY task.rowid LIMIT 50 OFFSET 0`).all().map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(definitionIndex));
  assert.doesNotMatch(queryPlan, /TEMP B-TREE FOR ORDER BY/u,
    "the active-definition index should preserve rowid order for bounded pages");
  const match = service.listPage({ query: "唯一关联计划词条", status: "", page: 1, pageSize: 50 });
  assert.equal(match.total, 1);
  assert.equal(match.tasks[0].task.id, "task-09999");
  assert.equal(definitionPrefixReads, 0);

  const pageSamples = [];
  const legacySamples = [];
  for (let sample = 0; sample < 30; sample++) {
    let startedAt = performance.now();
    prefixRead("publication-task:definition:");
    legacySamples.push(performance.now() - startedAt);
    startedAt = performance.now();
    service.listPage({ query: "", status: "", page: sample % 100 + 1, pageSize: 50 });
    pageSamples.push(performance.now() - startedAt);
  }
  const legacyP95Ms = percentile95(legacySamples);
  const pageP95Ms = percentile95(pageSamples);
  t.diagnostic(`synthetic 10k task definitions: full-prefix P95 ${legacyP95Ms.toFixed(2)}ms; 50-row Core page P95 ${pageP95Ms.toFixed(2)}ms`);
  assert.ok(pageP95Ms <= 50, `page P95 ${pageP95Ms.toFixed(2)}ms exceeds 50ms`);
});
