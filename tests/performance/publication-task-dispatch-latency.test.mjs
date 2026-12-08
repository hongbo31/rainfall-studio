import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { buildSync } from "esbuild";
import test from "node:test";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { PublicationTaskService } from './src/core/publication-tasks';
  export { createPublicationTaskPlanOutcomeWake } from './src/core/publication-task-integration';
  export { createCoreRequestQueue, coreTickIntervalMs } from './src/core/request-queue';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(mod, mod.exports,
  createRequire(import.meta.url), process.cwd());
const { Repository, PublicationTaskService, createCoreRequestQueue, coreTickIntervalMs,
  createPublicationTaskPlanOutcomeWake } = mod.exports;

function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

for (const eventWake of [false, true]) test(
  `publication tasks hand off after completed, failed, stopped, and blocked plans by ${eventWake ? "commit notification" : "fallback polling"}`,
  async t => {
  const repo = new Repository(":memory:");
  const queueTimings = [];
  const queue = createCoreRequestQueue(timing => queueTimings.push(timing));
  const outcomes = ["completed", "failed", "stopped", "blocked", "completed", "failed", "stopped", "completed"];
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
      const childKey = "plan-center:run:" + child.id;
      if (eventWake) repo.save("settings", { id: childKey, value: child });
      settlementJobs.push(new Promise((resolve, reject) => setImmediate(() => {
        void queue.enqueue(() => {
          child.state = outcome;
          if (outcome === "failed") child.failure = "SYNTHETIC_PLAN_FAILURE";
          if (eventWake) repo.transaction(() => repo.save("settings", { id: childKey, value: child }));
          previousSettledAt = performance.now();
          previousSettledTick = schedulerTick;
          resolve();
        }, "planCenter.stage-finish").catch(reject);
      })));
      if (childRuns.length === plans.length) resolveAllStarted();
      return child.id;
    },
    observePlanState(id) { return childRuns.find(row => row.id === id)?.state; },
    observePlan(id) { return eventWake ? repo.maybe("settings", "plan-center:run:" + id)?.value : childRuns.find(row => row.id === id); },
    stopPlan() {},
    observePublication() { throw Error("unexpected publication dispatch"); },
  };
  const service = new PublicationTaskService(repo, ports);
  if (eventWake) {
    const notify = createPublicationTaskPlanOutcomeWake(advance => queue.enqueue(advance, "publicationTasks.planOutcome"),
      () => service.advancePlanOutcomes(), () => rejectAllStarted(Error("outcome wake failed")));
    repo.watchPublicationTaskPlanOutcomes(() => notify(repo));
  }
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
    const expectedTicks = eventWake ? 0 : 1;
    assert.deepEqual(handoffMs.map(row => row.ticks), Array(outcomes.length - 1).fill(expectedTicks));
    const maxHandoffMs = Math.max(...handoffMs.map(row => row.durationMs));
    const p95HandoffMs = percentile95(handoffMs.map(row => row.durationMs));
    t.diagnostic(`synthetic task plans on ${coreTickIntervalMs}ms tick: first dispatch ${firstStartMs.toFixed(1)}ms; outcomes ${handoffMs.map(row => row.state).join(", ")}; handoff P95 ${p95HandoffMs.toFixed(1)}ms; max ${maxHandoffMs.toFixed(1)}ms`);
    if (eventWake) {
      const wakes = queueTimings.filter(timing => timing.label === "publicationTasks.planOutcome");
      assert.equal(wakes.length, outcomes.length - 1);
      t.diagnostic(`wake queue wait P95 ${percentile95(wakes.map(timing => timing.queueWaitMs)).toFixed(2)}ms`);
      assert.ok(p95HandoffMs <= 1_000, `plan handoff P95 exceeded 1 second: ${p95HandoffMs.toFixed(1)}ms`);
    }
    assert.ok(maxHandoffMs <= 3_000, `next plan was not dispatched within 3 seconds: ${maxHandoffMs.toFixed(1)}ms`);
  } catch (error) {
    clearInterval(timer);
    clearTimeout(timeout);
    throw intervalError ?? error;
  }
});

test("independent tasks start before either finishes and advance their own plans", async t => {
  const repo = new Repository(":memory:");
  const queue = createCoreRequestQueue();
  t.after(() => repo.close());
  const plans = Array.from({ length: 4 }, (_, index) => ({ id: randomUUID(), revision: 1, title: `concurrent plan ${index}` }));
  const starts = [];
  const children = new Map();
  const service = new PublicationTaskService(repo, {
    now: () => new Date(),
    plans: ids => plans.filter(plan => ids.includes(plan.id)),
    scheduledPlanConflicts: () => [],
    startPlan(plan) {
      const child = { id: randomUUID(), planId: plan.id, state: "running" };
      children.set(child.id, child);
      repo.save("settings", { id: "plan-center:run:" + child.id, value: child });
      starts.push({ planId: plan.id, at: performance.now() });
      return child.id;
    },
    observePlanState: id => children.get(id)?.state,
    observePlan: id => repo.maybe("settings", "plan-center:run:" + id)?.value,
    stopPlan() {},
    observePublication() { throw Error("unexpected publication dispatch"); },
  });
  const wakeErrors = [];
  const notify = createPublicationTaskPlanOutcomeWake(advance => queue.enqueue(advance, "publicationTasks.planOutcome"),
    () => service.advancePlanOutcomes(), error => wakeErrors.push(error));
  repo.watchPublicationTaskPlanOutcomes(() => notify(repo));
  const saveTask = (title, planIds) => service.save({ task: {
    id: randomUUID(), title, execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds }],
  }, expectedRevision: null });
  const first = saveTask("concurrent task A", [plans[0].id, plans[1].id]);
  const second = saveTask("concurrent task B", [plans[2].id, plans[3].id]);
  const start = task => queue.enqueue(() => service.start({ id: task.id, expectedRevision: task.revision, requestId: randomUUID() }),
    "publicationTasks.start");
  const requestedAt = performance.now();
  await Promise.all([start(first), start(second)]);
  assert.deepEqual(starts.map(row => row.planId), [plans[0].id, plans[2].id],
    "both tasks must start before either current plan finishes");
  assert.ok(starts.every(row => row.at - requestedAt < 1_000), "both first plans must begin within one second");
  const settle = async (planId, state) => {
    const child = [...children.values()].find(row => row.planId === planId);
    assert.ok(child);
    await queue.enqueue(() => repo.transaction(() => {
      child.state = state;
      repo.save("settings", { id: "plan-center:run:" + child.id, value: child });
    }), "planCenter.stage-finish");
    const settledAt = performance.now();
    await new Promise(resolve => setImmediate(resolve));
    await queue.enqueue(() => undefined, "test.barrier");
    return settledAt;
  };
  const firstSettledAt = await settle(plans[0].id, "failed");
  assert.deepEqual(starts.map(row => row.planId), [plans[0].id, plans[2].id, plans[1].id]);
  const secondSettledAt = await settle(plans[2].id, "blocked");
  assert.deepEqual(starts.map(row => row.planId), [plans[0].id, plans[2].id, plans[1].id, plans[3].id]);
  assert.ok(starts[2].at - firstSettledAt < 3_000);
  assert.ok(starts[3].at - secondSettledAt < 3_000);
  assert.deepEqual(wakeErrors, []);
});

test("event wake respects rollback, borrowed plans, signature waiting, stops, and polling recovery", async t => {
  const queries = [];
  const repo = new Repository(":memory:", sample => queries.push(sample));
  const queue = createCoreRequestQueue();
  t.after(() => repo.close());
  const planIds = Array.from({ length: 4 }, () => randomUUID());
  const plans = planIds.map(id => ({ id, revision: 1, title: id }));
  const started = [];
  const wakeErrors = [];
  const observed = [];
  let failAfterTake = false;
  const childKey = id => "plan-center:run:" + id;
  const borrowed = { id: randomUUID(), planId: planIds[0], state: "running" };
  const unrelated = { id: randomUUID(), planId: randomUUID(), state: "running" };
  const store = child => repo.save("settings", { id: childKey(child.id), value: child });
  const service = new PublicationTaskService(repo, {
    now: () => new Date(),
    plans: ids => plans.filter(plan => ids.includes(plan.id)),
    scheduledPlanConflicts: () => [],
    startPlan(plan) {
      if (plan.id === borrowed.planId) throw Object.assign(Error("PLAN_CENTER_RUN_ACTIVE"), { activeRunId: borrowed.id });
      const child = { id: randomUUID(), planId: plan.id, state: "running" };
      store(child);
      started.push(child);
      return child.id;
    },
    observePlanState: id => repo.maybe("settings", childKey(id))?.value.state,
    observePlan(id) {
      observed.push(id);
      const child = repo.maybe("settings", childKey(id))?.value;
      return child?.pendingConsent ? { state: "action_required", detail: "signature required" } : child;
    },
    stopPlan(id) {
      store({ ...repo.get("settings", childKey(id)).value, state: "stopped" });
    },
    observePublication() { throw Error("unexpected publication dispatch"); },
  });
  const notify = createPublicationTaskPlanOutcomeWake(advance => queue.enqueue(advance, "publicationTasks.planOutcome"),
    () => {
      if (failAfterTake) {
        repo.takePublicationTaskPlanOutcomeParents();
        throw Error("fixture queue job failure");
      }
      service.advancePlanOutcomes();
    }, () => wakeErrors.push("wake failed"));
  repo.watchPublicationTaskPlanOutcomes(() => notify(repo));
  const start = ids => {
    const definition = service.save({ task: { id: randomUUID(), title: "wake test", execution: { kind: "manual" },
      consent: true, steps: [{ kind: "plans", planIds: ids }] }, expectedRevision: null });
    return service.start({ id: definition.id, expectedRevision: definition.revision, requestId: randomUUID() });
  };
  const drain = async () => {
    await new Promise(resolve => setImmediate(resolve));
    await queue.enqueue(() => undefined, "test.barrier");
  };
  store(borrowed);
  store(unrelated);
  const linked = start(planIds.slice(0, 2));
  assert.deepEqual(linked.linked, [{ id: borrowed.id, planId: planIds[0], owned: false }]);
  const second = start(planIds.slice(2));
  assert.equal(started[0].planId, planIds[2]);

  assert.throws(() => repo.transaction(() => {
    store({ ...borrowed, state: "completed" });
    throw Error("rollback");
  }), /rollback/);
  await drain();
  assert.deepEqual(observed, []);
  assert.equal(repo.get("settings", childKey(borrowed.id)).value.state, "running");
  assert.equal(started.length, 1);

  repo.transaction(() => {
    store({ ...unrelated, state: "completed" });
    store({ ...borrowed, state: "blocked" });
  });
  await drain();
  assert.deepEqual(observed, [borrowed.id], "only the parent linked to the changed child should be observed");
  assert.equal(started[1].planId, planIds[1]);
  assert.equal(queries.filter(sample => sample.name === "publication-task.plan-outcome-parents").length, 1);
  await queue.enqueue(() => store({ ...borrowed, state: "blocked", reason: "late update" }), "planCenter.stage-finish");
  await drain();
  assert.deepEqual(observed, [borrowed.id], "a recorded failure should never wake the same parent again");
  assert.equal(queries.filter(sample => sample.name === "publication-task.plan-outcome-parents").at(-1).rows, 0);

  await queue.enqueue(() => store({ ...started[0], state: "blocked", pendingConsent: true }), "planCenter.stage-finish");
  await drain();
  assert.equal(service.history(second.taskId)[0].state, "action_required");
  assert.equal(started.length, 2);

  await queue.enqueue(() => {
    store({ ...started[0], state: "completed" });
    service.stop(second.id);
  }, "publicationTasks.stop");
  await drain();
  assert.equal(service.history(second.taskId)[0].state, "stopped");
  assert.equal(started.length, 2, "a stopped parent must not launch its next plan");
  assert.deepEqual(wakeErrors, []);

  start(planIds.slice(2));
  failAfterTake = true;
  await queue.enqueue(() => store({ ...started[2], state: "completed" }), "planCenter.stage-finish");
  await drain();
  assert.deepEqual(wakeErrors, ["wake failed"]);
  assert.equal(started.length, 3);
  failAfterTake = false;
  await queue.enqueue(() => service.tick(), "studio.tick");
  assert.equal(started[3].planId, planIds[3], "polling should recover even if a wake fails after consuming its signal");
});

test("Core worker wakes the task when its borrowed plan is stopped through IPC", { timeout: 15_000 }, async t => {
  const project = path.resolve(import.meta.dirname, "../..");
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const core = path.join(root, "core.cjs");
  let worker;
  t.after(async () => {
    await worker?.terminate();
    removePerformanceFixture(root, prefix);
  });
  buildSync({ absWorkingDir: project, entryPoints: ["src/core/index.ts"], outfile: core,
    bundle: true, platform: "node", format: "cjs", packages: "external" });
  worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    process.argv[2] = workerData.root;
    process.argv[3] = "production";
    process.parentPort = {
      on: (event, listener) => parentPort.on(event, data => listener({ data })),
      postMessage: data => parentPort.postMessage(data),
    };
    require(workerData.core);
  `, { eval: true, execArgv: ["--require", path.join(project, "tests/fixtures/offline-only.cjs")],
    workerData: { root, core }, env: { ...process.env, NODE_PATH: path.join(project, "node_modules") } });
  const ready = Promise.withResolvers(), workerWake = Promise.withResolvers(), pending = new Map();
  worker.on("error", error => {
    ready.reject(error);
    for (const reply of pending.values()) reply.reject(error);
  });
  worker.on("message", message => {
    if (message.ready) ready.resolve();
    if (message.kind === "core-performance" && message.event?.kind === "core-request" &&
        message.event.name === "publicationTasks.planOutcome") workerWake.resolve(message.event);
    const reply = pending.get(message.id);
    if (reply) {
      pending.delete(message.id);
      reply.resolve(message.result);
    }
  });
  const call = async (method, input = {}) => {
    const id = randomUUID(), reply = Promise.withResolvers();
    pending.set(id, reply);
    worker.postMessage({ id, method, input });
    const result = await reply.promise;
    assert.equal(result.ok, true, result.error?.code);
    return result.value;
  };
  await ready.promise;
  const { artists: [{ id: artistId }] } = await call("snapshot");
  const savePlan = title => call("planCenter.save", { expectedRevision: null, plan: {
    id: randomUUID(), title, artistId, count: 1, enabled: false,
    schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "manual" }, outputs: { lyrics: true, music: true, cover: false },
    text: {}, music: { route: "manual" }, authorization: { text: false, music: false, publish: false },
  } });
  const first = await savePlan("Fixture borrowed plan"), next = await savePlan("Fixture next plan");
  const { summaryHash } = await call("planCenter.preview", { id: first.id });
  const independent = await call("planCenter.run", { id: first.id, expectedRevision: first.revision,
    summaryHash, requestId: randomUUID(), source: "manual" });
  const task = await call("publicationTasks.save", { expectedRevision: null, task: {
    id: randomUUID(), title: "Fixture task", execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds: [first.id, next.id] }],
  } });
  const parent = await call("publicationTasks.start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  assert.deepEqual(parent.linked, [{ id: independent.id, planId: first.id, owned: false }], parent.detail);

  const started = performance.now();
  const result = await call("planCenter.stop", { runId: independent.id });
  assert.equal(result.state, "stopped");
  const wake = await Promise.race([workerWake.promise, delay(2_000, null, { ref: false })]);
  assert.ok(wake, "no commit notification drained in the Core writer");
  const [updated] = await call("publicationTasks.history", { id: task.id });
  const elapsed = performance.now() - started;
  assert.deepEqual(updated.linked.map(link => link.planId), [first.id, next.id]);
  assert.deepEqual(updated.planFailures?.map(failure => failure.planId), [first.id]);
  assert.ok(elapsed <= 1_000, `Core stop to next plan read-back took ${elapsed.toFixed(1)}ms`);
  t.diagnostic(`Core worker stop to next plan read-back ${elapsed.toFixed(1)}ms, queue wait ${wake.queueWaitMs}ms`);
});
