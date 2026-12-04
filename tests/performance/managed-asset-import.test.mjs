import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import sharp from "sharp";
import test from "node:test";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const require = createRequire(import.meta.url);
const rootPath = process.cwd();
const source = buildSync({
  stdin: { resolveDir: rootPath, contents: `
    export { Studio } from "./src/core/studio";
    export { createCoreRequestQueue } from "./src/core/request-queue";
    export { importManagedFile } from "./src/core/managed-asset-import";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
}).outputFiles[0].text;
const module = { exports: {} };
compileFunction(source, ["module", "exports", "require", "__dirname"])(module, module.exports, require, rootPath);
const { Studio, createCoreRequestQueue, importManagedFile } = module.exports;
const sha256 = data => createHash("sha256").update(data).digest("hex");

function fixture(t) {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  const studio = new Studio(root, "production");
  const workId = randomUUID();
  studio.save("works", { id: workId, artistId: studio.all("artists")[0].id, title: "fixture", assets: {}, assetHistory: [] });
  const queue = createCoreRequestQueue();
  const checkpoint = step => queue.enqueue(step, "internal.import.checkpoint");
  const source = path.join(root, "original.bin");
  const staged = () => fs.readdirSync(path.join(root, "staging"), { withFileTypes: true, recursive: true }).length;
  t.after(() => {
    studio.close();
    removePerformanceFixture(root, prefix);
  });
  fs.mkdirSync(path.join(root, "staging"), { recursive: true });
  return { root, studio, workId, checkpoint, source, staged, work: () => studio.get("works", workId),
    run: (role = "rights", signal) => importManagedFile(studio, source, role, workId, checkpoint, signal) };
}

function pauseSourceOpen(t, source) {
  const started = Promise.withResolvers(), continueOpen = Promise.withResolvers();
  const open = fs.promises.open;
  t.mock.method(fs.promises, "open", async (file, ...args) => {
    if (file === source) {
      started.resolve();
      await continueOpen.promise;
    }
    return open(file, ...args);
  });
  t.after(() => continueOpen.resolve());
  return { started: started.promise, release: continueOpen.resolve };
}

test("a competing write completes during staged import and the late import preserves the current slot", { timeout: 5000 }, async t => {
  const x = fixture(t);
  fs.writeFileSync(x.source, "local rights evidence");
  const blocked = pauseSourceOpen(t, x.source);
  const operation = x.run();
  await Promise.race([blocked.started, operation.then(() => assert.fail("source read completed without entering the async pause"))]);
  try {
    await x.checkpoint(() => x.studio.save("works", { ...x.work(), title: "edited", assets: { rights: "newest" } }));
  } finally {
    blocked.release();
  }
  await assert.rejects(operation, /ASSET_IMPORT_TARGET_CHANGED/);
  assert.deepEqual(x.work().assets, { rights: "newest" });
  assert.equal(x.work().title, "edited");
  assert.deepEqual(x.studio.all("assets"), []);
  assert.equal(x.staged(), 0);
});

test("replacing the source before the handle opens rejects with no asset or staging residue", { timeout: 5000 }, async t => {
  const x = fixture(t);
  fs.writeFileSync(x.source, "original evidence");
  const blocked = pauseSourceOpen(t, x.source);
  const operation = x.run();
  await Promise.race([blocked.started, operation.then(() => assert.fail("source read completed without entering the async pause"))]);
  try {
    const replacement = path.join(x.root, "replacement.bin");
    fs.writeFileSync(replacement, "replaced evidence");
    fs.renameSync(replacement, x.source);
  } finally {
    blocked.release();
  }
  await assert.rejects(operation, /SOURCE_CHANGED/);
  assert.deepEqual(x.work().assets, {});
  assert.deepEqual(x.studio.all("assets"), []);
  assert.equal(x.staged(), 0);
});

test("identical imports reuse the verified asset and preserve concurrent edits to another field", { timeout: 5000 }, async t => {
  const x = fixture(t);
  const body = Buffer.from("local rights evidence");
  fs.writeFileSync(x.source, body);
  const blocked = pauseSourceOpen(t, x.source);
  const operation = x.run();
  await Promise.race([blocked.started, operation.then(() => assert.fail("source read completed without entering the async pause"))]);
  try {
    await x.checkpoint(() => x.studio.save("works", { ...x.work(), title: "edited" }));
  } finally {
    blocked.release();
  }
  const first = await operation;
  const second = await x.run();
  assert.equal(first.id, second.id);
  assert.equal(second.sha256, sha256(body));
  assert.equal(second.label, path.basename(x.source));
  assert.deepEqual(x.work().assetHistory, [first.id]);
  assert.equal(x.work().title, "edited");
  assert.equal(x.studio.all("assets").length, 1);
  assert.deepEqual(fs.readFileSync(x.studio.locate(first.id).file), body);
  assert.equal(x.staged(), 0);
});

test("a corrupted file already occupying the hash path is preserved and is never attached", async t => {
  const x = fixture(t);
  const body = Buffer.from("rights evidence");
  fs.writeFileSync(x.source, body);
  const hash = sha256(body);
  const final = path.join(x.root, "media", "sha256", hash.slice(0, 2), hash + ".bin");
  fs.mkdirSync(path.dirname(final), { recursive: true });
  fs.writeFileSync(final, Buffer.alloc(body.length, 42));
  await assert.rejects(x.run(), /ASSET_MISSING_OR_CORRUPT/);
  assert.deepEqual(fs.readFileSync(final), Buffer.alloc(body.length, 42));
  assert.deepEqual(x.studio.all("assets"), []);
  assert.deepEqual(x.work().assets, {});
  assert.equal(x.staged(), 0);
});

test("concurrent imports of identical bytes share the managed file across work targets", async t => {
  const x = fixture(t);
  fs.writeFileSync(x.source, "one file selected for two works");
  const secondWork = x.studio.save("works", { ...x.work(), id: randomUUID() });
  const [first, second] = await Promise.all([
    x.run(), importManagedFile(x.studio, x.source, "rights", secondWork.id, x.checkpoint),
  ]);
  assert.equal(first.id, second.id);
  assert.equal(x.work().assets.rights, first.id);
  assert.equal(x.studio.get("works", secondWork.id).assets.rights, first.id);
  assert.equal(x.studio.all("assets").length, 1);
  assert.equal(x.staged(), 0);
});

test("document-first imports create a correctly typed cover at its canonical extension", async t => {
  const x = fixture(t);
  await sharp({ create: { width: 3, height: 3, channels: 3, background: "blue" } }).png().toFile(x.source);
  const rights = await x.run();
  const cover = await x.run("cover");
  assert.equal(cover.kind, "image");
  assert.notEqual(cover.id, rights.id);
  assert.equal(cover.sha256, rights.sha256);
  assert.equal(path.extname(x.studio.locate(cover.id).file), ".png");
  assert.equal(path.extname(x.studio.locate(rights.id).file), ".bin");
  assert.deepEqual(x.work().assets, { rights: rights.id, cover: cover.id });
  assert.equal(x.studio.all("assets").length, 2);
  assert.equal((await x.studio.importFile(x.source, "cover", x.workId)).id, cover.id);
  assert.equal((await x.run()).id, rights.id);
  assert.equal(x.staged(), 0);
});

test("rights can reuse a verified cover when its bytes are already stored as an image", async t => {
  const x = fixture(t);
  await sharp({ create: { width: 3, height: 3, channels: 3, background: "blue" } }).png().toFile(x.source);
  const cover = await x.run("cover");
  const rights = await x.run("rights");
  assert.equal(rights.id, cover.id);
  assert.deepEqual(x.work().assets, { cover: cover.id, rights: cover.id });
  assert.equal(x.studio.all("assets").length, 1);
  assert.equal(x.staged(), 0);
});

test("an existing certificate image keeps its canonical pathname when the same cover is selected", async t => {
  const x = fixture(t);
  await sharp({ create: { width: 3, height: 3, channels: 3, background: "red" } }).png().toFile(x.source);
  const certificate = await x.studio.importFile(x.source, "certificate", x.workId);
  await assert.rejects(x.run("cover"), /ASSET_ROLE/);
  assert.equal(path.extname(x.studio.locate(certificate.id).file), ".png");
  assert.deepEqual(x.work().assets, { certificate: certificate.id });
  assert.equal(x.studio.all("assets").length, 1);
  assert.equal(x.staged(), 0);
});

test("dedup works without staging or reserve space while new files remain subject to reserve", async t => {
  const x = fixture(t);
  fs.writeFileSync(x.source, "stored local rights evidence");
  const old = await x.run();
  t.mock.method(fs.promises, "statfs", async () => ({ bavail: 1, bsize: 1 }));
  t.mock.method(fs.promises, "mkdtemp", async () => assert.fail("low-space dedup should not stage a file"));
  assert.equal((await x.run()).id, old.id);
  fs.writeFileSync(x.source, "different rights evidence");
  await assert.rejects(x.run(), /DISK_SPACE/);
  assert.deepEqual(x.work().assets, { rights: old.id });
  assert.equal(x.studio.all("assets").length, 1);
  assert.equal(x.staged(), 0);
});

function noHardLinks(t) {
  t.mock.method(fs, "linkSync", () => { throw Object.assign(Error("filesystem without hard links"), { code: "ENOTSUP" }); });
}

test("a same-volume filesystem without hard links still publishes and verifies the managed file", async t => {
  const x = fixture(t), body = Buffer.from("local rights evidence");
  fs.writeFileSync(x.source, body);
  noHardLinks(t);
  const asset = await x.run();
  assert.deepEqual(fs.readFileSync(x.studio.locate(asset.id).file), body);
  assert.deepEqual(x.work().assets, { rights: asset.id });
  assert.equal(x.staged(), 0);
});

test("rename fallback does not overwrite a pathname claimed by a competing writer", async t => {
  const x = fixture(t), body = Buffer.from("local rights evidence");
  fs.writeFileSync(x.source, body);
  noHardLinks(t);
  const hash = sha256(body);
  const final = path.join(x.root, "media", "sha256", hash.slice(0, 2), hash + ".bin");
  const open = fs.openSync, different = Buffer.alloc(body.length, 88);
  let raced = false;
  t.mock.method(fs, "openSync", (file, flags, ...args) => {
    if (file === final && flags === "wx" && !raced) {
      raced = true;
      fs.writeFileSync(final, different);
    }
    return open(file, flags, ...args);
  });
  await assert.rejects(x.run(), /ASSET_MISSING_OR_CORRUPT/);
  assert.equal(raced, true);
  assert.deepEqual(fs.readFileSync(final), different);
  assert.deepEqual(x.studio.all("assets"), []);
  assert.deepEqual(x.work().assets, {});
  assert.equal(x.staged(), 0);
});

test("rename fallback leaves a replacement for its placeholder untouched", async t => {
  const x = fixture(t), body = Buffer.from("local rights evidence");
  fs.writeFileSync(x.source, body);
  noHardLinks(t);
  const hash = sha256(body);
  const final = path.join(x.root, "media", "sha256", hash.slice(0, 2), hash + ".bin");
  const open = fs.openSync, close = fs.closeSync, replacement = Buffer.from("competing contents");
  let placeholder;
  t.mock.method(fs, "openSync", (file, flags, ...args) => {
    const descriptor = open(file, flags, ...args);
    if (file === final && flags === "wx") placeholder = descriptor;
    return descriptor;
  });
  t.mock.method(fs, "closeSync", descriptor => {
    close(descriptor);
    if (descriptor !== placeholder) return;
    placeholder = undefined;
    fs.unlinkSync(final);
    fs.writeFileSync(final, replacement);
  });
  await assert.rejects(x.run(), /ASSET_IMPORT_TARGET_CHANGED/);
  assert.deepEqual(fs.readFileSync(final), replacement);
  assert.deepEqual(x.studio.all("assets"), []);
  assert.deepEqual(x.work().assets, {});
  assert.equal(x.staged(), 0);
});

test("cover metadata and digest come from the captured bytes after the original is replaced", async t => {
  const x = fixture(t);
  const png = await sharp({ create: { width: 6, height: 9, channels: 3, background: "blue" } }).png().toBuffer();
  fs.writeFileSync(x.source, png);
  const read = fs.createReadStream;
  let replaced = false;
  t.mock.method(fs, "createReadStream", (file, ...args) => {
    if (!replaced && path.dirname(file).startsWith(path.join(x.root, "staging") + path.sep)) {
      replaced = true;
      fs.writeFileSync(x.source, "the original is no longer an image");
    }
    return read(file, ...args);
  });
  const cover = await x.run("cover");
  assert.equal(replaced, true);
  assert.equal(cover.ext, "png");
  assert.equal(cover.metadata.width, 6);
  assert.equal(cover.metadata.height, 9);
  assert.equal(cover.sha256, sha256(png));
  assert.deepEqual(fs.readFileSync(x.studio.locate(cover.id).file), png);
  assert.equal(x.staged(), 0);
});

test("the alternate cover still requires an alternate recording and differs from the main cover", async t => {
  const x = fixture(t);
  await sharp({ create: { width: 4, height: 7, channels: 3, background: "red" } }).png().toFile(x.source);
  const cover = await x.run("cover");
  await assert.rejects(x.run("cover_B"), /COVER_VERSION_AUDIO_REQUIRED/);
  x.studio.save("works", { ...x.work(), assets: { cover: cover.id, audio_B: "recording-B" } });
  await assert.rejects(x.run("cover_B"), /COVER_VERSION_DUPLICATE_IMAGE/);
  assert.deepEqual(x.work().assets, { cover: cover.id, audio_B: "recording-B" });
  assert.equal(x.studio.all("assets").length, 1);
  assert.equal(x.staged(), 0);
});

function seedLegacyCompletion(x, corrupt) {
  const body = Buffer.alloc(44 + 64);
  body.write("RIFF", 0); body.writeUInt32LE(body.length - 8, 4); body.write("WAVEfmt ", 8);
  body.writeUInt32LE(16, 16); body.writeUInt16LE(1, 20); body.writeUInt16LE(1, 22);
  body.writeUInt32LE(44100, 24); body.writeUInt32LE(88200, 28); body.writeUInt16LE(2, 32); body.writeUInt16LE(16, 34);
  body.write("data", 36); body.writeUInt32LE(64, 40);
  const hash = sha256(body), audioId = randomUUID();
  const audioFile = path.join(x.root, "media", "sha256", hash.slice(0, 2), hash + ".wav");
  fs.mkdirSync(path.dirname(audioFile), { recursive: true });
  if (corrupt) body[44] = 1;
  fs.writeFileSync(audioFile, body);
  x.studio.save("assets", { id: audioId, sha256: hash, ext: "wav", mime: "audio/wav", kind: "audio", bytes: body.length });
  const work = x.studio.save("works", { ...x.work(), revision: 1, rights: "owned", ai: "assisted", lyrics: "test lyrics",
    config: { voice: "vocal" }, assets: { audio_A: audioId }, assetHistory: [audioId] });
  const planId = randomUUID(), runId = randomUUID();
  x.studio.save("plans", { id: planId, artistId: work.artistId, timezone: "UTC" });
  x.studio.save("runs", { id: runId, planId, workId: work.id, artistId: work.artistId, state: "waiting_external",
    step: "cover", checkpoints: {} });
  for (const name of ["lyrics", "generation", "candidate", "cover", "finished", "publish"])
    x.studio.save("steps", { id: randomUUID(), runId, name, state: name === "lyrics" ? "succeeded" : "pending", outputRefs: [] });
  return { audioFile, runId };
}

test("legacy auto-completion verifies the other asset without hashing either file inside the writer", async t => {
  const x = fixture(t);
  const { audioFile, runId } = seedLegacyCompletion(x, false);
  await sharp({ create: { width: 4, height: 7, channels: 3, background: "green" } }).png().toFile(x.source);
  const stream = fs.createReadStream, open = fs.openSync;
  const syncReads = [], streamed = [];
  t.mock.method(fs, "openSync", (file, ...args) => {
    if (typeof file === "string" && file.startsWith(path.join(x.root, "media") + path.sep)) syncReads.push(file);
    return open(file, ...args);
  });
  t.mock.method(fs, "createReadStream", (file, ...args) => {
    if (file === audioFile) streamed.push(file);
    return stream(file, ...args);
  });
  const imported = await x.run("cover");
  assert.equal(x.work().assets.cover, imported.id);
  assert.equal(x.studio.get("runs", runId).state, "succeeded");
  assert.deepEqual(syncReads, []);
  assert.deepEqual(streamed, [audioFile]);
});

test("a corrupt legacy companion leaves the plan waiting and retains the newly imported file", async t => {
  const x = fixture(t);
  const { runId } = seedLegacyCompletion(x, true);
  await sharp({ create: { width: 4, height: 7, channels: 3, background: "green" } }).png().toFile(x.source);
  const imported = await x.run("cover");
  assert.equal(x.work().assets.cover, imported.id);
  assert.equal(x.studio.get("runs", runId).state, "waiting_confirmation");
  assert.equal(x.studio.get("runs", runId).step, "finished");
  assert.equal(x.staged(), 0);
});

test("a legacy run held at the manual candidate checkpoint does not stream the audio companion", async t => {
  const x = fixture(t);
  const { audioFile, runId } = seedLegacyCompletion(x, false);
  const run = x.studio.get("runs", runId);
  x.studio.save("runs", { ...run, checkpoints: { candidate: "manual" } });
  await sharp({ create: { width: 4, height: 7, channels: 3, background: "green" } }).png().toFile(x.source);
  const read = fs.createReadStream;
  let checks = 0;
  t.mock.method(fs, "createReadStream", (file, ...args) => {
    if (file === audioFile) checks++;
    return read(file, ...args);
  });
  assert.equal((await x.run("cover")).id, x.work().assets.cover);
  assert.equal(x.studio.get("runs", runId).step, "candidate");
  assert.equal(x.studio.get("runs", runId).state, "waiting_confirmation");
  assert.equal(checks, 0);
});

test("a legacy companion changed mid-verification is rechecked before the plan completes", { timeout: 5000 }, async t => {
  const x = fixture(t);
  const { audioFile, runId } = seedLegacyCompletion(x, false);
  await sharp({ create: { width: 4, height: 7, channels: 3, background: "green" } }).png().toFile(x.source);
  const read = fs.createReadStream, barrier = Promise.withResolvers(), started = Promise.withResolvers();
  let checks = 0;
  t.mock.method(fs, "createReadStream", (file, ...args) => {
    const input = read(file, ...args);
    if (file === audioFile && ++checks === 1) {
      const iterate = input[Symbol.asyncIterator].bind(input);
      input[Symbol.asyncIterator] = async function* () {
        started.resolve();
        await barrier.promise;
        yield* iterate();
      };
    }
    return input;
  });
  t.after(() => barrier.resolve());
  const imported = x.run("cover");
  await Promise.race([started.promise, imported.then(() => assert.fail("companion was never streamed"))]);
  try {
    await x.checkpoint(() => {
      const work = x.work();
      const audio = x.studio.get("assets", work.assets.audio_A);
      const replacement = x.studio.save("assets", { ...audio, id: randomUUID() });
      x.studio.save("works", { ...work, assets: { audio_A: replacement.id } });
    });
  } finally {
    barrier.resolve();
  }
  assert.equal((await imported).id, x.work().assets.cover);
  assert.equal(x.studio.get("runs", runId).state, "succeeded");
  assert.equal(checks, 2);
});

for (const useRename of [false, true]) {
  test(`failure during work refresh rolls back the attachment and new ${useRename ? "renamed" : "linked"} bytes`, async t => {
    const x = fixture(t);
    const body = Buffer.from("local rights evidence");
    fs.writeFileSync(x.source, body);
    if (useRename) noHardLinks(t);
    t.mock.method(x.studio, "refreshRunForWork", () => { throw Error("INJECTED_REFRESH_FAILURE"); });
    await assert.rejects(x.run(), /INJECTED_REFRESH_FAILURE/);
    const hash = sha256(body);
    const final = path.join(x.root, "media", "sha256", hash.slice(0, 2), hash + ".bin");
    assert.equal(fs.existsSync(final), false);
    assert.deepEqual(x.studio.all("assets"), []);
    assert.deepEqual(x.work().assets, {});
    assert.equal(x.studio.all("audit").some(row => row.type === "asset.import"), false);
    assert.equal(x.staged(), 0);
  });
}

test("an interrupted import leaves the target and staging untouched", { timeout: 5000 }, async t => {
  const x = fixture(t), controller = new AbortController();
  fs.writeFileSync(x.source, "local rights evidence");
  const blocked = pauseSourceOpen(t, x.source);
  const operation = x.run("rights", controller.signal);
  await Promise.race([blocked.started, operation.then(() => assert.fail("source read completed without entering the async pause"))]);
  controller.abort();
  blocked.release();
  await assert.rejects(operation, /WORKSPACE_CHANGED/);
  assert.deepEqual(x.studio.all("assets"), []);
  assert.deepEqual(x.work().assets, {});
  assert.equal(x.staged(), 0);
});
