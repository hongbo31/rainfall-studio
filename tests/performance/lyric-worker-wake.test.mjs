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
const nowMs = () => performance.timeOrigin + performance.now();
const audioPressure = process.env.RAINFALL_TASK_AUDIO_PRESSURE ?? "baseline";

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

test("Core wakes the Main lyric broker and starts both eight-plan tasks in sequence", { timeout: 300_000 }, async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const core = path.join(root, "core", "core.cjs");
  let worker, broker, poll, pressurePoll, pressureRead;
  const responses = new Map();
  t.after(async () => {
    clearInterval(poll);
    clearInterval(pressurePoll);
    broker?.stop();
    for (const pending of responses.values()) pending.resolve();
    await worker?.terminate();
    removePerformanceFixture(root, prefix);
  });
  assert.ok(["baseline", "wav", "cleanup", "both"].includes(audioPressure));
  const importing = ["wav", "both"].includes(audioPressure);
  const cleaning = ["cleanup", "both"].includes(audioPressure);
  let ffprobe;
  if (importing) {
    const executable = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
    const source = path.resolve(process.env.RAINFALL_MEDIA_TOOLS ?? path.join(project, "tools", "media"), executable);
    assert.ok(fs.existsSync(source), "set RAINFALL_MEDIA_TOOLS to the verified media tools directory");
    const mediaDir = path.join(root, "tools", "media");
    fs.mkdirSync(mediaDir, { recursive: true });
    ffprobe = path.join(mediaDir, executable);
    fs.copyFileSync(source, ffprobe);
  }
  buildSync({ stdin: { resolveDir: project, contents: `
    const { Repository } = require("./src/core/database");
    const { Studio } = require("./src/core/studio");
    const { createTaskIoPressure } = require("./tests/fixtures/task-io-pressure.mjs");
    const center = Studio.prototype.planCenterService;
    Studio.prototype.planCenterService = function (...args) {
      globalThis.fixtureStudio = this;
      return center.apply(this, args);
    };
    globalThis.createFixtureAudio = options => createTaskIoPressure(globalThis.fixtureStudio, options);
    const watch = Repository.prototype.watchPublicationTaskPlanOutcomes;
    Repository.prototype.watchPublicationTaskPlanOutcomes = function (notify) {
      globalThis.fixtureRepository = this;
      return watch.call(this, notify);
    };
    require("./src/core/index");
  ` }, outfile: core,
    bundle: true, platform: "node", format: "cjs", packages: "external" });

  worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    process.argv[2] = workerData.root;
    process.argv[3] = "production";
    process.parentPort = {
      on: (event, listener) => parentPort.on(event, async data => {
        const { settle, owner, fixtureAudio } = data;
        if (!settle && !owner && !fixtureAudio) return listener({ data });
        const repo = globalThis.fixtureRepository;
        try {
          let value;
          if (fixtureAudio) {
            if (fixtureAudio.action === "create") {
              globalThis.fixtureAudio = globalThis.createFixtureAudio(fixtureAudio.options);
              value = await globalThis.fixtureAudio.seed();
            } else if (fixtureAudio.action === "seedExpired") {
              value = await globalThis.fixtureAudio.seedExpired();
            } else if (fixtureAudio.action === "importInput") {
              value = globalThis.fixtureAudio.importInput(fixtureAudio.index);
            } else {
              value = await globalThis.fixtureAudio.verify(fixtureAudio.cleanup, fixtureAudio.imported);
            }
          } else if (settle) {
            repo.transaction(() => {
              for (const run of Array.isArray(settle) ? settle : [settle]) {
                const row = repo.get("settings", "plan-center:run:" + run.runId);
                repo.save("settings", {
                  ...row, value: { ...row.value, state: run.state, reason: "SYNTHETIC_TERMINAL_OUTCOME" },
                });
              }
            });
            value = performance.timeOrigin + performance.now();
          } else {
            const job = repo.get("lyricJobs", owner);
            const attempt = repo.get("settings", "plan-center:stage:" + job.planAttemptId).value;
            const run = repo.get("settings", "plan-center:run:" + attempt.runId).value;
            value = { runId: run.id, planId: run.planId };
          }
          parentPort.postMessage({ id: data.id, result: { ok: true, value } });
          // The predecessor transaction is durable. Submit pressure RPCs in this
          // same event-loop turn so a ready scheduler cannot run before the test
          // loads the writer lane.
          for (const request of data.pressure ?? []) listener({ data: request });
        } catch (error) {
          parentPort.postMessage({ id: data.id, result: { ok: false, error: { code: error.message } } });
        }
      }),
      postMessage: data => parentPort.postMessage(data.event?.kind === "core-plan-work" ||
        data.event?.kind === "core-request" && data.event.traceId
        ? { ...data, observedAt: performance.timeOrigin + performance.now() }
        : data),
    };
    require(workerData.core);
  `, { eval: true, execArgv: ["--require", path.join(project, "tests/fixtures",
      ffprobe ? "offline-with-media-probe.cjs" : "offline-only.cjs")],
    workerData: { root, core }, env: { ...process.env, RAINFALL_TEST_ALLOWED_FFPROBE: ffprobe ?? "",
      RAINFALL_TEST_MEDIA_PROBE_ROOT: root, NODE_PATH: path.join(project, "node_modules") } });

  const ready = Promise.withResolvers(), pending = new Map();
  const corePhases = new Map();
  const ioPhases = new Map();
  let wake = Promise.withResolvers();
  worker.on("error", error => {
    ready.reject(error);
    for (const reply of pending.values()) reply.reject(error);
  });
  let notifications = 0;
  worker.on("message", message => {
    if (message.ready) ready.resolve();
    if (message.event?.kind === "core-plan-work")
      corePhases.set(message.event.traceId + "/" + message.event.name, message.observedAt);
    if (message.event?.kind === "core-request" && message.event.traceId)
      ioPhases.get(message.event.traceId)?.resolve({ ...message.event, observedAt: message.observedAt });
    if (message.kind === "lyric-work-ready") {
      notifications++;
      wake.resolve({ message, at: performance.now() });
      broker?.wake();
    }
    pending.get(message.id)?.resolve(message.result);
    pending.delete(message.id);
  });
  const prepareExchange = data => {
    const id = randomUUID();
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    return { request: { id, ...data }, reply: reply.promise };
  };
  const exchange = data => {
    const { request, reply } = prepareExchange(data);
    worker.postMessage(request);
    return reply;
  };
  const checkedReply = async reply => {
    const result = await reply;
    assert.equal(result.ok, true, result.error?.code);
    return result.value;
  };
  const valueOf = data => checkedReply(exchange(data));
  const call = (method, input = {}) => valueOf({ method, input });
  const audioFixture = (action, args) => valueOf({ fixtureAudio: { action, ...args } });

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
  await valueOf({ settle: { runId: current.linked[1].id, state: "completed" } });

  const historyCount = 10_000;
  const historyDb = new Database(path.join(root, "production", "library.sqlite"));
  try {
    const sample = JSON.parse(historyDb.prepare("SELECT data FROM settings WHERE id=?")
      .get("plan-center:run:" + current.linked[1].id).data).value;
    const insert = historyDb.prepare("INSERT INTO settings(id, data) VALUES (?, ?)");
    historyDb.transaction(() => {
      for (let index = 0; index < historyCount; index++) {
        const id = randomUUID();
        const key = "plan-center:run:" + id;
        insert.run(key, JSON.stringify({ id: key, value: { ...sample, id, requestId: id, state: "completed" } }));
      }
    })();
  } finally {
    historyDb.close();
  }

  const outcomes = ["completed", "failed", "stopped", "blocked", "completed", "failed", "stopped", "completed"];
  const fixtures = [];
  for (const name of ["Task A", "Task B"]) {
    const plans = [];
    for (let index = 0; index < outcomes.length; index++) plans.push(await savePlan(`${name} plan ${index + 1}`));
    const task = await call("publicationTasks.save", { expectedRevision: null, task: {
      id: randomUUID(), title: name, execution: { kind: "manual" }, consent: true,
      steps: [{ kind: "plans", planIds: plans.map(plan => plan.id) }],
    } });
    fixtures.push({ name, plans, task });
  }
  const workStarts = new Map(fixtures.flatMap(({ plans }) => plans.map(plan => [plan.id, Promise.withResolvers()])));
  const builtBroker = { exports: {} };
  const { outputFiles } = buildSync({ stdin: { resolveDir: project, contents: `
    export { createProviderTextBroker } from "./src/main/provider-text";
    export { ProviderTextAdapter } from "./src/core/workflow/provider-text";
  ` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
  compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
    builtBroker, builtBroker.exports, require, project);
  const { createProviderTextBroker, ProviderTextAdapter } = builtBroker.exports;
  const claims = new Map();
  const errors = [];
  broker = createProviderTextBroker({
    queue: "lyricWriting", available: () => true, generation: () => 1, recordTiming() {},
    rpc: async (method, args) => {
      const result = await exchange({ method, input: args });
      if (method === "internal.lyricWriting.claim" && result.ok) claims.set(args.id, nowMs());
      return result;
    },
    credentials: {
      apiCredentialStatus: async () => ({ configured: true }),
      withProviderTextAdapter: async (_, execute) => execute({
        invoke(request, ...callbacks) {
          const enteredAt = nowMs();
          const adapter = new ProviderTextAdapter({ credential: async () => "offline-fixture", request: async transport => {
            await transport.assertDispatch();
            transport.onDispatch();
            const sentAt = nowMs();
            const response = Promise.withResolvers();
            responses.set(request.jobId, response);
            try {
              const owner = await valueOf({ owner: request.jobId });
              workStarts.get(owner.planId).resolve({ ...owner, jobId: request.jobId, claimedAt: claims.get(request.jobId), enteredAt, sentAt });
              await response.promise;
            } catch (error) {
              errors.push(error);
              throw error;
            } finally {
              responses.delete(request.jobId);
            }
            return { status: 402, body: { error: { code: "insufficient_quota" } } };
          } });
          return adapter.invoke(request, ...callbacks);
        },
      }),
    },
  });
  poll = setInterval(() => { void broker.pump().catch(error => errors.push(error)); }, 2_000);
  const pressureMs = [];
  const readPressure = async () => {
    const startedAt = nowMs();
    try {
      await Promise.all([
        call("internal.planFanqieDirectory.list"),
        ...fixtures.map(({ task }) => call("publicationTasks.progress", { id: task.id })),
      ]);
      pressureMs.push(nowMs() - startedAt);
    } catch (error) {
      errors.push(error);
    } finally {
      pressureRead = undefined;
    }
  };
  const expiredCount = Number(process.env.RAINFALL_TASK_EXPIRED_COUNT ?? 250);
  const wavMiB = Number(process.env.RAINFALL_TASK_WAV_MIB ?? 32);
  if (importing || cleaning) await audioFixture("create", {
    options: { count: cleaning ? expiredCount : 0, importCount: importing ? outcomes.length - 1 : 0, mib: wavMiB },
  });
  pressurePoll = setInterval(() => { pressureRead ??= readPressure(); }, 100);
  const waitForWork = async (plan, label) => {
    const sample = await Promise.race([workStarts.get(plan.id).promise, delay(60_000, null, { ref: false })]);
    assert.ok(sample, `${label} did not reach the synthetic transport: ${errors.map(error => error.message).join(", ")}`);
    return sample;
  };
  const firstSamples = await Promise.all(fixtures.map(async ({ name, task, plans }) => {
    const receivedAt = nowMs();
    const run = await call("publicationTasks.start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
    assert.equal(run.linked[0]?.planId, plans[0].id, run.detail);
    const sample = await waitForWork(plans[0], name + " first plan");
    const localStartMs = corePhases.get(sample.runId + "/lyric.local-start") - receivedAt;
    assert.ok(localStartMs >= 0 && localStartMs <= sample.claimedAt - receivedAt);
    t.diagnostic(`${name} first plan: local work ${localStartMs.toFixed(1)}ms; Core claim ${(sample.claimedAt - receivedAt).toFixed(1)}ms; broker entry ${(sample.enteredAt - receivedAt).toFixed(1)}ms; synthetic send ${(sample.sentAt - receivedAt).toFixed(1)}ms`);
    return sample;
  }));
  assert.equal(responses.size, 2, "both tasks must send before either task settles a plan");
  const measurements = [];
  let previous = firstSamples;
  for (const [index, state] of outcomes.entries()) {
    const final = index === outcomes.length - 1;
    const importInput = importing && !final ? await audioFixture("importInput", { index }) : undefined;
    if (cleaning && !final) await audioFixture("seedExpired");
    // Inject the predecessor terminal results, then submit both real background RPCs
    // without awaiting either between commit and the scheduler's next scan.
    const launch = (method, input = {}) => {
      const traceId = randomUUID();
      const phase = Promise.withResolvers();
      ioPhases.set(traceId, phase);
      const timing = { phase: phase.promise, finishedAt: undefined };
      const { request, reply } = prepareExchange({ method, input, traceId });
      const result = checkedReply(reply).finally(() => { timing.finishedAt = nowMs(); });
      return { request, timing, result };
    };
    const cleaned = cleaning && !final ? launch("internal.localAudio.retention") : undefined;
    const imported = importInput ? launch("internal.productionFlow.importAudio", importInput) : undefined;
    const workers = Promise.allSettled([imported?.result, cleaned?.result]);
    const committedAt = await valueOf({ settle: previous.map(({ runId }) => ({ runId, state })),
      pressure: [cleaned?.request, imported?.request].filter(Boolean) });
    previous.forEach(({ jobId }) => responses.get(jobId).resolve());
    if (final) break;
    const firstWaveMeasurement = measurements.length;
    previous = await Promise.all(fixtures.map(async ({ name, plans }) => {
      const next = await waitForWork(plans[index + 1], `${name} plan ${index + 2}`);
      const claimMs = next.claimedAt - committedAt;
      const entryMs = next.enteredAt - committedAt;
      const sendMs = next.sentAt - committedAt;
      const linkMs = corePhases.get(next.runId + "/task.plan-linked") - committedAt;
      const localStartMs = corePhases.get(next.runId + "/lyric.local-start") - committedAt;
      t.diagnostic(`${name} ${index + 1}→${index + 2} (${state}): linked ${linkMs.toFixed(1)}ms; local work ${localStartMs.toFixed(1)}ms; claim ${claimMs.toFixed(1)}ms; broker entry ${entryMs.toFixed(1)}ms; synthetic send ${sendMs.toFixed(1)}ms`);
      assert.ok(linkMs >= 0 && linkMs <= localStartMs && localStartMs <= claimMs && claimMs <= entryMs &&
        entryMs <= sendMs, `${name} has misordered timing samples`);
      measurements.push({ name, index, localStartMs, sendMs });
      return next;
    }));
    const [importResult, cleanupResult] = await workers;
    for (const result of [importResult, cleanupResult]) if (result.status === "rejected") throw result.reason;
    for (const job of [imported, cleaned].filter(Boolean)) {
      const phase = await Promise.race([job.timing.phase, delay(2_000, null, { ref: false })]);
      assert.ok(phase, "expected production Core RPC timing");
      const actualStartMs = phase.observedAt - phase.durationMs - committedAt;
      t.diagnostic(`Wave ${index + 1} ${phase.name}: Core start +${actualStartMs.toFixed(1)}ms, queue ${phase.queueWaitMs}ms, execution ${phase.durationMs}ms`);
    }
    if (cleaned && imported) {
      const overlap = cleaned.timing.finishedAt - imported.timing.finishedAt;
      t.diagnostic(`Wave ${index + 1} WAV committed ${overlap.toFixed(1)}ms before cleanup returned (negative means serialized)`);
      measurements[firstWaveMeasurement].mixedOverlap = overlap > 0;
    }
    if (importing || cleaning)
      await audioFixture("verify", { cleanup: cleanupResult.value, imported: importResult.value ? [importResult.value] : [] });
  }
  for (const { task, plans } of fixtures) {
    const [current] = await call("publicationTasks.history", { id: task.id });
    assert.deepEqual(current.linked.map(link => link.planId), plans.map(plan => plan.id));
  }
  clearInterval(pressurePoll);
  await pressureRead;
  assert.deepEqual(errors, []);
  assert.ok(pressureMs.length >= 10, "Fanqie and task read pressure must overlap the handoffs");
  t.diagnostic(`${historyCount} completed historical runs, ${pressureMs.length} concurrent Fanqie list and task-progress reads, slowest round ${Math.max(...pressureMs).toFixed(1)}ms`);
  t.diagnostic(`Mode ${audioPressure}; ${expiredCount} expired works per cleanup; ${wavMiB} MiB per import; worst of ${measurements.length} actual handoffs to local work ${Math.max(...measurements.map(entry => entry.localStartMs)).toFixed(1)}ms, synthetic send ${Math.max(...measurements.map(entry => entry.sendMs)).toFixed(1)}ms`);
  const slow = measurements.filter(entry => entry.localStartMs > 3_000 || entry.sendMs > 3_000);
  assert.deepEqual(slow, [], "successor must reach Core lyric initialization and Main transport within 3 seconds of predecessor commit");
  if (audioPressure === "both")
    assert.equal(measurements.filter(entry => entry.mixedOverlap).length, outcomes.length - 1,
      "each pressure wave must commit its WAV during the actual cleanup sweep");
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
