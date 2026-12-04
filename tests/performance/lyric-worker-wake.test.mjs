import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { Worker } from "node:worker_threads";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const project = path.resolve(import.meta.dirname, "../..");

function newTextFixture() {
  const profileId = randomUUID(), modelId = "fixture-text";
  const profile = { id: "api-profile:" + profileId, revision: 1, label: "Synthetic text", kind: "text",
    providerId: "deepseek", modelId, executionEnabled: false, textPricing: { currency: "USD", modelId,
      inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 100,
      source: "fixture", version: "fixture", responseModelIds: [modelId] } };
  const input = () => ({ id: randomUUID(), mode: "inspiration", inspiration: "Synthetic lyric latency fixture",
    artistId: null, maxRewrites: 0, consent: true, profileId, profileRevision: 1 });
  return { profile, profileId, input };
}

test("Core notifies the lyric worker after committing a ready job", { timeout: 15_000 }, async t => {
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

  const ready = Promise.withResolvers(), pending = new Map();
  let wake = Promise.withResolvers();
  worker.on("error", error => {
    ready.reject(error);
    for (const reply of pending.values()) reply.reject(error);
  });
  let notifications = 0;
  worker.on("message", message => {
    if (message.ready) ready.resolve();
    if (message.kind === "lyric-work-ready") {
      notifications++;
      wake.resolve({ message, at: performance.now() });
    }
    pending.get(message.id)?.resolve(message.result);
    pending.delete(message.id);
  });
  const call = async (method, input = {}) => {
    const id = randomUUID();
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    worker.postMessage({ id, method, input });
    const result = await reply.promise;
    assert.equal(result.ok, true, result.error?.code);
    return result.value;
  };

  await ready.promise;
  const fixture = newTextFixture();
  const accountId = randomUUID(), artistId = randomUUID(), musicProfileId = randomUUID();
  const artist = { id: artistId, name: "Fixture artist", accountId, accountLocalArtist: true, revision: 1,
    defaults: { voice: "female", genre: "民谣", duration: 165 },
    profile: { singer: "Fixture singer", lyricist: "Fixture writer", composer: "Fixture composer", gender: "female", contractMode: "exclusive" } };
  const db = new Database(path.join(root, "production", "library.sqlite"));
  try {
    const save = (table, row) => db.prepare(`INSERT INTO ${table}(id,data) VALUES (?,?)`).run(row.id, JSON.stringify(row));
    save("settings", fixture.profile);
    save("settings", { id: "api-profile:" + musicProfileId, label: "Synthetic music", kind: "music",
      providerId: "yourmusic", modelId: "chirp-v6", executionEnabled: false, revision: 1 });
    save("accounts", { id: accountId, name: "Fixture music account", provider: "yourmusic" });
    save("artists", artist);
    save("accountLocalArtists", artist);
  } finally {
    db.close();
  }
  const input = fixture.input();
  const started = performance.now();
  await call("lyricWriting.start", input);
  const notification = await Promise.race([wake.promise, delay(1_000, null, { ref: false })]);
  assert.ok(notification, "Core left the new lyric job waiting for Main's periodic poll");
  assert.deepEqual(notification.message, { kind: "lyric-work-ready" });
  assert.deepEqual((await call("internal.lyricWriting.list")).map(job => job.id), [input.id]);
  const claim = await call("internal.lyricWriting.claim", { id: input.id });
  assert.equal(claim.request.phase, "generate");
  const claimedMs = performance.now() - started;
  assert.ok(claimedMs < 1_500, "a notified consumer must be able to claim the durable job before the old poll interval");
  await call("lyricWriting.start", input);
  await call("snapshot");
  assert.equal(notifications, 1, "an idempotent start must reuse the committed job");
  t.diagnostic(`Core notification ${(notification.at - started).toFixed(1)}ms, Core claim ${claimedMs.toFixed(1)}ms from lyric job creation request`);

  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  await call("internal.downloadArchive.configureDirectory", { root: downloads, expectedRevision: 0 });
  await call("generationConfig.save", { role: "text", profileId: fixture.profileId, expectedRevision: 0 });
  await call("generationConfig.save", { role: "music", profileId: musicProfileId, expectedRevision: 1 });
  const savePlan = title => call("planCenter.save", { expectedRevision: null, plan: {
    id: randomUUID(), title, artistId, count: 1, enabled: false,
    schedule: { kind: "daily", localTime: "09:00" }, material: { source: "workflow" },
    outputs: { lyrics: true, music: true, cover: false },
    workflow: { accountId, graph: { nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }] },
      mode: "musician", inspiration: "", maxRewrites: 0 },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } },
    text: {}, music: { route: "pule" }, authorization: { text: false, music: false, publish: false },
  } });
  const plan = await savePlan("Fixture task first plan");
  const queued = await savePlan("Fixture task next plan");
  const task = await call("publicationTasks.save", { expectedRevision: null, task: {
    id: randomUUID(), title: "Fixture job wake task", execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds: [plan.id, queued.id] }],
  } });
  const claimPlanLyric = async (from, label) => {
    const planNotification = await Promise.race([wake.promise, delay(2_900, null, { ref: false })]);
    assert.ok(planNotification, `${label} should make lyric work ready`);
    const jobs = await call("internal.lyricWriting.list");
    assert.equal(jobs.length, 1);
    assert.notEqual(jobs[0].id, input.id);
    assert.equal((await call("internal.lyricWriting.claim", { id: jobs[0].id })).request.phase, "generate");
    const duration = performance.now() - from;
    assert.ok(duration < 3_000, `${label} took ${duration.toFixed(1)}ms to reach the Core claim`);
    return duration;
  };
  wake = Promise.withResolvers();
  const taskStarted = performance.now();
  const run = await call("publicationTasks.start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  assert.equal(run.linked[0]?.planId, plan.id, run.detail);
  const planClaimMs = await claimPlanLyric(taskStarted, "First task plan");

  wake = Promise.withResolvers();
  // Settle the synthetic first plan at the same persistence boundary the scheduler reads.
  const fixtureDb = new Database(path.join(root, "production", "library.sqlite"));
  try {
    assert.equal(fixtureDb.prepare("UPDATE settings SET data=json_set(data, '$.value.state', 'completed', '$.value.updatedAt', ?) WHERE id=?")
      .run(new Date().toISOString(), "plan-center:run:" + run.linked[0].id).changes, 1);
  } finally { fixtureDb.close(); }
  const nextClaimMs = await claimPlanLyric(performance.now(), "Next task plan");
  const [current] = await call("publicationTasks.history", { id: task.id });
  assert.deepEqual(current.linked.map(link => link.planId), [plan.id, queued.id]);
  t.diagnostic(`First task plan to lyric Core claim ${planClaimMs.toFixed(1)}ms, completion to next claim ${nextClaimMs.toFixed(1)}ms without provider transport`);
});

test("lyric readiness coalesces committed jobs and ignores rollback or stop before notification", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const { outputFiles } = buildSync({ stdin: { resolveDir: project, contents: "export { Studio } from './src/core/studio';" },
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
  const mod = { exports: {} };
  compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(mod, mod.exports, require, project);
  let notifications = 0;
  const studio = new mod.exports.Studio(root, "production", { onLyricWorkReady: () => { notifications++; } });
  t.after(async () => {
    await studio.close();
    removePerformanceFixture(root, prefix);
  });
  const fixture = newTextFixture();
  studio.repo.save("settings", fixture.profile);
  const service = studio.lyricWritingService();
  assert.throws(() => studio.repo.transaction(() => {
    service.start(fixture.input());
    throw Error("synthetic rollback");
  }), /synthetic rollback/u);
  await nextTurn();
  assert.equal(notifications, 0);
  assert.deepEqual(service.ready(), []);

  const first = fixture.input(), second = fixture.input();
  studio.repo.transaction(() => {
    service.start(first);
    service.start(second);
  });
  await nextTurn();
  assert.equal(notifications, 1);
  assert.deepEqual(service.ready().map(job => job.id), [first.id, second.id]);

  const stopped = service.start(fixture.input());
  service.stop(stopped.id);
  await nextTurn();
  assert.equal(notifications, 1);
});
