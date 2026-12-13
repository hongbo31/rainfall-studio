import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("汽水历史执行保留候选歌名、官网入口和失败截图", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import QishuiStudioAutomation from './src/renderer/components/QishuiStudioAutomation';
      const value = { data: { mode: 'production', accounts: [], artists: [], works: [],
        platformWorkflow: { profiles: [] } }, runtime: {}, call: window.fixtureCall };
      createRoot(document.getElementById('root')).render(<Context.Provider value={value}>
        <QishuiStudioAutomation accountId="original-account" requestScope="original-request"
          savedFailure={{ step: 'opening-release', reason: 'QISHUI_CANDIDATE_UNAVAILABLE',
            title: '红妆戏山河', screenshotId: 'original-screenshot' }} onBusy={() => {}} />
      </Context.Provider>);
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const commands = [];
  await page.exposeFunction("fixtureCall", (method, input) => {
    if (method === "qishui.studio.status") return { requestId: "original-request", state: "unknown",
      step: "generating", reason: "QISHUI_GENERATION_RECEIPT_UNKNOWN" };
    commands.push({ method, input });
    return null;
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: outputFiles[0].text });
  await expect(page.getByRole("status")).toContainText("《红妆戏山河》 · 已生成 · 未打开全曲发行");
  await page.getByRole("button", { name: "查看官网窗口" }).click();
  await page.getByRole("button", { name: "查看失败截图" }).click();
  await expect.poll(() => commands).toEqual([
    { method: "qishui.studio.openRun", input: { accountId: "original-account", requestId: "original-request" } },
    { method: "automation.screenshot.open", input: { id: "original-screenshot" } },
  ]);
  await expect(page.getByRole("button", { name: "开始生成" })).toHaveCount(0);
});

test("the Qishui execution drawer fills its width and stacks inputs in a narrow window", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PublicationAutomationDialog from './src/renderer/components/PublicationAutomationDialog';
      import './src/renderer/ui-system.css';
      import './src/renderer/themes.css';
      import './src/renderer/platform-management.css';
      const accounts = [{ id: 'vocal', provider: 'qishui', name: '汽水人声' },
        { id: 'instrumental', provider: 'qishui', name: '汽水纯音乐' },
        { id: 'miaoxiang', provider: 'miaoxiang', name: '妙响账号' },
        { id: 'miaoxiang-2', provider: 'miaoxiang', name: '妙响调试账号' }];
      const value = { data: { mode: 'production', accounts, works: [] }, runtime: {}, call: window.fixtureCall };
      createRoot(document.getElementById('root')).render(<Context.Provider value={value}>
        <PublicationAutomationDialog platform="qishui" accounts={accounts} defaultAccountId="vocal"
          node={{ id: 'publish:qishui', label: '汽水音乐', kind: 'publish', available: true }} onClose={() => {}} />
      </Context.Provider>);
    ` }, outdir: "build", bundle: true, write: false,
  });
  const calls = [];
  const conversationUrl = "https://music.douyin.com/studio/agent?session_id=fixture-session";
  const projectUrl = "https://music.douyin.com/studio/agent?locate_type=music_project&session_id=fixture-project&locate_payload=%7B%22project_id%22%3A%22123%22%7D";
  const releaseUrl = "https://music.douyin.com/console/complete-publish-astra?enter_from=astra";
  const releaseLyrics = "灯下的旧梦\n沿着雨声回来";
  const editedProjectUrl = projectUrl.replace("fixture-project", "edited-project");
  const historicalLyrics = "历史第一行\n历史第二行";
  let manualAuthorized = false;
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  await page.exposeFunction("fixtureCall", (method, input) => {
    calls.push({ method, input });
    if (method === "qishui.studio.settings") return { accountId: input.accountId, songType: input.accountId === "vocal" ? "vocal" : "instrumental",
      promptTemplateId: "account-prompt", voice: "female", region: "global", artistLink: "none" };
    if (method === "promptLibrary.get") return { content: "安静的春雨与木吉他" };
    if (method === "works.page") return { items: [], nextCursor: null };
    if (method === "qishui.studio.releaseFailures") return [{ requestId: "historical", accountId: "miaoxiang-2",
      publicationAccountId: "instrumental", writingMode: "classic", title: "灯灭了字还温", projectUrl,
      releaseLyrics: historicalLyrics, at: "2026-12-13T02:00:00.000Z",
      reason: "QISHUI_RELEASE_COVER_ENTRY_UNAVAILABLE", step: "opening-release", screenshotId: "failure-shot" }];
    if (method === "qishui.studio.generated.list") return [
      { requestId: "classic-source", title: "经典作品", writingMode: "classic", at: 0, projectUrl },
      { requestId: "ai-source", title: "AI 作品", writingMode: "ai", at: 0, conversationUrl },
    ];
    if (method === "qishui.studio.status") {
      if (input.requestId === "manual-execution") return {
        requestId: "manual-execution", title: "灯灭了字还温", projectUrl: editedProjectUrl, releaseUrl,
        ...(manualAuthorized ? { state: "completed", step: "in-review" }
          : { state: "authorization", step: "reviewing-authorization", terms: "本次授权条款" }),
      };
      if (input.accountId === "miaoxiang-2") return { requestId: "candidate-source", step: "candidate-ready",
        state: "candidate_ready", candidateId: "candidate", title: "旧版候选作品" };
      if (input.requestId === "ai-source") return { requestId: "ai-source", step: "ai-conversation-ready",
        state: "completed", conversationUrl, title: "AI 作品" };
      return { requestId: "classic-source", step: "project-link-ready",
        state: "completed", projectUrl, releaseUrl, title: "经典作品" };
    }
    if (method === "qishui.studio.releaseProject" && input.projectUrl === editedProjectUrl)
      return { requestId: "manual-execution", state: "running", step: "opening-release" };
    if (method === "qishui.studio.authorize") {
      manualAuthorized = true;
      return null;
    }
    if (["qishui.studio.releaseProject", "qishui.studio.releaseConversation", "qishui.studio.releaseCandidate"].includes(method)) return null;
    throw Error(`Unexpected fixture request ${method}`);
  });
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<html lang="zh-CN"><div id="root"></div></html>' }) : route.abort());
  await page.goto(url);
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
  const drawer = page.getByRole("dialog", { name: "汽水音乐 · 发行歌曲" });
  const account = drawer.getByLabel("发布账号", { exact: true });
  await expect(account).toBeVisible();
  await expect(account.locator('option[value="vocal"]')).toHaveText("汽水人声");
  await expect(account.locator('option[value="instrumental"]')).toHaveText("汽水纯音乐");
  const release = drawer.getByRole("region", { name: "汽水发行歌曲" });
  await expect(release).toBeVisible();
  const miaoxiangAccount = release.getByLabel("妙响账号");
  await expect(miaoxiangAccount).toHaveValue("miaoxiang");
  await expect(miaoxiangAccount.locator("option")).toHaveText(["选择妙响账号", "妙响账号", "妙响调试账号"]);
  const engineeringLink = release.getByLabel("汽水工程跳转链接");
  await expect(engineeringLink).toHaveValue(projectUrl);
  await expect(release.getByLabel("汽水发布跳转链接", { exact: true })).toHaveCount(0);
  await expect(release.getByLabel("待发行歌曲")).toHaveCount(0);
  const lyrics = release.locator("textarea").and(release.getByRole("textbox", { name: "歌词", exact: true }));
  await lyrics.fill(releaseLyrics);
  const execute = release.getByRole("button", { name: "执行", exact: true });
  const executeAndAuthorize = release.getByRole("button", { name: "同意授权并执行", exact: true });
  await engineeringLink.fill("https://example.com/");
  await expect(execute).toBeDisabled();
  await engineeringLink.fill(editedProjectUrl);
  await execute.click();
  await expect.poll(() => calls.find(call => call.method === "qishui.studio.releaseProject")).toEqual({
    method: "qishui.studio.releaseProject",
    input: { accountId: "miaoxiang", publicationAccountId: "vocal", writingMode: "classic", projectUrl: editedProjectUrl, releaseLyrics },
  });
  const authorization = release.getByRole("region", { name: "歌曲授权确认" });
  await expect(authorization.getByText("《灯灭了字还温》授权条款")).toBeVisible();
  const authorize = authorization.getByRole("button", { name: "同意授权并发布" });
  await expect(authorize).toBeDisabled();
  assert.equal(calls.some(call => call.method === "qishui.studio.authorize"), false);
  await authorization.getByRole("checkbox").check();
  await authorize.click();
  await expect.poll(() => calls.find(call => call.method === "qishui.studio.authorize")).toEqual({
    method: "qishui.studio.authorize", input: { accountId: "miaoxiang", requestId: "manual-execution", confirmed: true },
  });
  await expect(release.getByRole("status").filter({ hasText: "已完成作品上传，审核中" })).toBeVisible();
  await release.getByLabel("汽水发行写歌模式").selectOption("ai");
  const jumpLink = release.getByLabel("跳转链接", { exact: true });
  await expect(jumpLink.locator("option")).toContainText(["选择上游作曲对话", "AI 作品"]);
  await jumpLink.selectOption("ai-source");
  await executeAndAuthorize.click();
  await expect.poll(() => calls.findLast(call => call.method === "qishui.studio.releaseConversation")).toEqual({
    method: "qishui.studio.releaseConversation",
    input: { accountId: "miaoxiang", requestId: "ai-source", publicationAccountId: "vocal",
      conversationUrl, releaseLyrics, confirmAuthorization: true },
  });
  await release.getByText("历史失败记录", { exact: true }).click();
  await expect(release.getByText("灯灭了字还温", { exact: false })).toBeVisible();
  await release.getByRole("button", { name: "填入参数" }).click();
  await expect(miaoxiangAccount).toHaveValue("miaoxiang-2");
  await expect(account).toHaveValue("instrumental");
  await expect(engineeringLink).toHaveValue(projectUrl);
  await expect(lyrics).toHaveValue(historicalLyrics);
  await expect(release.getByLabel("汽水发行写歌模式")).toHaveValue("classic");
  assert.equal(calls.filter(call => call.method === "qishui.studio.releaseProject").length, 1);
  await executeAndAuthorize.click();
  await expect.poll(() => calls.filter(call => call.method === "qishui.studio.releaseProject").at(-1)).toEqual({
    method: "qishui.studio.releaseProject",
    input: { accountId: "miaoxiang-2", publicationAccountId: "instrumental", writingMode: "classic", projectUrl,
      releaseLyrics: historicalLyrics, confirmAuthorization: true },
  });
  await engineeringLink.fill("");
  await lyrics.fill("");
  await execute.click();
  await expect.poll(() => calls.find(call => call.method === "qishui.studio.releaseCandidate")).toEqual({
    method: "qishui.studio.releaseCandidate",
    input: { accountId: "miaoxiang-2", requestId: "candidate-source" },
  });
  await drawer.getByText("发布已有作品", { exact: true }).click();
  const writingMode = drawer.getByRole("combobox", { name: "写歌模式", exact: true });
  await expect(writingMode).toBeVisible();
  await writingMode.selectOption("ai");
  await expect(drawer.getByLabel("汽水发布跳转链接", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 530 });
  await account.selectOption("instrumental");
  await expect(drawer.getByRole("button", { name: "关闭", exact: true })).toBeInViewport();
  assert.equal(await drawer.locator(".scroll-panel-body").evaluate(el => el.scrollWidth - el.clientWidth), 0);
  assert.equal(calls.filter(call => call.method === "qishui.studio.start").length, 0);
});

test("the plan publisher scopes the current contract and requires user confirmation to record submission", async t => {
  const plan = {
    runId: "fixture-run", accountId: "qishui-account", workId: "fixture-work", variant: "B",
    credits: { performer: "计划表演者", composer: "计划曲作者", lyricist: "计划词作者" },
  };
  const data = {
    mode: "production", artists: [],
    accounts: [{ id: plan.accountId, provider: "qishui", name: "计划汽水账号" }, { id: "other", provider: "qishui", name: "其他账号" }],
    works: [{ id: plan.workId, title: "计划作品", alternateTitle: "计划作品 B" }, { id: "other", title: "其他作品" }],
  };
  const { outputFiles } = await build({
    stdin: { resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import QishuiPublisher from './src/renderer/components/QishuiPublisher';
      const root = createRoot(document.getElementById('root'));
      const value = { data: ${JSON.stringify(data)}, call: window.fixtureCall };
      window.fixturePlan = plan => root.render(<Context.Provider value={value}><QishuiPublisher plan={plan} /></Context.Provider>);
      window.fixturePlan(${JSON.stringify(plan)});
    ` },
    bundle: true, write: false,
  });
  const calls = [];
  const contract = { stage: "contract_review", contractText: "计划作品发行合同", contractHash: "a".repeat(64), reviewToken: "review-token" };
  let storedStage = null;
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(2000);
  await page.exposeFunction("fixtureCall", (method, input) => {
    calls.push({ method, input });
    switch (method) {
      case "works.page": return { items: data.works, nextCursor: null };
      case "work.read": return data.works.find(work => work.id === input.id);
      case "publish.qishui.status": return storedStage;
      case "publish.qishui.fill": return storedStage = { stage: "form_ready" };
      case "publish.qishui.authorization": return storedStage = { stage: "authorization" };
      case "publish.qishui.contract": return contract;
      case "publish.qishui.accept": return storedStage = { stage: "verification_required" };
      case "planCenter.qishuiSubmitted": return { recorded: true };
      default: throw Error(`Unexpected fixture request ${method}`);
    }
  });
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(url);
  await page.addScriptTag({ content: outputFiles[0].text });
  const disclosure = page.locator("summary");
  const open = async () => {
    if (await disclosure.evaluate(el => !el.parentElement.open)) await disclosure.click();
  };
  await open();
  await expect(page.getByText("计划汽水账号", { exact: true })).toBeVisible();
  await expect(page.getByText("计划作品 B", { exact: true })).toBeVisible();
  await expect(page.getByText("其他账号", { exact: true })).toHaveCount(0);
  await expect(page.getByText("其他作品", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("表演者", { exact: true })).toHaveValue("计划表演者");
  await expect(page.getByLabel("曲作者", { exact: true })).toHaveValue("计划曲作者");
  await expect(page.getByLabel("词作者", { exact: true })).toHaveValue("计划词作者");
  assert.equal(await page.getByLabel("表演者", { exact: true }).isEditable(), false);
  await expect(page.getByRole("checkbox", { name: "AI 创作", exact: true })).toHaveCount(0);

  const upload = page.getByRole("button", { name: "填写并上传到官网" });
  const record = page.getByRole("button", { name: "记录官网已提交" });
  await expect(record).toHaveCount(0);
  await page.getByRole("button", { name: "读取任务记录" }).click();
  await upload.click();
  await page.getByRole("button", { name: "进入授权作品并选择模式" }).click();
  const readContract = page.getByRole("button", { name: "读取当次合同" });
  await readContract.click();
  await expect(page.getByText(contract.contractText, { exact: true })).toBeVisible();
  await expect(record).toHaveCount(0);
  const accept = page.getByRole("button", { name: "接受本次合同并等待验证码" });
  await expect(accept).toBeDisabled();
  await page.getByRole("checkbox", { name: /我已核对本次作品/ }).check();
  await accept.click();
  await expect(record).toBeDisabled();
  await page.getByRole("checkbox", { name: /我已在官网完成验证码验证并提交/ }).check();
  await record.click();
  await expect(page.getByRole("status")).toHaveText("用户已记录官网提交");
  await expect(upload).toHaveCount(0);

  const scope = { accountId: "qishui-account", workId: "fixture-work", planRunId: "fixture-run" };
  assert.deepEqual(calls.filter(call => call.method === "work.read"), [{ method: "work.read", input: { id: plan.workId } }]);
  assert.deepEqual(calls.filter(call => call.method !== "works.page" && call.method !== "work.read"), [
    { method: "publish.qishui.status", input: scope },
    { method: "publish.qishui.fill", input: { ...scope, variant: "B", writingMode: "classic", performer: "计划表演者", composer: "计划曲作者", lyricist: "计划词作者", ai: true, aiTool: "其他" } },
    { method: "publish.qishui.authorization", input: { ...scope, mode: "exclusive_agency" } },
    { method: "publish.qishui.contract", input: scope },
    { method: "publish.qishui.accept", input: { ...scope, contractHash: contract.contractHash, reviewToken: contract.reviewToken, confirmed: true } },
    { method: "planCenter.qishuiSubmitted", input: { accountId: "qishui-account", workId: "fixture-work", runId: "fixture-run", confirmed: true } },
  ]);

  await page.evaluate(plan => window.fixturePlan({ ...plan, runId: "next-run" }), plan);
  await expect(page.getByRole("status")).toHaveText("待处理");
  await open();
  await expect(upload).toBeVisible();
  await expect(record).toHaveCount(0);
  await page.evaluate(plan => window.fixturePlan({ ...plan, runId: "next-run", submitted: true }), plan);
  await expect(page.getByRole("status")).toHaveText("用户已记录官网提交");
  await expect(upload).toHaveCount(0);
});
