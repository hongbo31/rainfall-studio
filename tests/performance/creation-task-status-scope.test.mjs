import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: `export { Repository } from './src/core/database';
    export { PlanCenterService } from './src/core/plan-center';
    export { PlanCenterPlanSchema, PlanCenterRunRecordSchema, PlanCenterItemSchema } from './src/shared/plan-center';`, resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(compiled, compiled.exports, createRequire(import.meta.url), process.cwd());
const { Repository, PlanCenterService, PlanCenterPlanSchema, PlanCenterRunRecordSchema, PlanCenterItemSchema } = compiled.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

function baselineCreationTaskKeys(repo) {
  const plans = repo.settingsByPrefix("plan-center:plan:").map(row => row.value).filter(plan => plan.creationDraft);
  const latestRuns = new Map();
  for (const row of repo.settingsByPrefix("plan-center:run:")) {
    const run = row.value;
    if (run.snapshot.material.source !== "creation") continue;
    const previous = latestRuns.get(run.planId);
    if (!previous || run.createdAt >= previous.createdAt) latestRuns.set(run.planId, run);
  }
  return plans.map(plan => {
    const run = latestRuns.get(plan.id);
    return { planId: plan.id, runId: run?.id };
  });
}

test("creation task status polls only creation plans, latest runs, selected items and waiting covers", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const center = new PlanCenterService(repo, { recoverDispatching: false });
  const at = "2026-12-02T10:00:00.000Z";
  const planId = randomUUID();
  const runId = randomUUID();
  const itemId = randomUUID();
  const plan = PlanCenterPlanSchema.parse({
    id: planId, title: "合成创作任务", artistId: randomUUID(), createdAt: at,
    schedule: { kind: "once", date: "2026-12-03", localTime: "10:00" }, count: 1,
    songType: "instrumental", creationDraft: { title: "灯火", style: "轻柔电子", lyrics: "" },
    outputs: { lyrics: false, cover: false, music: true }, material: { source: "creation" },
    text: {}, music: { route: "manual" },
  });
  const run = PlanCenterRunRecordSchema.parse({
    id: runId, planId, planRevision: 1, snapshot: plan, summaryHash: randomUUID(), requestId: randomUUID(),
    source: "manual", state: "running", stopRequested: false, createdAt: at, updatedAt: at,
  });
  const item = PlanCenterItemSchema.parse({
    id: itemId, runId, planId, ordinal: 1, expectedExternalItemId: randomUUID(), state: "waiting",
    reason: "COVER_REQUIRED", versions: [], createdAt: at, updatedAt: at,
  });
  repo.transaction(() => {
    repo.save("settings", { id: `plan-center:plan:${planId}`, value: plan });
    repo.save("settings", { id: `plan-center:run:${runId}`, value: run });
    repo.save("settings", { id: `plan-center:item:${itemId}`, value: item });
    repo.save("settings", { id: "cover-inbox:latest-for-item", value: { state: "waiting", planItemId: itemId, reason: "COVER_IMAGE_PENDING" } });
    const insert = repo.db.prepare("INSERT INTO settings(id, data) VALUES (?, ?)");
    for (let index = 0; index < 20_000; index++) {
      const key = String(index).padStart(5, "0");
      const otherPlanId = `other-plan-${key}`;
      const otherRunId = `other-run-${key}`;
      insert.run(`plan-center:plan:${otherPlanId}`, JSON.stringify({ id: `plan-center:plan:${otherPlanId}`, value: { id: otherPlanId, creationDraft: null, createdAt: at } }));
      insert.run(`plan-center:run:${otherRunId}`, JSON.stringify({ id: `plan-center:run:${otherRunId}`, value: {
        id: otherRunId, planId: otherPlanId, snapshot: { material: { source: "workflow" } }, createdAt: at,
      } }));
      insert.run(`plan-center:item:other-item-${key}`, JSON.stringify({ id: `plan-center:item:other-item-${key}`, value: { id: `other-item-${key}`, runId: otherRunId } }));
      insert.run(`cover-inbox:other-cover-${key}`, JSON.stringify({ id: `cover-inbox:other-cover-${key}`, value: { state: "waiting", planItemId: `other-item-${key}`, reason: "UNRELATED" } }));
    }
  });

  const expected = [{ planId, runId, workId: undefined, title: "合成创作任务", style: "轻柔电子", state: "awaiting_cover", reason: "COVER_IMAGE_PENDING" }];
  assert.deepEqual(center.listCreationTasks(), expected);
  assert.deepEqual(baselineCreationTaskKeys(repo), [{ planId, runId }]);

  const plansIndex = "settings_plan_center_creation_plan_idx";
  const runsIndex = "settings_plan_center_creation_run_idx";
  const coverIndex = "settings_cover_inbox_waiting_item_idx";
  for (const [index, sql, parameters] of [
    [plansIndex, `SELECT data FROM settings INDEXED BY ${plansIndex} WHERE id GLOB 'plan-center:plan:*' AND CASE WHEN json_valid(data) THEN json_type(data, '$.value.creationDraft') END='object'`, []],
    [runsIndex, `SELECT data FROM settings INDEXED BY ${runsIndex} WHERE id GLOB 'plan-center:run:*' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.snapshot.material.source') END='creation' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=? ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC, rowid DESC LIMIT 1`, [planId]],
    [coverIndex, `SELECT data FROM settings INDEXED BY ${coverIndex} WHERE id GLOB 'cover-inbox:*' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planItemId') END=?`, [itemId]],
  ]) {
    const plan = repo.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters);
    const details = plan.map(row => row.detail).join(" ");
    assert.match(details, new RegExp(index));
  }

  const oldP95Samples = [];
  const newP95Samples = [];
  for (let iteration = 0; iteration < 30; iteration++) {
    let startedAt = performance.now();
    baselineCreationTaskKeys(repo);
    repo.settingsByPrefix("plan-center:item:");
    repo.settingsByPrefix("cover-inbox:");
    oldP95Samples.push(performance.now() - startedAt);
    startedAt = performance.now();
    assert.deepEqual(center.listCreationTasks(), expected);
    newP95Samples.push(performance.now() - startedAt);
  }
  const oldP95Ms = percentile95(oldP95Samples);
  const newP95Ms = percentile95(newP95Samples);
  t.diagnostic(`20,001 synthetic records per history domain: full-history status P95 ${oldP95Ms.toFixed(2)}ms; scoped status P95 ${newP95Ms.toFixed(2)}ms (budget 50ms)`);
  assert.ok(newP95Ms <= 50, `creation task status P95 exceeded 50ms: ${newP95Ms.toFixed(2)}ms`);

  for (const index of [plansIndex, runsIndex, coverIndex]) {
    repo.db.exec(`DROP INDEX ${index}`);
    repo.deferredIndexes.add(index);
  }
  assert.deepEqual(center.listCreationTasks(), expected, "reads remain compatible while new indexes build in the background");
  for (const index of [plansIndex, runsIndex, coverIndex]) repo.deferredIndexes.delete(index);
  repo.db.exec(`CREATE INDEX ${plansIndex} ON settings(id) WHERE id GLOB 'plan-center:plan:*' AND CASE WHEN json_valid(data) THEN json_type(data, '$.value.creationDraft') END='object';
    CREATE INDEX ${runsIndex} ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END,
      CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC)
      WHERE id GLOB 'plan-center:run:*' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.snapshot.material.source') END='creation'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END IS NOT NULL;
    CREATE INDEX ${coverIndex} ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planItemId') END)
      WHERE id GLOB 'cover-inbox:*' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planItemId') END IS NOT NULL`);
  assert.ok(samples.some(sample => sample.name === "plan-center.creation-plans" && sample.rows === 1));
  assert.ok(samples.some(sample => sample.name === "plan-center.creation-latest-runs" && sample.rows === 1));
  assert.ok(samples.some(sample => sample.name === "cover-inbox.waiting-by-plan-items" && sample.rows === 1));
});
