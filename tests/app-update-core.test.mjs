import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../scripts/performance/fixture-location.mjs";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const project = path.resolve(import.meta.dirname, "..");

test("Core reserves an idle restart and resumes scheduling when the reservation is released", { timeout: 20_000 }, async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const bundle = path.join(root, "core.cjs");
  let worker;
  t.after(async () => {
    await worker?.terminate();
    removePerformanceFixture(root, prefix);
  });
  buildSync({ absWorkingDir: project, stdin: { resolveDir: project, contents: [
    "const { Studio } = require('./src/core/studio.ts');",
    "const tick = Studio.prototype.tick;",
    "Studio.prototype.tick = function (...args) {",
    "  process.parentPort.postMessage({ tickStarted: true });",
    "  return tick.apply(this, args);",
    "};",
    "require('./src/core/index.ts');",
  ].join("\n") }, outfile: bundle, bundle: true, platform: "node", format: "cjs", packages: "external" });

  worker = new Worker([
    "const { parentPort, workerData } = require('node:worker_threads');",
    "process.argv[2] = workerData.root;",
    "process.argv[3] = 'simulation';",
    "process.parentPort = {",
    "  on: (event, listener) => parentPort.on(event, data => listener({ data })),",
    "  postMessage: data => parentPort.postMessage(data),",
    "};",
    "require(workerData.bundle);",
  ].join("\n"), { eval: true, execArgv: ["--require", path.join(project, "tests/fixtures/offline-only.cjs")],
    workerData: { root, bundle }, env: { ...process.env, NODE_PATH: path.join(project, "node_modules") } });

  const started = Promise.withResolvers(), replies = new Map();
  let ticks = 0;
  worker.on("error", error => {
    started.reject(error);
    for (const reply of replies.values()) reply.reject(error);
  });
  worker.on("message", message => {
    if (message.ready) started.resolve();
    if (message.tickStarted) ticks++;
    replies.get(message.id)?.resolve(message.result);
    replies.delete(message.id);
  });
  const call = method => {
    const id = randomUUID(), reply = Promise.withResolvers();
    replies.set(id, reply);
    worker.postMessage({ id, method, input: {} });
    return reply.promise;
  };

  await started.promise;
  const db = new Database(path.join(root, "simulation", "library.sqlite"));
  try {
    const dispatching = { id: randomUUID(), state: "dispatching", createdAt: new Date().toISOString() };
    db.prepare("INSERT INTO lyricJobs(id,data) VALUES (?,?)").run(dispatching.id, JSON.stringify(dispatching));
    assert.deepEqual(await call("internal.update.prepare"), { ok: true, value: false });
    assert.equal((await call("snapshot.revision")).ok, true);
    db.prepare("DELETE FROM lyricJobs WHERE id=?").run(dispatching.id);
    const activeRecords = [
      { id: "plan-center:run:" + randomUUID(), value: { state: "waiting" } },
      { id: "publication-task:run:" + randomUUID(), value: { state: "running" } },
    ];
    for (const record of activeRecords) {
      db.prepare("INSERT INTO settings(id,data) VALUES (?,?)").run(record.id, JSON.stringify(record));
      assert.deepEqual(await call("internal.update.prepare"), { ok: true, value: false });
      db.prepare("DELETE FROM settings WHERE id=?").run(record.id);
    }
  } finally {
    db.close();
  }
  assert.deepEqual(await call("internal.update.prepare"), { ok: true, value: true });
  const pausedAt = ticks;
  await delay(1_250);
  assert.equal(ticks, pausedAt);
  assert.equal((await call("snapshot.revision")).error?.code, "WORKSPACE_CHANGED");
  assert.deepEqual(await call("internal.update.resume"), { ok: true, value: true });
  for (let i = 0; i < 25 && ticks === pausedAt; i++) await delay(80);
  assert.ok(ticks > pausedAt);
  assert.equal((await call("snapshot.revision")).ok, true);
  assert.deepEqual(await call("internal.update.prepare"), { ok: true, value: true });
  assert.deepEqual(await call("internal.close"), { ok: true, value: true });
});
