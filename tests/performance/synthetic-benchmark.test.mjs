import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const script = path.resolve("scripts/performance/benchmark-synthetic.mjs");

test("synthetic benchmark creates and measures isolated representative data", () => {
  const result = spawnSync(process.execPath, [script, "--scale=0.005", "--iterations=8"], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schema, "rainfall.synthetic-performance.v1");
  assert.equal(report.totalRows, Object.values(report.counts).reduce((sum, count) => sum + count, 0));
  assert.equal(report.counts.works, 50);
  assert.equal(report.counts.runs, 50);
  assert.equal(report.counts.items, 500);
  assert.equal(report.counts.stages, 500);
  assert.equal(report.counts.activities, 500);
  assert.equal(report.counts.settings, 250);
  assert.ok(report.syntheticDatabaseBytes > 0);
  assert.ok(report.seedDurationMs >= 0);
  assert.ok(report.probes.length >= 6);
  for (const probe of report.probes) {
    assert.ok(probe.samples >= 5);
    assert.ok(probe.p50Ms >= 0);
    assert.ok(probe.p95Ms >= probe.p50Ms);
    assert.ok(probe.p99Ms >= probe.p95Ms);
    assert.ok(probe.rows > 0);
  }
  assert.match(report.scope, /synthetic SQLite only/u);
  assert.doesNotMatch(result.stdout, /[A-Z]:\\Users\\/u, "report must not expose user filesystem paths");
});
