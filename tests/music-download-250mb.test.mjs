import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { compileFunction } from "node:vm";
import { build } from "esbuild";
import verifiedTls from "./fixtures/verified-tls-socket.cjs";

const project = path.resolve(import.meta.dirname, "..");
const bundle = (await build({
  stdin: { resolveDir: project, contents: `
    export { nodeHttpsTransport, YourMusicAdapter } from "./src/core/workflow/yourmusic";
    export { createLiveMusicBroker } from "./src/main/live-music";
  ` },
  write: false, bundle: true, platform: "node", format: "cjs", packages: "external",
})).outputFiles[0].text;
const require = createRequire(import.meta.url);
const compile = compileFunction(bundle, ["module", "exports", "require", "__dirname"]);
const url = "https://oss.yourmusic.fun/music/original.wav";
const boundary = 250_000_000;

function offlineProvider(t, responses) {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, "rainfall-music-file-"));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(root)), temp);
    fs.rmSync(root, { recursive: true, force: true });
  });
  let sent = 0;
  const stubs = {
    "node:https": { request(target, options, onResponse) {
      assert.equal(target.toString(), url);
      assert.equal(options.createConnection().authorized, true);
      assert.equal(options.method, "GET");
      assert.equal(options.headers, undefined);
      const response = responses[sent++];
      assert.ok(response, "unexpected outbound retry");
      const request = new EventEmitter();
      request.end = body => {
        assert.equal(body, undefined);
        queueMicrotask(() => {
          const stream = Readable.from(response.content());
          stream.statusCode = response.status ?? 200;
          stream.headers = { "content-type": "audio/wav", ...response.headers };
          stream.complete = true;
          onResponse(stream);
        });
      };
      return request;
    } },
    "node:dns": { promises: { lookup: async () => [{ address: "8.8.8.8", family: 4 }] } },
    "node:tls": verifiedTls,
  };
  const module = { exports: {} };
  compile(module, module.exports, name => stubs[name] ?? require(name), project);
  const adapter = new module.exports.YourMusicAdapter({
    source: "external", credential: async () => assert.fail("download must not fetch the API credential"),
    request: module.exports.nodeHttpsTransport,
  });
  return { adapter, root, attempts: () => sent, createLiveMusicBroker: module.exports.createLiveMusicBroker };
}

test("the official API streams exactly 250 MB to a local file with an SHA-256 receipt", async t => {
  const data = Buffer.alloc(1024 * 1024, 0x51);
  const expectedHash = createHash("sha256");
  const fixture = offlineProvider(t, [{
    headers: { "content-length": String(boundary) },
    *content() {
      for (let remaining = boundary; remaining > 0; remaining -= data.length) {
        const chunk = data.subarray(0, Math.min(data.length, remaining));
        expectedHash.update(chunk);
        yield chunk;
      }
    },
  }]);
  const file = path.join(fixture.root, "audio.wav");
  const receipt = await fixture.adapter.downloadToFile(url, file);
  assert.deepEqual(receipt, { bytes: boundary, mime: "audio/wav", sha256: expectedHash.digest("hex") });
  assert.equal(fs.statSync(file).size, boundary);
  assert.equal(fixture.attempts(), 1);
});

test("the API rejects 250 MB plus one byte before consuming a declared body", async t => {
  const fixture = offlineProvider(t, [{
    headers: { "content-length": String(boundary + 1) },
    *content() { assert.fail("oversized response must not be consumed"); },
  }]);
  const file = path.join(fixture.root, "oversized.wav");
  await assert.rejects(() => fixture.adapter.downloadToFile(url, file, { retry: true }), /MUSIC_DOWNLOAD_SIZE_LIMIT/u);
  assert.equal(fixture.attempts(), 1);
  assert.equal(fs.existsSync(file), false);
});

test("incomplete and canceled API transfers leave no partial asset", async t => {
  const abort = new AbortController();
  const stop = Error("STOP_REQUESTED");
  const fixture = offlineProvider(t, [{
    headers: { "content-length": "9" },
    *content() { yield Buffer.from("short"); },
  }, {
    async *content() {
      yield Buffer.alloc(64 * 1024);
      await new Promise(resolve => setImmediate(resolve));
      abort.abort(stop);
    },
  }]);
  const file = path.join(fixture.root, "partial.wav");
  await assert.rejects(() => fixture.adapter.downloadToFile(url, file), /PULE_WAV_TRANSFER_FAILED/u);
  assert.equal(fs.existsSync(file), false);
  await assert.rejects(() => fixture.adapter.downloadToFile(url, file, { signal: abort.signal }), stop);
  assert.equal(fs.existsSync(file), false);
});


test("Live Music hands Core a scoped file receipt instead of provider bytes", async t => {
  const original = Buffer.from("offline generated audio");
  const fixture = offlineProvider(t, [{ *content() { yield original; } }]);
  const operationId = "2ebd8b0d-217e-4247-9565-35f9e95749e1";
  const requestId = "3ebd8b0d-217e-4247-9565-35f9e95749e1";
  const downloadId = "4ebd8b0d-217e-4247-9565-35f9e95749e1";
  const folder = path.join(fixture.root, "staging", "live-music-" + downloadId);
  fs.mkdirSync(folder, { recursive: true });
  const broker = fixture.createLiveMusicBroker({
    root: fixture.root, available: () => true,
    rpc: async () => ({ ok: true, value: {
      grant: { creditCap: 385, consent: true },
      operation: { id: operationId, state: "polling", songIds: ["original"] },
    } }),
    credentials: {
      withMusicAdapter: (_identity, task) => task({
        query: async () => ({ state: "known", songs: [{ id: "original", audio_url: url }] }),
        download: () => assert.fail("live transfers must use file mode"),
        downloadToFile: fixture.adapter.downloadToFile?.bind(fixture.adapter),
      }),
    },
  });
  const message = { kind: "music-provider", operationId, id: requestId };
  await broker.provider({ ...message, action: "query" });
  await assert.rejects(() => broker.provider({ ...message, action: "download", url }), /LIVE_AUDIO_DESTINATION_REQUIRED/u);
  const receipt = await broker.provider({ ...message, action: "download", url, downloadId });
  assert.deepEqual(receipt, { bytes: original.length, mime: "audio/wav", sha256: createHash("sha256").update(original).digest("hex") });
  assert.deepEqual(fs.readFileSync(path.join(folder, "original.audio")), original);
  assert.equal(fixture.attempts(), 1);
});


test("chunked API audio is capped during streaming, including without Content-Length", async t => {
  const block = Buffer.alloc(1024 * 1024);
  const fixture = offlineProvider(t, [{
    *content() {
      for (let remaining = boundary + 1; remaining > 0; remaining -= block.length)
        yield block.subarray(0, Math.min(block.length, remaining));
    },
  }]);
  const file = path.join(fixture.root, "stream.wav");
  await assert.rejects(() => fixture.adapter.downloadToFile(url, file, { retry: true }), /MUSIC_DOWNLOAD_SIZE_LIMIT/u);
  assert.equal(fixture.attempts(), 1);
  assert.equal(fs.existsSync(file), false);
});

test("opening an occupied destination never erases the existing file", async t => {
  const fixture = offlineProvider(t, [{
    *content() { yield Buffer.from("new audio"); },
  }]);
  const file = path.join(fixture.root, "occupied.wav");
  fs.writeFileSync(file, "existing asset");
  await assert.rejects(() => fixture.adapter.downloadToFile(url, file), { code: "EEXIST" });
  assert.equal(fs.readFileSync(file, "utf8"), "existing asset");
});
