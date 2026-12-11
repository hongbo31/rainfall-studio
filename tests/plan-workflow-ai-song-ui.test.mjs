import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const miaoxiangId = "00000000-0000-4000-8000-000000000011";
const qishuiId = "00000000-0000-4000-8000-000000000012";
const styleId = "00000000-0000-4000-8000-000000000013";
const promptId = "00000000-0000-4000-8000-000000000017";
const miguId = "00000000-0000-4000-8000-000000000014";
const miguTemplateId = "00000000-0000-4000-8000-000000000015";
const coverAssetId = "00000000-0000-4000-8000-000000000016";
const fixture = build({
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
    import { QishuiStudioPlanFieldsSchema } from './src/shared/plan-center';
    import { workflowNodesCatalog } from './src/shared/platform-directory';
    const data = { mode: 'production', accounts: [
      { id: '${miaoxiangId}', name: '妙响账号', provider: 'miaoxiang' },
      { id: '${qishuiId}', name: '汽水账号', provider: 'qishui' },
      { id: '${miguId}', name: '咪咕账号', provider: 'migu' },
    ], platformWorkflow: { nodes: workflowNodesCatalog, profiles: [
      { id: '00000000-0000-4000-8000-000000000018', kind: 'text', providerId: 'deepseek',
        label: '文本 API', modelId: 'test', textPricing: {} }],
      defaults: { text: '00000000-0000-4000-8000-000000000018' } } };
    const root = createRoot(document.getElementById('root'));
    window.renderPlan = initial => root.render(<Context.Provider value={{ data, runtime: {}, call: window.fixtureCall,
      go: () => {} }}><PlanWorkflowForm key={initial?.id ?? 'new'} initial={initial} busy={false} error=""
      onClose={() => {}} onSave={plan => { window.savedPlan = plan; }} /></Context.Provider>);
    window.validatePlanFields = fields => QishuiStudioPlanFieldsSchema.safeParse(fields).success;
    window.planFieldIssues = fields => QishuiStudioPlanFieldsSchema.safeParse(fields).error?.issues;
  ` }, bundle: true, write: false,
});

const legacyPlan = {
  id: "00000000-0000-4000-8000-000000000021", title: "妙响计划", artistId: "", count: 1, enabled: false,
  workflow: { accountId: miaoxiangId, platform: "qishui", mode: "musician", inspiration: "", maxRewrites: 0,
    graph: { nodes: ["music:qishui_studio"], edges: [] },
    qishuiStudio: { creationMode: "inspiration", inspiration: "旧灵感", style: "", lyrics: "",
      titleA: "甲曲", titleB: "乙曲", exportMode: "mixing-mastering", masteringStyle: "standard",
      publication: { platform: "qishui", accountId: qishuiId, styleTemplateId: styleId } } },
  outputs: { lyrics: false, cover: false, music: true }, music: { route: "manual", consent: false },
};

async function setup(t, initial = legacyPlan) {
  const { outputFiles } = await fixture;
  const browser = await launchHeadlessChromium(chromium);
  const pageErrors = [];
  t.after(async () => { await browser.close(); assert.deepEqual(pageErrors, []); });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.exposeFunction("fixtureCall", async (method, input) => {
    if (method === "qishui.studio.styles.list") return [{ id: styleId, isDefault: false, name: "国风",
      settings: { accountId: qishuiId, songType: "vocal", voice: "female", region: "global",
        artistLink: "none", promptTemplateId: promptId } }];
    if (method === "migu.templates.list") return [{ id: miguTemplateId, accountId: miguId, name: "静态封面模板",
      instrumental: true, gender: "female", language: "中文", genres: ["国风"], aName: "甲", bName: "乙",
      generateCover: false, coverAssetId, promptTemplateId: null }];
    if (method === "promptLibrary.list") return [];
    if (method === "promptLibrary.get") return { id: promptId, name: "作词提示词", content: "写出两首歌" };
    return [];
  });
  const origin = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(origin);
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.evaluate(value => window.renderPlan(value), initial);
  await expect(page.getByLabel("妙响写歌模式")).toBeVisible();
  return page;
}

test("旧妙响计划默认经典创作，切换 AI 写歌后保存可解析配置", async t => {
  const page = await setup(t);
  const mode = page.getByLabel("妙响写歌模式");
  await expect(mode).toHaveValue("classic");
  await expect(page.getByRole("combobox", { name: "创作模式", exact: true })).toBeVisible();
  await mode.selectOption("ai");
  await expect(page.getByRole("combobox", { name: "创作模式", exact: true })).toHaveCount(0);
  await page.getByLabel("妙响 AI 模型类别").selectOption("music");
  await page.getByLabel("妙响 AI 具体模型").selectOption("Sway v5.5");
  await page.getByLabel("妙响 AI 灵感创作").fill("请写一首国风女声歌曲");
  await page.locator("summary").filter({ hasText: "从素材库增加" }).click();
  await page.getByRole("checkbox", { name: "参考图", exact: true }).check();
  await page.getByLabel("参考图地址 1").fill("C:/assets/photo.png");
  await page.getByRole("checkbox", { name: "音频", exact: true }).check();
  await page.getByLabel("音频地址").fill("C:/assets/song.mp3");
  await page.getByLabel("音频选择范围").selectOption("highlight3");
  await page.getByRole("checkbox", { name: "角色", exact: true }).check();
  await page.getByLabel("角色地址 1").fill("C:/assets/singer.png");
  await page.getByLabel("角色名称 1").fill("歌者");
  await expect(page.getByRole("button", { name: "保存计划" })).toBeEnabled();
  await page.getByRole("button", { name: "保存计划" }).click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.workflow.qishuiStudio.writingMode, "ai");
  assert.deepEqual(saved.workflow.qishuiStudio.aiSong, { modelCategory: "music", model: "Sway v5.5",
    inspiration: "请写一首国风女声歌曲", materials: {
      referenceImages: ["C:/assets/photo.png"], audio: { path: "C:/assets/song.mp3", range: "highlight3" },
      characters: [{ path: "C:/assets/singer.png", name: "歌者" }], scenes: [],
    } });
  assert.deepEqual(await page.evaluate(fields => window.planFieldIssues(fields), saved.workflow.qishuiStudio), undefined);
});

test("妙响计划 AI 素材条目限制参考图 30、角色 20、场景 30", async t => {
  const page = await setup(t);
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await page.locator("summary").filter({ hasText: "从素材库增加" }).click();
  for (const [label, addLabel, max] of [["参考图", "添加参考图", 30], ["角色", "添加角色", 20], ["场景", "添加场景", 30]]) {
    await page.getByRole("checkbox", { name: label, exact: true }).check();
    const add = page.getByRole("button", { name: addLabel });
    for (let count = 1; count < max; count++) await add.click();
    await expect(add).toBeDisabled();
  }
});

test("妙响计划选择静态封面模板时不要求图像 API 凭据", async t => {
  const initial = { ...legacyPlan, workflow: { ...legacyPlan.workflow,
    qishuiStudio: { ...legacyPlan.workflow.qishuiStudio,
      publication: { platform: "migu", accountId: miguId, templateId: miguTemplateId } } } };
  const page = await setup(t, initial);
  await expect(page.getByLabel("妙响封面图像服务")).toHaveCount(0);
  await expect(page.getByText("使用发布模板中的封面")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存计划" })).toBeEnabled();
  await page.getByRole("button", { name: "保存计划" }).click();
  assert.equal((await page.evaluate(() => window.savedPlan)).workflow.qishuiStudio.coverImage, undefined);
});

test("AI 写歌有上游作词节点时跳过经典映射并保留流程图", async t => {
  const initial = { ...legacyPlan, workflow: { ...legacyPlan.workflow,
    graph: { nodes: ["lyrics", "music:qishui_studio"], edges: [{ from: "lyrics", to: "music:qishui_studio" }] } },
    outputs: { lyrics: true, cover: false, music: true } };
  const page = await setup(t, initial);
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await expect(page.getByText("有上游作词节点时，其结果会追加到灵感。")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "风格描述", exact: true })).toHaveCount(0);
  await page.getByLabel("妙响 AI 灵感创作").fill("请写一首安静的歌");
  await expect(page.getByRole("button", { name: "保存计划" })).toBeEnabled();
  await page.getByRole("button", { name: "保存计划" }).click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.workflow.qishuiStudio.inputs, undefined);
  assert.deepEqual(saved.workflow.graph, initial.workflow.graph);
  assert.equal(saved.outputs.lyrics, true);
});

test("妙响 AI 节点在窄窗口中可滚动配置且不产生横向溢出", async t => {
  const page = await setup(t);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await page.locator("summary").filter({ hasText: "从素材库增加" }).click();
  await page.getByRole("checkbox", { name: "角色", exact: true }).check();
  const dialog = page.getByRole("dialog", { name: "编辑计划" });
  assert.ok(await dialog.evaluate(element => element.scrollWidth - element.clientWidth <= 1));
  await expect(page.getByRole("button", { name: "保存计划" })).toBeVisible();
});
