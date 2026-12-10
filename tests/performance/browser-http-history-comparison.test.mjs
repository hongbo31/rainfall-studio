import assert from "node:assert/strict";
import test from "node:test";
import { compareBrowserHttpHistory } from "../../scripts/performance/compare-browser-http-history.mjs";

const report = (durationMs) => ({
  schema: "rainfall.browser-http-journey-performance.v1",
  runtime: { authenticatedLocalHttp: true, coreUtilityProcess: true, offlineAcceptance: true, headlessChromium: true },
  fixture: { scale: 10, plans: 10_000, tasks: 10_000, publicationHistoryReceipts: 30_000, pageSize: 50 },
  budgetsMs: { publicationHistoryColdBrowserMs: 2_000 },
  publicationHistoryColdBrowserMs: durationMs,
  failures: [], passed: true,
});

test("Browser history comparison accepts a measured improvement", () => {
  const result = compareBrowserHttpHistory(report(658.3), report(627));
  assert.equal(result.passed, true);
  assert.equal(result.baselineMs, 658.3);
  assert.equal(result.candidateMs, 627);
});

test("Browser history comparison fails a cold-read regression within the absolute budget", () => {
  assert.equal(compareBrowserHttpHistory(report(600), report(1_100)).passed, false);
});

test("Browser history comparison rejects mismatched fixtures and failed candidates", () => {
  assert.throws(() => compareBrowserHttpHistory(report(600), { ...report(700), fixture: { ...report(700).fixture, plans: 1_000 } }),
    /CANDIDATE_FIXTURE_INVALID/);
  assert.throws(() => compareBrowserHttpHistory(report(600), { ...report(700), passed: false }),
    /CANDIDATE_ABSOLUTE_BUDGET_FAILED/);
});
