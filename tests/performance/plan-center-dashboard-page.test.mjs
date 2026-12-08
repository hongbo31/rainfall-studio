import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { CenterStore } from './src/core/plan-center/storage';
  export { PlanCenterPlanSchema } from './src/shared/plan-center';
  export { readPlanDashboardPage } from './src/core/plan-center-reads';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Repository, CenterStore, PlanCenterPlanSchema, readPlanDashboardPage } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("Plan Center dashboard pages 50 of 10k definitions using the created-order index", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const count = 10_000;
  const base = PlanCenterPlanSchema.parse({ id: randomUUID(), title: "fixture", artistId: randomUUID(),
    schedule: { kind: "daily", localTime: "09:00" }, material: { source: "manual" }, text: {}, music: { route: "manual" } });
  repo.transaction(() => {
    for (let index = 0; index < count; index++) {
      const id = randomUUID();
      const plan = { ...base, id, title: index === count - 1 ? "唯一目标词条" : `合成计划 ${String(index).padStart(5, "0")}` };
      repo.save("settings", { id: `plan-center:plan:${id}`, value: plan });
    }
  });

  const index = "settings_plan_center_definition_created_idx";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${index}
    WHERE id GLOB 'plan-center:plan:*'
    ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC, rowid ASC
    LIMIT 50 OFFSET 0`).all().map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(index));
  assert.doesNotMatch(queryPlan, /TEMP B-TREE FOR ORDER BY/u);
  const countQueryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT count(*) FROM settings INDEXED BY ${index}
    WHERE id GLOB 'plan-center:plan:*'`).all().map(row => row.detail).join(" ");
  assert.match(countQueryPlan, new RegExp(index), "the exact total should scan the plan-only index");

  const prefixRead = repo.settingsByPrefix.bind(repo);
  let broadDefinitionReads = 0;
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    if (args[0] === "plan-center:plan:") broadDefinitionReads++;
    return prefixRead(...args);
  });
  const store = new CenterStore(repo);
  const page = readPlanDashboardPage(store, 20, "");
  assert.equal(page.total, count);
  assert.equal(page.page, 20);
  assert.equal(page.rows.length, 50);
  const match = readPlanDashboardPage(store, 1, "唯一目标词条");
  assert.equal(match.total, 1);
  assert.equal(match.rows[0].plan.title, "唯一目标词条");
  assert.equal(broadDefinitionReads, 0, "the page query must not enumerate all plan definitions");

  repo.db.exec(`DROP INDEX ${index}`);
  repo.deferredIndexes.add(index);
  const migrationFallback = readPlanDashboardPage(store, 1, "唯一目标词条");
  assert.equal(migrationFallback.total, 1, "query hint must be omitted while the large-library index is being built");
  assert.equal(migrationFallback.rows[0].plan.title, "唯一目标词条");
  repo.deferredIndexes.delete(index);
  repo.db.exec(`CREATE INDEX ${index} ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC)
    WHERE id GLOB 'plan-center:plan:*'`);

  const full = prefixRead("plan-center:plan:");
  assert.ok(JSON.stringify(page).length < JSON.stringify(full).length / 20,
    "the dashboard response should stay bounded to one page");
  const samples = [];
  for (let sample = 0; sample < 30; sample++) {
    const startedAt = performance.now();
    readPlanDashboardPage(store, sample % 200 + 1, "");
    samples.push(performance.now() - startedAt);
  }
  const pageP95Ms = percentile95(samples);
  t.diagnostic(`synthetic ${count} plan definitions: 50-row dashboard Core P95 ${pageP95Ms.toFixed(2)}ms`);
  assert.ok(pageP95Ms <= 50, `dashboard page P95 ${pageP95Ms.toFixed(2)}ms exceeds 50ms`);
});
