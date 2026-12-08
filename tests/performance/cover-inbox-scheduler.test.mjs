import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire, Module } from "node:module";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

test("Core plan controls and task reads return while cover discovery is waiting on the filesystem", { timeout: 12_000 }, async t => {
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
  const requireCore = createRequire(import.meta.url);
  const previousNodePath = process.env.NODE_PATH;
  process.env.NODE_PATH = path.join(project, "node_modules");
  Module._initPaths();
  let artistId;
  try {
    const { Studio } = requireCore(core);
    const seed = new Studio(root, "production");
    try {
      artistId = seed.all("artists")[0].id;
      const workId = randomUUID(), requestId = randomUUID(), id = `cover-inbox:${requestId}`;
      const directory = path.join(seed.root, "cover-inbox", workId, requestId);
      fs.mkdirSync(directory, { recursive: true });
      seed.save("settings", { id, value: { workId, requestId, directory, state: "waiting",
        createdAt: seed.now().toISOString(), expectedNames: ["cover.png"] } });
    } finally { seed.close(); }
  } finally {
    if (previousNodePath === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = previousNodePath;
    Module._initPaths();
  }

  worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const fsp = require("node:fs/promises");
    const release = Promise.withResolvers();
    const isCoverPath = input => typeof input === "string" && input.includes("cover-inbox");
    let paused = false;
    for (const name of ["lstat", "stat", "opendir", "readdir", "access"]) {
      const original = fsp[name];
      fsp[name] = async (...args) => {
        if (isCoverPath(args[0])) {
          if (!paused) { paused = true; parentPort.postMessage({ coverWaiting: true }); }
          await release.promise;
        }
        return original(...args);
      };
    }
    parentPort.on("message", cmd => { if (cmd.releaseCover) release.resolve(); });
    process.argv[2] = workerData.root;
    process.argv[3] = "production";
    process.parentPort = {
      on: (event, listener) => parentPort.on(event, data => { if (!data.releaseCover) listener({ data }); }),
      postMessage: data => parentPort.postMessage(data),
    };
    require(workerData.core);
  `, { eval: true, execArgv: ["--require", path.join(project, "tests/fixtures/offline-only.cjs")],
    workerData: { root, core }, env: { ...process.env, NODE_PATH: path.join(project, "node_modules") } });
  const ready = Promise.withResolvers(), waiting = Promise.withResolvers(), finished = Promise.withResolvers();
  const pending = new Map();
  worker.on("error", error => {
    ready.reject(error);
    for (const reply of pending.values()) reply.reject(error);
  });
  worker.on("message", message => {
    if (message.ready) ready.resolve();
    if (message.coverWaiting) waiting.resolve(true);
    if (message.event?.name === "coverInbox.scan.background") finished.resolve(message.event);
    const reply = pending.get(message.id);
    if (reply) { pending.delete(message.id); reply.resolve(message.result); }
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
  assert.equal(await Promise.race([waiting.promise, delay(4_000, false, { ref: false })]), true, "asynchronous cover scan did not reach the filesystem probe");
  const id = randomUUID();
  const started = performance.now();
  let closing;
  try {
    const controls = Promise.all([
      call("planCenter.save", { expectedRevision: null, plan: { id, title: "Plan during cover scan", artistId,
        enabled: false, schedule: { kind: "daily", localTime: "09:00" }, material: { source: "manual" },
        outputs: { lyrics: true, music: true, cover: false }, text: {}, music: { route: "manual" },
        authorization: { text: false, music: false, publish: false } } }),
      call("publicationTasks.page", { page: 1, pageSize: 50, query: "" }),
    ]);
    const result = await Promise.race([controls, delay(1_000, null, { ref: false })]);
    assert.ok(result, "plan save or task list was blocked by cover I/O");
    assert.equal(result[0].id, id);
    t.diagnostic(`Plan save and task list returned in ${(performance.now() - started).toFixed(1)}ms while cover I/O was held`);
    closing = call("internal.close");
    assert.equal(await Promise.race([closing.then(() => "closed"), delay(25, "waiting for cleanup")]), "waiting for cleanup");
  } finally { worker.postMessage({ releaseCover: true }); }
  assert.equal(await closing, true);
  assert.ok(await Promise.race([finished.promise, delay(2_000, null, { ref: false })]));
});
