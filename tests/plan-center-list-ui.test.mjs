import test from "node:test";
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

function fixturePlans(platform, prefix, count) {
  return Array.from({ length: count }, (_, index) => {
    const title = prefix + (index + 1);
    return {
      plan: { id: title, title, createdAt: "2026-12-04T00:00:00Z", workflow: { platform } },
      deleteBlocked: false,
      stopsOnDelete: false,
    };
  });
}

test("Plan Center filters by platform and name, pages results and restores the saved choices", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlanCenter from './src/renderer/pages/PlanCenter';
      import './src/renderer/ui-system.css';
      import './src/renderer/plan-center.css';
      import './src/renderer/themes.css';

      const data = {
        mode: 'simulation',
        artists: [],
        platformWorkflow: { nodes: [
          { id: 'lyrics', label: 'AI作词', kind: 'lyrics', available: true },
          { id: 'creation', label: '创作中心', kind: 'creation', available: true },
          { id: 'publish:migu', label: '咪咕音乐', kind: 'publish', available: true },
          { id: 'publish:fanqie', label: '番茄音乐', kind: 'publish', available: true },
        ] },
      };
      const context = { data, runtime: {}, call: window.planCenterFixtureCall, notify: () => {} };
      const root = createRoot(document.body);
      window.showFixturePlanCenter = show => root.render(
        show ? <Context.Provider value={context}><PlanCenter /></Context.Provider> : null,
      );
      window.showFixturePlanCenter(true);
    ` },
    bundle: true, write: false, outfile: "plan-list.js",
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());

  const rows = [
    ...fixturePlans("migu", "秋风咪咕", 55),
    ...fixturePlans("fanqie", "夜雨番茄", 12),
    ...fixturePlans("fanqie", "秋风番茄", 4),
  ];
  rows[0].plan.workflow.graph = {
    nodes: ["publish:migu", "lyrics", "creation"],
    edges: [{ from: "creation", to: "publish:migu" }, { from: "lyrics", to: "creation" }],
  };
  rows[55].plan.workflow.graph = { nodes: ["publish:fanqie"], edges: [] };
  rows[0].latest = { id: "latest-run", state: "failed", source: "manual", createdAt: "2026-12-05T17:23:00Z" };
  rows[0].active = { id: "older-run", state: "waiting", source: "manual", createdAt: "2026-12-05T15:00:00Z" };
  const requests = [];
  let preferences = { platform: null, pageSize: 50 };
  let revision = "fixture-revision-1";
  let holdNextSave;
  async function call(method, input = {}) {
    requests.push({ method, input });
    if (method === "snapshot.revision") return revision;
    if (method === "planCenter.saveListPreferences") {
      const hold = holdNextSave;
      holdNextSave = undefined;
      if (hold) await hold;
      preferences = { ...preferences, ...input };
      return preferences;
    }
    if (method === "planCenter.dashboard") {
      assert.equal(input.useSavedPreferences, true);
      const effective = { ...preferences, ...input.preferences };
      const { pageSize, platform } = effective;
      const { query } = input;
      const matches = rows.filter(({ plan }) =>
        (!platform || plan.workflow.platform === platform) && plan.title.includes(query));
      const page = Math.min(input.page, Math.max(1, Math.ceil(matches.length / pageSize)));
      const offset = (page - 1) * pageSize;
      return { rows: matches.slice(offset, offset + pageSize), total: matches.length, page, pageSize,
        preferences: effective, revisionToken: revision };
    }
    throw Error("UNEXPECTED_METHOD:" + method);
  }
  async function openPlanCenter() {
    const page = await browser.newPage();
    page.setDefaultTimeout(2_000);
    await page.route("**/*", route => route.abort());
    await page.exposeFunction("planCenterFixtureCall", call);
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
    return {
      page,
      platform: page.getByRole("combobox", { name: "发布平台", exact: true }),
      size: page.getByRole("combobox", { name: "每页条数", exact: true }),
      names: page.getByRole("table", { name: "计划列表" }).getByRole("rowheader"),
      pager: page.getByRole("navigation", { name: "计划列表分页" }),
      search: page.getByRole("searchbox", { name: "搜索计划名称" }),
    };
  }
  const latestDashboard = () => requests.findLast(request => request.method === "planCenter.dashboard")?.input;
  const view = await openPlanCenter();
  await expect(view.names).toHaveCount(50);
  assert.deepEqual(requests.map(request => request.method), ["planCenter.dashboard"]);
  assert.ok(!requests.some(request => request.method === "planCenter.listPreferences"));
  await expect.poll(() => requests.some(request => request.method === "snapshot.revision")).toBe(true);
  assert.equal(requests.filter(request => request.method === "planCenter.dashboard").length, 1);
  revision = "fixture-revision-2";
  await expect.poll(() => requests.filter(request => request.method === "planCenter.dashboard").length).toBe(2);
  const table = view.page.getByRole("table", { name: "计划列表" });
  await expect(table.getByRole("columnheader")).toHaveText(["名称", "画布流程", "创建时间", "最新执行时间", "执行结果", "操作"]);
  const recent = table.getByRole("row").filter({ has: view.page.getByRole("rowheader", { name: "秋风咪咕1", exact: true }) });
  await expect(recent.getByRole("cell").first()).toHaveText("AI作词 → 创作中心 → 咪咕音乐");
  await expect(recent.locator('time[datetime="2026-12-05T17:23:00Z"]')).toHaveText("2026/12/06 01:23");
  const notRun = table.getByRole("row").filter({ has: view.page.getByRole("rowheader", { name: "秋风咪咕2", exact: true }) });
  await expect(notRun.getByRole("cell").first()).toHaveText("无画布");
  await expect(notRun.getByRole("cell").nth(2)).toHaveText("—");

  const toolbar = view.page.getByRole("search", { name: "查询计划" });
  await expect(toolbar).toBeVisible();
  const desktopSearch = await view.search.boundingBox();
  const desktopPlatform = await view.platform.boundingBox();
  assert.equal(desktopSearch.y, desktopPlatform.y);
  assert.equal(desktopSearch.height, desktopPlatform.height);
  await view.page.setViewportSize({ width: 390, height: 640 });
  const [narrowSearch, narrowPlatform, narrowToolbar] = await Promise.all([
    view.search.boundingBox(), view.platform.boundingBox(), toolbar.boundingBox(),
  ]);
  assert.ok(narrowSearch.y < narrowPlatform.y);
  assert.ok(narrowPlatform.x + narrowPlatform.width <= narrowToolbar.x + narrowToolbar.width);
  const narrowActions = await recent.getByRole("button").evaluateAll(buttons =>
    buttons.map(button => button.getBoundingClientRect().y));
  assert.equal(new Set(narrowActions).size, 1, "the scrollable table keeps row actions on one line");
  await toolbar.getByRole("button", { name: "运行与停止" }).focus();
  await expect(toolbar.getByRole("tooltip")).toBeVisible();
  await view.page.keyboard.press("Escape");
  await expect(toolbar.getByRole("tooltip")).toBeHidden();
  await view.page.setViewportSize({ width: 1280, height: 720 });
  await expect(view.platform.locator("option:checked")).toHaveText("全部平台", { timeout: 2_000 });
  await expect(view.platform.getByRole("option")).toHaveText(["全部平台", "咪咕音乐", "番茄音乐"]);
  await expect(view.size).toHaveValue("50");
  await expect(view.size.getByRole("option")).toHaveCount(4);
  for (const size of ["10", "50", "100", "500"]) {
    await expect(view.size.locator(`option[value="${size}"]`)).toHaveCount(1);
  }
  await expect.poll(latestDashboard).toEqual({ page: 1, query: "", useSavedPreferences: true });

  await view.size.selectOption("10");
  await expect(view.names).toHaveCount(10);
  const next = view.pager.getByRole("button", { name: "下一页", exact: true });
  const previous = view.pager.getByRole("button", { name: "上一页", exact: true });
  await next.click();
  await expect(view.names.first()).toHaveText("秋风咪咕11");
  await previous.click();
  await expect(view.names.first()).toHaveText("秋风咪咕1");
  await next.click();
  await expect(view.names.first()).toHaveText("秋风咪咕11");

  await view.platform.selectOption("fanqie");
  await expect(view.names.first()).toHaveText("夜雨番茄1");
  const single = table.getByRole("row").filter({ has: view.page.getByRole("rowheader", { name: "夜雨番茄1", exact: true }) });
  await expect(single.getByRole("cell").first()).toHaveText("番茄音乐");
  await expect.poll(latestDashboard).toEqual({ page: 1, query: "", useSavedPreferences: true, preferences: { platform: "fanqie", pageSize: 10 } });
  await next.click();
  await expect(view.names.first()).toHaveText("夜雨番茄11");
  await view.search.fill("秋风");
  await expect(view.names).toHaveText(["秋风番茄1", "秋风番茄2", "秋风番茄3", "秋风番茄4"]);
  await expect.poll(latestDashboard).toEqual({ page: 1, query: "秋风", useSavedPreferences: true, preferences: { platform: "fanqie", pageSize: 10 } });

  await view.search.fill("");
  await next.click();
  await expect(view.names.first()).toHaveText("夜雨番茄11");
  await view.size.selectOption("100");
  await expect(view.names).toHaveCount(16);
  await expect.poll(latestDashboard).toEqual({ page: 1, query: "", useSavedPreferences: true, preferences: { platform: "fanqie", pageSize: 100 } });
  await expect.poll(() => preferences).toEqual({ platform: "fanqie", pageSize: 100 });
  await view.page.close();

  const initialReads = requests.length;
  const reopened = await openPlanCenter();
  await expect(reopened.names.first()).toHaveText("夜雨番茄1");
  await expect(reopened.names).toHaveCount(16);
  await expect(reopened.platform).toHaveValue("fanqie");
  await expect(reopened.size).toHaveValue("100");
  const firstReopenedDashboard = requests.slice(initialReads).find(request => request.method === "planCenter.dashboard");
  expect(firstReopenedDashboard?.input).toEqual({ page: 1, query: "", useSavedPreferences: true });

  await reopened.platform.selectOption({ label: "全部平台" });
  await expect(reopened.names).toHaveCount(rows.length);
  await expect.poll(latestDashboard).toEqual({ page: 1, query: "", useSavedPreferences: true, preferences: { platform: null } });
  await expect.poll(() => preferences).toEqual({ platform: null, pageSize: 100 });

  let resumeSave;
  holdNextSave = new Promise(resolve => { resumeSave = resolve; });
  let resumedReads;
  try {
    await reopened.platform.selectOption("migu");
    await reopened.size.selectOption("500");
    await expect(reopened.names).toHaveCount(55);
    await expect.poll(latestDashboard).toEqual({ page: 1, query: "", useSavedPreferences: true, preferences: { platform: "migu", pageSize: 500 } });
    expect(preferences).toEqual({ platform: null, pageSize: 100 });

    await reopened.page.evaluate(() => window.showFixturePlanCenter(false));
    await expect(reopened.platform).toHaveCount(0);
    resumedReads = requests.length;
    await reopened.page.evaluate(() => window.showFixturePlanCenter(true));
    await expect(reopened.platform).toBeDisabled();
  } finally {
    resumeSave();
  }
  await expect(reopened.platform).toHaveValue("migu");
  await expect(reopened.size).toHaveValue("500");
  await expect(reopened.names).toHaveCount(55);
  const firstResumedDashboard = requests.slice(resumedReads).find(request => request.method === "planCenter.dashboard");
  expect(firstResumedDashboard?.input).toEqual({ page: 1, query: "", useSavedPreferences: true });
});
