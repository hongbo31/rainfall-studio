import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const origin = "http://127.0.0.1/";
const fixture = build({
  absWorkingDir: project,
  stdin: {
    resolveDir: project,
    loader: "tsx",
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlatformAccounts from './src/renderer/pages/PlatformAccounts';
      import PlatformManagement from './src/renderer/pages/PlatformManagement';
      import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
      import LyricWriting from './src/renderer/pages/LyricWriting';
      import './src/renderer/ui-system.css';
      import './src/renderer/themes.css';
      import './src/renderer/account-style.css';
      import './src/renderer/creation-workspace.css';
      import './src/renderer/plan-center.css';

      const root = createRoot(document.getElementById('root'));
      let currentData;
      async function request(method, input, options) {
        if (method === 'accountLocalArtist.list') {
          return currentData.accountLocalArtists.filter(artist => !input?.accountId || artist.accountId === input.accountId);
        }
        if (method === 'accountLocalArtist.read') return currentData.accountLocalArtists.find(artist => artist.id === input.id) ?? null;
        const result = await window.fixtureCall(method, input, options);
        if (!result.ok) throw Object.assign(new Error(result.error), { code: result.error });
        return result.value;
      }
      window.rainfall = { call: window.fixtureCall, apiCredentialStatus: input => window.fixtureCall('apiCredentialStatus', input) };
      window.showFixture = (view, data, initial) => {
        currentData = data;
        const context = { data, runtime: {}, call: request, notify: () => {}, refresh: async () => {},
          go: (page, id) => { window.navigation = [page, id]; } };
        root.render(<Context.Provider value={context}>
          {view === 'accounts' ? <PlatformAccounts initialProvider="migu" />
            : view === 'management' ? <PlatformManagement />
            : view === 'lyrics' ? <LyricWriting onTransfer={() => {}} />
            : <PlanWorkflowForm key={initial?.id ?? 'new-plan'} initial={initial} busy={false} error=""
                onClose={() => {}} onSave={plan => { window.savedPlan = plan; }} />}
        </Context.Provider>);
      };
    `,
  },
  bundle: true,
  write: false,
  outdir: "build",
});

const primary = { id: "migu-a", name: "咪咕账号甲", provider: "migu" };
const secondary = { id: "migu-b", name: "咪咕账号乙", provider: "migu" };
const fanqie = { id: "fanqie-a", name: "番茄发行", provider: "fanqie" };
const draft = {
  name: "国风模板", promptTemplateId: "migu-engine", language: "日语", instrumental: true,
  genres: ["国风", "阿卡贝拉"], copyrightScope: "中国大陆", copyrightProofMode: "统一发布协议",
  creatorDeclaration: "AI工具二次演绎、改编生成", aName: "甲署名", bName: "乙署名",
};
const template = { ...draft, id: "migu-template", accountId: primary.id, revision: 3 };
const prompts = [{ id: "migu-engine", name: "咪咕作词引擎", revision: 7 }, { id: "artist-engine", name: "艺人作词引擎", revision: 1 }];
const data = { mode: "production", accounts: [primary, secondary, fanqie], accountLocalArtists: [] };
const ok = value => ({ ok: true, value });
const fail = error => ({ ok: false, error });

async function start(t, call, viewport = { width: 420, height: 720 }) {
  const bundle = await fixture;
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  const calls = [];
  await page.exposeFunction("fixtureCall", async (method, input, options) => {
    calls.push({ method, input, options });
    if (method === "accountSession.status") return ok({ opened: false });
    if (method === "promptLibrary.list") return ok(prompts);
    return call(method, input);
  });
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(origin);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.waitForFunction(() => typeof window.showFixture === "function");
  return { page, calls };
}

test("Migu accounts open their own login and manage scoped, revisioned publishing templates", async t => {
  let saved;
  let listFailed = false;
  const { page, calls } = await start(t, (method, input) => {
    if (method === "accountSession.open") return ok({ opened: true });
    if (method === "migu.templates.list") {
      if (input.accountId === secondary.id) {
        if (!listFailed) { listFailed = true; return fail("FIXTURE_TEMPLATE_LOAD_FAILED"); }
        return ok([]);
      }
      return ok(saved ? [saved] : []);
    }
    if (method === "migu.templates.save") {
      const { templateId, expectedRevision, ...fields } = input;
      if (saved) assert.deepEqual([templateId, expectedRevision], [template.id, saved.revision]);
      saved = { ...saved, ...fields, id: template.id, revision: (saved?.revision ?? 0) + 1 };
      return ok(saved);
    }
    if (method === "migu.templates.delete") {
      assert.deepEqual(input, { accountId: primary.id, templateId: template.id, expectedRevision: saved.revision });
      saved = undefined;
      return ok(null);
    }
    return fail("FIXTURE_UNEXPECTED_CALL");
  });

  await page.evaluate(value => window.showFixture("accounts", value), data);
  await expect(page.getByLabel("账号平台")).toHaveValue("migu");
  await page.getByRole("button", { name: "打开专属登录窗口" }).click();
  await expect.poll(() => calls.find(row => row.method === "accountSession.open")?.input).toEqual({ accountId: primary.id });
  await expect(page.getByRole("heading", { name: "咪咕风格模板" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /艺人/ })).toHaveCount(0);

  await page.getByRole("button", { name: "新增模板" }).click();
  const editor = page.getByRole("dialog", { name: "新增咪咕风格模板" });
  await expect(editor.getByLabel("模板名称")).toBeFocused();
  assert.ok((await editor.getByRole("button", { name: "上传静态封面" }).boundingBox()).y <
    (await editor.getByLabel("模板名称").boundingBox()).y);
  await page.setViewportSize({ width: 360, height: 640 });
  assert.equal(await editor.evaluate(dialog => dialog.scrollWidth), await editor.evaluate(dialog => dialog.clientWidth));
  await editor.getByLabel("模板名称").fill(draft.name);
  await editor.getByRole("combobox", { name: "自定义提示词", exact: true }).selectOption(draft.promptTemplateId);
  const language = editor.getByLabel("语种");
  assert.deepEqual(await language.locator("option").allTextContents(), ["选择语种", "中文", "英语", "日语", "韩语"]);
  await language.selectOption(draft.language);
  await editor.getByRole("checkbox", { name: "纯音乐" }).check();
  const genres = editor.locator("summary", { hasText: "曲风流派" });
  await genres.press("Enter");
  const genreList = editor.getByRole("group", { name: "曲风流派" });
  await expect(genreList.getByRole("checkbox")).toHaveCount(23);
  await expect(genreList.getByRole("checkbox", { name: "古典", exact: true })).toBeVisible();
  await expect(genreList.getByRole("checkbox", { name: "世界音乐", exact: true })).toBeVisible();
  await genreList.getByRole("checkbox", { name: "国风", exact: true }).press("Space");
  await genreList.getByRole("checkbox", { name: "阿卡贝拉", exact: true }).check();
  await genreList.getByRole("checkbox").last().press("Escape");
  await expect(genres).toBeFocused();
  await expect(genreList).toBeHidden();
  await editor.getByLabel("版权授权范围").selectOption(draft.copyrightScope);
  const proof = editor.getByRole("combobox", { name: "版权证明（可选）", exact: true });
  await expect(proof).toHaveJSProperty("tagName", "SELECT");
  await expect(proof.locator("option")).toHaveText(["统一发布协议"]);
  await expect(proof).toHaveValue("统一发布协议");
  await proof.focus();
  await expect(proof).toBeFocused();
  await expect(editor.locator('input[type="file"]')).toHaveCount(1);
  await expect(editor.getByRole("button", { name: "选择文件", exact: true })).toHaveCount(0);
  await editor.getByLabel("创作者声明").selectOption(draft.creatorDeclaration);
  await editor.getByLabel("A名称").fill(draft.aName);
  await editor.getByLabel("B名称").fill(draft.bName);
  await expect(editor.getByLabel("封面分辨率")).toHaveValue("1440 × 1440");
  await editor.getByLabel("是否生成封面").selectOption("false");
  await expect(editor.getByRole("button", { name: "保存模板" })).toBeDisabled();
  await editor.getByLabel("是否生成封面").selectOption("true");
  const uploadLimit = editor.getByLabel("每批上传上限");
  await expect(uploadLimit).toHaveValue("10");
  await expect(uploadLimit.locator("option")).toHaveText(Array.from({ length: 10 }, (_, index) => `${index + 1} 首`));
  await uploadLimit.selectOption("2");
  await editor.getByRole("button", { name: "保存模板" }).click();
  await expect(editor).toBeHidden();
  const creation = calls.find(row => row.method === "migu.templates.save");
  assert.deepEqual(creation.input, { accountId: primary.id, ...draft, batchLimit: 2, coverResolution: 1440,
    gender: "female", generateCover: true, coverAssetId: null });

  const legacyPath = "C:\\fixture\\old-proof.pdf";
  const { copyrightProofMode, coverResolution, ...legacy } = saved;
  saved = { ...legacy, copyrightProofPath: legacyPath, coverAssetId: randomUUID(), generateCover: false };
  await page.getByRole("button", { name: secondary.name, exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("读取风格模板失败");
  await page.getByRole("button", { name: "重试读取模板" }).click();
  await expect(page.getByText("暂无风格模板", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑模板 国风模板" })).toHaveCount(0);
  await page.getByRole("button", { name: primary.name, exact: true }).click();
  await page.getByRole("button", { name: "编辑模板 国风模板" }).click();
  const editing = page.getByRole("dialog", { name: "编辑咪咕风格模板" });
  await expect(editing.getByLabel("模板名称")).toHaveValue(draft.name);
  await expect(editing.getByRole("button", { name: "更换静态封面" })).toBeEnabled();
  await editing.getByRole("button", { name: "删除静态封面" }).click();
  await expect(editing.getByLabel("是否生成封面")).toHaveValue("true");
  const resolution = editing.getByLabel("封面分辨率");
  await expect(resolution).toHaveValue("1440 × 1440");
  await resolution.fill("1800 × 1600");
  await expect(editing.getByRole("button", { name: "保存模板" })).toBeDisabled();
  await resolution.fill("1800 × 1800");
  await expect(editing.getByLabel("每批上传上限")).toHaveValue("2");
  await expect(editing.getByRole("combobox", { name: "版权证明（可选）", exact: true })).toHaveValue("统一发布协议");
  await expect(editing.getByText(legacyPath, { exact: true })).toHaveCount(0);
  await editing.getByRole("button", { name: "保存模板" }).click();
  await expect(editing).toBeHidden();
  const edit = calls.filter(row => row.method === "migu.templates.save").at(-1);
  assert.equal(edit.input.copyrightProofMode, "统一发布协议");
  assert.equal(edit.input.batchLimit, 2);
  assert.equal(edit.input.coverResolution, 1800);
  assert.equal(edit.input.coverAssetId, null);
  assert.equal(edit.input.generateCover, true);
  assert.equal(Object.hasOwn(edit.input, "copyrightProofPath"), false);
  assert.equal(calls.some(row => row.method === "migu.chooseProof"), false);
  await page.getByRole("button", { name: "编辑模板 国风模板" }).click();
  await expect(editing.getByLabel("封面分辨率")).toHaveValue("1800 × 1800");
  await editing.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "删除模板 国风模板" }).click();
  const confirmation = page.getByRole("dialog", { name: "删除风格模板" });
  await confirmation.getByRole("button", { name: "确认删除" }).click();
  await expect(confirmation).toBeHidden();
  await expect(page.getByText("暂无风格模板", { exact: true })).toBeVisible();
});

test("Migu platform management scopes the folder and batch, polls without refreshing the workspace and displays its outcome", async t => {
  const songs = Array.from({ length: 10 }, (_, index) => `离线测试使用较长的歌名来检查窄屏显示和键盘滚动能力第${index + 1}首`);
  const requestedBatchKey = "0".repeat(64);
  const selectedBatchKey = "1".repeat(64);
  const running = { state: "running", step: "uploading-audio", publishedTitles: [], failedTitles: [], removedFiles: 0,
    startedAt: "2026-12-03T10:00:00Z" };
  const folder = "C:\\fixture\\default";
  const pastedFolder = "C:\\fixture\\chosen";
  const screenshotId = "89cef175-b098-4dca-a6cf-a08a64e2e640";
  let status = null;
  let complete = false;
  let statusUnavailable = true;
  const { page, calls } = await start(t, (method, input) => {
    if (method === "migu.templates.list") return ok(input.accountId === primary.id ? [{ ...template, batchLimit: 9 }] : []);
    if (method === "migu.path") return ok({ path: folder });
    if (method === "migu.preview") return ok({ path: input.directory ?? folder, batchKey: input.directory ? selectedBatchKey : requestedBatchKey,
      songs: songs.slice(0, input.batchLimit ?? 9), skipped: 1, blocked: 2, missingLyrics: 1 });
    if (method === "migu.run") return ok(status = running);
    if (method === "migu.stop") return ok(status = { ...running, step: "stopped", state: "stopped" });
    if (method === "migu.status" && statusUnavailable) return fail("MIGU_STATE_UNAVAILABLE");
    if (method === "migu.status") return ok(complete ? { ...running, state: "partial_failed", step: "finished",
      publishedTitles: [songs[0]], failedTitles: [songs[1]], removedFiles: 6, diagnosticsPath: `${folder}\\result.json`,
      screenshot: { id: screenshotId, step: "reconciling" } } : status);
    if (method === "automation.screenshot.open") return ok(null);
    return fail("FIXTURE_UNEXPECTED_CALL");
  });
  const cardNode = { id: "publish:migu", label: "咪咕音乐", kind: "publish", available: false, reason: "请前往平台管理执行目录发布" };
  await page.evaluate(value => window.showFixture("management", value), {
    ...data, platformWorkflow: { nodes: [cardNode], profiles: [], defaults: {} },
    platformConfigurations: [{ target: "migu", accountId: primary.id, revision: 1 }],
  });
  const card = page.getByRole("article", { name: "咪咕音乐" });
  await card.getByRole("button", { name: "执行", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "咪咕音乐 · 目录发布" });
  await expect(dialog.getByLabel("发布账号")).toHaveValue(primary.id);
  await dialog.getByLabel("风格模板").selectOption(template.id);
  const limit = dialog.getByLabel("本次上传上限");
  await expect(limit).toHaveValue("9");
  const directory = dialog.getByRole("textbox", { name: "上传目录" });
  await expect(directory).toHaveValue(folder);
  await expect(dialog.getByRole("alert")).toContainText("无法读取或保存本次发布状态");
  statusUnavailable = false;
  await dialog.getByRole("button", { name: "刷新进度" }).click();
  const scan = dialog.getByRole("button", { name: "扫描上传目录" });
  await scan.click();
  const list = dialog.getByRole("list", { name: "待发布歌曲" });
  await expect(list.getByRole("listitem")).toHaveCount(9);
  await expect(dialog.getByText(/待核对 2 项/)).toBeVisible();
  await expect(dialog.getByText(/缺同名歌词 1 首/)).toBeVisible();
  const close = dialog.getByRole("button", { name: "关闭", exact: true });
  const closePosition = await close.boundingBox();
  await list.press("End");
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  assert.equal((await close.boundingBox()).y, closePosition.y);
  const confirm = dialog.getByRole("checkbox", { name: /包括已确认失败的歌曲/ });
  const run = dialog.getByRole("button", { name: "开始发布" });
  await expect(run).toBeDisabled();
  await confirm.check();
  await limit.selectOption("2");
  await expect(list).toHaveCount(0);
  await expect(run).toHaveCount(0);
  await scan.click();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await directory.fill(`"${pastedFolder}"`);
  await expect(list).toHaveCount(0);
  await expect(run).toHaveCount(0);
  await scan.click();
  assert.deepEqual(calls.filter(row => row.method === "migu.preview").map(row => row.input), [
    { accountId: primary.id, templateId: template.id },
    { accountId: primary.id, templateId: template.id, batchLimit: 2 },
    { accountId: primary.id, templateId: template.id, directory: pastedFolder, batchLimit: 2 },
  ]);
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await run.click();
  await expect(dialog.getByText("正在上传音频", { exact: true })).toBeVisible();
  assert.deepEqual(calls.find(row => row.method === "migu.run").input,
    { accountId: primary.id, templateId: template.id, directory: pastedFolder, batchLimit: 2, batchKey: selectedBatchKey });
  complete = true;
  await expect(dialog.getByText(/部分发布失败/)).toBeVisible();
  await expect(dialog.getByText(/已清理 6 个本地文件/)).toBeVisible();
  await dialog.locator("summary", { hasText: "失败截图" }).click();
  await expect(dialog.getByText("正在核对投稿结果", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "打开截图" }).click();
  await expect.poll(() => calls.find(row => row.method === "automation.screenshot.open")?.input).toEqual({ id: screenshotId });
  await dialog.locator("summary", { hasText: "诊断日志" }).click();
  await expect(dialog.getByText(/result\.json/)).toBeVisible();
  const statusCalls = calls.filter(row => row.method === "migu.status");
  assert.ok(statusCalls.length >= 2);
  assert.ok(statusCalls.every(call => call.input.accountId === primary.id && call.options.refreshSnapshot === false));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 420);

  await close.click();
  await expect(dialog).toBeHidden();
  complete = false;
  status = { ...running, startedAt: "2026-12-03T11:00:00Z" };
  await card.getByRole("button", { name: "执行", exact: true }).click();
  await dialog.getByRole("button", { name: "停止发布" }).click();
  await expect(dialog.getByText("发布已停止", { exact: true })).toBeVisible();
  assert.deepEqual(calls.filter(row => row.method === "migu.stop").map(row => row.input), [{ accountId: primary.id }]);
  await expect(dialog.getByText("已清理 0 个本地文件", { exact: true })).toBeVisible();
});

test("the plan editor hides the directory platform and preserves saved destinations and linked Migu routing", async t => {
  const artist = { id: "artist", name: "创作艺人", accountId: fanqie.id, promptTemplateId: "artist-engine",
    defaults: { voice: "female" } };
  const { page } = await start(t, (method, input) => {
    if (method === "migu.templates.list") return ok(input.accountId === primary.id ? [template] : []);
    return fail("FIXTURE_UNEXPECTED_CALL");
  });
  const previousPlan = {
    id: "previous-plan", title: "隔离创作计划", artistId: artist.id, count: 1,
    workflow: { accountId: fanqie.id, platform: "fanqie", mode: "musician", inspiration: "", maxRewrites: 2,
      downloadTarget: { platform: "migu", accountId: primary.id, templateId: template.id } },
    outputs: { lyrics: true, cover: false, music: true }, music: { route: "pule", versionPolicy: "first" },
  };
  const value = { ...data, accountLocalArtists: [artist], platformWorkflow: { profiles: [], defaults: {} } };
  const edit = initial => page.evaluate(({ value, initial }) => window.showFixture("plan", value, initial), { value, initial });
  await edit(previousPlan);
  const editor = page.getByRole("dialog", { name: "编辑计划" });
  const save = editor.getByRole("button", { name: "保存计划" });
  await expect(save).toBeEnabled();
  await expect(editor.getByLabel("生成目录的发布平台", { exact: true })).toHaveCount(0);
  await expect(editor.getByLabel("生成目录的发布账号", { exact: true })).toHaveCount(0);
  await expect(editor.getByRole("combobox", { name: "发布平台", exact: true })).toHaveValue("fanqie");
  const lyric = editor.getByRole("button", { name: "配置AI作词", exact: true });
  await lyric.click();
  await expect(editor.getByRole("group", { name: "AI作词节点配置" }).getByText("咪咕作词引擎", { exact: true })).toBeVisible();
  await save.click();
  const captured = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(captured.workflow.downloadTarget, { platform: "migu", accountId: primary.id, templateId: template.id });
  assert.equal(captured.workflow.accountId, fanqie.id);
  assert.equal(captured.workflow.platform, "fanqie");
  assert.equal(captured.artistId, artist.id);
  assert.equal(captured.songType, "instrumental");
  assert.equal(captured.outputs.lyrics, false);
  assert.equal(captured.outputs.cover, true);

  await editor.getByRole("group", { name: "流程模块" }).getByRole("button", { name: "咪咕音乐", exact: true }).click();
  await editor.getByRole("button", { name: "创作中心输出", exact: true }).click();
  await editor.getByRole("button", { name: "咪咕音乐输入", exact: true }).click();
  await editor.getByRole("button", { name: "配置咪咕音乐", exact: true }).click();
  const migu = editor.getByRole("group", { name: "咪咕音乐节点配置" });
  await migu.getByLabel("咪咕发布账号").selectOption(primary.id);
  await migu.getByLabel("风格模板").selectOption(template.id);
  await migu.getByLabel("每批上传上限").fill("2");
  await expect(save).toBeEnabled();
  await save.click();
  const linked = await page.evaluate(() => window.savedPlan);
  assert.equal(linked.artistId, artist.id);
  assert.deepEqual(linked.workflow.downloadTarget, { platform: "migu", accountId: primary.id, templateId: template.id });
  assert.deepEqual(linked.workflow.publications, [{ platform: "migu", accountId: primary.id, miguTemplateId: template.id, miguBatchLimit: 2 }]);

  await edit({ ...previousPlan, id: "missing-template-plan", workflow: { ...previousPlan.workflow,
    downloadTarget: { ...previousPlan.workflow.downloadTarget, accountId: secondary.id } } });
  const useDefault = editor.getByRole("button", { name: "改用工作流默认目录", exact: true });
  await expect(useDefault).toBeVisible();
  await expect(save).toBeDisabled();
  await useDefault.click();
  await save.click();
  assert.equal(await page.evaluate(() => Object.hasOwn(window.savedPlan.workflow, "downloadTarget")), false);
});

test("a new Migu plan connects AI lyrics to Suno and Migu publishing by keyboard", async t => {
  const { page } = await start(t, (method, input) => method === "migu.templates.list"
    ? ok(input.accountId === primary.id ? [template] : []) : fail("FIXTURE_UNEXPECTED_CALL"));
  await page.evaluate(value => window.showFixture("plan", { ...value, platformWorkflow: { profiles: [], defaults: {} } }), data);
  const editor = page.getByRole("dialog", { name: "新建计划" });
  await expect(editor.getByLabel("生成目录的发布平台", { exact: true })).toHaveCount(0);
  await editor.getByRole("textbox", { name: "名称", exact: true }).fill("新建苏诺咪咕计划");
  await editor.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("migu");
  await editor.getByRole("combobox", { name: "发布账号", exact: true }).selectOption(primary.id);
  await editor.getByRole("combobox", { name: "风格模板", exact: true }).selectOption(template.id);
  const palette = editor.getByRole("group", { name: "流程模块" });
  await palette.getByRole("button", { name: "AI作词", exact: true }).press("Enter");
  await palette.getByRole("button", { name: "苏诺之音", exact: true }).press("Enter");
  await editor.getByRole("button", { name: "AI作词输出", exact: true }).press("Enter");
  await editor.getByRole("button", { name: "苏诺之音输入", exact: true }).press("Enter");
  await palette.getByRole("button", { name: "咪咕音乐", exact: true }).press("Enter");
  await editor.getByRole("button", { name: "苏诺之音输出", exact: true }).press("Enter");
  await editor.getByRole("button", { name: "咪咕音乐输入", exact: true }).press("Enter");
  await editor.getByRole("button", { name: "配置苏诺之音", exact: true }).press("Enter");
  const node = editor.getByRole("group", { name: "苏诺之音节点配置" });
  await expect(node.getByText(template.name, { exact: true })).toBeVisible();
  await expect(node.getByText("艺人资料", { exact: true })).toHaveCount(0);
  await expect(node.getByRole("combobox", { name: "歌词", exact: true })).toHaveCount(0);
  await editor.getByRole("button", { name: "保存计划" }).press("Enter");
  const captured = await page.evaluate(() => window.savedPlan);
  assert.equal(captured.artistId, "");
  assert.equal(captured.workflow.browserMusic.provider, "suno_cn");
  assert.deepEqual(captured.workflow.graph.edges, [{ from: "lyrics", to: "music:suno_cn" }, { from: "music:suno_cn", to: "publish:migu" }]);
  assert.deepEqual(captured.workflow.publications, [{ platform: "migu", accountId: primary.id, miguTemplateId: template.id, miguBatchLimit: 10 }]);
  assert.deepEqual(captured.workflow.downloadTarget, { platform: "migu", accountId: primary.id, templateId: template.id });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 420);
});

test("a primary Migu generation plan uses its publishing account and template with an empty artist roster", async t => {
  const secondTemplate = { ...template, id: "second-template", accountId: secondary.id, name: "带歌词模板", instrumental: false };
  const { page } = await start(t, (method, input) => method === "migu.templates.list"
    ? ok(input.accountId === primary.id ? [template] : [secondTemplate]) : fail("FIXTURE_UNEXPECTED_CALL"));
  await page.evaluate(({ data, primary, template }) => window.showFixture("plan", {
    ...data, platformWorkflow: { profiles: [], defaults: {} },
  }, {
    id: "previous-plan", title: "咪咕计划", artistId: "old-artist", count: 1,
    workflow: { accountId: "old-account", platform: "migu", mode: "musician", inspiration: "", maxRewrites: 2,
      downloadTarget: { platform: "migu", accountId: primary.id, templateId: template.id } },
    outputs: { lyrics: true, cover: false, music: true }, music: { route: "pule", versionPolicy: "first" },
  }), { data, primary, template });

  const editor = page.getByRole("dialog", { name: "编辑计划" });
  const save = editor.getByRole("button", { name: "保存计划" });
  const account = editor.getByLabel("发布账号", { exact: true });
  const select = editor.getByRole("combobox", { name: "风格模板", exact: true });
  await expect(select).toHaveValue(template.id);
  await expect(editor.getByLabel("创作艺人", { exact: true })).toHaveCount(0);
  await editor.getByRole("button", { name: "配置AI作词", exact: true }).press("Enter");
  const node = editor.getByRole("group", { name: "AI作词节点配置" });
  await expect(node.getByText("艺人信息", { exact: true })).toHaveCount(0);
  await expect(node.getByText(template.name, { exact: true })).toBeVisible();
  await expect(node.getByText("咪咕作词引擎", { exact: true })).toBeVisible();
  await expect(node.getByLabel("目标评分")).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  const instrumental = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(instrumental.workflow.downloadTarget, { platform: "migu", accountId: primary.id, templateId: template.id });
  assert.equal(instrumental.workflow.accountId, primary.id);
  assert.equal(instrumental.workflow.platform, "migu");
  assert.equal(instrumental.workflow.miguTemplateRevision, 3);
  assert.equal(instrumental.workflow.miguPromptTemplateRevision, 7);
  assert.equal(instrumental.artistId, "");
  assert.equal(instrumental.songType, "instrumental");
  assert.equal(instrumental.outputs.lyrics, false);

  await account.selectOption(secondary.id);
  await expect(select).toHaveValue("");
  await expect(save).toBeDisabled();
  await select.selectOption(secondTemplate.id);
  await expect(node.getByLabel("目标评分")).toHaveCount(0);
  await expect(node.getByLabel("最多改写次数")).toHaveCount(0);
  await save.click();
  const vocal = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(vocal.workflow.downloadTarget, { platform: "migu", accountId: secondary.id, templateId: secondTemplate.id });
  assert.equal(vocal.artistId, "");
  assert.equal(vocal.songType, "vocal");
  assert.equal(vocal.outputs.lyrics, true);

  await editor.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("fanqie");
  await expect(editor.getByLabel("风格模板", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
});

for (const mode of ["inspiration", "musician"]) {
  test(`manual Migu ${mode} scopes templates to the account and confirms the current inputs`, async t => {
    const profile = { id: "text-profile", label: "离线配置", revision: 5, kind: "text", providerId: "deepseek", modelId: "fixture", textPricing: {} };
    const vocalTemplate = { ...template, id: "vocal-template", accountId: secondary.id, name: "带歌词模板", instrumental: false };
    const lyrics = "[Verse 1 | 慢板 | 中阮]\n测试歌词~\n（收声）";
    const draft = { style: "国风", ...(mode === "musician" ? { lyrics, review: { score: 96, analysis: "调整句尾气口" } } : {}) };
    let obsolete = true;
    const { page, calls } = await start(t, (method, input) => {
      if (method === "migu.templates.list") return ok(input.accountId === primary.id ? [template]
        : [{ ...vocalTemplate, revision: obsolete ? 3 : 4 }]);
      if (method === "apiProfile.list") return ok([profile]);
      if (method === "generationConfig.read") return ok({ roles: { text: profile.id } });
      if (method === "apiCredentialStatus") return ok({ profileId: profile.id, configured: true, state: "configured" });
      if (method === "lyricWriting.list") return ok([]);
      if (method === "lyricWriting.startMigu" && obsolete) {
        obsolete = false;
        return fail("MIGU_TEMPLATE_CHANGED");
      }
      if (method === "lyricWriting.startMigu") return ok({
        id: input.id, pipelineVersion: 1, kind: mode === "inspiration" ? "inspiration" : undefined,
        state: "complete", phase: "title", songType: "vocal", modelId: profile.modelId, budgetMicros: 10000, spentMicros: 1000,
        currency: "CNY", miguCreation: { templateName: vocalTemplate.name },
        draft, versions: [{ id: "version", title: "模板创作", alternateTitle: "另一歌名", style: draft.style, lyrics: draft.lyrics, review: null }],
        resultVersionId: "version", templateName: "咪咕作词引擎",
      });
      return fail("FIXTURE_UNEXPECTED_CALL");
    });

    await page.evaluate(value => window.showFixture("lyrics", value), data);
    if (mode === "musician") await page.getByRole("button", { name: "按艺人信息", exact: true }).click();
    await page.getByLabel("发布平台", { exact: true }).selectOption("migu");
    const account = page.getByLabel("发布账号", { exact: true });
    const select = page.getByRole("combobox", { name: "风格模板", exact: true });
    const consent = page.getByRole("checkbox", { name: /同意发送创作资料/ });
    await account.selectOption(primary.id);
    await select.selectOption(template.id);
    await expect(page.getByLabel("艺人信息", { exact: true })).toHaveCount(0);
    await expect(page.getByText("咪咕作词引擎", { exact: true })).toBeVisible();
    await expect(page.getByText("日语", { exact: true })).toBeVisible();
    await expect(page.getByText("国风、阿卡贝拉", { exact: true })).toBeVisible();
    await expect(page.getByText("纯音乐", { exact: true })).toBeVisible();
    await expect(page.getByLabel("目标评分")).toHaveCount(0);
    await consent.check();

    await account.selectOption(secondary.id);
    await expect(select).toHaveValue("");
    await expect(consent).not.toBeChecked();
    await select.selectOption(vocalTemplate.id);
    await expect(page.getByLabel("目标评分")).toHaveCount(0);
    await expect(page.getByLabel("最多改写次数")).toHaveCount(0);
    const submit = page.getByRole("button", { name: mode === "musician" ? "开始作词" : "开始创作", exact: true });
    await expect(submit).toBeDisabled();
    await consent.check();
    await submit.press("Enter");
    await expect(page.getByRole("alert")).toContainText("风格模板已更新");
    await expect(consent).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await consent.check();
    await submit.click();
    await expect(page.getByLabel("歌名一", { exact: true })).toHaveValue("模板创作");
    await expect(page.getByRole("textbox", { name: "风格描述", exact: true })).toHaveValue("国风");
    if (mode === "inspiration") {
      await expect(page.getByRole("textbox", { name: "歌词", exact: true })).toHaveCount(0);
      await expect(page.getByText(/歌词评分/)).toHaveCount(0);
    } else {
      await expect(page.getByText("歌词评分 · 96 分", { exact: true })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "歌词", exact: true })).toHaveValue(lyrics);
      await expect(page.getByText(/带歌词模板 · 咪咕作词引擎/)).toBeVisible();
    }
    const requests = calls.filter(row => row.method === "lyricWriting.startMigu");
    assert.equal(requests.length, 2);
    for (const [index, { input }] of requests.entries()) {
      const { id, ...fields } = input;
      assert.match(id, /^[a-f0-9-]{36}$/u);
      assert.deepEqual(fields, { accountId: secondary.id, templateId: vocalTemplate.id, templateRevision: 3 + index,
        promptTemplateRevision: 7, mode, profileId: profile.id, profileRevision: 5, followDefault: true, consent: true,
        maxRewrites: 0 });
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 420);
  });
}
