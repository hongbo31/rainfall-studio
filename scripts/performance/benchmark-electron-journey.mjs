import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { _electron } from "@playwright/test";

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

function createOfflineRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), fixturePrefix));
  fs.writeFileSync(path.join(root, "offline-acceptance.marker"), "synthetic performance fixture\n", { flag: "wx" });
  return root;
}

function seedSyntheticWorkspace(coreBundle, dataRoot, projectRoot, timestampProfile, syntheticRows) {
  process.env.NODE_PATH = path.join(projectRoot, "node_modules");
  Module._initPaths();
  const require = createRequire(path.join(projectRoot, "package.json"));
  const { Studio } = require(coreBundle);
  if (typeof Studio !== "function") throw Error("ELECTRON_PERF_CORE_EXPORT_MISSING");
  const studio = new Studio(dataRoot, "production");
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
    for (let index = 0; index < syntheticRows; index++) {
      const ordinal = String(index).padStart(4, "0");
      const planId = randomUUID();
      const taskId = randomUUID();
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
        material: { source: "dot", channel: "fixture", identity: "fixture" },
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
        enabled: false,
        cursor: "",
        execution: { kind: "manual" },
        steps: [{ kind: "plans", planIds: [planId] }],
        consent: true,
      };
      rows.push(
        { id: `plan-center:plan:${planId}`, value: plan },
        { id: `publication-task:definition:${taskId}`, value: task },
      );
    }
    studio.repo.transaction(() => {
      for (const row of rows) studio.repo.save("settings", row);
      for (const row of insertSettings) studio.repo.save("settings", row);
    });
  } finally {
    studio.close();
  }
}

function prepareElectronApp(desktopBuild, dataRoot, projectRoot) {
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
  const env = { ...process.env };
  env.NODE_PATH = path.join(projectRoot, "node_modules");
  env.RAINFALL_DATA_ROOT = dataRoot;
  env.RAINFALL_MODE = "production";
  env.RAINFALL_OFFLINE_ACCEPTANCE = "1";
  delete env.ELECTRON_RUN_AS_NODE;
  return { electronExecutable, packageFile, modulesLink, env };
}

async function transition(page, title, selector, expected) {
  const started = performance.now();
  let phase = performance.now();
  await page.getByRole("button", { name: title, exact: true }).evaluate(button => button.click());
  const dispatchMs = performance.now() - phase;
  phase = performance.now();
  await page.getByRole("heading", { name: title, exact: true }).waitFor({ state: "visible" });
  const headingMs = performance.now() - phase;
  phase = performance.now();
  try {
    await page.waitForFunction(({ selector: query, count }) => document.querySelectorAll(query).length === count,
      { selector, count: expected }, { polling: 20 });
  } catch (error) {
    console.error("transition diagnostics", title, await page.evaluate(query => ({ count: document.querySelectorAll(query).length,
      pageErrors: window.__rainfallPerformanceErrors, body: document.body.innerText.slice(0, 1000) }), selector));
    if (title === "任务中心") console.error("task page direct probe", await page.evaluate(async () =>
      window.rainfall.call("publicationTasks.page", { query: "", status: "", page: 1, pageSize: 50 })));
    throw error;
  }
  const rowsMs = performance.now() - phase;
  return { totalMs: performance.now() - started, dispatchMs, headingMs, rowsMs };
}

export function summarizeElectronTelemetry(events) {
  const result = {};
  for (const source of ["main", "core"]) {
    for (const name of ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"]) {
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
  for (const name of ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"]) {
    const requests = core.filter((row) => row.kind === "core-request" && row.name === name && typeof row.traceId === "string");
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

function summarizeTelemetry(dataRoot) {
  const day = new Date().toISOString().slice(0, 10);
  const filename = path.join(dataRoot, "diagnostics", `performance-${day}.jsonl`);
  if (!fs.existsSync(filename)) return {};
  const events = fs.readFileSync(filename, "utf8").split(/\r?\n/u).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
  return summarizeElectronTelemetry(events);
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

export async function benchmarkElectronJourney({ desktopBuild, output, sourceRoot, timestampProfile = "repeated", scale = 1 }) {
  if (timestampProfile !== "repeated" && timestampProfile !== "unique") throw Error("ELECTRON_PERF_TIMESTAMP_PROFILE_INVALID");
  if (!supportedScales.has(scale)) throw Error("ELECTRON_PERF_SCALE_UNSUPPORTED");
  const syntheticRows = baseSyntheticRows * scale;
  const publicationHistoryRows = syntheticRows * 3;
  const projectRoot = path.resolve(sourceRoot ?? path.resolve(import.meta.dirname, "../.."));
  const buildRoot = path.resolve(desktopBuild);
  if (!fs.existsSync(path.join(buildRoot, "main.cjs")) || !fs.existsSync(path.join(buildRoot, "core.cjs")) || !fs.existsSync(path.join(buildRoot, "ui", "index.html")))
    throw Error("ELECTRON_PERF_DESKTOP_BUILD_INCOMPLETE");
  const dataRoot = createOfflineRoot();
  let electronApp;
  let artifacts;
  try {
    seedSyntheticWorkspace(path.join(buildRoot, "core.cjs"), dataRoot, projectRoot, timestampProfile, syntheticRows);
    artifacts = prepareElectronApp(buildRoot, dataRoot, projectRoot);
    electronApp = await _electron.launch({
      executablePath: artifacts.electronExecutable,
      args: [buildRoot, "--rainfall-perf-headless", "--rainfall-data-root", dataRoot],
      cwd: buildRoot,
      env: artifacts.env,
      timeout: 90_000,
    });
    const page = await electronApp.firstWindow();
    // Electron throttles requestAnimationFrame/timers in hidden windows by default.
    // Keep the native window hidden, but measure renderer interactions with foreground scheduling.
    await electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw Error("ELECTRON_PERF_WINDOW_MISSING");
      window.webContents.setBackgroundThrottling(false);
    });
    page.setDefaultTimeout(20_000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const visibleNativeWindows = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length);
    assert.equal(visibleNativeWindows, 0, "headless performance fixture opened a visible window");
    const initialStarted = performance.now();
    await page.getByRole("heading", { name: "总览", exact: true }).waitFor({ state: "visible" });
    const initialOverview = performance.now() - initialStarted;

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
        await page.locator(".publication-task-expanded .publication-plan-card").waitFor({ state: "visible" });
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
    assert.deepEqual(pageErrors, [], `Renderer errors: ${pageErrors.join(" | ")}`);
    await electronApp.close();
    electronApp = undefined;
    // Main telemetry flushes asynchronously on a 1 second timer after Electron exits.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const telemetry = summarizeTelemetry(dataRoot);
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
    const report = {
      schema,
      runtime: { electron: true, nativeRendererWindow: true, preloadIpc: true, coreUtilityProcess: true, offlineAcceptance: true,
        windowVisible: false, backgroundThrottlingDisabledForMeasurement: true },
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
        pageSize,
        temporaryDataRoot: true,
        productionData: false,
        externalNetwork: false,
      },
      hiddenWindowJourney,
      verifiedReadMethods: ["snapshot", "planCenter.dashboard", "planAlbums.status", "publicationTasks.page", "publicationTasks.progress", "publish.history"],
      telemetry,
      budgetsMs: ELECTRON_JOURNEY_BUDGETS_MS,
      failures,
      passed: failures.length === 0,
    };
    if (output) fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    return report;
  } finally {
    await electronApp?.close();
    if (artifacts?.modulesLink && fs.lstatSync(artifacts.modulesLink, { throwIfNoEntry: false })?.isSymbolicLink())
      fs.unlinkSync(artifacts.modulesLink);
    if (artifacts?.packageFile && fs.existsSync(artifacts.packageFile)) fs.unlinkSync(artifacts.packageFile);
    const absolute = path.resolve(dataRoot);
    if (path.dirname(absolute) !== path.resolve(os.tmpdir()) || !path.basename(absolute).startsWith(fixturePrefix) || fs.realpathSync(absolute) !== absolute)
      throw Error("ELECTRON_PERF_TEMP_ROOT_CLEANUP_REJECTED");
    fs.rmSync(absolute, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const desktopBuild = argument("desktop-build", "");
    if (!desktopBuild) throw Error("DESKTOP_BUILD_ARGUMENT_REQUIRED");
    const scale = Number(argument("scale", "1"));
    const report = await benchmarkElectronJourney({ desktopBuild, output: argument("output", ""), sourceRoot: argument("source-root", "") || undefined,
      timestampProfile: argument("timestamp-profile", "repeated"), scale });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
