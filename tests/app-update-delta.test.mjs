import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, getEventListeners } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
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
const { createElectronDeltaFetcher, prepareAppUpdateDelta } = compiledModule.exports;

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
    index, routes, calls, packagesDirectory, temporaryRoot,
    run: (options = {}) => prepareAppUpdateDelta({
      feedUrl, currentVersion: "0.12.0-preview.19", packagesDirectory, temporaryRoot, fetch, ...options,
    }),
  };
}

test("stages an exact verified differential feed and cleans up after use", async t => {
  const f = await fixture(t);
  const staged = await f.run();
  assert.ok(staged);
  assert.equal(path.dirname(staged.url), f.temporaryRoot);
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
