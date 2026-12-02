import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const RENDERER_BUNDLE_BUDGETS = Object.freeze({
  entryJavaScript: { bytes: 500_000, gzipBytes: 160_000 },
  entryStylesheet: { bytes: 100_000, gzipBytes: 30_000 },
  initialTransfer: { bytes: 600_000, gzipBytes: 190_000 },
  largestJavaScriptChunk: { bytes: 200_000, gzipBytes: 65_000 },
});
const REGRESSION_RATIO = 0.2;
const SIZE_NOISE_BYTES = 16 * 1024;
const GZIP_NOISE_BYTES = 8 * 1024;

function validate(report, label) {
  if (!report || report.schema !== "rainfall.renderer-bundle-performance.v1") throw Error(`${label.toUpperCase()}_SCHEMA_INVALID`);
  for (const [group, keys] of Object.entries({
    entryJavaScript: ["bytes", "gzipBytes"],
    entryStylesheet: ["bytes", "gzipBytes"],
    initialTransfer: ["bytes", "gzipBytes"],
    javascriptChunks: ["count", "maxChunkBytes", "maxChunkGzipBytes"],
  })) {
    for (const key of keys) {
      if (!Number.isFinite(report[group]?.[key]) || report[group][key] < 0) throw Error(`${label.toUpperCase()}_METRIC_INVALID:${group}.${key}`);
    }
  }
  return report;
}

export function compareRendererBundle(baselineValue, candidateValue) {
  const baseline = validate(baselineValue, "baseline");
  const candidate = validate(candidateValue, "candidate");
  const values = [
    ["entry.javascript.bytes", baseline.entryJavaScript.bytes, candidate.entryJavaScript.bytes, RENDERER_BUNDLE_BUDGETS.entryJavaScript.bytes, SIZE_NOISE_BYTES],
    ["entry.javascript.gzipBytes", baseline.entryJavaScript.gzipBytes, candidate.entryJavaScript.gzipBytes, RENDERER_BUNDLE_BUDGETS.entryJavaScript.gzipBytes, GZIP_NOISE_BYTES],
    ["entry.stylesheet.bytes", baseline.entryStylesheet.bytes, candidate.entryStylesheet.bytes, RENDERER_BUNDLE_BUDGETS.entryStylesheet.bytes, SIZE_NOISE_BYTES],
    ["entry.stylesheet.gzipBytes", baseline.entryStylesheet.gzipBytes, candidate.entryStylesheet.gzipBytes, RENDERER_BUNDLE_BUDGETS.entryStylesheet.gzipBytes, GZIP_NOISE_BYTES],
    ["initialTransfer.bytes", baseline.initialTransfer.bytes, candidate.initialTransfer.bytes, RENDERER_BUNDLE_BUDGETS.initialTransfer.bytes, SIZE_NOISE_BYTES],
    ["initialTransfer.gzipBytes", baseline.initialTransfer.gzipBytes, candidate.initialTransfer.gzipBytes, RENDERER_BUNDLE_BUDGETS.initialTransfer.gzipBytes, GZIP_NOISE_BYTES],
    ["javascriptChunks.maxChunkBytes", baseline.javascriptChunks.maxChunkBytes, candidate.javascriptChunks.maxChunkBytes, RENDERER_BUNDLE_BUDGETS.largestJavaScriptChunk.bytes, SIZE_NOISE_BYTES],
    ["javascriptChunks.maxChunkGzipBytes", baseline.javascriptChunks.maxChunkGzipBytes, candidate.javascriptChunks.maxChunkGzipBytes, RENDERER_BUNDLE_BUDGETS.largestJavaScriptChunk.gzipBytes, GZIP_NOISE_BYTES],
  ];
  const comparisons = values.map(([name, before, after, absoluteLimit, noise]) => {
    const relativeLimit = before * (1 + REGRESSION_RATIO) + noise;
    const limit = before > 0 ? Math.min(relativeLimit, absoluteLimit) : absoluteLimit;
    return { name, baseline: before, candidate: after, limit: Math.round(limit), absoluteBudget: absoluteLimit, passed: after <= limit };
  });
  return {
    schema: "rainfall.renderer-bundle-gate.v1",
    regressionRatio: REGRESSION_RATIO,
    passed: comparisons.every(item => item.passed),
    comparisons,
    baselineChunkCount: baseline.javascriptChunks.count,
    candidateChunkCount: candidate.javascriptChunks.count,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [baselinePath, candidatePath] = process.argv.slice(2);
    if (!baselinePath || !candidatePath) throw Error("USAGE: compare-renderer-bundle.mjs <baseline.json> <candidate.json>");
    const result = compareRendererBundle(JSON.parse(fs.readFileSync(baselinePath, "utf8")), JSON.parse(fs.readFileSync(candidatePath, "utf8")));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "RENDERER_BUNDLE_COMPARISON_FAILED"}\n`);
    process.exitCode = 2;
  }
}
