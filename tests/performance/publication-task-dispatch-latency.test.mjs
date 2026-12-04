import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { PublicationTaskService } from './src/core/publication-tasks';
  export { createCoreRequestQueue, coreTickIntervalMs } from './src/core/request-queue';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(mod, mod.exports,
  createRequire(import.meta.url), process.cwd());
const { Repository, PublicationTaskService, createCoreRequestQueue, coreTickIntervalMs } = mod.exports;

function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("publication tasks hand off after completed, failed, stopped, and blocked plans within 3 seconds", async t => {
  const repo = new Repository(":memory:");
  const queue = createCoreRequestQueue();
  const outcomes = ["completed", "failed", "stopped", "blocked", "completed"];
  const plans = outcomes.map((_, index) => ({ id: randomUUID(), revision: 1, title: `synthetic plan ${index + 1}` }));
  const childRuns = [];
  const handoffMs = [];
  const settlementJobs = [];
  let previousSettledAt;
  let schedulerTick = 0;
  let previousSettledTick;
  let requestStartedAt;
  let firstStartMs;
  let resolveAllStarted;
  let rejectAllStarted;
  const allStarted = new Promise((resolve, reject) => { resolveAllStarted = resolve; rejectAllStarted = reject; });
  const ports = {
    now: () => new Date(),
    plans: () => plans,
    scheduledPlanConflicts: () => [],
    startPlan(plan, requestId) {
      const startedAt = performance.now();
      if (!childRuns.length) firstStartMs = startedAt - requestStartedAt;
      else {
        const previous = childRuns.at(-1);
        assert.ok(["completed", "failed", "stopped", "blocked"].includes(previous.state), "a task must remain sequential and accept every returned terminal state");
        handoffMs.push({ state: previous.state, durationMs: startedAt - previousSettledAt,
          ticks: schedulerTick - previousSettledTick });
      }
      const child = { id: randomUUID(), planId: plan.id, requestId, state: "running" };
      const outcome = outcomes[childRuns.length];
      childRuns.push(child);
      settlementJobs.push(new Promise((resolve, reject) => setImmediate(() => {
        void queue.enqueue(() => {
          child.state = outcome;
          if (outcome === "failed") child.failure = "SYNTHETIC_PLAN_FAILURE";
          previousSettledAt = performance.now();
          previousSettledTick = schedulerTick;
          resolve();
        }, "planCenter.stage-finish").catch(reject);
      })));
      if (childRuns.length === plans.length) resolveAllStarted();
      return child.id;
    },
    observePlanState(id) { return childRuns.find(row => row.id === id)?.state; },
    observePlan(id) { return childRuns.find(row => row.id === id); },
    stopPlan() {},
    observePublication() { throw Error("unexpected publication dispatch"); },
  };
  const service = new PublicationTaskService(repo, ports);
  const definition = service.save({ task: {
    id: randomUUID(), title: "synthetic dispatch latency", execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds: plans.map(plan => plan.id) }],
  }, expectedRevision: null });
  let intervalError;
  const timer = setInterval(() => {
    void queue.tick(() => {
      schedulerTick++;
      service.tick();
    }, "studio.tick").catch(error => {
      intervalError = error;
      rejectAllStarted(error);
    });
  }, coreTickIntervalMs);
  const timeout = setTimeout(() => rejectAllStarted(new Error("task plan dispatch exceeded 20 seconds")), 20_000);
  t.after(async () => {
    clearInterval(timer);
    clearTimeout(timeout);
    await Promise.allSettled(settlementJobs);
    repo.close();
  });

  try {
    requestStartedAt = performance.now();
    await queue.enqueue(() => service.start({ id: definition.id, expectedRevision: definition.revision, requestId: randomUUID() }),
      "publicationTasks.start");
    await allStarted;
    clearInterval(timer);
    await Promise.all(settlementJobs);
    assert.ok(firstStartMs <= 1_000, `first plan start took ${firstStartMs.toFixed(1)}ms`);
    assert.equal(handoffMs.length, plans.length - 1);
    assert.deepEqual(handoffMs.map(row => row.state), outcomes.slice(0, -1), "every persisted outcome must release the next plan");
    assert.deepEqual(handoffMs.map(row => row.ticks), [1, 1, 1, 1], "every settled outcome releases the next plan on the first tick");
    const maxHandoffMs = Math.max(...handoffMs.map(row => row.durationMs));
    const p95HandoffMs = percentile95(handoffMs.map(row => row.durationMs));
    t.diagnostic(`synthetic task plans on ${coreTickIntervalMs}ms tick: first dispatch ${firstStartMs.toFixed(1)}ms; outcomes ${handoffMs.map(row => row.state).join(", ")}; handoff P95 ${p95HandoffMs.toFixed(1)}ms; max ${maxHandoffMs.toFixed(1)}ms`);
    assert.ok(maxHandoffMs <= 3_000, `next plan was not dispatched within 3 seconds: ${maxHandoffMs.toFixed(1)}ms`);
  } catch (error) {
    clearInterval(timer);
    clearTimeout(timeout);
    throw intervalError ?? error;
  }
});
