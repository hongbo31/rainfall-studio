import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire, Module } from "node:module";
import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const project = path.resolve(import.meta.dirname, "../..");
const prefix = "rainfall-core-perf-fixture-";

for (const control of ["pause", "close"]) test(`Core inbox receipt I/O releases the writer on ${control}`, { timeout: 15_000 }, async t => {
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
  const prevNodePath = process.env.NODE_PATH;
  process.env.NODE_PATH = path.join(project, "node_modules");
  Module._initPaths();
  const batchId = `fixture-${randomUUID()}`;
  let artistId, receiptFile;
  try {
    const { Studio } = requireCore(core);
    const seed = new Studio(root, "production");
    try {
      artistId = seed.all("artists")[0].id;
      const workspaceId = randomUUID(), channelId = randomUUID(), id = randomUUID();
      seed.save("settings", { id: "inbox-channel", enabled: true, revision: 1,
        channel: { id: channelId, workspaceId, workspaceRef: "isolated-workbench", artistRefs: { fixture: artistId }, seriesRefs: {} } });
      seed.save("inboxReceipts", { id, receiptKey: id, channelId, receipt: {
        batchId, receiptVersion: 1, workspaceId, importedAt: "2026-12-08T00:00:00Z", status: "imported", packageHash: "a".repeat(64), items: [],
      } });
      receiptFile = path.join(seed.inboxController().root, "receipts", `${batchId}.json`);
    } finally { seed.close(); }
  } finally {
    if (prevNodePath === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = prevNodePath;
    Module._initPaths();
  }

  worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const fsp = require("node:fs/promises");
    const release = Promise.withResolvers();
    let paused = false;
    for (const name of ["lstat", "stat", "readFile", "open", "access"]) {
      const original = fsp[name];
      fsp[name] = async (...args) => {
        if (typeof args[0] === "string" && args[0].endsWith(workerData.filename)) {
          if (!paused) { paused = true; parentPort.postMessage({ receiptWaiting: true }); }
          await release.promise;
        }
        return original(...args);
      };
    }
    parentPort.on("message", cmd => { if (cmd.releaseReceipt) release.resolve(); });
    process.argv[2] = workerData.root;
    process.argv[3] = "production";
    process.parentPort = {
      on: (event, listener) => parentPort.on(event, data => { if (!data.releaseReceipt) listener({ data }); }),
      postMessage: data => parentPort.postMessage(data),
    };
    require(workerData.core);
  `, { eval: true, execArgv: ["--require", path.join(project, "tests/fixtures/offline-only.cjs")],
    workerData: { root, core, filename: `${batchId}.json` }, env: { ...process.env, NODE_PATH: path.join(project, "node_modules") } });
  const ready = Promise.withResolvers(), waiting = Promise.withResolvers(), finished = Promise.withResolvers();
  const pending = new Map();
  worker.on("error", error => {
    ready.reject(error);
    for (const reply of pending.values()) reply.reject(error);
  });
  worker.on("message", message => {
    if (message.ready) ready.resolve();
    if (message.receiptWaiting) waiting.resolve(true);
    if (message.event?.name === "inbox.scan.background") finished.resolve(message.event);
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
  assert.equal(await Promise.race([waiting.promise, delay(4_000, false, { ref: false })]), true, "inbox receiver did not reach asynchronous receipt repair");
  const id = randomUUID();
  const started = performance.now();
  try {
    const responses = await Promise.race([Promise.all([
      call("planCenter.save", { expectedRevision: null, plan: { id, title: "Plan during inbox scan", artistId,
        enabled: false, schedule: { kind: "daily", localTime: "09:00" }, material: { source: "manual" },
        outputs: { lyrics: true, music: true, cover: false }, text: {}, music: { route: "manual" },
        authorization: { text: false, music: false, publish: false } } }),
      call("publicationTasks.page", { page: 1, pageSize: 50, query: "" }),
      call("inbox.getReceipt", { batchId }),
    ]), delay(1_000, null, { ref: false })]);
    assert.ok(responses, "inbox filesystem work blocked plan save, task read, or receipt lookup");
    assert.equal(responses[0].id, id);
    assert.equal(responses[2].batchId, batchId);
    t.diagnostic(`Plan save, task list and receipt lookup returned in ${(performance.now() - started).toFixed(1)}ms during held inbox I/O`);
    if (control === "pause") {
      const paused = await Promise.race([call("inbox.pause"), delay(1_000, null, { ref: false })]);
      assert.equal(paused?.active, false, "pause waited for filesystem work or failed");
      await delay(20); // Ensure the held scan emits a sampled diagnostic after release.
    } else {
      const closing = call("internal.close");
      // Release I/O after Core cancels the scanner. Its final checkpoint needs the writer.
      await delay(35);
      worker.postMessage({ releaseReceipt: true });
      assert.equal(await Promise.race([closing, delay(850, false, { ref: false })]), true,
        "shutdown held the writer while waiting for the scanner");
    }
  } finally { worker.postMessage({ releaseReceipt: true }); }
  assert.ok(await Promise.race([finished.promise, delay(2_000, null, { ref: false })]));
  assert.equal(fs.existsSync(receiptFile), false, `cancelled scan wrote a receipt after ${control}`);
});
