import assert from "node:assert/strict";
import test from "node:test";
import { compareRendererBundle } from "../../scripts/performance/compare-renderer-bundle.mjs";

function report(overrides = {}) {
  return {
    schema: "rainfall.renderer-bundle-performance.v1",
    entryJavaScript: { bytes: 390_000, gzipBytes: 123_000 },
    entryStylesheet: { bytes: 71_000, gzipBytes: 15_000 },
    initialTransfer: { bytes: 461_000, gzipBytes: 138_000 },
    javascriptChunks: { count: 24, totalBytes: 900_000, totalGzipBytes: 280_000, maxChunkBytes: 147_000, maxChunkGzipBytes: 46_000 },
    ...overrides,
  };
}

test("renderer bundle gate accepts a reduced entry with deferred pages", () => {
  const oldBundle = report({
    entryJavaScript: { bytes: 920_000, gzipBytes: 282_000 },
    entryStylesheet: { bytes: 91_000, gzipBytes: 18_000 },
    initialTransfer: { bytes: 1_011_000, gzipBytes: 300_000 },
    javascriptChunks: { count: 1, totalBytes: 920_000, totalGzipBytes: 282_000, maxChunkBytes: 0, maxChunkGzipBytes: 0 },
  });
  const result = compareRendererBundle(oldBundle, report());
  assert.equal(result.passed, true);
  assert.ok(result.comparisons.every(row => row.passed));
});

test("renderer bundle gate blocks an entry regression even when it remains under the absolute budget", () => {
  const baseline = report();
  const candidate = report({
    entryJavaScript: { bytes: 490_000, gzipBytes: 160_000 },
    initialTransfer: { bytes: 561_000, gzipBytes: 175_000 },
  });
  const result = compareRendererBundle(baseline, candidate);
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "entry.javascript.bytes").passed, false);
  assert.equal(result.comparisons.find(row => row.name === "entry.javascript.gzipBytes").passed, false);
});

test("renderer bundle gate rejects over-budget chunks and invalid reports", () => {
  const result = compareRendererBundle(report(), report({
    javascriptChunks: { count: 24, totalBytes: 1_100_000, totalGzipBytes: 300_000, maxChunkBytes: 230_000, maxChunkGzipBytes: 75_000 },
  }));
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "javascriptChunks.maxChunkBytes").passed, false);
  assert.throws(() => compareRendererBundle({}, report()), /BASELINE_SCHEMA_INVALID/u);
});
