import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const fanqieArtist = {
  id: "00000000-0000-4000-8000-000000000131", name: "番茄静态封面艺人", revision: 1,
  accountId: "fanqie-selected", promptTemplateId: "selected-engine", defaults: { voice: "female", generateCover: false,
    coverAssetId: "00000000-0000-4000-8000-000000000132" },
  profile: { singer: "测试歌手", gender: "female" },
};
const otherTemplate = { ...fanqieArtist, id: "other-template", accountId: "fanqie-first", promptTemplateId: "other-engine" };
const templatePrompts = [
  { id: "selected-engine", name: "选定账号的叙事模板", content: "选定账号的提示词" },
  { id: "other-engine", name: "默认账号的古风模板", content: "默认账号的提示词" },
];
const fixture = build({
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import PlanWorkflowForm, { PlanWorkflowSummary } from './src/renderer/components/PlanWorkflowForm';
    import { workflowNodesCatalog } from './src/shared/platform-directory';

    const data = { mode: 'production', accounts: [
      { id: 'fanqie-first', name: '番茄默认账号', provider: 'fanqie' },
      { id: 'fanqie-selected', name: '番茄选定账号', provider: 'fanqie' },
      { id: 'qishui-account', name: '汽水账号', provider: 'qishui' },
      { id: 'miaoxiang-account', name: '妙响生成账号', provider: 'miaoxiang' },
    ], accountLocalArtists: ${JSON.stringify([fanqieArtist, otherTemplate])}, platformWorkflow: {
      nodes: workflowNodesCatalog, profiles: [], defaults: {},
    } };
    const root = createRoot(document.getElementById('root'));
    window.renderPlan = initial => root.render(
      <Context.Provider value={{ data, runtime: {}, call: window.fixtureCall, go: () => {} }}>
        <PlanWorkflowForm key={initial?.id ?? 'new'} initial={initial} busy={false} error=""
          onClose={() => {}} onSave={plan => { window.savedPlan = plan; }} />
      </Context.Provider>);
    window.renderPlanSummary = plan => root.render(
      <Context.Provider value={{ data, runtime: {}, call: window.fixtureCall, go: () => {} }}>
        <PlanWorkflowSummary plan={plan} profiles={[]} />
      </Context.Provider>);
  ` }, bundle: true, write: false,
});

test("adding Miaoxiang music keeps the selected publication platform and account", async t => {
  const { outputFiles } = await fixture;
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  t.after(() => assert.deepEqual(pageErrors, []));
  await page.exposeFunction("fixtureCall", async (method, input) => {
    if (method === "accountLocalArtist.list") return [fanqieArtist, otherTemplate];
    if (method === "accountLocalArtist.read") return [fanqieArtist, otherTemplate].find(row => row.id === input.id) ?? null;
    if (method === "promptLibrary.list") return templatePrompts;
    if (method === "promptLibrary.get") return templatePrompts.find(prompt => prompt.id === input.id) ?? null;
    return [];
  });
  const origin = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(origin);
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.evaluate(() => window.renderPlan(null));

  const dialog = page.getByRole("dialog", { name: "新建计划", exact: true });
  const platform = dialog.getByRole("combobox", { name: "发布平台", exact: true });
  await platform.selectOption("fanqie");
  const account = dialog.getByRole("combobox", { name: "发布账号", exact: true });
  await account.selectOption("fanqie-selected");
  await expect(platform).toHaveValue("fanqie");
  await expect(account).toHaveValue("fanqie-selected");

  await dialog.getByRole("group", { name: "流程模块" })
    .getByRole("button", { name: "妙响 · 生成歌曲", exact: true }).click();
  await expect(platform).toHaveValue("fanqie");
  await expect(dialog.getByLabel("妙响发布账号", { exact: true })).toHaveValue("fanqie-selected");

  await dialog.getByLabel("名称", { exact: true }).fill("保留番茄发布目标");
  const styleTemplate = dialog.getByLabel("番茄音乐风格模板", { exact: true });
  await expect(styleTemplate.locator("option")).toHaveText(["选择风格模板", templatePrompts[0].name]);
  await styleTemplate.selectOption(fanqieArtist.id);
  await dialog.getByLabel("妙响写歌模式").selectOption("ai");
  await dialog.getByLabel("妙响 AI 灵感创作").fill("测试静态封面的温柔器乐");
  await dialog.getByLabel("歌名一", { exact: true }).fill("第一首");
  await dialog.getByLabel("歌名二", { exact: true }).fill("第二首");
  await expect(dialog.getByRole("button", { name: "保存计划", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "保存计划", exact: true }).click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(saved.workflow.qishuiStudio.publication, {
    platform: "fanqie", accountId: "fanqie-selected", artistId: fanqieArtist.id,
  });
  await page.evaluate(() => window.renderPlan(window.savedPlan));
  const editor = page.getByRole("dialog", { name: "编辑计划", exact: true });
  await expect(editor.getByRole("combobox", { name: "发布平台", exact: true })).toHaveValue("fanqie");
  await expect(editor.getByLabel("妙响发布账号", { exact: true })).toHaveValue("fanqie-selected");
  await expect(editor.getByLabel("番茄音乐风格模板", { exact: true })).toHaveValue(fanqieArtist.id);

  await editor.getByLabel("妙响发布账号", { exact: true }).selectOption("fanqie-first");
  const otherPicker = editor.getByLabel("番茄音乐风格模板", { exact: true });
  await expect(otherPicker.locator("option")).toHaveText(["选择风格模板", templatePrompts[1].name]);
  await expect(otherPicker).toHaveValue("");
  await editor.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("qishui");
  await expect(editor.getByRole("combobox", { name: "发布平台", exact: true })).toHaveValue("qishui");
  await expect(editor.getByLabel("妙响发布账号", { exact: true })).toHaveValue("qishui-account");

  await page.evaluate(({ plan, prompt, styleName }) => window.renderPlanSummary({ ...plan, workflow: {
    ...plan.workflow, qishuiStudioSnapshot: { styleTemplateName: styleName, prompt },
  } }), { plan: saved, prompt: templatePrompts[1], styleName: templatePrompts[0].name });
  const summaryField = field => page.locator("dl > div").filter({ has: page.getByText(field, { exact: true }) }).locator("dd");
  await expect(summaryField("发布平台")).toHaveText("番茄音乐");
  await expect(summaryField("发布账号")).toHaveText("番茄选定账号");
  await expect(summaryField("风格模板")).toHaveText(templatePrompts[0].name);
  await expect(summaryField("提示词引擎")).toHaveText(templatePrompts[1].name);

  await page.evaluate(({ plan, styleName }) => window.renderPlanSummary({
    ...plan, artistId: plan.workflow.qishuiStudio.publication.artistId,
    workflow: { platform: "fanqie", mode: "musician", downloadTarget: { platform: "migu" } },
    workflowSnapshot: { styleTemplateName: styleName, downloadTemplateName: "咪咕下载模板",
      template: { name: "咪咕提示词引擎" } },
  }), { plan: saved, styleName: templatePrompts[0].name });
  await expect(summaryField("风格模板")).toHaveText(templatePrompts[0].name);
  await expect(summaryField("生成目录的风格模板")).toHaveText("咪咕下载模板");
});
