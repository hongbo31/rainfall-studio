import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const origin = "http://127.0.0.1/";
const fixture = build({ absWorkingDir: project, stdin: { resolveDir: project, loader: "tsx", contents: `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { Context } from './src/renderer/context';
  import PublishCenter from './src/renderer/pages/PublishCenter';
  import './src/renderer/ui-system.css';
  import './src/renderer/themes.css';
  import './src/renderer/plan-center.css';

  const migu = { id: 'migu', revision: 1, title: '咪咕发布计划', publishes: true, miguDirectory: true };
  const fanqie = { id: 'fanqie', revision: 1, title: '番茄发布计划', publishes: true };
  const plans = [migu, fanqie];
  const task = (id, title, ids) => ({ id, title, revision: 1, enabled: true, consent: true,
    execution: { kind: 'manual' }, steps: [{ kind: 'plans', planIds: ids }] });
  const miguTask = task('migu-task', '咪咕任务记录', [migu.id]);
  const mixedTask = { ...task('mixed-task', '混合任务记录', [migu.id, fanqie.id]), prepareContract: false };
  const tasks = [{ task: miguTask }, { task: mixedTask }];
  const pastRun = task => ({ id: task.id + '-run', taskId: task.id, requestId: task.id + '-request',
    source: 'manual', state: 'completed', detail: '已完成', startedAt: '2026-12-03T07:00:00Z', updatedAt: '2026-12-03T07:00:01Z',
    snapshot: { ...task, prepareContract: false }, prepareContract: false,
    plans: plans.filter(plan => task.steps[0].planIds.includes(plan.id)), linked: [], logs: [] });
  window.savedTasks = [];
  async function call(method, input) {
    switch (method) {
      case 'publicationTasks.page': return { tasks, plans, page: 1, pageSize: 50, total: tasks.length };
      case 'publicationTasks.plans': return plans;
      case 'publicationTasks.plansByIds': return plans.filter(plan => input.ids.includes(plan.id));
      case 'publicationTasks.plansPage': return { plans, page: 1, pageSize: 50, total: plans.length };
      case 'publicationTasks.history': return [pastRun(tasks.find(row => row.task.id === input.id).task)];
      case 'publicationTasks.historyPage': return { runs: [pastRun(tasks.find(row => row.task.id === input.id).task)], page: 1, pageSize: 20, total: 1 };
      case 'publicationTasks.timelinePage': return { logs: [], page: 1, pageSize: 100, total: 0 };
      case 'publicationTasks.save': window.savedTasks.push(input.task); return {};
      default: throw Error('UNEXPECTED_METHOD ' + method);
    }
  }
  createRoot(document.getElementById('root')).render(<Context.Provider value={{ data: { mode: 'production' }, call, go: () => {} }}>
    <PublishCenter />
  </Context.Provider>);
` }, bundle: true, write: false, outdir: "build" });

test("new and edited tasks use their plans' contract settings while old runs retain their recorded choice", async t => {
  const bundle = await fixture;
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1060, height: 850 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><div id="root"></div>' }) : route.abort());
  await page.goto(origin);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });

  const newTask = page.getByRole("button", { name: /新建任务/ });
  const editor = page.getByRole("dialog", { name: "新建任务" });
  const contractChoice = editor.getByRole("combobox", { name: "是否签署合同", exact: true });
  const consent = editor.getByRole("checkbox", { name: /同意按顺序/ });
  const save = editor.getByRole("button", { name: "保存任务" });
  const startDraft = async (title, planTitles) => {
    await newTask.click();
    await editor.getByRole("textbox", { name: "任务名称" }).fill(title);
    await editor.getByRole("button", { name: "选择关联计划" }).click();
    const picker = page.getByRole("dialog", { name: "选择关联计划" });
    for (const title of planTitles) await picker.getByRole("checkbox", { name: title, exact: true }).check();
    await picker.getByRole("button", { name: "确认关联" }).click();
    await expect(editor.getByRole("list", { name: "计划执行顺序" }).getByRole("listitem")).toHaveText(planTitles);
  };

  await startDraft("咪咕定时任务", ["咪咕发布计划"]);
  await editor.getByRole("combobox", { name: "执行方式" }).selectOption("scheduled");
  await expect(contractChoice).toHaveCount(0);
  await consent.check();
  await save.click();
  await expect(editor).toHaveCount(0);
  const [miguTask] = await page.evaluate(() => window.savedTasks);
  assert.equal(miguTask.execution.kind, "scheduled");
  assert.equal(Object.hasOwn(miguTask, "prepareContract"), false);

  await startDraft("混合发布任务", ["咪咕发布计划", "番茄发布计划"]);
  await expect(contractChoice).toHaveCount(0);
  await consent.check();
  await save.click();
  await expect(editor).toHaveCount(0);
  const [, mixedTask] = await page.evaluate(() => window.savedTasks);
  assert.equal(Object.hasOwn(mixedTask, "prepareContract"), false);

  await page.getByRole("row", { name: /混合任务记录/ }).getByRole("button", { name: "编辑", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑任务" });
  await expect(edit.getByRole("combobox", { name: "是否签署合同", exact: true })).toHaveCount(0);
  await edit.getByRole("button", { name: "保存任务" }).click();
  await expect(edit).toHaveCount(0);
  const edited = await page.evaluate(() => window.savedTasks[2]);
  assert.equal(edited.id, "mixed-task");
  assert.equal(Object.hasOwn(edited, "prepareContract"), false);

  const history = page.getByRole("dialog", { name: "执行记录" });
  for (const [name, visible] of [["咪咕任务记录", false], ["混合任务记录", true]]) {
    await page.getByRole("row", { name: new RegExp(name) }).getByRole("button", { name: "记录", exact: true }).click();
    await expect(history.locator("details[open]")).toBeVisible();
    await expect(history.getByText(/历史签约配置/)).toHaveCount(visible ? 1 : 0);
    if (visible) await expect(history.getByText("历史签约配置 · 否", { exact: true })).toBeVisible();
    await history.getByRole("button", { name: "关闭", exact: true }).click();
  }
});
