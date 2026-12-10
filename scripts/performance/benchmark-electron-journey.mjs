import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { _electron } from "@playwright/test";
import { exerciseMediaRanges, fetchMediaRangeBatch, mediaRangeEvents, recordMediaVerification } from "./media-range-journey.mjs";
import { exercisePublicationTaskControls } from "./publication-task-controls.mjs";
import { exercisePublicationPlanPicker } from "./publication-plan-picker.mjs";
import { exercisePublicationTaskHistory, publicationTaskHistoryMethods, seedPublicationTaskHistory } from "./publication-task-history.mjs";
import { exercisePublicationTaskStatus, firstStatusTaskIndex, seedPublicationTaskStatus } from "./publication-task-status-filter.mjs";
import { audioSelectionMethods, exercisePlanHistory, lyricPreviewMethod, lyricPreviewSamples, planHistoryFixtureCoverage, planHistoryFixtureIndex,
  planHistoryMethod, planMaterialConfirmationMethod, planRunDetailMethod, seedPlanHistory } from "./plan-center-history.mjs";
import { exerciseWorkAudioExport, readWorkAudioExportState, recordWorkAudioExportTelemetry, seedWorkAudioExport,
  seedConfiguredExportRoot, seedExportWav, workAudioContainerPrefix, workAudioWorkspaceName } from "./work-audio-export-journey.mjs";
import { exerciseMaterialsExport, materialsExportCoverage, readMaterialsExportState, recordMaterialsExportTelemetry,
  seedMaterialsExport } from "./materials-export-journey.mjs";
import { backupExportCoverage, exerciseBackupExport, recordBackupExportTelemetry, seedBackupExport } from "./backup-export-journey.mjs";
import { backupRestoreCoverage, exerciseBackupRestore, recordBackupRestoreTelemetry, seedBackupRestore } from "./backup-restore-journey.mjs";
import { exerciseResourceLedger, seedResourceLedger } from "./resource-ledger-journey.mjs";
import { exerciseCoverInbox, seedCoverInbox } from "./cover-inbox-journey.mjs";
import { exerciseInboxReceiptHistory, seedInboxReceiptHistory } from "./inbox-receipt-journey.mjs";
import { assertSchedulerHistoryCounts, captureIndexMigrationWarnings, measureSchedulerHistory,
  schedulerHistoryCounts, seedSchedulerHistoryRows } from "./scheduler-history-gate.mjs";

const schema = "rainfall.electron-ipc-journey-performance.v1";
const baseSyntheticRows = 1_000;
const supportedScales = new Set([1, 10]);
const pageSize = 50;
const samplesPerPage = 8;
const publicationHistoryWarmSamples = 20;
const publicationTasksPageWarmSamples = 30;
const planAlbumStatusSamples = 30;
export const ELECTRON_JOURNEY_BUDGETS_MS = Object.freeze({
  initialOverviewMs: 10_000,
  planCenterP95Ms: 2_000,
  taskCenterP95Ms: 2_000,
  planCenterDispatchP95Ms: 500,
  taskCenterDispatchP95Ms: 500,
  planCenterRowsProbeP95Ms: 1_000,
  taskCenterRowsProbeP95Ms: 1_000,
  planCenterSearchMs: 1_500,
  taskCenterSearchMs: 1_500,
  taskProgressReadyMs: 1_500,
  mainRpcP95Ms: 500,
  coreRpcP95Ms: 300,
  coreQueueWaitP95Ms: 50,
  coreTickP95Ms: 50,
  coreTickP99Ms: 100,
  coreTickPhaseMaxMs: 250,
  publicationTasksPageBridgeP95Ms: 300,
  planAlbumStatusBridgeP95Ms: 100,
  publicationHistoryBridgeP95Ms: 1_000,
  // The 10x all-platform cold fixture reads 30,000 receipts from three stores.
  // Keep a generous absolute ceiling; the paired baseline still catches regressions.
  publicationHistoryColdBridgeMs: 2_000,
  publicationHistoryWarmBridgeP95Ms: 250,
});
const fixturePrefix = "rainfall-offline-acceptance-electron-perf-";
const runNode = promisify(execFile);
export const ELECTRON_STARTUP_MEASUREMENT = "electron-process-creation-to-overview";

function argument(name, fallback) {
  const prefix = `--${name}=`;
  return process.argv.find((entry) => entry.startsWith(prefix))?.slice(prefix.length) ?? fallback;
}

function percentile95(samples) {
  if (!samples.length) throw Error("ELECTRON_JOURNEY_SAMPLES_MISSING");
  return percentile(samples, 0.95);
}

function percentile(samples, fraction) {
  if (!samples.length) throw Error("ELECTRON_JOURNEY_SAMPLES_MISSING");
  const sorted = [...samples].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(1));
}

export function createOfflineRoot({ configuredExport = false } = {}) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = configuredExport
    ? path.join(fs.mkdtempSync(path.join(temp, workAudioContainerPrefix)), workAudioWorkspaceName)
    : fs.mkdtempSync(path.join(temp, fixturePrefix));
  if (configuredExport) fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "offline-acceptance.marker"), "synthetic performance fixture\n", { flag: "wx" });
  return root;
}

function fixtureTemp(dataRoot) {
  if (path.basename(dataRoot) !== workAudioWorkspaceName) return {};
  const parent = path.dirname(dataRoot);
  fixtureRoot(dataRoot);
  return { TEMP: parent, TMP: parent, TMPDIR: parent };
}

export async function seedSyntheticWorkspace(coreBundle, dataRoot, projectRoot, timestampProfile, syntheticRows, options) {
  const config = { coreBundle, dataRoot, projectRoot, timestampProfile, syntheticRows, options };
  const { stdout } = await runNode(process.execPath, [fileURLToPath(import.meta.url), "--seed-offline-fixture"], {
    windowsHide: true,
    env: { ...process.env, ...fixtureTemp(dataRoot), RAINFALL_PERF_SEED_CONFIG: JSON.stringify(config) },
  });
  return JSON.parse(stdout);
}

function fixtureRoot(dataRoot) {
  const absolute = path.resolve(dataRoot);
  const temp = fs.realpathSync(os.tmpdir());
  const parent = path.dirname(absolute);
  const nestedAudio = path.basename(absolute) === workAudioWorkspaceName &&
    path.basename(parent).startsWith(workAudioContainerPrefix) && path.dirname(parent) === temp;
  if ((parent !== temp && !nestedAudio) || !path.basename(absolute).startsWith(fixturePrefix) ||
      fs.realpathSync(absolute) !== absolute ||
      !fs.existsSync(path.join(absolute, "offline-acceptance.marker")))
    throw Error("ELECTRON_PERF_TEMP_ROOT_REJECTED");
  return absolute;
}

async function writeSyntheticWorkspace(coreBundle, dataRoot, projectRoot, timestampProfile, syntheticRows,
  { taskControls = false, taskHistory = false, taskStatus = false, planHistory = false, workAudioExport = false, materialsExport = false,
    backupExport = false, backupRestore = false, resourceLedger = false, coverInbox = false, inboxReceipts = false,
    schedulerHistory = false } = {}) {
  fixtureRoot(dataRoot);
  assert.ok(!backupExport || !planHistory, "backup requires a different fixture from the corrupt media-range probe");
  process.env.NODE_PATH = path.join(projectRoot, "node_modules");
  Module._initPaths();
  const require = createRequire(path.join(projectRoot, "package.json"));
  const { Studio } = require(coreBundle);
  if (typeof Studio !== "function") throw Error("ELECTRON_PERF_CORE_EXPORT_MISSING");
  const studio = new Studio(dataRoot, "production");
  const controls = [];
  let history, planHistoryFixture, workAudioExportFixture, materialsExportFixture, backupExportFixture, backupRestoreFixture;
  let resourceLedgerFixture, coverInboxFixture, inboxReceiptsFixture, schedulerHistoryFixture;
  try {
    const artistId = studio.all("artists")[0]?.id;
    if (!artistId) throw Error("ELECTRON_PERF_PRODUCTION_ARTIST_MISSING");
    const now = "2026-12-01T00:00:00.000Z";
    const timestampFor = index => timestampProfile === "unique"
      ? new Date(Date.UTC(2026, 11, 1, 0, 0, index)).toISOString()
      : now;
    const accountId = randomUUID();
    const accountKey = "a".repeat(64);
    const uploadDirectory = path.join(dataRoot, "production", "fanqie", "accounts", accountId, "uploads");
    fs.mkdirSync(uploadDirectory, { recursive: true });
    studio.save("accounts", { id: accountId, provider: "fanqie", name: "合成发布账号", authStatus: "not_connected" });
    const outputRoot = workAudioExport || materialsExport || backupExport || backupRestore ? seedConfiguredExportRoot(studio, accountId) : undefined;
    if (workAudioExport || materialsExport) {
      const asset = seedExportWav(studio);
      if (workAudioExport) workAudioExportFixture = seedWorkAudioExport(studio, artistId, outputRoot, asset);
      if (materialsExport) materialsExportFixture = seedMaterialsExport(studio, artistId, accountId, outputRoot, asset);
    }
    for (let index = 0; index < syntheticRows; index++) {
      const ordinal = String(index).padStart(4, "0");
      const id = createHash("sha256").update(`electron-performance-history:${ordinal}`).digest("hex");
      const title = `合成上传记录 ${ordinal}`;
      const job = {
        id,
        accountKey,
        title,
        updatedAt: timestampFor(index),
        officialRecord: { id: String(7_619_704_200_000_000_000n + BigInt(index)), title, stage: "published", createdAtText: timestampProfile === "unique" ? timestampFor(index) : "2026-12-01 08:00" },
        input: { workId: `synthetic-work-${ordinal}`, authors: { singer: "合成歌手" } },
      };
      fs.writeFileSync(path.join(uploadDirectory, `${id}.json`), JSON.stringify(job), { flag: "wx" });
    }
    const rows = [];
    const insertSettings = [];
    const albumRunId = "plan-album-perf-current-run";
    const albumHash = createHash("sha256").update("plan-album-perf-selection").digest("hex");
    const albumScope = { platform: "qqmusic", accountId: "plan-album-perf-account", accountFingerprint: "plan-album-perf-fingerprint" };
    const albumSelection = { mode: "existing", albumId: "plan-album-perf-album" };
    insertSettings.push({ id: "plan-albums:v1:binding:current", value: {
      id: "current", planId: "plan-album-perf-plan", createdByRunId: albumRunId, scope: albumScope,
      selection: albumSelection, selectionHash: albumHash, familyKey: "plan-album-perf-family", albumId: albumSelection.albumId,
      title: "合成专辑绑定", source: "offline-fixture", onlineVerified: false, evidenceHash: albumHash,
      createdAt: now, updatedAt: now,
    } });
    insertSettings.push({ id: "plan-albums:v1:operation:current", value: {
      id: "current", operationId: "plan-album-perf-operation", idempotencyKey: "plan-album-perf-idempotency",
      kind: "append", runId: albumRunId, planId: "plan-album-perf-plan", itemId: "plan-album-perf-item",
      scope: albumScope, familyKey: "plan-album-perf-family", selection: albumSelection, selectionHash: albumHash,
      requestHash: albumHash, contextHash: albumHash, state: "succeeded", source: "offline-fixture", onlineVerified: false,
      bindingId: "current", albumId: albumSelection.albumId, materialFingerprint: "plan-album-perf-material",
      createdAt: now, updatedAt: now,
    } });
    for (let index = 0; index < syntheticRows; index++) {
      const ordinal = String(index).padStart(5, "0");
      const selectionHash = createHash("sha256").update(`plan-album-perf-noise:${ordinal}`).digest("hex");
      const runId = `plan-album-perf-unrelated-${ordinal}`;
      const selection = { mode: "existing", albumId: `unrelated-album-${ordinal}` };
      const common = {
        id: ordinal, planId: `unrelated-plan-${ordinal}`, scope: albumScope, selection, selectionHash,
        familyKey: `unrelated-family-${ordinal}`, albumId: selection.albumId, source: "offline-fixture", onlineVerified: false,
        evidenceHash: selectionHash, createdAt: now, updatedAt: now,
      };
      insertSettings.push({ id: `plan-albums:v1:binding:${ordinal}`, value: { ...common, createdByRunId: runId,
        title: `无关合成专辑 ${ordinal}` } });
      insertSettings.push({ id: `plan-albums:v1:operation:${ordinal}`, value: {
        ...common, operationId: `unrelated-operation-${ordinal}`, idempotencyKey: `unrelated-idempotency-${ordinal}`,
        kind: "append", runId, itemId: `unrelated-item-${ordinal}`, requestHash: selectionHash, contextHash: selectionHash,
        state: "succeeded", bindingId: ordinal, materialFingerprint: `unrelated-material-${ordinal}`,
      } });
    }
    for (let index = 0; index < syntheticRows; index++) {
      const ordinal = String(index).padStart(4, "0");
      const runId = `qishui-performance-${ordinal}`;
      insertSettings.push({ id: `plan-workflow-publication:${runId}`, value: {
        runId,
        qishui: [{ runId, accountId, workId: `qishui-work-${ordinal}`, variant: "A", submitted: true,
          submittedAt: timestampFor(index), submittedTitle: `合成汽水记录 ${ordinal}`, credits: { performer: "合成歌手" } }],
      } });
      const id = `tme-client-${ordinal}`;
      const hash = createHash("sha256").update(`electron-performance-tme:${ordinal}`).digest("hex");
      const submittedAt = timestampFor(index);
      insertSettings.push({ id: `tme-ai-submission:${id}`, value: {
        id,
        workId: `tme-work-${ordinal}`,
        submissionByClient: true,
        receipt: {
          source: "official-tencent-review-record",
          entityType: "song",
          albumId: `album-${ordinal}`,
          remoteId: `182800${ordinal}`,
          title: `合成腾讯记录 ${ordinal}`,
          artistName: "合成歌手",
          status: "published",
          subjectHash: hash,
          scopeHash: createHash("sha256").update(`scope:${ordinal}`).digest("hex"),
          submittedAt,
          submittedAtSource: "official",
          observedAt: submittedAt,
          evidenceHash: createHash("sha256").update(`evidence:${ordinal}`).digest("hex"),
          url: `https://y.tencentmusic.com/song/${18280000 + index}`,
        },
      } });
    }
    const controlPlans = Array.from({ length: taskControls ? 4 : 0 }, (_, index) =>
      ({ id: randomUUID(), title: `合成计划 000${index}` }));
    for (let index = 0; index < syntheticRows; index++) {
      const ordinal = String(index).padStart(4, "0");
      const planId = controlPlans[index]?.id ?? randomUUID();
      const taskId = randomUUID();
      const controlled = taskControls && index < 2;
      const hasStatusFixture = taskStatus && index >= firstStatusTaskIndex;
      const plan = {
        id: planId,
        revision: 1,
        title: `合成计划 ${ordinal}`,
        artistId,
        enabled: false,
        timezone: "Asia/Shanghai",
        schedule: { kind: "daily", localTime: "06:00" },
        count: 1,
        theme: "synthetic performance fixture",
        styleTemplate: "",
        outputs: { lyrics: true, cover: false, music: true },
        material: controlPlans[index] ? { source: "manual" } : { source: "dot", channel: "fixture", identity: "fixture" },
        text: { consent: false, threshold: 75, maxRewrites: 0, maxScoreRetries: 0 },
        music: { route: "manual", consent: false, versionPolicy: "first" },
        publishTargets: [],
        authorization: { text: false, music: false, publish: false },
        createdAt: now,
        updatedAt: now,
      };
      const task = {
        id: taskId,
        title: `合成任务 ${ordinal}`,
        revision: 1,
        enabled: controlled || hasStatusFixture,
        cursor: "",
        execution: { kind: "manual" },
        steps: [{ kind: "plans", planIds: controlled ? [planId, controlPlans[index + 2].id] : [planId] }],
        consent: true,
      };
      rows.push(
        { id: `plan-center:plan:${planId}`, value: plan },
        { id: `publication-task:definition:${taskId}`, value: task },
      );
      if (controlled) controls.push({ id: taskId, title: task.title, plans: [controlPlans[index], controlPlans[index + 2]] });
      if (taskHistory && index === 2) history = seedPublicationTaskHistory(insertSettings, task, plan, syntheticRows);
      if (planHistory && index === planHistoryFixtureIndex) planHistoryFixture = seedPlanHistory(insertSettings, plan, syntheticRows, studio);
      if (hasStatusFixture) seedPublicationTaskStatus(insertSettings, index, task, plan, timestampFor(index));
    }
    if (schedulerHistory) seedSchedulerHistoryRows(rows, syntheticRows);
    // Each fixture setting has a new ID. Reuse the statement across the batch.
    const insertSetting = studio.repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
    studio.repo.transaction(() => {
      for (const row of rows) insertSetting.run(row.id, JSON.stringify(row));
      for (const row of insertSettings) insertSetting.run(row.id, JSON.stringify(row));
    });
    if (schedulerHistory) {
      schedulerHistoryFixture = schedulerHistoryCounts(studio.repo);
      assertSchedulerHistoryCounts(schedulerHistoryFixture, syntheticRows);
    }
    if (backupExport) backupExportFixture = seedBackupExport(studio, artistId, outputRoot);
    if (backupRestore) backupRestoreFixture = await seedBackupRestore(studio, Studio, artistId, accountId, outputRoot);
    if (resourceLedger) resourceLedgerFixture = seedResourceLedger(studio, syntheticRows * 10);
    if (coverInbox) coverInboxFixture = seedCoverInbox(studio, syntheticRows / 10);
    if (inboxReceipts) inboxReceiptsFixture = seedInboxReceiptHistory(studio, syntheticRows / 10);
  } finally {
    studio.close();
  }
  if (controls.length) fs.writeFileSync(path.join(dataRoot, "performance-task-controls.json"),
    JSON.stringify(controls.map(task => task.id)), { flag: "wx" });
  if (planHistoryFixture) {
    for (const [name, value] of [
      ["performance-plan-detail-run.json", planHistoryFixture.runs[0].id],
      ["performance-plan-material-item.json", planHistoryFixture.materialItemId],
      ["performance-lyric-preview-work.json", planHistoryFixture.lyricWorkId],
      ["performance-audio-selection.json", planHistoryFixture.audioSelection],
      ["performance-work-asset-selection.json", planHistoryFixture.workAssetSelection],
    ]) fs.writeFileSync(path.join(dataRoot, name), JSON.stringify(value), { flag: "wx" });
  }
  return { controls, history, planHistoryFixture, workAudioExportFixture, materialsExportFixture, backupExportFixture,
    backupRestoreFixture, resourceLedgerFixture, coverInboxFixture, inboxReceiptsFixture, schedulerHistoryFixture };
}

export function prepareElectronApp(desktopBuild, dataRoot, projectRoot) {
  const require = createRequire(path.join(projectRoot, "package.json"));
  const electronExecutable = require("electron");
  if (typeof electronExecutable !== "string" || !fs.existsSync(electronExecutable))
    throw Error("ELECTRON_EXECUTABLE_UNAVAILABLE");
  const packageFile = path.join(desktopBuild, "package.json");
  const modulesLink = path.join(desktopBuild, "node_modules");
  if (fs.existsSync(packageFile)) throw Error("ELECTRON_PERF_PACKAGE_ALREADY_EXISTS");
  if (fs.existsSync(modulesLink)) throw Error("ELECTRON_PERF_NODE_MODULES_ALREADY_EXISTS");
  fs.writeFileSync(packageFile, JSON.stringify({ name: "rainfall-electron-perf-fixture", version: "0.0.0", main: "main.cjs" }, null, 2) + "\n", { flag: "wx" });
  try {
    fs.symlinkSync(path.join(projectRoot, "node_modules"), modulesLink, "junction");
  } catch (error) {
    fs.unlinkSync(packageFile);
    throw error;
  }
  const env = { ...process.env, ...fixtureTemp(dataRoot) };
  env.NODE_PATH = path.join(projectRoot, "node_modules");
  env.RAINFALL_DATA_ROOT = dataRoot;
  env.RAINFALL_MODE = "production";
  env.RAINFALL_OFFLINE_ACCEPTANCE = "1";
  delete env.ELECTRON_RUN_AS_NODE;
  return { electronExecutable, packageFile, modulesLink, env };
}

export function cleanupElectronFixture(dataRoot, artifacts, { removeDataRoot = true } = {}) {
  if (artifacts?.modulesLink && fs.lstatSync(artifacts.modulesLink, { throwIfNoEntry: false })?.isSymbolicLink())
    fs.unlinkSync(artifacts.modulesLink);
  if (artifacts?.packageFile && fs.existsSync(artifacts.packageFile)) fs.unlinkSync(artifacts.packageFile);
  if (!removeDataRoot) return;
  const workspace = fixtureRoot(dataRoot);
  const parent = path.dirname(workspace);
  const sandbox = path.basename(workspace) === workAudioWorkspaceName && path.basename(parent).startsWith(workAudioContainerPrefix) &&
    path.dirname(parent) === fs.realpathSync(os.tmpdir()) ? parent : workspace;
  fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

export async function transition(page, title, selector, expected, reportDiagnostics = true) {
  const started = performance.now();
  await page.getByRole("button", { name: title, exact: true }).evaluate(button => button.click());
  const dispatchMs = performance.now() - started;
  try {
    // Use the same polling cadence for the heading and the rows in a hidden window.
    const [rowsMs] = await Promise.all([
      page.waitForFunction(({ selector: query, count }) => document.querySelectorAll(query).length === count,
        { selector, count: expected }, { polling: 20 }).then(() => performance.now() - started),
      page.waitForFunction(name => Array.from(document.querySelectorAll("h1")).some(heading => {
        if (heading.textContent?.trim() !== name || getComputedStyle(heading).visibility !== "visible") return false;
        const { width, height } = heading.getBoundingClientRect();
        return width > 0 && height > 0;
      }), title, { polling: 20 }),
    ]);
    return { totalMs: performance.now() - started, dispatchMs, rowsMs };
  } catch (error) {
    if (!reportDiagnostics) throw error;
    console.error("transition diagnostics", title, await page.evaluate(query => ({ count: document.querySelectorAll(query).length,
      pageErrors: window.__rainfallPerformanceErrors, body: document.body.innerText.slice(0, 1000) }), selector));
    if (title === "任务中心") console.error("task page direct probe", await page.evaluate(async () =>
      window.rainfall.call("publicationTasks.page", { query: "", status: "", page: 1, pageSize: 50 })));
    throw error;
  }
}

export function summarizeElectronTelemetry(events) {
  const result = {};
  for (const source of ["main", "core"]) {
    for (const name of ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history",
      "publicationTasks.plans", "publicationTasks.plansPage", "publicationTasks.plansByIds", "publicationTasks.history", ...publicationTaskHistoryMethods,
      planHistoryMethod, planRunDetailMethod, planMaterialConfirmationMethod, lyricPreviewMethod, ...audioSelectionMethods,
      "planCenter.history", "planCenter.legacyHistory"]) {
      const rows = events.filter((row) => row.source === source && row.name === name && Number.isFinite(row.durationMs));
      if (rows.length) result[`${source}.${name}`] = {
        calls: rows.length,
        p95Ms: percentile95(rows.map((row) => row.durationMs)),
        queueWaitP95Ms: rows.some((row) => Number.isFinite(row.queueWaitMs))
          ? percentile95(rows.map((row) => row.queueWaitMs ?? 0)) : undefined,
      };
    }
    const healthKind = `${source}-health`;
    const loop = events.filter((row) => row.source === source && row.kind === healthKind && row.name === "event-loop-delay-max" && Number.isFinite(row.durationMs));
    const rss = events.filter((row) => row.source === source && row.kind === healthKind && row.name === "memory-rss" && Number.isFinite(row.bytes));
    const heap = events.filter((row) => row.source === source && row.kind === healthKind && row.name === "memory-heap-used" && Number.isFinite(row.bytes));
    const database = events.filter((row) => row.source === source && row.kind === healthKind && row.name === "database-file-bytes" && Number.isFinite(row.bytes));
    const databaseWal = events.filter((row) => row.source === source && row.kind === healthKind && row.name === "database-wal-bytes" && Number.isFinite(row.bytes));
    result[`${source}.health`] = {
      eventLoopSamples: loop.length,
      ...(loop.length ? {
        eventLoopDelayP95Ms: percentile95(loop.map((row) => row.durationMs)),
        eventLoopDelayMaxMs: Number(Math.max(...loop.map((row) => row.durationMs)).toFixed(1)),
      } : {}),
      rssSamples: rss.length,
      ...(rss.length ? { rssBytesP95: percentile95(rss.map((row) => row.bytes)) } : {}),
      heapSamples: heap.length,
      ...(heap.length ? { heapUsedBytesP95: percentile95(heap.map((row) => row.bytes)) } : {}),
      databaseSamples: database.length,
      ...(database.length ? { databaseBytesP95: percentile95(database.map((row) => row.bytes)) } : {}),
      databaseWalSamples: databaseWal.length,
      ...(databaseWal.length ? { databaseWalBytesP95: percentile95(databaseWal.map((row) => row.bytes)) } : {}),
    };
  }
  const main = events.filter((row) => row.source === "main" && ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"].includes(row.name));
  const core = events.filter((row) => row.source === "core" && ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"].includes(row.name));
  const coreDatabaseByTrace = new Map();
  for (const row of events) {
    if (row.source !== "core" || row.kind !== "core-database" || typeof row.traceId !== "string") continue;
    const samples = coreDatabaseByTrace.get(row.traceId) ?? [];
    samples.push(row);
    coreDatabaseByTrace.set(row.traceId, samples);
  }
  for (const name of ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history", planHistoryMethod]) {
    const requests = events.filter((row) => row.source === "core" && row.kind === "core-request" && row.name === name && typeof row.traceId === "string");
    if (!requests.length) continue;
    const paired = requests.map((request) => {
      const database = coreDatabaseByTrace.get(request.traceId) ?? [];
      return {
        request,
        databaseMs: database.reduce((total, row) => total + (Number.isFinite(row.durationMs) ? row.durationMs : 0), 0),
        sqlMs: database.reduce((total, row) => total + (Number.isFinite(row.sqlMs) ? row.sqlMs : 0), 0),
        jsonMs: database.reduce((total, row) => total + (Number.isFinite(row.jsonMs) ? row.jsonMs : 0), 0),
        queryCount: database.reduce((total, row) => total + (Number.isFinite(row.count) ? row.count : 0), 0),
        rows: database.reduce((total, row) => total + (Number.isFinite(row.rows) ? row.rows : 0), 0),
        hasDatabaseSample: database.length > 0,
      };
    });
    const databaseSamples = paired.filter((sample) => sample.hasDatabaseSample);
    result[`coreDatabase.${name}`] = {
      requestCalls: requests.length,
      databaseTracedCalls: databaseSamples.length,
      databaseTraceCoverage: Number((databaseSamples.length / requests.length).toFixed(3)),
      ...(databaseSamples.length ? {
        durationP95Ms: percentile95(databaseSamples.map((sample) => sample.databaseMs)),
        sqlP95Ms: percentile95(databaseSamples.map((sample) => sample.sqlMs)),
        jsonP95Ms: percentile95(databaseSamples.map((sample) => sample.jsonMs)),
        queryCountP95: percentile95(databaseSamples.map((sample) => sample.queryCount)),
        rowsP95: percentile95(databaseSamples.map((sample) => sample.rows)),
        rowsMax: Math.max(...databaseSamples.map((sample) => sample.rows)),
      } : {}),
      nonDatabaseP95Ms: percentile95(paired.map((sample) => Math.max(0, (sample.request.durationMs ?? 0) - sample.databaseMs))),
    };
  }
  const corePhases = new Map();
  for (const row of events) {
    if (row.source !== "core" || row.kind !== "core-query-phase" || !Number.isFinite(row.durationMs)) continue;
    const samples = corePhases.get(row.name) ?? [];
    samples.push(row.durationMs);
    corePhases.set(row.name, samples);
  }
  for (const [name, samples] of corePhases) result[`corePhase.${name}`] = {
    calls: samples.length,
    p95Ms: percentile95(samples),
    maxMs: Number(Math.max(...samples).toFixed(1)),
  };
  const firstPublicationHistory = core.find(row => row.kind === "core-request" && row.name === "publish.history" && typeof row.traceId === "string");
  if (firstPublicationHistory) {
    const phases = events.filter(row => row.source === "core" && row.kind === "core-query-phase" &&
      row.traceId === firstPublicationHistory.traceId && Number.isFinite(row.durationMs));
    const database = coreDatabaseByTrace.get(firstPublicationHistory.traceId) ?? [];
    result.firstCorePublishHistory = {
      durationMs: firstPublicationHistory.durationMs,
      databaseMs: Number(database.reduce((total, row) => total + (Number.isFinite(row.durationMs) ? row.durationMs : 0), 0).toFixed(1)),
      phasesMs: Object.fromEntries(phases.map(row => [row.name, row.durationMs])),
    };
  }
  const rendererScheduler = events.filter((row) => row.source === "renderer" && row.kind === "query" && row.name === "scheduler-state");
  result.rendererScheduler = {
    samples: rendererScheduler.length,
    ...(rendererScheduler.length ? {
      runningP95: percentile95(rendererScheduler.map((row) => row.running ?? 0)),
      queuedP95: percentile95(rendererScheduler.map((row) => row.queued ?? 0)),
      automaticQueuedP95: percentile95(rendererScheduler.map((row) => row.automaticQueued ?? 0)),
      automaticCompleted: rendererScheduler.reduce((total, row) => total + (row.automaticCompleted ?? 0), 0),
      automaticSkipped: rendererScheduler.reduce((total, row) => total + (row.automaticSkipped ?? 0), 0),
    } : {}),
  };
  result.mainRpcP95Ms = main.length ? percentile95(main.map((row) => row.durationMs)) : undefined;
  result.coreRpcP95Ms = core.length ? percentile95(core.map((row) => row.durationMs)) : undefined;
  result.coreQueueWaitP95Ms = core.length ? percentile95(core.map((row) => row.queueWaitMs ?? 0)) : undefined;
  const coreTicks = events.filter((row) => row.source === "core" && row.kind === "core-tick" && row.name === "studio.tick" && Number.isFinite(row.durationMs));
  const coreTickPhases = events.filter((row) => row.source === "core" && row.kind === "core-tick-phase" && Number.isFinite(row.durationMs));
  const coreTickErrors = events.filter((row) => row.source === "core" && row.kind === "core-tick-error");
  result.coreTickSamples = coreTicks.length;
  result.coreTickP95Ms = coreTicks.length ? percentile95(coreTicks.map((row) => row.durationMs)) : undefined;
  result.coreTickP99Ms = coreTicks.length ? percentile(coreTicks.map((row) => row.durationMs), 0.99) : undefined;
  result.coreTickMaxMs = coreTicks.length ? Number(Math.max(...coreTicks.map((row) => row.durationMs)).toFixed(1)) : undefined;
  result.coreTickPhaseSamples = coreTickPhases.length;
  result.coreTickPhaseMaxMs = coreTickPhases.length ? Number(Math.max(...coreTickPhases.map((row) => row.durationMs)).toFixed(1)) : 0;
  const tickPhasesByName = new Map();
  for (const row of coreTickPhases) {
    const samples = tickPhasesByName.get(row.name) ?? [];
    samples.push(row.durationMs);
    tickPhasesByName.set(row.name, samples);
  }
  for (const [name, samples] of tickPhasesByName) result[`coreTickPhase.${name}`] = {
    calls: samples.length,
    p95Ms: percentile95(samples),
    maxMs: Number(Math.max(...samples).toFixed(1)),
  };
  result.coreTickErrorCount = coreTickErrors.length;
  return result;
}

export function readTelemetry(dataRoot, ...timestamps) {
  const days = new Set((timestamps.length ? timestamps : [new Date().toISOString()]).map(at => at.slice(0, 10)));
  return [...days].flatMap(day => {
    const filename = path.join(dataRoot, "diagnostics", `performance-${day}.jsonl`);
    if (!fs.existsSync(filename)) return [];
    return fs.readFileSync(filename, "utf8").split(/\r?\n/u).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  });
}

async function measureSearch(page, label, selector, query) {
  const field = page.getByRole("searchbox", { name: label });
  const started = performance.now();
  await field.fill(query);
  await page.waitForFunction((querySelector) => document.querySelectorAll(querySelector).length === 1, selector, { polling: 20 });
  const duration = performance.now() - started;
  await field.fill("");
  await page.waitForFunction(({ querySelector, count }) => document.querySelectorAll(querySelector).length === count,
    { querySelector: selector, count: pageSize }, { timeout: 10_000, polling: 20 });
  return duration;
}

export async function benchmarkElectronJourney({ desktopBuild, output, sourceRoot, timestampProfile = "repeated", scale = 1,
  taskControls = false, planPicker = false, taskHistory = false, seedTaskHistory = false,
  taskStatus = false, seedTaskStatus = false, planHistory = false, seedPlanHistoryOnly = false,
  workAudioExport = false, seedWorkAudioExportOnly = false,
  materialsExport = false, seedMaterialsExportOnly = false, measureMaterialsExportBaseline = false,
  backupExport = false, seedBackupExportOnly = false, measureBackupExportBaseline = false,
  backupRestore = false, seedBackupRestoreOnly = false, measureBackupRestoreBaseline = false, resourceLedger = false,
  coverInbox = false, inboxReceipts = false, requireStartupPhases = false, schedulerHistory = false }) {
  if (timestampProfile !== "repeated" && timestampProfile !== "unique") throw Error("ELECTRON_PERF_TIMESTAMP_PROFILE_INVALID");
  if (!supportedScales.has(scale)) throw Error("ELECTRON_PERF_SCALE_UNSUPPORTED");
  const syntheticRows = baseSyntheticRows * scale;
  const publicationHistoryRows = syntheticRows * 3;
  const projectRoot = path.resolve(sourceRoot ?? path.resolve(import.meta.dirname, "../.."));
  const buildRoot = path.resolve(desktopBuild);
  if (!fs.existsSync(path.join(buildRoot, "main.cjs")) || !fs.existsSync(path.join(buildRoot, "core.cjs")) || !fs.existsSync(path.join(buildRoot, "ui", "index.html")))
    throw Error("ELECTRON_PERF_DESKTOP_BUILD_INCOMPLETE");
  const seedAudio = workAudioExport || seedWorkAudioExportOnly;
  const seedMaterials = materialsExport || seedMaterialsExportOnly;
  const seedBackup = backupExport || seedBackupExportOnly;
  const seedRestore = backupRestore || seedBackupRestoreOnly;
  assert.ok(!measureMaterialsExportBaseline || materialsExport, "--measure-materials-export-baseline requires --materials-export");
  assert.ok(!measureBackupExportBaseline || backupExport, "--measure-backup-export-baseline requires --backup-export");
  assert.ok(!measureBackupRestoreBaseline || backupRestore, "--measure-backup-restore-baseline requires --backup-restore");
  assert.ok(!seedBackup || !(planHistory || seedPlanHistoryOnly), "run backup and Plan Center media-range probes in separate fixtures");
  assert.ok(!seedRestore || !(seedAudio || seedMaterials || seedBackup || planHistory || seedPlanHistoryOnly || taskControls),
    "run restore separately from export, Plan Center media-range and task controls fixtures");
  const dataRoot = createOfflineRoot({ configuredExport: seedAudio || seedMaterials || seedBackup || seedRestore });
  let electronApp;
  let artifacts;
  try {
    const seedStarted = performance.now();
    const { controls, history, planHistoryFixture, workAudioExportFixture, materialsExportFixture, backupExportFixture,
      backupRestoreFixture, resourceLedgerFixture, coverInboxFixture, inboxReceiptsFixture, schedulerHistoryFixture } = await seedSyntheticWorkspace(path.join(buildRoot, "core.cjs"), dataRoot, projectRoot, timestampProfile,
      syntheticRows, { taskControls, taskHistory: taskHistory || seedTaskHistory, taskStatus: taskStatus || seedTaskStatus,
        planHistory: planHistory || seedPlanHistoryOnly, workAudioExport: seedAudio, materialsExport: seedMaterials, backupExport: seedBackup,
        backupRestore: seedRestore, resourceLedger, coverInbox, inboxReceipts, schedulerHistory });
    const seedDurationMs = Number((performance.now() - seedStarted).toFixed(1));
    artifacts = prepareElectronApp(buildRoot, dataRoot, projectRoot);
    if (schedulerHistory) artifacts.env.RAINFALL_PERF_TRACE_COLD_TICK = "1";
    const startedAt = new Date().toISOString();
    const launchStarted = performance.now();
    electronApp = await _electron.launch({
      executablePath: artifacts.electronExecutable,
      args: [buildRoot, "--rainfall-perf-headless", "--rainfall-data-root", dataRoot],
      cwd: buildRoot,
      env: artifacts.env,
      timeout: 90_000,
    });
    const indexMigrationWarnings = schedulerHistory ? captureIndexMigrationWarnings(electronApp.process()?.stderr) : [];
    const electronConnectedAt = performance.now();
    const page = await electronApp.firstWindow();
    const firstWindowAt = performance.now();
    // Electron throttles requestAnimationFrame/timers in hidden windows by default.
    // Keep the native window hidden, but measure renderer interactions with foreground scheduling.
    const electronCreatedAt = await electronApp.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw Error("ELECTRON_PERF_WINDOW_MISSING");
      window.webContents.setBackgroundThrottling(false);
      return app.getAppMetrics().find(metric => metric.pid === process.pid)?.creationTime;
    });
    assert.ok(Number.isFinite(electronCreatedAt), "Electron process creation time is unavailable");
    const rendererSchedulingAt = performance.now();
    page.setDefaultTimeout(20_000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.getByRole("heading", { name: "总览", exact: true }).waitFor({ state: "visible" });
    const overviewReadyAt = performance.now();
    const initialOverview = performance.timeOrigin + overviewReadyAt - electronCreatedAt;
    assert.ok(initialOverview >= 0, "Electron process and harness clocks are inconsistent");
    const startupPhasesMs = {
      fixtureLaunchToElectronProcess: Number((electronCreatedAt - (performance.timeOrigin + launchStarted)).toFixed(1)),
      launchAndConnect: Number((electronConnectedAt - launchStarted).toFixed(1)),
      firstWindow: Number((firstWindowAt - electronConnectedAt).toFixed(1)),
      foregroundScheduling: Number((rendererSchedulingAt - firstWindowAt).toFixed(1)),
      overviewReady: Number((overviewReadyAt - rendererSchedulingAt).toFixed(1)),
    };
    const visibleNativeWindows = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length);
    assert.equal(visibleNativeWindows, 0, "headless performance fixture opened a visible window");

    if (schedulerHistory) {
      const gate = await measureSchedulerHistory({ dataRoot, startedAt, readTelemetry, expectedRows: syntheticRows });
      const report = { schema: "rainfall.scheduler-history-performance.v1", host: "electron-ipc",
        runtime: { hiddenNativeWindows: true, coreUtilityProcess: true, offlineAcceptance: true },
        ...gate, fixture: { scale, seedDurationMs, expected: gate.fixture, actual: schedulerHistoryFixture,
          productionPlanOwnership: "managedByPlanCenter", productionPlansEnabled: false },
        indexMigrationWarnings,
        failures: [...gate.failures, ...(pageErrors.length ? [{ name: "schedulerHistory.rendererErrors", errors: pageErrors }] : [])],
        passed: gate.passed && pageErrors.length === 0 };
      if (output) fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
      return report;
    }

    let workAudioExportProbe, audioStartedAt, audioEndedAt, materialsExportProbe, materialsStartedAt, materialsEndedAt;
    let backupExportProbe, backupStartedAt, backupEndedAt;
    let backupRestoreProbe, restoreStartedAt, restoreEndedAt;
    const resourceLedgerProbe = resourceLedgerFixture && await exerciseResourceLedger(page, resourceLedgerFixture);
    const coverInboxProbe = coverInboxFixture && await exerciseCoverInbox(page, coverInboxFixture, (...times) => readTelemetry(dataRoot, ...times));
    const inboxReceiptsProbe = inboxReceiptsFixture && await exerciseInboxReceiptHistory(page, inboxReceiptsFixture, (...times) => readTelemetry(dataRoot, ...times));
    const invokeExport = (kind, input) => page.evaluate(({ kind, input }) => window.rainfall.exportFile(kind, input), { kind, input });
    if (workAudioExport) {
      const before = await page.evaluate(() => window.rainfall.call("runtime", {}));
      audioStartedAt = new Date().toISOString();
      workAudioExportProbe = await exerciseWorkAudioExport(workAudioExportFixture, invokeExport, selection => readWorkAudioExportState(page, selection));
      audioEndedAt = new Date().toISOString();
      const after = await page.evaluate(() => window.rainfall.call("runtime", {}));
      assert.ok(before.ok && after.ok && after.value.offlineAcceptance);
      assert.equal(after.value.offlineInvocationCounts.workAudio - (before.value.offlineInvocationCounts.workAudio ?? 0), 2);
      workAudioExportProbe.transport = "electron-preload-ipc";
      workAudioExportProbe.blockedRendererRemoteRequests = after.value.offlineNetworkBlocks - before.value.offlineNetworkBlocks;
      assert.equal(workAudioExportProbe.blockedRendererRemoteRequests, 0);
    }
    if (materialsExport) {
      const before = await page.evaluate(() => window.rainfall.call("runtime", {}));
      materialsStartedAt = new Date().toISOString();
      materialsExportProbe = await exerciseMaterialsExport(materialsExportFixture, invokeExport,
        fixture => readMaterialsExportState(page, fixture), () => page.evaluate(() => window.rainfall.call("snapshot.revision", {})),
        measureMaterialsExportBaseline);
      materialsEndedAt = new Date().toISOString();
      const after = await page.evaluate(() => window.rainfall.call("runtime", {}));
      assert.ok(before.ok && after.ok && after.value.offlineAcceptance);
      assert.equal(after.value.offlineInvocationCounts.materials - (before.value.offlineInvocationCounts.materials ?? 0), 1);
      materialsExportProbe.transport = "electron-preload-ipc";
      materialsExportProbe.blockedRendererRemoteRequests = after.value.offlineNetworkBlocks - before.value.offlineNetworkBlocks;
      assert.equal(materialsExportProbe.blockedRendererRemoteRequests, 0);
    }
    if (backupExport) {
      const before = await page.evaluate(() => window.rainfall.call("runtime", {}));
      backupStartedAt = new Date().toISOString();
      backupExportProbe = await exerciseBackupExport(backupExportFixture, invokeExport,
        () => page.evaluate(() => window.rainfall.call("snapshot.revision", {})), measureBackupExportBaseline);
      backupEndedAt = new Date().toISOString();
      const after = await page.evaluate(() => window.rainfall.call("runtime", {}));
      assert.ok(before.ok && after.ok && after.value.offlineAcceptance);
      // Main receives the original call and the occupied-path retry. Only one reaches Core.
      assert.equal(after.value.offlineInvocationCounts.backup - (before.value.offlineInvocationCounts.backup ?? 0), 2);
      backupExportProbe.transport = "electron-preload-ipc";
      backupExportProbe.blockedRendererRemoteRequests = after.value.offlineNetworkBlocks - before.value.offlineNetworkBlocks;
      assert.equal(backupExportProbe.blockedRendererRemoteRequests, 0);
    }
    if (backupRestore) {
      const before = await page.evaluate(() => window.rainfall.call("runtime", {}));
      restoreStartedAt = new Date().toISOString();
      backupRestoreProbe = await exerciseBackupRestore(backupRestoreFixture,
        (role, workId) => page.evaluate(({ role, workId }) => window.rainfall.pickImport(role, workId), { role, workId }),
        () => page.evaluate(() => window.rainfall.call("snapshot.revision", {})),
        ids => page.evaluate(ids => window.rainfall.call("works.readMany", { ids }), ids), measureBackupRestoreBaseline);
      restoreEndedAt = new Date().toISOString();
      const after = await page.evaluate(() => window.rainfall.call("runtime", {}));
      assert.ok(before.ok && after.ok && after.value.offlineAcceptance);
      assert.equal(after.value.offlineInvocationCounts.backup - (before.value.offlineInvocationCounts.backup ?? 0), 1);
      backupRestoreProbe.transport = "electron-preload-ipc";
      backupRestoreProbe.blockedRendererRemoteRequests = after.value.offlineNetworkBlocks - before.value.offlineNetworkBlocks;
      assert.equal(backupRestoreProbe.blockedRendererRemoteRequests, 0);
    }

    const planSelector = "tr[id^='plan-']";
    const taskSelector = ".publication-task-row";
    const planSamples = [];
    const taskSamples = [];
    let taskProgressReadyMs = 0;
    let planCenterSearchMs = 0;
    let taskCenterSearchMs = 0;
    for (let index = 0; index < samplesPerPage; index++) {
      planSamples.push(await transition(page, "计划中心", planSelector, pageSize));
      assert.equal(await page.locator(`${planSelector} th[scope='row']`).first().innerText(), "合成计划 0000", "plan center did not render synthetic Core data");
      if (index === 0) {
        const planPage = page.getByRole("navigation", { name: "计划列表分页", exact: true });
        await planPage.getByRole("button", { name: "下一页", exact: true }).click();
        await page.waitForFunction(() => document.querySelector("tr[id^='plan-']")?.querySelector("th")?.textContent === "合成计划 0050");
        await planPage.getByRole("button", { name: "上一页", exact: true }).click();
        planCenterSearchMs = await measureSearch(page, "搜索计划名称", planSelector, "合成计划 0999");
      }
      taskSamples.push(await transition(page, "任务中心", taskSelector, pageSize));
      assert.equal(await page.locator(".publication-task-name").first().innerText(), "合成任务 0000", "task center did not render synthetic Core data");
      if (index === 0) {
        const taskExpansionStarted = performance.now();
        await page.locator(".publication-task-name").first().evaluate(element => element.click());
        await page.getByRole("heading", { name: "关联计划", exact: true }).waitFor({ state: "visible" });
        await page.locator(".publication-task-expanded .publication-plan-card").first().waitFor({ state: "visible" });
        taskProgressReadyMs = performance.now() - taskExpansionStarted;
        await page.locator(".publication-task-name").first().evaluate(element => element.click());
        const taskPage = page.getByRole("navigation", { name: "任务列表分页", exact: true });
        await taskPage.getByRole("button", { name: "下一页", exact: true }).click();
        await page.waitForFunction(() => document.querySelector(".publication-task-name")?.textContent === "合成任务 0050");
        await taskPage.getByRole("button", { name: "上一页", exact: true }).click();
        taskCenterSearchMs = await measureSearch(page, "查询任务", taskSelector, "合成任务 0999");
      }
    }
    const planAlbumStatusSamplesMs = await page.evaluate(async ({ samples, runId }) => {
      const bridge = window.rainfall;
      if (!bridge || typeof bridge.call !== "function") throw Error("ELECTRON_PERF_PRELOAD_BRIDGE_MISSING");
      const durations = [];
      for (let index = 0; index < samples; index++) {
        const started = performance.now();
        const result = await bridge.call("planAlbums.status", { runId });
        durations.push(performance.now() - started);
        if (!result?.ok || result.value?.catalogs?.length !== 0 || result.value?.bindings?.length !== 1 ||
            result.value?.operations?.length !== 1 || result.value?.operations?.[0]?.runId !== runId)
          throw Error(`ELECTRON_PERF_PLAN_ALBUM_STATUS_FIXTURE_INVALID:${JSON.stringify(result)}`);
      }
      return durations;
    }, { samples: planAlbumStatusSamples, runId: "plan-album-perf-current-run" });
    const publicationTasksPageSamples = await page.evaluate(async ({ samples, expectedTotal, pageSize: expectedPageSize }) => {
      const bridge = window.rainfall;
      if (!bridge || typeof bridge.call !== "function") throw Error("ELECTRON_PERF_PRELOAD_BRIDGE_MISSING");
      const durations = [];
      for (let index = 0; index < samples; index++) {
        const started = performance.now();
        const result = await bridge.call("publicationTasks.page", { query: "", status: "", page: 1, pageSize: expectedPageSize });
        durations.push(performance.now() - started);
        if (!result?.ok || result.value?.total !== expectedTotal || result.value?.tasks?.length !== expectedPageSize)
          throw Error("ELECTRON_PERF_PUBLICATION_TASK_PAGE_FIXTURE_INVALID");
      }
      return durations;
    }, { samples: publicationTasksPageWarmSamples, expectedTotal: syntheticRows, pageSize });
    const publicationHistoryColdBridgeMs = await page.evaluate(async ({ expectedTotal, pageSize: expectedPageSize }) => {
      const bridge = (window).rainfall;
      if (!bridge || typeof bridge.call !== "function") throw Error("ELECTRON_PERF_PRELOAD_BRIDGE_MISSING");
      const started = performance.now();
      const result = await bridge.call("publish.history", { page: 1, fresh: true });
      const duration = performance.now() - started;
      if (!result?.ok || result.value?.total !== expectedTotal || result.value?.rows?.length !== expectedPageSize)
        throw Error(`ELECTRON_PERF_PUBLICATION_HISTORY_COLD_FIXTURE_INVALID:${JSON.stringify(result)}`);
      return duration;
    }, { expectedTotal: publicationHistoryRows, pageSize });
    await page.getByRole("button", { name: "数据看板", exact: true }).click();
    await page.getByRole("heading", { name: "数据看板", exact: true }).waitFor({ state: "visible" });
    await page.getByRole("heading", { name: "歌曲上传记录", exact: true }).waitFor({ state: "visible" });
    const publicationHistorySamples = await page.evaluate(async ({ samples, expectedTotal, pageSize: expectedPageSize }) => {
      const bridge = (window).rainfall;
      if (!bridge || typeof bridge.call !== "function") throw Error("ELECTRON_PERF_PRELOAD_BRIDGE_MISSING");
      const durations = [];
      for (let index = 0; index < samples; index++) {
        const started = performance.now();
        const result = await bridge.call("publish.history", { page: 1, fresh: false });
        durations.push(performance.now() - started);
        if (!result?.ok || result.value?.total !== expectedTotal || result.value?.rows?.length !== expectedPageSize)
          throw Error(`ELECTRON_PERF_PUBLICATION_HISTORY_FIXTURE_INVALID:${JSON.stringify(result)}`);
      }
      return durations;
    }, { samples: publicationHistoryWarmSamples, expectedTotal: publicationHistoryRows, pageSize });

    // Earlier builds may seed the same data without supporting the new controls.
    // Keep relative RPC timings on the common journey and budget the full run separately.
    const comparisonEndedAt = new Date().toISOString();
    if (planPicker || taskHistory || taskStatus || taskControls) await transition(page, "任务中心", taskSelector, pageSize);
    const pickerProbe = planPicker ? await exercisePublicationPlanPicker(page, syntheticRows) : null;
    const taskHistoryProbe = taskHistory ? await exercisePublicationTaskHistory(page, history) : null;
    const taskStatusProbe = taskStatus ? await exercisePublicationTaskStatus(page, syntheticRows) : null;
    const controlsStartedAt = taskControls ? new Date().toISOString() : undefined;
    const controlProbe = taskControls ? await exercisePublicationTaskControls(page, controls, undefined,
      taskStatusProbe ? async () => {
        taskStatusProbe.whileRunning = await exercisePublicationTaskStatus(page, syntheticRows);
      } : undefined) : null;
    const controlsEndedAt = taskControls ? new Date().toISOString() : undefined;
    let planHistoryProbe, mediaRangeProbe, mediaRangeStartedAt, mediaRangeEndedAt;
    if (planHistory) {
      mediaRangeStartedAt = new Date().toISOString();
      mediaRangeProbe = await exerciseMediaRanges(planHistoryFixture.mediaRange, requests =>
        electronApp.evaluate(fetchMediaRangeBatch, requests.map(({ id, range }) => ({ url: `media://asset/${id}`, range }))));
      mediaRangeEndedAt = new Date().toISOString();
      mediaRangeProbe.transport = "electron-media-protocol";
      await transition(page, "计划中心", planSelector, pageSize);
      const before = await page.evaluate(() => window.rainfall.call("runtime", {}));
      planHistoryProbe = await exercisePlanHistory(page, planHistoryFixture);
      const after = await page.evaluate(() => window.rainfall.call("runtime", {}));
      assert.equal(before.ok && after.ok && after.value.offlineAcceptance, true);
      assert.equal(after.value.offlineInvocationCounts[planMaterialConfirmationMethod], 1);
      assert.equal(after.value.offlineInvocationCounts[lyricPreviewMethod], lyricPreviewSamples);
      for (const method of audioSelectionMethods) assert.equal(after.value.offlineInvocationCounts[method], 1, method);
      const blockedRemoteRequests = after.value.offlineNetworkBlocks - before.value.offlineNetworkBlocks;
      assert.equal(blockedRemoteRequests, 0);
      planHistoryProbe.confirmation.blockedRendererRemoteRequests = blockedRemoteRequests;
    }
    assert.deepEqual(pageErrors, [], `Renderer errors: ${pageErrors.join(" | ")}`);
    await electronApp.close();
    electronApp = undefined;
    const events = readTelemetry(dataRoot, ...[comparisonEndedAt, mediaRangeStartedAt, mediaRangeEndedAt, audioStartedAt, audioEndedAt,
      materialsStartedAt, materialsEndedAt, backupStartedAt, backupEndedAt, restoreStartedAt, restoreEndedAt,
      new Date().toISOString()].filter(Boolean));
    const mainStartupPhasesMs = Object.fromEntries(events.filter(row => row.source === "main" && row.kind === "main-startup")
      .map(row => [row.name, row.durationMs]));
    if (requireStartupPhases) for (const name of ["workspace-lease", "core-process-spawn", "core-module-loaded", "core-ready", "desktop-window-load", "desktop-ready"])
      assert.ok(Number.isFinite(mainStartupPhasesMs[name]), `Missing Main startup phase: ${name}`);
    const coreStartupPhasesMs = Object.fromEntries(events.filter(row => row.source === "core" && row.kind === "core-startup")
      .map(row => [row.name, row.durationMs]));
    if (requireStartupPhases) for (const name of ["repository-open", "recovery", "studio-init", "runtime-setup"])
      assert.ok(Number.isFinite(coreStartupPhasesMs[name]), `Missing Core startup phase: ${name}`);
    const telemetry = summarizeElectronTelemetry(events);
    const comparisonTelemetry = summarizeElectronTelemetry(events.filter(row => row.at <= comparisonEndedAt));
    const workloadWindows = {
      workAudioExport: [audioStartedAt, audioEndedAt],
      materialsExport: [materialsStartedAt, materialsEndedAt],
      backupExport: [backupStartedAt, backupEndedAt],
      backupRestore: [restoreStartedAt, restoreEndedAt],
      taskControls: [controlsStartedAt, controlsEndedAt],
      mediaRange: [mediaRangeStartedAt, mediaRangeEndedAt],
    };
    const slowCoreTicks = events.filter(row => row.source === "core" &&
      ["core-tick", "core-tick-phase"].includes(row.kind) && row.durationMs >= 100)
      .slice(-12).map(({ name, at, durationMs }) => ({
        name, at, durationMs,
        overlaps: Object.entries(workloadWindows).filter(([, [start, end]]) => start && end &&
          Date.parse(start) <= Date.parse(at) && Date.parse(end) >= Date.parse(at) - durationMs).map(([label]) => label),
      }));
    const hiddenWindowJourney = {
      initialOverviewMs: Number(initialOverview.toFixed(1)),
      planCenterP95Ms: percentile95(planSamples.map((sample) => sample.totalMs)),
      taskCenterP95Ms: percentile95(taskSamples.map((sample) => sample.totalMs)),
      planCenterDispatchP95Ms: percentile95(planSamples.map((sample) => sample.dispatchMs)),
      taskCenterDispatchP95Ms: percentile95(taskSamples.map((sample) => sample.dispatchMs)),
      planCenterRowsProbeP95Ms: percentile95(planSamples.map((sample) => sample.rowsMs)),
      taskCenterRowsProbeP95Ms: percentile95(taskSamples.map((sample) => sample.rowsMs)),
      taskProgressReadyMs: Number(taskProgressReadyMs.toFixed(1)),
      publicationTasksPageBridgeP95Ms: percentile95(publicationTasksPageSamples),
      planAlbumStatusBridgeP95Ms: percentile95(planAlbumStatusSamplesMs),
      publicationHistoryColdBridgeMs: Number(publicationHistoryColdBridgeMs.toFixed(1)),
      publicationHistoryWarmBridgeP95Ms: percentile95(publicationHistorySamples),
      publicationHistoryBridgeP95Ms: percentile95([publicationHistoryColdBridgeMs, ...publicationHistorySamples]),
      planCenterSearchMs: Number(planCenterSearchMs.toFixed(1)),
      taskCenterSearchMs: Number(taskCenterSearchMs.toFixed(1)),
      interpretation: "Renderer timings use foreground scheduling with the native window still hidden; this is an offline interaction measurement, not visual desktop acceptance.",
    };
    const missingTelemetry = ["main.planCenter.dashboard", "main.planAlbums.status", "main.publicationTasks.page", "main.publicationTasks.progress", "main.publish.history",
      "core.planCenter.dashboard", "core.planAlbums.status", "core.publicationTasks.page", "core.publicationTasks.progress", "core.publish.history"]
      .filter((name) => !telemetry[name]);
    if (telemetry.coreTickSamples < 1) missingTelemetry.push("core.studio.tick");
    const failures = [
      ...Object.entries(ELECTRON_JOURNEY_BUDGETS_MS).filter(([name, budget]) => {
        const actual = Object.hasOwn(hiddenWindowJourney, name) ? hiddenWindowJourney[name] : telemetry[name];
        return !Number.isFinite(actual) || actual > budget;
      }).map(([name, budget]) => ({
        name,
        actualMs: Object.hasOwn(hiddenWindowJourney, name) ? hiddenWindowJourney[name] : telemetry[name] ?? null,
        budgetMs: budget,
      })),
      ...(missingTelemetry.length ? [{ name: "requiredRpcTelemetry", missing: missingTelemetry }] : []),
      ...(telemetry.coreTickErrorCount > 0 ? [{ name: "coreTickErrors", count: telemetry.coreTickErrorCount }] : []),
    ];
    if (controlProbe) failures.push(...controlProbe.failures);
    if (pickerProbe) {
      for (const source of ["main", "core"]) {
        const boundedReads = telemetry[`${source}.publicationTasks.plansPage`]?.calls >= 3 &&
          telemetry[`${source}.publicationTasks.plansByIds`]?.calls >= 1;
        const unboundedReads = telemetry[`${source}.publicationTasks.plans`]?.calls ?? 0;
        if (!boundedReads || unboundedReads) failures.push({ name: `planPicker.${source}BoundedReads`, boundedReads, unboundedReads });
      }
      failures.push(...pickerProbe.failures);
    }
    if (taskHistoryProbe) {
      for (const source of ["main", "core"]) {
        const historyReads = telemetry[`${source}.publicationTasks.historyPage`]?.calls ?? 0;
        const timelineReads = telemetry[`${source}.publicationTasks.timelinePage`]?.calls ?? 0;
        const unboundedReads = telemetry[`${source}.publicationTasks.history`]?.calls ?? 0;
        if (historyReads < 3 || timelineReads < 6 || unboundedReads) {
          failures.push({ name: `taskHistory.${source}BoundedReads`, historyReads, timelineReads, unboundedReads });
        }
      }
      failures.push(...taskHistoryProbe.failures);
    }
    if (taskStatusProbe) {
      const rows = telemetry["coreDatabase.publicationTasks.page"]?.rowsMax;
      taskStatusProbe.databaseRowsMax = rows;
      const rowBudget = 500;
      if (!Number.isFinite(rows) || rows > rowBudget) failures.push({ name: "taskStatus.databaseRowsMax", measured: rows, budget: rowBudget });
      failures.push(...taskStatusProbe.failures);
      if (taskStatusProbe.whileRunning) failures.push(...taskStatusProbe.whileRunning.failures);
    }
    if (planHistoryProbe) {
      const rows = telemetry[`coreDatabase.${planHistoryMethod}`]?.rowsMax;
      planHistoryProbe.databaseRowsMax = rows;
      const budget = 100;
      if (!Number.isFinite(rows) || rows > budget) failures.push({ name: "planHistory.databaseRowsMax", measured: rows, budget });
      for (const source of ["main", "core"]) {
        const reads = telemetry[`${source}.${planHistoryMethod}`]?.calls ?? 0;
        const runDetail = telemetry[`${source}.${planRunDetailMethod}`]?.calls ?? 0;
        const confirmations = telemetry[`${source}.${planMaterialConfirmationMethod}`]?.calls ?? 0;
        const lyricPreviews = telemetry[`${source}.${lyricPreviewMethod}`]?.calls ?? 0;
        const unbounded = telemetry[`${source}.planCenter.history`]?.calls ?? 0;
        const legacy = telemetry[`${source}.planCenter.legacyHistory`]?.calls ?? 0;
        if (reads < 2 || unbounded || legacy) failures.push({ name: `planHistory.${source}BoundedReads`, reads, unbounded, legacy });
        if (!runDetail) failures.push({ name: `planHistory.${source}RunDetailRead`, runDetail });
        if (confirmations !== 1) failures.push({ name: `planHistory.${source}LocalConfirmation`, confirmations });
        if (lyricPreviews !== lyricPreviewSamples) failures.push({ name: `planHistory.${source}LyricPreviews`, calls: lyricPreviews });
        for (const method of audioSelectionMethods) {
          const calls = telemetry[`${source}.${method}`]?.calls ?? 0;
          if (calls !== 1) failures.push({ name: `planHistory.${source}AudioSelection`, method, calls });
        }
      }
      failures.push(...planHistoryProbe.failures);
    }
    if (mediaRangeProbe) {
      recordMediaVerification(mediaRangeProbe, mediaRangeEvents(events, mediaRangeStartedAt, mediaRangeEndedAt), planHistoryFixture.mediaRange.bytes);
      failures.push(...mediaRangeProbe.failures);
    }
    if (workAudioExportProbe) {
      recordWorkAudioExportTelemetry(workAudioExportProbe, events.filter(row => row.at >= audioStartedAt && row.at <= audioEndedAt));
      failures.push(...workAudioExportProbe.failures);
    }
    if (materialsExportProbe) {
      recordMaterialsExportTelemetry(materialsExportProbe,
        events.filter(row => row.at >= materialsStartedAt && row.at <= materialsEndedAt), Object.keys(materialsExportFixture.media).length, measureMaterialsExportBaseline);
      failures.push(...materialsExportProbe.failures);
    }
    if (backupExportProbe) {
      recordBackupExportTelemetry(backupExportProbe, events.filter(row => row.at >= backupStartedAt && row.at <= backupEndedAt),
        backupExportFixture.media.length, measureBackupExportBaseline);
      failures.push(...backupExportProbe.failures);
    }
    if (backupRestoreProbe) {
      recordBackupRestoreTelemetry(backupRestoreProbe, events.filter(row => row.at >= restoreStartedAt && row.at <= restoreEndedAt),
        backupRestoreFixture.media.length, measureBackupRestoreBaseline);
      failures.push(...backupRestoreProbe.failures);
    }
    if (resourceLedgerProbe) failures.push(...resourceLedgerProbe.failures);
    if (coverInboxProbe) failures.push(...coverInboxProbe.failures);
    if (inboxReceiptsProbe) failures.push(...inboxReceiptsProbe.failures);
    const report = {
      schema,
      runtime: { electron: true, nativeRendererWindow: true, preloadIpc: true, coreUtilityProcess: true, offlineAcceptance: true,
        windowVisible: false, backgroundThrottlingDisabledForMeasurement: true, rowsProbeMeasurement: "navigation-start",
        navigationHeadingProbe: "dom-poll-20ms", startupMeasurement: ELECTRON_STARTUP_MEASUREMENT },
      fixture: {
        scale,
        plans: syntheticRows,
        tasks: syntheticRows,
        publicationHistoryReceipts: publicationHistoryRows,
        publicationHistoryByPlatform: { fanqie: syntheticRows, qishui: syntheticRows, tme: syntheticRows },
        publicationHistoryQuery: "all-platforms (dashboard default)",
        publicationHistoryTimestampProfile: timestampProfile,
        publicationHistoryWarmSamples,
        publicationTasksPageWarmSamples,
        planAlbumStatusSamples,
        planAlbumHistoryRowsPerKind: syntheticRows,
        seedDurationMs,
        ...(history ? { taskHistoryExecutions: history.runIds.length, taskHistoryLatestLogCount: history.latestLogCount } : {}),
        ...(taskStatus || seedTaskStatus ? { taskStatusExecutions: syntheticRows - firstStatusTaskIndex } : {}),
        ...planHistoryFixtureCoverage(planHistoryFixture),
        ...(workAudioExportFixture ? { workAudioExportBytes: workAudioExportFixture.bytes, workAudioExportSha256: workAudioExportFixture.sha256 } : {}),
        ...materialsExportCoverage(materialsExportFixture),
        ...backupExportCoverage(backupExportFixture),
        ...backupRestoreCoverage(backupRestoreFixture),
        pageSize,
        temporaryDataRoot: true,
        productionData: false,
        externalNetwork: false,
      },
      hiddenWindowJourney,
      startupPhasesMs,
      mainStartupPhasesMs,
      coreStartupPhasesMs,
      ...(controlProbe ? { taskControls: controlProbe } : {}),
      ...(pickerProbe ? { planPicker: pickerProbe } : {}),
      ...(taskHistoryProbe ? { taskHistory: taskHistoryProbe } : {}),
      ...(taskStatusProbe ? { taskStatus: taskStatusProbe } : {}),
      ...(mediaRangeProbe ? { mediaRange: mediaRangeProbe } : {}),
      ...(workAudioExportProbe ? { workAudioExport: workAudioExportProbe } : {}),
      ...(materialsExportProbe ? { materialsExport: materialsExportProbe } : {}),
      ...(backupExportProbe ? { backupExport: backupExportProbe } : {}),
      ...(backupRestoreProbe ? { backupRestore: backupRestoreProbe } : {}),
      ...(resourceLedgerProbe ? { resourceLedger: resourceLedgerProbe } : {}),
      ...(coverInboxProbe ? { coverInbox: coverInboxProbe } : {}),
      ...(inboxReceiptsProbe ? { inboxReceipts: inboxReceiptsProbe } : {}),
      ...(planHistoryProbe ? { planHistory: planHistoryProbe, verifiedLocalWriteMethods: [planMaterialConfirmationMethod, ...audioSelectionMethods] } : {}),
      verifiedReadMethods: ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history",
        ...(pickerProbe ? ["publicationTasks.plansByIds", "publicationTasks.plansPage"] : []),
        ...(taskHistoryProbe ? publicationTaskHistoryMethods : []),
        ...(planHistoryProbe ? [planHistoryMethod, planRunDetailMethod, lyricPreviewMethod] : [])],
      telemetry,
      ...(slowCoreTicks.length ? { slowCoreTicks } : {}),
      comparisonTelemetry,
      budgetsMs: ELECTRON_JOURNEY_BUDGETS_MS,
      failures,
      passed: failures.length === 0,
    };
    if (output) fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    return report;
  } finally {
    try {
      await electronApp?.close();
    } finally {
      cleanupElectronFixture(dataRoot, artifacts);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.includes("--seed-offline-fixture")) {
      const config = JSON.parse(process.env.RAINFALL_PERF_SEED_CONFIG ?? "null");
      if (!config || !supportedScales.has(config.syntheticRows / baseSyntheticRows) ||
          !["repeated", "unique"].includes(config.timestampProfile))
        throw Error("ELECTRON_PERF_SEED_CONFIG_INVALID");
      const { coreBundle, dataRoot, projectRoot, timestampProfile, syntheticRows, options } = config;
      process.stdout.write(JSON.stringify(await writeSyntheticWorkspace(coreBundle, dataRoot, projectRoot, timestampProfile, syntheticRows, options)));
    } else {
      const desktopBuild = argument("desktop-build", "");
      if (!desktopBuild) throw Error("DESKTOP_BUILD_ARGUMENT_REQUIRED");
      const scale = Number(argument("scale", "1"));
      const report = await benchmarkElectronJourney({ desktopBuild, output: argument("output", ""), sourceRoot: argument("source-root", "") || undefined,
        timestampProfile: argument("timestamp-profile", "repeated"), scale, taskControls: process.argv.includes("--task-controls"),
        planPicker: process.argv.includes("--plan-picker"), taskHistory: process.argv.includes("--task-history"),
        seedTaskHistory: process.argv.includes("--seed-task-history"), taskStatus: process.argv.includes("--task-status-filter"),
        seedTaskStatus: process.argv.includes("--seed-task-status-filter"),
        planHistory: process.argv.includes("--plan-history"), seedPlanHistoryOnly: process.argv.includes("--seed-plan-history"),
        workAudioExport: process.argv.includes("--work-audio-export"), seedWorkAudioExportOnly: process.argv.includes("--seed-work-audio-export"),
        materialsExport: process.argv.includes("--materials-export"), seedMaterialsExportOnly: process.argv.includes("--seed-materials-export"),
        measureMaterialsExportBaseline: process.argv.includes("--measure-materials-export-baseline"),
        backupExport: process.argv.includes("--backup-export"), seedBackupExportOnly: process.argv.includes("--seed-backup-export"),
        measureBackupExportBaseline: process.argv.includes("--measure-backup-export-baseline"),
        backupRestore: process.argv.includes("--backup-restore"), seedBackupRestoreOnly: process.argv.includes("--seed-backup-restore"),
        measureBackupRestoreBaseline: process.argv.includes("--measure-backup-restore-baseline"),
        resourceLedger: process.argv.includes("--resource-ledger"), coverInbox: process.argv.includes("--cover-inbox"),
        inboxReceipts: process.argv.includes("--inbox-receipts"),
        requireStartupPhases: process.argv.includes("--require-startup-phases"),
        schedulerHistory: process.argv.includes("--scheduler-history") });
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      if (!report.passed) process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
