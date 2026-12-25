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
const secondPublicationId = "00000000-0000-4000-8000-000000000054";
const secondDefaultId = "00000000-0000-4000-8000-000000000055";
const secondStyleId = "00000000-0000-4000-8000-000000000056";
const promptId = "00000000-0000-4000-8000-000000000017";
const miguId = "00000000-0000-4000-8000-000000000014";
const miguTemplateId = "00000000-0000-4000-8000-000000000015";
const writerId = "00000000-0000-4000-8000-000000000033";
const coverAssetId = "00000000-0000-4000-8000-000000000016";
const fixture = build({
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
    import { QishuiStudioPlanFieldsSchema } from './src/shared/plan-center';
    import { resolveQishuiAiSongInputs } from './src/shared/plan-workflow-fields';
    import { workflowNodesCatalog } from './src/shared/platform-directory';
    const data = { mode: 'production', accounts: [
      { id: '${writerId}', name: '测试天音', provider: 'netease_tianyin' },
      { id: '${miaoxiangId}', name: '妙响账号', provider: 'miaoxiang' },
      { id: '${qishuiId}', name: '汽水账号', provider: 'qishui' },
      { id: '${secondPublicationId}', name: '备用发布账号', provider: 'qishui' },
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
    window.resolveAiInspiration = (fields, outputs) => resolveQishuiAiSongInputs({
      outputs, customInspiration: fields.aiSong.inspiration, sources: fields.aiInputs,
    }).inspiration;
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
const linkedPlan = { ...legacyPlan, workflow: { ...legacyPlan.workflow,
  graph: { nodes: ["lyrics", "music:qishui_studio"], edges: [{ from: "lyrics", to: "music:qishui_studio" }] } },
  outputs: { lyrics: true, cover: false, music: true } };

async function setup(t, initial = legacyPlan, songType = "vocal", lyricStyleId) {
  const { outputFiles } = await fixture;
  const browser = await launchHeadlessChromium(chromium);
  const pageErrors = [];
  t.after(async () => { await browser.close(); assert.deepEqual(pageErrors, []); });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.exposeFunction("fixtureCall", async (method, input) => {
    if (method === "qishui.studio.styles.list") {
      const settings = { accountId: qishuiId, songType, voice: "female", region: "global",
        artistLink: "none", promptTemplateId: lyricStyleId ? null : promptId, lyricStyleId };
      if (input.accountId === secondPublicationId) {
        const accountSettings = { ...settings, accountId: secondPublicationId };
        return [
          { id: secondDefaultId, isDefault: true, name: "备用账号默认", settings: {
            ...accountSettings, lyricStyleId: null, promptTemplateId: promptId, songType: "instrumental" } },
          { id: secondStyleId, isDefault: false, name: "备用账号风格", settings: {
            ...accountSettings, lyricStyleId: "国风古风·通用", promptTemplateId: null } },
        ];
      }
      return [{ id: styleId, isDefault: false, name: "国风", settings },
        ...(lyricStyleId ? [{ id: "00000000-0000-4000-8000-000000000091", isDefault: false, name: "备用模板",
          settings: { ...settings, lyricStyleId: "国风古风·通用" } }] : [])];
    }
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

test("切换发布账号和风格模板后，AI作词、网易天音、妙响保存再打开仍用同一模板", async t => {
  const nodes = ["lyrics", "tianyin_lyrics", "music:qishui_studio"];
  const first = "粤语流行·46-60岁", second = "国风古风·通用";
  const plan = { ...linkedPlan, workflow: { ...linkedPlan.workflow,
    graph: { nodes, edges: nodes.slice(1).map((to, i) => ({ from: nodes[i], to })) },
    tianyinLyrics: { accountId: writerId, writer: "云疏月", prompt: "任务文案",
      promptSource: { kind: "style", description: false, analysis: true } },
    lyricStyleFields: ["description"],
    qishuiStudio: { ...linkedPlan.workflow.qishuiStudio, writingMode: "ai", styleFields: ["description", "analysis"],
      aiSong: { modelCategory: "auto", inspiration: "手填灵感", materials: { referenceImages: [], characters: [], scenes: [] } },
      aiInputs: { titleA: "title", titleB: "alternateTitle", inspiration: ["style"] } } } };
  const page = await setup(t, plan, "vocal", first);
  const header = page.locator(".plan-workflow-basics");
  const account = header.getByLabel("妙响发布账号");
  const template = header.getByRole("combobox", { name: /风格模板/ });
  const node = page.locator(".plan-workflow-node-settings");
  const save = page.getByRole("button", { name: "保存计划", exact: true });
  const configure = label => page.getByRole("button", { name: "配置" + label, exact: true }).click();
  const selected = async (context, expected) => {
    const checks = context.getByRole("checkbox");
    await expect(checks).toHaveCount(2);
    await expect.poll(() => checks.evaluateAll(rows => rows.map(row => row.checked))).toEqual(expected);
  };
  async function verify(category) {
    await configure("AI作词");
    const group = node.getByRole("group", { name: "风格模板参考" });
    if (category) {
      await expect(group).toContainText(category);
      await selected(group, [true, false]);
    } else {
      await expect(group).toHaveCount(0);
      await expect(node).toContainText("作词提示词");
    }
    await configure("网易天音");
    const source = node.getByLabel("作词文案来源");
    await expect(source).toHaveValue(category ? "style" : "engine");
    if (category) {
      await expect(node.getByLabel("风格模板", { exact: true })).toHaveValue(category);
      await selected(node.getByRole("group", { name: "作词参考" }), [false, true]);
      await expect(node.getByLabel("作词文案", { exact: true })).toHaveValue("任务文案");
    } else {
      await expect(node.getByRole("group", { name: "作词参考" })).toHaveCount(0);
      await expect(node).toContainText("作词提示词");
    }
    await configure("妙响 · 生成歌曲");
    await expect(node.getByLabel("妙响 AI 灵感创作")).toHaveValue("手填灵感");
    if (category) {
      await expect(group).toContainText(category);
      await selected(group, [true, true]);
    } else await expect(group).toHaveCount(0);
    await expect(node.getByLabel("妙响生成账号")).toHaveValue(miaoxiangId);
    await expect(save).toBeEnabled();
  }
  await verify(first);
  await account.selectOption(secondPublicationId);
  await expect(template).toHaveValue(secondDefaultId);
  await expect(template.locator("option")).toHaveText(["选择风格模板", "备用账号默认", "备用账号风格"]);
  await expect(header.getByText(first)).toHaveCount(0);
  await expect(page.getByText("纯音乐", { exact: true }).first()).toBeVisible();
  await verify(null);
  await template.selectOption(secondStyleId);
  await verify(second);
  await save.click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.workflow.accountId, miaoxiangId);
  assert.equal(saved.workflow.tianyinLyrics.accountId, writerId);
  assert.deepEqual(saved.workflow.qishuiStudio.publication,
    { platform: "qishui", accountId: secondPublicationId, styleTemplateId: secondStyleId });
  assert.equal(saved.workflow.qishuiStudio.styleTemplateId, secondStyleId);
  assert.equal(saved.workflow.qishuiStudio.promptTemplateId, undefined);
  assert.deepEqual(saved.workflow.lyricStyleFields, ["description"]);
  assert.deepEqual(saved.workflow.tianyinLyrics.promptSource, plan.workflow.tianyinLyrics.promptSource);
  assert.deepEqual(saved.workflow.qishuiStudio.styleFields, ["description", "analysis"]);
  await page.evaluate(plan => { window.savedPlan = null; window.renderPlan({ ...plan, id: "reopened" }); }, saved);
  await expect(account).toHaveValue(secondPublicationId);
  await expect(template).toHaveValue(secondStyleId);
  await verify(second);
  await save.click();
  assert.deepEqual(await page.evaluate(() => window.savedPlan.workflow), saved.workflow);
});

test("自定义引擎直接使用提示词正文，无需手填风格描述或歌词分析", async t => {
  const nodes = ["lyrics", "tianyin_lyrics", "music:qishui_studio"];
  const page = await setup(t, { ...linkedPlan, workflow: { ...linkedPlan.workflow,
    graph: { nodes, edges: nodes.slice(1).map((to, i) => ({ from: nodes[i], to })) },
    tianyinLyrics: { accountId: writerId, writer: "云疏月", prompt: "测试", promptSource: { kind: "custom" } } } });
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await page.getByRole("button", { name: "配置网易天音", exact: true }).click();
  await expect(page.getByLabel("作词文案来源").locator("option[value=style]")).toHaveCount(0);
  await page.getByRole("button", { name: "配置AI作词", exact: true }).click();
  await page.getByRole("combobox", { name: "模式", exact: true }).selectOption("title");
  const save = page.getByRole("button", { name: "保存计划" });
  await expect(page.getByText("使用提示词引擎正文")).toBeVisible();
  await expect(page.getByLabel("风格描述", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("歌词分析", { exact: true })).toHaveCount(0);
  await save.click();
  const saved = await page.evaluate(() => window.savedPlan.workflow);
  assert.deepEqual(saved.titleOnly, { source: "style" });
  assert.equal(saved.lyricStyleFields, undefined);
});

test("网易天音旧引擎配置识别风格模板，默认勾选两份参考文件，可只保存歌词分析", async t => {
  const category = "粤语流行·46-60岁";
  const nodes = ["tianyin_lyrics", "music:qishui_studio"];
  const plan = { ...linkedPlan, workflow: { ...linkedPlan.workflow,
    graph: { nodes, edges: [{ from: nodes[0], to: nodes[1] }] },
    tianyinLyrics: { accountId: writerId, writer: "云疏月", prompt: "", promptSource: { kind: "engine" } } } };
  const page = await setup(t, plan, "vocal", category);
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await page.getByRole("button", { name: "配置网易天音", exact: true }).click();
  await expect(page.getByLabel("作词文案来源")).toHaveValue("style");
  await expect(page.getByLabel("风格模板", { exact: true })).toHaveValue(category);
  const pair = page.getByRole("group", { name: "作词参考" });
  await expect(pair.getByLabel("风格描述")).toBeChecked();
  await expect(pair.getByLabel("歌词分析")).toBeChecked();
  await pair.getByLabel("风格描述").uncheck();
  await page.getByRole("button", { name: "保存计划" }).click();
  const saved = await page.evaluate(() => window.savedPlan.workflow.tianyinLyrics);
  assert.deepEqual(saved.promptSource, { kind: "style", description: false, analysis: true });
});

test("网易天音风格模板和 AI 作词只生成歌名支持保存与切换上游", async t => {
  const category = "粤语流行·46-60岁";
  const nodes = ["lyrics", "tianyin_lyrics", "music:qishui_studio"];
  const plan = { ...linkedPlan, workflow: { ...linkedPlan.workflow,
    graph: { nodes, edges: nodes.slice(1).map((to, i) => ({ from: nodes[i], to })) },
    tianyinLyrics: { accountId: writerId, writer: "云疏月", prompt: "",
      promptSource: { kind: "upstream", field: "lyrics" } } } };
  const page = await setup(t, plan, "vocal", category);
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await page.getByRole("button", { name: "配置网易天音", exact: true }).click();
  const templateSelect = page.locator(".plan-workflow-basics").getByRole("combobox", { name: /风格模板/ });
  await expect(templateSelect).toHaveValue(styleId);
  const source = page.getByLabel("作词文案来源");
  await source.selectOption("style");
  await templateSelect.selectOption({ label: "备用模板" });
  await expect(page.getByLabel("风格模板", { exact: true })).toHaveValue("国风古风·通用");
  await templateSelect.selectOption(styleId);
  await expect(page.getByLabel("风格模板", { exact: true })).toHaveValue(category);
  await expect(page.getByRole("checkbox", { name: "风格描述" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "歌词分析" })).toBeChecked();
  await page.getByRole("checkbox", { name: "歌词分析" }).uncheck();
  await page.getByLabel("作词文案", { exact: true }).fill("文案测试标记");
  await page.getByRole("button", { name: "配置AI作词", exact: true }).click();
  const mode = page.getByRole("combobox", { name: "模式", exact: true });
  await mode.selectOption("inspiration");
  await page.getByLabel("创作灵感").fill("模式测试");
  await mode.selectOption("musician");
  await mode.selectOption("title");
  const naming = page.getByLabel("歌名来源");
  await naming.selectOption("upstream");
  await expect(naming).toHaveValue("upstream");
  await page.getByRole("button", { name: "保存计划" }).click();
  const upstream = await page.evaluate(() => window.savedPlan.workflow);
  assert.deepEqual(upstream.titleOnly, { source: "upstream" });
  assert.deepEqual(upstream.graph.edges, [{ from: "tianyin_lyrics", to: "lyrics" }, { from: "lyrics", to: nodes[2] }]);
  await expect(page.getByRole("group", { name: "风格模板参考" })).toHaveCount(0);
  await naming.selectOption("style");
  await expect(naming).toHaveValue("style");
  const group = page.getByRole("group", { name: "风格模板参考" });
  await expect(group).toContainText(category);
  await templateSelect.selectOption({ label: "备用模板" });
  await expect(group).toContainText("国风古风·通用");
  await templateSelect.selectOption(styleId);
  await expect(group.getByLabel("风格描述")).toBeChecked();
  await expect(group.getByLabel("歌词分析")).toBeChecked();
  await group.getByLabel("风格描述").uncheck();
  await group.getByLabel("歌词分析").uncheck();
  await expect(page.getByRole("button", { name: "保存计划" })).toBeDisabled();
  await group.getByLabel("歌词分析").check();
  await page.getByRole("button", { name: "保存计划" }).click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(saved.workflow.titleOnly, { source: "style" });
  assert.deepEqual(saved.workflow.lyricStyleFields, ["analysis"]);
  assert.equal(saved.workflow.qishuiStudio.publication.styleTemplateId, styleId);
  assert.deepEqual(saved.workflow.tianyinLyrics.promptSource, { kind: "style", description: true, analysis: false });
  assert.equal(saved.workflow.tianyinLyrics.prompt, "文案测试标记");
  assert.deepEqual(saved.workflow.graph.edges, plan.workflow.graph.edges);
  await page.evaluate(plan => window.renderPlan({ ...plan, id: "restored" }), saved);
  await page.getByRole("button", { name: "配置AI作词", exact: true }).click();
  await expect(mode).toHaveValue("title");
  await expect(group.getByLabel("风格描述")).not.toBeChecked();
  await expect(group.getByLabel("歌词分析")).toBeChecked();
  await page.getByRole("button", { name: "配置网易天音", exact: true }).click();
  await expect(source).toHaveValue("style");
  await expect(page.getByRole("checkbox", { name: "歌词分析" })).not.toBeChecked();
});

test("妙响 AI 灵感创作仅在风格模板下显示参考字段，可单独保存并回显", async t => {
  const page = await setup(t, legacyPlan, "vocal", "粤语流行·46-60岁");
  const group = page.getByRole("group", { name: "风格模板参考" });
  await expect(group).toHaveCount(0);
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await expect(group).toContainText("粤语流行·46-60岁");
  const save = page.getByRole("button", { name: "保存计划" });
  await expect(save).toBeDisabled();
  await group.getByLabel("风格描述").check();
  await group.getByLabel("歌词分析").check();
  await save.click();
  const plan = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(plan.workflow.qishuiStudio.styleFields, ["description", "analysis"]);
  assert.equal(plan.workflow.qishuiStudio.aiSong.inspiration, "");
  assert.equal(await page.evaluate(draft => window.planFieldIssues(draft), plan.workflow.qishuiStudio), undefined);
  await page.evaluate(plan => window.renderPlan({ ...plan, id: "restored" }), plan);
  await expect(group.getByLabel("风格描述")).toBeChecked();
  await expect(group.getByLabel("歌词分析")).toBeChecked();
  await group.getByLabel("风格描述").uncheck();
  await save.click();
  assert.deepEqual(await page.evaluate(() => window.savedPlan.workflow.qishuiStudio.styleFields), ["analysis"]);
});

test("旧妙响计划默认经典创作，切换 AI 写歌后保存可解析配置", async t => {
  const page = await setup(t);
  const mode = page.getByLabel("妙响写歌模式");
  await expect(mode).toHaveValue("classic");
  await expect(page.getByRole("combobox", { name: "创作模式", exact: true })).toBeVisible();
  await mode.selectOption("ai");
  await expect(page.getByRole("group", { name: "风格模板参考" })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "创作模式", exact: true })).toHaveCount(0);
  await page.getByLabel("妙响 AI 模型类别").selectOption("music");
  await page.getByLabel("妙响 AI 具体模型").selectOption("Sway v5.5");
  const inspiration = "请参考已添加的音频，创作一首风格相近的歌曲。";
  await page.getByLabel("妙响 AI 灵感创作").fill(inspiration);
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
    inspiration, materials: {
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

for (const [writingMode, savedField, selectProject] of [
  ["ai", "conversationUrl", true], ["classic", "writingMode", false], ["classic", "title", false],
  ["classic", "alternateTitle", false], ["classic", "projectUrl", true],
]) test(`计划中心汽水跳转链接保留工程链接并兼容旧字段（${savedField}）`, async t => {
  const source = { nodeId: "music:qishui_studio", field: "projectUrl" };
  const projectValue = JSON.stringify([source.nodeId, source.field]);
  const page = await setup(t, {
    ...linkedPlan,
    workflow: { ...linkedPlan.workflow,
      graph: { nodes: ["lyrics", "music:qishui_studio", "publish:qishui"], edges: [
        { from: "lyrics", to: "music:qishui_studio" },
        { from: "music:qishui_studio", to: "publish:qishui" },
      ] },
      qishuiStudio: { ...linkedPlan.workflow.qishuiStudio, writingMode,
        ...(writingMode === "ai" && { aiSong: {
          modelCategory: "auto", inspiration: "写两首歌", materials: { referenceImages: [], characters: [], scenes: [] },
        } }) },
      qishuiRelease: { writingMode: writingMode === "ai" ? "classic" : "ai", link: { ...source, field: savedField } },
    },
  });
  await page.getByRole("button", { name: "配置汽水音乐", exact: true }).focus();
  await page.getByRole("button", { name: "配置汽水音乐", exact: true }).press("Enter");
  await expect(page.getByLabel("汽水发布创作模式")).toHaveValue(writingMode);
  await expect(page.getByRole("group", { name: "发布传输字段" }).getByText("带歌词", { exact: true })).toBeVisible();
  const link = page.getByLabel("跳转链接");
  await expect(link).toHaveValue(savedField === "projectUrl" ? projectValue : "");
  await expect(link.locator("option").filter({ hasText: /^妙响 · 生成歌曲 · /u }))
    .toHaveText(["妙响 · 生成歌曲 · 汽水工程跳转链接"]);
  await expect(link.locator("option").filter({ hasText: "AI作词 · 歌词" })).toHaveCount(1);
  await expect(link.locator("option").filter({ hasText: "版本标识" })).toHaveCount(0);
  if (selectProject) await link.selectOption(projectValue);
  const description = page.getByLabel("汽水发布描述来源");
  await expect(description.locator("option")).toHaveText(["选择上游描述", "AI作词 · 风格描述", "AI作词 · 歌词"]);
  const descriptionField = savedField === "projectUrl" ? "style" : "lyrics";
  await description.selectOption(JSON.stringify(["lyrics", descriptionField]));
  await page.getByRole("button", { name: "保存计划" }).click();
  assert.deepEqual((await page.evaluate(() => window.savedPlan)).workflow.qishuiRelease,
    { ...(selectProject ? { link: source } : {}), lyrics: { nodeId: "lyrics", field: descriptionField } });
});

test("汽水发布节点从模板显示纯音乐并可切换经典模式和 AI 写歌", async t => {
  const page = await setup(t, { ...linkedPlan, workflow: { ...linkedPlan.workflow,
    graph: { nodes: ["lyrics", "music:qishui_studio", "publish:qishui"], edges: [
      { from: "lyrics", to: "music:qishui_studio" }, { from: "music:qishui_studio", to: "publish:qishui" },
    ] }, qishuiStudio: { ...linkedPlan.workflow.qishuiStudio, writingMode: "classic" },
  } }, "instrumental");
  await page.getByRole("button", { name: "配置汽水音乐", exact: true }).press("Enter");
  const fields = page.getByRole("group", { name: "发布传输字段" });
  await expect(fields.getByText("纯音乐", { exact: true })).toBeVisible();
  const mode = fields.getByLabel("汽水发布创作模式");
  await expect(mode).toHaveValue("classic");
  await expect(fields.getByText("妙响作曲对话地址")).toHaveCount(0);
  await mode.selectOption("ai");
  await expect(fields.getByText("妙响作曲对话地址")).toBeVisible();
  await page.getByRole("button", { name: "配置妙响 · 生成歌曲", exact: true }).press("Enter");
  await expect(page.getByLabel("妙响写歌模式")).toHaveValue("ai");
});

test("妙响计划选择静态封面模板时不要求图像 API 凭据", async t => {
  const initial = { ...legacyPlan, workflow: { ...legacyPlan.workflow,
    qishuiStudio: { ...legacyPlan.workflow.qishuiStudio,
      publication: { platform: "migu", accountId: miguId, templateId: miguTemplateId } } } };
  const page = await setup(t, initial);
  await expect(page.locator(".plan-workflow-basics").getByRole("combobox", { name: /风格模板/ })).toHaveValue(miguTemplateId);
  await expect(page.getByLabel("妙响封面图像服务")).toHaveCount(0);
  await expect(page.getByText("使用风格模板中的封面")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存计划" })).toBeEnabled();
  await page.getByRole("button", { name: "保存计划" }).click();
  assert.equal((await page.evaluate(() => window.savedPlan)).workflow.qishuiStudio.coverImage, undefined);
});

test("妙响灵感创作可同时输入指令和下拉勾选多项上游字段", async t => {
  const page = await setup(t, linkedPlan);
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await expect(page.getByRole("combobox", { name: "风格描述", exact: true })).toHaveCount(0);
  for (const name of ["妙响歌名一上游结果", "妙响歌名二上游结果"]) {
    expect(await page.getByLabel(name).locator("option").allTextContents()).toEqual(expect.arrayContaining([
      "手动输入", "歌名一", "歌名二", "风格描述", "歌词",
    ]));
  }
  const inspiration = page.getByRole("group", { name: "灵感创作", exact: true });
  const instruction = "请根据下方的风格描述和歌词生成一首歌曲。";
  const text = inspiration.getByLabel("妙响 AI 灵感创作");
  await text.fill(instruction);
  const dropdown = inspiration.locator("summary").filter({ hasText: "引用上游字段" });
  const style = inspiration.getByRole("checkbox", { name: "风格描述", exact: true });
  const lyrics = inspiration.getByRole("checkbox", { name: "歌词", exact: true });
  await expect(style).toBeHidden();
  await dropdown.focus();
  await dropdown.press("Enter");
  expect(await inspiration.getByRole("group", { name: "AI作词的灵感来源" }).locator("label").allTextContents())
    .toEqual(expect.arrayContaining([
    "歌名一", "歌名二", "风格描述", "歌词",
    ]));
  await expect(style).toBeChecked();
  await expect(lyrics).toBeChecked();
  await style.uncheck();
  await lyrics.uncheck();
  await style.check();
  await lyrics.check();
  await expect(dropdown).toContainText("风格描述、歌词");
  await expect(text).toHaveValue(instruction);
  await expect(page.getByRole("button", { name: "保存计划" })).toBeEnabled();
  await page.getByRole("button", { name: "保存计划" }).click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.workflow.qishuiStudio.inputs, undefined);
  assert.deepEqual(saved.workflow.qishuiStudio.aiInputs.inspiration, ["style", "lyrics"]);
  assert.equal(await page.evaluate(fields => window.resolveAiInspiration(fields, {
    style: "温柔的民谣", lyrics: "月光落在窗边\n夜色轻轻摇晃", title: "月光",
  }), saved.workflow.qishuiStudio), `${instruction}\n\n【风格描述】\n温柔的民谣\n\n【歌词】\n月光落在窗边\n夜色轻轻摇晃`);
  assert.deepEqual(saved.workflow.graph, linkedPlan.workflow.graph);
  assert.equal(saved.outputs.lyrics, true);
  await page.evaluate(plan => window.renderPlan({ ...plan, id: "reopened" }), saved);
  await expect(text).toHaveValue(instruction);
  await dropdown.click();
  await expect(style).toBeChecked();
  await expect(lyrics).toBeChecked();
});

test("旧妙响经典计划编辑时需要替换已停用的歌名来源", async t => {
  const page = await setup(t, { ...linkedPlan, workflow: { ...linkedPlan.workflow,
    qishuiStudio: { ...linkedPlan.workflow.qishuiStudio, inputs: {
      title: "id", alternateTitle: "alternateTitle", inspiration: "style",
    } } } });
  const source = page.getByRole("combobox", { name: "歌名一", exact: true });
  const save = page.getByRole("button", { name: "保存计划" });
  await expect(source).toHaveValue("");
  await expect(save).toBeDisabled();
  await source.selectOption("title");
  await expect(save).toBeEnabled();
  await save.click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.workflow.qishuiStudio.inputs.title, "title");
});

test("妙响 AI 节点在窄窗口中可滚动配置且不产生横向溢出", async t => {
  const page = await setup(t, linkedPlan);
  for (const css of ["style.css", "plan-center.css", "themes.css"])
    await page.addStyleTag({ path: path.join(project, "src/renderer", css) });
  await page.setViewportSize({ width: 360, height: 640 });
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await page.locator("summary").filter({ hasText: "从素材库增加" }).click();
  await page.getByRole("checkbox", { name: "角色", exact: true }).check();
  await page.locator("summary").filter({ hasText: "引用上游字段" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑计划" });
  assert.ok(await dialog.evaluate(element => element.scrollWidth - element.clientWidth <= 1));
  await expect(page.getByRole("button", { name: "保存计划" })).toBeVisible();
});
