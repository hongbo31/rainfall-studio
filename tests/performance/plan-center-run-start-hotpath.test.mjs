import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({
  stdin: { contents: `export { Repository } from './src/core/database'; export { PlanCenterService } from './src/core/plan-center';`, resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: "node",
  packages: "external",
  format: "cjs",
});
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Repository, PlanCenterService } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("starting a Plan Center run uses request and active-run indexes instead of parsing history", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = "2026-12-02T00:00:00.000Z";
  const service = new PlanCenterService(repo, { now: () => now, recoverDispatching: false });
  const plan = service.save({ plan: {
    id: randomUUID(), title: "Synthetic plan", artistId: randomUUID(), enabled: false,
    schedule: { kind: "daily", localTime: "09:00" }, count: 1, theme: "synthetic",
    material: { source: "dot", channel: "fixture", identity: "fixture" },
    text: { threshold: 75, maxRewrites: 0, maxScoreRetries: 0 },
    music: { route: "manual", versionPolicy: "first" }, publishTargets: [],
    catchUp: { mode: "latest", limit: 1 },
  }, expectedRevision: null });
  const preview = service.preview({ id: plan.id });
  const request = {
    id: plan.id, expectedRevision: preview.planRevision, summaryHash: preview.summaryHash,
    requestId: randomUUID(), source: "manual",
  };

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const historyRows = 12_000;
  repo.transaction(() => {
    for (let index = 0; index < historyRows; index++) {
      const ordinal = String(index).padStart(5, "0");
      const runId = `history-run-${ordinal}`;
      const itemId = `history-item-${ordinal}`;
      const run = {
        id: runId, planId: plan.id, planRevision: plan.revision, snapshot: plan,
        summaryHash: "synthetic-summary", requestId: `history-request-${ordinal}`,
        source: "manual", state: "completed", stopRequested: false, createdAt: now, updatedAt: now,
      };
      const stageId = `history-stage-${ordinal}`;
      const stage = {
        id: stageId, runId, itemId, stage: "dot", ordinal: 1, idempotencyKey: stageId,
        requestHash: stageId, state: "succeeded", createdAt: now, updatedAt: now,
      };
      const publishId = `history-publish-${ordinal}`;
      const publish = {
        id: publishId, runId, itemId, platform: "fixture", accountId: "fixture-account",
        bindingId: "fixture-binding", ordinal: 1, idempotencyKey: publishId,
        requestHash: publishId, state: "published", createdAt: now, updatedAt: now,
      };
      const albumId = `history-album-${ordinal}`;
      const album = {
        id: albumId, planId: plan.id, createdByRunId: runId, platform: "fixture",
        accountId: "fixture-account", selectionHash: "fixture-selection",
        selection: { mode: "new", title: "Synthetic album" }, state: "bound", createdAt: now, updatedAt: now,
      };
      insert.run(`plan-center:run:${runId}`, JSON.stringify({ id: `plan-center:run:${runId}`, value: run }));
      insert.run(`plan-center:stage:${stageId}`, JSON.stringify({ id: `plan-center:stage:${stageId}`, value: stage }));
      insert.run(`plan-center:publish:${publishId}`, JSON.stringify({ id: `plan-center:publish:${publishId}`, value: publish }));
      insert.run(`plan-center:album:${albumId}`, JSON.stringify({ id: `plan-center:album:${albumId}`, value: album }));
    }
  });

  const requestQueryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_plan_center_run_request_idx
    WHERE id GLOB 'plan-center:run:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END=? ORDER BY rowid LIMIT 1`).all(request.requestId);
  const activeQueryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_active_plan_run_plan_idx
    WHERE id GLOB 'plan-center:run:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=?
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','blocked','stopping')`).all(plan.id);
  assert.match(requestQueryPlan.map(row => row.detail).join(" "), /settings_plan_center_run_request_idx/u);
  assert.match(activeQueryPlan.map(row => row.detail).join(" "), /settings_active_plan_run_plan_idx/u);

  const prefixRead = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (prefix, ...args) => {
    if (["plan-center:run:", "plan-center:stage:", "plan-center:publish:", "plan-center:album:"].includes(prefix))
      throw Error(`Plan Center run start must not scan ${prefix}`);
    return prefixRead(prefix, ...args);
  });

  const startedAt = performance.now();
  const run = service.run(request);
  const startMs = performance.now() - startedAt;
  assert.equal(run.state, "waiting");
  assert.equal(service.run(request).id, run.id, "the indexed request lookup preserves idempotent retries");
  assert.throws(() => service.run({ ...request, requestId: randomUUID() }), /ACTIVE_RUN/u,
    "the scoped active-run check still protects the same plan");

  const requestSamples = [];
  const activeSamples = [];
  for (let sample = 0; sample < 30; sample++) {
    let started = performance.now();
    assert.equal(repo.planCenterRunByRequestId(request.requestId)?.value.id, run.id);
    requestSamples.push(performance.now() - started);
    started = performance.now();
    assert.equal(repo.activePlanCenterRunsByPlanId(plan.id).some(row => row.value.id === run.id), true);
    activeSamples.push(performance.now() - started);
  }
  const requestP95Ms = percentile95(requestSamples);
  const activeP95Ms = percentile95(activeSamples);
  repo.save("settings", { id: `plan-center:run:${run.id}`, value: { ...run, state: "blocked" } });
  assert.equal(service.delete({ id: plan.id, expectedRevision: plan.revision }).id, plan.id,
    "plan deletion still evaluates a blocked run using only its associated activity");
  t.diagnostic(`12k historical runs + 36k scoped records: run start ${startMs.toFixed(2)}ms; request index P95 ${requestP95Ms.toFixed(2)}ms; active-plan index P95 ${activeP95Ms.toFixed(2)}ms`);
  assert.ok(startMs <= 100, `run start ${startMs.toFixed(2)}ms exceeded 100ms`);
  assert.ok(requestP95Ms <= 20, `request lookup P95 ${requestP95Ms.toFixed(2)}ms exceeded 20ms`);
  assert.ok(activeP95Ms <= 20, `active-plan lookup P95 ${activeP95Ms.toFixed(2)}ms exceeded 20ms`);
});

test("Plan Center tick synchronization re-reads only scheduler-selected runs", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = "2026-12-02T00:00:00.000Z";
  const service = new PlanCenterService(repo, { now: () => now, recoverDispatching: false });
  const plan = service.save({ plan: {
    id: randomUUID(), title: "Synthetic plan", artistId: randomUUID(), enabled: false,
    schedule: { kind: "daily", localTime: "09:00" }, count: 1, theme: "synthetic",
    material: { source: "dot", channel: "fixture", identity: "fixture" },
    text: { threshold: 75, maxRewrites: 0, maxScoreRetries: 0 },
    music: { route: "manual", versionPolicy: "first" }, publishTargets: [],
    catchUp: { mode: "latest", limit: 1 },
  }, expectedRevision: null });
  const runId = randomUUID(), itemId = randomUUID(), stageId = randomUUID();
  const run = {
    id: runId, planId: plan.id, planRevision: plan.revision, snapshot: plan,
    summaryHash: "synthetic-summary", requestId: randomUUID(), source: "manual",
    state: "completed", stopRequested: false, createdAt: now, updatedAt: now,
  };
  const item = { id: itemId, runId, planId: plan.id, ordinal: 1, expectedExternalItemId: randomUUID(),
    state: "completed", versions: [], createdAt: now, updatedAt: now };
  const stage = { id: stageId, runId, itemId, stage: "dot", ordinal: 1, idempotencyKey: stageId,
    requestHash: stageId, state: "succeeded", createdAt: now, updatedAt: now };
  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  repo.transaction(() => {
    insert.run(`plan-center:run:${runId}`, JSON.stringify({ id: `plan-center:run:${runId}`, value: run }));
    insert.run(`plan-center:item:${itemId}`, JSON.stringify({ id: `plan-center:item:${itemId}`, value: item }));
    insert.run(`plan-center:stage:${stageId}`, JSON.stringify({ id: `plan-center:stage:${stageId}`, value: stage }));
    for (let index = 0; index < 10_000; index++) {
      const historicalRunId = `history-run-${String(index).padStart(5, "0")}`;
      const historical = { ...run, id: historicalRunId, state: "completed", requestId: `history-request-${index}` };
      insert.run(`plan-center:run:${historicalRunId}`, JSON.stringify({ id: `plan-center:run:${historicalRunId}`, value: historical }));
    }
  });

  const fullScan = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (prefix, ...args) => {
    if (["plan-center:plan:", "plan-center:run:", "plan-center:item:", "plan-center:stage:"].includes(prefix))
      throw Error(`tick synchronization must use indexed IDs, not scan ${prefix}`);
    return fullScan(prefix, ...args);
  });

  const snapshot = service.synchronizationSnapshot([runId]);
  assert.deepEqual(snapshot.runs.map(row => row.id), [runId]);
  assert.deepEqual(snapshot.items.map(row => row.id), [itemId]);
  assert.deepEqual(snapshot.stageAttempts.map(row => row.id), [stageId]);
  assert.deepEqual(service.synchronizationSnapshot([]), { runs: [], items: [], stageAttempts: [] });
});

test("cold Plan Center recovery does not decode terminal history", t => {
  const queries = [];
  const repo = new Repository(":memory:", sample => queries.push(sample));
  t.after(() => repo.close());
  const now = "2026-12-02T00:00:00.000Z";
  const service = new PlanCenterService(repo, { now: () => now, recoverDispatching: false });
  const plan = service.save({ plan: {
    id: randomUUID(), title: "Synthetic recovery plan", artistId: randomUUID(), enabled: false,
    schedule: { kind: "daily", localTime: "09:00" }, count: 1, theme: "synthetic",
    material: { source: "manual" }, text: {},
    music: { route: "manual", versionPolicy: "first" }, publishTargets: [],
  }, expectedRevision: null });

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const add = (kind, value) => {
    const id = `plan-center:${kind}:${value.id}`;
    insert.run(id, JSON.stringify({ id, value }));
  };
  const historyCount = 10_000;
  repo.transaction(() => {
    for (let index = 0; index < historyCount; index++) {
      const runId = `recovered-history-${index}`;
      const itemId = `${runId}:item`;
      add("run", { id: runId, planId: plan.id, planRevision: plan.revision, snapshot: plan,
        summaryHash: "fixture", requestId: runId, source: "manual", state: "completed",
        stopRequested: false, createdAt: now, updatedAt: now });
      add("stage", { id: `${runId}:stage`, runId, itemId, stage: "materials", ordinal: 1,
        idempotencyKey: runId, requestHash: runId, state: "succeeded", createdAt: now, updatedAt: now });
      add("publish", { id: `${runId}:publish`, runId, itemId, platform: "fixture",
        accountId: "account", bindingId: "binding", ordinal: 1, idempotencyKey: runId,
        requestHash: runId, state: "published", createdAt: now, updatedAt: now });
      add("album", { id: `${runId}:album`, planId: plan.id, createdByRunId: runId,
        platform: "fixture", accountId: "account", selectionHash: runId,
        selection: { mode: "new", title: "Synthetic album" }, state: "bound", createdAt: now, updatedAt: now });
    }
  });

  queries.length = 0;
  const startedAt = performance.now();
  new PlanCenterService(repo, { now: () => now });
  const decoded = queries.reduce((total, sample) => total + sample.rows, 0);
  t.diagnostic(`Cold recovery decoded ${decoded} rows in ${(performance.now() - startedAt).toFixed(2)}ms against ${historyCount} terminal runs and ${historyCount * 3} associated records`);
  assert.equal(decoded, 0, "terminal history cannot affect recovery");
});

test("cold recovery resumes active local archives and reconciles dispatches for terminal owners", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = "2026-12-02T00:00:00.000Z";
  const service = new PlanCenterService(repo, { now: () => now, recoverDispatching: false });
  const plan = service.save({ plan: {
    id: randomUUID(), title: "Legacy recovery plan", artistId: randomUUID(), enabled: false,
    schedule: { kind: "daily", localTime: "09:00" }, count: 1,
    material: { source: "manual" }, text: {},
    music: { route: "manual", versionPolicy: "first" }, publishTargets: [],
  }, expectedRevision: null });
  const save = (kind, value) => repo.save("settings", { id: `plan-center:${kind}:${value.id}`, value });
  const read = (kind, id) => repo.get("settings", `plan-center:${kind}:${id}`).value;
  const clock = { createdAt: now, updatedAt: now };
  const run = (id, state, stopRequested = false) => ({ id, planId: plan.id, planRevision: plan.revision,
    snapshot: plan, summaryHash: "fixture", requestId: id, source: "manual", state, stopRequested, ...clock });
  save("run", run("active", "waiting"));
  save("run", run("terminal", "completed"));
  save("run", run("stopping", "stopping", true));
  const dispatch = { itemId: "item", ordinal: 1, idempotencyKey: "dispatch", requestHash: "fixture", state: "dispatching", ...clock };
  save("stage", { ...dispatch, id: "active-archive", runId: "active", stage: "materials" });
  save("stage", { ...dispatch, id: "terminal-archive", runId: "terminal", stage: "materials" });
  save("stage", { ...dispatch, id: "lyric-dispatch", runId: "active", stage: "lyric_write" });
  save("publish", { ...dispatch, id: "publish", runId: "terminal", platform: "fixture",
    accountId: "account", bindingId: "album" });
  save("album", { id: "album", planId: plan.id, createdByRunId: "terminal", platform: "fixture",
    accountId: "account", selectionHash: "fixture", selection: { mode: "new", title: "Synthetic album" },
    state: "dispatching", ...clock });

  new PlanCenterService(repo, { now: () => now });
  assert.equal(read("run", "stopping").state, "stopped");
  assert.equal(read("run", "terminal").state, "completed");
  assert.equal(read("stage", "active-archive").state, "dispatching");
  assert.equal(read("stage", "lyric-dispatch").state, "dispatching");
  for (const [kind, id] of [["stage", "terminal-archive"], ["publish", "publish"], ["album", "album"]]) {
    const row = read(kind, id);
    assert.equal(row.state, "unknown");
    assert.equal(row.reason, "RESTART_RECONCILE_REQUIRED");
  }
});
