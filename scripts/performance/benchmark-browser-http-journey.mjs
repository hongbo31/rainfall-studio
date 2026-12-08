import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../lib/headless-chromium.mjs";
import { exerciseMediaRanges, fetchMediaRangeBatch, mediaLocateCalls, mediaRangeEvents, recordMediaVerification } from "./media-range-journey.mjs";
import { exercisePublicationTaskControls } from "./publication-task-controls.mjs";
import { exercisePublicationPlanPicker } from "./publication-plan-picker.mjs";
import { exercisePublicationTaskHistory, publicationTaskHistoryMethods } from "./publication-task-history.mjs";
import { exercisePublicationTaskStatus } from "./publication-task-status-filter.mjs";
import { audioSelectionMethods, exercisePlanHistory, lyricPreviewMethod, planHistoryFixtureCoverage, planHistoryMethod,
  planMaterialConfirmationMethod, planRunDetailMethod } from "./plan-center-history.mjs";
import { exerciseWorkAudioExport, readWorkAudioExportState, recordWorkAudioExportTelemetry } from "./work-audio-export-journey.mjs";
import { exerciseMaterialsExport, materialsExportCoverage, readMaterialsExportState, recordMaterialsExportTelemetry } from "./materials-export-journey.mjs";
import { backupExportCoverage, exerciseBackupExport, recordBackupExportTelemetry } from "./backup-export-journey.mjs";
import { backupRestoreCoverage, exerciseBackupRestore, recordBackupRestoreTelemetry } from "./backup-restore-journey.mjs";
import { exerciseResourceLedger } from "./resource-ledger-journey.mjs";
import { exerciseCoverInbox } from "./cover-inbox-journey.mjs";
import { exerciseInboxReceiptHistory } from "./inbox-receipt-journey.mjs";
import { captureIndexMigrationWarnings, measureSchedulerHistory } from "./scheduler-history-gate.mjs";
import {
  cleanupElectronFixture, createOfflineRoot, prepareElectronApp, readTelemetry, seedSyntheticWorkspace, transition,
} from "./benchmark-electron-journey.mjs";

const urlPrefix = "RAINFALL_BROWSER_URL=";
const budgetsMs = { firstVisitMs: 2000, warmP95Ms: 1000 };
const publicationHistoryColdBudgetMs = 2_000;
const taskProgressBudgetMs = 1500;
const pageSize = 50;
const warmSamples = 20;
const journeyTimeoutMs = 5 * 60_000;
const runFile = promisify(execFile);

function argument(name) {
  const prefix = `--${name}=`;
  return process.argv.find(entry => entry.startsWith(prefix))?.slice(prefix.length);
}

async function withTimeout(work, ms, code) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(code)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function readLaunchUrl(child) {
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const ready = Promise.withResolvers();
  lines.on("line", line => {
    if (line.startsWith(urlPrefix)) ready.resolve(line.slice(urlPrefix.length));
  });
  lines.once("close", () => ready.reject(Error("BROWSER_HOST_NO_LAUNCH_URL")));
  try {
    const url = new URL(await withTimeout(ready.promise, 60_000, "BROWSER_HOST_START_TIMEOUT"));
    assert.ok(url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port &&
      url.pathname === "/" && !url.username && !url.password && !url.search && url.hash.length > 1);
    return url;
  } finally {
    lines.close();
  }
}

function waitForRpc(page, origin, method, matches = () => true) {
  return page.waitForResponse(response => {
    if (response.url() !== origin + "/rpc") return false;
    const input = response.request().postDataJSON();
    return input?.channel === "rainfall:call" && input.args?.[0] === method && matches(input.args[1]);
  });
}

async function verifyResponse(response) {
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).ok, true);
}

async function exerciseFileBridge(page, origin, dataRoot, kind, input, requestCount, probe, operation = "export", responseTimeout) {
  const startedAt = new Date().toISOString();
  const channel = `rainfall:${operation}`;
  const denied = await page.evaluate(async payload => {
    const response = await fetch("/rpc", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer invalid-offline-probe" },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: await response.text() };
  }, { channel, args: input === undefined ? [kind] : [kind, input] });
  assert.deepEqual(denied, { status: 403, body: "" });
  const report = await probe(async (kind, input) => {
    const [response, result] = await Promise.all([
      page.waitForResponse(response => {
        if (response.url() !== origin + "/rpc") return false;
        const message = response.request().postDataJSON();
        return message?.channel === channel && message.args?.[0] === kind;
      }, { timeout: responseTimeout }),
      page.evaluate(({ kind, input, operation }) => operation === "import" ? window.rainfall.pickImport(kind, input)
        : window.rainfall.exportFile(kind, input), { kind, input, operation }),
    ]);
    assert.equal(response.status(), 200);
    return result;
  });
  report.transport = "authenticated-browser-http";
  report.invalidTokenStatus = denied.status;
  const endedAt = new Date().toISOString();
  const telemetryDeadline = performance.now() + 4_000;
  let events;
  do {
    events = readTelemetry(dataRoot, startedAt, endedAt).filter(row => row.at >= startedAt && row.at <= endedAt);
    if (events.filter(row => row.source === "core" && row.kind === "core-request" && row.name === `internal.${operation}`).length >= requestCount) break;
    await delay(100);
  } while (performance.now() < telemetryDeadline);
  return { report, events };
}

async function stopFixtureHost(host, closed) {
  if (host.pid && host.exitCode === null && host.signalCode === null) {
    if (process.platform === "win32") {
      try {
        // Include the utility processes owned by this exact fixture host.
        await runFile("taskkill.exe", ["/PID", String(host.pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 });
      } catch {
        if (host.exitCode === null && host.signalCode === null) host.kill();
      }
    } else {
      host.kill();
    }
  }
  await withTimeout(closed, 10_000, "BROWSER_HOST_SHUTDOWN_TIMEOUT");
}

function summarize(samples) {
  const [firstVisit, ...warm] = samples;
  warm.sort((a, b) => a - b);
  return { firstVisitMs: Number(firstVisit.toFixed(1)), warmP95Ms: Number(warm[Math.ceil(warm.length * 0.95) - 1].toFixed(1)), samples };
}

async function benchmark() {
  const build = argument("desktop-build"), output = argument("output");
  const scale = Number(argument("scale") ?? 10);
  assert.ok(build && output && [1, 10].includes(scale), "Set --desktop-build, --output and --scale=1 or 10");
  const buildRoot = path.resolve(build);
  const projectRoot = path.resolve(argument("source-root") ?? path.join(import.meta.dirname, "../.."));
  const rows = 1000 * scale;
  const taskControls = process.argv.includes("--task-controls");
  const planPicker = process.argv.includes("--plan-picker");
  const taskHistory = process.argv.includes("--task-history");
  const taskStatus = process.argv.includes("--task-status-filter");
  const planHistory = process.argv.includes("--plan-history");
  const idleCenterPoll = process.argv.includes("--idle-center-poll");
  const activeStatusPoll = process.argv.includes("--active-status-poll");
  assert.ok(!activeStatusPoll || taskControls, "--active-status-poll requires --task-controls");
  const workAudioExport = process.argv.includes("--work-audio-export");
  const seedAudio = workAudioExport || process.argv.includes("--seed-work-audio-export");
  const materialsExport = process.argv.includes("--materials-export");
  const seedMaterials = materialsExport || process.argv.includes("--seed-materials-export");
  const measureMaterialsExportBaseline = process.argv.includes("--measure-materials-export-baseline");
  const backupExport = process.argv.includes("--backup-export");
  const seedBackup = backupExport || process.argv.includes("--seed-backup-export");
  const measureBackupExportBaseline = process.argv.includes("--measure-backup-export-baseline");
  const backupRestore = process.argv.includes("--backup-restore");
  const seedRestore = backupRestore || process.argv.includes("--seed-backup-restore");
  const measureBackupRestoreBaseline = process.argv.includes("--measure-backup-restore-baseline");
  const resourceLedger = process.argv.includes("--resource-ledger");
  const coverInbox = process.argv.includes("--cover-inbox");
  const inboxReceipts = process.argv.includes("--inbox-receipts");
  const schedulerHistory = process.argv.includes("--scheduler-history");
  const schedulerDiagnosticTimeoutMs = argument("scheduler-diagnostic-timeout-ms") === undefined ? undefined
    : Number(argument("scheduler-diagnostic-timeout-ms"));
  assert.ok(schedulerDiagnosticTimeoutMs === undefined || schedulerHistory && Number.isInteger(schedulerDiagnosticTimeoutMs) &&
    schedulerDiagnosticTimeoutMs >= 1_000 && schedulerDiagnosticTimeoutMs <= 90_000,
  "--scheduler-diagnostic-timeout-ms requires --scheduler-history and a 1000-90000ms budget");
  assert.ok(!measureMaterialsExportBaseline || materialsExport, "--measure-materials-export-baseline requires --materials-export");
  assert.ok(!measureBackupExportBaseline || backupExport, "--measure-backup-export-baseline requires --backup-export");
  assert.ok(!seedBackup || !planHistory, "run backup and Plan Center media-range probes in separate fixtures");
  assert.ok(!measureBackupRestoreBaseline || backupRestore, "--measure-backup-restore-baseline requires --backup-restore");
  assert.ok(!seedRestore || !(seedAudio || seedMaterials || seedBackup || planHistory || taskControls),
    "run restore separately from export, Plan Center media-range and task controls fixtures");
  const dataRoot = createOfflineRoot({ configuredExport: seedAudio || seedMaterials || seedBackup || seedRestore });
  let artifacts, browser, host, hostClosed;
  let phase = "seed";
  try {
    const seedStarted = performance.now();
    const { controls, history, planHistoryFixture, workAudioExportFixture, materialsExportFixture, backupExportFixture,
      backupRestoreFixture, resourceLedgerFixture, coverInboxFixture, inboxReceiptsFixture, schedulerHistoryFixture } = await seedSyntheticWorkspace(path.join(buildRoot, "core.cjs"), dataRoot, projectRoot, "unique", rows,
      { taskControls, taskHistory, taskStatus, planHistory, workAudioExport: seedAudio, materialsExport: seedMaterials,
        backupExport: seedBackup, backupRestore: seedRestore, resourceLedger, coverInbox, inboxReceipts, schedulerHistory });
    const seedDurationMs = Number((performance.now() - seedStarted).toFixed(1));
    artifacts = prepareElectronApp(buildRoot, dataRoot, projectRoot);
    if (schedulerHistory) artifacts.env.RAINFALL_PERF_TRACE_COLD_TICK = "1";
    phase = "launch local Browser host";
    const startedAt = new Date().toISOString();
    host = spawn(artifacts.electronExecutable,
      [buildRoot, "--rainfall-browser", "--rainfall-browser-no-open", "--rainfall-browser-fresh", "--rainfall-data-root", dataRoot],
      { cwd: buildRoot, env: artifacts.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const indexMigrationWarnings = schedulerHistory ? captureIndexMigrationWarnings(host.stderr) : [];
    hostClosed = new Promise(resolve => host.once("close", resolve));
    host.on("error", () => host.stdout?.destroy());
    host.stderr.resume();
    const url = await readLaunchUrl(host);
    host.stdout.resume();
    phase = "load local Browser page";
    browser = await launchHeadlessChromium(chromium, { timeout: 30_000 });
    const context = await browser.newContext({ serviceWorkers: "block" });
    let blockedRemoteRequests = 0;
    await context.route("**/*", route => {
      const requested = new URL(route.request().url());
      if (requested.origin === url.origin) return route.continue();
      if (requested.protocol === "http:" || requested.protocol === "https:") blockedRemoteRequests++;
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    if (schedulerHistory) {
      phase = "measure Core scheduler history ticks";
      const gate = await measureSchedulerHistory({ dataRoot, startedAt, readTelemetry, expectedRows: rows,
        sampleTimeoutMs: schedulerDiagnosticTimeoutMs });
      const report = { schema: "rainfall.scheduler-history-performance.v1", host: "browser-http",
        runtime: { headlessChromium: true, authenticatedLocalHttp: true, coreUtilityProcess: true, offlineAcceptance: true },
        ...gate, fixture: { scale, seedDurationMs, expected: gate.fixture, actual: schedulerHistoryFixture,
          productionPlanOwnership: "managedByPlanCenter", productionPlansEnabled: false },
        indexMigrationWarnings };
      fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      if (!report.passed) process.exitCode = 1;
      return;
    }
    phase = "read cold publication history";
    const publicationHistoryColdBrowserMs = await page.evaluate(async ({ expectedTotal, expectedPageSize }) => {
      const started = performance.now();
      const result = await window.rainfall.call("publish.history", { page: 1, fresh: true });
      if (!result?.ok || result.value?.total !== expectedTotal || result.value?.rows?.length !== expectedPageSize)
        throw Error("BROWSER_PERF_PUBLICATION_HISTORY_COLD_FIXTURE_INVALID");
      return performance.now() - started;
    }, { expectedTotal: rows * 3, expectedPageSize: pageSize });
    let workAudioExportProbe, materialsExportProbe, backupExportProbe, backupRestoreProbe;
    phase = "read seeded resource balances";
    const resourceLedgerProbe = resourceLedgerFixture && await exerciseResourceLedger(page, resourceLedgerFixture);
    phase = "read dashboards during cover discovery";
    const coverInboxProbe = coverInboxFixture && await exerciseCoverInbox(page, coverInboxFixture, (...times) => readTelemetry(dataRoot, ...times));
    phase = "read dashboards during inbox receipt verification";
    const inboxReceiptsProbe = inboxReceiptsFixture && await exerciseInboxReceiptHistory(page, inboxReceiptsFixture, (...times) => readTelemetry(dataRoot, ...times));
    if (workAudioExport) {
      phase = "exercise authenticated audio export";
      const networkBefore = blockedRemoteRequests;
      const { report, events } = await exerciseFileBridge(page, url.origin, dataRoot, "workAudio", workAudioExportFixture.selection, 2,
        invoke => exerciseWorkAudioExport(workAudioExportFixture, invoke, selection => readWorkAudioExportState(page, selection)));
      workAudioExportProbe = report;
      workAudioExportProbe.blockedRendererRemoteRequests = blockedRemoteRequests - networkBefore;
      assert.equal(workAudioExportProbe.blockedRendererRemoteRequests, 0);
      recordWorkAudioExportTelemetry(workAudioExportProbe, events);
    }
    if (materialsExport) {
      phase = "exercise authenticated materials export";
      const networkBefore = blockedRemoteRequests;
      const { report, events } = await exerciseFileBridge(page, url.origin, dataRoot, "materials", { batchId: materialsExportFixture.batch.id }, 1,
        invoke => exerciseMaterialsExport(materialsExportFixture, invoke, fixture => readMaterialsExportState(page, fixture),
          () => page.evaluate(() => window.rainfall.call("snapshot.revision", {})), measureMaterialsExportBaseline));
      materialsExportProbe = report;
      materialsExportProbe.blockedRendererRemoteRequests = blockedRemoteRequests - networkBefore;
      assert.equal(materialsExportProbe.blockedRendererRemoteRequests, 0);
      recordMaterialsExportTelemetry(materialsExportProbe, events, Object.keys(materialsExportFixture.media).length, measureMaterialsExportBaseline);
    }
    if (backupExport) {
      phase = "exercise authenticated backup export";
      const networkBefore = blockedRemoteRequests;
      const { report, events } = await exerciseFileBridge(page, url.origin, dataRoot, "backup", {}, 1,
        invoke => exerciseBackupExport(backupExportFixture, invoke,
          () => page.evaluate(() => window.rainfall.call("snapshot.revision", {})), measureBackupExportBaseline));
      backupExportProbe = report;
      backupExportProbe.blockedRendererRemoteRequests = blockedRemoteRequests - networkBefore;
      assert.equal(backupExportProbe.blockedRendererRemoteRequests, 0);
      recordBackupExportTelemetry(backupExportProbe, events, backupExportFixture.media.length, measureBackupExportBaseline);
    }
    if (backupRestore) {
      phase = "exercise authenticated workspace restore";
      const networkBefore = blockedRemoteRequests;
      let switchingRequests;
      const { report, events } = await exerciseFileBridge(page, url.origin, dataRoot, "backup", undefined, 1,
        invoke => exerciseBackupRestore(backupRestoreFixture, invoke, () => {
          const revision = page.evaluate(() => window.rainfall.call("snapshot.revision", {}));
          switchingRequests = Promise.allSettled([
            page.evaluate(() => window.rainfall.call("snapshot", {})),
            page.evaluate(workId => window.rainfall.call("work.selectAudioVersion", { workId, version: "A" }), backupRestoreFixture.works[0].id),
          ]);
          return revision;
        }, ids => page.evaluate(ids => window.rainfall.call("works.readMany", { ids }), ids), measureBackupRestoreBaseline), "import",
        measureBackupRestoreBaseline ? 150_000 : undefined);
      backupRestoreProbe = report;
      const [snapshot, blocked] = await switchingRequests;
      assert.ok(snapshot.status === "fulfilled" && snapshot.value?.ok, "Browser snapshot must remain readable during restore");
      assert.ok(blocked.status === "fulfilled");
      assert.equal(blocked.value?.error?.code, "WORKSPACE_UNAVAILABLE", "Browser writes must remain blocked during restore");
      backupRestoreProbe.workspaceSnapshotReadable = true;
      backupRestoreProbe.workspaceWriteRejected = true;
      backupRestoreProbe.blockedRendererRemoteRequests = blockedRemoteRequests - networkBefore;
      assert.equal(backupRestoreProbe.blockedRendererRemoteRequests, 0);
      recordBackupRestoreTelemetry(backupRestoreProbe, events, backupRestoreFixture.media.length, measureBackupRestoreBaseline);
    }
    const probes = [
      { name: "plans", title: "计划中心", selector: "tr[id^='plan-']", firstTitle: "合成计划 0000", method: "planCenter.dashboard", samples: [] },
      { name: "tasks", title: "任务中心", selector: ".publication-task-row", firstTitle: "合成任务 0000", method: "publicationTasks.page", samples: [] },
    ];
    let taskProgressMs;
    const deadline = performance.now() + journeyTimeoutMs;
    function boundNextOperation() {
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw Error("BROWSER_HTTP_JOURNEY_TIMEOUT");
      page.setDefaultTimeout(Math.min(20_000, remaining));
    }
    for (let i = 0; i <= warmSamples; i++) {
      for (const probe of probes) {
        boundNextOperation();
        phase = `render ${probe.name} (visit ${i + 1})`;
        // Cached revisits may render before a refresh or without a new HTTP request.
        const [journey, response] = await Promise.all([
          transition(page, probe.title, probe.selector, pageSize, false),
          i === 0 ? waitForRpc(page, url.origin, probe.method) : null,
        ]);
        if (response) await verifyResponse(response);
        const firstRow = page.locator(probe.selector).first();
        await firstRow.getByText(probe.firstTitle, { exact: true }).waitFor({ state: "visible" });
        probe.samples.push(journey.totalMs);
      }
      if (i === 0) {
        boundNextOperation();
        phase = "expand the first task";
        const response = waitForRpc(page, url.origin, "publicationTasks.progress");
        const name = page.locator(".publication-task-name").first();
        const started = performance.now();
        const cardReady = name.evaluate(button => button.click()).then(() =>
          page.locator(".publication-task-expanded .publication-plan-card").getByText("合成计划 0000", { exact: true }).waitFor({ state: "visible" }))
          .then(() => performance.now() - started);
        const [duration, progressResponse] = await Promise.all([cardReady, response]);
        await verifyResponse(progressResponse);
        taskProgressMs = Number(duration.toFixed(1));
        await name.evaluate(button => button.click());
      }
    }
    const idleCenterPollProbe = [];
    if (idleCenterPoll) {
      for (const probe of probes) {
        phase = `observe idle ${probe.name} Browser RPCs`;
        await transition(page, probe.title, probe.selector, pageSize, false);
        for (let attempt = 0; attempt < 2; attempt++) {
          const before = await page.evaluate(async () => {
            const result = await window.rainfall.call("snapshot.revision", {});
            if (!result.ok) throw Error("IDLE_REVISION_READ_FAILED");
            return result.value;
          });
          const methods = [];
          const observe = request => {
            if (request.url() !== url.origin + "/rpc") return;
            const input = request.postDataJSON();
            if (input?.channel === "rainfall:call") methods.push(input.args?.[0]);
          };
          page.on("request", observe);
          try { await delay(5_200); }
          finally { page.off("request", observe); }
          const after = await page.evaluate(async () => {
            const result = await window.rainfall.call("snapshot.revision", {});
            if (!result.ok) throw Error("IDLE_REVISION_READ_FAILED");
            return result.value;
          });
          const measured = { center: probe.name, revisionStable: before === after,
            revisionProbes: methods.filter(method => method === "snapshot.revision").length,
            fullPageReads: methods.filter(method => method === probe.method).length };
          if (measured.revisionStable || attempt === 1) { idleCenterPollProbe.push(measured); break; }
        }
      }
    }
    let pickerProbe;
    if (planPicker) {
      phase = "exercise the task editor plan picker";
      boundNextOperation();
      let unboundedReads = 0;
      const observeRequest = request => {
        if (request.url() !== url.origin + "/rpc") return;
        const input = request.postDataJSON();
        if (input?.channel === "rainfall:call" && input.args?.[0] === "publicationTasks.plans") unboundedReads++;
      };
      page.on("request", observeRequest);
      try {
        pickerProbe = await exercisePublicationPlanPicker(page, rows, async method => {
          const response = await waitForRpc(page, url.origin, method);
          assert.equal(response.status(), 200);
          const payload = await response.json();
          assert.equal(payload.ok, true);
          return payload.value;
        });
        assert.equal(unboundedReads, 0, "task picker requested the full plan catalog");
      } finally {
        page.off("request", observeRequest);
      }
    }
    let taskHistoryProbe;
    if (history) {
      phase = "exercise paginated task execution history";
      boundNextOperation();
      let unboundedReads = 0;
      const observeRequest = request => {
        if (request.url() !== url.origin + "/rpc") return;
        const input = request.postDataJSON();
        if (input?.channel === "rainfall:call" && input.args?.[0] === "publicationTasks.history") unboundedReads++;
      };
      page.on("request", observeRequest);
      try {
        taskHistoryProbe = await exercisePublicationTaskHistory(page, history, async method => {
          const response = await waitForRpc(page, url.origin, method);
          assert.equal(response.status(), 200);
          const payload = await response.json();
          assert.equal(payload.ok, true);
          return payload.value;
        });
        taskHistoryProbe.unboundedReads = unboundedReads;
        if (unboundedReads) taskHistoryProbe.failures.push({ name: "taskHistory.httpBoundedReads", unboundedReads });
      } finally {
        page.off("request", observeRequest);
      }
    }
    const exerciseStatus = () => exercisePublicationTaskStatus(page, rows, async ({ status, page: pageNumber, pageSize }) => {
      const response = await waitForRpc(page, url.origin, "publicationTasks.page", input =>
        input?.status === status && input.page === pageNumber && input.pageSize === pageSize);
      assert.equal(response.status(), 200);
      const payload = await response.json();
      assert.equal(payload.ok, true);
      return payload.value;
    });
    phase = "exercise task status filtering";
    boundNextOperation();
    const taskStatusProbe = taskStatus ? await exerciseStatus() : null;
    phase = "start and stop concurrent synthetic tasks";
    boundNextOperation();
    const controlProbe = taskControls ? await exercisePublicationTaskControls(page, controls, async method => {
      const response = await waitForRpc(page, url.origin, method);
      assert.equal(response.status(), 200);
      return response.json();
    }, taskStatusProbe ? async () => {
      phase = "exercise task status filtering while tasks run";
      boundNextOperation();
      taskStatusProbe.whileRunning = await exerciseStatus();
      phase = "stop concurrent synthetic tasks";
    } : undefined) : null;
    let activeStatusPollProbe;
    if (activeStatusPoll) {
      phase = "observe externally changed task status";
      await transition(page, "任务中心", probes[1].selector, pageSize, false);
      const controlled = controls[0];
      const row = page.locator(".publication-task-row").filter({
        has: page.getByRole("button", { name: controlled.title, exact: true }),
      });
      await row.getByRole("button", { name: "立即执行", exact: true }).waitFor({ state: "visible" });
      await waitForRpc(page, url.origin, "snapshot.revision");
      const startResult = await page.evaluate(id => window.rainfall.call("publicationTasks.start", {
        id, expectedRevision: 1, requestId: crypto.randomUUID(),
      }), controlled.id);
      assert.equal(startResult.ok, true, "external task start was rejected");
      let startedAt = performance.now();
      await row.getByRole("button", { name: "停止", exact: true }).waitFor({ state: "visible", timeout: 3_000 });
      const startVisibleMs = Number((performance.now() - startedAt).toFixed(1));
      const stopResult = await page.evaluate(id => window.rainfall.call("publicationTasks.stop", { id }), controlled.id);
      assert.equal(stopResult.ok, true, "external task stop was rejected");
      startedAt = performance.now();
      await row.getByRole("button", { name: "立即执行", exact: true }).waitFor({ state: "visible", timeout: 3_000 });
      const stopVisibleMs = Number((performance.now() - startedAt).toFixed(1));
      activeStatusPollProbe = { startVisibleMs, stopVisibleMs, budgetMs: 2_000 };
    }
    let planHistoryProbe, mediaRangeProbe;
    if (planHistory) {
      phase = "exercise authenticated media ranges";
      boundNextOperation();
      const mediaKey = url.hash.slice(1).split(".")[1];
      assert.ok(/^[a-f0-9]{64}$/u.test(mediaKey), "invalid Browser launch media token");
      const startedAt = new Date().toISOString();
      const networkBefore = blockedRemoteRequests;
      mediaRangeProbe = await exerciseMediaRanges(planHistoryFixture.mediaRange, requests =>
        page.evaluate(fetchMediaRangeBatch, { requests: requests.map(({ id, range }) => ({ url: `/studio-media/${mediaKey}/media/asset/${id}`, range })) }));
      const endedAt = new Date().toISOString();
      const deniedKey = mediaKey.replace(/^[a-f0-9]/u, digit => digit === "0" ? "1" : "0");
      const [denied] = await page.evaluate(fetchMediaRangeBatch, { requests: [{
        url: `/studio-media/${deniedKey}/media/asset/${planHistoryFixture.mediaRange.header.id}`, range: "bytes=0-15",
      }] });
      assert.equal(denied.status, 403);
      assert.equal(denied.contentRange, null);
      assert.deepEqual(denied.body, []);
      mediaRangeProbe.transport = "authenticated-browser-http";
      mediaRangeProbe.invalidTokenStatus = denied.status;
      mediaRangeProbe.blockedRendererRemoteRequests = blockedRemoteRequests - networkBefore;
      assert.equal(mediaRangeProbe.blockedRendererRemoteRequests, 0);
      // Browser host teardown terminates the fixture process tree. Observe the writer's
      // automatic flush before teardown so a missing checksum is distinguishable from an unwritten log.
      let events;
      const telemetryDeadline = performance.now() + 4_000;
      do {
        events = mediaRangeEvents(readTelemetry(dataRoot, startedAt, endedAt), startedAt, endedAt);
        if (mediaLocateCalls(events) >= 4) break;
        await delay(100);
      } while (performance.now() < telemetryDeadline);
      recordMediaVerification(mediaRangeProbe, events, planHistoryFixture.mediaRange.bytes);

      phase = "exercise paginated plan execution history";
      boundNextOperation();
      await transition(page, "计划中心", probes[0].selector, pageSize, false);
      const unboundedMethods = [];
      const observeRequest = request => {
        if (request.url() !== url.origin + "/rpc") return;
        const input = request.postDataJSON();
        const method = input?.args?.[0];
        if (input?.channel === "rainfall:call" && ["planCenter.history", "planCenter.legacyHistory"].includes(method)) unboundedMethods.push(method);
      };
      page.on("request", observeRequest);
      try {
        const networkBefore = blockedRemoteRequests;
        planHistoryProbe = await exercisePlanHistory(page, planHistoryFixture, async (method, expected) => {
          const response = await waitForRpc(page, url.origin, method, input => {
            if (method === planRunDetailMethod) return input?.runId === expected.runId;
            if (method === planMaterialConfirmationMethod) return input?.itemId === expected.itemId;
            if (method === lyricPreviewMethod) return input?.workId === expected.workId;
            if (audioSelectionMethods.includes(method)) return Object.entries(expected).every(([key, value]) => input?.[key] === value);
            return input?.id === expected.id && input.page === expected.page;
          });
          assert.equal(response.status(), 200);
          const payload = await response.json();
          assert.equal(payload.ok, true);
          return payload.value;
        });
        const blockedDuringHistory = blockedRemoteRequests - networkBefore;
        assert.equal(blockedDuringHistory, 0);
        planHistoryProbe.confirmation.blockedRendererRemoteRequests = blockedDuringHistory;
        if (unboundedMethods.length) planHistoryProbe.failures.push({ name: "planHistory.httpBoundedReads", unboundedMethods });
      } finally {
        page.off("request", observeRequest);
      }
    }
    const timings = Object.fromEntries(probes.map(probe => [probe.name, summarize(probe.samples)]));
    const failures = Object.entries(timings).flatMap(([name, measured]) =>
      Object.entries(budgetsMs).flatMap(([metric, budget]) =>
        measured[metric] > budget ? [{ name, metric, measured: measured[metric], budget }] : []));
    if (publicationHistoryColdBrowserMs > publicationHistoryColdBudgetMs)
      failures.push({ name: "publicationHistory", metric: "coldBrowserMs", measured: publicationHistoryColdBrowserMs,
        budget: publicationHistoryColdBudgetMs });
    if (taskProgressMs > taskProgressBudgetMs) {
      failures.push({ name: "tasks", metric: "expandProgressMs", measured: taskProgressMs, budget: taskProgressBudgetMs });
    }
    if (controlProbe) failures.push(...controlProbe.failures);
    if (activeStatusPollProbe) for (const [name, durationMs] of Object.entries(activeStatusPollProbe).filter(([name]) => name.endsWith("VisibleMs")))
      if (durationMs > activeStatusPollProbe.budgetMs)
        failures.push({ name: "taskStatus", metric: name, measured: durationMs, budget: activeStatusPollProbe.budgetMs });
    for (const probe of idleCenterPollProbe) {
      if (!probe.revisionStable || probe.revisionProbes < 1 || probe.fullPageReads !== 0)
        failures.push({ name: probe.center, metric: "idleCenterPoll", measured: probe, budget: "stable revision, at least one probe, zero full page reads" });
    }
    if (pickerProbe) failures.push(...pickerProbe.failures);
    if (taskHistoryProbe) failures.push(...taskHistoryProbe.failures);
    if (mediaRangeProbe) failures.push(...mediaRangeProbe.failures);
    if (workAudioExportProbe) failures.push(...workAudioExportProbe.failures);
    if (materialsExportProbe) failures.push(...materialsExportProbe.failures);
    if (backupExportProbe) failures.push(...backupExportProbe.failures);
    if (backupRestoreProbe) failures.push(...backupRestoreProbe.failures);
    if (resourceLedgerProbe) failures.push(...resourceLedgerProbe.failures);
    if (coverInboxProbe) failures.push(...coverInboxProbe.failures);
    if (inboxReceiptsProbe) failures.push(...inboxReceiptsProbe.failures);
    if (planHistoryProbe) failures.push(...planHistoryProbe.failures);
    if (taskStatusProbe) {
      failures.push(...taskStatusProbe.failures);
      if (taskStatusProbe.whileRunning) failures.push(...taskStatusProbe.whileRunning.failures);
    }
    const report = {
      schema: "rainfall.browser-http-journey-performance.v1",
      runtime: { headlessChromium: true, authenticatedLocalHttp: true, coreUtilityProcess: true, offlineAcceptance: true },
      fixture: { scale, plans: rows, tasks: rows, publicationHistoryReceipts: rows * 3, pageSize, seedDurationMs,
        ...planHistoryFixtureCoverage(planHistoryFixture),
        ...(workAudioExportFixture ? { workAudioExportBytes: workAudioExportFixture.bytes, workAudioExportSha256: workAudioExportFixture.sha256 } : {}),
        ...materialsExportCoverage(materialsExportFixture), ...backupExportCoverage(backupExportFixture), ...backupRestoreCoverage(backupRestoreFixture) },
      verifiedReadMethods: [...probes.map(probe => probe.method), "publicationTasks.progress", "publish.history",
        ...(pickerProbe ? ["publicationTasks.plansByIds", "publicationTasks.plansPage"] : []),
        ...(taskHistoryProbe ? publicationTaskHistoryMethods : []),
        ...(planHistoryProbe ? [planHistoryMethod, planRunDetailMethod, lyricPreviewMethod] : [])],
      sampling: { warmSamples, warmRevisitsMayUseCache: true },
      timings, taskProgressMs, publicationHistoryColdBrowserMs: Number(publicationHistoryColdBrowserMs.toFixed(1)),
      budgetsMs: { ...budgetsMs, taskProgressMs: taskProgressBudgetMs, publicationHistoryColdBrowserMs: publicationHistoryColdBudgetMs },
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
      ...(idleCenterPoll ? { idleCenterPoll: idleCenterPollProbe } : {}),
      ...(activeStatusPollProbe ? { activeStatusPoll: activeStatusPollProbe } : {}),
      failures, passed: failures.length === 0,
    };
    phase = "write performance report";
    fs.writeFileSync(path.resolve(output), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    // Browser/Playwright errors may include the local launch fragment. Keep it out of logs.
    const safeLaunchCodes = ["BROWSER_HOST_NO_LAUNCH_URL", "BROWSER_HOST_START_TIMEOUT"];
    const reason = safeLaunchCodes.includes(error?.message) ? error.message : error?.name ?? "Error";
    process.stderr.write(`Browser HTTP benchmark failed during ${phase} (${reason}).\n`);
    process.exitCode = 1;
  } finally {
    try {
      await browser?.close();
    } finally {
      let safeToRemoveDataRoot = false;
      try {
        if (hostClosed) await stopFixtureHost(host, hostClosed);
        safeToRemoveDataRoot = true;
      } finally {
        cleanupElectronFixture(dataRoot, artifacts, { removeDataRoot: safeToRemoveDataRoot });
        if (!safeToRemoveDataRoot) process.stderr.write(`Browser HTTP fixture data retained at ${dataRoot}.\n`);
      }
    }
  }
}

await benchmark();
