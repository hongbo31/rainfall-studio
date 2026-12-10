import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from "./src/core/studio";
    export { createCoreRequestQueue } from "./src/core/request-queue";
  ` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const runtime = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  runtime, runtime.exports, require, process.cwd(),
);
const { Studio, createCoreRequestQueue } = runtime.exports;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

async function fixture(t) {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const studio = new Studio(root, "production");
  t.after(() => { studio.close(); removePerformanceFixture(root, prefix); });
  const work = studio.saveWork({ artistId: studio.all("artists")[0].id, title: "独立封面样本", story: "", prompt: "" });
  const request = await studio.call("cover.request", { workId: work.id, requestId: randomUUID(), brief: "测试" });
  const inbox = await studio.call("cover.watch", { requestId: request.id });
  const source = path.join(inbox.directory, "cover.png");
  const bytes = await makeImage("red");
  fs.writeFileSync(source, bytes);
  const queue = createCoreRequestQueue();
  const checkpoint = step => queue.enqueue(step, "cover.inbox.checkpoint");
  return { source, bytes, studio, request, checkpoint, work: () => studio.get("works", work.id),
    run: (options = {}, generated) => studio.coverHandoff().receiveInboxImage(source, work.id, request.id, generated,
      { checkpoint, select: true, ...options }),
    receipts: () => studio.coverHandoff().list(work.id).receipts,
    staged: () => fs.readdirSync(path.join(studio.root, "staging")).filter(name => name.startsWith("managed-import-")),
    managedPath: path.join(studio.root, "media", "sha256", digest(bytes).slice(0, 2), digest(bytes) + ".png"),
  };
}

function makeImage(background) {
  return sharp({ create: { width: 512, height: 512, channels: 3, background } }).png().toBuffer();
}

function pauseDecode(t) {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const decode = sharp.prototype.stats;
  t.mock.method(sharp.prototype, "stats", async function (...args) {
    started.resolve();
    await resume.promise;
    return decode.call(this, ...args);
  });
  t.after(resume.resolve);
  return { release: resume.resolve, started: started.promise };
}

async function duringDecode(t, x, change, options) {
  const gate = pauseDecode(t);
  const result = x.run(options);
  await Promise.race([gate.started, result.then(() => assert.fail("image was committed before decode finished"))]);
  try { await x.checkpoint(change); }
  finally { gate.release(); }
  return { result };
}

test("cover decode leaves the writer available and commits the asset, receipt and selection together", { timeout: 5000 }, async t => {
  const x = await fixture(t);
  const seen = [];
  const { result } = await duringDecode(t, x, async () => {
    const plans = await x.studio.call("planCenter.dashboard", { page: 1, query: "" });
    const tasks = await x.studio.call("publicationTasks.page", { page: 1, pageSize: 50 });
    assert.deepEqual(plans.rows, []);
    assert.deepEqual(tasks.tasks, []);
    x.studio.save("works", { ...x.work(), testNote: "not blocked" });
  }, {
    beforeReceive: sha256 => seen.push(sha256),
    afterReceive: receipt => {
      assert.equal(x.studio.db.inTransaction, true);
      assert.equal(x.receipts().at(-1).id, receipt.id);
      assert.equal(x.work().assets.cover, undefined);
    },
  });
  const receipt = await result;
  assert.deepEqual(seen, [digest(x.bytes)]);
  assert.equal(receipt.assetId, x.work().assets.cover);
  assert.equal(x.work().testNote, "not blocked");
  assert.deepEqual(fs.readFileSync(x.source), x.bytes);
  assert.deepEqual(fs.readFileSync(x.managedPath), x.bytes);
  assert.deepEqual(x.staged(), []);
  assert.equal((await x.run()).id, receipt.id);
  assert.equal(x.receipts().length, 1);
});

test("changing the original cover or competing selection while decoding cannot adopt stale bytes", { timeout: 5000 }, async t => {
  await t.test("source replacement", async sub => {
    const x = await fixture(sub);
    const replacement = await makeImage("blue");
    const { result } = await duringDecode(sub, x, () => fs.writeFileSync(x.source, replacement));
    await assert.rejects(result, /SOURCE_CHANGED/);
    assert.deepEqual(fs.readFileSync(x.source), replacement);
    assert.deepEqual(x.receipts(), []);
    assert.deepEqual(x.studio.all("assets"), []);
    assert.deepEqual(x.staged(), []);
  });
  await t.test("newer slot wins", async sub => {
    const x = await fixture(sub);
    const newer = randomUUID();
    const { result } = await duringDecode(sub, x, () => x.studio.save("works", { ...x.work(), assets: { cover: newer } }));
    await assert.rejects(result, /COVER_CONTEXT_CHANGED/);
    assert.equal(x.work().assets.cover, newer);
    assert.deepEqual(x.receipts(), []);
    assert.equal(fs.existsSync(x.managedPath), false);
    assert.deepEqual(x.staged(), []);
  });
});

test("failure to apply the inbox receipt rolls back its image and selection", { timeout: 5000 }, async t => {
  const x = await fixture(t);
  await assert.rejects(x.run({ afterReceive: () => { throw Error("STOP_REQUESTED"); } }), /STOP_REQUESTED/);
  assert.deepEqual(x.receipts(), []);
  assert.deepEqual(x.studio.all("assets"), []);
  assert.equal(x.work().assets.cover, undefined);
  assert.equal(fs.existsSync(x.managedPath), false);
  assert.deepEqual(x.staged(), []);
});

test("the file identity from discovery is checked before opening the source", { timeout: 5000 }, async t => {
  const x = await fixture(t);
  const { dev, ino, size, mtimeNs, ctimeNs } = fs.lstatSync(x.source, { bigint: true });
  const expectedSourceStamp = [dev, ino, size, mtimeNs, ctimeNs].join(":");
  fs.renameSync(x.source, x.source + ".previous");
  fs.writeFileSync(x.source, x.bytes);
  const open = fs.promises.open;
  t.mock.method(fs.promises, "open", (file, ...args) => {
    assert.notEqual(file, x.source, "the replacement must not be opened");
    return open(file, ...args);
  });
  await assert.rejects(x.run({ expectedSourceStamp }), /SOURCE_CHANGED/);
  assert.deepEqual(x.receipts(), []);
  assert.deepEqual(x.studio.all("assets"), []);
});

test("generated cover bytes must match their result and a manual request remains unselected", { timeout: 5000 }, async t => {
  const x = await fixture(t);
  const model = "synthetic-local-cover";
  await assert.rejects(x.run({ select: false }, { model, sha256: "0".repeat(64) }), /SOURCE_CHANGED/);
  assert.deepEqual(x.studio.all("assets"), []);
  assert.equal(fs.existsSync(x.managedPath), false);
  const receipt = await x.run({ select: false }, { model, sha256: digest(x.bytes) });
  assert.equal(receipt.generationVerified, true);
  assert.equal(receipt.provenance.model, model);
  assert.equal(x.work().assets.cover, undefined);
  assert.ok(x.work().assetHistory.includes(receipt.assetId));
});

test("closing the workspace during a cover decode removes its owned staging", { timeout: 5000 }, async t => {
  const x = await fixture(t);
  const { result } = await duringDecode(t, x, () => x.studio.close());
  await assert.rejects(result, /WORKSPACE_CHANGED/);
  assert.deepEqual(x.staged(), []);
  assert.equal(fs.existsSync(x.managedPath), false);
});
