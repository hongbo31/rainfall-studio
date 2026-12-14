import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: [
      "import React from 'react';",
      "import { createRoot } from 'react-dom/client';",
      "import './src/renderer/ui-system.css';",
      "import './src/renderer/plan-center.css';",
      "import './src/renderer/loading-indicator.css';",
      "import './src/renderer/themes.css';",
      "import { Context } from './src/renderer/context';",
      "import PlanCenter from './src/renderer/pages/PlanCenter';",
      "import PublishCenter from './src/renderer/pages/PublishCenter';",
      "const context = { data: { mode: 'production', artists: [] }, runtime: {}, call: window.fixtureCall, notify() {} };",
      "const Center = window.fixtureCenter === 'plan' ? PlanCenter : PublishCenter;",
      "createRoot(document.body).render(<Context.Provider value={context}><Center /></Context.Provider>);",
    ].join("\n"),
  },
  bundle: true,
  outdir: "fixture",
  write: false,
});
const script = outputFiles.find(file => file.path.endsWith(".js")).text;
const styles = outputFiles.find(file => file.path.endsWith(".css")).text;

const createdAt = "2026-12-05T00:00:00Z";
const authorization = { text: false, music: false };
const plans = [
  { id: "plan-idle", title: "空闲计划", revision: 1, createdAt, authorization },
  { id: "plan-active", title: "执行中的计划", revision: 1, createdAt, authorization },
];
function task(id, title, planId) {
  return {
    id, title, enabled: true, revision: 1, execution: { kind: "manual" },
    steps: [{ kind: "plans", planIds: [planId] }],
  };
}
const planRows = [
  { plan: plans[0], deleteBlocked: false, stopsOnDelete: false },
  { plan: plans[1], active: { id: "plan-run", state: "running", createdAt, stopRequested: false }, deleteBlocked: true, stopsOnDelete: true },
];
const taskRows = [
  { task: task("task-idle", "已完成任务", plans[0].id), run: { id: "completed", state: "completed", detail: "发布计划全部完成" } },
  { task: task("task-active", "等待计划中的任务", plans[1].id), run: { id: "waiting", state: "waiting", detail: "正在等待关联计划执行完成" } },
];

let browser;
before(async () => { browser = await launchHeadlessChromium(chromium); });
after(async () => { await browser?.close(); });

async function openCenter(t, center, width = 1440, readPlan) {
  const page = await browser.newPage({ viewport: { width, height: 950 } });
  t.after(() => page.close());
  await page.route("**/*", route => route.abort());
  await page.exposeFunction("fixtureCall", async method => {
    if (method === "publicationTasks.page") return { tasks: taskRows, plans, page: 1, pageSize: 50, total: taskRows.length };
    if (method === "planCenter.listPreferences") return { platform: null, pageSize: 50 };
    if (method === "planCenter.dashboard") return { rows: planRows, page: 1, pageSize: 50, total: planRows.length };
    if (method === "planCenter.read" && readPlan) return readPlan();
    throw Error("Unexpected fixture method " + method);
  });
  await page.evaluate(value => { window.fixtureCenter = value; }, center);
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => document.fonts.ready);
  const groups = page.locator(center === "plan" ? ".plan-row-actions" : ".publication-task-row-actions .publication-task-actions");
  await expect(groups).toHaveCount(2);
  await expect(groups.first().getByRole("button").first()).toHaveText(center === "plan" ? "立刻执行" : "立即执行");
  await expect(groups.last().getByRole("button").first()).toHaveText("停止");
  return groups;
}

function measure(groups) {
  return groups.evaluateAll(groups => groups.map(group => {
    const buttons = Array.from(group.querySelectorAll("button"), button => button.getBoundingClientRect());
    return buttons.map(({ x, y, width }) => ({
      x: Math.round(x), width: Math.round(width), lineOffset: Math.round(y - buttons[0].y),
    }));
  }));
}

async function assertAligned(groups, count) {
  const [first, second] = await measure(groups);
  assert.equal(first.length, count);
  assert.equal(second.length, count);
  assert.deepEqual(second.map(button => button.x), first.map(button => button.x),
    "Each button must start in the same horizontal position as the button in the same slot on the first row");
  assert.deepEqual(second, first, "Button widths and wrapping must stay consistent across rows");
  for (let i = 1; i < first.length; i++) {
    const previous = first[i - 1];
    if (first[i].lineOffset === previous.lineOffset) assert.ok(first[i].x > previous.x + previous.width);
  }
  return first;
}

test("Task Center aligns action slots in the desktop table", async t => {
  const groups = await openCenter(t, "task");
  await assertAligned(groups, 5);
});

test("Task Center wraps both action rows in the same positions in a narrow container", async t => {
  const groups = await openCenter(t, "task", 285);
  assert.equal(await groups.first().evaluate(group => getComputedStyle(group.closest("tr")).display), "grid");
  const slots = await assertAligned(groups, 5);
  assert.ok(slots.at(-1).lineOffset > 0, "The narrow fixture must exercise wrapping");
});

test("Plan Center aligns action slots in the desktop table", async t => {
  const groups = await openCenter(t, "plan");
  await assertAligned(groups, 4);
});

test("Plan Center keeps edit and following actions in place while loading the plan", async t => {
  const read = Promise.withResolvers();
  const groups = await openCenter(t, "plan", 1440, async () => {
    await read.promise;
    throw Error("Fixture plan opening finished");
  });
  try {
    const [first] = await measure(groups);
    await groups.first().getByRole("button", { name: "编辑", exact: true }).click();
    const loading = groups.first().getByRole("button", { name: "正在读取…", exact: true });
    await expect(loading).toHaveAttribute("aria-busy", "true");
    const [pending] = await measure(groups);
    assert.deepEqual(pending, first, "The loading state must use the same edit slot");
  } finally {
    read.resolve();
  }
});
