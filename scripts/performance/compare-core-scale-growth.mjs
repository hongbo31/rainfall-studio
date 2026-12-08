import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPORT_SCHEMA = "rainfall.core-synthetic-performance.v1";
export const MIN_SAMPLES = 30;
export const MAX_GROWTH_RATIO = 2;
// Very small indexed reads fluctuate by hundredths of a millisecond on Windows.
// The floor is an absolute ceiling, never a multiplier on the 1x result.
export const MIN_ABSOLUTE_BUDGET_MS = 0.15;
// Only reads with a bounded result set or a single fixture identity belong here.
// Full-list reads and filters whose matching rows grow with scale have a
// different cost model and are covered by the same-scale baseline comparison.
export const SCALE_GATED_PROBES = Object.freeze([
  "repository.workPage.100",
  "repository.textCandidates.page.50",
  "repository.runs.first-by-work",
  "repository.exceptions.active-by-scope",
  "repository.completions.by-work-plan",
  "repository.runs.legacy-schedule-status",
  "repository.dotCandidates.by-identity",
  "repository.operations.by-key",
  "repository.operations.provider-risk",
  "repository.candidates.by-output-identity",
  "repository.candidates.by-operation-output",
  "repository.occurrences.by-key",
  "repository.textCandidates.inbox-by-item-key",
  "repository.textCandidates.inbox-by-external-item",
  "repository.evaluations.by-draft-pair",
  "repository.workflowLedger.by-operation-ids",
]);

function checkedReport(value, scale) {
  if (!value || value.schema !== REPORT_SCHEMA) throw Error("CORE_SCALE_SCHEMA_INVALID");
  if (value.scale !== scale || !Number.isInteger(value.iterations) || value.iterations < MIN_SAMPLES ||
    !Array.isArray(value.probes) || !value.counts || Array.isArray(value.counts) ||
    typeof value.counts !== "object" || Object.keys(value.counts).length === 0)
    throw Error(`CORE_SCALE_REPORT_INVALID:${scale}`);
  return value;
}

export function compareCoreScaleGrowth(oneValue, tenValue) {
  const one = checkedReport(oneValue, 1);
  const ten = checkedReport(tenValue, 10);
  for (const [name, count] of Object.entries(one.counts)) {
    if (!Number.isSafeInteger(count) || count < 0 || ten.counts[name] !== count * 10)
      throw Error(`CORE_SCALE_FIXTURE_MISMATCH:${name}`);
  }
  if (Object.keys(one.counts).length !== Object.keys(ten.counts).length)
    throw Error("CORE_SCALE_FIXTURE_MISMATCH:keys");
  const byName = report => {
    const map = new Map();
    for (const probe of report.probes) {
      if (!probe || typeof probe.name !== "string" || map.has(probe.name))
        throw Error("CORE_SCALE_PROBE_SCHEMA_INVALID");
      map.set(probe.name, probe);
    }
    return map;
  };
  const oneProbes = byName(one), tenProbes = byName(ten);
  const comparisons = SCALE_GATED_PROBES.map(name => {
    const before = oneProbes.get(name), after = tenProbes.get(name);
    if (!before || !after || !Number.isInteger(before.samples) || before.samples < MIN_SAMPLES ||
      !Number.isInteger(after.samples) || after.samples < MIN_SAMPLES ||
      !Number.isFinite(before.p95Ms) || before.p95Ms < 0 ||
      !Number.isFinite(after.p95Ms) || after.p95Ms < 0)
      throw Error(`CORE_SCALE_PROBE_MISSING:${name}`);
    const limitMs = Math.max(before.p95Ms * MAX_GROWTH_RATIO, MIN_ABSOLUTE_BUDGET_MS);
    return {
      name,
      oneP95Ms: before.p95Ms,
      tenP95Ms: after.p95Ms,
      limitP95Ms: Number(limitMs.toFixed(3)),
      growthRatio: before.p95Ms === 0 ? null : Number((after.p95Ms / before.p95Ms).toFixed(2)),
      passed: after.p95Ms <= limitMs,
    };
  });
  return {
    schema: "rainfall.core-scale-growth-gate.v1",
    scales: [1, 10],
    minimumSamples: MIN_SAMPLES,
    maxGrowthRatio: MAX_GROWTH_RATIO,
    minimumAbsoluteBudgetMs: MIN_ABSOLUTE_BUDGET_MS,
    passed: comparisons.every(row => row.passed),
    comparisons,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [oneFile, tenFile] = process.argv.slice(2);
    if (!oneFile || !tenFile) throw Error("USAGE: compare-core-scale-growth.mjs <candidate-1.json> <candidate-10.json>");
    const result = compareCoreScaleGrowth(JSON.parse(fs.readFileSync(oneFile, "utf8")),
      JSON.parse(fs.readFileSync(tenFile, "utf8")));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "CORE_SCALE_COMPARISON_FAILED"}\n`);
    process.exitCode = 2;
  }
}
