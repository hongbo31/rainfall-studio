import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exerciseMediaRanges, fetchMediaRangeBatch, recordMediaVerification, seedMediaRangeFixture } from "../../scripts/performance/media-range-journey.mjs";

async function withFixture(t, run) {
  const root = mkdtempSync(path.join(os.tmpdir(), "rainfall-media-range-unit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assets = new Map();
  const fixture = seedMediaRangeFixture({ root, save: (_table, asset) => assets.set(asset.id, asset) }, Buffer.alloc(192));
  return run(fixture, assets, root);
}

function transport(fixture, assets, root, transform = response => response) {
  const batches = [];
  return { batches, request: async requests => {
    batches.push(requests.map(({ name }) => name));
    return requests.map(({ id, name, range }) => {
      if (id === fixture.corruptId) return transform({ status: 404, contentRange: null, body: [] }, name);
      const asset = assets.get(id);
      const file = path.join(root, "media", "sha256", asset.sha256.slice(0, 2), `${asset.sha256}.${asset.ext}`);
      const data = readFileSync(file);
      const [, left, right] = range.match(/^bytes=(\d*)-(\d*)$/u);
      const start = left ? Number(left) : data.length - Number(right);
      if (start >= data.length) return transform({ status: 416, contentRange: `bytes */${data.length}`, body: [] }, name);
      const end = left ? Number(right) : data.length - 1;
      return transform({ status: 206, contentRange: `bytes ${start}-${end}/${data.length}`, contentLength: String(end - start + 1),
        acceptRanges: "bytes", contentType: "audio/wav", body: [...data.subarray(start, end + 1)] }, name);
    });
  } };
}

test("media probe requests disjoint ranges in one batch and validates suffix, 416, and corrupted bytes", async t => {
  await withFixture(t, async (fixture, assets, root) => {
    const corrupt = assets.get(fixture.corruptId);
    const stored = readFileSync(path.join(root, "media", "sha256", corrupt.sha256.slice(0, 2), `${corrupt.sha256}.${corrupt.ext}`));
    assert.equal(stored.length, corrupt.bytes);
    assert.notEqual(createHash("sha256").update(stored).digest("hex"), corrupt.sha256);
    const { batches, request } = transport(fixture, assets, root);
    const report = await exerciseMediaRanges(fixture, request);
    assert.deepEqual(batches, [["header", "audio"], ["suffix", "unsatisfiable"], ["corrupt"]]);
    assert.deepEqual(report.responses.map(({ status }) => status), [206, 206, 206, 416, 404]);
    assert.deepEqual(report.failures, []);
  });
});

test("media probe catches matching headers with incorrect bytes and rejected responses with leaked media bytes", async t => {
  await withFixture(t, async (fixture, assets, root) => {
    const wrongRange = transport(fixture, assets, root, (response, name) => name === "audio"
      ? { ...response, body: new Array(response.body.length).fill(0) } : response);
    await assert.rejects(exerciseMediaRanges(fixture, wrongRange.request), /audio body/u);
    const leaked = transport(fixture, assets, root, (response, name) => name === "corrupt"
      ? { ...response, body: [...Buffer.from("corrupt-media")] } : response);
    await assert.rejects(exerciseMediaRanges(fixture, leaked.request), /corrupt body/u);
  });
});

test("media transport dispatches both initial reads before either completes and cancels an oversized reply", async () => {
  const pending = Promise.withResolvers();
  const seen = [];
  let cancelled = false;
  const fetching = fetchMediaRangeBatch({ net: { async fetch(url, { headers }) {
    seen.push(headers.Range);
    await pending.promise;
    if (url === "oversized") return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(257)); },
      cancel() { cancelled = true; },
    }));
    return new Response(new Uint8Array([1, 2]), { status: 206 });
  } } }, [{ url: "normal", range: "bytes=0-1" }, { url: "oversized", range: "bytes=8-9" }]);
  assert.deepEqual(seen, ["bytes=0-1", "bytes=8-9"]);
  pending.resolve();
  const [normal, oversized] = await fetching;
  assert.deepEqual(normal.body, [1, 2]);
  assert.equal(oversized.body, null);
  assert.equal(cancelled, true);
});

test("media verification requires one underlying full-file check and rejects missing and repeated checks", () => {
  const checked = { source: "core", kind: "core-query-phase", name: "media.assetVerification", durationMs: 32, bytes: 44 * 1024 * 1024 + 44, count: 1 };
  const report = { failures: [] };
  recordMediaVerification(report, [checked, { ...checked, bytes: 96 }], checked.bytes);
  assert.deepEqual(report.verification, { events: 1, checks: 1, totalMs: 32 });
  assert.deepEqual(report.failures, []);
  for (const events of [[], [checked, checked], [{ ...checked, count: 2 }]]) {
    const invalid = { failures: [] };
    recordMediaVerification(invalid, events, checked.bytes);
    assert.deepEqual(invalid.failures.map(({ name }) => name), ["mediaRange.assetVerification"]);
  }
});
