import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const bundled = await build({
  stdin: { resolveDir: project, contents: `
    export { MiguPublication } from './src/main/migu/publication';
    export { createPlanMiguDirectoryPublisher } from './src/main/migu/plan-directory-publisher';
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const module = { exports: {} };
compileFunction(bundled.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(module, module.exports,
  createRequire(import.meta.url), project);
const { MiguPublication, createPlanMiguDirectoryPublisher } = module.exports;
const isActive = async () => true;

function fixture(t) {
  const buildRoot = path.join(path.dirname(project), path.basename(project) + "-build");
  fs.mkdirSync(buildRoot, { recursive: true });
  const temp = fs.realpathSync.native(buildRoot);
  const root = fs.mkdtempSync(path.join(temp, "rainfall-migu-plan-"));
  const publications = [];
  t.after(async () => {
    await Promise.allSettled(publications.map(publication => publication.close()));
    if (path.dirname(fs.realpathSync.native(root)) === temp) fs.rmSync(root, { recursive: true, force: true });
  });
  const downloadRoot = path.join(root, "downloads");
  let configuredRoot = downloadRoot;
  const stateDirectory = path.join(root, "migu-publication");
  const selection = { accountId: randomUUID(), templateId: randomUUID() };
  const scope = { ...selection, runId: randomUUID() };
  const template = { id: selection.templateId, accountId: selection.accountId, language: "中文", name: "夜曲模板",
    aName: "甲版本", bName: "乙版本", revision: 1, copyrightProofPath: null, instrumental: false };
  const accountName = "咪咕测试账号";
  const album = path.join(downloadRoot, "咪咕音乐", accountName, template.name);
  const calls = [];
  const service = (openPortal, protectedDirectory, captureFailure) => {
    const publication = new MiguPublication({ stateDirectory, openPortal, protectedDirectory, captureFailure,
      resolveScope: async (requested, configuredDirectory) => {
        calls.push(configuredDirectory);
        assert.deepEqual(requested, selection);
        return { accountId: selection.accountId, accountName, template, root: configuredDirectory ? configuredRoot : null };
      },
    });
    publications.push(publication);
    return publication;
  };
  const song = (directory, title, withCover = true) => {
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, title + ".wav");
    fs.writeFileSync(file, "fixture audio: " + title);
    fs.writeFileSync(path.join(directory, title + ".txt"), ".[Verse] 词");
    if (withCover) fs.writeFileSync(path.join(directory, title + ".jpg"), "fixture cover");
    return file;
  };
  return { root, stateDirectory, calls, service, album, downloadRoot, scope, selection, template, song,
    setDownloadRoot: next => { configuredRoot = next; } };
}

async function until(read, predicate = Boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = await read();
    if (predicate(state)) return state;
    await delay(10);
  }
  throw Error("fixture did not settle");
}

async function confirmBatch({ songs, onStep, verifyLogin }) {
  verifyLogin("creator:scoped-Migu-fixture");
  await onStep("uploading-audio");
  await onStep("submitting");
  return { publishedTitles: songs.map(song => song.title), failedTitles: [] };
}

test("manual and scheduled failures persist the portal-stage screenshot without changing the outcome", async t => {
  const f = fixture(t);
  f.song(path.join(f.album, f.template.aName), "截图测试歌曲");
  const page = { mocked: true };
  const screenshotId = randomUUID();
  const captures = [];
  const publication = f.service(async job => {
    await job.onStep("checking-login");
    const error = Error("MIGU_LOGIN_REQUIRED");
    await job.onFailure(page, error);
    throw error;
  }, undefined, async (...args) => {
    captures.push(args);
    return { screenshotId };
  });
  const preview = await publication.preview(f.selection);
  await publication.start({ ...f.selection, batchKey: preview.batchKey });
  const manual = await until(() => publication.status(f.scope.accountId), status => status?.state === "failed");
  assert.deepEqual(manual.screenshot, { id: screenshotId, step: "checking-login" });

  const recorded = [];
  const publisher = createPlanMiguDirectoryPublisher({ publication, available: () => true, generation: () => 0,
    async rpc(method, input) {
      if (method.endsWith(".list")) return { ok: true, value: [{ ...f.selection, id: f.scope.runId }] };
      if (method.endsWith(".active")) return { ok: true, value: true };
      recorded.push(input);
      return { ok: true, value: null };
    },
  });
  const plan = await until(async () => {
    await publisher.pump();
    return recorded.find(update => update.state === "blocked");
  });
  assert.equal(plan.reason, "MIGU_LOGIN_REQUIRED");
  assert.deepEqual(plan.screenshot, manual.screenshot);
  const restarted = f.service(() => { assert.fail("a recorded plan should not run again"); });
  assert.deepEqual(restarted.planStatus(f.scope).screenshot, manual.screenshot);
  assert.deepEqual(captures, [["checking-login", page, "MIGU_LOGIN_REQUIRED", undefined],
    ["checking-login", page, "MIGU_LOGIN_REQUIRED", f.scope.runId]]);
});

test("a plan claims just one configured account/template batch and reads its completed result after restart", async t => {
  const f = fixture(t);
  const custom = path.join(f.root, "interactive-folder");
  const outside = f.song(path.join(f.downloadRoot, "咪咕音乐", "其他账号", f.template.name, f.template.aName), "不属于本计划");
  const customSong = f.song(custom, "仅手动发布");
  const targets = Array.from({ length: 11 }, (_, index) => f.song(path.join(f.album, index % 2 ? f.template.bName : f.template.aName),
    `作品${String(index + 1).padStart(2, "0")}`));
  const opened = [];
  const publication = f.service(async job => { opened.push(job.songs.map(song => song.audioPath)); return confirmBatch(job); });
  const manual = await publication.preview({ ...f.selection, directory: custom });
  assert.deepEqual(manual.songs, ["仅手动发布"]);
  f.calls.length = 0;
  assert.equal((await publication.startPlan(f.scope, isActive)).state, "running");
  await until(() => publication.planStatus(f.scope), status => status?.state === "completed");
  assert.deepEqual(opened, [targets.slice(0, 10)]);
  assert.ok(f.calls.every(Boolean));
  assert.equal(publication.status(f.scope.accountId), null);
  assert.ok(fs.existsSync(outside));
  assert.ok(fs.existsSync(customSong));
  assert.ok(fs.existsSync(targets[10]));
  const restarted = f.service(() => { throw Error("unreachable portal"); });
  assert.equal((await restarted.startPlan(f.scope, isActive)).publishedTitles.length, 10);
  assert.ok(fs.existsSync(targets[10]));
});

test("a plan rescans its own upload directory and leaves materials outside its batch for later runs", async t => {
  const f = fixture(t);
  const directory = path.join(f.root, "plan-upload");
  const selected = f.song(directory, "作品01");
  const variant = f.song(path.join(directory, f.template.bName), "作品02");
  const deferred = f.song(path.join(directory, f.template.aName), "作品03");
  f.template.batchLimit = 1;
  const child = f.song(path.join(directory, "其他子目录"), "不要递归的歌曲");
  const defaultSong = f.song(path.join(f.album, f.template.aName), "模板 A 版歌曲");
  const manualDirectory = path.join(f.root, "interactive-folder");
  const manualSong = f.song(manualDirectory, "平台管理歌曲");
  const opened = [];
  const publication = f.service(async job => { opened.push(job.songs.map(song => song.audioPath)); return confirmBatch(job); });
  if (publication.setDirectory) await publication.setDirectory(f.selection, manualDirectory);
  const scoped = { ...f.scope, directory, batchLimit: 2 };
  assert.equal((await publication.planPath(f.selection)).path, f.album);
  await publication.startPlan({ ...scoped, directory: `  "${directory}"  ` }, isActive);
  await assert.rejects(publication.startPlan({ ...scoped, batchLimit: 1 }, isActive), /MIGU_PLAN_SCOPE_CHANGED/);
  await until(() => publication.planStatus(scoped), status => status?.state === "completed");
  assert.equal(opened.length, 1);
  assert.deepEqual(new Set(opened[0]), new Set([selected, variant]));
  assert.ok(!fs.existsSync(selected));
  assert.ok(!fs.existsSync(variant));
  assert.ok(fs.existsSync(child));
  assert.ok(fs.existsSync(defaultSong));
  assert.ok(fs.existsSync(manualSong));
  for (const name of ["作品03.wav", "作品03.txt", "作品03.jpg"]) {
    assert.ok(fs.existsSync(path.join(path.dirname(deferred), name)));
  }

  const added = f.song(directory, "作品00");
  const restarted = f.service(async job => { opened.push(job.songs.map(song => song.audioPath)); return confirmBatch(job); });
  assert.equal((await restarted.startPlan(scoped, isActive)).state, "completed");
  await assert.rejects(restarted.startPlan({ ...scoped, directory: manualDirectory }, isActive), /MIGU_PLAN_SCOPE_CHANGED/);
  await assert.rejects(restarted.startPlan({ ...scoped, batchLimit: 1 }, isActive), /MIGU_PLAN_SCOPE_CHANGED/);
  assert.equal(opened.length, 1);

  const nextRun = { ...f.scope, runId: randomUUID(), directory };
  assert.equal((await restarted.startPlan(nextRun, isActive)).state, "running");
  await until(() => restarted.planStatus(nextRun), status => status?.state === "completed");
  assert.deepEqual(opened[1], [added]);
  assert.ok(fs.existsSync(deferred));
});

test("an explicit plan directory cannot reach the application data root through A/B folders", async t => {
  const f = fixture(t);
  const directory = path.join(f.root, "output");
  const protectedDirectory = path.join(directory, f.template.aName);
  const protectedSong = f.song(protectedDirectory, "应用数据");
  const publication = f.service(async () => assert.fail("must not open the Migu portal"), protectedDirectory);
  await assert.rejects(publication.startPlan({ ...f.scope, directory }, isActive), /MIGU_PATH_INVALID/);
  assert.ok(fs.existsSync(protectedSong));
});

test("an explicit upload path keeps its A/B materials when the configured root changes around execution", async t => {
  const f = fixture(t);
  const original = f.song(path.join(f.album, f.template.aName), "A 版素材");
  const ownChild = f.song(path.join(f.album, f.template.aName, "更深子目录"), "深层素材");
  const newRoot = path.join(f.root, "new-downloads");
  const newAlbum = path.join(newRoot, path.relative(f.downloadRoot, f.album));
  const other = f.song(path.join(newAlbum, f.template.aName), "其他目录素材");
  const uploaded = [];
  const publication = f.service(async job => {
    f.setDownloadRoot(path.join(f.root, "changed-during-portal"));
    await job.onStep("uploading-audio");
    uploaded.push(...job.songs.map(song => song.audioPath));
    return confirmBatch(job);
  });
  const scoped = { ...f.scope, directory: f.album };
  f.setDownloadRoot(newRoot);
  await publication.startPlan(scoped, isActive);
  await until(() => publication.planStatus(scoped), status => status?.state === "completed");
  assert.deepEqual(uploaded, [original]);
  assert.ok(f.calls.every(call => call === false));
  assert.ok(fs.existsSync(ownChild));
  assert.ok(fs.existsSync(other));
  await assert.rejects(publication.startPlan({ ...f.scope, runId: randomUUID(), directory: path.join(f.root, "missing") }, isActive), /MIGU_PATH_INVALID/);
});

test("stopping an automatic run aborts its own browser operation and cannot stop an interactive batch", async t => {
  const f = fixture(t);
  f.song(path.join(f.album, f.template.aName), "循环测试歌曲");
  const signals = [];
  const publication = f.service(async ({ signal }) => {
    signals.push(signal);
    await delay(20_000, undefined, { signal });
    throw Error("expected stop");
  });
  const { batchKey } = await publication.preview(f.selection);
  await publication.start({ ...f.selection, batchKey });
  await until(() => signals[0]);
  await assert.rejects(() => publication.startPlan(f.scope, isActive), /MIGU_RUN_BUSY/);
  publication.stopPlan(f.scope.runId);
  assert.equal(signals[0].aborted, false);
  publication.stop(f.scope.accountId);
  await until(() => publication.status(f.scope.accountId), status => status?.state === "stopped");
  const start = await publication.startPlan(f.scope, isActive);
  assert.equal(start.state, "running");
  await until(() => signals[1]);
  publication.stop(f.scope.accountId);
  assert.equal(signals[1].aborted, false);
  publication.stopPlan(randomUUID());
  assert.equal(signals[1].aborted, false);
  publication.stopPlan(f.scope.runId);
  await until(() => publication.planStatus(f.scope), status => status?.state === "stopped");
});

test("the stop guard is checked again before audio upload and an interrupted run retains its claim", async t => {
  const f = fixture(t);
  const original = f.song(path.join(f.album, f.template.aName), "需要对账的歌曲");
  let confirmRequest = false, allowed = true, checks = 0, uploaded = 0;
  const publication = f.service(async ({ signal, verifyLogin, onStep }) => {
    verifyLogin("creator:scoped-Migu-fixture");
    allowed = false;
    await onStep("uploading-audio");
    uploaded++;
    await onStep("submitting");
    confirmRequest = true;
    await delay(20_000, undefined, { signal });
    throw Error("expected stop");
  });
  const guard = async () => { checks++; return allowed; };
  await publication.startPlan(f.scope, guard);
  const terminal = await until(() => publication.planStatus(f.scope), status => status && status.state !== "running");
  assert.equal(terminal.state, "stopped");
  assert.ok(checks >= 2);
  assert.equal(uploaded, 0);
  assert.equal(confirmRequest, false);
  assert.ok(fs.existsSync(original));
  const restarted = f.service(() => { throw Error("unreachable portal"); });
  const replay = await restarted.startPlan(f.scope, isActive);
  assert.equal(replay.state, "stopped");
  assert.ok(fs.existsSync(original));
});

test("a Main restart preserves an unresolved submission and never resubmits its planned batch", async t => {
  const f = fixture(t);
  const original = f.song(path.join(f.album, f.template.aName), "结果尚未返回");
  let submitted = false;
  const publication = f.service(async ({ signal, verifyLogin, onStep }) => {
    verifyLogin("creator:receipt-fixture");
    await onStep("submitting");
    submitted = true;
    await delay(20_000, undefined, { signal });
    throw Error("expected stop");
  });
  await publication.startPlan(f.scope, isActive);
  await until(() => submitted);
  const restarted = f.service(() => { throw Error("unreachable portal"); });
  const restored = await restarted.startPlan(f.scope, isActive);
  assert.equal(restored.state, "failed");
  assert.equal(restored.reason, "MIGU_OUTCOME_UNKNOWN");
  assert.ok(fs.existsSync(original));
});

test("the plan publisher records an empty directory, waits for the account, and retries result reporting without replay", async t => {
  const f = fixture(t);
  const requests = new Map(), recorded = [];
  let defer = false, opened = 0, failResult = false, unavailableResult = 0;
  let release;
  const blockedPortal = new Promise(resolve => { release = resolve; });
  const publication = f.service(async job => {
    opened++;
    if (defer) {
      job.signal.addEventListener("abort", release, { once: true });
      try { await blockedPortal; job.signal.throwIfAborted(); }
      finally { job.signal.removeEventListener("abort", release); }
    }
    return confirmBatch(job);
  });
  t.after(release);
  const start = (runId = randomUUID()) => { requests.set(runId, { id: runId, ...f.selection }); return runId; };
  const rpc = async (method, input) => {
    if (method === "internal.planMiguDirectory.list") return { ok: true, value: [...requests.values()] };
    if (method === "internal.planMiguDirectory.active") return { ok: true, value: requests.has(input.runId) };
    assert.equal(method, "internal.planMiguDirectory.record");
    if (input.state === "completed" && input.publishedCount > 0 && failResult) {
      failResult = false;
      unavailableResult++;
      return { ok: false, error: { code: "FIXTURE_STORE_BUSY" } };
    }
    if (!["waiting", "running"].includes(input.state)) requests.delete(input.runId);
    recorded.push(input);
    return { ok: true, value: true };
  };
  const publisher = createPlanMiguDirectoryPublisher({ publication, rpc, available: () => true, generation: () => 0 });
  const observe = async (id, state) => until(async () => {
    await publisher.pump();
    return recorded.find(record => record.runId === id && record.state === state);
  });
  const empty = await observe(start(f.scope.runId), "completed");
  assert.equal(empty.reason, "MIGU_DOWNLOADS_EMPTY");
  assert.equal(opened, 0);

  defer = true;
  failResult = true;
  const first = start(), second = start();
  f.song(path.join(f.album, f.template.aName), "第一轮歌曲");
  const waiting = await observe(second, "waiting");
  assert.equal(waiting.reason, "MIGU_WAITING_ACCOUNT");
  await until(() => opened === 1);
  defer = false;
  release();
  const completed = await observe(first, "completed");
  assert.equal(unavailableResult, 1);
  assert.equal(completed.publishedCount, 1);
  assert.equal(completed.failedCount, 0);
  assert.equal((await observe(second, "completed")).reason, "MIGU_DOWNLOADS_EMPTY");
  assert.equal(opened, 1);
});

test("a stopped child still reports its unresolved submission when Core removes it from the active list", async t => {
  const f = fixture(t);
  const original = f.song(path.join(f.album, f.template.aName), "停止后待核对");
  let active = true, opened = 0, submitted = false;
  const recorded = [];
  const publication = f.service(async ({ signal, verifyLogin, onStep }) => {
    opened++;
    verifyLogin("creator:stop-fixture");
    await onStep("submitting");
    submitted = true;
    await delay(20_000, undefined, { signal });
    throw Error("expected stop");
  });
  const rpc = async (method, input) => {
    if (method === "internal.planMiguDirectory.list") return { ok: true, value: active ? [{ id: f.scope.runId, ...f.selection }] : [] };
    if (method === "internal.planMiguDirectory.active") return { ok: true, value: active };
    assert.equal(method, "internal.planMiguDirectory.record");
    recorded.push(input);
    return { ok: true, value: true };
  };
  const publisher = createPlanMiguDirectoryPublisher({ publication, rpc, available: () => true, generation: () => 0 });
  await until(async () => { await publisher.pump(); return submitted; });
  active = false;
  publisher.stop(f.scope.runId);
  const final = await until(async () => {
    await publisher.pump();
    return recorded.find(result => result.state === "stopped");
  });
  assert.equal(final.runId, f.scope.runId);
  assert.equal(final.reason, "MIGU_OUTCOME_UNKNOWN");
  assert.match(final.detail, /结果待核对/);
  assert.equal(opened, 1);
  assert.ok(fs.existsSync(original));
});

test("plan journal retention protects active claims, and only removes its own settled expired files", async t => {
  const f = fixture(t);
  const publication = f.service(() => { throw Error("empty directories do not use the portal"); });
  const old = { ...f.scope, runId: randomUUID() };
  await publication.startPlan(old, isActive);
  await publication.startPlan(f.scope, isActive);
  const unrelated = path.join(f.stateDirectory, "manual.json");
  fs.writeFileSync(unrelated, "{}");
  const now = Date.now(), expired = new Date(now - 8 * 86_400_000);
  for (const file of fs.readdirSync(f.stateDirectory)) fs.utimesSync(path.join(f.stateDirectory, file), expired, expired);
  const report = await publication.prunePlanStatuses(new Set([f.scope.runId]), now);
  assert.equal(report.removed, 1);
  assert.equal(publication.planStatus(old), null);
  assert.equal(publication.planStatus(f.scope).state, "completed");
  assert.ok(fs.existsSync(unrelated));
});
