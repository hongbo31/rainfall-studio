import assert from "node:assert/strict";
import test from "node:test";
import { compareElectronJourney, ELECTRON_JOURNEY_COMPARISON_BUDGETS } from "../../scripts/performance/compare-electron-journey.mjs";
import { ELECTRON_JOURNEY_BUDGETS_MS } from "../../scripts/performance/benchmark-electron-journey.mjs";

const rpcNames = ["planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"];
function report({ passed = true, main = 20, core = 18, queue = 1, tickP95 = 15, tickP99 = 25, tickPhaseMax = 125, scale = 1 } = {}) {
  const rows = 1_000 * scale;
  const telemetry = { mainRpcP95Ms: main, coreRpcP95Ms: core, coreQueueWaitP95Ms: queue,
    coreTickSamples: 16, coreTickP95Ms: tickP95, coreTickP99Ms: tickP99, coreTickPhaseMaxMs: tickPhaseMax };
  for (const source of ["main", "core"]) for (const name of rpcNames)
    telemetry[`${source}.${name}`] = { calls: 8, p95Ms: source === "main" ? main : core };
  return {
    schema: "rainfall.electron-ipc-journey-performance.v1",
    runtime: { electron: true, nativeRendererWindow: true, preloadIpc: true, coreUtilityProcess: true, offlineAcceptance: true,
      windowVisible: false, backgroundThrottlingDisabledForMeasurement: true },
    fixture: {
      scale,
      plans: rows,
      tasks: rows,
      publicationHistoryReceipts: rows * 3,
      publicationHistoryByPlatform: { fanqie: rows, qishui: rows, tme: rows },
      publicationHistoryQuery: "all-platforms (dashboard default)",
      publicationHistoryTimestampProfile: "repeated",
      publicationHistoryWarmSamples: 20,
      publicationTasksPageWarmSamples: 30,
      planAlbumStatusSamples: 30,
      planAlbumHistoryRowsPerKind: rows,
      pageSize: 50,
      temporaryDataRoot: true,
      productionData: false,
      externalNetwork: false,
    },
    hiddenWindowJourney: { initialOverviewMs: 500, planCenterP95Ms: 100, taskCenterP95Ms: 110, planCenterDispatchP95Ms: 20,
      taskCenterDispatchP95Ms: 22, planCenterRowsProbeP95Ms: 50, taskCenterRowsProbeP95Ms: 55, planCenterSearchMs: 300,
      taskCenterSearchMs: 350, taskProgressReadyMs: 150, publicationTasksPageBridgeP95Ms: 18,
      planAlbumStatusBridgeP95Ms: 12, publicationHistoryBridgeP95Ms: 22, publicationHistoryColdBridgeMs: 90,
      publicationHistoryWarmBridgeP95Ms: 10 },
    telemetry, budgetsMs: ELECTRON_JOURNEY_BUDGETS_MS, passed,
  };
}

test("Electron journey gate accepts a comparable run inside relative and absolute RPC budgets", () => {
  const result = compareElectronJourney(report(), report({ main: 28, core: 24, queue: 3 }));
  assert.equal(result.passed, true);
  assert.equal(result.relativeRegression, 0.25);
  assert.equal(result.additiveNoiseMs, 5);
  assert.equal(result.comparisons.length, 31);
});

test("Electron journey gate rejects a meaningful IPC regression below the absolute ceiling", () => {
  const result = compareElectronJourney(report(), report({ main: 40 }));
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "mainRpcP95Ms").budgetMs, 30);
});

test("Electron journey gate compares hidden-window renderer interactions only with the foreground-throttle profile", () => {
  const baseline = report();
  delete baseline.runtime.backgroundThrottlingDisabledForMeasurement;
  const result = compareElectronJourney(baseline, report());
  assert.equal(result.passed, true);
  assert.equal(result.rendererMeasurementComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("rendererInteractionMeasurementProfile"));
  assert.equal(result.comparisons.length, 21, "legacy RPC comparisons remain active; throttle-mismatched UI samples are skipped");
});

test("Electron journey candidate must declare the foreground-throttle renderer measurement profile", () => {
  const candidate = report();
  delete candidate.runtime.backgroundThrottlingDisabledForMeasurement;
  assert.throws(() => compareElectronJourney(report(), candidate), /CANDIDATE_RENDERER_MEASUREMENT_PROFILE_INVALID/u);
});

test("Electron journey applies paired and absolute budgets to renderer route, dispatch, search, and expansion timings", () => {
  const baseline = report();
  const candidate = report();
  candidate.hiddenWindowJourney.taskCenterP95Ms = 1_700;
  const result = compareElectronJourney(baseline, candidate);
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "taskCenterP95Ms").budgetMs, 142.5);
  candidate.hiddenWindowJourney.taskCenterP95Ms = ELECTRON_JOURNEY_BUDGETS_MS.taskCenterP95Ms + 1;
  candidate.passed = false;
  assert.throws(() => compareElectronJourney(baseline, candidate), /CANDIDATE_ABSOLUTE_BUDGET_FAILED/u);
});

test("Electron journey gate accepts recovery from a slow absolute-budget baseline", () => {
  const result = compareElectronJourney(report({ passed: false, main: 800 }), report({ main: 450 }));
  assert.equal(result.passed, true);
  assert.equal(result.comparisons.find(row => row.name === "mainRpcP95Ms").budgetMs, 500);
});

test("Electron journey gate bootstraps with explicit absolute-only status when baseline lacks telemetry", () => {
  const baseline = report();
  delete baseline.hiddenWindowJourney.publicationHistoryBridgeP95Ms;
  delete baseline.hiddenWindowJourney.publicationHistoryColdBridgeMs;
  delete baseline.hiddenWindowJourney.publicationHistoryWarmBridgeP95Ms;
  delete baseline.hiddenWindowJourney.publicationTasksPageBridgeP95Ms;
  delete baseline.hiddenWindowJourney.planAlbumStatusBridgeP95Ms;
  for (const key of ["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms", ...["main", "core"].flatMap(source =>
    rpcNames.map(name => `${source}.${name}`))]) delete baseline.telemetry[key];
  for (const key of ["coreTickSamples", "coreTickP95Ms", "coreTickP99Ms", "coreTickMaxMs", "coreTickPhaseSamples", "coreTickPhaseMaxMs", "coreTickErrorCount"])
    delete baseline.telemetry[key];
  baseline.budgetsMs = Object.fromEntries(Object.entries(baseline.budgetsMs).filter(([name]) => !name.startsWith("coreTick")));
  const result = compareElectronJourney(baseline, report());
  assert.equal(result.passed, true, "candidate still has to pass absolute budgets");
  assert.equal(result.baselineComparable, false);
  assert.equal(result.baselineMissingMetrics.length, 21);
  assert.equal(result.comparisons.length, 10, "comparable renderer journeys remain active while IPC history is bootstrapped");
});

test("Electron journey gate accepts pre-history baseline as absolute-only for the new read", () => {
  const baseline = report();
  delete baseline.fixture.publicationHistoryReceipts;
  delete baseline.hiddenWindowJourney.publicationHistoryBridgeP95Ms;
  delete baseline.hiddenWindowJourney.publicationHistoryColdBridgeMs;
  delete baseline.hiddenWindowJourney.publicationHistoryWarmBridgeP95Ms;
  baseline.budgetsMs = Object.fromEntries(Object.entries(baseline.budgetsMs)
    .filter(([name]) => !name.startsWith("publicationHistory")));
  for (const source of ["main", "core"]) delete baseline.telemetry[`${source}.publish.history`];
  const result = compareElectronJourney(baseline, report());
  assert.equal(result.passed, true);
  assert.equal(result.baselineComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("publicationHistoryBridgeP95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("publicationHistoryWarmBridgeP95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("main.publish.history.p95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("core.publish.history.p95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("mainRpcP95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("coreRpcP95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("coreQueueWaitP95Ms"));
  assert.ok(result.comparisons.every(row => !row.name.includes("publish.history") && !row.name.startsWith("publicationHistory") &&
    !["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms"].includes(row.name)));
  assert.equal(result.passed, true, "candidate absolute budgets and overlapping per-method probes still apply");
});

test("Electron journey gate skips incomparable publication-history metrics for the old Fanqie-only baseline", () => {
  const baseline = report();
  baseline.fixture.publicationHistoryReceipts = 1_000;
  delete baseline.fixture.publicationHistoryByPlatform;
  delete baseline.fixture.publicationHistoryQuery;
  delete baseline.fixture.publicationHistoryWarmSamples;
  const result = compareElectronJourney(baseline, report({ main: 21, core: 19, queue: 1 }));
  assert.equal(result.passed, true);
  assert.equal(result.baselineComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("publicationHistoryFixture"));
  assert.ok(result.comparisons.some(row => row.name === "main.planCenter.dashboard.p95Ms"));
  assert.ok(result.comparisons.every(row => !row.name.includes("publish.history") && !row.name.startsWith("publicationHistory") &&
    !["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms"].includes(row.name)));
});

test("Electron journey gate requires the same timestamp distribution for history comparisons", () => {
  const candidate = report();
  candidate.fixture.publicationHistoryTimestampProfile = "unique";
  const result = compareElectronJourney(report(), candidate);
  assert.equal(result.passed, true);
  assert.equal(result.baselineComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("publicationHistoryFixture"));
  assert.ok(!result.comparisons.some(row => row.name.includes("publish.history") || row.name.startsWith("publicationHistory") ||
    ["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms"].includes(row.name)));
  assert.ok(result.comparisons.some(row => row.name === "main.planCenter.dashboard.p95Ms"));
});

test("10x cold history allows the 30,000-row absolute ceiling and compares legacy one-second baselines", () => {
  const baseline = report({ scale: 10 });
  baseline.hiddenWindowJourney.publicationHistoryColdBridgeMs = 1_300;
  baseline.budgetsMs = { ...baseline.budgetsMs, publicationHistoryColdBridgeMs: 1_000 };
  const candidate = report({ scale: 10 });
  candidate.hiddenWindowJourney.publicationHistoryColdBridgeMs = 1_600;
  const accepted = compareElectronJourney(baseline, candidate);
  const comparison = accepted.comparisons.find(row => row.name === "publicationHistoryColdBridgeMs");
  assert.equal(accepted.passed, true);
  assert.equal(comparison.absoluteBudgetMs, 2_000);
  assert.equal(comparison.budgetMs, 1_630, "the paired baseline remains the tighter limit");

  candidate.hiddenWindowJourney.publicationHistoryColdBridgeMs = 1_700;
  assert.equal(compareElectronJourney(baseline, candidate).passed, false);
});

test("Electron journey gate compares Core tick percentiles and slowest tick phase", () => {
  const result = compareElectronJourney(report(), report({ tickP95: 20, tickP99: 35, tickPhaseMax: 160 }));
  assert.equal(result.passed, true);
  assert.ok(result.comparisons.some(row => row.name === "coreTickP95Ms"));
  const regression = compareElectronJourney(report(), report({ tickP95: 40 }));
  assert.equal(regression.passed, false);
  assert.equal(regression.comparisons.find(row => row.name === "coreTickP95Ms").budgetMs, 23.8);
  assert.equal(compareElectronJourney(report(), report({ tickP95: 51 })).passed, false);
  assert.equal(compareElectronJourney(report(), report({ tickP99: 101 })).passed, false);
  assert.equal(compareElectronJourney(report(), report({ tickPhaseMax: 251 })).passed, false);
});

test("Electron journey gate bootstraps missing tick telemetry from an older baseline", () => {
  const baseline = report();
  for (const name of ["coreTickSamples", "coreTickP95Ms", "coreTickP99Ms", "coreTickPhaseMaxMs", "coreTickMaxMs", "coreTickPhaseSamples", "coreTickErrorCount"])
    delete baseline.telemetry[name];
  baseline.budgetsMs = Object.fromEntries(Object.entries(baseline.budgetsMs).filter(([name]) => !name.startsWith("coreTick")));
  const result = compareElectronJourney(baseline, report());
  assert.equal(result.passed, true, "candidate still has to pass absolute Core tick budgets");
  assert.equal(result.baselineComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("coreTickP95Ms"));
  assert.ok(result.baselineMissingMetrics.includes("coreTickP99Ms"));
  assert.ok(result.baselineMissingMetrics.includes("coreTickPhaseMaxMs"));
  assert.ok(!result.comparisons.some(row => row.name.startsWith("coreTick")));
});

test("Electron journey gate uses absolute-only task-page comparison when warm sample profiles differ", () => {
  const baseline = report({ main: 20, core: 18 });
  baseline.fixture.publicationTasksPageWarmSamples = 20;
  const result = compareElectronJourney(baseline, report({ main: 22, core: 20 }));
  assert.equal(result.passed, true);
  assert.equal(result.baselineComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("publicationTasksPageFixture"));
  assert.ok(!result.comparisons.some(row => row.name === "publicationTasksPageBridgeP95Ms" ||
    row.name.endsWith(".publicationTasks.page.p95Ms") ||
    ["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms"].includes(row.name)));
  assert.ok(result.comparisons.some(row => row.name === "main.planCenter.dashboard.p95Ms"));
});

test("Electron journey gate still enforces the task-page absolute bridge budget during bootstrap", () => {
  const baseline = report();
  baseline.hiddenWindowJourney.publicationTasksPageBridgeP95Ms = 500;
  const candidate = report();
  candidate.hiddenWindowJourney.publicationTasksPageBridgeP95Ms =
    ELECTRON_JOURNEY_BUDGETS_MS.publicationTasksPageBridgeP95Ms + 1;
  const result = compareElectronJourney(baseline, candidate);
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "publicationTasksPageBridgeP95Ms").budgetMs,
    ELECTRON_JOURNEY_BUDGETS_MS.publicationTasksPageBridgeP95Ms);
});

test("Electron journey gate enforces the Plan Album status bridge budget", () => {
  const candidate = report();
  candidate.hiddenWindowJourney.planAlbumStatusBridgeP95Ms = ELECTRON_JOURNEY_BUDGETS_MS.planAlbumStatusBridgeP95Ms + 1;
  const baseline = report();
  baseline.hiddenWindowJourney.planAlbumStatusBridgeP95Ms = 500;
  const result = compareElectronJourney(baseline, candidate);
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "planAlbumStatusBridgeP95Ms").budgetMs,
    ELECTRON_JOURNEY_BUDGETS_MS.planAlbumStatusBridgeP95Ms);
});

test("Electron journey gate bootstraps Plan Album status as absolute-only when the baseline predates that probe", () => {
  const baseline = report();
  delete baseline.fixture.planAlbumStatusSamples;
  delete baseline.fixture.planAlbumHistoryRowsPerKind;
  delete baseline.hiddenWindowJourney.planAlbumStatusBridgeP95Ms;
  for (const source of ["main", "core"]) delete baseline.telemetry[`${source}.planAlbums.status`];
  baseline.budgetsMs = Object.fromEntries(Object.entries(baseline.budgetsMs)
    .filter(([name]) => name !== "planAlbumStatusBridgeP95Ms"));
  const result = compareElectronJourney(baseline, report());
  assert.equal(result.passed, true);
  assert.equal(result.baselineComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("planAlbumStatusFixture"));
  assert.ok(result.baselineMissingMetrics.includes("planAlbumStatusBridgeP95Ms"));
  assert.ok(!result.comparisons.some(row => row.name === "planAlbumStatusBridgeP95Ms" || row.name.endsWith(".planAlbums.status.p95Ms") ||
    ["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms"].includes(row.name)));
});

test("Electron journey gate compares only reports with matching synthetic scales", () => {
  assert.throws(() => compareElectronJourney(report(), report({ scale: 10 })), /FIXTURES_INCOMPARABLE/u);
  const sameScale = compareElectronJourney(report({ scale: 10 }), report({ scale: 10 }));
  assert.equal(sameScale.passed, true);
  assert.equal(sameScale.baselineComparable, true);
});

test("Electron journey gate rejects incompatible fixtures, missing probes, visible windows, and absolute failures", () => {
  const changedFixture = report();
  changedFixture.fixture.tasks = 999;
  assert.throws(() => compareElectronJourney(report(), changedFixture), /FIXTURE_INVALID/u);
  const missingHistoryFixture = report();
  delete missingHistoryFixture.fixture.publicationHistoryReceipts;
  assert.throws(() => compareElectronJourney(report(), missingHistoryFixture), /FIXTURE_INVALID/u);
  const missingWarmSamples = report();
  delete missingWarmSamples.fixture.publicationHistoryWarmSamples;
  assert.throws(() => compareElectronJourney(report(), missingWarmSamples), /FIXTURE_INVALID/u);
  const invalidTimestampProfile = report();
  invalidTimestampProfile.fixture.publicationHistoryTimestampProfile = "arbitrary";
  assert.throws(() => compareElectronJourney(report(), invalidTimestampProfile), /FIXTURE_INVALID/u);
  const missing = report();
  delete missing.telemetry["core.publicationTasks.progress"];
  assert.throws(() => compareElectronJourney(report(), missing), /METRIC_INVALID/u);
  const visible = report();
  visible.runtime.windowVisible = true;
  assert.throws(() => compareElectronJourney(report(), visible), /RUNTIME_INVALID/u);
  assert.throws(() => compareElectronJourney(report(), report({ passed: false })), /ABSOLUTE_BUDGET_FAILED/u);
  const noBudget = report();
  noBudget.budgetsMs = {};
  assert.throws(() => compareElectronJourney(noBudget, report()), /ABSOLUTE_BUDGETS_INCOMPARABLE/u);
  assert.ok(ELECTRON_JOURNEY_COMPARISON_BUDGETS.additiveNoiseMs > 0);
});
