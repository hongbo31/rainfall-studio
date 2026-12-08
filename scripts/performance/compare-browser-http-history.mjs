import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const schema = "rainfall.browser-http-journey-performance.v1";
const metric = "publicationHistoryColdBrowserMs";
export const browserHistoryComparisonBudget = Object.freeze({ relativeRegression: 0.25, additiveNoiseMs: 50 });

function validate(report, name, requirePass) {
  if (report?.schema !== schema || report.runtime?.authenticatedLocalHttp !== true ||
      report.runtime?.coreUtilityProcess !== true || report.runtime?.offlineAcceptance !== true ||
      report.runtime?.headlessChromium !== true) throw Error(`${name}_REPORT_INVALID`);
  if (report.fixture?.scale !== 10 || report.fixture.plans !== 10_000 || report.fixture.tasks !== 10_000 ||
      report.fixture.publicationHistoryReceipts !== 30_000 || report.fixture.pageSize !== 50)
    throw Error(`${name}_FIXTURE_INVALID`);
  if (!Number.isFinite(report[metric]) || report[metric] <= 0 || report.budgetsMs?.[metric] !== 2_000)
    throw Error(`${name}_MEASUREMENT_INVALID`);
  if (requirePass && (report.passed !== true || report.failures?.length !== 0))
    throw Error(`${name}_ABSOLUTE_BUDGET_FAILED`);
}

export function compareBrowserHttpHistory(baseline, candidate) {
  validate(baseline, "BASELINE", false);
  validate(candidate, "CANDIDATE", true);
  const limitMs = baseline[metric] * (1 + browserHistoryComparisonBudget.relativeRegression) +
    browserHistoryComparisonBudget.additiveNoiseMs;
  const passed = candidate[metric] <= limitMs;
  return {
    schema: "rainfall.browser-http-history-comparison.v1",
    metric,
    baselineMs: baseline[metric],
    candidateMs: candidate[metric],
    limitMs: Number(limitMs.toFixed(2)),
    budget: browserHistoryComparisonBudget,
    passed,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [baselinePath, candidatePath, outputPath] = process.argv.slice(2);
  if (!baselinePath || !candidatePath || !outputPath)
    throw Error("USAGE: compare-browser-http-history.mjs <baseline.json> <candidate.json> <output.json>");
  const comparison = compareBrowserHttpHistory(
    JSON.parse(fs.readFileSync(baselinePath, "utf8")), JSON.parse(fs.readFileSync(candidatePath, "utf8")));
  fs.writeFileSync(outputPath, JSON.stringify(comparison, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(JSON.stringify(comparison) + "\n");
  if (!comparison.passed) process.exitCode = 1;
}
