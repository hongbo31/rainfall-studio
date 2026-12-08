import assert from "node:assert/strict";
import test from "node:test";
import {
  compareCoreScaleGrowth, MIN_SAMPLES, SCALE_GATED_PROBES,
} from "../../scripts/performance/compare-core-scale-growth.mjs";

function report(scale, p95 = 0.1) {
  return {
    schema: "rainfall.core-synthetic-performance.v1",
    scale,
    iterations: MIN_SAMPLES,
    counts: { works: 10_000 * scale, runs: 10_000 * scale, settings: 50_000 * scale },
    probes: SCALE_GATED_PROBES.map(name => ({ name, samples: MIN_SAMPLES, p95Ms: p95 })),
  };
}

test("indexed fixed-size reads stay within a 2x 1x-to-10x budget", () => {
  const one = report(1), ten = report(10, 0.19);
  const result = compareCoreScaleGrowth(one, ten);
  assert.equal(result.passed, true);
  assert.equal(result.comparisons.length, SCALE_GATED_PROBES.length);
  assert.ok(!result.comparisons.some(row => row.name === "repository.all.settings"),
    "intentional full-history reads must not masquerade as fixed-size indexed reads");
});

test("one slow indexed query fails without changing other probes", () => {
  const one = report(1, 0.3), ten = report(10, 0.4);
  const target = ten.probes.find(probe => probe.name === "repository.workPage.100");
  target.p95Ms = 0.601;
  const result = compareCoreScaleGrowth(one, ten);
  assert.equal(result.passed, false);
  assert.deepEqual(result.comparisons.filter(row => !row.passed).map(row => row.name), [target.name]);
  assert.equal(result.comparisons.find(row => row.name === target.name).limitP95Ms, 0.6);
});

test("sub-millisecond noise floor is explicit and bounded", () => {
  const one = report(1, 0.02), ten = report(10, 0.15);
  assert.equal(compareCoreScaleGrowth(one, ten).passed, true);
  ten.probes[0].p95Ms = 0.151;
  assert.equal(compareCoreScaleGrowth(one, ten).passed, false);
});

test("missing probes, samples, or wrong fixture scale fail closed", () => {
  const one = report(1), ten = report(10);
  ten.probes.pop();
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_PROBE_MISSING/);
  ten.probes = report(10).probes;
  ten.probes[0].samples = MIN_SAMPLES - 1;
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_PROBE_MISSING/);
  ten.probes[0].samples = MIN_SAMPLES;
  delete ten.probes[0].samples;
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_PROBE_MISSING/);
  ten.probes[0].samples = MIN_SAMPLES;
  ten.probes.push({ ...ten.probes[0] });
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_PROBE_SCHEMA_INVALID/);
  ten.probes.pop();
  ten.counts.works += 1;
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_FIXTURE_MISMATCH/);
  ten.counts.works -= 1;
  ten.counts = {};
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_REPORT_INVALID/);
  ten.counts = report(10).counts;
  ten.scale = 1;
  assert.throws(() => compareCoreScaleGrowth(one, ten), /CORE_SCALE_REPORT_INVALID/);
});
