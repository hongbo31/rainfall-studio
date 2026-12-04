import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: { contents: `export { Repository } from './src/core/database';
    export { CenterStore } from './src/core/plan-center/storage';
    export { PlanCenterService } from './src/core/plan-center';
    export { planPuleAction } from './src/core/plan-pule';`, resolveDir: process.cwd() },
  write: false, bundle: true, platform: "node", format: "cjs", packages: "external",
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, CenterStore, PlanCenterService, planPuleAction } = compiled.exports;

test("music runner polls only active plan tasks and unresolved music submissions, preserving queue order", t => {
  const reads = [];
  const repo = new Repository(":memory:", query => reads.push(query));
  t.after(() => repo.close());
  const store = new CenterStore(repo);
  const at = "2026-12-02T12:00:00.000Z";
  let now = new Date("2026-12-02T12:00:20.000Z");
  const service = new PlanCenterService(repo, {
    now: () => now, recoverDispatching: false, capabilities: { music: { available: true } },
  });
  const studio = { mode: "production", repo, now: () => now, planCenterService: () => service };
  const makePlan = (id, source = "creation") => store.put("plan", {
    id, artistId: "fixture-artist", title: "Synthetic title", songType: "vocal",
    schedule: { kind: "once", date: "2026-12-03", localTime: "10:00" }, material: { source },
    ...(source === "creation"
      ? { creationDraft: { title: "Synthetic title", lyrics: "Synthetic lyrics", style: "Folk" } }
      : { count: 2 }),
    outputs: { lyrics: true, cover: source === "pule_prompt", music: true }, text: {},
    music: { route: "pule", profileId: "fixture-music-profile", profileRevision: 1, modelId: "chirp-v6",
      budgetCredits: 1, maxCostPerRequestCredits: 1, consent: true,
      creditPolicy: { mode: "uncapped_existing_credits", noRecharge: true, actualCostUnknown: true, consent: true } },
    authorization: { music: true },
  });
  const makeRun = (label, snapshot, state = "running", stopRequested = false) => store.put("run", {
    id: randomUUID(), planId: snapshot.id, planRevision: snapshot.revision, snapshot,
    requestId: "request-" + label, summaryHash: "fixture", source: "manual", state, stopRequested, createdAt: at, updatedAt: at,
  });
  const makeItem = (run, ordinal = 1) => store.put("item", {
    id: `${run.id}-item-${ordinal}`, runId: run.id, planId: run.planId, ordinal,
    expectedExternalItemId: `${run.id}-external-${ordinal}`, state: "running", versions: [], createdAt: at, updatedAt: at,
  });
  const makeAttempt = (item, stage, state, { ordinal = 1, updatedAt = at, reason } = {}) => {
    const id = `${item.id}-${stage}-${ordinal}`;
    return store.put("stage", { id, runId: item.runId, itemId: item.id, stage, state, ordinal,
      idempotencyKey: id, requestHash: id, createdAt: at, updatedAt, ...(reason ? { reason } : {}) });
  };

  // Row insertion order, not index order, decides which task Main sees first.
  const first = makeItem(makeRun("z-first", makePlan("z-plan"), "waiting"));
  const second = makeItem(makeRun("a-second", makePlan("a-plan"), "blocked"));
  const unresolvedRun = makeRun("unresolved", makePlan("prompt-plan", "pule_prompt"));
  const unresolved = makeItem(unresolvedRun);
  const sibling = makeItem(unresolvedRun, 2);
  makeAttempt(unresolved, "music_submit", "unknown");
  const retry = makeItem(makeRun("explicit-retry", makePlan("retry-plan")));
  makeAttempt(retry, "music_submit", "failed");
  makeAttempt(retry, "music_submit", "dispatching", { ordinal: 2 });

  const assets = makeItem(makeRun("assets", makePlan("assets-plan")));
  makeAttempt(assets, "music_submit", "succeeded");
  makeAttempt(assets, "music_assets", "waiting", { updatedAt: "2026-12-02T12:00:15.000Z" });
  const stoppedRun = makeRun("stopped-recovery", makePlan("stopped-plan"), "stopped", true);
  const stopped = makeItem(stoppedRun);
  const stoppedAttempt = makeAttempt(stopped, "music_submit", "unknown", { reason: "MUSIC_HISTORY_CHECK_REQUESTED" });
  makeItem(makeRun("stop-requested", makePlan("stopping-plan"), "stopping", true));

  const insert = repo.db.prepare("INSERT INTO settings(id, data) VALUES(?, ?)");
  const put = (kind, value) => {
    const id = store.key(kind, value.id);
    insert.run(id, JSON.stringify({ id, value }));
  };
  const historyRows = 10_000;
  repo.transaction(() => {
    for (let i = 0; i < historyRows; i++) {
      const runId = `completed-${i}`, itemId = `item-${i}`, stageId = `stage-${i}`;
      put("run", { ...stoppedRun, id: runId, requestId: runId, state: "completed", stopRequested: false });
      put("item", { ...stopped, id: itemId, runId });
      put("stage", { ...stoppedAttempt, id: stageId, itemId, runId, state: "succeeded" });
      put("stage", { ...stoppedAttempt, id: `non-music-${i}`, itemId, runId, stage: "cover" });
    }
  });
  const task = (item, stage = "music_submit") => ({ runId: item.runId, itemId: item.id, stage });
  const expectedSubmit = [task(first), task(second), task(retry)];
  const list = () => planPuleAction(studio, "list", {});
  const recover = browserOnly => planPuleAction(studio, "takeRecovery", { browserOnly });
  assert.deepEqual(list(), expectedSubmit);
  assert.ok(!list().some(entry => entry.itemId === sibling.id));
  assert.equal(recover(true), null);
  const recovery = recover(false);
  assert.equal(recovery.scope.attemptId, stoppedAttempt.id, "retain recovery of a previously submitted API job");
  assert.equal(recovery.match.title, "Synthetic title");

  now = new Date("2026-12-02T12:00:30.000Z");
  const expected = [...expectedSubmit, task(assets, "music_assets")];
  const listTimes = [], recoveryTimes = [];
  reads.length = 0;
  for (let i = 0; i < 30; i++) {
    let started = performance.now();
    assert.deepEqual(list(), expected);
    listTimes.push(performance.now() - started);
    started = performance.now();
    assert.deepEqual(recover(false), recovery);
    recoveryTimes.push(performance.now() - started);
  }
  const p95 = times => [...times].sort((left, right) => left - right)[Math.ceil(times.length * .95) - 1];
  const listP95 = p95(listTimes), recoveryP95 = p95(recoveryTimes);
  const largeReads = reads.filter(read => read.operation === "read" && read.rows >= historyRows);
  t.diagnostic(`10k completed runs with unrelated stages: discovery P95 ${listP95.toFixed(2)}ms, recovery P95 ${recoveryP95.toFixed(2)}ms, history reads ${largeReads.length}`);
  assert.deepEqual(largeReads.map(read => read.name), [], "polling should not deserialize unrelated history");
  assert.ok(listP95 <= 50 && recoveryP95 <= 50, "both discovery paths must fit the 50ms Core budget");
  const historyIndex = "settings_plan_center_unknown_music_submit_idx";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${historyIndex}
    WHERE id GLOB 'plan-center:stage:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.stage') END='music_submit'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='unknown' ORDER BY rowid`).all();
  assert.ok(queryPlan.some(row => row.detail.includes(historyIndex)));
  assert.ok(reads.some(read => read.name === "plan-center.unknown-music-submissions" && read.rows === 2));
  repo.db.exec(`DROP INDEX ${historyIndex}`);
  repo.deferredIndexes.add(historyIndex);
  assert.deepEqual(recover(false), recovery, "recovery still works while a legacy database builds the new index");
});
