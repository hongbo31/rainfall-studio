import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const RENDERER_JOURNEY_BUDGETS_MS = Object.freeze({
  initialOverview: 1_000,
  planCenterColdMs: 1_000,
  taskCenterColdMs: 1_000,
  planCenterReadyP95: 1_000,
  taskCenterReadyP95: 1_000,
  planSearchP95: 750,
  taskSearchP95: 750,
});
const relativeRegression = 0.35;
const additiveNoiseMs = 150;
const expectedSamples = 30;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1] * 10) / 10;
}

function validate(report, label, requirePass) {
  if (!report || report.schema !== "rainfall.renderer-journey-performance.v2")
    throw Error(`${label.toUpperCase()}_SCHEMA_INVALID`);
  const rows = report.fixture?.plans;
  if (![1_000, 10_000].includes(rows) || report.fixture?.tasks !== rows || report.fixture?.pageSize !== 50 ||
      report.fixture?.scale !== rows / 1_000 || report.fixture?.searchSamples !== expectedSamples)
    throw Error(`${label.toUpperCase()}_FIXTURE_INVALID`);
  for (const name of Object.keys(RENDERER_JOURNEY_BUDGETS_MS)) {
    if (!Number.isFinite(report.metrics?.[name]) || report.metrics[name] < 0)
      throw Error(`${label.toUpperCase()}_METRIC_INVALID:${name}`);
    if (requirePass && report.metrics[name] > RENDERER_JOURNEY_BUDGETS_MS[name])
      throw Error(`${label.toUpperCase()}_ABSOLUTE_BUDGET_FAILED:${name}`);
  }
  for (const [metric, sampleName] of [
    ["planCenterReadyP95", "planCenterReadyMs"], ["taskCenterReadyP95", "taskCenterReadyMs"],
    ["planSearchP95", "planSearchMs"], ["taskSearchP95", "taskSearchMs"],
  ]) {
    const samples = report.samples?.[sampleName];
    if (!Array.isArray(samples) || samples.length !== expectedSamples ||
        samples.some(value => !Number.isFinite(value) || value < 0) ||
        percentile95(samples) !== report.metrics[metric])
      throw Error(`${label.toUpperCase()}_SAMPLES_INVALID:${sampleName}`);
  }
  if (requirePass && report.passed !== true)
    throw Error(`${label.toUpperCase()}_ABSOLUTE_BUDGET_FAILED`);
  return report;
}

export function compareRendererJourney(baselineValue, candidateValue) {
  const baseline = validate(baselineValue, "baseline", false);
  const candidate = validate(candidateValue, "candidate", true);
  if (baseline.fixture.scale !== candidate.fixture.scale || baseline.fixture.plans !== candidate.fixture.plans ||
      baseline.fixture.tasks !== candidate.fixture.tasks || baseline.fixture.pageSize !== candidate.fixture.pageSize)
    throw Error("RENDERER_FIXTURES_INCOMPARABLE");
  const comparisons = Object.entries(RENDERER_JOURNEY_BUDGETS_MS).map(
    ([name, absoluteBudgetMs]) => {
      const beforeMs = baseline.metrics[name];
      const actualMs = candidate.metrics[name];
      const relativeBudgetMs =
        beforeMs * (1 + relativeRegression) + additiveNoiseMs;
      const budgetMs = Math.min(absoluteBudgetMs, relativeBudgetMs);
      return {
        name,
        baselineMs: beforeMs,
        candidateMs: actualMs,
        budgetMs: Math.round(budgetMs * 10) / 10,
        absoluteBudgetMs,
        passed: actualMs <= budgetMs,
      };
    },
  );
  return {
    schema: "rainfall.renderer-journey-gate.v1",
    relativeRegression,
    additiveNoiseMs,
    passed: comparisons.every((item) => item.passed),
    comparisons,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const [baselinePath, candidatePath, outputPath] = process.argv.slice(2);
    if (!baselinePath || !candidatePath)
      throw Error(
        "USAGE: compare-renderer-journey.mjs <baseline.json> <candidate.json> [output.json]",
      );
    const report = compareRendererJourney(
      JSON.parse(fs.readFileSync(baselinePath, "utf8")),
      JSON.parse(fs.readFileSync(candidatePath, "utf8")),
    );
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    if (outputPath) fs.writeFileSync(outputPath, serialized, "utf8");
    process.stdout.write(serialized);
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "RENDERER_JOURNEY_COMPARISON_FAILED"}\n`,
    );
    process.exitCode = 2;
  }
}
