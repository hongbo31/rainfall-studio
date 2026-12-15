import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, getEventListeners } from "node:events";
import { mkdtemp, mkdir, open, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { ZipArchive } from "archiver";
import { buildSync } from "esbuild";

const compiled = buildSync({
  absWorkingDir: path.resolve(import.meta.dirname, ".."),
  entryPoints: ["src/main/app-update-delta.ts"],
  write: false,
  bundle: true,
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
const compiledModule = { exports: {} };
compileFunction(compiled, ["module", "exports", "require"])(compiledModule, compiledModule.exports, createRequire(import.meta.url));
const { createElectronDeltaFetcher, prepareAppUpdateDelta, watchNativeAppUpdate } = compiledModule.exports;

const feedUrl = "https://github.com/rainfall-test/studio/releases/latest/download/";
const indexName = "rainfall-update-delta.json";
const baseName = "RainfallStudioClient-0.12.0-preview19-full.nupkg";
const fullName = "RainfallStudioClient-0.12.0-preview20-full.nupkg";
const deltaName = "RainfallStudioClient-0.12.0-preview20-delta.nupkg";
const base = Buffer.from("verified Windows base package");
const full = Buffer.alloc(120, 42);
const delta = Buffer.from("checked delta bytes");
const sha1 = data => createHash("sha1").update(data).digest("hex");
const sha256 = data => createHash("sha256").update(data).digest("hex");
const releaseLine = (name, bytes) => sha1(bytes).toUpperCase() + " " + name + " " + bytes.length;
const baseLine = releaseLine(baseName, base);
const fullLine = releaseLine(fullName, full);
const deltaLine = releaseLine(deltaName, delta);
const olderLine = releaseLine("RainfallStudioClient-0.12.0-preview18-full.nupkg", base);

async function fixture(t) {
  const temporary = path.resolve(os.tmpdir());
  const root = await mkdtemp(path.join(temporary, "rainfall-app-update-delta-test-"));
  assert.equal(path.dirname(root), temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  const packagesDirectory = path.join(root, "old packages");
  const temporaryRoot = path.join(root, "updates");
  await mkdir(packagesDirectory);
  await mkdir(temporaryRoot);
  await writeFile(path.join(packagesDirectory, "RELEASES"), olderLine + "\n" + baseLine + "\n");
  await writeFile(path.join(packagesDirectory, baseName), base);

  const index = {
    schemaVersion: 1, baseVersion: "0.12.0-preview.19", targetVersion: "0.12.0-preview.20",
    base: { name: baseName, size: base.length, sha256: sha256(base) },
    full: { name: fullName, size: full.length, sha1: sha1(full) },
    delta: { name: deltaName, size: delta.length, sha1: sha1(delta).toUpperCase(), sha256: sha256(delta) },
  };
  const routes = new Map([
    [feedUrl + indexName, () => new Response(JSON.stringify(index))],
    [feedUrl + "RELEASES", () => new Response("\ufeff" + fullLine + "\r\n")],
    [feedUrl + deltaName, () => new Response(delta)],
  ]);
  const calls = [];
  async function fetch(input, init) {
    const url = String(input);
    calls.push({ url, init });
    assert.ok(routes.has(url), "Unexpected network request: " + url);
    return routes.get(url)();
  }

  return {
    index, routes, calls, fetch, packagesDirectory, temporaryRoot,
    run: (options = {}) => prepareAppUpdateDelta({
      feedUrl, currentVersion: "0.12.0-preview.19", packagesDirectory, temporaryRoot, fetch, ...options,
    }),
  };
}

test("stages an exact verified differential feed and cleans up after use", async t => {
  const f = await fixture(t);
  const progress = [];
  f.routes.set(feedUrl + deltaName, () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(delta.subarray(0, 5));
      controller.enqueue(delta.subarray(5));
      controller.close();
    },
  })));
  const staged = await f.run({ onDownloadProgress: (...sample) => progress.push(sample) });
  assert.ok(staged);
  assert.deepEqual(progress, [[0, delta.length], [5, delta.length], [delta.length, delta.length]]);
  assert.equal(path.dirname(path.dirname(staged.url)), f.temporaryRoot);
  assert.equal(path.basename(staged.url), "feed");
  assert.deepEqual((await readdir(staged.url)).sort(), [deltaName, "RELEASES"].sort());
  assert.deepEqual(await readFile(path.join(staged.url, deltaName)), delta);
  const records = (await readFile(path.join(staged.url, "RELEASES"), "utf8")).trim().toUpperCase().split(/\r?\n/u);
  assert.deepEqual(records.sort(), [fullLine.toUpperCase(), deltaLine.toUpperCase()].sort());
  assert.deepEqual(f.calls.map(call => call.url), [feedUrl + indexName, feedUrl + "RELEASES", feedUrl + deltaName]);
  assert.ok(f.calls.every(call => call.init.redirect === "manual" && call.init.credentials === "omit"));
  await staged.dispose();
  await staged.dispose();
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("reports full package bytes as Squirrel writes them and ignores a cached copy", async t => {
  const f = await fixture(t);
  const filename = path.join(f.packagesDirectory, fullName);
  await writeFile(filename, full);
  const oldTime = new Date(2000, 0, 1);
  await utimes(filename, oldTime, oldTime);
  await delay(20);

  const controller = new AbortController();
  const samples = [];
  let wake;
  const receive = () => new Promise(resolve => { wake = resolve; });
  let sample = receive();
  const observer = watchNativeAppUpdate({ feedUrl, packagesDirectory: f.packagesDirectory, fetch: f.fetch },
    controller.signal, (...progress) => {
      samples.push(progress);
      wake(progress);
    });
  const deadline = new AbortController();
  const timeout = delay(5_000, undefined, { signal: deadline.signal }).then(
    () => assert.fail("Timed out waiting for native progress"), () => undefined);
  try {
    assert.deepEqual(await Promise.race([sample, timeout]), [0, full.length]);
    const output = await open(filename, "w");
    try {
      sample = receive();
      await output.write(full.subarray(0, 30));
      await utimes(filename, oldTime, oldTime);
      assert.deepEqual(await Promise.race([sample, timeout]), [30, full.length]);
      sample = receive();
      await output.write(full.subarray(30));
      assert.deepEqual(await Promise.race([sample, timeout]), [full.length, full.length]);
    } finally {
      await output.close();
    }
    assert.deepEqual(samples, [[0, full.length], [30, full.length], [full.length, full.length]]);
    assert.deepEqual(f.calls.map(call => call.url), [feedUrl + "RELEASES"]);
  } finally {
    controller.abort();
    deadline.abort();
    await observer;
  }
});

async function multiReleaseFixture(t) {
  const f = await fixture(t);
  const v20 = structuredClone(f.index);
  const indexes = [v20];
  const assets = [delta];
  for (const number of [21, 22]) {
    const previous = indexes.at(-1);
    const payload = Buffer.alloc(120, number);
    const patch = Buffer.from("changed files for " + number);
    const stem = "RainfallStudioClient-0.12.0-preview" + number;
    indexes.push({
      schemaVersion: 1, baseVersion: previous.targetVersion, targetVersion: "0.12.0-preview." + number,
      base: { ...previous.full, sha256: sha256(Buffer.alloc(120, number === 21 ? 42 : number - 1)) },
      full: { name: stem + "-full.nupkg", size: payload.length, sha1: sha1(payload) },
      delta: { name: stem + "-delta.nupkg", size: patch.length, sha1: sha1(patch), sha256: sha256(patch) },
    });
    assets.push(patch);
  }
  const latest = indexes.at(-1);
  const feeds = indexes.map((index, position) => position === indexes.length - 1 ? feedUrl :
    feedUrl.replace("latest/download/", "download/v" + index.targetVersion + "/"));
  for (const [position, feed] of feeds.entries()) {
    f.routes.set(feed + indexName, () => new Response(JSON.stringify(indexes[position])));
    f.routes.set(feed + indexes[position].delta.name, () => new Response(assets[position]));
  }
  f.routes.set(feedUrl + "RELEASES", () => new Response(releaseLine(latest.full.name, Buffer.alloc(120, 22))));
  return { ...f, indexes, assets, feeds, latest };
}

test("stages every linked delta in version order and reports aggregate progress", async t => {
  const f = await multiReleaseFixture(t);
  const measured = [];
  const staged = await f.run({ onDownloadProgress: (...sample) => measured.push(sample) });
  assert.ok(staged);
  try {
    const lines = (await readFile(path.join(staged.url, "RELEASES"), "utf8")).trim().split(/\r?\n/u);
    assert.deepEqual(lines.map(line => line.split(" ")[1]), [f.latest.full.name, ...f.indexes.map(index => index.delta.name)]);
    assert.deepEqual(f.calls.filter(call => call.url.endsWith(".nupkg")).map(call => call.url),
      f.indexes.map((index, position) => f.feeds[position] + index.delta.name));
    const total = f.assets.reduce((bytes, asset) => bytes + asset.length, 0);
    assert.deepEqual(measured, [[0, total], [f.assets[0].length, total],
      [f.assets[0].length + f.assets[1].length, total], [total, total]]);
    for (const [position, index] of f.indexes.entries())
      assert.deepEqual(await readFile(path.join(staged.url, index.delta.name)), f.assets[position]);
  } finally {
    await staged.dispose();
  }
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("falls back before downloading any delta when a history entry is missing or disagrees with the next base", async t => {
  const f = await multiReleaseFixture(t);
  const url = f.feeds[1] + indexName;
  const valid = f.routes.get(url);
  f.routes.set(url, () => new Response(null, { status: 404 }));
  assert.equal(await f.run(), undefined);
  assert.ok(f.calls.some(call => call.url === url));
  assert.ok(!f.calls.some(call => call.url.endsWith(".nupkg")));
  f.routes.set(url, valid);
  f.indexes[1].full.sha1 = "0".repeat(40);
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(".nupkg")));
});

test("links a legacy index using that release's published SHA-256 and RELEASES", async t => {
  const f = await multiReleaseFixture(t);
  delete f.latest.base.sha1;
  const previous = f.indexes[1].full;
  const history = f.feeds[1];
  f.routes.set(history + "RELEASES", () => new Response(releaseLine(previous.name, Buffer.alloc(120, 21))));
  f.routes.set(history + previous.name + ".sha256", () => new Response(f.latest.base.sha256 + "  " + previous.name));
  const staged = await f.run();
  assert.ok(staged);
  await staged.dispose();

  f.calls.length = 0;
  f.routes.set(history + previous.name + ".sha256", () => new Response("0".repeat(64) + "  " + previous.name));
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(".nupkg")));
});

test("disposes already staged deltas if a later download fails verification", async t => {
  const f = await multiReleaseFixture(t);
  f.routes.set(f.feeds[1] + f.indexes[1].delta.name, () => new Response(Buffer.alloc(f.assets[1].length, 0)));
  assert.equal(await f.run(), undefined);
  assert.deepEqual(f.calls.filter(call => call.url.endsWith(".nupkg")).map(call => call.url),
    f.indexes.slice(0, 2).map((index, position) => f.feeds[position] + index.delta.name));
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("chooses the full package when all valid deltas together would be larger", async t => {
  const f = await multiReleaseFixture(t);
  for (const index of f.indexes) index.delta.size = 50;
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(".nupkg")));
});

test("uses the standard release when the optional delta index is missing", async t => {
  const f = await fixture(t);
  f.routes.set(feedUrl + indexName, () => new Response(null, { status: 404 }));
  assert.equal(await f.run(), undefined);
  assert.deepEqual(f.calls.map(call => call.url), [feedUrl + indexName]);
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("rejects an installed RELEASES whose active full package is newer than the indexed base", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.packagesDirectory, "RELEASES"), baseLine + "\n" + fullLine + "\n");
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(deltaName)));
});

test("rejects a cached base with the expected length and an incorrect SHA-256", async t => {
  const f = await fixture(t);
  const changed = Buffer.from(base);
  changed[0] = changed[0] ^ 1;
  await writeFile(path.join(f.packagesDirectory, baseName), changed);
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(deltaName)));
});

test("rejects a delta index for a target other than the current published full release", async t => {
  const f = await fixture(t);
  f.routes.set(feedUrl + "RELEASES", () => new Response(
    fullLine + "\n" + releaseLine("RainfallStudioClient-0.12.0-preview21-full.nupkg", full),
  ));
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(deltaName)));
});

test("rejects unsafe asset names before making any package request", async t => {
  const f = await fixture(t);
  f.index.delta.name = "../" + deltaName;
  assert.equal(await f.run(), undefined);
  assert.deepEqual(f.calls.map(call => call.url), [feedUrl + indexName]);
});

test("rejects a streamed delta above its declared size and removes temporary files", async t => {
  const f = await fixture(t);
  f.routes.set(feedUrl + deltaName, () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(delta);
      controller.enqueue(Uint8Array.of(4, 5, 6));
      controller.close();
    },
  })));
  assert.equal(await f.run(), undefined);
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("rejects a delta with matching SHA-1 but mismatched SHA-256", async t => {
  const f = await fixture(t);
  f.index.delta.sha256 = "0".repeat(64);
  assert.equal(await f.run(), undefined);
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("rejects a delta with matching SHA-256 but mismatched SHA-1", async t => {
  const f = await fixture(t);
  f.index.delta.sha1 = "0".repeat(40);
  assert.equal(await f.run(), undefined);
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});

test("follows the GitHub asset redirect after verifying its HTTPS destination", async t => {
  const f = await fixture(t);
  const assetUrl = "https://release-assets.githubusercontent.com/rainfall-delta?signature=temporary";
  f.routes.set(feedUrl + deltaName, () => Response.redirect(assetUrl, 302));
  f.routes.set(assetUrl, () => new Response(delta));
  const staged = await f.run();
  assert.ok(staged);
  assert.equal(f.calls.at(-1).url, assetUrl);
  await staged.dispose();
});

test("refuses an HTTPS downgrade before following the redirect", async t => {
  const f = await fixture(t);
  const insecure = "http://release-assets.githubusercontent.com/rainfall-delta";
  f.routes.set(feedUrl + indexName, () => Response.redirect(insecure, 302));
  assert.equal(await f.run(), undefined);
  assert.deepEqual(f.calls.map(call => call.url), [feedUrl + indexName]);
});

test("refuses an unrelated redirect origin even over HTTPS", async t => {
  const f = await fixture(t);
  f.routes.set(feedUrl + indexName, () => Response.redirect("https://example.invalid/rainfall-index", 302));
  assert.equal(await f.run(), undefined);
  assert.deepEqual(f.calls.map(call => call.url), [feedUrl + indexName]);
});

function electronRequestFixture(scenario) {
  const requests = [];
  const request = options => {
    const transport = new EventEmitter();
    const entry = { transport, options, aborts: 0, response: undefined };
    requests.push(entry);
    transport.end = () => queueMicrotask(() => scenario(entry));
    transport.abort = () => {
      entry.aborts++;
      entry.response?.destroy(new Error("request aborted"));
      transport.emit("abort");
    };
    return transport;
  };
  return { fetch: createElectronDeltaFetcher(request), requests };
}

test("adapts an Electron manual redirect event to a response and aborts the old request", async () => {
  const redirected = "https://release-assets.githubusercontent.com/rainfall-delta?signature=temporary";
  const fixture = electronRequestFixture(entry => {
    entry.transport.emit("redirect", 302, "GET", redirected, { location: [redirected] });
  });
  const aborter = new AbortController();
  const response = await fixture.fetch(feedUrl + deltaName, { signal: aborter.signal, credentials: "include" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), redirected);
  assert.equal(response.body, null);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].aborts, 1);
  assert.deepEqual(fixture.requests[0].options, {
    url: feedUrl + deltaName, method: "GET", redirect: "manual",
    credentials: "omit", cache: "no-store", bypassCustomProtocolHandlers: true,
  });
  assert.deepEqual(getEventListeners(aborter.signal, "abort"), []);
});

test("streams a normal Electron response and removes its abort listener at completion", async () => {
  const fixture = electronRequestFixture(entry => {
    const response = Object.assign(new PassThrough(), { statusCode: 200, headers: { "content-length": "6" } });
    entry.response = response;
    entry.transport.emit("response", response);
    response.write("chunk ");
  });
  const aborter = new AbortController();
  const response = await fixture.fetch(feedUrl + deltaName, { signal: aborter.signal });
  assert.equal(response.headers.get("content-length"), "6");
  assert.equal(getEventListeners(aborter.signal, "abort").length, 1);
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), "chunk ");
  fixture.requests[0].response.end();
  assert.equal((await reader.read()).done, true);
  assert.equal(fixture.requests[0].aborts, 0);
  assert.deepEqual(getEventListeners(aborter.signal, "abort"), []);
});

test("aborts the Electron request even after the response headers were received", async () => {
  const fixture = electronRequestFixture(entry => {
    const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
    entry.response = response;
    entry.transport.emit("response", response);
  });
  const aborter = new AbortController();
  const response = await fixture.fetch(feedUrl + deltaName, { signal: aborter.signal });
  const outcome = assert.rejects(response.body.getReader().read(), /request aborted/u);
  aborter.abort();
  await outcome;
  assert.equal(fixture.requests[0].aborts, 1);
  assert.deepEqual(getEventListeners(aborter.signal, "abort"), []);
});

test("rejects non-HTTPS and non-GET requests before invoking the Electron transport", async () => {
  const fixture = electronRequestFixture(() => assert.fail("unsafe request reached the transport"));
  await assert.rejects(fixture.fetch("http://example.invalid/RELEASES"));
  await assert.rejects(fixture.fetch(feedUrl + indexName, { method: "POST" }));
  assert.deepEqual(fixture.requests, []);
});

test("cancels a stalled update index body when the index budget expires", async t => {
  const f = await fixture(t);
  const budget = new AbortController();
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", ms => ms === 5_000 ? budget.signal : realTimeout(ms));
  let bodyController;
  let cancelled = false;
  f.routes.set(feedUrl + indexName, () => new Response(new ReadableStream({
    start(controller) { bodyController = controller; },
    cancel() { cancelled = true; },
  })));
  const pending = f.run();
  await new Promise(resolve => setImmediate(resolve));
  budget.abort();
  let watchdog;
  try {
    const outcome = await Promise.race([
      pending.then(result => ({ result })),
      new Promise(resolve => { watchdog = setTimeout(() => resolve("body still pending"), 250); }),
    ]);
    assert.deepEqual(outcome, { result: undefined });
    assert.equal(cancelled, true);
  } finally {
    clearTimeout(watchdog);
    if (!cancelled) bodyController?.close();
    await pending;
  }
});


async function zipPackage(entries, store) {
  const zip = new ZipArchive({ store, zlib: { level: 9 } });
  const chunks = (async () => {
    const buffers = [];
    for await (const chunk of zip) buffers.push(Buffer.from(chunk));
    return Buffer.concat(buffers);
  })();
  for (const [name, bytes] of entries) zip.append(bytes, { name });
  await zip.finalize();
  return chunks;
}

async function useReconstructedBase(f, mutatePayload = false) {
  const { fingerprintSquirrelPayload } = await import("../src/shared/squirrel-update-payload.mjs");
  const payload = [
    ["lib/net45/RainfallStudio.exe", Buffer.alloc(256, 25)],
    ["lib/net45/resources/app.asar", Buffer.alloc(192, 42)],
    ["RainfallStudioClient.nuspec", Buffer.from("<package><metadata><id>RainfallStudioClient</id><version>0.12.0-preview19</version></metadata></package>")],
    ["_rels/.rels", Buffer.from("<Relationships/>")],
  ];
  const contentTypes = "[Content_Types].xml";
  const official = await zipPackage([...payload, [contentTypes, Buffer.from("<Types/>")]], false);
  const original = path.join(path.dirname(f.temporaryRoot), "official-full.nupkg");
  await writeFile(original, official);
  f.index.base = {
    name: baseName, size: official.length, sha256: sha256(official),
    payload: await fingerprintSquirrelPayload(original),
  };

  if (mutatePayload) payload[1][1][0] = 5;
  const rebuilt = await zipPackage([[contentTypes, Buffer.from("<Types><!-- rebuilt --></Types>")], ...payload.reverse()], true);
  assert.notEqual(sha256(rebuilt), f.index.base.sha256);
  await writeFile(path.join(f.packagesDirectory, baseName), rebuilt);
  await writeFile(path.join(f.packagesDirectory, "RELEASES"), releaseLine(baseName, rebuilt) + "\n");
}

test("stages a delta from a Squirrel-reconstructed cached base with the published payload fingerprint", async t => {
  const f = await fixture(t);
  await useReconstructedBase(f);
  const staged = await f.run();
  assert.ok(staged);
  assert.deepEqual(await readFile(path.join(staged.url, deltaName)), delta);
  await staged.dispose();
});

test("rejects a reconstructed base with changed payload even when the local RELEASES checksum matches", async t => {
  const f = await fixture(t);
  await useReconstructedBase(f, true);
  assert.equal(await f.run(), undefined);
  assert.ok(!f.calls.some(call => call.url.endsWith(deltaName)));
  assert.deepEqual(await readdir(f.temporaryRoot), []);
});
