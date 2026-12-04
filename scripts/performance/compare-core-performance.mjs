import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MAX_REGRESSION_RATIO = 0.2;
export const DEFAULT_NOISE_FLOOR_MS = 0.5;
export const ABSOLUTE_PROBE_BUDGETS_MS = Object.freeze({
  // First-page inbox reads are newly introduced in this benchmark generation,
  // so keep an absolute guard until a checked-in historical baseline includes it.
  "repository.textCandidates.page.50": 50,
});
export const GATED_PROBES = Object.freeze([
  "repository.workPage.100",
  "repository.workPage.search.100",
  "repository.workPage.search-no-match.100",
  "repository.runs.by-work",
  "repository.runs.first-by-work",
  "repository.steps.by-run",
  "repository.exceptions.by-entity-code",
  "repository.exceptions.active-by-scope",
  "repository.completions.by-work-plan",
  "repository.runs.legacy-schedule-status",
  "repository.settingsByPrefix.target",
  "repository.all.settings",
  "repository.dotCandidates.by-identity",
  "repository.units.submitted-user-report",
  "repository.operations.dispatching",
  "repository.operations.tme-submission.by-job",
  "repository.operations.by-key",
  "repository.operations.music.by-draft",
  "repository.operations.provider-risk",
  "repository.operations.profile-risk",
  "repository.operations.production-flow.by-run",
  "repository.candidates.by-draft",
  "repository.candidates.by-output-identity",
  "repository.candidates.by-operation-output",
  "repository.candidates.by-operation",
  "repository.candidates.pending-selection",
  "repository.occurrences.by-key",
  "repository.occurrences.by-plan-date-with-run",
  "repository.occurrences.has-running-for-plan",
  "repository.textCandidates.inbox-evaluation",
  "repository.textCandidates.inbox-by-item-key",
  "repository.textCandidates.inbox-by-external-item",
  "repository.evaluations.by-draft-pair",
  "repository.workflowLedger.by-operation-ids",
  "repository.workflowLedger.by-date-unit",
  "repository.workflowLedger.by-budget",
  "studio.snapshot",
  "renderer.snapshot.stringify",
]);

function validateReport(report, label) {
  if (!report || report.schema !== "rainfall.core-synthetic-performance.v1")
    throw Error(`${label.toUpperCase()}_SCHEMA_INVALID`);
  if (!Number.isFinite(report.scale) || !Number.isInteger(report.iterations) || !Array.isArray(report.probes))
    throw Error(`${label.toUpperCase()}_REPORT_INVALID`);
  return report;
}

export function compareCorePerformance(baselineValue, candidateValue, options = {}) {
  const baseline = validateReport(baselineValue, "baseline");
  const candidate = validateReport(candidateValue, "candidate");
  const maxRegressionRatio = options.maxRegressionRatio ?? DEFAULT_MAX_REGRESSION_RATIO;
  const noiseFloorMs = options.noiseFloorMs ?? DEFAULT_NOISE_FLOOR_MS;
  if (baseline.scale !== candidate.scale) throw Error("PERFORMANCE_SCALE_MISMATCH");
  if (JSON.stringify(baseline.counts) !== JSON.stringify(candidate.counts)) throw Error("PERFORMANCE_FIXTURE_MISMATCH");

  const baselineProbes = new Map(baseline.probes.map(probe => [probe.name, probe]));
  const candidateProbes = new Map(candidate.probes.map(probe => [probe.name, probe]));
  const comparisons = GATED_PROBES.map(name => {
    const before = baselineProbes.get(name);
    const after = candidateProbes.get(name);
    if (!before || !after || !Number.isFinite(before.p95Ms) || !Number.isFinite(after.p95Ms))
      throw Error(`PERFORMANCE_PROBE_MISSING:${name}`);
    const limitMs = before.p95Ms * (1 + maxRegressionRatio) + noiseFloorMs;
    return {
      name,
      baselineP95Ms: before.p95Ms,
      candidateP95Ms: after.p95Ms,
      limitP95Ms: Number(limitMs.toFixed(3)),
      passed: after.p95Ms <= limitMs,
    };
  });

  for (const [name, limitMs] of Object.entries(ABSOLUTE_PROBE_BUDGETS_MS)) {
    const after = candidateProbes.get(name);
    if (!after || !Number.isFinite(after.p95Ms))
      throw Error(`PERFORMANCE_PROBE_MISSING:${name}`);
    comparisons.push({
      name,
      baselineP95Ms: null,
      candidateP95Ms: after.p95Ms,
      limitP95Ms: limitMs,
      passed: after.p95Ms <= limitMs,
    });
  }

  const beforeCalls = baseline.snapshotReadMetrics?.calls;
  const afterCalls = candidate.snapshotReadMetrics?.calls;
  if (!Number.isInteger(beforeCalls) || !Number.isInteger(afterCalls))
    throw Error("PERFORMANCE_SNAPSHOT_READ_COUNT_MISSING");
  const callLimit = Math.max(beforeCalls + 2, Math.ceil(beforeCalls * (1 + maxRegressionRatio)));
  comparisons.push({
    name: "studio.snapshot.repository-read-calls",
    baselineCalls: beforeCalls,
    candidateCalls: afterCalls,
    limitCalls: callLimit,
    passed: afterCalls <= callLimit,
  });

  const beforeRows = baseline.snapshotReadMetrics?.rows;
  const afterRows = candidate.snapshotReadMetrics?.rows;
  if (!Number.isInteger(beforeRows) || !Number.isInteger(afterRows))
    throw Error("PERFORMANCE_SNAPSHOT_READ_ROWS_MISSING");
  const rowLimit = Math.max(beforeRows + 100, Math.ceil(beforeRows * (1 + maxRegressionRatio)));
  comparisons.push({
    name: "studio.snapshot.repository-read-rows",
    baselineRows: beforeRows,
    candidateRows: afterRows,
    limitRows: rowLimit,
    passed: afterRows <= rowLimit,
  });

  const beforeBytes = baseline.snapshotPayloadBytes;
  const afterBytes = candidate.snapshotPayloadBytes;
  if (!Number.isInteger(beforeBytes) || !Number.isInteger(afterBytes) || beforeBytes < 0 || afterBytes < 0)
    throw Error("PERFORMANCE_SNAPSHOT_PAYLOAD_BYTES_MISSING");
  const payloadLimit = Math.max(beforeBytes + 64 * 1024, Math.ceil(beforeBytes * (1 + maxRegressionRatio)));
  comparisons.push({
    name: "studio.snapshot.payload-bytes",
    baselineBytes: beforeBytes,
    candidateBytes: afterBytes,
    limitBytes: payloadLimit,
    passed: afterBytes <= payloadLimit,
  });

  return {
    schema: "rainfall.core-performance-gate.v1",
    scale: baseline.scale,
    maxRegressionRatio,
    noiseFloorMs,
    passed: comparisons.every(result => result.passed),
    comparisons,
  };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [baselineFile, candidateFile] = process.argv.slice(2);
    if (!baselineFile || !candidateFile) throw Error("USAGE: compare-core-performance.mjs <baseline.json> <candidate.json>");
    const result = compareCorePerformance(readJson(baselineFile), readJson(candidateFile));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "PERFORMANCE_COMPARISON_FAILED"}\n`);
    process.exitCode = 2;
  }
}
