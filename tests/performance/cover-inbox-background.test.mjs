import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import sharp from "sharp";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from "./src/core/studio";
    export { recoverCoverImages, scanCoverInbox } from "./src/core/cover-inbox";
    export { createCoreRequestQueue } from "./src/core/request-queue";` },
  platform: "node", packages: "external", bundle: true, format: "cjs", write: false,
});
const runtime = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  runtime, runtime.exports, createRequire(import.meta.url), process.cwd(),
);
const { Studio, recoverCoverImages, scanCoverInbox, createCoreRequestQueue } = runtime.exports;
const prefix = "rainfall-core-perf-fixture-";

function fixture(t) {
  const root = createPerformanceFixture(prefix);
  const studio = new Studio(root, "production");
  t.after(() => { studio.close(); removePerformanceFixture(root, prefix); });
  return studio;
}

function saveWaiting(studio, entry) {
  studio.save("settings", { id: "cover-inbox:" + entry.requestId, value: entry });
}
function readEntry(studio, entry) {
  return studio.get("settings", "cover-inbox:" + entry.requestId).value;
}
function seedWaiting(studio) {
  const workId = randomUUID(), requestId = randomUUID();
  const directory = path.join(studio.root, "cover-inbox", workId, requestId);
  fs.mkdirSync(directory, { recursive: true });
  const entry = { workId, requestId, directory, state: "waiting", createdAt: studio.now().toISOString() };
  saveWaiting(studio, entry);
  return entry;
}
async function request(studio) {
  const work = studio.saveWork({ title: "隔离封面回归", artistId: studio.all("artists")[0].id,
    lyrics: "窗边下雨", story: "", prompt: "" });
  const receipt = await studio.call("cover.request", { workId: work.id, requestId: randomUUID(), brief: "" });
  const entry = await studio.call("cover.watch", { requestId: receipt.id });
  return { work, entry };
}
async function image(file, color = "#778899") {
  await sharp({ create: { width: 512, height: 512, channels: 3, background: color } }).png().toFile(file);
  const older = new Date(Date.now() - 5_000);
  await fs.promises.utimes(file, older, older);
}

test("empty cover directories use bounded asynchronous discovery and leave the Core queue available", { timeout: 15_000 }, async t => {
  const studio = fixture(t);
  const entries = studio.repo.transaction(() => Array.from({ length: 1000 }, () => seedWaiting(studio)));
  const later = seedWaiting(studio);
  studio.db.prepare("DELETE FROM settings WHERE id=?").run("cover-inbox:" + later.requestId);
  const scanStarted = Promise.withResolvers(), diskReady = Promise.withResolvers();
  const queue = createCoreRequestQueue();
  const pages = [];
  const readPage = studio.repo.settingsByIds.bind(studio.repo);
  t.mock.method(studio.repo, "settingsByIds", ids => { pages.push(ids.length); return readPage(ids); });
  const syncChecks = [];
  const base = path.join(studio.root, "cover-inbox") + path.sep;
  for (const name of ["existsSync", "lstatSync", "mkdirSync", "readdirSync"]) {
    const original = fs[name].bind(fs);
    t.mock.method(fs, name, (file, ...args) => {
      if (typeof file === "string" && file.startsWith(base)) syncChecks.push(name);
      return original(file, ...args);
    });
  }
  let current = true, appendDuringScan = false, laterReads = 0;
  const read = fs.promises.lstat.bind(fs.promises);
  let active = 0, maxActive = 0, candidateReads = 0;
  t.mock.method(fs.promises, "lstat", async (file, ...args) => {
    if (typeof file !== "string" || !file.startsWith(base)) return read(file, ...args);
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      if (file === path.join(entries[0].directory, "cover.png")) {
        scanStarted.resolve();
        await diskReady.promise;
        if (appendDuringScan) await queue.enqueue(() => saveWaiting(studio, later));
      }
      if (file === later.directory) laterReads++;
      if (/cover\.(png|jpg|jpeg|webp)$/.test(file)) candidateReads++;
      return await read(file, ...args);
    } finally { active--; }
  });
  const scanning = scanCoverInbox(studio, step => queue.enqueue(step), () => current);
  try {
    await scanStarted.promise;
    await queue.enqueue(() => {
      assert.equal(readEntry(studio, entries[0]).state, "waiting");
      current = false;
    });
  } finally {
    diskReady.resolve();
    await scanning;
  }
  assert.equal(syncChecks.length, 0);
  assert.ok(maxActive > 0 && maxActive <= 32, `unbounded filesystem calls: ${maxActive}`);
  assert.ok(candidateReads < entries.length, "workspace replacement must stop scheduling later batches");
  assert.deepEqual(pages, [128], "cancelled sweep reads only the first bounded page");
  current = true;
  appendDuringScan = true;
  await scanCoverInbox(studio, step => queue.enqueue(step), () => current);
  assert.equal(syncChecks.length, 0);
  assert.equal(laterReads, 0, "an entry inserted during discovery waits for the next sweep");
  assert.equal(pages.slice(1).reduce((sum, size) => sum + size, 0), entries.length);
  assert.ok(pages.every(size => size <= 128));
  assert.equal(studio.repo.coverInboxRows({ state: "waiting" }).length, entries.length + 1);
});

test("startup recovers dispatching covers across inbox states without decoding historical entries", t => {
  const studio = fixture(t);
  const waiting = seedWaiting(studio), superseded = seedWaiting(studio);
  saveWaiting(studio, { ...waiting, generation: { state: "dispatching" } });
  saveWaiting(studio, { ...superseded, state: "superseded", generation: { state: "dispatching" } });
  const insert = studio.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  studio.repo.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      const requestId = randomUUID(), id = "cover-inbox:" + requestId;
      const value = { ...waiting, requestId, state: "received", generation: { state: "downloaded" } };
      insert.run(id, JSON.stringify({ id, value }));
    }
  });
  const scopes = [], read = studio.repo.coverInboxDispatchingRows.bind(studio.repo);
  t.mock.method(studio.repo, "coverInboxDispatchingRows", () => {
    const rows = read();
    scopes.push(rows.length);
    return rows;
  });
  const prefixes = studio.repo.settingsByPrefix.bind(studio.repo);
  t.mock.method(studio.repo, "settingsByPrefix", (prefix, filter) => {
    assert.notEqual(prefix, "cover-inbox:");
    return prefixes(prefix, filter);
  });
  recoverCoverImages(studio);
  assert.deepEqual(scopes, [2]);
  assert.deepEqual(readEntry(studio, waiting).generation, { state: "unknown", reason: "IMAGE_OUTCOME_UNKNOWN" });
  const recovered = readEntry(studio, superseded);
  assert.deepEqual(recovered.generation, { state: "unknown", reason: "IMAGE_OUTCOME_UNKNOWN" });
  assert.equal(recovered.state, "superseded");
});

test("cover present during discovery is rejected if a second candidate appears before commit", async t => {
  const studio = fixture(t);
  const { work, entry } = await request(studio);
  const first = path.join(entry.directory, "cover.png"), second = path.join(entry.directory, "cover.jpg");
  await image(first);
  const handoff = studio.coverHandoff();
  const receive = handoff.receiveInboxImage.bind(handoff);
  t.mock.method(handoff, "receiveInboxImage", async (...args) => {
    await fs.promises.copyFile(first, second);
    return receive(...args);
  });
  const mocked = t.mock.method(studio, "coverHandoff", () => handoff);
  await scanCoverInbox(studio);
  assert.equal(readEntry(studio, entry).reason, "COVER_INBOX_MULTIPLE_IMAGES");
  assert.equal(studio.get("works", work.id).assets.cover, undefined);
  assert.deepEqual(handoff.list(work.id).receipts, []);
  mocked.mock.restore();
  await fs.promises.unlink(second);
  await scanCoverInbox(studio);
  const received = readEntry(studio, entry);
  assert.equal(received.state, "received");
  assert.equal(studio.get("works", work.id).assets.cover, received.assetId);
});

test("a replaced source is refused even when the replacement has identical bytes", async t => {
  const studio = fixture(t);
  const { work, entry } = await request(studio);
  const file = path.join(entry.directory, "cover.png");
  const replacement = path.join(entry.directory, "replacement.png");
  await image(file);
  await fs.promises.copyFile(file, replacement);
  const selectedPath = fs.realpathSync(file);
  const open = fs.promises.open.bind(fs.promises);
  let sourceOpenCount = 0;
  t.mock.method(fs.promises, "open", (file, ...args) => {
    if (file === selectedPath) sourceOpenCount++;
    return open(file, ...args);
  });
  const handoff = studio.coverHandoff();
  const receive = handoff.receiveInboxImage.bind(handoff);
  t.mock.method(handoff, "receiveInboxImage", async (...args) => {
    await fs.promises.unlink(file);
    await fs.promises.rename(replacement, file);
    return receive(...args);
  });
  t.mock.method(studio, "coverHandoff", () => handoff);
  await scanCoverInbox(studio);
  assert.equal(readEntry(studio, entry).reason, "SOURCE_CHANGED");
  assert.equal(sourceOpenCount, 0, "the replacement never becomes the import source");
  assert.equal(studio.get("works", work.id).assets.cover, undefined);
  assert.deepEqual(handoff.list(work.id).receipts, []);
});

test("discovery rejects a linked request directory", async t => {
  const studio = fixture(t);
  const entry = seedWaiting(studio);
  const outside = path.join(studio.root, "outside-cover-inbox");
  await fs.promises.mkdir(outside);
  await fs.promises.rmdir(entry.directory);
  try {
    await fs.promises.symlink(outside, entry.directory, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return t.skip("directory links unavailable");
    throw error;
  }
  await image(path.join(outside, "cover.png"));
  await scanCoverInbox(studio);
  const state = readEntry(studio, entry);
  assert.equal(state.state, "waiting");
  assert.equal(state.reason, "COVER_INBOX_LINK_REJECTED");
});
