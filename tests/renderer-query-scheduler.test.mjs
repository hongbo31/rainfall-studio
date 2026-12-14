import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const schedulerPath = fileURLToPath(new URL("../src/renderer/query-scheduler.ts", import.meta.url));
const { outputFiles } = await build({ entryPoints: [schedulerPath], bundle: true, format: "esm", write: false });
const { createRendererQueryScheduler, isRendererReadMethod, rendererQueryRpcKey } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test("global renderer query scheduler caps concurrent reads and advances queued work", async () => {
  const scheduler = createRendererQueryScheduler({ maxConcurrentReads: 2 });
  const gates = new Map([["a", deferred()], ["b", deferred()], ["c", deferred()]]);
  const started = [];
  let active = 0, peak = 0;
  const load = key => async () => {
    started.push(key);
    active++;
    peak = Math.max(peak, active);
    try { await gates.get(key).promise; return key; }
    finally { active--; }
  };
  const a = scheduler.schedule("a", load("a"));
  const b = scheduler.schedule("b", load("b"));
  const c = scheduler.schedule("c", load("c"));
  await nextTurn();
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(scheduler.snapshot(), { running: 2, queued: 1, maxConcurrentReads: 2 });
  gates.get("a").resolve();
  assert.equal(await a.promise, "a");
  await nextTurn();
  assert.deepEqual(started, ["a", "b", "c"]);
  gates.get("b").resolve(); gates.get("c").resolve();
  assert.deepEqual(await Promise.all([b.promise, c.promise]), ["b", "c"]);
  assert.equal(peak, 2);
});

test("automatic reads use per-key exponential backoff after repeated failures", async () => {
  let now = 0, calls = 0;
  const scheduler = createRendererQueryScheduler({
    now: () => now, retryBaseMs: 100, retryMaxMs: 400,
  });
  const fail = async () => { calls++; throw Error("offline"); };
  await assert.rejects(scheduler.schedule("status", fail, "automatic").promise, /offline/);
  now = 50;
  await assert.rejects(scheduler.schedule("status", fail, "automatic").promise,
    error => error.code === "RENDERER_QUERY_CANCELLED");
  assert.equal(calls, 1);
  now = 100;
  await assert.rejects(scheduler.schedule("status", fail, "automatic").promise, /offline/);
  now = 299;
  await assert.rejects(scheduler.schedule("status", fail, "automatic").promise,
    error => error.code === "RENDERER_QUERY_CANCELLED");
  assert.equal(calls, 2);
  now = 300;
  await assert.rejects(scheduler.schedule("status", fail, "automatic").promise, /offline/);
  assert.equal(calls, 3);
});

test("interactive reads bypass and clear a background failure backoff", async () => {
  let now = 0, automaticCalls = 0, manualCalls = 0;
  const scheduler = createRendererQueryScheduler({
    now: () => now, retryBaseMs: 1_000, retryMaxMs: 8_000,
  });
  await assert.rejects(scheduler.schedule("status", async () => {
    automaticCalls++;
    throw Error("offline");
  }, "automatic").promise, /offline/);
  now = 100;
  assert.equal(await scheduler.schedule("status", async () => {
    manualCalls++;
    return "fresh";
  }, "interactive").promise, "fresh");
  assert.equal(await scheduler.schedule("status", async () => {
    automaticCalls++;
    return "poll";
  }, "automatic").promise, "poll");
  assert.deepEqual({ automaticCalls, manualCalls }, { automaticCalls: 2, manualCalls: 1 });
});

test("a late automatic failure cannot replace a newer successful read", async () => {
  let now = 0, automaticCalls = 0;
  const scheduler = createRendererQueryScheduler({ now: () => now, retryBaseMs: 100 });
  const oldGate = deferred();
  const oldPoll = scheduler.schedule("status", async () => {
    automaticCalls++;
    await oldGate.promise;
    return "old";
  }, "automatic");
  await nextTurn();
  assert.equal(await scheduler.schedule("status", async () => "fresh").promise, "fresh");
  oldGate.reject(Error("late failure"));
  await assert.rejects(oldPoll.promise, /late failure/);
  now = 1;
  assert.equal(await scheduler.schedule("status", async () => {
    automaticCalls++;
    return "recovered";
  }, "automatic").promise, "recovered");
  assert.equal(automaticCalls, 2);
});

test("same-key queries share work and an interactive read jumps ahead of automatic refreshes", async () => {
  const scheduler = createRendererQueryScheduler({ maxConcurrentReads: 1 });
  const activeGate = deferred(), automaticGate = deferred(), manualGate = deferred();
  const started = [];
  const active = scheduler.schedule("active", async () => { started.push("active"); await activeGate.promise; return "done"; });
  const automatic = scheduler.schedule("poll", async () => { started.push("poll"); await automaticGate.promise; return "poll"; }, "automatic");
  const sameKey = scheduler.schedule("poll", async () => { started.push("duplicate"); return "wrong"; }, "automatic");
  const manual = scheduler.schedule("click", async () => { started.push("click"); await manualGate.promise; return "click"; });
  await nextTurn();
  assert.deepEqual(started, ["active"]);
  activeGate.resolve();
  await active.promise;
  await nextTurn();
  assert.deepEqual(started, ["active", "click"]);
  manualGate.resolve();
  await manual.promise;
  await nextTurn();
  assert.deepEqual(started, ["active", "click", "poll"]);
  automaticGate.resolve();
  assert.deepEqual(await Promise.all([automatic.promise, sameKey.promise]), ["poll", "poll"]);
  assert.deepEqual(started, ["active", "click", "poll"]);
});

test("a manual same-key read follows an already running automatic poll", async () => {
  const scheduler = createRendererQueryScheduler({ maxConcurrentReads: 2 });
  const blockerGate = deferred(), pollGate = deferred();
  let pollCalls = 0;
  const blocker = scheduler.schedule("blocker", async () => { await blockerGate.promise; return "blocker"; });
  const poll = scheduler.schedule("shared", async () => {
    pollCalls++;
    await pollGate.promise;
    return "old snapshot";
  }, "automatic");
  await nextTurn();
  const refresh = scheduler.schedule("shared", async () => {
    pollCalls++;
    return "fresh snapshot";
  }, "interactive");
  assert.equal(scheduler.snapshot().queued, 1);
  assert.equal(pollCalls, 1);
  pollGate.resolve();
  assert.equal(await poll.promise, "old snapshot");
  assert.equal(await refresh.promise, "fresh snapshot");
  assert.equal(pollCalls, 2);
  blockerGate.resolve();
  await blocker.promise;
});

test("cancel removes an unused queued query and the pending queue stays bounded", async () => {
  const scheduler = createRendererQueryScheduler({ maxConcurrentReads: 1, maxPendingReads: 1 });
  const gate = deferred();
  const active = scheduler.schedule("active", async () => { await gate.promise; return "active"; });
  const cancelled = scheduler.schedule("cancelled", async () => assert.fail("cancelled query must not run"));
  const cancelError = assert.rejects(cancelled.promise, error => error.code === "RENDERER_QUERY_CANCELLED");
  cancelled.cancel();
  await cancelError;
  assert.equal(scheduler.snapshot().queued, 0);
  const queued = scheduler.schedule("queued", async () => "queued");
  assert.equal(queued.isRunning(), false);
  const overflow = scheduler.schedule("overflow", async () => "overflow");
  await assert.rejects(overflow.promise, error => error.code === "RENDERER_QUERY_QUEUE_FULL");
  gate.resolve();
  assert.equal(await active.promise, "active");
  await nextTurn();
  assert.equal(queued.isRunning(), true);
  assert.equal(await queued.promise, "queued");
});

test("hidden pages cancel queued automatic reads without changing read RPC classification", async () => {
  const listeners = new Map();
  const originalDocument = globalThis.document;
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: (name, listener) => listeners.set(name, listener),
  };
  try {
    const scheduler = createRendererQueryScheduler({ maxConcurrentReads: 1 });
    const gate = deferred();
    const active = scheduler.schedule("interactive", async () => { await gate.promise; return "done"; });
    const automatic = scheduler.schedule("poll", async () => assert.fail("hidden refresh must not run"), "automatic");
    await nextTurn();
    globalThis.document.visibilityState = "hidden";
    listeners.get("visibilitychange")();
    await assert.rejects(automatic.promise, error => error.code === "RENDERER_QUERY_CANCELLED");
    assert.equal(scheduler.snapshot().queued, 0);
    assert.equal(scheduler.telemetrySnapshot().automaticSkipped, 1);
    gate.resolve();
    assert.equal(await active.promise, "done");
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
  assert.equal(isRendererReadMethod("planCenter.dashboard"), true);
  assert.equal(isRendererReadMethod("lyrics.preview"), true);
  assert.equal(isRendererReadMethod("run.forWork"), true);
  assert.equal(isRendererReadMethod("planCenter.run"), false);
  assert.equal(isRendererReadMethod("work.version"), false);
  assert.equal(rendererQueryRpcKey("production", "fanqieCatalog.status", { accountId: "a" }),
    'rpc:production:fanqieCatalog.status:{"accountId":"a"}');
});

test("scheduler telemetry reports automatic poll queue depth and completions without query keys", async () => {
  const scheduler = createRendererQueryScheduler({ maxConcurrentReads: 1 });
  const gate = deferred();
  const active = scheduler.schedule("private-interactive-key", async () => { await gate.promise; return "active"; });
  const poll = scheduler.schedule("private-automatic-key", async () => "poll", "automatic");
  const sample = scheduler.telemetrySnapshot();
  assert.deepEqual(sample, {
    running: 1,
    queued: 1,
    automaticQueued: 1,
    automaticCompleted: 0,
    automaticSkipped: 0,
  });
  gate.resolve();
  assert.equal(await active.promise, "active");
  assert.equal(await poll.promise, "poll");
  await nextTurn();
  assert.deepEqual(scheduler.telemetrySnapshot(), {
    running: 0,
    queued: 0,
    automaticQueued: 0,
    automaticCompleted: 1,
    automaticSkipped: 0,
  });
});
