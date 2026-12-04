import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const bundled = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { createManagedMediaResponse } from "./src/main/managed-media-response";
    export { mediaBlockBytes, mediaFileIdentity } from "./src/shared/media-file-identity";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
}).outputFiles[0].text;
const compiled = { exports: {} };
compileFunction(bundled, ["module", "exports", "require"])(compiled, compiled.exports, createRequire(import.meta.url));
const { createManagedMediaResponse, mediaBlockBytes, mediaFileIdentity } = compiled.exports;

function fixture(t) {
  const prefix = "rainfall-core-perf-fixture-";
  const root = createPerformanceFixture(prefix);
  t.after(() => removePerformanceFixture(root, prefix));
  const file = path.join(root, "wave.wav");
  const original = Buffer.alloc(512 * 1024, 0x43);
  original.write("RIFF");
  fs.writeFileSync(file, original);
  const blockHashes = [original.subarray(0, mediaBlockBytes), original.subarray(mediaBlockBytes)]
    .map(block => createHash("sha256").update(block).digest("hex"));
  const proof = { file, mime: "audio/wav", bytes: original.length,
    identity: mediaFileIdentity(fs.statSync(file, { bigint: true })), blockHashes };
  let current = true;
  return { file, original, proof, switchWorkspace: () => { current = false; },
    read: (range, method = "GET") => createManagedMediaResponse(
      new Request("media://asset/fixture", { method, headers: range ? { range } : {} }), proof, () => current),
  };
}

test("media responses preserve real range, suffix, HEAD and EOF behavior", async t => {
  const { read, original } = fixture(t);
  const first = await read("bytes=0-3");
  assert.equal(first.status, 206);
  assert.equal(first.headers.get("content-range"), `bytes 0-3/${original.length}`);
  assert.equal(first.headers.get("accept-ranges"), "bytes");
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.headers.get("content-type"), "audio/wav");
  assert.equal(await first.text(), "RIFF");
  const suffix = await read("bytes=-5");
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), original.subarray(original.length - 5));
  const invalid = await read(`bytes=${original.length}-`);
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), `bytes */${original.length}`);
  const head = await read(undefined, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(original.length));
  assert.equal(head.body, null);
  assert.deepEqual(Buffer.from(await (await read()).arrayBuffer()), original);
});

test("a same-length replacement and a changed workspace reject a stale proof", async t => {
  const { file, read, switchWorkspace, original } = fixture(t);
  const replacement = file + ".replacement";
  fs.writeFileSync(replacement, Buffer.alloc(original.length, 0x61));
  fs.renameSync(file, file + ".old");
  fs.renameSync(replacement, file);
  assert.equal((await read("bytes=0-3")).status, 404);
  switchWorkspace();
  assert.equal((await read()).status, 404);
});

test("a changed playback block is rejected even when its identity matches the earlier proof", async t => {
  const { file, original, proof, read } = fixture(t);
  const altered = Buffer.from(original);
  altered[0] ^= 0xff;
  fs.writeFileSync(file, altered);
  // Force a metadata match to model a write that could not be detected by a stat stamp.
  proof.identity = mediaFileIdentity(fs.statSync(file, { bigint: true }));
  assert.equal((await read("bytes=0-3")).status, 404);
  const validBlock = await read(`bytes=${mediaBlockBytes}-${mediaBlockBytes + 3}`);
  assert.equal(validBlock.status, 206);
  assert.equal(await validBlock.text(), "CCCC");
});

test("a listening stream stops before sending modified bytes or carrying on after workspace switch", async t => {
  const first = fixture(t);
  const response = await first.read();
  const reader = response.body.getReader();
  const { value } = await reader.read();
  assert.ok(value.length < first.original.length);
  fs.writeFileSync(first.file, Buffer.alloc(first.original.length, 0x69));
  await assert.rejects(reader.read(), /MEDIA_FILE_CHANGED/);

  const second = fixture(t);
  const otherReader = (await second.read()).body.getReader();
  await otherReader.read();
  second.switchWorkspace();
  await assert.rejects(otherReader.read(), /MEDIA_FILE_CHANGED/);
  const readable = fixture(t);
  const canceled = (await readable.read()).body.getReader();
  await canceled.read();
  await canceled.cancel();
});
