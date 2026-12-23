import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { Worker } from "node:worker_threads";
import test from "node:test";
import { buildSync } from "esbuild";
import yauzl from "yauzl";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const coreSource = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from "./src/core/index";
    export { setDownloadDirectory, setDownloadAccount } from "./src/core/download-archive";
    export { CenterStore } from "./src/core/plan-center/storage";
    export { Repository } from "./src/core/database";
    export { readFanqieDownloadArchive } from "./src/core/fanqie-downloads";
    export { resolveTmeAiPrepareScope } from "./src/core/tme-ai-scope";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
}).outputFiles[0].text;
const compiled = { exports: {} };
compileFunction(coreSource, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd());
const { Repository, Studio, CenterStore, setDownloadDirectory, setDownloadAccount, readFanqieDownloadArchive, resolveTmeAiPrepareScope } = compiled.exports;

async function withDeadline(work, ms, label) {
  const controller = new AbortController();
  try {
    return await Promise.race([work, delay(ms, undefined, { signal: controller.signal }).then(() => {
      throw Error(label);
    })]);
  } finally {
    controller.abort();
  }
}

function startFixtureCore(t, root, prefix, downloads, sourceAudio = "", observeChecksums = false) {
  const core = path.join(root, "core.cjs"), probe = path.join(root, "fs-probe.cjs");
  const gate = path.join(root, "gate"), entered = path.join(root, "entered");
  const checksumLog = observeChecksums ? path.join(root, "checksum-reads") : "";
  fs.writeFileSync(core, coreSource);
  // Suspend only the selected operation on this fixture's paths.
  fs.writeFileSync(probe, `
    const fs = require("node:fs");
    const path = require("node:path");
    const wait = require("node:timers/promises").setTimeout;
    const { RAINFALL_TEST_DOWNLOADS: downloads, RAINFALL_TEST_SOURCE_AUDIO: audio,
      RAINFALL_TEST_SCAN_GATE: gate, RAINFALL_TEST_SCAN_ENTERED: entered,
      RAINFALL_TEST_CHECKSUM_LOG: checksumLog } = process.env;
    const [source, derived] = JSON.parse(audio);
    const samePath = (file, expected) => typeof file === "string" && typeof expected === "string" &&
      path.toNamespacedPath(file) === path.toNamespacedPath(expected);
    const checksumMode = file => samePath(file, source) ? "checksum" : samePath(file, derived) ? "checksum-derived" : undefined;
    function recordChecksum(mode, access) {
      if (checksumLog) fs.appendFileSync(checksumLog, mode + " " + access + "\\n");
    }
    const held = mode => {
      try { return fs.readFileSync(gate, "utf8") === mode; }
      catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    };
    const pause = new Int32Array(new SharedArrayBuffer(4));
    function waitSync(mode) {
      if (!held(mode)) return;
      fs.writeFileSync(entered, "");
      const deadline = Date.now() + 10_000;
      while (held(mode) && Date.now() < deadline) Atomics.wait(pause, 0, 0, 5);
    }
    async function waitAsync(mode) {
      if (!held(mode)) return;
      fs.writeFileSync(entered, "");
      const deadline = Date.now() + 10_000;
      while (held(mode) && Date.now() < deadline) await wait(5);
    }
    const { AsyncLocalStorage } = require("node:async_hooks");
    const backupTransferScope = new AsyncLocalStorage();
    const db = require("better-sqlite3");
    const sqliteBackup = db.prototype.backup;
    db.prototype.backup = function (...args) {
      if (!held("backup-transfer")) return sqliteBackup.apply(this, args);
      return backupTransferScope.run({ steps: 0 }, () => sqliteBackup.apply(this, args));
    };
    const immediate = global.setImmediate;
    global.setImmediate = function (callback, ...args) {
      const scope = backupTransferScope.getStore();
      if (scope && callback.name === "step" && scope.steps++ === 1)
        return immediate(async () => {
          await waitAsync("backup-transfer");
          callback(...args);
        });
      return immediate(callback, ...args);
    };
    const readdir = fs.readdirSync;
    fs.readdirSync = function (file, options) {
      if (file === downloads) waitSync("directory");
      return readdir.call(this, file, options);
    };
    const open = fs.openSync, openAsync = fs.promises.open, stream = fs.createReadStream;
    fs.openSync = function (file, ...args) {
      const mode = checksumMode(file);
      if (mode) {
        recordChecksum(mode, "sync");
        waitSync(mode);
      }
      if (file === source) waitSync("pcm-source");
      return open.call(this, file, ...args);
    };
    fs.promises.open = async function (file, ...args) {
      if (file === source) await waitAsync("pcm-source");
      if (file === source) await waitAsync("managed-import");
      if (file === source) await waitAsync("media-open");
      if (typeof file === "string" && path.basename(file) === "workspace.zip")
        await waitAsync("restore-source-open");
      if (typeof file === "string" && path.basename(file) === "asset-0" &&
          path.basename(path.dirname(file)).startsWith(".rainfall-download-") &&
          fs.existsSync(path.join(path.dirname(file), "materials.zip")))
        await waitAsync("materials-zip-open");
      const handle = await openAsync.call(this, file, ...args);
      if (checksumMode(file)) {
        const createStream = handle.createReadStream.bind(handle);
        handle.createReadStream = options => observeStream(createStream(options), file);
      }
      return handle;
    };
    function observeStream(input, file) {
      const mode = checksumMode(file);
      if (mode) {
        recordChecksum(mode, "stream");
        const iterate = input[Symbol.asyncIterator].bind(input);
        input[Symbol.asyncIterator] = async function* () {
          await waitAsync(mode);
          if (file === source) await waitAsync("checksum-stream");
          yield* iterate();
        };
      }
      return input;
    }
    fs.createReadStream = function (file, options) { return observeStream(stream.call(this, file, options), file); };
    const copy = fs.copyFileSync, copyAsync = fs.promises.copyFile;
    fs.copyFileSync = function (file, target, flags) {
      if (file === source) waitSync("copy");
      return copy.call(this, file, target, flags);
    };
    fs.promises.copyFile = async function (file, target, flags) {
      if (file === source) await waitAsync("copy");
      return copyAsync.call(this, file, target, flags);
    };
  `);
  const coreWorker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    process.argv[2] = workerData.root;
    process.argv[3] = "production";
    process.parentPort = {
      on: (event, listener) => parentPort.on(event, data => listener({ data })),
      postMessage: message => parentPort.postMessage(message),
    };
    require(workerData.core);
  `, { eval: true, execArgv: ["--require", probe], workerData: { root, core }, env: {
    ...process.env, NODE_PATH: [path.join(process.cwd(), "node_modules"), process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
    RAINFALL_TEST_DOWNLOADS: downloads, RAINFALL_TEST_SOURCE_AUDIO: JSON.stringify([].concat(sourceAudio)),
    RAINFALL_TEST_SCAN_GATE: gate, RAINFALL_TEST_SCAN_ENTERED: entered,
    RAINFALL_TEST_CHECKSUM_LOG: checksumLog,
  } });
  t.after(async () => {
    await coreWorker.terminate();
    removePerformanceFixture(root, prefix);
  });
  const ready = Promise.withResolvers();
  const pending = new Map();
  coreWorker.on("error", ready.reject);
  coreWorker.on("message", message => {
    if (message.ready) ready.resolve();
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message.result);
    }
  });
  const call = (method, input) => {
    const id = randomUUID(), { promise, resolve } = Promise.withResolvers();
    pending.set(id, resolve);
    coreWorker.postMessage({ id, traceId: id, method, input });
    return promise;
  };
  const checked = async (method, input) => {
    const result = await call(method, input);
    assert.equal(result.ok, true, result.error?.code);
    return result.value;
  };
  async function duringFileOperation(mode, method, input, action) {
    fs.rmSync(entered, { force: true });
    fs.writeFileSync(gate, mode);
    const operation = call(method, input);
    try {
      await withDeadline((async () => {
        while (fs.existsSync(gate) && !fs.existsSync(entered)) await delay(5);
        assert.ok(fs.existsSync(entered));
      })(), 7000, `File operation never reached ${mode}`);
      await withDeadline(action(), 3000, `Core RPC blocked during ${mode}`);
    } finally {
      fs.rmSync(gate, { force: true });
    }
    return withDeadline(operation, 7000, "File operation never finished");
  }
  async function assertFilesIdle(mode, ms) {
    fs.rmSync(entered, { force: true });
    fs.writeFileSync(gate, mode);
    try {
      await delay(ms);
      assert.equal(fs.existsSync(entered), false, "Unchanged file was verified again during scheduled polling");
    } finally {
      fs.rmSync(gate, { force: true });
    }
  }
  function takeChecksumReads() {
    if (!fs.existsSync(checksumLog)) return [];
    const reads = fs.readFileSync(checksumLog, "utf8").trim().split("\n");
    fs.rmSync(checksumLog);
    return reads.sort();
  }
  return { call, checked, duringFileOperation, assertFilesIdle, takeChecksumReads,
    ready: withDeadline(ready.promise, 10000, "Core failed to start") };
}

const planInput = { page: 1, query: "" };
const taskInput = { query: "", status: "", page: 1, pageSize: 50 };

function seedAccount(studio) {
  const accountId = randomUUID(), artistId = randomUUID();
  studio.repo.save("accounts", { id: accountId, name: "合成账号", provider: "fanqie" });
  studio.repo.save("accountLocalArtists", { id: artistId, accountId, name: "合成歌手", profile: {
    singer: "合成歌手", lyricist: "合成作者", composer: "合成作者",
  } });
  return { accountId, artistId };
}

test("Fanqie filesystem scans leave Core requests responsive and discard an outdated configuration", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  const folder = path.join(downloads, "合成账号_合成歌手_合成引擎");
  fs.mkdirSync(folder, { recursive: true });
  for (const name of ["合成歌_A_aaaaaaaaaaaa.wav", "合成歌_封面_bbbbbbbbbbbb.png", "合成歌_歌词_cccccccccccc.txt"])
    fs.writeFileSync(path.join(folder, name), "fixture");
  const studio = new Studio(root, "production");
  const { accountId } = seedAccount(studio);
  const request = { accountId };
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  const expected = readFanqieDownloadArchive(studio, request);
  assert.equal(expected.items.length, 1);
  assert.ok(expected.items[0].source);
  studio.close();

  const { checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix, downloads);
  const duringEnumeration = action => duringFileOperation("directory", "internal.fanqie.downloads", request, action);
  await ready;
  await checked("planCenter.dashboard", planInput);
  const first = await duringEnumeration(async () => {
    await Promise.all([
      checked("planCenter.dashboard", planInput),
      checked("publicationTasks.page", taskInput),
    ]);
  });
  assert.deepEqual(first, { ok: true, value: expected });
  const moved = path.join(root, "original-downloads");
  const replaced = await duringEnumeration(() => {
    fs.renameSync(downloads, moved);
    fs.cpSync(moved, downloads, { recursive: true });
  });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.value.scanDiagnostics.failureCode, "DOWNLOAD_ROOT_CHANGED");
  assert.deepEqual(replaced.value.items, []);
  fs.renameSync(downloads, path.join(root, "replacement-downloads"));
  fs.renameSync(moved, downloads);

  const changed = await duringEnumeration(() => checked("internal.downloadArchive.configureDirectory",
    { expectedRevision: 1, root: null }));
  assert.equal(changed.ok, true);
  assert.equal(changed.value.scanDiagnostics.failureCode, "FANQIE_DOWNLOADS_CHANGED");
  assert.deepEqual(changed.value.items, []);
  const next = await checked("internal.fanqie.downloads", request);
  assert.equal(next.scanDiagnostics.failureCode, "DOWNLOAD_ROOT_REQUIRED");
  await checked("internal.downloadArchive.configureDirectory", { expectedRevision: 2, root: downloads });
  const closing = await duringEnumeration(() => checked("internal.close"));
  assert.equal(closing.ok, false);
  assert.equal(closing.error.code, "FANQIE_DOWNLOAD_SCAN_FAILED");
});

test("Fanqie Core worker reads frozen attribution for a scoped staged recording", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  const parts = ["番茄音乐", "合成账号", "合成歌手"];
  const staged = path.join(downloads, ...parts);
  fs.mkdirSync(staged, { recursive: true });
  for (const name of ["隔离歌.wav", "隔离歌.png", "隔离歌.txt"]) fs.writeFileSync(path.join(staged, name), "fixture");
  const studio = new Studio(root, "production");
  const { accountId } = seedAccount(studio);
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  studio.close();
  const { ready, checked } = startFixtureCore(t, root, prefix, downloads);
  await ready;
  const audioFile = path.join(staged, "隔离歌.wav");
  await checked("internal.downloadArchive.recordFanqieAudio", { accountId, audioFile, promptEngine: "运行时引擎" });
  const archive = await checked("internal.fanqie.downloads", { accountId });
  const [track] = archive.items;
  assert.equal(track.singer, "合成歌手");
  assert.equal(track.folder, parts.join("/"));
  assert.equal(track.source.audio.file, audioFile);
  assert.equal(archive.promptEngines[track.id], "运行时引擎");
  const scoped = await checked("internal.fanqie.downloads", { accountId, scope: { tracks: [{ id: track.id, folder: track.folder }] } });
  assert.deepEqual(scoped.items, [track]);
  assert.equal(scoped.promptEngines[track.id], "运行时引擎");
  await checked("internal.close");
});

test("Fanqie WAV archive releases the Core queue while checking and copying a recording", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  const studio = new Studio(root, "production");
  const { accountId, artistId } = seedAccount(studio);
  studio.repo.save("artists", { id: artistId, name: "合成歌手", revision: 1 });
  const bytes = Buffer.from("synthetic media for archive integrity");
  const sha256 = createHash("sha256").update(bytes).digest("hex"), assetId = randomUUID();
  const source = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + ".wav");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bytes);
  studio.repo.save("assets", { id: assetId, sha256, bytes: bytes.length, mime: "audio/wav", kind: "audio", ext: "wav" });
  const workIds = ["合成校验", "合成复制", "合成根目录替换", "合成损坏"].map(title => {
    const id = randomUUID();
    studio.repo.save("works", { id, revision: 1, artistId, title, assets: { audio_A: assetId } });
    return id;
  });
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  studio.close();

  const { checked, call, ready, duringFileOperation } = startFixtureCore(t, root, prefix, downloads, source);
  await ready;
  const method = "internal.downloadArchive.fanqie";
  let repeated;
  for (const [index, mode] of ["checksum", "copy"].entries()) {
    const input = { accountId, workIds: [workIds[index]] };
    const response = await duringFileOperation(mode, method, input, () => {
      if (index === 1) repeated = checked(method, input);
      return Promise.all([checked("planCenter.dashboard", planInput), checked("publicationTasks.page", taskInput),
        checked("snapshot.revision", {})]);
    });
    assert.deepEqual(response, { ok: true, value: true });
  }
  assert.equal(await repeated, true);
  assert.equal(await checked(method, { accountId, workIds: workIds.slice(0, 2) }), true);
  const newDownloads = path.join(root, "new-downloads");
  fs.mkdirSync(newDownloads);
  const changed = await duringFileOperation("checksum", method, { accountId, workIds: [workIds[2]] }, () =>
    checked("internal.downloadArchive.configureDirectory", { expectedRevision: 1, root: newDownloads }));
  assert.equal(changed.error?.code, "DOWNLOAD_ARCHIVE_CHANGED");
  assert.deepEqual(fs.readdirSync(newDownloads), []);
  assert.equal(fs.readdirSync(downloads, { recursive: true }).filter(name => name.endsWith(".wav")).length, 2);
  await checked("internal.downloadArchive.configureDirectory", { expectedRevision: 2, root: downloads });
  const oldRoot = path.join(root, "original-downloads");
  const replaced = await duringFileOperation("checksum", method, { accountId, workIds: [workIds[2]] }, () => {
    fs.renameSync(downloads, oldRoot);
    fs.mkdirSync(downloads);
  });
  assert.equal(replaced.error?.code, "DOWNLOAD_WRITE_FAILED");
  assert.deepEqual(fs.readdirSync(downloads), []);
  fs.renameSync(downloads, path.join(root, "replacement-downloads"));
  fs.renameSync(oldRoot, downloads);
  fs.writeFileSync(source, Buffer.alloc(bytes.length, 23));
  const damaged = await call(method, { accountId, workIds: [workIds[3]] });
  assert.equal(damaged.error?.code, "DOWNLOAD_WRITE_FAILED");
  const archived = fs.readdirSync(downloads, { recursive: true }).filter(name => name.endsWith(".wav"));
  assert.equal(archived.length, 2);
  for (const name of archived) assert.deepEqual(fs.readFileSync(path.join(downloads, name)), bytes);
  fs.writeFileSync(source, bytes);
  assert.equal(await checked(method, { accountId, workIds: workIds.slice(2) }), true);
  assert.equal(fs.readdirSync(downloads, { recursive: true }).filter(name => name.endsWith(".wav")).length, 4);
  await checked("internal.close");
});

function seedLegacyRunDetail(t, { launchWorker = true, forConfirmation = false, instrumental = false,
  additionalAudio = false, leaveFirstWorkUnbound = false, seed } = {}) {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const studio = new Studio(root, "production");
  const center = studio.planCenterService(), store = new CenterStore(studio.repo);
  const artistId = studio.all("artists")[0].id;
  const channel = "isolated-run-detail", identity = "fixture-artist";
  const lyrics = "合成歌词第一行\n合成歌词第二行";
  const pcm = Buffer.alloc(44 + 44100 * 2);
  pcm.write("RIFF"); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write("WAVEfmt ", 8); pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(44100, 24); pcm.writeUInt32LE(88200, 28);
  pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(pcm.length - 44, 40);
  function asset(bytes, kind, ext, mime) {
    const id = randomUUID(), sha256 = createHash("sha256").update(bytes).digest("hex");
    const directory = path.join(root, "media", "sha256", sha256.slice(0, 2));
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, sha256 + "." + ext);
    fs.writeFileSync(file, bytes);
    studio.repo.save("assets", { id, sha256, bytes: bytes.length, kind, ext, mime });
    return { id, sha256, file };
  }
  function startPlan(title, count) {
    const id = randomUUID();
    const plan = center.save({ expectedRevision: null, plan: {
      id, artistId, title, count, schedule: { kind: "once", date: "2099-01-01", localTime: "10:00" },
      material: { source: "dot", channel, identity }, outputs: { lyrics: true, cover: true, music: true },
      text: { profileId: randomUUID(), profileRevision: 1, modelId: "deepseek-flash", budgetMicros: 10000, consent: true },
      music: { route: "manual", versionPolicy: "manual" }, authorization: { text: true, music: false, publish: false },
    } });
    return center.run({ id, expectedRevision: plan.revision, summaryHash: center.preview({ id }).summaryHash,
      requestId: randomUUID(), source: "manual" });
  }
  const audio = asset(pcm, "audio", "wav", "audio/wav");
  const pcmA = Buffer.from(pcm);
  pcmA[pcmA.length - 1] = 1;
  const audioA = additionalAudio ? asset(pcmA, "audio", "wav", "audio/wav") : undefined;
  const cover = asset(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYgAAAABJRU5ErkJggg==", "base64"),
    "image", "png", "image/png");
  const run = startPlan("合成历史计划", 2);
  const items = store.all("item", { field: "runId", values: [run.id] });
  const confirmations = [];
  const works = [];
  assert.equal(items.length, 2);
  for (const item of items) {
    const title = `合成素材 ${item.ordinal}`;
    center.acceptDotCandidate({ itemId: item.id, evidenceId: `fixture-${item.ordinal}`,
      candidate: { artistId, channel, identity, externalItemId: item.expectedExternalItemId, title, lyrics } });
    const work = studio.saveWork({ artistId, title, lyrics, story: "", prompt: "", parameters: {}, rights: "合成验收素材", ai: "assisted" });
    studio.save("works", { ...work, selectedAudioVariant: "B", assets: { ...(audioA && { audio_A: audioA.id }), audio_B: audio.id, cover: cover.id },
      assetHistory: [audioA?.id, audio.id, cover.id].filter(Boolean),
      ...(instrumental && { lyrics: "", config: { ...work.config, voice: "instrumental" } }) });
    const lyricsHash = createHash("sha256").update(instrumental ? "" : lyrics).digest("hex");
    if (!forConfirmation) studio.lyricService().confirm({ workId: work.id, versionId: work.lyricsVersionId,
      plainHash: lyricsHash, audioHash: audio.sha256, confirmed: true });
    if (!leaveFirstWorkUnbound || item.ordinal !== 1) {
      const bound = center.bindWork({ itemId: item.id, workId: work.id, selectedVersion: "B",
        versions: [...(audioA ? [{ version: "A", assetId: audioA.id, sha256: audioA.sha256 }] : []),
          { version: "B", assetId: audio.id, sha256: audio.sha256 }] });
      if (instrumental) store.put("item", { ...bound, material: { ...bound.material, lyrics: "" } });
    }
    works.push({ itemId: item.id, ordinal: item.ordinal, workId: work.id });
    confirmations.push({ itemId: item.id, expectedWorkRevision: work.revision, audioHash: audio.sha256,
      coverHash: cover.sha256, lyricsHash, confirmed: true, rightsStatement: "本地合成测试作品的歌词、录音及封面均已核对。" });
  }
  if (instrumental) store.put("run", { ...run, snapshot: { ...run.snapshot, songType: "instrumental" } });
  if (!forConfirmation) center.stop({ runId: run.id });
  const active = startPlan("合成待停止计划", 1);
  const fixture = { root, run, active, audio, cover, pcm, audioA, pcmA, confirmations, works };
  Object.assign(fixture, seed?.(studio, fixture));
  if (!launchWorker) {
    t.after(() => {
      studio.close();
      removePerformanceFixture(root, prefix);
    });
    return { studio, ...fixture };
  }
  studio.close();
  const core = startFixtureCore(t, root, prefix, root, [audio.file, audioA?.file ?? cover.file], true);
  return { ...core, ...fixture };
}

const confirmPlanMaterials = "planCenter.confirmMaterials";

test("original audio export allows status reads and stop while preserving a concurrent file", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { ready, checked, duringFileOperation, takeChecksumReads, audio, pcm, active, works } = seedLegacyRunDetail(t);
  await ready;
  await checked("internal.downloadArchive.configureDirectory", { root: output, expectedRevision: 0 });
  const [{ workId }] = works;
  const work = await checked("work.read", { id: workId });
  const filename = `${work.title}.wav`;
  const occupied = path.join(output, filename);
  const request = { kind: "workAudio", input: { workId, assetId: audio.id, version: "B" } };
  const result = await duringFileOperation("checksum", "internal.export", request, async () => {
    await checked("snapshot.revision", {});
    assert.equal((await checked("publicationTasks.page", taskInput)).page, 1);
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
    fs.writeFileSync(occupied, "other recording");
  });
  assert.ok(result.ok, result.error?.code);
  const published = path.join(output, `${work.title} ${audio.sha256.slice(0, 8)}.wav`);
  assert.equal(result.value.path, published);
  assert.deepEqual(fs.readFileSync(published), pcm);
  assert.equal(fs.readFileSync(occupied, "utf8"), "other recording");
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  const repeated = await checked("internal.export", request);
  assert.equal(repeated.path, published);
  assert.deepEqual(fs.readdirSync(output).sort(), [filename, path.basename(published)].sort());
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  fs.writeFileSync(audio.file, damaged);
  await assert.rejects(checked("internal.export", request), /ASSET_MISSING_OR_CORRUPT/);
  assert.deepEqual(fs.readFileSync(published), pcm);
  await checked("internal.close");
});

test("original audio export streams into the saved Migu B directory", async t => {
  const prefix = "rainfall-core-perf-fixture-", output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const parents = ["咪咕音乐", "发布账号", "模板"];
  const { ready, checked, audio, pcm, works, takeChecksumReads } = seedLegacyRunDetail(t, { seed(studio, { works }) {
    setDownloadDirectory(studio.repo, { expectedRevision: 0, root: output });
    const { root, rootIdentity } = studio.repo.get("settings", "download-archive:configuration").value;
    studio.repo.save("settings", { id: "download-archive:work:" + works[0].workId, value: {
      folders: [{ root, rootIdentity, accountId: randomUUID(), parents, name: "乙版本", audioVersion: "B" }],
      fingerprint: "", files: [],
    } });
  } });
  await ready;
  const [{ workId }] = works;
  const work = await checked("work.read", { id: workId });
  const saved = await checked("internal.export", { kind: "workAudio", input: { workId, assetId: audio.id, version: "B" } });
  assert.equal(saved.path, path.join(output, ...parents, "乙版本", work.title + ".wav"));
  assert.deepEqual(fs.readFileSync(saved.path), pcm);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  await checked("internal.close");
});

test("original audio export refuses a changed download root or selected recording", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix), next = createPerformanceFixture(prefix);
  t.after(() => {
    removePerformanceFixture(output, prefix);
    removePerformanceFixture(next, prefix);
  });
  const { ready, checked, duringFileOperation, audio, audioA, works } =
    seedLegacyRunDetail(t, { additionalAudio: true });
  await ready;
  await checked("internal.downloadArchive.configureDirectory", { root: output, expectedRevision: 0 });
  const [{ workId }] = works;
  const request = { kind: "workAudio", input: { workId, assetId: audio.id, version: "B" } };
  const moved = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    await checked("internal.downloadArchive.configureDirectory", { root: next, expectedRevision: 1 });
  });
  assert.equal(moved.error?.code, "DOWNLOAD_ARCHIVE_CHANGED");
  assert.deepEqual(fs.readdirSync(output), []);
  assert.deepEqual(fs.readdirSync(next), []);
  const replaced = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    await checked("work.selectAsset", { workId, assetId: audioA.id, role: "audio_B" });
  });
  assert.equal(replaced.error?.code, "SHARE_AUDIO_CHANGED");
  assert.deepEqual(fs.readdirSync(next), []);
  await checked("internal.close");
});

test("original audio export closes after removing interrupted staging", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { ready, call, checked, duringFileOperation, audio, works } = seedLegacyRunDetail(t);
  await ready;
  await checked("internal.downloadArchive.configureDirectory", { root: output, expectedRevision: 0 });
  const [{ workId }] = works;
  const request = { kind: "workAudio", input: { workId, assetId: audio.id, version: "B" } };
  let closePromise;
  let closed = false;
  const interrupted = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    assert.equal(fs.readdirSync(output).filter(name => name.startsWith(".rainfall-download-")).length, 1);
    closePromise = checked("internal.close").then(value => { closed = true; return value; });
    assert.equal((await call("internal.export", request)).error?.code, "WORKSPACE_CHANGED");
    assert.equal(closed, false);
  });
  assert.equal(interrupted.error?.code, "WORKSPACE_CHANGED");
  assert.equal(await closePromise, true);
  assert.deepEqual(fs.readdirSync(output), []);
});

test("original audio export preserves an unrelated file substituted in staging", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { ready, checked, duringFileOperation, audio, works } = seedLegacyRunDetail(t);
  await ready;
  await checked("internal.downloadArchive.configureDirectory", { root: output, expectedRevision: 0 });
  const [{ workId }] = works;
  const request = { kind: "workAudio", input: { workId, assetId: audio.id, version: "B" } };
  let replacement;
  const rejected = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    const [stage] = fs.readdirSync(output);
    assert.match(stage, /^\.rainfall-download-/);
    replacement = path.join(output, stage, "audio");
    fs.renameSync(replacement, path.join(output, stage, "original"));
    fs.writeFileSync(replacement, "unrelated file", { flag: "wx" });
  });
  assert.equal(rejected.error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.equal(fs.readFileSync(replacement, "utf8"), "unrelated file");
  assert.deepEqual(fs.readdirSync(output), [path.basename(path.dirname(replacement))]);
  await checked("internal.close");
});

test("original audio export expires across backup restore and accepts a new request", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, checked, duringFileOperation, audio, pcm, works } = seedLegacyRunDetail(t);
  await ready;
  await checked("internal.downloadArchive.configureDirectory", { root: output, expectedRevision: 0 });
  const backup = path.join(root, "work-audio-export-backup.zip");
  await checked("internal.export", { kind: "backup", destination: backup });
  const [{ workId }] = works;
  const request = { kind: "workAudio", input: { workId, assetId: audio.id, version: "B" } };
  const expired = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    assert.equal((await checked("internal.import", { role: "backup", source: backup })).restored, true);
  });
  assert.equal(expired.error?.code, "WORKSPACE_CHANGED");
  assert.deepEqual(fs.readdirSync(output), []);
  const result = await checked("internal.export", request);
  assert.deepEqual(fs.readFileSync(result.path), pcm);
  await checked("internal.close");
});

function seedMaterialsBatch(t, { single = false } = {}) {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const fixture = seedLegacyRunDetail(t, { seed(studio, { works }) {
    const batch = studio.save("batches", { id: randomUUID(), mode: "production", snapshotHash: "fixture" });
    const units = (single ? works.slice(0, 1) : works).map(({ workId }, i) => {
      const snapshot = { ...studio.get("works", workId), title: `冻结标题 ${i}` };
      return studio.save("units", { id: randomUUID(), batchId: batch.id, workId, snapshot,
        destinations: [], recordingSlot: "audio_B", ...(i && { payload: { lyrics: { plainText: "冻结批次歌词" } } }),
      });
    });
    setDownloadDirectory(studio.repo, { root: output, expectedRevision: 0 });
    return { request: { kind: "materials", input: { batchId: batch.id } }, units };
  } });
  return { output, ...fixture };
}

async function readMaterialsZip(file) {
  const zip = await new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true }, (error, result) =>
    error ? reject(error) : resolve(result)));
  const entries = new Map();
  await new Promise((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", resolve);
    zip.on("entry", entry => {
      zip.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error);
        try {
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          assert.equal(entries.has(entry.fileName), false);
          entries.set(entry.fileName, Buffer.concat(chunks));
          zip.readEntry();
        } catch (error) { reject(error); }
      });
    });
    zip.readEntry();
  }).finally(() => zip.close());
  return entries;
}

test("workspace backup leaves status and stop responsive and restores its own database and media", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const destinationRoot = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(destinationRoot, prefix));
  const { root, ready, checked, duringFileOperation, takeChecksumReads, audio, pcm, active, works } =
    seedLegacyRunDetail(t, { seed(studio) {
      studio.save("approvals", { id: "synthetic-approval", approved: true, payload: "SYNTHETIC_APPROVAL_EXCLUDE_BYTES" });
      return {};
    } });
  await ready;
  const destination = path.join(destinationRoot, "workspace.zip");
  const source = path.join(root, "rights.txt");
  fs.writeFileSync(source, "new local attachment");
  fs.mkdirSync(path.join(root, "credentials"));
  fs.writeFileSync(path.join(root, "credentials", "isolated-vault"), "synthetic isolated vault contents");
  let added;
  const response = await duringFileOperation("checksum", "internal.export", { kind: "backup", destination }, async () => {
    await checked("snapshot.revision", {});
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
    added = await checked("internal.import", { role: "rights", workId: works[0].workId, source });
  });
  assert.ok(response.ok, response.error?.code);
  assert.equal(response.value.assets, 2);
  assert.equal(response.value.secretsIncluded, false);
  assert.equal(response.value.sha256, createHash("sha256").update(fs.readFileSync(destination)).digest("hex"));
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum-derived stream"].sort());
  const entries = await readMaterialsZip(destination);
  const manifest = JSON.parse(entries.get("manifest.json"));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(entries.get("database.sqlite").includes("SYNTHETIC_APPROVAL_EXCLUDE_BYTES"), false);
  for (const { name, bytes, sha256 } of manifest.files) {
    assert.equal(entries.get(name).length, bytes);
    assert.equal(createHash("sha256").update(entries.get(name)).digest("hex"), sha256);
  }
  assert.equal(entries.size, 4);
  const restored = new Studio(path.join(destinationRoot, "restore-fixture"), "production");
  t.after(() => restored.close());
  assert.equal((await restored.restore(destination)).restored, true);
  assert.equal(restored.repo.maybe("assets", added.id), undefined);
  assert.ok(restored.repo.maybe("assets", audio.id));
  assert.deepEqual(fs.readFileSync(restored.locate(audio.id).file), pcm);
  assert.deepEqual(restored.repo.all("approvals"), []);
  const sourceRepo = new Repository(path.join(root, "production", "library.sqlite"));
  try { assert.ok(sourceRepo.maybe("approvals", "synthetic-approval")); }
  finally { sourceRepo.close(); }
  restored.close();
  await checked("internal.close");
});

test("workspace backup keeps an existing archive when media bytes no longer match the database", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { ready, call, checked, audio, pcm } = seedLegacyRunDetail(t);
  await ready;
  const destination = path.join(output, "workspace.zip");
  fs.writeFileSync(destination, "previous archive bytes");
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  fs.writeFileSync(audio.file, damaged);
  const result = await call("internal.export", { kind: "backup", destination });
  assert.equal(result.error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.equal(fs.readFileSync(destination, "utf8"), "previous archive bytes");
  assert.deepEqual(fs.readdirSync(output), ["workspace.zip"]);
  fs.writeFileSync(audio.file, pcm);
  const replaced = await checked("internal.export", { kind: "backup", destination });
  assert.equal(replaced.path, destination);
  assert.ok((await readMaterialsZip(destination)).has("database.sqlite"));
  await checked("internal.close");
});

test("workspace backup snapshots new writes during the real SQLite transfer and includes their media", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, checked, duringFileOperation, works } = seedLegacyRunDetail(t);
  await ready;
  const destination = path.join(output, "workspace.zip");
  const rights = path.join(root, "new-rights.txt");
  fs.writeFileSync(rights, "付给定向用例的新素材");
  let added;
  const result = await duringFileOperation("backup-transfer", "internal.export", { kind: "backup", destination }, async () => {
    await checked("snapshot.revision", {});
    added = await checked("internal.import", { role: "rights", workId: works[0].workId, source: rights });
  });
  assert.ok(result.ok, result.error?.code);
  assert.equal(result.value.assets, 3);
  const entries = await readMaterialsZip(destination);
  assert.deepEqual(entries.get(`media/sha256/${added.sha256.slice(0, 2)}/${added.sha256}.${added.ext}`), fs.readFileSync(rights));
  const verification = path.join(output, "snapshot.sqlite");
  fs.writeFileSync(verification, entries.get("database.sqlite"));
  const copied = new Repository(verification);
  try { assert.ok(copied.maybe("assets", added.id)); }
  finally { copied.close(); }
  await checked("internal.close");
});

test("workspace backup reserves the selected path and refuses files appearing or changing after selection", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, checked, call, duringFileOperation } = seedLegacyRunDetail(t);
  await ready;
  const destination = path.join(output, "workspace.zip");
  for (const previous of ["newly created file", "later edited file on an existing path"]) {
    const response = await duringFileOperation("checksum-stream", "internal.export", { kind: "backup", destination }, () =>
      fs.writeFileSync(destination, previous));
    assert.equal(response.error?.code, "BACKUP_DESTINATION_CHANGED");
    assert.equal(fs.readFileSync(destination, "utf8"), previous);
    assert.deepEqual(fs.readdirSync(output), ["workspace.zip"]);
  }
  const liveDb = path.join(root, "production", "library.sqlite");
  assert.equal((await call("internal.export", { kind: "backup", destination: liveDb })).error?.code, "BACKUP_DESTINATION_INVALID");
  await checked("snapshot.revision", {});
  await checked("internal.close");
});

test("workspace restore and close drain a cancelled native backup transfer before replacing its database", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, call, checked, duringFileOperation, active } = seedLegacyRunDetail(t);
  await ready;
  assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  const good = path.join(output, "restore-source.zip");
  await checked("internal.export", { kind: "backup", destination: good });
  const destination = path.join(output, "cancelled.zip");
  const request = { kind: "backup", destination };
  let restored;
  let transitionFinished = false;
  const forRestore = await duringFileOperation("backup-transfer", "internal.export", request, async () => {
    restored = checked("internal.import", { role: "backup", source: good })
      .then(value => { transitionFinished = true; return value; });
    assert.equal((await call("internal.export", request)).error?.code, "WORKSPACE_CHANGED");
    assert.equal(transitionFinished, false);
  });
  assert.equal(forRestore.error?.code, "WORKSPACE_CHANGED");
  assert.equal((await restored).restored, true);
  assert.equal(fs.existsSync(destination), false);
  let closed;
  transitionFinished = false;
  const forClose = await duringFileOperation("backup-transfer", "internal.export", request, async () => {
    closed = checked("internal.close").then(value => { transitionFinished = true; return value; });
    assert.equal((await call("internal.export", request)).error?.code, "WORKSPACE_CHANGED");
    assert.equal(transitionFinished, false);
  });
  assert.equal(forClose.error?.code, "WORKSPACE_CHANGED");
  assert.equal(await closed, true);
  assert.deepEqual(fs.readdirSync(output), ["restore-source.zip"]);
  assert.deepEqual(fs.readdirSync(path.join(root, "staging")).filter(x => x.startsWith("backup-")), []);
});

test("workspace restore leaves status and plan stop responsive and preserves a newly persisted stop", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, checked, duringFileOperation, active } = seedLegacyRunDetail(t);
  await ready;
  const source = path.join(output, "workspace.zip");
  await checked("internal.export", { kind: "backup", destination: source });
  const result = await duringFileOperation("checksum", "internal.import", { role: "backup", source }, async () => {
    await checked("snapshot.revision", {});
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  });
  assert.equal(result.error?.code, "RESTORE_POST_SNAPSHOT_PLAN_CENTER");
  const detail = await checked("planCenter.runDetail", { runId: active.id });
  assert.equal(detail.run.state, "stopped");
  assert.equal(fs.readdirSync(path.join(root, "production")).some(name => name.includes(".previous-")), false);
  assert.deepEqual(fs.readdirSync(path.join(root, "production")).filter(name => name.startsWith("restore-")), []);
  await checked("internal.close");
});

test("workspace restore rejects a replaced source, competing restore, and intervening user edits", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, checked, call, duringFileOperation, active } = seedLegacyRunDetail(t);
  await ready;
  await checked("planCenter.stop", { runId: active.id });
  const source = path.join(output, "workspace.zip"), original = path.join(output, "original.zip");
  await checked("internal.export", { kind: "backup", destination: source });
  const request = { role: "backup", source };
  const replaced = await duringFileOperation("restore-source-open", "internal.import", request, async () => {
    assert.equal((await call("internal.import", request)).error?.code, "RESTORE_IN_PROGRESS");
    await checked("snapshot.revision", {});
    fs.renameSync(source, original);
    fs.copyFileSync(original, source);
  });
  assert.equal(replaced.error?.code, "RESTORE_SOURCE_CHANGED");

  const edited = await duringFileOperation("checksum", "internal.import", request, () =>
    checked("internal.downloadArchive.configureDirectory", { root: output, expectedRevision: 0 }));
  assert.equal(edited.error?.code, "RESTORE_WORKSPACE_CHANGED");
  assert.equal((await checked("downloadArchive.read", {})).root, output);
  assert.ok(fs.readdirSync(path.join(root, "production")).every(name =>
    !name.includes(".previous-") && !name.startsWith("restore-")));
  await checked("internal.close");
});

test("closing during workspace ZIP intake waits for cancellation and leaves the live database in place", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const output = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(output, prefix));
  const { root, ready, checked, call, duringFileOperation, active } = seedLegacyRunDetail(t);
  await ready;
  await checked("planCenter.stop", { runId: active.id });
  const source = path.join(output, "workspace.zip");
  await checked("internal.export", { kind: "backup", destination: source });
  let closed, completed = false;
  const result = await duringFileOperation("restore-source-open", "internal.import", { role: "backup", source }, async () => {
    closed = checked("internal.close").then(value => { completed = true; return value; });
    assert.equal((await call("internal.import", { role: "backup", source })).error?.code, "WORKSPACE_CHANGED");
    assert.equal(completed, false);
  });
  assert.equal(result.error?.code, "WORKSPACE_CHANGED");
  assert.equal(await closed, true);
  assert.ok(fs.readdirSync(path.join(root, "production")).every(name =>
    !name.includes(".previous-") && !name.startsWith("restore-")));
  const restored = new Repository(path.join(root, "production", "library.sqlite"));
  try {
    assert.equal(new CenterStore(restored).get("run", active.id).state, "stopped");
  } finally { restored.close(); }
});

test("materials export verifies shared frozen files once and leaves status reads and stop responsive", async t => {
  const { root, output, ready, checked, duringFileOperation, takeChecksumReads, pcm, audio, cover, units, active, request } = seedMaterialsBatch(t);
  await ready;
  const result = await duringFileOperation("checksum", "internal.export", request, async () => {
    await checked("snapshot.revision", {});
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
    const other = new Repository(path.join(root, "production", "library.sqlite"));
    try {
      const work = other.get("works", units[0].workId);
      other.save("works", { ...work, title: "后来编辑的标题" });
    } finally { other.close(); }
  });
  assert.ok(result.ok, result.error?.code);
  assert.equal(result.value.uploaded, false);
  assert.deepEqual(fs.readdirSync(output).filter(name => name !== ".rainfall-qa-artifact.json"), [path.basename(result.value.path)]);
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum-derived stream"].sort());
  const entries = await readMaterialsZip(result.value.path);
  const manifest = JSON.parse(entries.get("manifest.json"));
  assert.equal(manifest.batchId, request.input.batchId);
  assert.deepEqual(manifest.units.map(unit => unit.unitId), units.map(unit => unit.id));
  for (const [index, { dataPrefix, recordingSlot, assetFiles }] of manifest.units.entries()) {
    assert.equal(recordingSlot, "audio_B");
    assert.deepEqual(entries.get(`${dataPrefix}/audio_B.wav`), pcm);
    assert.equal(assetFiles.cover, `B/冻结标题 ${index}.png`);
    assert.deepEqual(entries.get(`${dataPrefix}/${assetFiles.cover}`), fs.readFileSync(cover.file));
    assert.equal(JSON.parse(entries.get(`${dataPrefix}/metadata.json`)).title, `冻结标题 ${index}`);
    if (!index) {
      const payload = JSON.parse(entries.get(`${dataPrefix}/publication-payload.json`));
      assert.equal(payload.audio.sha256, audio.sha256);
      assert.equal(payload.lyrics.audioHash, audio.sha256);
    } else assert.equal(entries.get(`${dataPrefix}/lyrics.txt`).toString(), "冻结批次歌词");
  }
  assert.equal(entries.size, 14);
  await checked("internal.close");
});

test("materials export refuses a changed download root and same-size source corruption", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const next = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(next, prefix));
  const { output, ready, checked, duringFileOperation, audio, pcm, request } = seedMaterialsBatch(t);
  await ready;
  const moved = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    await checked("internal.downloadArchive.configureDirectory", { root: next, expectedRevision: 1 });
  });
  assert.equal(moved.error?.code, "DOWNLOAD_ARCHIVE_CHANGED");
  assert.deepEqual(fs.readdirSync(output), []);
  assert.deepEqual(fs.readdirSync(next), []);
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  fs.writeFileSync(audio.file, damaged);
  await assert.rejects(checked("internal.export", request), /ASSET_MISSING_OR_CORRUPT/);
  assert.deepEqual(fs.readdirSync(next), []);
  await checked("internal.close");
});

test("materials export streams a single-use asset into the ZIP and discards it if its SHA differs", async t => {
  const { output, ready, checked, duringFileOperation, takeChecksumReads, audio, pcm, request } =
    seedMaterialsBatch(t, { single: true });
  await ready;
  const bad = Buffer.from(pcm);
  bad[bad.length - 1] ^= 1;
  fs.writeFileSync(audio.file, bad);
  const rejected = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    await checked("snapshot.revision", {});
    const [stage] = fs.readdirSync(output);
    assert.deepEqual(fs.readdirSync(path.join(output, stage)), ["materials.zip"]);
  });
  assert.equal(rejected.error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.deepEqual(fs.readdirSync(output), []);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  fs.writeFileSync(audio.file, pcm);
  const saved = await checked("internal.export", request);
  const entries = await readMaterialsZip(saved.path);
  const [{ dataPrefix }] = JSON.parse(entries.get("manifest.json")).units;
  assert.deepEqual(entries.get(`${dataPrefix}/audio_B.wav`), pcm);
  await checked("internal.close");
});

test("materials export refuses changing the frozen unit and retries cleanly after restore", async t => {
  const { root, output, ready, checked, duringFileOperation, units, request } = seedMaterialsBatch(t);
  await ready;
  const backup = path.join(root, "materials-export-backup.zip");
  await checked("internal.export", { kind: "backup", destination: backup });
  const changed = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    const other = new Repository(path.join(root, "production", "library.sqlite"));
    try {
      const unit = other.get("units", units[0].id);
      other.save("units", { ...unit, snapshot: { ...unit.snapshot, title: "已改写冻结标题" } });
    } finally { other.close(); }
  });
  assert.equal(changed.error?.code, "DOWNLOAD_ARCHIVE_CHANGED");
  assert.deepEqual(fs.readdirSync(output), []);
  const expired = await duringFileOperation("checksum-stream", "internal.export", request, async () => {
    assert.equal((await checked("internal.import", { role: "backup", source: backup })).restored, true);
  });
  assert.equal(expired.error?.code, "WORKSPACE_CHANGED");
  assert.deepEqual(fs.readdirSync(output), []);
  const result = await checked("internal.export", request);
  const entries = await readMaterialsZip(result.path);
  const [{ dataPrefix }] = JSON.parse(entries.get("manifest.json")).units;
  assert.equal(JSON.parse(entries.get(`${dataPrefix}/metadata.json`)).title, "冻结标题 0");
  await checked("internal.close");
});

test("materials export rejects replacement of an opened ZIP input without deleting the substitute", async t => {
  const { output, ready, checked, duringFileOperation, request } = seedMaterialsBatch(t);
  await ready;
  let substitute;
  const rejected = await duringFileOperation("materials-zip-open", "internal.export", request, async () => {
    const [stage] = fs.readdirSync(output);
    assert.match(stage, /^\.rainfall-download-/);
    substitute = path.join(output, stage, "asset-0");
    fs.renameSync(substitute, path.join(output, stage, "preserve-original"));
    fs.writeFileSync(substitute, "unrelated file", { flag: "wx" });
  });
  assert.equal(rejected.error?.code, "DOWNLOAD_ARCHIVE_CHANGED");
  assert.equal(fs.readFileSync(substitute, "utf8"), "unrelated file");
  assert.deepEqual(fs.readdirSync(output), [path.basename(path.dirname(substitute))]);
  await checked("internal.close");
});

test("materials export interrupts an in-progress ZIP and drains cleanup before closing", async t => {
  const { output, ready, call, checked, duringFileOperation, request } = seedMaterialsBatch(t);
  await ready;
  let closePromise;
  let closed = false;
  const rejected = await duringFileOperation("materials-zip-open", "internal.export", request, async () => {
    closePromise = checked("internal.close").then(value => { closed = true; return value; });
    assert.equal((await call("internal.export", request)).error?.code, "WORKSPACE_CHANGED");
    assert.equal(closed, false);
  });
  assert.equal(rejected.error?.code, "WORKSPACE_CHANGED");
  assert.equal(await closePromise, true);
  assert.deepEqual(fs.readdirSync(output), []);
});

test("four requests for the same media share verification without holding the Core writer", async t => {
  const { ready, call, checked, duringFileOperation, takeChecksumReads, audio, active, run } = seedLegacyRunDetail(t);
  await ready;
  const input = { id: audio.id };
  let parallel = [];
  const first = await duringFileOperation("checksum", "internal.locate", input, async () => {
    parallel = Array.from({ length: 3 }, () => checked("internal.locate", input));
    await checked("snapshot.revision", {});
    assert.ok((await checked("planCenter.dashboard", planInput)).rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
    assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  });
  assert.ok(first.ok, first.error?.code);
  assert.equal(first.value.file, audio.file);
  assert.equal(first.value.bytes > 0, true);
  assert.equal(typeof first.value.identity, "string");
  for (const match of await Promise.all(parallel)) assert.deepEqual(match, first.value);
  assert.deepEqual(await checked("internal.locate", input), first.value);
  assert.deepEqual(takeChecksumReads(), []);
  assert.equal((await call("internal.locate", { id: randomUUID() })).error?.code, "NOT_FOUND");
  await checked("internal.close");
});

test("media rejects changed bytes after a cache hit and after a verification starts", async t => {
  const { ready, checked, call, duringFileOperation, takeChecksumReads, audio, pcm } = seedLegacyRunDetail(t);
  await ready;
  const input = { id: audio.id };
  await checked("internal.locate", input);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 3;
  fs.writeFileSync(audio.file, damaged);
  assert.equal((await call("internal.locate", input)).error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  const changed = await duringFileOperation("checksum-stream", "internal.locate", input, async () => {
    fs.writeFileSync(audio.file, pcm);
  });
  assert.equal(changed.error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.equal((await checked("internal.locate", input)).file, audio.file);
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum stream"]);
  await checked("internal.close");
});

test("media rejects a substitute file opened after reading its metadata", async t => {
  const { ready, checked, duringFileOperation, takeChecksumReads, audio, pcm } = seedLegacyRunDetail(t);
  await ready;
  const altered = Buffer.from(pcm);
  altered[altered.length - 1] ^= 1;
  const substitute = audio.file + ".substitute";
  const original = audio.file + ".original";
  fs.writeFileSync(substitute, altered);
  const result = await duringFileOperation("media-open", "internal.locate", { id: audio.id }, async () => {
    fs.renameSync(audio.file, original);
    fs.renameSync(substitute, audio.file);
  });
  assert.equal(result.error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.deepEqual(takeChecksumReads(), []);
  fs.renameSync(audio.file, substitute);
  fs.renameSync(original, audio.file);
  assert.equal((await checked("internal.locate", { id: audio.id })).file, audio.file);
  await checked("internal.close");
});

test("restoring the workspace cancels media verification and drops its previous proof", async t => {
  const { root, ready, checked, duringFileOperation, takeChecksumReads, audio, audioA } =
    seedLegacyRunDetail(t, { additionalAudio: true });
  await ready;
  const backup = path.join(root, "media-locate-backup.zip");
  await checked("internal.export", { kind: "backup", destination: backup });
  await checked("internal.locate", { id: audioA.id });
  takeChecksumReads();
  const interrupted = await duringFileOperation("checksum-stream", "internal.locate", { id: audio.id }, async () => {
    assert.equal((await checked("internal.import", { role: "backup", source: backup })).restored, true);
  });
  assert.equal(interrupted.error?.code, "WORKSPACE_CHANGED");
  takeChecksumReads();
  const after = await Promise.all([audio, audioA].map(asset => checked("internal.locate", { id: asset.id })));
  assert.deepEqual(after.map(item => item.file), [audio.file, audioA.file]);
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum-derived stream"].sort());
  await checked("internal.close");
});

test("selecting a historical recording leaves plan and task operations responsive", async t => {
  const { ready, checked, duringFileOperation, takeChecksumReads, run, active, audio, works } =
    seedLegacyRunDetail(t, { additionalAudio: true });
  await ready;
  const [{ workId }] = works;
  const before = await checked("work.read", { id: workId });
  assert.ok(before.lyricsConfirmation);
  const select = { workId, assetId: audio.id, role: "audio_A" };
  const result = await duringFileOperation("checksum", "work.selectAsset", select, async () => {
    assert.ok((await checked("planCenter.dashboard", planInput)).rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("publicationTasks.page", taskInput)).page, 1);
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  });
  assert.equal(result.ok, true, result.error?.code);
  assert.equal(result.value.assets.audio_A, audio.id);
  assert.equal(result.value.lyricsConfirmation, null);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  assert.equal((await checked("work.read", { id: workId })).assets.audio_A, audio.id);
  await checked("internal.close");
});

test("historical selection rejects a changed file without altering the work", async t => {
  const { ready, checked, call, duringFileOperation, takeChecksumReads, audio, pcm, cover, works } =
    seedLegacyRunDetail(t, { additionalAudio: true });
  await ready;
  const [{ workId }] = works;
  const before = await checked("work.read", { id: workId });
  assert.equal((await call("work.selectAsset", { workId, assetId: cover.id, role: "audio_A" })).error?.code, "ASSET_ROLE");
  const select = { workId, assetId: audio.id, role: "audio_A" };
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 2;
  const failed = await duringFileOperation("checksum-stream", "work.selectAsset", select, async () => {
    fs.writeFileSync(audio.file, damaged);
  });
  assert.equal(failed.error?.code, "ASSET_MISSING_OR_CORRUPT");
  assert.deepEqual(await checked("work.read", { id: workId }), before);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  fs.writeFileSync(audio.file, pcm);
  const stale = await duringFileOperation("checksum-stream", "work.selectAsset", select, async () => {
    const edited = await checked("work.save", {
      id: workId, expected: before.revision, title: "校验期间编辑的标题", artistId: before.artistId,
      lyrics: before.lyrics, story: before.story, prompt: before.prompt, parameters: {}, rights: before.rights, ai: before.ai,
    });
    assert.equal(edited.revision, before.revision + 1);
  });
  assert.equal(stale.error?.code, "MATERIALS_CHANGED");
  assert.equal((await checked("work.read", { id: workId })).assets.audio_A, before.assets.audio_A);
  assert.equal((await checked("work.selectAsset", select)).assets.audio_A, audio.id);
  assert.equal((await checked("work.read", { id: workId })).title, "校验期间编辑的标题");
  await checked("internal.close");
});

test("managed import does not hold the Core writer and closing waits for its cleanup", async t => {
  const { root, ready, checked, call, duringFileOperation, run, active, audio, works } = seedLegacyRunDetail(t);
  await ready;
  const [{ workId }] = works;
  const managedInput = { role: "rights", workId, source: audio.file };
  let closePromise;
  let closed = false;
  const rejected = await duringFileOperation("managed-import", "internal.import", managedInput, async () => {
    assert.ok((await checked("planCenter.dashboard", planInput)).rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
    closePromise = checked("internal.close").then(value => { closed = true; return value; });
    assert.equal((await call("internal.import", managedInput)).error?.code, "WORKSPACE_CHANGED");
    assert.equal(closed, false, "Core must keep running until the active import can clean up");
  });
  assert.equal(rejected.error?.code, "WORKSPACE_CHANGED");
  assert.equal(await closePromise, true);
  assert.deepEqual(fs.readdirSync(path.join(root, "staging")).filter(name => name.startsWith("managed-import-")), []);
});

test("choosing a work recording verifies only that version and leaves the dashboard responsive", async t => {
  const { ready, checked, call, duringFileOperation, takeChecksumReads, run, active, audioA, works } =
    seedLegacyRunDetail(t, { additionalAudio: true });
  await ready;
  const [{ workId }] = works;
  const before = await checked("work.read", { id: workId });
  assert.equal(before.selectedAudioVariant, "B");
  assert.ok(before.lyricsConfirmation);
  const select = { workId, version: "A", expectedRevision: before.revision };
  const result = await duringFileOperation("checksum-derived", "work.selectAudioVersion", select, async () => {
    assert.ok((await checked("planCenter.dashboard", planInput)).rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  });
  assert.equal(result.ok, true, result.error?.code);
  assert.equal(result.value.revision, before.revision + 1);
  assert.equal(result.value.selectedAudioVariant, "A");
  assert.equal(result.value.assets.audio_A, audioA.id);
  assert.equal(result.value.lyricsConfirmation, null);
  assert.deepEqual(takeChecksumReads(), ["checksum-derived stream"]);
  assert.equal((await call("work.selectAudioVersion", select)).error?.code, "REVISION_CONFLICT");
  assert.deepEqual(takeChecksumReads(), []);
  await checked("internal.close");
});

test("choosing a plan recording rejects a changed earlier WAV and invalidates consent only after success", async t => {
  const { ready, checked, duringFileOperation, takeChecksumReads, run, audio, audioA, pcmA, confirmations, works } =
    seedLegacyRunDetail(t, { forConfirmation: true, additionalAudio: true });
  await ready;
  const [input] = confirmations;
  const [{ workId }] = works;
  await checked(confirmPlanMaterials, input);
  takeChecksumReads();
  const before = await checked("work.read", { id: workId });
  const selection = { itemId: input.itemId, version: "A" };
  const damaged = Buffer.from(pcmA);
  damaged[damaged.length - 1] ^= 2;
  const failed = await duringFileOperation("checksum", "planCenter.selectVersion", selection, async () => {
    assert.ok((await checked("planCenter.dashboard", planInput)).rows.some(row => row.plan.id === run.planId));
    fs.writeFileSync(audioA.file, damaged);
  });
  assert.equal(failed.error?.code, "MATERIALS_CHANGED");
  assert.deepEqual(await checked("work.read", { id: workId }), before);
  const material = async () => (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.equal((await material()).consent?.invalidated, undefined);
  takeChecksumReads();
  fs.writeFileSync(audioA.file, pcmA);
  const selected = await checked("planCenter.selectVersion", selection);
  assert.deepEqual(selected.versions.map(v => [v.version, v.assetId]), [["A", audioA.id], ["B", audio.id]]);
  assert.equal(selected.selectedVersion, "A");
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum-derived stream"].sort());
  assert.equal((await material()).consent?.invalidated, true);
  assert.equal((await checked("work.read", { id: workId })).lyricsConfirmation, null);
  await checked("internal.close");
});

test("binding original plan audio can be interrupted by stopping the plan", async t => {
  const { ready, checked, duringFileOperation, takeChecksumReads, run, works } =
    seedLegacyRunDetail(t, { forConfirmation: true, additionalAudio: true, leaveFirstWorkUnbound: true });
  await ready;
  const unbound = works.find(work => work.ordinal === 1);
  const bound = works.find(work => work.ordinal === 2);
  const work = await checked("work.read", { id: bound.workId });
  const repeatBinding = await checked("planCenter.bindWork", { workId: work.id, itemId: bound.itemId, expectedWorkRevision: work.revision });
  assert.equal(repeatBinding.workId, bound.workId);
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum-derived stream"].sort());
  const candidate = await checked("work.read", { id: unbound.workId });
  const served = await duringFileOperation("checksum-derived", "planCenter.bindWork", {
    workId: candidate.id, itemId: unbound.itemId, expectedWorkRevision: candidate.revision,
  }, async () => {
    assert.equal((await checked("planCenter.stop", { runId: run.id })).state, "stopped");
  });
  assert.equal(served.error?.code, "STOP_REQUESTED");
  const detail = await checked("planCenter.runDetail", { runId: run.id });
  assert.equal(detail.items.find(item => item.id === unbound.itemId).workId, undefined);
  await checked("internal.close");
});

test("plan recording changes seek the current item and still honor an older publication link", async t => {
  const { studio, works } = seedLegacyRunDetail(t, { launchWorker: false, forConfirmation: true, additionalAudio: true });
  const [{ itemId, workId }] = works;
  const before = studio.get("works", workId);
  const insert = studio.repo.db.prepare("INSERT INTO settings(id, data) VALUES (?, ?)");
  studio.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      const id = `plan-publication:v1:unrelated-${index}`;
      insert.run(id, JSON.stringify({ id, value: { itemId: `other-item-${index}`, publicationTaskId: `task-${index}` } }));
    }
  });
  const legacyId = "plan-publication:legacy-link";
  insert.run(legacyId, JSON.stringify({ id: legacyId, value: { itemId, publicationTaskId: "original-task" } }));
  const preparedSql = [];
  const prepare = studio.repo.prepare.bind(studio.repo);
  t.mock.method(studio.repo, "prepare", sql => { preparedSql.push(sql); return prepare(sql); });
  await assert.rejects(studio.call("planCenter.selectVersion", { itemId, version: "A" }), /MATERIALS_LOCKED/);
  const lookup = preparedSql.find(sql => sql.includes("settings_plan_publication_item_idx"));
  assert.ok(lookup, "editing must seek the item publication index");
  const queryPlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN ${lookup}`).all(JSON.stringify([itemId]));
  assert.ok(queryPlan.some(row => /SEARCH settings USING INDEX settings_plan_publication_item_idx/u.test(row.detail)));
  assert.deepEqual(studio.get("works", workId), before);

  studio.repo.db.prepare("DELETE FROM settings WHERE id=?").run(legacyId);
  insert.run("plan-publication:legacy-truncated", "{");
  assert.equal((await studio.call("planCenter.selectVersion", { itemId, version: "A" })).selectedVersion, "A");
});

test("recording selection rejects an older displayed asset even when an import leaves the work revision unchanged", async t => {
  const { studio, works, audioA, audio } = seedLegacyRunDetail(t, { launchWorker: false, forConfirmation: true, additionalAudio: true });
  const [{ itemId, workId }] = works;
  const work = studio.get("works", workId);
  // The legacy import path can replace the slot without incrementing work.revision.
  const replaced = studio.save("works", { ...work, assets: { ...work.assets, audio_A: audio.id } });
  const selection = { version: "A", expectedAssetId: audioA.id };
  await assert.rejects(studio.call("work.selectAudioVersion", { ...selection, workId, expectedRevision: work.revision }), /MATERIALS_CHANGED/);
  await assert.rejects(studio.call("planCenter.selectVersion", { ...selection, itemId, expectedAudioHash: audioA.sha256 }), /MATERIALS_CHANGED/);
  await assert.rejects(studio.call("planCenter.bindWork", { itemId, workId, expectedWorkRevision: work.revision,
    expectedAudioAssets: { audio_A: audioA.id, audio_B: audio.id } }), /MATERIALS_CHANGED/);
  assert.deepEqual(studio.get("works", workId), replaced);
  const latest = await studio.call("planCenter.selectVersion", { itemId, version: "A", expectedAssetId: audio.id, expectedAudioHash: audio.sha256 });
  assert.equal(latest.selectedVersion, "A");
  assert.equal(latest.versions.find(version => version.version === "A")?.assetId, audio.id);
});

test("a plan must reselect a replaced recording before it can confirm the new audio", async t => {
  const { studio, run, works, audioA, audio, confirmations } = seedLegacyRunDetail(t, { launchWorker: false, forConfirmation: true, additionalAudio: true });
  const [{ workId, itemId }] = works;
  await studio.call(confirmPlanMaterials, confirmations[0]);
  const oldWork = studio.get("works", workId);
  studio.save("works", { ...oldWork, assets: { ...oldWork.assets, audio_B: audioA.id } });
  const materials = async () => (await studio.call("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === itemId);
  const changed = await materials();
  assert.equal(changed.reason, "PLAN_RECORDING_CHANGED");
  assert.equal(changed.availableVersions.find(version => version.version === "B")?.assetId, audioA.id);
  assert.equal(changed.audio, undefined);
  const confirmation = { ...confirmations[0], expectedWorkRevision: oldWork.revision, audioHash: audioA.sha256 };
  await assert.rejects(studio.call(confirmPlanMaterials, confirmation), /MATERIALS_CHANGED/);
  const selected = await studio.call("planCenter.selectVersion", { itemId, version: "B", expectedAssetId: audioA.id, expectedAudioHash: audioA.sha256 });
  assert.equal(selected.versions.find(version => version.version === "B")?.assetId, audioA.id);
  const fresh = await materials();
  assert.equal(fresh.audio.assetId, audioA.id);
  assert.equal(fresh.consent.invalidated, true);
  assert.equal(fresh.lyrics.alignmentConfirmed, false);
  assert.equal((await studio.call(confirmPlanMaterials, { ...confirmation, expectedWorkRevision: fresh.workRevision })).audioHash, audioA.sha256);

  const confirmedWork = studio.get("works", workId);
  studio.save("works", { ...confirmedWork, assets: { ...confirmedWork.assets, audio_B: audio.id } });
  await studio.call("planCenter.bindWork", { itemId, workId, expectedWorkRevision: confirmedWork.revision,
    expectedAudioAssets: { audio_A: audioA.id, audio_B: audio.id } });
  assert.equal((await materials()).consent.invalidated, true);
  assert.equal(studio.get("works", workId).lyricsConfirmation, null);
});

test("plan material confirmation leaves dashboard and stop responsive and verifies each asset once", async t => {
  const { ready, checked, duringFileOperation, takeChecksumReads, run, active, confirmations } =
    seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  await checked("planCenter.dashboard", planInput);
  const [input] = confirmations;
  const result = await duringFileOperation("checksum", confirmPlanMaterials, input, async () => {
    const page = await checked("planCenter.dashboard", planInput);
    assert.ok(page.rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  });
  assert.equal(result.ok, true, result.error?.code);
  assert.equal(result.value.itemId, input.itemId);
  assert.equal(result.value.source, "user-attestation");
  assert.equal(result.value.providerLicenseVerified, false);
  assert.deepEqual(takeChecksumReads(), ["checksum stream", "checksum-derived stream"].sort());
  const saved = (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.equal(saved.workRevision, input.expectedWorkRevision + 1);
  assert.equal(saved.lyrics.alignmentConfirmed, true);
  assert.deepEqual(saved.consent, result.value);
  await checked("internal.close");
});

test("plan material confirmation leaves no consent if the plan stops during verification", async t => {
  const { ready, checked, duringFileOperation, run, confirmations } = seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  const [input] = confirmations;
  const result = await duringFileOperation("checksum", confirmPlanMaterials, input, async () => {
    assert.equal((await checked("planCenter.stop", { runId: run.id })).state, "stopped");
  });
  assert.equal(result.error?.code, "STOP_REQUESTED");
  const saved = (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.equal(saved.workRevision, input.expectedWorkRevision);
  assert.equal(saved.lyrics.alignmentConfirmed, false);
  assert.equal(saved.consent, null);
  await checked("internal.close");
});

test("plan material confirmation rejects replaced WAV bytes and rechecks the repaired file", async t => {
  const { ready, checked, call, duringFileOperation, run, audio, pcm, confirmations } =
    seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  const [input] = confirmations;
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  const result = await duringFileOperation("checksum-derived", confirmPlanMaterials, input, () => {
    fs.writeFileSync(audio.file, damaged);
  });
  assert.equal(result.error?.code, "MATERIALS_CHANGED");
  const saved = (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.equal(saved.workRevision, input.expectedWorkRevision);
  assert.equal(saved.lyrics.alignmentConfirmed, false);
  assert.equal(saved.consent, null);
  fs.writeFileSync(audio.file, pcm);
  const competing = await Promise.all([call(confirmPlanMaterials, input), call(confirmPlanMaterials, input)]);
  assert.equal(competing.filter(result => result.ok).length, 1);
  assert.equal(competing.find(result => !result.ok)?.error?.code, "REVISION_CONFLICT");
  await checked("internal.close");
});

test("plan material confirmation cancels when restore switches out its repository", async t => {
  const { ready, checked, duringFileOperation, root, run, confirmations } = seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  const [input] = confirmations;
  const backup = path.join(root, "material-confirm-backup.zip");
  await checked("internal.export", { kind: "backup", destination: backup });
  const result = await duringFileOperation("checksum-stream", confirmPlanMaterials, input, async () => {
    assert.equal((await checked("internal.import", { role: "backup", source: backup })).restored, true);
  });
  assert.equal(result.error?.code, "WORKSPACE_CHANGED");
  const saved = (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.equal(saved.workRevision, input.expectedWorkRevision);
  assert.equal(saved.consent, null);
  assert.equal(saved.lyrics.alignmentConfirmed, false);
  await checked("internal.close");
});

test("plan material confirmation rejects overlapping instrumental statements for the same item", async t => {
  const { ready, checked, call, duringFileOperation, run, confirmations } =
    seedLegacyRunDetail(t, { forConfirmation: true, instrumental: true });
  await ready;
  const [input] = confirmations;
  const revised = { ...input, rightsStatement: "本地离线文件测试中的另一份纯音乐授权声明。" };
  let competing;
  const first = await duringFileOperation("checksum", confirmPlanMaterials, input, async () => {
    competing = call(confirmPlanMaterials, revised);
    await checked("planCenter.dashboard", planInput);
  });
  const results = [first, await competing];
  const accepted = results.find(result => result.ok);
  assert.ok(accepted);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => !result.ok)?.error?.code, "MATERIALS_CHANGED");
  const saved = (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.equal(saved.consent.rightsStatement, accepted.value.rightsStatement);
  assert.equal(saved.workRevision, input.expectedWorkRevision);
  assert.equal((await checked(confirmPlanMaterials, revised)).rightsStatement, revised.rightsStatement);
  await checked("internal.close");
});

test("plan material confirmation keeps the original asset binding even if a replacement has identical bytes", async t => {
  const { ready, checked, duringFileOperation, root, run, cover, confirmations } =
    seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  const [input] = confirmations;
  const result = await duringFileOperation("checksum", confirmPlanMaterials, input, () => {
    const repo = new Repository(path.join(root, "production", "library.sqlite"));
    try {
      const item = new CenterStore(repo).get("item", input.itemId);
      const work = repo.get("works", item.workId);
      const replacement = repo.save("assets", { ...repo.get("assets", cover.id), id: randomUUID() });
      // An older import writer replaced the asset without advancing the work revision.
      repo.save("works", { ...work, assets: { ...work.assets, cover: replacement.id } });
    } finally {
      repo.close();
    }
  });
  assert.equal(result.error?.code, "MATERIALS_CHANGED");
  const saved = (await checked("planCenter.runDetail", { runId: run.id })).execution.materials.find(row => row.itemId === input.itemId);
  assert.notEqual(saved.cover.assetId, cover.id);
  assert.equal(saved.cover.sha256, cover.sha256);
  assert.equal(saved.lyrics.alignmentConfirmed, false);
  assert.equal(saved.consent, null);
  await checked("internal.close");
});

test("work lyrics preview does not hold Core while checking the selected WAV", async t => {
  const { ready, checked, duringFileOperation, takeChecksumReads, run, active, audio, pcm } = seedLegacyRunDetail(t);
  await ready;
  const detail = await checked("planCenter.runDetail", { runId: run.id });
  const [{ workId }] = detail.items;
  takeChecksumReads();
  const preview = await duringFileOperation("checksum", "lyrics.preview", { workId }, async () => {
    const page = await checked("planCenter.dashboard", planInput);
    assert.ok(page.rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  });
  assert.equal(preview.ok, true, preview.error?.code);
  assert.equal(preview.value.audioHash, audio.sha256);
  assert.equal(preview.value.alignmentConfirmed, true);
  assert.equal(preview.value.versions.length, 1);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);

  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  const replaced = await duringFileOperation("checksum-stream", "lyrics.preview", { workId }, () => {
    fs.writeFileSync(audio.file, damaged);
  });
  assert.equal(replaced.ok, true, replaced.error?.code);
  assert.equal(replaced.value.audioHash, null);
  assert.equal(replaced.value.alignmentConfirmed, false);
  assert.equal(replaced.value.versions.length, 1);
  await checked("internal.close");
});

test("work lyric confirmation rejects an edit made while its WAV is being checked", async t => {
  const { ready, checked, call, duringFileOperation, takeChecksumReads, run, confirmations } =
    seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  const detail = await checked("planCenter.runDetail", { runId: run.id });
  const [expected] = confirmations;
  const { workId } = detail.items.find(item => item.id === expected.itemId);
  const material = detail.execution.materials.find(item => item.itemId === expected.itemId);
  const preview = await checked("lyrics.preview", { workId });
  const input = { workId, versionId: preview.versionId, plainHash: preview.plainHash, audioHash: preview.audioHash, confirmed: true };
  const revised = "重新编辑的第一句\n重新编辑的第二句";
  const stale = await duringFileOperation("checksum", "lyrics.confirm", input, async () => {
    await checked("work.save", { id: workId, expected: material.workRevision, artistId: run.snapshot.artistId,
      title: material.title, lyrics: revised, prompt: "", story: "", parameters: {}, rights: "", ai: "none" });
  });
  assert.equal(stale.error?.code, "LYRICS_CONFIRMATION_STALE");
  const current = await checked("lyrics.preview", { workId });
  assert.equal(current.raw, revised);
  assert.equal(current.alignmentConfirmed, false);
  assert.equal(current.versions.length, 2);
  takeChecksumReads();
  const fresh = { ...input, versionId: current.versionId, plainHash: current.plainHash };
  assert.equal((await call("lyrics.confirm", { ...fresh, versionId: randomUUID() })).error?.code, "LYRICS_CONFIRMATION_STALE");
  assert.deepEqual(takeChecksumReads(), [], "reject stale input before opening its WAV");
  const before = await checked("work.read", { id: workId });
  const replies = await Promise.all([call("lyrics.confirm", fresh), call("lyrics.confirm", fresh)]);
  const successful = replies.filter(result => result.ok);
  assert.ok(successful.length >= 1);
  assert.ok(replies.every(result => result.ok || result.error?.code === "LYRICS_CONFIRMATION_STALE"));
  assert.equal(successful[0].value.alignmentConfirmed, true);
  assert.deepEqual(successful[0].value.versions.map(version => version.id), current.versions.map(version => version.id));
  const reads = takeChecksumReads();
  assert.ok(reads.length >= 1 && reads.every(read => read === "checksum stream"));
  const recorded = await checked("work.read", { id: workId });
  assert.equal(recorded.revision, before.revision + 1);
  assert.equal((await checked("lyrics.confirm", fresh)).alignmentConfirmed, true);
  assert.deepEqual(takeChecksumReads(), ["checksum stream"]);
  assert.deepEqual(await checked("work.read", { id: workId }), recorded);
  await checked("internal.close");
});

test("pending work lyric confirmation cannot write to a restored workspace", async t => {
  const { ready, checked, duringFileOperation, root, run } = seedLegacyRunDetail(t, { forConfirmation: true });
  await ready;
  const detail = await checked("planCenter.runDetail", { runId: run.id });
  const [{ workId }] = detail.items;
  const before = await checked("work.read", { id: workId });
  const preview = await checked("lyrics.preview", { workId });
  const backup = path.join(root, "lyric-confirm-backup.zip");
  await checked("internal.export", { kind: "backup", destination: backup });
  const reply = await duringFileOperation("checksum-stream", "lyrics.confirm", {
    workId, versionId: preview.versionId, plainHash: preview.plainHash, audioHash: preview.audioHash, confirmed: true,
  }, async () => {
    assert.equal((await checked("internal.import", { role: "backup", source: backup })).restored, true);
  });
  assert.equal(reply.error?.code, "WORKSPACE_CHANGED");
  assert.equal((await checked("work.read", { id: workId })).revision, before.revision);
  const current = await checked("lyrics.preview", { workId });
  assert.equal(current.versionId, preview.versionId);
  assert.equal(current.alignmentConfirmed, false);
  await checked("internal.close");
});

test("plan run detail leaves the dashboard and stop responsive during a WAV checksum", async t => {
  const { ready, checked, duringFileOperation, run, active } = seedLegacyRunDetail(t);
  await ready;
  await checked("planCenter.dashboard", planInput);
  const detail = await duringFileOperation("checksum", "planCenter.runDetail", { runId: run.id }, async () => {
    const page = await checked("planCenter.dashboard", planInput);
    assert.ok(page.rows.some(row => row.plan.id === run.planId));
    assert.equal((await checked("planCenter.stop", { runId: active.id })).state, "stopped");
  });
  assert.equal(detail.ok, true, detail.error?.code);
  assert.equal(detail.value.run.id, run.id);
  const stopped = await checked("planCenter.runDetail", { runId: active.id });
  assert.equal(stopped.run.state, "stopped");
  await checked("internal.close");
});

test("plan run detail verifies shared material bytes once per request and detects same-size corruption", async t => {
  const { ready, checked, takeChecksumReads, run, audio, cover, pcm } = seedLegacyRunDetail(t);
  await ready;
  async function readMaterials() {
    const detail = await checked("planCenter.runDetail", { runId: run.id });
    const materials = detail.execution.materials;
    assert.equal(materials.length, 2);
    assert.deepEqual(materials.map(row => row.itemId).sort(), detail.items.map(item => item.id).sort());
    return materials;
  }
  function assertValid(materials) {
    for (const row of materials) {
      assert.equal(row.selectedVersion, "B");
      assert.equal(row.audio.assetId, audio.id);
      assert.equal(row.cover.assetId, cover.id);
      assert.equal(row.lyrics.alignmentConfirmed, true);
      assert.equal(row.lyrics.audioHash, audio.sha256);
      assert.deepEqual(row.warnings, []);
    }
  }
  const reads = [];
  assertValid(await readMaterials());
  reads.push(takeChecksumReads());

  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  fs.writeFileSync(audio.file, damaged);
  for (const row of await readMaterials()) {
    assert.equal(row.audio, null);
    assert.equal(row.cover.assetId, cover.id);
    assert.equal(row.lyrics.alignmentConfirmed, false);
    assert.equal(row.lyrics.audioHash, null);
    assert.deepEqual(row.warnings, ["AUDIO_MISSING_OR_CORRUPT", "LYRICS_AUDIO_MATCH_UNCONFIRMED"]);
  }
  reads.push(takeChecksumReads());

  fs.writeFileSync(audio.file, pcm);
  assertValid(await readMaterials());
  reads.push(takeChecksumReads());
  assertValid(await readMaterials());
  reads.push(takeChecksumReads());

  const expectedReads = ["checksum stream", "checksum-derived stream"].sort();
  assert.deepEqual(reads, [expectedReads, expectedReads, expectedReads, expectedReads]);
  await checked("internal.close");
});

test("plan run detail rejects WAV evidence that changes while the cover checksum is paused", async t => {
  const { ready, checked, duringFileOperation, run, audio, cover, pcm } = seedLegacyRunDetail(t);
  await ready;
  const damaged = Buffer.from(pcm);
  damaged[damaged.length - 1] ^= 1;
  const detail = await duringFileOperation("checksum-derived", "planCenter.runDetail", { runId: run.id }, async () => {
    fs.writeFileSync(audio.file, damaged);
  });
  assert.equal(detail.ok, true, detail.error?.code);
  assert.equal(detail.value.execution.materials.length, 2);
  for (const row of detail.value.execution.materials) {
    assert.equal(row.audio, null);
    assert.equal(row.cover.assetId, cover.id);
    assert.equal(row.lyrics.alignmentConfirmed, false);
    assert.deepEqual(row.warnings, ["AUDIO_MISSING_OR_CORRUPT", "LYRICS_AUDIO_MATCH_UNCONFIRMED"]);
  }
  await checked("internal.close");
});

test("plan run detail reports a workspace change if backup restore replaces its repository", async t => {
  const { ready, checked, duringFileOperation, root, run } = seedLegacyRunDetail(t);
  await ready;
  const backup = path.join(root, "run-detail-backup.zip");
  await checked("internal.export", { kind: "backup", destination: backup });
  const detail = await duringFileOperation("checksum-stream", "planCenter.runDetail", { runId: run.id }, async () => {
    const restored = await checked("internal.import", { role: "backup", source: backup });
    assert.equal(restored.restored, true);
  });
  assert.equal(detail.ok, false);
  assert.equal(detail.error?.code, "WORKSPACE_CHANGED");
  const reloaded = await checked("planCenter.runDetail", { runId: run.id });
  assert.equal(reloaded.run.id, run.id);
  assert.equal(reloaded.execution.materials.length, 2);
  assert.ok(reloaded.execution.materials.every(row => row.lyrics.alignmentConfirmed));
  await checked("internal.close");
});

test("plan run detail opens the canonical managed music service for recovery only once", async t => {
  const { studio, run } = seedLegacyRunDetail(t, { launchWorker: false });
  const [item] = new CenterStore(studio.repo).all("item", { field: "runId", values: [run.id] });
  const childRunId = randomUUID(), childPlanId = randomUUID(), operationId = randomUUID();
  const ownerKey = randomUUID(), evaluationRunId = randomUUID(), artistId = run.snapshot.artistId;
  const mappingKey = createHash("sha256").update(ownerKey).digest("hex");
  studio.repo.save("settings", { id: "plan-center-music:" + item.id, runId: run.id, itemId: item.id,
    childRunId, ownerKey, artistId, evaluationRunId });
  studio.repo.save("settings", { id: "production-flow:plan:" + childPlanId, value: { id: childPlanId,
    managedByPlanCenter: true, managedMusic: true, managedOwnerKey: ownerKey, managedBudgetScope: "unified-plan:" + run.planId } });
  studio.repo.save("settings", { id: "production-flow:run:" + childRunId, value: { id: childRunId, planId: childPlanId,
    artistId, managedMusic: true, managedEvaluationRunId: evaluationRunId, operationId, state: "unknown", stage: "music_submit",
    assets: [], songIds: [], reasons: [] } });
  studio.repo.save("settings", { id: "production-flow:managed-music:" + mappingKey, value: { ownerKey, runId: childRunId } });
  studio.repo.save("operations", { id: operationId, runId: childRunId, kind: "production_flow", taskType: "music_submit",
    state: "unknown", reasons: ["RESULT_UNAVAILABLE"] });

  const detail = await studio.call("planCenter.runDetail", { runId: run.id });
  assert.equal(detail.execution.music.find(row => row.itemId === item.id)?.childRunId, childRunId);
  const recovered = studio.repo.get("operations", operationId);
  assert.deepEqual(recovered.reasons, ["INTERRUPTED_DISPATCH"]);

  // Fresh uncertainty after startup must survive normal reuse of the service.
  studio.repo.save("operations", { ...recovered, reasons: ["RECEIPT_PENDING"] });
  const current = studio.productionFlowService().context(childRunId);
  assert.deepEqual(current.operation.reasons, ["RECEIPT_PENDING"]);
});

test("direct publication releases the Core queue during verification and archive, and rejects edits made mid-batch", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  const studio = new Studio(root, "production");
  const artistId = studio.all("artists")[0].id, accountId = randomUUID(), qishuiId = randomUUID();
  studio.repo.save("accounts", { id: accountId, name: "合成发布账号", provider: "netease", dailyLimit: 10 });
  studio.repo.save("accounts", { id: qishuiId, name: "合成汽水账号", provider: "qishui", dailyLimit: 10 });
  const bytes = Buffer.from("synthetic media for direct publication");
  const sha256 = createHash("sha256").update(bytes).digest("hex"), assetId = randomUUID();
  const source = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + ".wav");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bytes);
  studio.repo.save("assets", { id: assetId, sha256, bytes: bytes.length, mime: "audio/wav", kind: "audio", ext: "wav" });
  const draft = { artistId, story: "", lyrics: "合成歌词", prompt: "", parameters: {}, rights: "原创权益已核验", ai: "none" };
  const works = ["合成发布校验", "合成发布归档", "合成发布中编辑"].map(title => {
    const work = studio.saveWork({ ...draft, title });
    studio.repo.save("works", { ...work, assets: { audio_A: assetId } });
    return work;
  });
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  studio.close();

  const { checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix, downloads, source);
  await ready;
  const publish = work => ({ workIds: [work.id], targets: ["netease"], accountOverrides: { netease: accountId } });
  for (const [index, mode] of ["checksum", "copy"].entries()) {
    const response = await duringFileOperation(mode, "publish.simple", publish(works[index]), () =>
      Promise.all([checked("planCenter.dashboard", planInput), checked("snapshot.revision", {})]));
    assert.equal(response.ok, true, response.error?.code);
    assert.equal(response.value.requests[0].materialSnapshot.audio.assetId, assetId);
    assert.equal(response.value.requests[0].formalSubmission, false);
  }
  const changed = await duringFileOperation("checksum", "publish.simple", publish(works[2]), () => checked("work.save", {
    ...draft, id: works[2].id, expected: works[2].revision, title: "发布期间改名",
  }));
  assert.equal(changed.error?.code, "PUBLICATION_PREPARATION_CHANGED");
  assert.deepEqual((await checked("publish.simple.requests.list", {})).map(r => r.workId).sort(), works.slice(0, 2).map(w => w.id).sort());
  const archived = fs.readdirSync(downloads, { recursive: true }).filter(name => name.endsWith(".wav"));
  assert.equal(archived.length, 2);
  for (const name of archived) assert.deepEqual(fs.readFileSync(path.join(downloads, name)), bytes);
  const qishui = await duringFileOperation("checksum", "internal.qishui.prepare",
    { accountId: qishuiId, workIds: [works[0].id] }, () => checked("snapshot.revision", {}));
  assert.equal(qishui.ok, true, qishui.error?.code);
  assert.equal(qishui.value.requests[0].target, "qishui");
  assert.deepEqual(qishui.value.pipeline, []);
  const multi = await checked("publish.simple", {
    workIds: [works[0].id], targets: ["netease", "qishui"],
    accountOverrides: { netease: accountId, qishui: qishuiId },
  });
  assert.deepEqual(multi.requests.map(request => request.target).sort(), ["netease", "qishui"]);
  await checked("internal.close");
});

test("publication metadata verification leaves the Core queue free and rechecks a newly claimed work", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  const studio = new Studio(root, "production");
  const artistId = studio.all("artists")[0].id, accountId = randomUUID();
  studio.repo.save("accounts", { id: accountId, name: "合成发布账号", provider: "tme", dailyLimit: 10 });
  const bytes = Buffer.from("synthetic recording for metadata preparation");
  const sha256 = createHash("sha256").update(bytes).digest("hex"), assetId = randomUUID();
  const source = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + ".wav");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bytes);
  studio.repo.save("assets", { id: assetId, sha256, bytes: bytes.length, mime: "audio/wav", kind: "audio", ext: "wav" });
  const work = studio.saveWork({
    artistId, title: "合成发布元数据", story: "", lyrics: "合成歌词", prompt: "",
    parameters: {}, rights: "原创权益已核验", ai: "generated",
  });
  studio.repo.save("works", { ...work, assets: { audio_A: assetId } });
  const prior = await studio.call("publish.simple", {
    workIds: [work.id], targets: ["qqmusic"], accountOverrides: { qqmusic: accountId },
  });
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  studio.close();

  const { checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix, downloads, source);
  await ready;
  const method = "publish.metadata.save";
  const metadata = { albumTitle: "本地专辑", albumDescription: "合成描述", artistName: "合成艺人",
    lyricist: "合成作词", composer: "合成作曲", ownLyrics: false, ownComposition: false,
    allowCover: false, aiTool: "离线合成", generatedOn: "2026-10-15", genre: "流行", language: "国语",
    version: "完整版", releaseMode: "审核通过即发布" };
  const saved = await duringFileOperation("checksum", method, { workId: work.id, expectedRevision: work.revision, metadata }, async () => {
    assert.equal((await checked("works.readMany", { ids: [work.id] }))[0].revision, work.revision);
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
  });
  assert.equal(saved.ok, true, saved.error?.code);
  assert.equal(saved.value.publicationMetadata.albumTitle, metadata.albumTitle);
  const refreshed = await checked("publicationPipeline.byWorks", { workIds: [work.id] });
  assert.equal(refreshed[0].id, prior.pipeline[0].id);
  assert.equal(refreshed[0].materialSnapshot.metadata.lyricist, metadata.lyricist);

  const updated = { workId: work.id, expectedRevision: saved.value.revision, metadata: { ...metadata, albumTitle: "待保存标题" } };
  const locked = await duringFileOperation("checksum", method, updated, async () => {
    const repo = new Repository(path.join(root, "production", "library.sqlite"));
    try {
      const id = "unified-publication:v1:" + refreshed[0].id;
      const row = repo.get("settings", id);
      repo.save("settings", { ...row, value: { ...row.value, dispatchedAt: new Date().toISOString() } });
    } finally {
      repo.close();
    }
    await checked("snapshot.revision", {});
  });
  assert.equal(locked.error?.code, "PUBLICATION_MATERIALS_LOCKED");
  assert.equal((await checked("works.readMany", { ids: [work.id] }))[0].publicationMetadata.albumTitle, metadata.albumTitle);
  await checked("internal.close");
});

async function seedTencentPublication(root) {
  const studio = new Studio(root, "production"), accountId = randomUUID();
  const artistId = studio.all("artists")[0].id, subjectHash = "a".repeat(64);
  studio.repo.save("accounts", { id: accountId, name: "合成腾讯账号", provider: "tme", remoteSubject: subjectHash });
  function fixtureAsset(bytes, ext, kind) {
    const id = randomUUID(), sha256 = createHash("sha256").update(bytes).digest("hex");
    const dir = path.join(root, "media", "sha256", sha256.slice(0, 2));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, sha256 + "." + ext);
    fs.writeFileSync(file, bytes);
    studio.repo.save("assets", { id, sha256, bytes: bytes.length, mime: kind === "audio" ? "audio/wav" : "image/png", kind, ext });
    return { id, sha256, file };
  }
  const pcm = Buffer.alloc(48);
  pcm.write("RIFF"); pcm.writeUInt32LE(40, 4); pcm.write("WAVEfmt ", 8); pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(44100, 24); pcm.writeUInt32LE(88200, 28);
  pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(4, 40);
  const audio = fixtureAsset(pcm, "wav", "audio"), cover = fixtureAsset(Buffer.from("fixture cover"), "png", "image");
  const work = studio.saveWork({ artistId, title: "合成统一发布", lyrics: "合成歌词", story: "", prompt: "",
    parameters: {}, rights: "原创权益已核验", ai: "generated" });
  studio.repo.save("works", { ...work, config: { ...work.config, voice: "instrumental" }, assets: { audio_A: audio.id, cover: cover.id },
    publicationMetadata: { albumTitle: "合成专辑", albumDescription: "合成描述", artistName: "合成艺人",
      lyricist: "合成作者", composer: "合成作者", ownLyrics: true, ownComposition: true, allowCover: false,
      aiTool: "离线合成", generatedOn: "2026-10-15", genre: "流行", language: "国语",
      version: "完整版", releaseMode: "审核通过即发布" } });
  const { pipeline: [task] } = await studio.call("publish.simple", {
    workIds: [work.id], targets: ["qqmusic"], accountOverrides: { qqmusic: accountId },
  });
  assert.equal(task.state, "queued");
  return { studio, work, task, accountId, audio, pcm, cover };
}

test("album preview, authorization and claim leave the Core writer free while verifying the WAV", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, accountId, audio, cover, pcm } = await seedTencentPublication(root);
  const center = studio.planCenterService(), store = new CenterStore(studio.repo);
  const target = { platform: "qqmusic", accountId, enabled: true, album: { mode: "existing", albumId: "fixture-album" } };
  const id = randomUUID();
  const plan = center.save({ expectedRevision: null, plan: {
    id, artistId: work.artistId, title: "合成专辑验收", schedule: { kind: "once", date: "2099-01-01", localTime: "11:00" },
    material: { source: "manual" }, text: {}, music: { route: "manual" },
    authorization: { publish: true }, publishTargets: [target, { ...target, platform: "kugou" }],
  } });
  const run = center.run({ id, expectedRevision: plan.revision, summaryHash: center.preview({ id }).summaryHash,
    requestId: randomUUID(), source: "manual" });
  const [item] = store.all("item", { field: "runId", values: [run.id] });
  store.put("item", { ...item, workId: work.id, materials: { title: work.title, lyrics: work.lyrics,
    audioAssetId: audio.id, coverAssetId: cover.id, selectedVersion: "A", rightsEvidenceId: "fixture-rights",
    consistencyEvidenceId: "fixture-consistency" }, versions: [{ version: "A", assetId: audio.id, sha256: audio.sha256 }] });
  const service = studio.planAlbumService(), album = { runId: run.id, platform: "qqmusic", accountId };
  for (const platform of ["qqmusic", "kugou"]) {
    const scopedAlbum = { ...album, platform };
    const catalog = service.recordCatalog({ scope: service.scope(scopedAlbum), source: "official", completeness: "partial",
      observedAt: studio.now().toISOString(), expiresAt: new Date(studio.now().getTime() + 600_000).toISOString(),
      evidenceHash: "a".repeat(64), entries: [{ key: "known", id: "fixture-album", title: "合成专辑" }] });
    service.selectBinding({ ...scopedAlbum, catalogId: catalog.id, entryKey: "known" });
  }
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  studio.close();

  const { call, checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix, downloads, audio.file);
  await ready;
  const checkQueries = async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    await checked("publicationTasks.page", taskInput);
  };
  const prepared = await duringFileOperation("copy", "planAlbums.prepareAppend", { ...album, itemId: item.id }, checkQueries);
  assert.equal(prepared.ok, true, prepared.error?.code);
  const operationId = prepared.value.id;
  assert.equal(prepared.value.albumId, "fixture-album");
  const [task] = await checked("publicationPipeline.byWorks", { workIds: [work.id] });
  assert.equal(task.id, prepared.value.publicationTaskId);
  assert.deepEqual(task.targets, ["kugou", "qqmusic"]);
  const preview = await duringFileOperation("checksum", "planAlbums.preview", { operationId }, checkQueries);
  assert.equal(preview.ok, true, preview.error?.code);
  const { summaryHash } = preview.value;
  const authMethod = "internal.planAlbums.authorize";
  const authInput = { operationId, summaryHash, confirmed: true };
  const corrupted = await duringFileOperation("checksum", authMethod, authInput, async () => {
    await checkQueries();
    fs.writeFileSync(audio.file, Buffer.alloc(pcm.length));
  });
  assert.ok(["ASSET_MISSING_OR_CORRUPT", "PUBLICATION_PREPARATION_CHANGED"].includes(corrupted.error?.code));
  assert.equal((await checked("internal.planAlbums.context", { operationId })).operation.state, "prepared");
  fs.writeFileSync(audio.file, pcm);
  const authorized = await duringFileOperation("checksum", authMethod, authInput, checkQueries);
  assert.equal(authorized.ok, true, authorized.error?.code);
  assert.equal(authorized.value.state, "authorized");
  const claimMethod = "internal.planAlbums.claim";
  const claimInput = { operationId, summaryHash };
  let secondClaim;
  const claimed = await duringFileOperation("checksum", claimMethod, claimInput, async () => {
    secondClaim = call(claimMethod, claimInput);
    await checkQueries();
  });
  const competing = await withDeadline(secondClaim, 7000, "The second album claim did not return");
  assert.equal([claimed, competing].filter(row => row.ok).length, 1);
  assert.equal((claimed.ok ? competing : claimed).error?.code, "ALBUM_RECONCILE_REQUIRED");

  const active = await duringFileOperation("checksum", "internal.planAlbums.activateAppend", { operationId }, checkQueries);
  assert.equal(active.ok, true, active.error?.code);
  assert.equal(active.value.publicationTaskId, prepared.value.publicationTaskId);
  const stopped = await duringFileOperation("checksum", "internal.planAlbums.activateAppend", { operationId }, async () => {
    await checked("planCenter.stop", { runId: run.id });
  });
  assert.equal(stopped.error?.code, "STOP_REQUESTED");
  const durable = await checked("internal.planAlbums.context", { operationId });
  assert.equal(durable.operation.state, "dispatching");
  assert.equal(durable.operation.authorizationHash, summaryHash);
  await checked("internal.close");
});

test("Tencent manual scope verifies and copies WAV outside the Core writer, then rechecks the task", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, task, accountId, audio, pcm } = await seedTencentPublication(root);
  const request = { workId: work.id, publicationTaskId: task.id, accountId };
  const original = resolveTmeAiPrepareScope(studio, request);
  studio.close();
  const { call, checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix,
    path.join(root, "downloads"), [audio.file, original.upload.path]);
  await ready;
  const method = "internal.tmeAiPrepare.resolveScope";
  const create = { ...request, createDerivative: true };
  const inspected = await duringFileOperation("pcm-source", method, request, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
  });
  assert.deepEqual(inspected, { ok: true, value: original });
  assert.equal(fs.existsSync(original.upload.path), false);
  const revised = await duringFileOperation("copy", method, create, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    await checked("internal.unifiedPublish.update", { id: task.id, expectedRevision: task.revision,
      patch: { state: "blocked", reason: "FIXTURE_STATE_CHANGED" } });
  });
  assert.equal(revised.error?.code, "PUBLICATION_PREPARATION_CHANGED");
  assert.equal(fs.existsSync(original.upload.path), false);
  assert.deepEqual(fs.readdirSync(path.dirname(original.upload.path)), []);

  let concurrent;
  const prepared = await duringFileOperation("copy", method, create, async () => {
    concurrent = call(method, create);
    await checked("publicationTasks.page", taskInput);
  });
  const reused = await withDeadline(concurrent, 5000, "The competing scope did not return");
  assert.deepEqual(prepared, { ok: true, value: original });
  assert.deepEqual(reused, prepared);
  assert.deepEqual(fs.readFileSync(original.upload.path), pcm);
  assert.deepEqual(fs.readdirSync(path.dirname(original.upload.path)), [path.basename(original.upload.path)]);

  const existing = await duringFileOperation("checksum-derived", method, request, async () => {
    await checked("snapshot.revision", {});
    await checked("publicationTasks.page", taskInput);
  });
  assert.deepEqual(existing, prepared);

  const stale = await duringFileOperation("checksum-derived", method, request, async () => {
    await checked("snapshot.revision", {});
    fs.writeFileSync(original.upload.path, Buffer.alloc(pcm.length));
  });
  assert.ok(["PUBLICATION_PREPARATION_CHANGED", "UPLOAD_PATH_SCOPE"].includes(stale.error?.code));
  assert.equal((await call(method, create)).error?.code, "UPLOAD_PATH_SCOPE");
  assert.deepEqual(fs.readFileSync(original.upload.path), Buffer.alloc(pcm.length));
  await checked("internal.close");
});

test("final Tencent submission inspection verifies current assets without holding the Core writer", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, task, accountId, audio, pcm } = await seedTencentPublication(root);
  studio.close();
  const { call, checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix,
    path.join(root, "downloads"), audio.file);
  await ready;
  const method = "internal.tmeAiSubmission.inspectWork";
  const input = { workId: work.id, publicationTaskId: task.id, accountId };
  const result = await duringFileOperation("checksum", method, input, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
  });
  assert.equal(result.ok, true, result.error?.code);
  assert.equal(result.value.materials.audio, true);
  assert.equal(result.value.readyForNative, false);
  assert.ok(result.value.reasons.includes("PREPARATION_REQUIRED"));
  assert.equal((await call(method, { ...input, accountId: randomUUID() })).error?.code, "SUBMISSION_ACCOUNT_SCOPE");
  const changed = await duringFileOperation("checksum", method, input, async () => {
    await checked("publicationTasks.page", taskInput);
    fs.writeFileSync(audio.file, Buffer.alloc(pcm.length));
  });
  assert.equal(changed.error?.code, "PUBLICATION_PREPARATION_CHANGED");
  await checked("internal.close");
});

test("final Tencent write claims keep Core responsive and preserve consent and immutable receipt scope", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, task, accountId, audio, pcm } = await seedTencentPublication(root);
  const lyric = studio.lyricService().forWork(studio.get("works", work.id));
  studio.lyricService().confirm({ workId: work.id, versionId: lyric.versionId, plainHash: lyric.plainHash,
    audioHash: audio.sha256, confirmed: true });
  const { variant, prepareOnly, ...scope } = resolveTmeAiPrepareScope(studio, {
    workId: work.id, publicationTaskId: task.id, accountId, createDerivative: true,
  });
  const subjectType = "official_visible_binding_fingerprint", kugouId = "12345";
  const qqDisplayName = "合成账号", artistName = scope.metadata.artistName;
  const subjectHash = createHash("sha256").update(JSON.stringify({ subjectType, kugouId, qqDisplayName, artistName })).digest("hex");
  studio.repo.save("accounts", { ...studio.repo.get("accounts", accountId), remoteSubject: subjectHash });
  const observedAt = studio.now().toISOString();
  const identity = { subjectType, subjectHash, kugouId, qqDisplayName, artistName, observedAt, evidenceHash: "a".repeat(64) };
  const binding = { pid: 23, handle: "101", started: observedAt };
  const grantId = randomUUID(), prepareJobId = randomUUID(), sessionId = randomUUID(), termsText = "合成条款";
  const termsHash = createHash("sha256").update(termsText).digest("hex");
  studio.repo.save("settings", { id: "tme-ai-prepare:grant:" + grantId, value: { id: grantId, revision: 1, scopeSource: "current-work",
    input: { ...scope, id: grantId, identity, binding, consent: true } } });
  const preparation = { id: "tme-ai-prepare:job:" + prepareJobId, value: { id: prepareJobId, grantId, workId: work.id,
    state: "awaiting_terms_review", terms: { termsText, termsHash }, localAlbumSnapshot: { localVerified: true } } };
  studio.repo.save("settings", preparation);
  studio.close();

  const { call, checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix,
    path.join(root, "downloads"), [audio.file, scope.upload.path]);
  await ready;
  const method = "internal.tmeAiSubmission.";
  const snapshot = () => ({ identity, binding, observedAt: new Date().toISOString(), evidenceHash: "b".repeat(64),
    mode: "ai_authorization", modeText: "合成条款", visibleSubmitButton: true, termsText, termsHash });
  const checkQueries = async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    await checked("publicationTasks.page", taskInput);
  };
  const replaceTerms = value => {
    const repo = new Repository(path.join(root, "production", "library.sqlite"));
    try { repo.save("settings", { ...preparation, value: { ...preparation.value, terms: value } }); }
    finally { repo.close(); }
  };
  const review = await duringFileOperation("checksum", method + "review", { prepareJobId, sessionId,
    contract: { available: true, reasons: [], transport: "offline-fixture" }, snapshot: snapshot() }, checkQueries);
  assert.equal(review.ok, true, review.error?.code);
  const id = review.value.id;
  const listed = await duringFileOperation("checksum", method + "listPublic", {
    workId: work.id, publicationTaskId: task.id, accountId,
  }, checkQueries);
  assert.equal(listed.ok, true, listed.error?.code);
  assert.deepEqual(listed.value.map(row => row.id), [id]);
  const current = async () => (await checked(method + "context", { id })).job;
  const approvalInput = { id, expectedRevision: review.value.revision, sessionId, termsHash, consent: true, rightsConfirmed: true };
  assert.equal((await call(method + "authorize", { ...approvalInput, consent: false })).ok, false);
  const stale = await duringFileOperation("checksum", method + "authorize", approvalInput, async () => {
    await checkQueries();
    replaceTerms({ termsText: "其他条款", termsHash: "d".repeat(64) });
  });
  assert.equal(stale.error?.code, "SUBMISSION_SCOPE_CHANGED");
  assert.equal((await current()).state, "reviewed");
  replaceTerms(preparation.value.terms);
  const approval = await duringFileOperation("checksum", method + "authorize", approvalInput, checkQueries);
  assert.equal(approval.ok, true, approval.error?.code);
  const accept = await duringFileOperation("checksum", method + "claim", {
    id, sessionId, expectedRevision: approval.value.revision, phase: "accept", snapshot: snapshot(),
  }, checkQueries);
  assert.equal(accept.ok, true, accept.error?.code);
  const accepted = await duringFileOperation("checksum-derived", method + "record", { id, operationId: accept.value.operation.id,
    result: { status: "accepted", scopeHash: review.value.scopeHash, snapshot: snapshot() } }, checkQueries);
  assert.equal(accepted.ok, true, accepted.error?.code);
  const submit = { id, sessionId, expectedRevision: accepted.value.revision, phase: "submit", snapshot: snapshot() };
  let competing;
  const claimed = await duringFileOperation("checksum", method + "claim", submit, async () => {
    competing = call(method + "claim", submit);
    await checkQueries();
  });
  const other = await withDeadline(competing, 7000, "The competing submission claim did not return");
  assert.equal([claimed, other].filter(row => row.ok).length, 1);
  assert.equal((claimed.ok ? other : claimed).error?.code, "REVISION_CONFLICT");
  const intent = (claimed.ok ? claimed : other).value.operation;
  assert.equal((await current()).submissionByClient, false);

  fs.writeFileSync(audio.file, Buffer.alloc(pcm.length));
  const receipt = { source: "official-tencent-review-record", entityType: "song", remoteId: "fixture-song",
    title: scope.metadata.title, artistName, status: "reviewing", subjectHash, scopeHash: intent.scopeHash,
    submittedAt: intent.createdAt, observedAt: new Date().toISOString(), evidenceHash: "c".repeat(64),
    url: "https://y.tencentmusic.com/#/user/manage/fixture" };
  const result = await checked(method + "record", { id, operationId: intent.id, result: { status: "reviewing", receipt } });
  assert.equal(result.state, "reviewing");
  assert.equal(result.submissionByClient, true);
  assert.equal(result.remoteId, "fixture-song");
  await checked("internal.close");
});

test("Tencent scoped authorization leaves Core responsive and commits its account, grant and publication together", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, task, accountId, audio, pcm } = await seedTencentPublication(root);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  const { variant, prepareOnly, ...material } = resolveTmeAiPrepareScope(studio, {
    workId: work.id, publicationTaskId: task.id, accountId, createDerivative: true,
  });
  const account = studio.repo.get("accounts", accountId);
  studio.repo.save("accounts", { ...account, remoteSubject: undefined });
  studio.close();
  const subjectType = "official_visible_binding_fingerprint", kugouId = "12345";
  const artistName = material.metadata.artistName, qqDisplayName = artistName;
  const subjectHash = createHash("sha256").update(JSON.stringify({ subjectType, kugouId, qqDisplayName, artistName })).digest("hex");
  const observedAt = new Date().toISOString();
  const grant = { ...material, id: randomUUID(), consent: true,
    identity: { subjectType, subjectHash, kugouId, qqDisplayName, artistName, observedAt, evidenceHash: "a".repeat(64) },
    binding: { transport: "cloud-playwright", sessionId: randomUUID(), pageId: randomUUID(), started: observedAt },
  };
  const { call, checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix,
    downloads, [audio.file, material.upload.path]);
  await ready;
  const method = "internal.tmeAiPrepare.registerScopedGrant";
  const input = { grant, accountId, publicationTaskId: task.id };
  const grantContext = () => call("internal.tmeAiPrepare.grantContext", { id: grant.id });
  const currentTask = async () => (await checked("publicationPipeline.byWorks", { workIds: [work.id] }))
    .find(row => row.id === task.id);

  const stale = await duringFileOperation("checksum", method, input, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    await checked("internal.unifiedPublish.update", { id: task.id, expectedRevision: task.revision,
      patch: { state: "blocked", reason: "FIXTURE_STATE_CHANGED" } });
  });
  assert.equal(stale.error?.code, "PUBLICATION_PREPARATION_CHANGED");
  assert.equal((await grantContext()).error?.code, "NOT_FOUND");
  assert.equal((await currentTask()).materialSnapshot.account.identityHash, task.materialSnapshot.account.identityHash);

  const corrupted = await duringFileOperation("checksum-derived", method, input, async () => {
    assert.equal((await grantContext()).error?.code, "NOT_FOUND");
    fs.writeFileSync(material.upload.path, Buffer.alloc(pcm.length));
  });
  assert.ok(["UPLOAD_PATH_SCOPE", "PUBLICATION_PREPARATION_CHANGED"].includes(corrupted.error?.code));
  assert.equal((await grantContext()).error?.code, "NOT_FOUND");
  fs.writeFileSync(material.upload.path, pcm);

  const existingTask = await currentTask();
  const interrupted = await duringFileOperation("copy", method, input, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    await checked("internal.unifiedPublish.update", { id: task.id, expectedRevision: existingTask.revision,
      patch: { state: "blocked", reason: "FIXTURE_CHANGED_DURING_ARCHIVE" } });
  });
  assert.equal(interrupted.error?.code, "PUBLICATION_PREPARATION_CHANGED");
  assert.equal((await grantContext()).error?.code, "NOT_FOUND");
  assert.equal((await currentTask()).materialSnapshot.account.identityHash, task.materialSnapshot.account.identityHash);

  let retry;
  const saved = await duringFileOperation("checksum", method, input, async () => {
    retry = call(method, input);
    await checked("publicationTasks.page", taskInput);
    assert.equal((await grantContext()).error?.code, "NOT_FOUND");
  });
  assert.equal(saved.ok, true, saved.error?.code);
  const retried = await withDeadline(retry, 7000, "The repeated authorization did not return");
  assert.equal(retried.ok, true, retried.error?.code);
  assert.equal(retried.value.id, saved.value.id);
  assert.equal((await grantContext()).value.scopeSource, "current-work");
  const expectedIdentity = createHash("sha256").update(JSON.stringify({ provider: "tme", subject: subjectHash })).digest("hex");
  assert.equal((await currentTask()).materialSnapshot.account.identityHash, expectedIdentity);
  const wavFiles = fs.readdirSync(downloads,{recursive:true}).filter(file=>file.endsWith(".wav"));
  assert.equal(wavFiles.length,1);
  assert.deepEqual(fs.readFileSync(path.join(downloads,wavFiles[0])),pcm);

  const startMethod = "internal.tmeAiPrepare.start";
  const startInput = { grantId: grant.id, expectedRevision: 1, identity: grant.identity, binding: grant.binding };
  const damagedStart = await duringFileOperation("checksum-derived", startMethod, startInput, async () => {
    await checked("snapshot.revision", {});
    fs.writeFileSync(material.upload.path, Buffer.alloc(pcm.length));
  });
  assert.ok(["UPLOAD_PATH_SCOPE", "PUBLICATION_PREPARATION_CHANGED"].includes(damagedStart.error?.code));
  assert.deepEqual((await checked("internal.tmeAiPrepare.listPublic")).jobs, []);
  fs.writeFileSync(material.upload.path, pcm);

  let secondStart;
  const started = await duringFileOperation("checksum", startMethod, startInput, async () => {
    secondStart = call(startMethod, startInput);
    await checked("planCenter.dashboard", planInput);
  });
  assert.equal(started.ok, true, started.error?.code);
  const sameJob = await withDeadline(secondStart, 7000, "The repeated start did not return");
  assert.equal(sameJob.ok, true, sameJob.error?.code);
  assert.equal(sameJob.value.id, started.value.id);
  assert.equal(started.value.state, "ready");
  assert.equal((await checked("internal.tmeAiPrepare.listPublic")).jobs.length, 1);

  const before = { identity: grant.identity, binding: grant.binding, observedAt: new Date().toISOString(),
    evidenceHash: "b".repeat(64), mode: "intake", modeText: "合成准备页", visibleSubmitButton: false };
  const claimInput = { id: started.value.id, expectedRevision: started.value.revision, step: "locate_intake", before };
  const claimMethod = "internal.tmeAiPrepare.claim";
  let competingClaim;
  const claim = await duringFileOperation("checksum", claimMethod, claimInput, async () => {
    competingClaim = call(claimMethod, claimInput);
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
  });
  const competed = await withDeadline(competingClaim, 7000, "The competing preparation claim did not return");
  assert.equal([claim, competed].filter(result => result.ok).length, 1);
  assert.equal((claim.ok ? competed : claim).error?.code, "REVISION_CONFLICT");
  const claimed = (claim.ok ? claim : competed).value;
  assert.equal(claimed.job.state, "dispatching");

  const recordInput = { id: claimed.job.id, operationId: claimed.operation.id,
    result: { status: "verified_existing", snapshot: { ...before, observedAt: new Date().toISOString() } } };
  const recordMethod = "internal.tmeAiPrepare.record";
  const invalid = await duringFileOperation("checksum-derived", recordMethod, recordInput, async () => {
    await checked("snapshot.revision", {});
    fs.writeFileSync(material.upload.path, Buffer.alloc(pcm.length));
  });
  assert.ok(["UPLOAD_HASH_CHANGED", "PUBLICATION_PREPARATION_CHANGED"].includes(invalid.error?.code));
  assert.equal((await checked("internal.tmeAiPrepare.contextPublic", { id: claimed.job.id })).job.state, "dispatching");
  fs.writeFileSync(material.upload.path, pcm);

  const recorded = await duringFileOperation("checksum", recordMethod, recordInput, async () => {
    await checked("snapshot.revision", {});
    await checked("publicationTasks.page", taskInput);
  });
  assert.equal(recorded.ok, true, recorded.error?.code);
  assert.equal(recorded.value.step, "upload_audio");
  const upload = await checked(claimMethod, {
    ...claimInput, expectedRevision: recorded.value.revision, step: recorded.value.step,
  });
  const snapshot = { ...before, observedAt: new Date().toISOString() };
  fs.writeFileSync(material.upload.path, Buffer.alloc(pcm.length));
  assert.deepEqual(await checked(recordMethod, recordInput), upload.job);
  const uncertain = await checked(recordMethod, { id: claimed.job.id, operationId: upload.operation.id,
    result: { status: "unknown", snapshot, reason: "FIXTURE_NATIVE_OUTCOME_UNKNOWN" } });
  assert.equal(uncertain.state, "reconcile_required");
  assert.equal(uncertain.reason, "FIXTURE_NATIVE_OUTCOME_UNKNOWN");
  await checked("internal.close");
});

test("Tencent preparation still starts an older grant with a trailing PCM byte", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, task, accountId, audio, pcm } = await seedTencentPublication(root);
  const { variant, prepareOnly, publicationTaskId, accountId: scopedAccount, ...material } = resolveTmeAiPrepareScope(studio, {
    workId: work.id, publicationTaskId: task.id, accountId, createDerivative: true,
  });
  const legacyPcm = Buffer.concat([pcm, Buffer.alloc(1)]);
  legacyPcm.writeUInt32LE(legacyPcm.length - 8, 4);
  fs.writeFileSync(material.upload.path, legacyPcm);
  const artistName = material.metadata.artistName, qqDisplayName = artistName, kugouId = "12345";
  const subjectType = "official_visible_binding_fingerprint";
  const subjectHash = createHash("sha256").update(JSON.stringify({ subjectType, kugouId, qqDisplayName, artistName })).digest("hex");
  const observedAt = new Date().toISOString();
  const grant = { ...material, id: randomUUID(), consent: true,
    identity: { subjectType, subjectHash, kugouId, qqDisplayName, artistName, observedAt, evidenceHash: "a".repeat(64) },
    binding: { transport: "cloud-playwright", sessionId: randomUUID(), pageId: randomUUID(), started: observedAt },
    upload: { ...material.upload, sha256: createHash("sha256").update(legacyPcm).digest("hex") },
  };
  studio.close();
  const { checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix,
    path.join(root,"downloads"), [audio.file, material.upload.path]);
  await ready;
  await checked("internal.tmeAiPrepare.registerGrant", grant);
  const started = await duringFileOperation("checksum-derived", "internal.tmeAiPrepare.start", {
    grantId: grant.id, expectedRevision: 1, identity: grant.identity, binding: grant.binding,
  }, async () => { await checked("planCenter.dashboard", planInput); });
  assert.equal(started.ok, true, started.error?.code);
  assert.equal(started.value.state, "ready");
  await checked("internal.close");
});

test("Tencent claim, preparation context and terms linkage verify files outside the Core writer", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const { studio, work, task, accountId, audio, pcm } = await seedTencentPublication(root);
  const subjectHash = "a".repeat(64);
  const { variant, prepareOnly, ...material } = resolveTmeAiPrepareScope(studio, { workId: work.id, publicationTaskId: task.id, accountId, createDerivative: true });
  const grantId = randomUUID(), prepareJobId = randomUUID(), submissionJobId = randomUUID();
  const termsText = "合成条款", termsHash = createHash("sha256").update(termsText).digest("hex");
  studio.repo.save("settings", { id: "tme-ai-prepare:grant:" + grantId, value: {
    id: grantId, revision: 1, scopeSource: "current-work", input: { ...material, id: grantId, identity: { subjectHash } },
  } });
  studio.repo.save("settings", { id: "tme-ai-prepare:job:" + prepareJobId, value: {
    id: prepareJobId, grantId, workId: work.id, state: "awaiting_terms_review", terms: { termsText, termsHash },
  } });
  studio.repo.save("settings", { id: "tme-ai-submission:" + submissionJobId, value: {
    id: submissionJobId, workId: work.id, prepareJobId, state: "reviewed", termsHash,
  } });
  studio.close();

  const { call, checked, ready, duringFileOperation } = startFixtureCore(t, root, prefix, path.join(root,"downloads"), [audio.file, material.upload.path]);
  await ready;
  const method = "internal.unifiedPublish.";
  const request = { id: task.id, expectedRevision: task.revision };
  let revised;
  const outdated = await duringFileOperation("checksum", method + "claim", request, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    revised = await checked(method + "update", { ...request, patch: { state: "blocked", reason: "FIXTURE_STATE_CHANGED" } });
  });
  assert.equal(outdated.error?.code, "REVISION_CONFLICT");
  assert.equal(revised.dispatchedAt, undefined);

  const updated = { id: task.id, expectedRevision: revised.revision };
  let competingClaim;
  const claim = await duringFileOperation("checksum", method + "claim", updated, async () => {
    competingClaim = call(method + "claim", updated);
    await checked("snapshot.revision", {});
  });
  const competing = await withDeadline(competingClaim, 5000, "The competing Tencent claim did not return");
  assert.equal([claim, competing].filter(result => result.ok).length, 1);
  assert.equal((claim.ok ? competing : claim).error?.code, "REVISION_CONFLICT");
  const claimed = claim.ok ? claim.value : competing.value;
  assert.equal(claimed.state, "preparing");

  const context = await duringFileOperation("checksum-derived", method + "prepareContext", { id: task.id }, async () => {
    await checked("snapshot.revision", {});
    await checked("publicationTasks.page", taskInput);
  });
  assert.equal(context.ok, true, context.error?.code);
  assert.equal(context.value.grant.id, grantId);
  assert.equal(context.value.job.id, prepareJobId);

  const manualContext = await duringFileOperation("checksum", "internal.tmeAiPrepare.context", { id: prepareJobId }, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
  });
  assert.equal(manualContext.ok, true, manualContext.error?.code);
  assert.equal(manualContext.value.sourceAudioPath, audio.file);
  assert.equal(manualContext.value.lyricsText, "合成歌词");
  const corruptAudio = await duringFileOperation("checksum", "internal.tmeAiPrepare.context", { id: prepareJobId }, async () => {
    await checked("snapshot.revision", {});
    fs.writeFileSync(audio.file, Buffer.alloc(pcm.length));
  });
  assert.equal(corruptAudio.error?.code, "ASSET_MISSING_OR_CORRUPT");
  fs.writeFileSync(audio.file, pcm);

  const staleContext = await duringFileOperation("checksum-derived", method + "prepareContext", { id: task.id }, async () => {
    fs.writeFileSync(material.upload.path, Buffer.alloc(pcm.length));
    await checked("snapshot.revision", {});
  });
  assert.equal(staleContext.error?.code, "PUBLICATION_PREPARATION_CHANGED");
  fs.writeFileSync(material.upload.path, pcm);

  const reviewed = await duringFileOperation("checksum", method + "linkReviewed", {
    id: task.id, expectedRevision: claimed.revision, prepareJobId, submissionJobId,
  }, async () => { await checked("snapshot.revision", {}); });
  assert.equal(reviewed.ok, true, reviewed.error?.code);
  assert.equal(reviewed.value.state, "awaiting_confirmation");
  assert.equal(reviewed.value.dispatchedAt, claimed.dispatchedAt);
  assert.equal(reviewed.value.reason, "TERMS_CONFIRMATION_REQUIRED");
  await checked("internal.close");
});

test("workflow publication verification leaves Core responsive, with no dispatch after stop", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  const studio = new Studio(root, "production");
  const { accountId, artistId } = seedAccount(studio);
  studio.repo.save("artists", { id: artistId, name: "合成歌手", revision: 1 });
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  setDownloadAccount(studio.repo, { expectedRevision: 1, accountId });
  function fileAsset(text, kind, ext) {
    const bytes = Buffer.from(text);
    const sha256 = createHash("sha256").update(bytes).digest("hex"), id = randomUUID();
    const file = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + "." + ext);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    studio.repo.save("assets", { id, sha256, bytes: bytes.length, kind, ext, mime: kind === "audio" ? "audio/wav" : "image/png" });
    return { id, file, sha256 };
  }
  const audio = fileAsset("synthetic audio for publication", "audio", "wav");
  const cover = fileAsset("synthetic cover for publication", "image", "png");
  const center = studio.planCenterService(), store = new CenterStore(studio.repo);
  function startInput(title) {
    const id = randomUUID(), plan = center.save({ expectedRevision: null, plan: {
      id, artistId, title, songType: "vocal", schedule: { kind: "once", date: "2099-01-01", localTime: "10:00" },
      material: { source: "creation" }, creationDraft: { title, lyrics: "合成歌词", style: "民谣" },
      outputs: { lyrics: true, cover: false, music: false }, music: { route: "manual" }, text: {},
    } });
    return { id, expectedRevision: plan.revision, summaryHash: center.preview({ id }).summaryHash,
      requestId: randomUUID(), source: "manual" };
  }
  function preparePublication(title, additional = []) {
    const run = center.run(startInput(title)), workId = randomUUID();
    const [item] = store.all("item", { field: "runId", values: [run.id] });
    studio.repo.save("works", { id: workId, artistId, revision: 1, title, lyrics: "合成歌词", ai: "generated",
      selectedAudioVariant: "A", assets: { audio_A: audio.id, cover: cover.id } });
    const { creationDraft, ...original } = run.snapshot;
    const publications = [{ platform: "fanqie", accountId, accountKey: "a".repeat(64), configurationHash: "b".repeat(64) }, ...additional];
    const publishNodes = publications.map(target => "publish:" + target.platform);
    const workflow = { accountId, mode: "musician", inspiration: "", maxRewrites: 0, publications,
      graph: { nodes: ["text:deepseek", "music:yourmusic", ...publishNodes], edges: [
        { from: "text:deepseek", to: "music:yourmusic" }, ...publishNodes.map(to => ({ from: "music:yourmusic", to })),
      ] } };
    store.put("run", { ...run, state: "waiting", snapshot: { ...original, workflow, material: { ...original.material, source: "workflow" },
      outputs: { lyrics: true, music: true, cover: true }, authorization: { text: true, music: true, publish: true },
      workflowSnapshot: { accountName: "合成创作账号", template: null, artist: {
        singer: "合成歌手", lyricist: "合成作者", composer: "合成作者", contractMode: "exclusive", timbreWeight: 50, styleWeight: 50,
      } },
      routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } } } });
    store.put("item", { ...item, workId, state: "waiting_publication", selectedVersion: "A", versions: [{ version: "A", assetId: audio.id, sha256: audio.sha256 }] });
    for (const stage of ["lyric_write", "music_submit", "music_assets", "cover", "materials"]) {
      const id = item.id + ":" + stage;
      store.put("stage", { id, itemId: item.id, runId: run.id, stage, ordinal: 1, idempotencyKey: id, requestHash: id,
        state: "succeeded", createdAt: item.createdAt, updatedAt: item.updatedAt });
    }
    return { run, workId };
  }
  const { run } = preparePublication("合成发布");
  const tmeId = randomUUID(), qishuiId = randomUUID();
  studio.repo.save("accounts", { id: tmeId, name: "合成腾讯账号", provider: "tme" });
  studio.repo.save("accounts", { id: qishuiId, name: "合成汽水账号", provider: "qishui" });
  const mixed = preparePublication("合成多平台发布", [
    { platform: "qqmusic", accountId: tmeId }, { platform: "qishui", accountId: qishuiId },
  ]);
  const otherInput = startInput("不相关的归档计划");
  const otherWorkId = randomUUID(), otherAudio = fileAsset("independent synthetic audio", "audio", "wav");
  studio.repo.save("works", { id: otherWorkId, artistId, revision: 1, title: "不相关的归档计划", lyrics: "合成歌词",
    assets: { audio_A: otherAudio.id } });
  studio.close();

  const { checked, duringFileOperation, ready } = startFixtureCore(t, root, prefix, downloads, audio.file);
  const paused = await duringFileOperation("checksum", "snapshot.revision", {}, async () => {
    await ready;
    assert.equal((await checked("planCenter.stop", { runId: run.id })).state, "stopped");
    await checked("planCenter.dashboard", planInput);
    await checked("publicationTasks.page", taskInput);
    const startedAt = performance.now();
    const other = await checked("planCenter.run", otherInput);
    const firstDetail = await checked("planCenter.runDetail", { runId: other.id });
    await checked("planCenter.bindWork", { itemId: firstDetail.items[0].id, workId: otherWorkId, expectedWorkRevision: 1 });
    await withDeadline((async () => {
      while (true) {
        const detail = await checked("planCenter.runDetail", { runId: other.id });
        if (detail.run.state === "completed") return;
        assert.notEqual(detail.run.state, "blocked", JSON.stringify(detail.items.map(item => item.reason)));
        await delay(20);
      }
    })(), 2400, "An independent plan could not settle while the publication checksum was held");
    t.diagnostic(`Independent plan completed while the publication checksum was held (${Math.round(performance.now() - startedAt)}ms)`);
  });
  assert.equal(paused.ok, true);
  await withDeadline((async () => {
    while (!(await checked("internal.planFanqie.list", {})).some(job => job.workId === mixed.workId)) {
      const detail = await checked("planCenter.runDetail", { runId: mixed.run.id });
      assert.notEqual(detail.run.state, "blocked", JSON.stringify(detail.items.map(item => item.reason)));
      await delay(20);
    }
  })(), 5000, "The unstopped multi-platform workflow did not commit");
  const repo = new Repository(path.join(root, "production", "library.sqlite"));
  try {
    assert.equal(repo.maybe("settings", "plan-workflow-publication:" + run.id)?.value?.dispatch, undefined);
    const dispatch = repo.get("settings", "plan-workflow-publication:" + mixed.run.id).value;
    assert.equal(dispatch.dispatch.tmeIds.length, 1);
    assert.equal(dispatch.dispatch.fanqieIds.length, 1);
    assert.equal(dispatch.qishui[0].workId, mixed.workId);
    assert.equal(dispatch.qishui[0].submitted, false);
    const jobs = repo.settingsByPrefix("plan-fanqie:");
    assert.deepEqual(jobs.map(row => row.value.id), dispatch.dispatch.fanqieIds);
    assert.equal(jobs[0].value.publicationRunId, mixed.run.id);
    const tme = repo.get("settings", "unified-publication:v1:" + dispatch.dispatch.tmeIds[0]).value;
    assert.equal(tme.publicationRunId, mixed.run.id);
    assert.equal(tme.workId, mixed.workId);
    assert.equal(new CenterStore(repo).get("run", run.id).state, "stopped");
  } finally { repo.close(); }
  await checked("internal.close");
});

test("Tencent preparation lists only the requested work, authorization or publication task", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const studio = new Studio(root, "production");
  const workId = randomUUID(), accountId = randomUUID(), publicationTaskId = randomUUID();
  const otherAccount = randomUUID(), otherTask = randomUUID();
  const current = randomUUID(), sibling = randomUUID(), legacy = randomUUID();
  function save(grantId, workId, scope = {}) {
    studio.repo.save("settings", { id: "tme-ai-prepare:grant:" + grantId, value: {
      id: grantId, revision: 1, input: { workId, ...scope, metadata: { title: "Synthetic title" },
        sourceAudio: { variant: "A" }, identity: { subjectType: "official_visible_binding_fingerprint",
          kugouId: "12345", qqDisplayName: "Synthetic account", artistName: "Synthetic artist" } },
    } });
    studio.repo.save("settings", { id: "tme-ai-prepare:job:" + grantId, value: {
      id: grantId, grantId, workId, revision: 1, state: "awaiting_terms_review",
      terms: { termsText: "Synthetic terms ".repeat(28), termsHash: "a".repeat(64) },
    } });
  }
  studio.repo.transaction(() => {
    for (let i = 0; i < 10_000; i++) save("unrelated-" + i, "other-work-" + i);
    for (const [id, ownerId] of [[publicationTaskId, accountId], [otherTask, otherAccount]]) {
      studio.repo.save("settings", { id: "unified-publication:v1:" + id, value: { id, workId, accountId: ownerId } });
    }
    save(current, workId, { publicationTaskId, accountId });
    save(sibling, workId, { publicationTaskId: otherTask, accountId: otherAccount });
    save(legacy, workId);
  });
  studio.close();
  const { call, checked, ready } = startFixtureCore(t, root, prefix, path.join(root, "downloads"));
  await ready;
  const method = "internal.tmeAiPrepare.listPublic";
  const ids = rows => rows.map(row => row.id);
  const work = await checked(method, { workId });
  assert.deepEqual(ids(work.grants), [current, sibling, legacy]);
  assert.deepEqual(ids(work.jobs), [current, sibling, legacy]);
  assert.equal(work.grants[2].publicationTaskId, undefined);
  const byGrant = await checked(method, { grantId: legacy });
  assert.deepEqual(ids(byGrant.grants), [legacy]);
  assert.deepEqual(ids(byGrant.jobs), [legacy]);
  const scope = { workId, publicationTaskId, accountId };
  const start = performance.now();
  const currentResult = await checked(method, scope);
  const ms = performance.now() - start;
  assert.deepEqual(ids(currentResult.grants), [current]);
  assert.deepEqual(ids(currentResult.jobs), [current]);
  assert.equal(currentResult.jobs[0].accountId, accountId);
  assert.deepEqual(await checked(method, { ...scope, grantId: sibling }), { grants: [], jobs: [] });
  assert.equal((await call(method, { ...scope, accountId: otherAccount })).ok, false);
  assert.equal((await call(method, { publicationTaskId })).ok, false);
  const bytes = Buffer.byteLength(JSON.stringify(currentResult));
  assert.ok(bytes < 2048);
  const all = await checked(method, {});
  assert.equal(all.grants.length, 10_003);
  assert.equal(all.jobs.length, 10_003);
  t.diagnostic(`Scoped IPC ${bytes} bytes / ${ms.toFixed(2)}ms, full history ${Buffer.byteLength(JSON.stringify(all))} bytes`);
  await checked("internal.close");
});

test("legacy publication material checks release Core and only commit current jobs", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  const studio = new Studio(root, "production");
  const { accountId, artistId } = seedAccount(studio);
  const tmeId = randomUUID();
  studio.repo.save("accounts", { id: tmeId, name: "合成腾讯账号", provider: "tme", remoteSubject: "a".repeat(64) });
  studio.repo.save("artists", { id: artistId, name: "合成歌手", revision: 1 });
  function importFixture(text, kind, ext) {
    const id = randomUUID(), bytes = Buffer.from(text), sha256 = createHash("sha256").update(bytes).digest("hex");
    const file = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + "." + ext);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    studio.repo.save("assets", { id, kind, ext, sha256, bytes: bytes.length, mime: kind === "audio" ? "audio/wav" : "image/png" });
    return { id, file, sha256, bytes };
  }
  const audio = importFixture("legacy synthetic audio", "audio", "wav");
  const cover = importFixture("legacy synthetic cover", "image", "png");
  const center = studio.planCenterService(), store = new CenterStore(studio.repo);
  const lyrics = "合成歌词";
  function prepare(title, targets, recording = audio) {
    const id = randomUUID(), workId = randomUUID();
    const draft = { id, artistId, title, songType: "vocal", schedule: { kind: "daily", localTime: "10:00" },
      material: { source: "manual" }, text: {}, music: { route: "manual" }, authorization: { publish: true }, ...targets };
    const plan = center.save({ expectedRevision: null, plan: draft });
    const run = center.run({ id, expectedRevision: plan.revision, summaryHash: center.preview({ id }).summaryHash,
      requestId: randomUUID(), source: "manual" });
    studio.repo.save("works", { id: workId, artistId, title, lyrics, revision: 1, ai: "generated", rights: "原创权益已核验",
      assets: { audio_A: recording.id, cover: cover.id } });
    const [item] = store.all("item", { field: "runId", values: [run.id] });
    store.put("item", { ...item, state: "waiting_publication", workId, selectedVersion: "A", material: { title, lyrics },
      versions: [{ version: "A", assetId: recording.id, sha256: recording.sha256 }],
      materials: { title, lyrics, coverAssetId: cover.id, audioAssetId: recording.id, selectedVersion: "A",
        rightsEvidenceId: "synthetic-rights", consistencyEvidenceId: "synthetic-consistency" } });
    store.put("run", { ...run, state: "waiting" });
    for (const stage of ["dot", "text_score", "materials"]) {
      const attemptId = item.id + ":" + stage;
      store.put("stage", { id: attemptId, itemId: item.id, runId: run.id, stage, ordinal: 1,
        idempotencyKey: attemptId, requestHash: attemptId, state: "succeeded", createdAt: item.createdAt, updatedAt: item.updatedAt });
    }
    return { run, item, workId };
  }
  const fanqie = { fanqie: { accountId, accountKey: "a".repeat(64), configurationHash: "b".repeat(64), materialsConsent: true } };
  const tme = { publishTargets: [{ platform: "qqmusic", accountId: tmeId, enabled: true, album: { mode: "existing", albumId: "fixture-album" } }] };
  const stopped = prepare("停止的旧番茄计划", fanqie);
  const completedFanqie = prepare("待发布的旧番茄计划", fanqie);
  const changedFanqie = prepare("核验期间被修改的旧番茄计划", fanqie);
  const completedTme = prepare("待发布的旧专辑计划", tme);
  const invalid = prepare("材料损坏的旧计划", fanqie, importFixture("damaged synthetic audio", "audio", "wav"));
  const invalidWork = studio.repo.get("works", invalid.workId);
  const invalidAsset = studio.repo.get("assets", invalidWork.assets.audio_A);
  const invalidPath = path.join(root, "media", "sha256", invalidAsset.sha256.slice(0, 2), invalidAsset.sha256 + ".wav");
  fs.writeFileSync(invalidPath, Buffer.alloc(invalidAsset.bytes));
  studio.close();

  const { call, checked, duringFileOperation, assertFilesIdle, ready } = startFixtureCore(t, root, prefix, downloads, audio.file);
  const paused = await duringFileOperation("checksum", "snapshot.revision", {}, async () => {
    await ready;
    assert.equal((await checked("planCenter.stop", { runId: stopped.run.id })).state, "stopped");
    await checked("planCenter.dashboard", planInput);
    await checked("publicationTasks.page", taskInput);
    const jobs = await checked("internal.planFanqie.list", {});
    assert.ok(!jobs.some(job => job.workId === stopped.workId || job.workId === completedFanqie.workId));
  });
  assert.equal(paused.ok, true);
  await withDeadline((async () => {
    while (true) {
      const jobs = await checked("internal.planFanqie.list", {});
      const links = await checked("planCenter.publicationStatus", {});
      if (jobs.some(job => job.workId === completedFanqie.workId && job.state === "ready") &&
        jobs.some(job => job.workId === changedFanqie.workId && job.state === "ready") &&
        jobs.some(job => job.workId === invalid.workId && job.state === "blocked") &&
        links.some(link => link.publicationTaskId && link.workId === completedTme.workId)) return;
      await delay(30);
    }
  })(), 6300, "The legacy plans did not settle their local publication entries");
  const jobs = await checked("internal.planFanqie.list", {});
  assert.ok(!jobs.some(job => job.workId === stopped.workId));
  const pending = await checked("internal.planFanqie.list", { pendingOnly: true });
  assert.deepEqual(new Set(pending.map(job => job.workId)), new Set([completedFanqie.workId, changedFanqie.workId]));
  await assertFilesIdle("checksum", 2200);

  const batch = { runId: completedFanqie.run.id };
  let competingClaim;
  const first = await duringFileOperation("checksum", "internal.planFanqie.claimBatch", batch, async () => {
    await checked("snapshot.revision", {});
    await checked("planCenter.dashboard", planInput);
    assert.equal((await checked("internal.planFanqie.list", {})).find(job => job.workId === completedFanqie.workId).state, "ready");
    competingClaim = call("internal.planFanqie.claimBatch", batch);
  });
  const second = await withDeadline(competingClaim, 5000, "Competing batch claim never completed");
  assert.equal([first, second].filter(result => result.ok).length, 1);
  const claimed = first.ok ? first.value : second.value;
  assert.equal((first.ok ? second : first).error?.code, "FANQIE_PLAN_NOT_READY");
  assert.equal(claimed.items[0].workId, completedFanqie.workId);

  const source = await duringFileOperation("checksum", "internal.fanqie.work", { workId: completedFanqie.workId, variant: "A" }, async () => {
    await checked("snapshot.revision", {});
    await checked("publicationTasks.page", taskInput);
  });
  assert.equal(source.ok, true, source.error?.code);
  assert.equal(source.value.fingerprint, claimed.items[0].fingerprint);

  const current = await duringFileOperation("checksum", "internal.planFanqie.currentBatch", { ...batch, workId: completedFanqie.workId }, async () => {
    assert.equal((await checked("planCenter.stop", batch)).state, "stopped");
  });
  assert.equal(current.error?.code, "STOP_REQUESTED");
  assert.equal((await checked("internal.planFanqie.list", {})).find(job => job.workId === completedFanqie.workId).state, "dispatching");

  const changed = await duringFileOperation("checksum", "internal.planFanqie.claimBatch", { runId: changedFanqie.run.id }, async () => {
    fs.writeFileSync(audio.file, Buffer.alloc(audio.bytes.length));
    await checked("snapshot.revision", {});
  });
  assert.match(changed.error?.code ?? "", /ASSET_MISSING_OR_CORRUPT|FANQIE_MATERIALS_CHANGED|FANQIE_WORK_CHANGED/);
  assert.equal((await checked("internal.planFanqie.list", {})).find(job => job.workId === changedFanqie.workId).state, "ready");
  await checked("internal.close");
});

test("a slow plan materials copy allows another plan to complete and the first to stop", async t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  const studio = new Studio(root, "production");
  const { accountId, artistId } = seedAccount(studio);
  studio.repo.save("artists", { id: artistId, name: "合成歌手", revision: 1 });
  setDownloadDirectory(studio.repo, { expectedRevision: 0, root: downloads });
  setDownloadAccount(studio.repo, { expectedRevision: 1, accountId });
  const bytes = Buffer.from("synthetic audio for plan archive");
  const sha256 = createHash("sha256").update(bytes).digest("hex"), assetId = randomUUID();
  const source = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + ".wav");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bytes);
  studio.repo.save("assets", { id: assetId, sha256, bytes: bytes.length, mime: "audio/wav", kind: "audio", ext: "wav" });
  const workId = randomUUID();
  studio.repo.save("works", { id: workId, artistId, revision: 1, title: "合成归档", assets: { audio_A: assetId } });
  const center = studio.planCenterService();
  function prepare(title) {
    const id = randomUUID(), plan = center.save({ expectedRevision: null, plan: {
      id, artistId, title, songType: "vocal", schedule: { kind: "once", date: "2099-01-01", localTime: "10:00" },
      material: { source: "creation" }, creationDraft: { title, lyrics: "合成歌词", style: "民谣" },
      outputs: { lyrics: true, cover: false, music: false }, music: { route: "manual" }, text: {},
    } });
    return { id, expectedRevision: plan.revision, summaryHash: center.preview({ id }).summaryHash,
      requestId: randomUUID(), source: "manual" };
  }
  const first = center.run(prepare("合成归档"));
  const store = new CenterStore(studio.repo);
  const item = store.all("item", { field: "runId", values: [first.id] })[0];
  center.bindWork({ itemId: item.id, workId, versions: [{ version: "A", assetId, sha256 }] });
  const second = center.run(prepare("另一个待执行计划"));
  const secondItem = store.all("item", { field: "runId", values: [second.id] })[0];
  const secondWorkId = randomUUID();
  studio.repo.save("works", { id: secondWorkId, artistId, revision: 1, title: "另一个待执行计划", lyrics: "合成歌词", assets: {} });
  center.bindWork({ itemId: secondItem.id, workId: secondWorkId, versions: [] });
  const resumed = center.claim({ runId: second.id, itemId: secondItem.id, stage: "materials" });
  const third = center.run(prepare("归档失败后重试"));
  const thirdItem = store.all("item", { field: "runId", values: [third.id] })[0];
  const retryBytes = Buffer.from("another synthetic WAV for retry");
  const retryHash = createHash("sha256").update(retryBytes).digest("hex");
  const retryFile = path.join(root, "media", "sha256", retryHash.slice(0, 2), retryHash + ".wav");
  fs.mkdirSync(path.dirname(retryFile), { recursive: true });
  fs.writeFileSync(retryFile, Buffer.alloc(retryBytes.length));
  const retryAsset = randomUUID(), retryWork = randomUUID();
  studio.repo.save("assets", { id: retryAsset, sha256: retryHash, bytes: retryBytes.length, mime: "audio/wav", kind: "audio", ext: "wav" });
  studio.repo.save("works", { id: retryWork, artistId, revision: 1, title: "归档失败后重试", assets: { audio_A: retryAsset } });
  center.bindWork({ itemId: thirdItem.id, workId: retryWork, versions: [{ version: "A", assetId: retryAsset, sha256: retryHash }] });
  studio.close();

  const { checked, duringFileOperation, ready } = startFixtureCore(t, root, prefix, downloads, source);
  const pause = duringFileOperation("copy", "snapshot.revision", {}, async () => {
    await ready;
    const stopped = await checked("planCenter.stop", { runId: first.id });
    assert.equal(stopped.state, "stopped");
    let detail;
    const started = performance.now();
    do {
      detail = await checked("planCenter.runDetail", { runId: second.id });
      assert.notEqual(detail.run.state, "blocked", JSON.stringify(detail.stageAttempts));
      if (detail.run.state !== "completed") await delay(15);
    } while (detail.run.state !== "completed" && performance.now() - started < 2500);
    assert.equal(detail.run.state, "completed");
    assert.equal(detail.stageAttempts.find(attempt => attempt.id === resumed.id)?.state, "succeeded");
    t.diagnostic(`independent plan settled with the original attempt while WAV copy was paused (${Math.round(performance.now() - started)}ms)`);
  });
  assert.equal((await pause).ok, true);
  await delay(50);
  const detail = await checked("planCenter.runDetail", { runId: first.id });
  assert.equal(detail.run.state, "stopped");
  assert.ok(!detail.stageAttempts.some(attempt => attempt.stage === "materials" && attempt.state === "succeeded"));
  async function waitFor(runId, state) {
    const deadline = performance.now() + 4000;
    let current;
    do {
      current = await checked("planCenter.runDetail", { runId });
      if (current.run.state === state) return current;
      await delay(20);
    } while (performance.now() < deadline);
    assert.fail(`Expected ${state}, got ${JSON.stringify(current.stageAttempts)}`);
  }
  const blocked = await waitFor(third.id, "blocked");
  const failed = blocked.stageAttempts.find(attempt => attempt.stage === "materials");
  assert.equal(failed.reason, "DOWNLOAD_WRITE_FAILED");
  fs.writeFileSync(retryFile, retryBytes);
  const retried = await checked("planCenter.retry", { attemptId: failed.id });
  assert.equal(retried.ordinal, 2);
  assert.equal((await waitFor(third.id, "completed")).stageAttempts.find(attempt => attempt.id === retried.id)?.state, "succeeded");
  await checked("internal.close");
});
