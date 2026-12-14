import test from "node:test";
import assert from "node:assert/strict";
import {
  compareRendererJourney,
  RENDERER_JOURNEY_BUDGETS_MS,
} from "../../scripts/performance/compare-renderer-journey.mjs";

const report = (metrics, scale = 1) => ({
  schema: "rainfall.renderer-journey-performance.v2",
  passed: true,
  fixture: { scale, plans: scale * 1_000, tasks: scale * 1_000, pageSize: 50, searchSamples: 30 },
  samples: {
    planCenterReadyMs: Array(30).fill(metrics.planCenterReadyP95),
    taskCenterReadyMs: Array(30).fill(metrics.taskCenterReadyP95),
    planSearchMs: Array(30).fill(metrics.planSearchP95),
    taskSearchMs: Array(30).fill(metrics.taskSearchP95),
  },
  metrics,
});
const baseline = Object.fromEntries(
  Object.keys(RENDERER_JOURNEY_BUDGETS_MS).map((name) => [name, 500]),
);

test("renderer journey gate passes a comparable 1,000-row synthetic run", () => {
  const result = compareRendererJourney(
    report(baseline),
    report({ ...baseline, taskCenterReadyP95: 650 }),
  );
  assert.equal(result.passed, true);
  assert.equal(
    result.comparisons.find((item) => item.name === "taskCenterReadyP95")
      .budgetMs,
    825,
  );
});

test("renderer journey gate rejects latency regressions even below the absolute ceiling", () => {
  const result = compareRendererJourney(
    report(baseline),
    report({ ...baseline, planCenterReadyP95: 900 }),
  );
  assert.equal(result.passed, false);
  assert.equal(
    result.comparisons.find((item) => item.name === "planCenterReadyP95")
      .passed,
    false,
  );
});

test("renderer journey gate allows an over-budget baseline when the candidate recovers below budget", () => {
  const slowBaseline = {
    ...report({ ...baseline, planCenterReadyP95: 7_000 }),
    passed: false,
  };
  const result = compareRendererJourney(
    slowBaseline,
    report({ ...baseline, planCenterReadyP95: 400 }),
  );
  assert.equal(result.passed, true);
});

test("renderer journey gate rejects absolute over-budget results and malformed reports", () => {
  assert.throws(
    () =>
      compareRendererJourney(
        report(baseline),
        report({ ...baseline, initialOverview: 5_001 }),
      ),
    /ABSOLUTE_BUDGET_FAILED/,
  );
  assert.throws(
    () =>
      compareRendererJourney(report(baseline), {
        ...report(baseline),
        metrics: {},
      }),
    /METRIC_INVALID/,
  );
});

test("renderer journey gate enforces the tightened 10x task search budget", () => {
  const candidate = report({ ...baseline, taskSearchP95: 751 }, 10);
  assert.throws(
    () => compareRendererJourney(report(baseline, 10), candidate),
    /CANDIDATE_ABSOLUTE_BUDGET_FAILED:taskSearchP95/,
  );
});

test("renderer journey gate enforces first-visit center budgets separately from warm P95", () => {
  const candidate = report({ ...baseline, planCenterColdMs: 1_001 });
  assert.throws(
    () => compareRendererJourney(report(baseline), candidate),
    /CANDIDATE_ABSOLUTE_BUDGET_FAILED:planCenterColdMs/,
  );
});

test("renderer journey gate rejects reports without matching repeated search samples", () => {
  const candidate = { ...report(baseline), samples: { ...report(baseline).samples, taskSearchMs: [500] } };
  assert.throws(
    () => compareRendererJourney(report(baseline), candidate),
    /CANDIDATE_SAMPLES_INVALID:taskSearchMs/,
  );
});

test("renderer journey gate rejects comparisons across different synthetic scales", () => {
  assert.throws(
    () => compareRendererJourney(report(baseline, 1), report(baseline, 10)),
    /FIXTURES_INCOMPARABLE/,
  );
  assert.equal(compareRendererJourney(report(baseline, 10), report(baseline, 10)).passed, true);
});
