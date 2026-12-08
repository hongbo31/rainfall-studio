import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { build as viteBuild } from "vite";
import { launchHeadlessChromium } from "../lib/headless-chromium.mjs";

const schema = "rainfall.renderer-journey-performance.v2";
const reportSamples = 30;
const scale = Number(process.argv.find(item => item.startsWith("--scale="))?.slice("--scale=".length) ?? "1");
if (scale !== 1 && scale !== 10) throw Error("RENDERER_JOURNEY_SCALE_INVALID");
const syntheticRows = 1_000 * scale;
const visiblePageSize = 50;
const absoluteBudgetsMs = Object.freeze({
  initialOverview: 1_000,
  planCenterColdMs: 1_000,
  taskCenterColdMs: 1_000,
  planCenterReadyP95: 1_000,
  taskCenterReadyP95: 1_000,
  planSearchP95: 750,
  taskSearchP95: 750,
});

function argument(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv
    .find((item) => item.startsWith(prefix))
    ?.slice(prefix.length);
  return value ? path.resolve(value) : fallback;
}

function percentile95(samples) {
  if (!samples.length) throw Error("RENDERER_JOURNEY_SAMPLES_MISSING");
  const sorted = [...samples].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1] * 10) / 10;
}

function mimeType(filename) {
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
    }[path.extname(filename).toLowerCase()] ?? "application/octet-stream"
  );
}

async function serveRenderer(root) {
  const absoluteRoot = path.resolve(root);
  if (!fs.existsSync(path.join(absoluteRoot, "index.html")))
    throw Error(`RENDERER_INDEX_MISSING:${absoluteRoot}`);
  const server = http.createServer((request, response) => {
    const requested = decodeURIComponent(
      new URL(request.url ?? "/", "http://localhost").pathname,
    );
    const relative =
      requested === "/" ? "index.html" : requested.replace(/^\/+/, "");
    const filename = path.resolve(absoluteRoot, relative);
    if (
      filename !== absoluteRoot &&
      !filename.startsWith(absoluteRoot + path.sep)
    ) {
      response.writeHead(403).end();
      return;
    }
    if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type": mimeType(filename),
      "cache-control": "no-store",
    });
    fs.createReadStream(filename).pipe(response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

function fakeBridgeScript() {
  return `(() => {
    const rowCount = ${syntheticRows};
    const fixtureTime = '2026-12-01T00:00:00.000Z';
    const plans = Array.from({ length: rowCount }, (_, index) => {
      const ordinal = String(index).padStart(4, '0');
      return { id: 'fixture-plan-' + ordinal, title: '合成计划 ' + ordinal, revision: 1,
        createdAt: fixtureTime, enabled: false, count: 1,
        schedule: { kind: 'daily', localTime: '06:00' }, outputs: { lyrics: true, cover: false, music: false },
        authorization: { text: false, music: false, publish: false }, publishTargets: [], needsConfiguration: [],
        text: {}, music: {}, material: { source: 'manual', channel: '', identity: '' } };
    });
    const plansById = new Map(plans.map(plan => [plan.id, plan]));
    const planRows = plans.map(plan => ({ plan }));
    const tasks = plans.map((plan, index) => ({ task: {
      id: 'fixture-task-' + String(index).padStart(4, '0'), title: '合成任务 ' + String(index).padStart(4, '0'),
      revision: 1, enabled: true, cursor: '', consent: true, execution: { kind: 'manual' },
      steps: [{ kind: 'plans', planIds: [plan.id] }],
    } }));
    const taskSearchText = new Map(tasks.map(row => [row.task.id,
      [row.task.title, ...row.task.steps[0].planIds.map(id => plansById.get(id)?.title ?? '')]
        .join(' ').toLowerCase(),
    ]));
    const snapshot = { mode: 'production', revisionToken: 'performance-fixture-v1', revision: 1,
      resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
      accounts: [], artists: [], accountLocalArtists: [], works: [], series: [], exceptions: [],
      publishSelection: { workIds: [], targets: [], accountOverrides: {} } };
    window.__rainfallFixtureCalls = [];
    window.__rainfallPlanDetailCalls = [];
    window.__rainfallCapturePlanDetailCalls = false;
    window.__rainfallTaskExpansionCalls = [];
    window.__rainfallCaptureTaskExpansionCalls = false;
    window.__rainfallFixtureTelemetry = [];
    window.rainfall = {
      call: async (method, input = {}) => {
        window.__rainfallFixtureCalls.push(method);
        if (window.__rainfallCapturePlanDetailCalls)
          window.__rainfallPlanDetailCalls.push(method);
        if (window.__rainfallCaptureTaskExpansionCalls)
          window.__rainfallTaskExpansionCalls.push({ method, input });
        let value = {};
        if (method === 'runtime') value = { offlineAcceptance: true };
        else if (method === 'snapshot' || method === 'snapshot.workspace') value = snapshot;
        else if (method === 'snapshot.revision') value = snapshot.revisionToken;
        else if (method === 'works.summary') value = { total: 100000, audioA: 0, recent: [] };
        else if (method === 'exceptions.summary') value = { total: 0, recent: [] };
        else if (method === 'series.list' || method === 'works.readMany') value = [];
        else if (method === 'planCenter.dashboard') {
          const query = String(input.query ?? '').trim().toLocaleLowerCase();
          const matching = planRows.filter(row => row.plan.title.toLocaleLowerCase().includes(query));
          const pageSize = 50;
          const total = matching.length;
          const pageCount = Math.max(1, Math.ceil(total / pageSize));
          const page = Math.min(Math.max(1, input.page ?? 1), pageCount);
          value = { rows: matching.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total };
        }
        else if (method === 'planCenter.read') value = plans.find(plan => plan.id === input.id) ?? {};
        else if (method === 'publicationTasks.page') {
          const query = String(input.query ?? '').trim().toLowerCase();
          const matching = tasks.filter(row => !input.status || input.status === 'pending')
            .filter(row => !query || taskSearchText.get(row.task.id)?.includes(query));
          const pageSize = input.pageSize ?? 50;
          const pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
          const page = Math.min(input.page ?? 1, pageCount);
          const rows = matching.slice((page - 1) * pageSize, page * pageSize);
          const linked = new Set(rows.flatMap(row => row.task.steps[0].planIds));
          value = { tasks: rows, plans: [...linked].flatMap(id => {
            const plan = plansById.get(id);
            return plan ? [{ id: plan.id, revision: plan.revision, title: plan.title }] : [];
          }), total: matching.length, page, pageSize };
        }
        else if (method === 'publicationTasks.plans') value = plans.map(({ id, revision, title }) => ({ id, revision, title }));
        else if (method === 'publicationTasks.plansByIds') value = input.ids.flatMap(id => {
          const plan = plansById.get(id);
          return plan ? [{ id: plan.id, revision: plan.revision, title: plan.title }] : [];
        });
        else if (method === 'publicationTasks.plansPage') {
          const query = String(input.query ?? '').trim().toLowerCase();
          const matching = query ? plans.filter(plan => [plan.id, plan.title].some(text => text.toLowerCase().includes(query))) : plans;
          const pageSize = input.pageSize ?? 50;
          const page = Math.min(input.page ?? 1, Math.max(1, Math.ceil(matching.length / pageSize)));
          value = { plans: matching.slice((page - 1) * pageSize, page * pageSize)
            .map(({ id, revision, title }) => ({ id, revision, title })), page, pageSize, total: matching.length };
        }
        else if (method === 'publicationTasks.progress') value = [];
        else if (method === 'planCenter.history') value = { runs: [], legacyHistory: {} };
        else if (method === 'planCenter.historyPage') value = { runs: [], page: 1, pageSize: 20, total: 0, hasLegacyHistory: false };
        return { ok: true, value };
      },
      performance: { recordTelemetry: async ({ events }) => { window.__rainfallFixtureTelemetry.push(...events); } },
      pickImport: async () => ({ ok: true, value: null }),
      exportFile: async () => ({ ok: true, value: null }),
      setMode: async () => ({ ok: true, value: null }),
      openOfficial: async () => ({ ok: true, value: null }),
      remoteAssist: async () => ({ ok: true, value: { devices: [] } }),
    };
  })();`;
}

async function measureTransition(page, target, rowSelector, expectedRows) {
  const startedAt = performance.now();
  await page.getByRole("button", { name: target, exact: true }).click();
  await page
    .getByRole("heading", { name: target, exact: true })
    .waitFor({ state: "visible" });
  await page.waitForFunction(
    ({ selector, counts }) =>
      counts.includes(document.querySelectorAll(selector).length),
    {
      selector: rowSelector,
      counts: Array.isArray(expectedRows) ? expectedRows : [expectedRows],
    },
  );
  const visibleRows = await page.locator(rowSelector).count();
  return { durationMs: performance.now() - startedAt, visibleRows };
}

async function measureSearch(page, inputName, rowSelector, query, expectedIdentity) {
  const field = page.getByRole("searchbox", { name: inputName });
  const startedAt = performance.now();
  await field.fill(query);
  await page.waitForFunction(
    ({ selector, identity }) => {
      const rows = [...document.querySelectorAll(selector)];
      if (rows.length !== 1) return false;
      const row = rows[0];
      return row.id === identity || row.querySelector(".publication-task-name")?.textContent?.trim() === identity;
    },
    { selector: rowSelector, identity: expectedIdentity },
  );
  const durationMs = performance.now() - startedAt;
  return durationMs;
}

async function resetSearch(page, inputName, rowSelector, expectedRows) {
  await page.getByRole("searchbox", { name: inputName }).fill("");
  await page.waitForFunction(
    ({ selector, count }) => document.querySelectorAll(selector).length === count,
    { selector: rowSelector, count: expectedRows },
  );
}

async function measurePlanDetailReadIsolation(page, rowSelector) {
  const row = page.locator(rowSelector).first();
  await page.evaluate(() => {
    window.__rainfallPlanDetailCalls.length = 0;
    window.__rainfallCapturePlanDetailCalls = true;
  });
  const startedAt = performance.now();
  await row.getByRole("button", { name: "详情", exact: true }).click();
  await page.getByRole("heading", { name: "计划详情", exact: true }).waitFor({ state: "visible" });
  await page.getByText("暂无执行记录", { exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const close = [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent?.trim() === "关闭");
    return close && !close.disabled;
  });
  const calls = await page.evaluate(() => {
    window.__rainfallCapturePlanDetailCalls = false;
    return [...window.__rainfallPlanDetailCalls];
  });
  const dashboardReads = calls.filter(method => method === "planCenter.dashboard").length;
  assert.equal(dashboardReads, 0, "opening plan details must not refresh the unrelated dashboard query");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await row.waitFor({ state: "visible" });
  return { durationMs: performance.now() - startedAt, calls, dashboardReads };
}

async function measureTaskProgressReadIsolation(page, rowSelector) {
  const row = page.locator(rowSelector).first();
  await page.evaluate(() => {
    window.__rainfallTaskExpansionCalls.length = 0;
    window.__rainfallCaptureTaskExpansionCalls = true;
  });
  const startedAt = performance.now();
  await row.getByRole("button", { name: "合成任务 0000", exact: true }).click();
  await page.getByRole("heading", { name: "关联计划", exact: true }).waitFor({ state: "visible" });
  await page.waitForFunction(() => window.__rainfallTaskExpansionCalls.some(call => call.method === "publicationTasks.progress"));
  await page.locator(".publication-task-expanded .publication-task-reading").waitFor({ state: "detached" });
  assert.equal(await page.locator(".publication-task-expanded .publication-task-plan-list").count(), 1);
  const calls = await page.evaluate(() => {
    window.__rainfallCaptureTaskExpansionCalls = false;
    return [...window.__rainfallTaskExpansionCalls];
  });
  const dashboardReads = calls.filter(call => ["publicationTasks.list", "publicationTasks.page"].includes(call.method)).length;
  const progressReads = calls.filter(call => call.method === "publicationTasks.progress").length;
  assert.equal(dashboardReads, 0, "expanding a task must not reread the task dashboard with an expanded task id");
  assert.equal(progressReads, 1, "expanding a task must read only its scoped plan progress once");
  await row.getByRole("button", { name: "合成任务 0000", exact: true }).click();
  return { durationMs: performance.now() - startedAt, calls: calls.map(call => call.method), dashboardReads, progressReads };
}

async function verifyPagination(
  page,
  navigationName,
  rowSelector,
  label,
  firstRow,
  nextFirstRow,
) {
  const navigation = page.getByRole("navigation", {
    name: navigationName,
    exact: true,
  });
  if ((await navigation.count()) === 0) return false;
  assert.equal(
    await page.locator(rowSelector).count(),
    visiblePageSize,
    `${label} page size changed`,
  );
  await navigation.getByRole("button", { name: "下一页", exact: true }).click();
  await page.waitForFunction(
    ({ selector, expected }) => {
      const row = document.querySelector(selector);
      return (
        row?.getAttribute("id") === expected ||
        row?.querySelector(".publication-task-name")?.textContent === expected
      );
    },
    { selector: `${rowSelector}:first-child`, expected: nextFirstRow },
  );
  await navigation.getByRole("button", { name: "上一页", exact: true }).click();
  await page.waitForFunction(
    ({ selector, expected }) => {
      const row = document.querySelector(selector);
      return (
        row?.getAttribute("id") === expected ||
        row?.querySelector(".publication-task-name")?.textContent === expected
      );
    },
    { selector: `${rowSelector}:first-child`, expected: firstRow },
  );
  return true;
}

export async function benchmarkRendererJourney({
  rendererRoot,
  label = "candidate",
}) {
  const { server, url } = await serveRenderer(rendererRoot);
  let browser;
  try {
    browser = await launchHeadlessChromium(chromium, { timeout: 30_000 });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    page.setDefaultTimeout(15_000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript(fakeBridgeScript());

    const initialStartedAt = performance.now();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("heading", { name: "总览", exact: true })
      .waitFor({ state: "visible" });
    const initialOverview = performance.now() - initialStartedAt;

    const planSelector = "tr[id^='plan-fixture-plan-']";
    const taskSelector = ".publication-task-row";
    const visibleRows = Math.min(syntheticRows, visiblePageSize);
    const planFirst = await measureTransition(page, "计划中心", planSelector, [
      visibleRows,
      syntheticRows,
    ]);
    const planDetailRead = await measurePlanDetailReadIsolation(page, planSelector);
    const planPaginated = await verifyPagination(
      page,
      "计划列表分页",
      planSelector,
      "计划中心",
      "plan-fixture-plan-0000",
      "plan-fixture-plan-0050",
    );
    const planSearchSamples = [];
    for (let index = 0; index < reportSamples; index++) {
      const ordinal = String(syntheticRows - 1 - index).padStart(4, "0");
      planSearchSamples.push(await measureSearch(
        page, "搜索计划名称", planSelector, `合成计划 ${ordinal}`, `plan-fixture-plan-${ordinal}`,
      ));
    }
    await resetSearch(page, "搜索计划名称", planSelector, visibleRows);
    const taskFirst = await measureTransition(page, "任务中心", taskSelector, [
      visibleRows,
      syntheticRows,
    ]);
    const taskProgressRead = await measureTaskProgressReadIsolation(page, taskSelector);
    const taskPaginated = await verifyPagination(
      page,
      "任务列表分页",
      taskSelector,
      "任务中心",
      "合成任务 0000",
      "合成任务 0050",
    );
    const taskSearchSamples = [];
    for (let index = 0; index < reportSamples; index++) {
      const ordinal = String(syntheticRows - 1 - index).padStart(4, "0");
      taskSearchSamples.push(await measureSearch(
        page, "查询任务", taskSelector, `合成任务 ${ordinal}`, `合成任务 ${ordinal}`,
      ));
    }
    await resetSearch(page, "查询任务", taskSelector, visibleRows);

    const planSamples = [],
      taskSamples = [];
    for (let index = 0; index < reportSamples; index++) {
      taskSamples.push(
        (
          await measureTransition(
            page,
            "任务中心",
            taskSelector,
            taskFirst.visibleRows,
          )
        ).durationMs,
      );
      planSamples.push(
        (
          await measureTransition(
            page,
            "计划中心",
            planSelector,
            planFirst.visibleRows,
          )
        ).durationMs,
      );
    }
    assert.deepEqual(
      pageErrors,
      [],
      `Renderer page errors: ${pageErrors.join(" | ")}`,
    );
    if (label !== "baseline" && (!planPaginated || !taskPaginated))
      throw Error("RENDERER_LARGE_LIST_PAGINATION_MISSING");
    const metrics = {
      initialOverview: Math.round(initialOverview * 10) / 10,
      planCenterColdMs: Math.round(planFirst.durationMs * 10) / 10,
      taskCenterColdMs: Math.round(taskFirst.durationMs * 10) / 10,
      planCenterReadyP95: percentile95(planSamples),
      taskCenterReadyP95: percentile95(taskSamples),
      planSearchP95: percentile95(planSearchSamples),
      taskSearchP95: percentile95(taskSearchSamples),
      planDetailUnrelatedDashboardReads: planDetailRead.dashboardReads,
      taskProgressUnrelatedDashboardReads: taskProgressRead.dashboardReads,
    };
    const failures = Object.entries(absoluteBudgetsMs)
      .filter(([name, budget]) => metrics[name] > budget)
      .map(([name, budget]) => ({
        name,
        actualMs: metrics[name],
        budgetMs: budget,
      }));
    return {
      schema,
      label,
      rendererRoot: path.resolve(rendererRoot),
      fixture: {
        scale,
        plans: syntheticRows,
        tasks: syntheticRows,
        pageSize: visiblePageSize,
        searchSamples: reportSamples,
        realDatabase: false,
        network: false,
      },
      samples: {
        planCenterReadyMs: planSamples.map(
          (value) => Math.round(value * 10) / 10,
        ),
        taskCenterReadyMs: taskSamples.map(
          (value) => Math.round(value * 10) / 10,
        ),
        planSearchMs: planSearchSamples.map(value => Math.round(value * 10) / 10),
        taskSearchMs: taskSearchSamples.map(value => Math.round(value * 10) / 10),
      },
      metrics,
      operationChecks: {
        openPlanDetailCalls: planDetailRead.calls,
        openPlanDetailDashboardReads: planDetailRead.dashboardReads,
        openPlanDetailReadyMs: Math.round(planDetailRead.durationMs * 10) / 10,
        expandTaskCalls: taskProgressRead.calls,
        expandTaskDashboardReads: taskProgressRead.dashboardReads,
        expandTaskScopedProgressReads: taskProgressRead.progressReads,
        expandTaskReadyMs: Math.round(taskProgressRead.durationMs * 10) / 10,
      },
      absoluteBudgetsMs,
      failures,
      passed: failures.length === 0,
    };
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

export async function buildRendererForJourney(sourceRoot, outputRoot) {
  const candidateRoot = path.resolve(import.meta.dirname, "../..");
  const candidatePackage = JSON.parse(
    fs.readFileSync(path.join(candidateRoot, "package.json"), "utf8"),
  );
  const packageNames = Object.keys({
    ...candidatePackage.dependencies,
    ...candidatePackage.devDependencies,
  }).filter((name) => name !== "vite");
  const aliases = packageNames.map((name) => ({
    find: new RegExp(`^${name}(?=/|$)`),
    replacement: path.join(candidateRoot, "node_modules", name),
  }));
  await viteBuild({
    root: path.join(path.resolve(sourceRoot), "src", "renderer"),
    base: "./",
    configFile: false,
    resolve: { alias: aliases },
    logLevel: "silent",
    build: {
      outDir: path.resolve(outputRoot),
      emptyOutDir: true,
      reportCompressedSize: false,
    },
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const sourceRoot = argument("source-root", process.cwd());
    const rendererOutput = argument("build-renderer", undefined);
    if (rendererOutput)
      await buildRendererForJourney(sourceRoot, rendererOutput);
    const rendererRoot = argument("renderer-root", rendererOutput);
    const output = argument("output", undefined);
    if (!rendererRoot || !output)
      throw Error(
        "USAGE: benchmark-renderer-journey.mjs --renderer-root=<ui-dir> --output=<report.json> [--label=baseline|candidate] [--source-root=<repo> --build-renderer=<output-dir>]",
      );
    const report = await benchmarkRendererJourney({
      rendererRoot,
      label:
        process.argv.find((item) => item.startsWith("--label="))?.slice(8) ??
        "candidate",
    });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.passed && report.label !== "baseline") process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : "RENDERER_JOURNEY_FAILED"}\n`,
    );
    process.exitCode = 2;
  }
}
