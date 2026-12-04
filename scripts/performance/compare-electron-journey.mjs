import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { ELECTRON_JOURNEY_BUDGETS_MS, ELECTRON_STARTUP_MEASUREMENT } from "./benchmark-electron-journey.mjs";
import { workAudioExportBudgetsMs } from "./work-audio-export-journey.mjs";
import { materialsExportBudgetsMs } from "./materials-export-journey.mjs";
import { backupExportBudgetsMs } from "./backup-export-journey.mjs";
import { backupRestoreBudgetsMs } from "./backup-restore-journey.mjs";

export const ELECTRON_JOURNEY_COMPARISON_BUDGETS = Object.freeze({
  relativeRegression: 0.25,
  additiveNoiseMs: 5,
});

const schema = "rainfall.electron-ipc-journey-performance.v1";
const rpcNames = ["planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"];
const rendererMetricNames = new Set([
  "initialOverviewMs", "planCenterP95Ms", "taskCenterP95Ms", "planCenterDispatchP95Ms", "taskCenterDispatchP95Ms",
  "planCenterRowsProbeP95Ms", "taskCenterRowsProbeP95Ms", "planCenterSearchMs", "taskCenterSearchMs", "taskProgressReadyMs",
]);
const rowsProbeNames = new Set(["planCenterRowsProbeP95Ms", "taskCenterRowsProbeP95Ms"]);
const navigationTotalNames = new Set(["planCenterP95Ms", "taskCenterP95Ms"]);
const commonTelemetry = report => report.comparisonTelemetry ?? report.telemetry;
const metricPaths = [
  ...[...rendererMetricNames].map(name => [name, report => report.hiddenWindowJourney?.[name], ELECTRON_JOURNEY_BUDGETS_MS[name]]),
  ["mainRpcP95Ms", report => commonTelemetry(report).mainRpcP95Ms, ELECTRON_JOURNEY_BUDGETS_MS.mainRpcP95Ms],
  ["coreRpcP95Ms", report => commonTelemetry(report).coreRpcP95Ms, ELECTRON_JOURNEY_BUDGETS_MS.coreRpcP95Ms],
  ["coreQueueWaitP95Ms", report => commonTelemetry(report).coreQueueWaitP95Ms, ELECTRON_JOURNEY_BUDGETS_MS.coreQueueWaitP95Ms],
  ["coreTickP95Ms", report => commonTelemetry(report).coreTickP95Ms, ELECTRON_JOURNEY_BUDGETS_MS.coreTickP95Ms],
  ["coreTickP99Ms", report => commonTelemetry(report).coreTickP99Ms, ELECTRON_JOURNEY_BUDGETS_MS.coreTickP99Ms],
  ["coreTickPhaseMaxMs", report => commonTelemetry(report).coreTickPhaseMaxMs, ELECTRON_JOURNEY_BUDGETS_MS.coreTickPhaseMaxMs],
  ["publicationTasksPageBridgeP95Ms", report => report.hiddenWindowJourney?.publicationTasksPageBridgeP95Ms,
    ELECTRON_JOURNEY_BUDGETS_MS.publicationTasksPageBridgeP95Ms],
  ["planAlbumStatusBridgeP95Ms", report => report.hiddenWindowJourney?.planAlbumStatusBridgeP95Ms,
    ELECTRON_JOURNEY_BUDGETS_MS.planAlbumStatusBridgeP95Ms],
  ["publicationHistoryBridgeP95Ms", report => report.hiddenWindowJourney?.publicationHistoryBridgeP95Ms, ELECTRON_JOURNEY_BUDGETS_MS.publicationHistoryBridgeP95Ms],
  ["publicationHistoryColdBridgeMs", report => report.hiddenWindowJourney?.publicationHistoryColdBridgeMs, ELECTRON_JOURNEY_BUDGETS_MS.publicationHistoryColdBridgeMs],
  ["publicationHistoryWarmBridgeP95Ms", report => report.hiddenWindowJourney?.publicationHistoryWarmBridgeP95Ms, ELECTRON_JOURNEY_BUDGETS_MS.publicationHistoryWarmBridgeP95Ms],
  ...["main", "core"].flatMap(source => rpcNames.map(name => [
    `${source}.${name}.p95Ms`, report => commonTelemetry(report)[`${source}.${name}`]?.p95Ms,
    source === "main" ? ELECTRON_JOURNEY_BUDGETS_MS.mainRpcP95Ms : ELECTRON_JOURNEY_BUDGETS_MS.coreRpcP95Ms,
  ])),
];

function validate(report, label, requirePass) {
  if (!report || report.schema !== schema) throw Error(`${label.toUpperCase()}_SCHEMA_INVALID`);
  const runtime = report.runtime;
  if (runtime?.electron !== true || runtime.nativeRendererWindow !== true || runtime.preloadIpc !== true ||
      runtime.coreUtilityProcess !== true || runtime.offlineAcceptance !== true || runtime.windowVisible !== false)
    throw Error(`${label.toUpperCase()}_RUNTIME_INVALID`);
  if (requirePass && runtime.backgroundThrottlingDisabledForMeasurement !== true)
    throw Error(`${label.toUpperCase()}_RENDERER_MEASUREMENT_PROFILE_INVALID`);
  if (requirePass && runtime.rowsProbeMeasurement !== "navigation-start")
    throw Error(`${label.toUpperCase()}_ROWS_PROBE_MEASUREMENT_PROFILE_INVALID`);
  if (requirePass && runtime.navigationHeadingProbe !== "dom-poll-20ms")
    throw Error(`${label.toUpperCase()}_NAVIGATION_HEADING_PROBE_INVALID`);
  if (requirePass && runtime.startupMeasurement !== ELECTRON_STARTUP_MEASUREMENT)
    throw Error(`${label.toUpperCase()}_STARTUP_MEASUREMENT_PROFILE_INVALID`);
  const fixture = report.fixture;
  const supportedRows = fixture?.plans === 1_000 || fixture?.plans === 10_000;
  if (!supportedRows || fixture.tasks !== fixture.plans || fixture.pageSize !== 50 ||
      (fixture.scale !== undefined && fixture.scale !== fixture.plans / 1_000) ||
      (requirePass && fixture.scale !== fixture.plans / 1_000) ||
      (requirePass && (fixture.publicationHistoryReceipts !== fixture.plans * 3 ||
        fixture.publicationHistoryQuery !== "all-platforms (dashboard default)" ||
        !["repeated", "unique"].includes(fixture.publicationHistoryTimestampProfile) ||
        fixture.publicationHistoryWarmSamples !== 20 ||
        fixture.publicationTasksPageWarmSamples !== 30 ||
        fixture.planAlbumStatusSamples !== 30 ||
        fixture.planAlbumHistoryRowsPerKind !== fixture.plans ||
        JSON.stringify(fixture.publicationHistoryByPlatform) !== JSON.stringify({
          fanqie: fixture.plans, qishui: fixture.plans, tme: fixture.plans,
        }))) ||
      (!requirePass && fixture.publicationHistoryReceipts !== undefined &&
        (!([fixture.plans, fixture.plans * 3].includes(fixture.publicationHistoryReceipts)) ||
          (fixture.publicationHistoryTimestampProfile !== undefined && !["repeated", "unique"].includes(fixture.publicationHistoryTimestampProfile)) ||
          (fixture.publicationHistoryWarmSamples !== undefined && ![8, 20].includes(fixture.publicationHistoryWarmSamples)) ||
          (fixture.publicationTasksPageWarmSamples !== undefined && ![8, 20, 30].includes(fixture.publicationTasksPageWarmSamples)) ||
          (fixture.planAlbumStatusSamples !== undefined && fixture.planAlbumStatusSamples !== 30) ||
          (fixture.planAlbumHistoryRowsPerKind !== undefined && fixture.planAlbumHistoryRowsPerKind !== fixture.plans))) ||
      fixture.temporaryDataRoot !== true || fixture.productionData !== false || fixture.externalNetwork !== false)
    throw Error(`${label.toUpperCase()}_FIXTURE_INVALID`);
  const currentBudgets = ELECTRON_JOURNEY_BUDGETS_MS;
  const suppliedBudgets = report.budgetsMs;
  const supportsLegacyColdHistoryBudget = (name, value) => name === "publicationHistoryColdBridgeMs" && value === 1_000;
  const isKnownBudgetSubset = suppliedBudgets && Object.keys(suppliedBudgets).length > 0 &&
    Object.entries(suppliedBudgets).every(([name, value]) =>
      Object.hasOwn(currentBudgets, name) && (currentBudgets[name] === value || supportsLegacyColdHistoryBudget(name, value)));
  if (!isKnownBudgetSubset || (requirePass && JSON.stringify(suppliedBudgets) !== JSON.stringify(currentBudgets)))
    throw Error(`${label.toUpperCase()}_ABSOLUTE_BUDGETS_INCOMPARABLE`);
  if (requirePass && report.passed !== true) throw Error("CANDIDATE_ABSOLUTE_BUDGET_FAILED");
  for (const [name, read] of metricPaths) {
    const value = read(report);
    if (requirePass && (!Number.isFinite(value) || value < 0)) throw Error(`${label.toUpperCase()}_METRIC_INVALID:${name}`);
  }
  return report;
}

export function compareElectronJourney(baselineValue, candidateValue) {
  const baseline = validate(baselineValue, "baseline", false);
  const candidate = validate(candidateValue, "candidate", true);
  if (JSON.stringify({ plans: baseline.fixture.plans, tasks: baseline.fixture.tasks, pageSize: baseline.fixture.pageSize }) !==
      JSON.stringify({ plans: candidate.fixture.plans, tasks: candidate.fixture.tasks, pageSize: candidate.fixture.pageSize }))
    throw Error("ELECTRON_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.taskHistoryExecutions !== candidate.fixture.taskHistoryExecutions ||
      baseline.fixture.taskHistoryLatestLogCount !== candidate.fixture.taskHistoryLatestLogCount)
    throw Error("ELECTRON_TASK_HISTORY_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.taskStatusExecutions !== candidate.fixture.taskStatusExecutions)
    throw Error("ELECTRON_TASK_STATUS_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.planHistoryExecutions !== candidate.fixture.planHistoryExecutions ||
      baseline.fixture.planHistoryAudioBytes !== candidate.fixture.planHistoryAudioBytes ||
      baseline.fixture.planHistoryCoverBytes !== candidate.fixture.planHistoryCoverBytes)
    throw Error("ELECTRON_PLAN_HISTORY_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.planHistoryUnrelatedLyricVersions !== candidate.fixture.planHistoryUnrelatedLyricVersions ||
      baseline.fixture.planHistoryTargetLyricVersions !== candidate.fixture.planHistoryTargetLyricVersions)
    throw Error("ELECTRON_PLAN_LYRIC_HISTORY_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.planHistoryAlternateAudioBytes !== candidate.fixture.planHistoryAlternateAudioBytes)
    throw Error("ELECTRON_PLAN_AUDIO_SELECTION_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.planHistoryMediaRangeBytes !== candidate.fixture.planHistoryMediaRangeBytes ||
      baseline.fixture.planHistoryCorruptMediaBytes !== candidate.fixture.planHistoryCorruptMediaBytes)
    throw Error("ELECTRON_PLAN_MEDIA_RANGE_FIXTURES_INCOMPARABLE");
  if (baseline.fixture.workAudioExportBytes !== candidate.fixture.workAudioExportBytes ||
      baseline.fixture.workAudioExportSha256 !== candidate.fixture.workAudioExportSha256)
    throw Error("ELECTRON_WORK_AUDIO_EXPORT_FIXTURES_INCOMPARABLE");
  const audioMetrics = candidate.workAudioExport ? Object.entries(workAudioExportBudgetsMs)
    .map(([name, budget]) => [`workAudioExport.${name}`, report => report.workAudioExport?.[name], budget]) : [];
  if (candidate.workAudioExport && (candidate.workAudioExport.bytes !== candidate.fixture.workAudioExportBytes ||
      candidate.workAudioExport.sha256 !== candidate.fixture.workAudioExportSha256 || candidate.workAudioExport.transport !== "electron-preload-ipc" ||
      candidate.workAudioExport.resultFiles !== 1 || candidate.workAudioExport.preservedSourceAndExistingData !== true ||
      audioMetrics.some(([, read, budget]) => !Number.isFinite(read(candidate)) || read(candidate) < 0 || read(candidate) > budget)))
    throw Error("CANDIDATE_WORK_AUDIO_EXPORT_PROBE_INVALID");
  const materialsFields = ["materialsExportUnits", "materialsExportSnapshots", "materialsExportAudioBytes", "materialsExportAudioSha256",
    "materialsExportCoverBytes", "materialsExportCoverSha256"];
  if (materialsFields.some(field => baseline.fixture[field] !== candidate.fixture[field]))
    throw Error("ELECTRON_MATERIALS_EXPORT_FIXTURES_INCOMPARABLE");
  const materials = candidate.materialsExport;
  const materialsMetrics = materials ? Object.entries(materialsExportBudgetsMs)
    .map(([name, budget]) => [`materialsExport.${name}`, report => report.materialsExport?.[name], budget]) : [];
  if (materials && (materials.transport !== "electron-preload-ipc" || materials.uploaded !== false || materials.measurementBaseline !== false ||
      materials.resultFiles !== 1 || materials.preservedBatchAndExistingData !== true || materials.revisionCompletedDuringExport !== true ||
      materials.verifiedDistinctMedia !== 2 || materials.entries !== candidate.fixture.materialsExportSnapshots * 6 + 2 ||
      materialsMetrics.some(([, read, budget]) => !Number.isFinite(read(candidate)) || read(candidate) < 0 || read(candidate) > budget)))
    throw Error("CANDIDATE_MATERIALS_EXPORT_PROBE_INVALID");
  if (JSON.stringify(baseline.fixture.backupExportPaths) !== JSON.stringify(candidate.fixture.backupExportPaths))
    throw Error("ELECTRON_BACKUP_EXPORT_FIXTURES_INCOMPARABLE");
  const backup = candidate.backupExport;
  const backupMetrics = backup ? Object.entries(backupExportBudgetsMs)
    .map(([name, budget]) => [`backupExport.${name}`, report => report.backupExport?.[name], budget]) : [];
  if (backup && (backup.transport !== "electron-preload-ipc" || backup.secretsIncluded !== false || backup.measurementBaseline !== false ||
      backup.resultFiles !== 1 || backup.preservedSourceAndExistingData !== true || backup.revisionCompletedDuringExport !== true ||
      backup.approvalsExcluded !== true || backup.approvalBytesRetained !== false || backup.entries !== backup.assets + 2 ||
      backup.assets !== candidate.fixture.backupExportPaths?.length ||
      backup.verifiedUniqueMedia !== backup.assets || !/^[a-f0-9]{64}$/u.test(backup.databaseSha256) || !/^[a-f0-9]{64}$/u.test(backup.archiveSha256) ||
      backupMetrics.some(([, read, budget]) => !Number.isFinite(read(candidate)) || read(candidate) < 0 || read(candidate) > budget)))
    throw Error("CANDIDATE_BACKUP_EXPORT_PROBE_INVALID");
  if (JSON.stringify(baseline.fixture.backupRestorePaths) !== JSON.stringify(candidate.fixture.backupRestorePaths))
    throw Error("ELECTRON_BACKUP_RESTORE_FIXTURES_INCOMPARABLE");
  const restore = candidate.backupRestore;
  const restoreMetrics = restore ? Object.entries(backupRestoreBudgetsMs)
    .map(([name, budget]) => [`backupRestore.${name}`, report => report.backupRestore?.[name], budget]) : [];
  if (restore && (restore.transport !== "electron-preload-ipc" || restore.measurementBaseline !== false ||
      restore.sourcePreserved !== true || restore.revisionCompletedDuringRestore !== true || restore.receiptPreserved !== true ||
      restore.previousWorkspacePreserved !== true || restore.accountsRequireAuthorization !== true || restore.plansDisabled !== true ||
      restore.auditSourceHashVerified !== true ||
      restore.restoredMedia !== candidate.fixture.backupRestorePaths?.length || restore.verifiedUniqueMedia !== restore.restoredMedia ||
      !Number.isFinite(restore.walBytes) || restore.walBytes <= 0 || !/^[a-f0-9]{64}$/u.test(restore.archiveSha256) ||
      !/^[a-f0-9]{64}$/u.test(restore.databaseSha256) ||
      restoreMetrics.some(([, read, budget]) => !Number.isFinite(read(candidate)) || read(candidate) < 0 || read(candidate) > budget)))
    throw Error("CANDIDATE_BACKUP_RESTORE_PROBE_INVALID");
  const comparableMetrics = [...metricPaths, ...audioMetrics, ...materialsMetrics, ...backupMetrics, ...restoreMetrics];
  const publicationHistoryFixtureComparable = baseline.fixture.publicationHistoryReceipts === candidate.fixture.publicationHistoryReceipts &&
    baseline.fixture.publicationHistoryQuery === candidate.fixture.publicationHistoryQuery &&
    baseline.fixture.publicationHistoryTimestampProfile === candidate.fixture.publicationHistoryTimestampProfile &&
    (baseline.fixture.publicationHistoryWarmSamples ?? 8) === candidate.fixture.publicationHistoryWarmSamples &&
    JSON.stringify(baseline.fixture.publicationHistoryByPlatform) === JSON.stringify(candidate.fixture.publicationHistoryByPlatform);
  const publicationTasksPageFixtureComparable =
    baseline.fixture.publicationTasksPageWarmSamples === candidate.fixture.publicationTasksPageWarmSamples &&
    baseline.fixture.publicationTasksPageWarmSamples === 30;
  const planAlbumStatusFixtureComparable =
    baseline.fixture.planAlbumStatusSamples === candidate.fixture.planAlbumStatusSamples &&
    candidate.fixture.planAlbumStatusSamples === 30 &&
    baseline.fixture.planAlbumHistoryRowsPerKind === candidate.fixture.planAlbumHistoryRowsPerKind &&
    candidate.fixture.planAlbumHistoryRowsPerKind === candidate.fixture.plans;

  const aggregateNames = new Set(["mainRpcP95Ms", "coreRpcP95Ms", "coreQueueWaitP95Ms"]);
  const aggregateFixturesComparable = publicationHistoryFixtureComparable && publicationTasksPageFixtureComparable && planAlbumStatusFixtureComparable;
  const hasComparableRpcCoverage = ["main", "core"].every(source => rpcNames.every(name => {
    const value = commonTelemetry(baseline)[`${source}.${name}`]?.p95Ms;
    return Number.isFinite(value) && value >= 0;
  }));
  const rendererMeasurementComparable = baseline.runtime.backgroundThrottlingDisabledForMeasurement === true &&
    candidate.runtime.backgroundThrottlingDisabledForMeasurement === true;
  const rowsProbeMeasurementComparable = rendererMeasurementComparable &&
    baseline.runtime.rowsProbeMeasurement === candidate.runtime.rowsProbeMeasurement;
  const navigationHeadingProbeComparable = rendererMeasurementComparable &&
    baseline.runtime.navigationHeadingProbe === candidate.runtime.navigationHeadingProbe;
  const startupMeasurementComparable = rendererMeasurementComparable &&
    baseline.runtime.startupMeasurement === candidate.runtime.startupMeasurement;
  const hasComparableRendererMetric = name =>
    !rendererMetricNames.has(name) || rendererMeasurementComparable &&
    (name !== "initialOverviewMs" || startupMeasurementComparable) &&
    (!rowsProbeNames.has(name) || rowsProbeMeasurementComparable) &&
    (!navigationTotalNames.has(name) || navigationHeadingProbeComparable);
  const baselineMissingMetrics = comparableMetrics.filter(([name, read]) =>
    hasComparableRendererMetric(name) && (!Number.isFinite(read(baseline)) || read(baseline) < 0))
    .map(([name]) => name);
  if (!rendererMeasurementComparable) baselineMissingMetrics.push("rendererInteractionMeasurementProfile");
  else {
    if (!rowsProbeMeasurementComparable) baselineMissingMetrics.push("rowsProbeMeasurementProfile");
    if (!navigationHeadingProbeComparable) baselineMissingMetrics.push("navigationHeadingProbe");
    if (!startupMeasurementComparable) baselineMissingMetrics.push("startupMeasurement");
  }
  if (!publicationHistoryFixtureComparable) baselineMissingMetrics.push("publicationHistoryFixture");
  if (!publicationTasksPageFixtureComparable) baselineMissingMetrics.push("publicationTasksPageFixture");
  if (!planAlbumStatusFixtureComparable) baselineMissingMetrics.push("planAlbumStatusFixture");
  if (!hasComparableRpcCoverage) for (const name of aggregateNames) {
    if (!baselineMissingMetrics.includes(name)) baselineMissingMetrics.push(name);
  }
  const comparisons = comparableMetrics.filter(([name, read]) =>
    hasComparableRendererMetric(name) &&
    (publicationHistoryFixtureComparable || (!name.startsWith("publicationHistory") && !name.includes("publish.history"))) &&
    (publicationTasksPageFixtureComparable || (name !== "publicationTasksPageBridgeP95Ms" &&
      !name.endsWith(".publicationTasks.page.p95Ms"))) &&
    (planAlbumStatusFixtureComparable || (name !== "planAlbumStatusBridgeP95Ms" &&
      !name.endsWith(".planAlbums.status.p95Ms"))) &&
    (aggregateFixturesComparable || !aggregateNames.has(name)) &&
    !(aggregateNames.has(name) && !hasComparableRpcCoverage) &&
    Number.isFinite(read(baseline)) && read(baseline) >= 0).map(([name, read, absoluteBudgetMs]) => {
    const baselineMs = read(baseline);
    const candidateMs = read(candidate);
    const relativeBudgetMs = baselineMs * (1 + ELECTRON_JOURNEY_COMPARISON_BUDGETS.relativeRegression) +
      ELECTRON_JOURNEY_COMPARISON_BUDGETS.additiveNoiseMs;
    const budgetMs = Math.min(absoluteBudgetMs, relativeBudgetMs);
    return { name, baselineMs, candidateMs, budgetMs: Number(budgetMs.toFixed(1)), absoluteBudgetMs,
      passed: candidateMs <= budgetMs };
  });
  return { schema: "rainfall.electron-ipc-journey-gate.v1", ...ELECTRON_JOURNEY_COMPARISON_BUDGETS,
    baselineComparable: baselineMissingMetrics.length === 0, baselineMissingMetrics,
    rendererMeasurementComparable, rowsProbeMeasurementComparable, navigationHeadingProbeComparable, startupMeasurementComparable,
    passed: comparisons.every(row => row.passed), comparisons };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [baselinePath, candidatePath, outputPath] = process.argv.slice(2);
    if (!baselinePath || !candidatePath) throw Error("USAGE: compare-electron-journey.mjs <baseline.json> <candidate.json> [output.json]");
    const report = compareElectronJourney(JSON.parse(fs.readFileSync(baselinePath, "utf8")),
      JSON.parse(fs.readFileSync(candidatePath, "utf8")));
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    if (outputPath) fs.writeFileSync(outputPath, serialized, "utf8");
    process.stdout.write(serialized);
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "ELECTRON_JOURNEY_COMPARISON_FAILED"}\n`);
    process.exitCode = 2;
  }
}
