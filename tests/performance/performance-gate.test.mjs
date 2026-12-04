import assert from "node:assert/strict";
import test from "node:test";
import { ABSOLUTE_PROBE_BUDGETS_MS, compareCorePerformance, GATED_PROBES } from "../../scripts/performance/compare-core-performance.mjs";

function report(overrides = {}) {
  const { probes: probeOverrides, ...otherOverrides } = overrides;
  const defaultP95 = name => name === "studio.snapshot" ? 8
    : name === "renderer.snapshot.stringify" ? 1
    : name === "repository.all.settings" ? 4
    : name === "repository.workPage.search-no-match.100" ? 2
    : name === "repository.settingsByPrefix.target" ? 0.8
    : name === "repository.textCandidates.page.50" ? 1
    : 0.1;
  const probes = new Map([...GATED_PROBES, ...Object.keys(ABSOLUTE_PROBE_BUDGETS_MS)].map(name => [name, { name, p95Ms: defaultP95(name) }]));
  for (const probe of probeOverrides ?? []) probes.set(probe.name, probe);
  return {
    schema: "rainfall.core-synthetic-performance.v1",
    scale: 0.1,
    iterations: 30,
    counts: { works: 1000, runs: 1000, steps: 1000, exceptions: 1000, completions: 1000, units: 1000, operations: 1000, settings: 5000, textCandidates: 500, musicCandidates: 100 },
    probes: probeOverrides?.length === 0 ? [] : [...probes.values()],
    snapshotReadMetrics: { calls: 49, rows: 8032 },
    snapshotPayloadBytes: 1_000_000,
    ...otherOverrides,
  };
}

test("performance gate allows stable probes within the 20% regression budget", () => {
  const result = compareCorePerformance(report(), report({ probes: [
    { name: "repository.workPage.100", p95Ms: 0.4 },
    { name: "repository.workPage.search.100", p95Ms: 0.6 },
    { name: "repository.workPage.search-no-match.100", p95Ms: 2.4 },
    { name: "repository.textCandidates.page.50", p95Ms: 1.2 },
    { name: "repository.runs.by-work", p95Ms: 0.12 },
    { name: "repository.runs.first-by-work", p95Ms: 0.12 },
    { name: "repository.steps.by-run", p95Ms: 0.12 },
    { name: "repository.exceptions.by-entity-code", p95Ms: 0.12 },
    { name: "repository.exceptions.active-by-scope", p95Ms: 0.12 },
    { name: "repository.completions.by-work-plan", p95Ms: 0.12 },
    { name: "repository.runs.legacy-schedule-status", p95Ms: 0.25 },
    { name: "repository.settingsByPrefix.target", p95Ms: 1.4 },
    { name: "repository.all.settings", p95Ms: 5.3 },
    { name: "repository.dotCandidates.by-identity", p95Ms: 0.25 },
    { name: "repository.units.submitted-user-report", p95Ms: 0.25 },
    { name: "repository.operations.dispatching", p95Ms: 0.25 },
    { name: "repository.operations.tme-submission.by-job", p95Ms: 0.25 },
    { name: "repository.operations.by-key", p95Ms: 0.125 },
    { name: "repository.operations.music.by-draft", p95Ms: 0.125 },
    { name: "repository.operations.provider-risk", p95Ms: 0.125 },
    { name: "repository.operations.profile-risk", p95Ms: 0.125 },
    { name: "repository.operations.production-flow.by-run", p95Ms: 0.125 },
    { name: "repository.candidates.by-draft", p95Ms: 0.125 },
    { name: "studio.snapshot", p95Ms: 10 },
    { name: "renderer.snapshot.stringify", p95Ms: 1.6 },
  ] }));
  assert.equal(result.passed, true);
});

test("performance gate rejects material P95 regressions and repository read-call growth", () => {
  const candidate = report({
    probes: [
      { name: "repository.workPage.100", p95Ms: 0.3 },
      { name: "repository.workPage.search.100", p95Ms: 0.5 },
      { name: "repository.workPage.search-no-match.100", p95Ms: 2 },
      { name: "repository.textCandidates.page.50", p95Ms: 51 },
      { name: "repository.runs.by-work", p95Ms: 10 },
      { name: "repository.runs.first-by-work", p95Ms: 0.1 },
      { name: "repository.steps.by-run", p95Ms: 0.1 },
      { name: "repository.exceptions.by-entity-code", p95Ms: 0.1 },
      { name: "repository.exceptions.active-by-scope", p95Ms: 0.1 },
      { name: "repository.completions.by-work-plan", p95Ms: 0.1 },
      { name: "repository.runs.legacy-schedule-status", p95Ms: 3 },
      { name: "repository.settingsByPrefix.target", p95Ms: 0.8 },
      { name: "repository.all.settings", p95Ms: 4 },
      { name: "repository.dotCandidates.by-identity", p95Ms: 2 },
      { name: "repository.units.submitted-user-report", p95Ms: 2 },
      { name: "repository.operations.dispatching", p95Ms: 2 },
      { name: "repository.operations.tme-submission.by-job", p95Ms: 2 },
      { name: "repository.operations.by-key", p95Ms: 2 },
      { name: "repository.operations.music.by-draft", p95Ms: 2 },
      { name: "repository.operations.provider-risk", p95Ms: 2 },
      { name: "repository.operations.profile-risk", p95Ms: 2 },
      { name: "repository.operations.production-flow.by-run", p95Ms: 2 },
      { name: "repository.candidates.by-draft", p95Ms: 2 },
      { name: "studio.snapshot", p95Ms: 12 },
      { name: "renderer.snapshot.stringify", p95Ms: 1 },
    ],
    snapshotReadMetrics: { calls: 60, rows: 8032 },
  });
  const result = compareCorePerformance(report(), candidate);
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "studio.snapshot").passed, false);
  assert.equal(result.comparisons.find(row => row.name === "repository.dotCandidates.by-identity").passed, false);
  assert.equal(result.comparisons.find(row => row.name === "repository.units.submitted-user-report").passed, false);
  assert.equal(result.comparisons.find(row => row.name === "studio.snapshot.repository-read-calls").passed, false);
  assert.equal(result.comparisons.find(row => row.name === "repository.textCandidates.page.50").passed, false);
});

test("performance gate also bounds snapshot database rows and renderer payload growth", () => {
  const candidate = report({
    snapshotReadMetrics: { calls: 49, rows: 10_000 },
    snapshotPayloadBytes: 2_000_000,
  });
  const result = compareCorePerformance(report(), candidate);
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "studio.snapshot.repository-read-rows").passed, false);
  assert.equal(result.comparisons.find(row => row.name === "studio.snapshot.payload-bytes").passed, false);
});

test("performance gate rejects unlike fixtures and missing probes", () => {
  assert.throws(() => compareCorePerformance(report(), report({ scale: 0.5 })), /PERFORMANCE_SCALE_MISMATCH/u);
  assert.throws(() => compareCorePerformance(report(), report({ probes: [] })), /PERFORMANCE_PROBE_MISSING/u);
  assert.throws(() => compareCorePerformance(report(), report({ snapshotPayloadBytes: undefined })), /PERFORMANCE_SNAPSHOT_PAYLOAD_BYTES_MISSING/u);
});
