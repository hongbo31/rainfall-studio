import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const corruptMarker = Buffer.from("corrupt-media-marker");
const coldRangeBudgetMs = 1_000;
const warmRangeBudgetMs = 500;
const verificationName = "media.assetVerification";

export function seedManagedAsset(studio, bytes, kind, ext, mime, storedBytes = bytes) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const dir = path.join(studio.root, "media", "sha256", sha256.slice(0, 2));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sha256}.${ext}`), storedBytes, { flag: "wx" });
  const asset = { id: randomUUID(), kind, ext, mime, sha256, bytes: bytes.length };
  studio.save("assets", asset);
  return asset;
}

export function seedMediaRangeFixture(studio, wav) {
  // Use the Plan Center WAV geometry with different content and no work reference.
  // The seek straddles the 22 MiB boundary in the large fixture.
  const audioStart = Math.floor((wav.length - 44) / 2) - 8;
  const audioMarker = Buffer.from("seek-range-payload");
  const suffix = Buffer.from("tail-payload");
  const suffixStart = wav.length - suffix.length;
  audioMarker.copy(wav, audioStart);
  suffix.copy(wav, suffixStart);
  const audio = seedManagedAsset(studio, wav, "audio", "wav", "audio/wav");

  const corrupt = Buffer.from(wav.subarray(0, 96));
  corrupt.writeUInt32LE(corrupt.length - 8, 4);
  corrupt.writeUInt32LE(corrupt.length - 44, 40);
  const expected = Buffer.from(corrupt);
  corruptMarker.copy(corrupt, 44);
  const corruptAsset = seedManagedAsset(studio, expected, "audio", "wav", "audio/wav", corrupt);
  const partial = (name, start, data) => ({ name, id: audio.id, start, end: start + data.length - 1, body: [...data] });
  return {
    bytes: audio.bytes,
    corruptId: corruptAsset.id,
    corruptBytes: corruptAsset.bytes,
    header: partial("header", 0, wav.subarray(0, 16)),
    audio: partial("audio", audioStart, audioMarker),
    suffix: partial("suffix", suffixStart, suffix),
  };
}

export async function exerciseMediaRanges(fixture, request) {
  const partialRanges = [fixture.header, fixture.audio];
  const coldStarted = performance.now();
  const partialResponses = await request(partialRanges.map(({ name, id, start, end }) => ({ name, id, range: `bytes=${start}-${end}` })));
  const coldMs = Number((performance.now() - coldStarted).toFixed(1));

  const warmStarted = performance.now();
  const warmResponses = await request([
    { name: "suffix", id: fixture.suffix.id, range: `bytes=-${fixture.suffix.body.length}` },
    { name: "unsatisfiable", id: fixture.header.id, range: `bytes=${fixture.bytes}-` },
  ]);
  const warmMs = Number((performance.now() - warmStarted).toFixed(1));
  const [corrupt] = await request([{ name: "corrupt", id: fixture.corruptId, range: `bytes=44-${43 + corruptMarker.length}` }]);

  assert.equal(partialResponses.length, 2);
  assert.equal(warmResponses.length, 2);
  const [suffix, unsatisfiable] = warmResponses;
  const checks = [...partialRanges.map((range, index) => [range, partialResponses[index]]), [fixture.suffix, suffix]];
  for (const [{ name, start, end, body }, response] of checks) {
    assert.equal(response.status, 206, `${name} status`);
    assert.equal(response.contentRange, `bytes ${start}-${end}/${fixture.bytes}`, `${name} Content-Range`);
    assert.equal(response.contentLength, String(body.length), `${name} Content-Length`);
    assert.equal(response.acceptRanges, "bytes", `${name} Accept-Ranges`);
    assert.equal(response.contentType, "audio/wav", `${name} Content-Type`);
    assert.deepEqual(response.body, body, `${name} body`);
  }
  assert.equal(unsatisfiable.status, 416, "unsatisfiable status");
  assert.equal(unsatisfiable.contentRange, `bytes */${fixture.bytes}`, "unsatisfiable Content-Range");
  assert.deepEqual(unsatisfiable.body, [], "unsatisfiable body");
  assert.equal(corrupt.status, 404, "corrupt status");
  assert.equal(corrupt.contentRange, null, "corrupt Content-Range");
  assert.ok(!corrupt.contentType?.startsWith("audio/"), "corrupt Content-Type");
  assert.ok(corrupt.body && /^(?:Missing asset|Not found|Media unavailable)?$/u.test(Buffer.from(corrupt.body).toString("utf8")),
    "corrupt body did not contain a generic error");

  const failures = [];
  if (coldMs > coldRangeBudgetMs) failures.push({ name: "mediaRange.concurrentCold", measured: coldMs, budget: coldRangeBudgetMs });
  if (warmMs > warmRangeBudgetMs) failures.push({ name: "mediaRange.warm", measured: warmMs, budget: warmRangeBudgetMs });
  const responses = [...checks.map(([range, response]) => ({ name: range.name, ...response })),
    { name: "unsatisfiable", ...unsatisfiable }, { name: "corrupt", ...corrupt }]
    .map(({ name, status, contentRange, body }) => ({ name, status, contentRange, bodyBytes: body.length }));
  return { coldMs, warmMs, budgetsMs: { coldMs: coldRangeBudgetMs, warmMs: warmRangeBudgetMs }, responses, failures };
}

// Playwright passes Electron's module first in Main, and the argument object first in Chromium.
export async function fetchMediaRangeBatch(transport, requests = transport.requests) {
  const send = transport.net ? transport.net.fetch.bind(transport.net) : fetch;
  return Promise.all(requests.map(async ({ url, range }) => {
    const response = await send(url, { headers: { Range: range }, redirect: "error", signal: AbortSignal.timeout(10_000) });
    const body = [];
    const reader = response.body?.getReader();
    if (reader) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        // Every requested range is tiny. Stop reading immediately if that contract fails.
        if (body.length + value.length > 256) {
          await reader.cancel();
          return { status: response.status, body: null };
        }
        body.push(...value);
      }
    }
    return { status: response.status, body, contentType: response.headers.get("content-type"),
      contentRange: response.headers.get("content-range"), contentLength: response.headers.get("content-length"),
      acceptRanges: response.headers.get("accept-ranges") };
  }));
}

export function mediaRangeEvents(events, startedAt, endedAt) {
  return events.filter(row => row.at >= startedAt && row.at <= endedAt);
}

export function mediaLocateCalls(events) {
  return events.filter(row => row.source === "main" && row.kind === "main-rpc" && row.name === "internal.locate").length;
}

export function recordMediaVerification(report, events, bytes) {
  const matches = events.filter(row => row.source === "core" && row.kind === "core-query-phase" &&
    row.name === verificationName && row.bytes === bytes && Number.isFinite(row.durationMs));
  const checks = matches.reduce((sum, row) => sum + (row.count ?? 0), 0);
  const totalMs = Number(matches.reduce((sum, row) => sum + row.durationMs, 0).toFixed(2));
  report.verification = { events: matches.length, checks, totalMs };
  report.mainLocateCalls = mediaLocateCalls(events);
  if (matches.length !== 1 || checks !== 1) report.failures.push({ name: "mediaRange.assetVerification", events: matches.length, checks });
}
