import assert from "node:assert/strict";
import test from "node:test";
import { compareElectronJourney, ELECTRON_JOURNEY_COMPARISON_BUDGETS } from "../../scripts/performance/compare-electron-journey.mjs";
import { ELECTRON_JOURNEY_BUDGETS_MS, ELECTRON_STARTUP_MEASUREMENT } from "../../scripts/performance/benchmark-electron-journey.mjs";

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
      windowVisible: false, backgroundThrottlingDisabledForMeasurement: true, rowsProbeMeasurement: "navigation-start",
      navigationHeadingProbe: "dom-poll-20ms", startupMeasurement: ELECTRON_STARTUP_MEASUREMENT },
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

test("Electron journey comparisons require matching seeded task history", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10 });
  candidate.fixture.taskHistoryExecutions = 365;
  candidate.fixture.taskHistoryLatestLogCount = 10_001;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_TASK_HISTORY_FIXTURES_INCOMPARABLE/u);
  Object.assign(baseline.fixture, { taskHistoryExecutions: 365, taskHistoryLatestLogCount: 10_001 });
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
});

test("Electron journey comparisons require matching seeded task status workloads", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10 });
  candidate.fixture.taskStatusExecutions = 9_997;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_TASK_STATUS_FIXTURES_INCOMPARABLE/u);
  baseline.fixture.taskStatusExecutions = 9_997;
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
});

test("Electron journey comparisons require matching seeded Plan Center execution history", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10 });
  candidate.fixture.planHistoryExecutions = 10_000;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_HISTORY_FIXTURES_INCOMPARABLE/u);
  baseline.fixture.planHistoryExecutions = 10_000;
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  candidate.fixture.planHistoryAudioBytes = 44 * 1024 * 1024 + 44;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_HISTORY_FIXTURES_INCOMPARABLE/u);
  baseline.fixture.planHistoryAudioBytes = candidate.fixture.planHistoryAudioBytes;
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  candidate.fixture.planHistoryCoverBytes = 68;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_HISTORY_FIXTURES_INCOMPARABLE/u);
  baseline.fixture.planHistoryCoverBytes = candidate.fixture.planHistoryCoverBytes;
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
});

test("Electron relative gate compares common navigation even when the candidate runs additional probes", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10, main: 65, core: 64 });
  baseline.comparisonTelemetry = baseline.telemetry;
  candidate.comparisonTelemetry = report({ scale: 10, main: 21, core: 19 }).telemetry;
  const comparison = compareElectronJourney(baseline, candidate);
  assert.equal(comparison.comparisons.length, 31);
  assert.equal(comparison.comparisons.find(row => row.name === "main.publicationTasks.page.p95Ms").candidateMs, 21);
  assert.equal(comparison.passed, true);
  candidate.comparisonTelemetry["core.publicationTasks.page"].p95Ms = 65;
  assert.equal(compareElectronJourney(baseline, candidate).passed, false);
  candidate.passed = false;
  assert.throws(() => compareElectronJourney(baseline, candidate), /CANDIDATE_ABSOLUTE_BUDGET_FAILED/u);
});

test("Electron journey comparisons require matching lyric history fixture coverage", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10 });
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  Object.assign(candidate.fixture, { planHistoryUnrelatedLyricVersions: 30_000, planHistoryTargetLyricVersions: 3 });
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_LYRIC_HISTORY_FIXTURES_INCOMPARABLE/u);
  Object.assign(baseline.fixture, { planHistoryUnrelatedLyricVersions: 30_000, planHistoryTargetLyricVersions: 3 });
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  candidate.fixture.planHistoryUnrelatedLyricVersions = 3_000;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_LYRIC_HISTORY_FIXTURES_INCOMPARABLE/u);
});

test("Electron journey comparisons require matching second WAV size for the audio selection fixture", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10 });
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  candidate.fixture.planHistoryAlternateAudioBytes = 44 * 1024 * 1024 + 44;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_AUDIO_SELECTION_FIXTURES_INCOMPARABLE/u);
  baseline.fixture.planHistoryAlternateAudioBytes = candidate.fixture.planHistoryAlternateAudioBytes;
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  candidate.fixture.planHistoryAlternateAudioBytes += 16;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_AUDIO_SELECTION_FIXTURES_INCOMPARABLE/u);
});

test("Electron journey comparisons require matching media playback fixtures", () => {
  const baseline = report({ scale: 10 });
  const candidate = report({ scale: 10 });
  const coverage = { planHistoryMediaRangeBytes: 44 * 1024 * 1024 + 44, planHistoryCorruptMediaBytes: 96 };
  Object.assign(candidate.fixture, coverage);
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_MEDIA_RANGE_FIXTURES_INCOMPARABLE/u);
  Object.assign(baseline.fixture, coverage);
  assert.equal(compareElectronJourney(baseline, candidate).passed, true);
  baseline.fixture.planHistoryCorruptMediaBytes++;
  assert.throws(() => compareElectronJourney(baseline, candidate), /ELECTRON_PLAN_MEDIA_RANGE_FIXTURES_INCOMPARABLE/u);
});

test("Electron journey gate rejects a meaningful IPC regression below the absolute ceiling", () => {
  const result = compareElectronJourney(report(), report({ main: 40 }));
  assert.equal(result.passed, false);
  assert.equal(result.comparisons.find(row => row.name === "mainRpcP95Ms").budgetMs, 30);
});

test("Electron startup compares only times measured from process launch", () => {
  const baseline = report(), candidate = report();
  delete baseline.runtime.startupMeasurement;
  candidate.hiddenWindowJourney.initialOverviewMs = 900;
  const result = compareElectronJourney(baseline, candidate);
  assert.equal(result.passed, true);
  assert.equal(result.startupMeasurementComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("startupMeasurement"));
  assert.equal(result.comparisons.length, 30);

  baseline.runtime.startupMeasurement = ELECTRON_STARTUP_MEASUREMENT;
  assert.equal(compareElectronJourney(baseline, candidate).passed, false);
  delete candidate.runtime.startupMeasurement;
  assert.throws(() => compareElectronJourney(report(), candidate), /CANDIDATE_STARTUP_MEASUREMENT_PROFILE_INVALID/u);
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

test("legacy row probes do not affect navigation-start row comparisons or other renderer budgets", () => {
  const baseline = report(), candidate = report();
  delete baseline.runtime.rowsProbeMeasurement;
  baseline.hiddenWindowJourney.taskCenterRowsProbeP95Ms = 3.6;
  const result = compareElectronJourney(baseline, candidate);
  assert.equal(result.passed, true);
  assert.equal(result.rendererMeasurementComparable, true);
  assert.equal(result.rowsProbeMeasurementComparable, false);
  assert.ok(result.baselineMissingMetrics.includes("rowsProbeMeasurementProfile"));
  assert.ok(result.comparisons.some(row => row.name === "taskCenterP95Ms"));
  assert.ok(result.comparisons.every(row => !row.name.endsWith("RowsProbeP95Ms")));

  baseline.runtime.rowsProbeMeasurement = "navigation-start";
  assert.equal(compareElectronJourney(baseline, candidate).passed, false);

  delete candidate.runtime.rowsProbeMeasurement;
  assert.throws(() => compareElectronJourney(baseline, candidate), /CANDIDATE_ROWS_PROBE_MEASUREMENT_PROFILE_INVALID/u);
});

test("navigation totals compare only when both reports use the same heading poll", () => {
  const baseline = report(), candidate = report();
  delete baseline.runtime.navigationHeadingProbe;
  baseline.hiddenWindowJourney.planCenterP95Ms = 35;
  const compatible = compareElectronJourney(baseline, candidate);
  assert.equal(compatible.passed, true);
  assert.ok(compatible.baselineMissingMetrics.includes("navigationHeadingProbe"));
  assert.ok(compatible.comparisons.some(row => row.name === "planCenterRowsProbeP95Ms"));
  assert.ok(compatible.comparisons.every(row => row.name !== "planCenterP95Ms" && row.name !== "taskCenterP95Ms"));

  baseline.runtime.navigationHeadingProbe = "dom-poll-20ms";
  assert.equal(compareElectronJourney(baseline, candidate).passed, false);

  delete candidate.runtime.navigationHeadingProbe;
  assert.throws(() => compareElectronJourney(baseline, candidate), /CANDIDATE_NAVIGATION_HEADING_PROBE_INVALID/u);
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

test("Electron journey gate compares cold and repeat export only with matching bytes and SHA-256", () => {
  const baseline = report();
  const candidate = report();
  const bytes = 44 * 1024 * 1024 + 44;
  const sha256 = "a".repeat(64);
  for (const run of [baseline, candidate]) Object.assign(run.fixture, { workAudioExportBytes: bytes, workAudioExportSha256: sha256 });
  const probe = { bytes, sha256, transport: "electron-preload-ipc", resultFiles: 1, preservedSourceAndExistingData: true,
    coldMs: 100, repeatMs: 120 };
  candidate.workAudioExport = { ...probe, coldMs: 90, repeatMs: 80 };
  const seedOnly = compareElectronJourney(baseline, candidate);
  assert.ok(seedOnly.baselineMissingMetrics.includes("workAudioExport.coldMs"));
  baseline.workAudioExport = probe;
  const paired = compareElectronJourney(baseline, candidate);
  assert.equal(paired.passed, true);
  assert.equal(paired.comparisons.filter(row => row.name.startsWith("workAudioExport.")).length, 2);
  candidate.workAudioExport.repeatMs = 500;
  assert.equal(compareElectronJourney(baseline, candidate).passed, false);
  candidate.fixture.workAudioExportSha256 = "b".repeat(64);
  assert.throws(() => compareElectronJourney(baseline, candidate), /WORK_AUDIO_EXPORT_FIXTURES_INCOMPARABLE/u);
});

test("Electron materials gate checks matching archive fixtures and only compares measured baselines", () => {
  const baseline = report();
  const candidate = report();
  const fixture = { materialsExportUnits: 6, materialsExportSnapshots: 5, materialsExportAudioBytes: 46137388,
    materialsExportAudioSha256: "a".repeat(64), materialsExportCoverBytes: 68, materialsExportCoverSha256: "b".repeat(64) };
  for (const run of [baseline, candidate]) Object.assign(run.fixture, fixture);
  candidate.materialsExport = { exportMs: 500, concurrentRevisionMs: 10, transport: "electron-preload-ipc", uploaded: false,
    resultFiles: 1, preservedBatchAndExistingData: true, revisionCompletedDuringExport: true, verifiedDistinctMedia: 2,
    entries: 32, measurementBaseline: false };
  const seeded = compareElectronJourney(baseline, candidate);
  assert.ok(seeded.baselineMissingMetrics.includes("materialsExport.exportMs"));
  assert.ok(seeded.baselineMissingMetrics.includes("materialsExport.concurrentRevisionMs"));
  baseline.materialsExport = { exportMs: 600, concurrentRevisionMs: 575 };
  const paired = compareElectronJourney(baseline, candidate);
  assert.equal(paired.passed, true);
  assert.equal(paired.comparisons.filter(row => row.name.startsWith("materialsExport.")).length, 2);
  candidate.materialsExport.verifiedDistinctMedia = 5;
  assert.throws(() => compareElectronJourney(baseline, candidate), /MATERIALS_EXPORT_PROBE_INVALID/u);
  candidate.fixture.materialsExportCoverSha256 = "c".repeat(64);
  assert.throws(() => compareElectronJourney(baseline, candidate), /MATERIALS_EXPORT_FIXTURES_INCOMPARABLE/u);
});

test("Electron backup gate requires matching media and checks the approved SQLite backup report", () => {
  const baseline = report();
  const candidate = report();
  const paths = Array.from({ length: 5 }, (_, index) => ({ name: `media/sha256/ab/${"a".repeat(63)}${index}.wav`, bytes: 46137388 }));
  for (const run of [baseline, candidate]) run.fixture.backupExportPaths = paths;
  candidate.backupExport = { exportMs: 500, concurrentRevisionMs: 10, transport: "electron-preload-ipc", secretsIncluded: false,
    resultFiles: 1, preservedSourceAndExistingData: true, revisionCompletedDuringExport: true, verifiedUniqueMedia: 5,
    assets: 5, approvalsExcluded: true, approvalBytesRetained: false, entries: 7,
    databaseSha256: "a".repeat(64), archiveSha256: "b".repeat(64), measurementBaseline: false };
  const seeded = compareElectronJourney(baseline, candidate);
  assert.ok(seeded.baselineMissingMetrics.includes("backupExport.exportMs"));
  baseline.backupExport = { exportMs: 850, concurrentRevisionMs: 825 };
  const paired = compareElectronJourney(baseline, candidate);
  assert.equal(paired.passed, true);
  assert.equal(paired.comparisons.filter(row => row.name.startsWith("backupExport.")).length, 2);
  candidate.backupExport.approvalsExcluded = false;
  assert.throws(() => compareElectronJourney(baseline, candidate), /BACKUP_EXPORT_PROBE_INVALID/u);
  candidate.fixture.backupExportPaths = paths.slice(1);
  assert.throws(() => compareElectronJourney(baseline, candidate), /BACKUP_EXPORT_FIXTURES_INCOMPARABLE/u);
});

test("Electron restore gate validates the preserved previous library and compares matching archived media", () => {
  const baseline = report();
  const candidate = report();
  const paths = Array.from({ length: 5 }, (_, index) => ({ name: `media/sha256/ab/${"a".repeat(63)}${index}.wav`, bytes: 46137388 }));
  for (const run of [baseline, candidate]) run.fixture.backupRestorePaths = paths;
  candidate.backupRestore = { restoreMs: 600, concurrentRevisionMs: 8, transport: "electron-preload-ipc",
    sourcePreserved: true, revisionCompletedDuringRestore: true, verifiedUniqueMedia: 5, restoredMedia: 5,
    receiptPreserved: true, previousWorkspacePreserved: true, accountsRequireAuthorization: true, plansDisabled: true, walBytes: 1024,
    auditSourceHashVerified: true, archiveSha256: "a".repeat(64), databaseSha256: "b".repeat(64), measurementBaseline: false };
  const seeded = compareElectronJourney(baseline, candidate);
  assert.ok(seeded.baselineMissingMetrics.includes("backupRestore.restoreMs"));
  baseline.backupRestore = { restoreMs: 1_100, concurrentRevisionMs: 1_050 };
  const paired = compareElectronJourney(baseline, candidate);
  assert.equal(paired.passed, true);
  assert.equal(paired.comparisons.filter(row => row.name.startsWith("backupRestore.")).length, 2);
  candidate.backupRestore.previousWorkspacePreserved = false;
  assert.throws(() => compareElectronJourney(baseline, candidate), /BACKUP_RESTORE_PROBE_INVALID/u);
  candidate.fixture.backupRestorePaths = paths.slice(1);
  assert.throws(() => compareElectronJourney(baseline, candidate), /BACKUP_RESTORE_FIXTURES_INCOMPARABLE/u);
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
