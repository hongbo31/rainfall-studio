import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const root = path.resolve(import.meta.dirname, "..");
const fixture = build({
  stdin: { resolveDir: root, loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import QishuiStudioAutomation from './src/renderer/components/QishuiStudioAutomation';
    const data = { mode: 'production', accounts: [
      { id: 'miaoxiang-account', provider: 'miaoxiang', name: '妙响账号' },
      { id: 'qishui-account', provider: 'qishui', name: '汽水账号' },
      { id: 'migu-account', provider: 'migu', name: '咪咕账号' },
    ] };
    const value = { data, runtime: {}, call: window.fixtureCall, go: () => {} };
    createRoot(document.getElementById('root')).render(<Context.Provider value={value}>
      <QishuiStudioAutomation accountId="miaoxiang-account" {...window.fixtureScope} onBusy={() => {}} />
    </Context.Provider>);
  ` },
  bundle: true, write: false,
});

async function setup(t, scope) {
  const { outputFiles } = await fixture;
  const browser = await launchHeadlessChromium(chromium);
  const pageErrors = [];
  t.after(async () => { await browser.close(); assert.deepEqual(pageErrors, []); });
  const page = await browser.newPage();
  page.on("pageerror", error => pageErrors.push(error.message));
  const calls = [];
  await page.exposeFunction("fixtureCall", async (method, input) => {
    calls.push({ method, input });
    if (method === "qishui.studio.settings") return { accountId: input.accountId,
      promptTemplateId: null, songType: "vocal", voice: "female", region: "global", artistLink: "none" };
    if (method === "qishui.studio.styles.list") return [{ id: "style-1", name: "国风",
      settings: { songType: "vocal", voice: "female", region: "global", artistLink: "none", promptTemplateId: null } }];
    if (method === "migu.templates.list") return [{ id: "migu-template", accountId: "migu-account", name: "静态封面模板",
      instrumental: true, gender: "female", language: "中文", genres: ["国风"], aName: "甲", bName: "乙",
      generateCover: false, coverAssetId: "00000000-0000-4000-8000-000000000001", promptTemplateId: null }];
    if (method === "qishui.studio.status") return scope?.checkpoint ?? null;
    if (method === "qishui.studio.start") return null;
    throw Error(`Unexpected fixture call: ${method}`);
  });
  const origin = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(origin);
  if (scope) await page.evaluate(({ requestScope, savedFailure }) => {
    window.fixtureScope = { requestScope, savedFailure };
  }, scope);
  await page.addScriptTag({ content: outputFiles[0].text });
  if (!scope) await expect(page.getByLabel("写歌模式")).toBeVisible();
  return { page, calls };
}

test("妙响任务详情显示已保存的编辑器错误，通用导出检查点不覆盖它", async t => {
  const requestScope = "00000000-0000-4000-8000-000000000001";
  const { page, calls } = await setup(t, { requestScope,
    checkpoint: { requestId: requestScope, state: "unknown", step: "exporting-first", reason: "QISHUI_EXPORT_RECEIPT_UNKNOWN" },
    savedFailure: { step: "editor-reopening-3", reason: "QISHUI_EXPORT_EDITOR_TIMEOUT", title: "大锅热气" },
  });
  await expect.poll(() => calls.filter(call => call.method === "qishui.studio.status").length).toBeGreaterThan(0);
  await expect(page.getByText(/仍未确认编辑器加载了原音轨/u)).toBeVisible();
  await expect(page.getByText(/上次执行在等待导出回执时中断/u)).toHaveCount(0);
});

test("妙响原任务显示音轨名待核对，保留尚未导出的状态", async t => {
  const requestScope = "00000000-0000-4000-8000-000000000001";
  const { page, calls } = await setup(t, { requestScope,
    checkpoint: { requestId: requestScope, state: "unknown", step: "exporting-first", reason: "QISHUI_EXPORT_RECEIPT_UNKNOWN" },
    savedFailure: { step: "exporting-first", reason: "QISHUI_EXPORT_RENAME_UNVERIFIED" },
  });
  await expect.poll(() => calls.filter(call => call.method === "qishui.studio.status").length).toBeGreaterThan(0);
  await expect(page.getByText(/候选已生成 · 本首尚未导出/u)).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "音轨完整名称待核对" })).toBeVisible();
  await expect(page.getByText(/正在导出并下载|QISHUI_EXPORT|上次执行在等待导出回执时中断/u)).toHaveCount(0);
  assert.ok(!calls.some(call => call.method === "qishui.studio.start"));
});

test("妙响写歌模式切换保留经典创作表单，并按类别显示 AI 模型和素材", async t => {
  const { page } = await setup(t);
  const writingMode = page.getByLabel("写歌模式");
  await expect(writingMode).toHaveValue("classic");
  await expect(page.getByLabel("创作模式")).toBeVisible();
  await expect(page.getByLabel("模型选择")).toBeVisible();
  await writingMode.selectOption("ai");
  await expect(page.getByLabel("创作模式")).toHaveCount(0);
  await expect(page.getByLabel("AI 模型类别")).toHaveValue("auto");
  await expect(page.getByLabel("AI 具体模型")).toHaveCount(0);
  await expect(page.getByLabel("灵感创作")).toHaveAttribute("maxlength", "50000");
  await expect(page.locator("summary").filter({ hasText: "从素材库增加" })).toBeVisible();
  await page.getByLabel("AI 模型类别").selectOption("music");
  await expect(page.getByLabel("AI 具体模型")).toBeVisible();
  await page.getByLabel("AI 模型类别").selectOption("video");
  await expect(page.getByLabel("AI 具体模型").locator("option")).toContainText(["Seedance 2.0 Pro"]);
  await writingMode.selectOption("classic");
  await expect(page.getByLabel("创作模式")).toBeVisible();
  await expect(page.getByLabel("AI 模型类别")).toHaveCount(0);
});

test("妙响素材条目遵守参考图、角色和场景上限", async t => {
  const { page } = await setup(t);
  await page.getByLabel("写歌模式").selectOption("ai");
  await page.locator("summary").filter({ hasText: "从素材库增加" }).click();
  for (const [name, button, max] of [["参考图", "添加参考图", 30], ["角色", "添加角色", 20], ["场景", "添加场景", 30]]) {
    await page.getByRole("checkbox", { name, exact: true }).check();
    const add = page.getByRole("button", { name: button });
    for (let i = 1; i < max; i++) await add.click();
    await expect(add).toBeDisabled();
  }
});

test("妙响 AI 写歌提交结构化模型、灵感和素材，不要求经典风格描述", async t => {
  const { page, calls } = await setup(t);
  await page.getByLabel("发布平台", { exact: true }).selectOption("qishui");
  await page.getByLabel("汽水风格模板").selectOption("style-1");
  await page.getByLabel("写歌模式").selectOption("ai");
  await page.getByLabel("AI 模型类别").selectOption("music");
  await page.getByLabel("AI 具体模型").selectOption("Sway v5.5");
  await page.getByLabel("歌名一").fill("第一首");
  await page.getByLabel("歌名二").fill("第二首");
  await page.getByLabel("灵感创作").fill("用古筝和箫写一首安静的歌");
  await page.locator("summary").filter({ hasText: "从素材库增加" }).click();
  await page.getByRole("checkbox", { name: "参考图", exact: true }).check();
  await page.getByLabel("参考图地址 1").fill("C:/assets/reference.png");
  await page.getByRole("checkbox", { name: "音频", exact: true }).check();
  await page.getByLabel("音频地址").fill("C:/assets/song.mp3");
  await page.getByLabel("音频选择范围").selectOption("highlight2");
  await page.getByRole("checkbox", { name: "角色", exact: true }).check();
  await page.getByLabel("角色地址 1").fill("C:/assets/singer.png");
  await page.getByLabel("角色名称 1").fill("歌者");
  await page.getByLabel("角色描述 1").fill("温柔声线");
  await expect(page.getByRole("button", { name: "开始生成" })).toBeEnabled();
  await page.getByRole("button", { name: "开始生成" }).click();
  await expect.poll(() => calls.find(call => call.method === "qishui.studio.start")?.input).toBeTruthy();
  const input = calls.find(call => call.method === "qishui.studio.start").input;
  assert.equal(input.writingMode, "ai");
  assert.deepEqual(input.aiSong, { modelCategory: "music", model: "Sway v5.5",
    inspiration: "用古筝和箫写一首安静的歌", materials: {
      referenceImages: ["C:/assets/reference.png"],
      audio: { path: "C:/assets/song.mp3", range: "highlight2" },
      characters: [{ path: "C:/assets/singer.png", name: "歌者", description: "温柔声线" }],
      scenes: [],
    } });
  assert.equal(input.creationMode, "inspiration");
  assert.equal(input.style, "");
  assert.equal(input.titleA, "第一首");
  assert.equal(input.titleB, "第二首");
});

test("咪咕模板使用静态封面时无需图像服务配置即可开始妙响创作", async t => {
  const { page, calls } = await setup(t);
  await page.getByLabel("发布平台", { exact: true }).selectOption("migu");
  await page.getByLabel("咪咕风格模板").selectOption("migu-template");
  await page.getByLabel("歌名一").fill("甲曲");
  await page.getByLabel("歌名二").fill("乙曲");
  await page.getByLabel("风格描述").fill("国风纯音乐");
  await page.locator('textarea[maxlength="1000"]').fill("笛子与流水");
  await expect(page.getByRole("button", { name: "开始生成" })).toBeEnabled();
  await page.getByRole("button", { name: "开始生成" }).click();
  await expect.poll(() => calls.find(call => call.method === "qishui.studio.start")?.input).toBeTruthy();
  assert.equal(calls.find(call => call.method === "qishui.studio.start").input.coverImage, undefined);
});
