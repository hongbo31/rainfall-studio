import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";
import { scrollWithPinnedClose } from "./fixtures/pinned-close.mjs";

const project = path.resolve(import.meta.dirname, "..");
const account = { id: "creation-account", name: "离线创作账号", provider: "yourmusic" };
const artist = {
  id: "fixture-artist", name: "离线双歌手艺人", accountId: account.id, accountLocalArtist: true,
  defaults: { voice: "female" },
  profile: { singer: "甲歌手", gender: "female", voicePersona: "清亮", lyricist: "词作者", composer: "曲作者", contractMode: "exclusive" },
  secondSinger: { name: "乙歌手", gender: "male", voicePersona: "低沉" },
};

test("center queries isolate selections and pause hidden polling", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React, { useMemo, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { useCenterQuery } from './src/renderer/use-center-query';
      window.reads = [];
      let release;
      window.releaseA = () => release('late A');
      function Fixture() {
        const [id, select] = useState('A');
        const load = useMemo(() => () => {
          window.reads.push(id);
          if (id === 'A') return new Promise(resolve => { release = resolve; });
          if (window.blockB) {
            window.blockB = false;
            return new Promise(resolve => { window.releaseB = (value = id) => resolve(value); });
          }
          return window.failB ? Promise.reject(Error('暂时无法读取')) : Promise.resolve(id);
        }, [id]);
        const query = useCenterQuery(load);
        return <><button onClick={() => select('B')}>切换 B</button>
          <button onClick={query.refresh}>刷新</button><p>{query.value}</p>
          {query.error && <div role="alert">{query.error.message}</div>}</>;
      }
      createRoot(document.body).render(<Fixture />);
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  await page.addScriptTag({ content: outputFiles[0].text });
  const reads = () => page.evaluate(() => window.reads);
  await expect.poll(reads).toEqual(["A"]);
  await page.getByRole("button", { name: "切换 B" }).click();
  await expect(page.getByText("B", { exact: true })).toBeVisible({ timeout: 1500 });
  await page.evaluate(() => window.releaseA());
  await expect(page.getByText("late A", { exact: true })).toHaveCount(0);
  assert.deepEqual(await reads(), ["A", "B"]);

  const visibility = state => page.evaluate(state => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  await visibility("hidden");
  await page.clock.runFor(12_000);
  assert.deepEqual(await reads(), ["A", "B"]);
  await page.evaluate(() => { window.failB = true; });
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByRole("alert")).toHaveText("暂时无法读取");
  await expect(page.getByText("B", { exact: true })).toBeVisible();
  assert.deepEqual(await reads(), ["A", "B", "B"]);
  await page.evaluate(() => { window.failB = false; });
  await visibility("visible");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect.poll(reads).toEqual(["A", "B", "B", "B"]);

  await page.evaluate(() => { window.blockB = true; });
  const refresh = page.getByRole("button", { name: "刷新" });
  await refresh.click();
  await expect.poll(async () => (await reads()).length).toBe(5);
  await refresh.evaluate(button => { button.click(); button.click(); });
  assert.equal((await reads()).length, 5);
  await page.evaluate(() => window.releaseB());
  await expect.poll(async () => (await reads()).length).toBe(6);

  await page.evaluate(() => { window.blockB = true; });
  await refresh.click();
  await expect.poll(async () => (await reads()).length).toBe(7);
  await visibility("hidden");
  await visibility("visible");
  await visibility("hidden");
  await page.evaluate(() => window.releaseB("B 已收到"));
  await page.clock.runFor(12_000);
  assert.equal((await reads()).length, 7);
  await expect(page.getByText("B 已收到", { exact: true })).toBeVisible();
  await visibility("visible");
  await expect.poll(async () => (await reads()).length).toBe(8);
});

test("center query hooks share same-key reads across mounted components", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React, { useCallback } from 'react';
      import { createRoot } from 'react-dom/client';
      import { useCenterQuery } from './src/renderer/use-center-query';
      window.readCount = 0;
      window.releaseRead = undefined;
      function Panel({ label }) {
        const load = useCallback(() => {
          window.readCount++;
          return new Promise(resolve => { window.releaseRead = () => resolve('shared value'); });
        }, []);
        const query = useCenterQuery(load, { key: 'shared-center-dashboard', interval: 0 });
        return <p>{label}: {query.value ?? 'loading'}</p>;
      }
      createRoot(document.body).render(<><Panel label="one"/><Panel label="two"/></>);
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent("<!doctype html><body></body>");
  await page.addScriptTag({ content: outputFiles[0].text });
  await expect.poll(() => page.evaluate(() => window.readCount)).toBe(1);
  await page.evaluate(() => window.releaseRead());
  await expect(page.getByText("one: shared value")).toBeVisible();
  await expect(page.getByText("two: shared value")).toBeVisible();
  assert.equal(await page.evaluate(() => window.readCount), 1);
});

test("the workflow editor exposes a count and a canvas", async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { Context } from './src/renderer/context';
      import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
      export default (data, initial) => renderToStaticMarkup(
        <Context.Provider value={{ data }}>
          <PlanWorkflowForm initial={initial} busy={false} error="" onClose={() => {}} onSave={() => {}} />
        </Context.Provider>
      );
    ` },
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  });
  const compiled = { exports: {} };
  compileFunction(outputFiles[0].text, ["module", "exports", "require"])(
    compiled, compiled.exports, createRequire(import.meta.url),
  );
  const data = { accounts: [account], accountLocalArtists: [artist] };
  const render = compiled.exports.default;
  const html = render(data);
  assert.match(html, /歌曲生成次数/);
  assert.match(html, /aria-label="工作流程画布"/);
  const legacy = render({ ...data, accounts: [{ ...account, provider: "netease" }] }, {
    id: "legacy", title: "旧工作流程", artistId: artist.id, count: 1, enabled: false,
    workflow: { accountId: account.id, platform: "netease", mode: "musician", inspiration: "", maxRewrites: 3 },
    outputs: { lyrics: true, music: true, cover: true }, music: { route: "pule", versionPolicy: "first", consent: true },
  });
  assert.match(legacy, /aria-label="断开连接"/);
  const studioNode = "music:qishui_studio";
  const qishuiAccount = { ...account, provider: "qishui" };
  const qishui = (linked) => render({ ...data, accounts: [qishuiAccount] }, {
    id: "qishui-plan", title: "汽水计划", count: 1, enabled: false,
    workflow: { accountId: qishuiAccount.id, platform: "qishui", mode: "musician", maxRewrites: 3,
      graph: linked ? { nodes: ["lyrics", studioNode], edges: [{ from: "lyrics", to: studioNode }] }
        : { nodes: [studioNode], edges: [] },
      qishuiStudio: { creationMode: "professional", inspiration: "", style: "旧风格", lyrics: "旧歌词" } },
    outputs: { lyrics: linked, music: true, cover: false }, music: { route: "manual" },
  });
  const linked = qishui(true);
  const palette = label => linked.match(new RegExp(`role="group" aria-label="${label}">(.*?)</div></div>`))?.[1] ?? "";
  assert.match(palette("发布平台"), /汽水音乐/u);
  assert.match(palette("歌曲生成"), /妙响 · 生成歌曲/u);
  assert.match(linked, /<select[^>]+aria-label="歌词"[^>]*>.*<option value="lyrics" selected="">歌词<[/]option><[/]select>/u);
  assert.match(linked, /<select[^>]+aria-label="风格描述"[^>]*>.*<option value="style" selected="">风格描述<[/]option>/u);
  assert.doesNotMatch(linked, /旧歌词|旧风格/u);
  assert.match(qishui(false), /旧歌词/u);
  assert.match(qishui(false), /旧风格/u);
});

test("a platform closed after the palette loaded cannot be clicked or dragged into the workflow", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
      import { workflowNodesCatalog } from './src/shared/platform-directory';
      const policy = enabled => ({ required: true, policy: {
        protocolVersion: 1, policyRevision: enabled ? 1 : 2,
        modules: { plans: { enabled: true } },
        platforms: { netease_tianyin: { enabled } }, accounts: {},
      } });
      window.platformOpen = false;
      window.policyChecks = 0;
      window.rainfall = { call: async () => {
        ++window.policyChecks;
        return { ok:true, value:policy(window.platformOpen) };
      } };
      function Fixture() {
        const [message, notify] = useState('');
        const data = { mode:'simulation', accounts:[],
          platformWorkflow:{ nodes:workflowNodesCatalog, profiles:[], defaults:{} } };
        return <Context.Provider value={{ data, membershipPolicy: policy(true), call:async()=>[], notify }}>
          <output>{message}</output>
          <PlanWorkflowForm busy={false} error="" onClose={()=>{}} onSave={()=>{}} />
        </Context.Provider>;
      }
      createRoot(document.body).render(<Fixture />);
    ` }, bundle:true, write:false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  const node = page.getByRole("group", { name: "流程模块" }).getByRole("button", { name: "网易天音", exact:true });
  const canvas = page.getByRole("group", { name: "工作流程画布" });
  await node.click();
  await expect(page.getByRole("status").filter({ hasText: "该功能还未开发完成" })).toBeVisible();
  await expect(canvas.getByText("网易天音", { exact:true })).toHaveCount(0);

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await node.dispatchEvent("dragstart", { dataTransfer });
  await expect(canvas).toHaveClass(/is-droppable/);
  await canvas.dispatchEvent("drop", { dataTransfer });
  await expect.poll(() => page.evaluate(() => window.policyChecks)).toBe(2);
  await expect(canvas.getByText("网易天音", { exact:true })).toHaveCount(0);

  await page.evaluate(() => { window.platformOpen = true; });
  await node.click();
  await expect(canvas.getByText("网易天音", { exact:true })).toBeVisible();
});

async function openQishuiPlanEditor(t) {
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
      import { workflowNodesCatalog } from './src/shared/platform-directory';
      const root = createRoot(document.body);
      import { defaultNeteaseTemplate } from './src/shared/netease-album';
      const cloudId = '12345678-1234-4123-8123-123456789012';
      const cloudStyle = { id:'12345678-1234-4123-8123-123456789013', accountId:cloudId, name:'网易 A/B 测试', revision:2,
        defaults:{ voice:'instrumental', neteaseAlbum:{...defaultNeteaseTemplate, name:'网易双版本模板', aName:'甲', bName:'乙',
          album:'测试专辑', description:'测试描述', genres:['民谣'], ai:'否' } } };
      const accounts = [{ id:cloudId, name:'本地验证网易', provider:'netease' }, { id: 'first', name: '汽水首选账号', provider: 'qishui' },
        { id: 'second', name: '汽水备用账号', provider: 'qishui' },
        { id: 'third', name: '妙响生成账号', provider: 'miaoxiang' },
        { id: 'publish', name: '素素', provider: 'fanqie' }];
      window.fanqieRoster = [
        { id: 'folder', name: '歌手甲', accountId: 'publish', profile: { singer: '甲歌手' }, revision: 1, lyricStyleId: '粤语流行·46-60岁' },
        { id: 'custom', name: '歌手乙', accountId: 'publish', revision: 1, promptTemplateId: 'override' },
      ];
      const prompts = [{ id: 'default', name: '账号引擎', content: '账号提示词' },
        { id: 'backup', name: '备用账号引擎', content: '备用账号提示词' },
        { id: 'override', name: '计划引擎', content: '计划独立提示词' },
        { id: 'unassigned', name: '全局未绑定提示词', content: '未绑定内容' }];
      const data = { accounts, platformConfigurations: [{ target: 'qishui', accountId: 'first' }],
        platformWorkflow: { nodes: workflowNodesCatalog,
          profiles: [{ id: 'qishui-text', kind: 'text', providerId: 'deepseek', label: '计划文本 API', modelId: 'deepseek-test', textPricing: {} }],
          defaults: { text: 'qishui-text' } } };
      const call = async (method, input) => {
        if (method === 'accountLocalArtist.list' && input.accountId === cloudId) return [cloudStyle];
        if (method === 'accountLocalArtist.read' && input.id === cloudStyle.id) return cloudStyle;
        if (method === 'accountLocalArtist.list') return input.accountId === 'publish' ? window.fanqieRoster : [];
        if (method === 'accountLocalArtist.read') return window.fanqieRoster.find(row => row.id === input.id) ?? null;
        if (method === 'promptLibrary.list') return prompts.map(row => row.id === 'override' && window.currentPromptName
          ? { ...row, name: window.currentPromptName } : row);
        if (method === 'promptLibrary.get') return prompts.find(prompt => prompt.id === input.id);
        if (method === 'qishui.studio.styles.list') {
          const first = input.accountId === 'first';
          const settings = { accountId: input.accountId, promptTemplateId: first ? 'default' : 'backup',
            songType: first ? 'vocal' : 'instrumental', region: first ? 'global' : 'mainland', artistLink: 'none', voice: 'female' };
          return [{ id: input.accountId, isDefault: true, name: first ? '账号引擎' : '备用账号引擎', settings },
            { id: first ? 'first-style' : 'studio-style', name: first ? '国风风格' : '电音风格',
              settings: { ...settings, region: 'china', promptTemplateId: first ? 'default' : 'override' } }];
        }
        return [];
      };
      window.renderQishuiPlan = initial => root.render(<Context.Provider value={{ data, call }}>
        <PlanWorkflowForm key={initial?.id ?? 'new'} initial={initial} busy={false} error=""
          onClose={() => {}} onSave={plan => { window.savedPlan = plan; }} />
      </Context.Provider>);
      window.renderQishuiPlan();
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: "<!doctype html><body></body>" }) : route.abort());
  await page.goto(url);
  await page.addStyleTag({ path: path.join(project, "src/renderer/plan-center.css") });
  await page.addScriptTag({ content: outputFiles[0].text });
  return page;
}

test("Fanqie plan template names follow the published account across midnight and reopening the selector", async t => {
  const page = await openQishuiPlanEditor(t);
  await page.clock.install({ time: await page.evaluate(() => new Date(2026, 11, 24, 23, 59, 30).getTime()) });
  await page.getByLabel("名称", { exact: true }).fill("素素_番茄音乐_");
  await page.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("fanqie");
  const styles = page.getByLabel("风格模板", { exact: true });
  await expect(styles.locator("option")).toHaveText(["选择风格模板", "粤语流行·46-60岁", "计划引擎"]);
  await styles.selectOption("custom");
  await page.getByLabel("歌曲生成次数", { exact: true }).fill("6");
  await page.evaluate(() => {
    window.currentPromptName = "改名后的引擎";
    window.fanqieRoster[0].lyricStyleId = "国风古风·通用";
    window.fanqieRoster[0].revision++;
  });
  await page.clock.fastForward(40_000);
  await expect(styles.locator("option")).toHaveText(["选择风格模板", "国风古风·通用", "改名后的引擎"]);
  await expect(styles).toHaveValue("custom");
  await expect(page.getByLabel("名称", { exact: true })).toHaveValue("素素_番茄音乐_");
  await expect(page.getByLabel("歌曲生成次数", { exact: true })).toHaveValue("6");
  await page.evaluate(() => { window.currentPromptName = "当日更新"; });
  await styles.focus();
  await expect(styles.locator("option:checked")).toHaveText("当日更新");
});

test("妙响联动网易云只用本轮素材，隐藏单曲图像和手填目录", async t=>{
  const page = await openQishuiPlanEditor(t);
  const palette = page.getByRole("group",{name:"流程模块"});
  await page.getByRole("combobox",{name:"发布平台",exact:true}).selectOption("netease");
  await palette.getByRole("button",{name:"妙响 · 生成歌曲", exact:true}).click();
  await page.getByLabel("网易云音乐风格模板").selectOption({label:"网易 A/B 测试"});
  await page.getByLabel("名称",{exact:true}).fill("网易双版本联动");
  await page.getByLabel("灵感",{exact:true}).fill("测试");
  await page.getByLabel("歌名一",{exact:true}).fill("甲");
  await page.getByLabel("歌名二",{exact:true}).fill("乙");
  await expect(page.getByLabel("妙响封面图像服务")).toHaveCount(0);
  await palette.getByRole("button",{name:"网易云音乐",exact:true}).click();
  await page.getByRole("button",{name:"妙响 · 生成歌曲输出",exact:true}).click({timeout:1800});
  await page.getByRole("button",{name:"网易云音乐输入",exact:true}).click({timeout:1800});
  await expect(page.getByLabel("歌曲上传地址")).toHaveCount(0);
  await page.getByRole("button",{name:"保存计划",exact:true}).click({timeout:3200});
  const plan=await page.evaluate(()=>window.savedPlan);
  assert.equal(plan.workflow.qishuiStudio.coverImage,undefined);
  assert.equal(plan.workflow.qishuiStudio.publication.platform,"netease");
  assert.equal(plan.workflow.publications[0].neteaseTemplateId,plan.workflow.qishuiStudio.publication.artistId);
  assert.equal(plan.outputs.cover,false);
});

test("网易云独立节点选择账号范围内模板，粘贴目录后保存重开", async t=>{
  const page = await openQishuiPlanEditor(t);
  const palette = page.getByRole("group",{ name:"流程模块" });
  await page.getByLabel("名称",{ exact:true }).fill("网易云计划");
  await palette.getByRole("button",{ name:"网易云音乐", exact:true }).click();
  const templates = page.getByLabel("网易云音乐风格模板");
  await expect(templates.locator("option:checked")).toHaveText("网易 A/B 测试");
  const directory = page.getByLabel("歌曲上传地址");
  const save = page.getByRole("button",{ name:"保存计划",exact:true });
  await expect(save).toBeDisabled();
  await directory.fill(project);
  await expect(save).toBeEnabled();
  await save.click();
  const plan = await page.evaluate(()=>window.savedPlan);
  assert.equal(plan.workflow.publications[0].neteaseUploadDirectory,project);
  assert.equal(plan.outputs.cover,false);
  await page.evaluate(plan=>window.renderQishuiPlan(plan),plan);
  await page.getByRole("button",{name:"配置网易云音乐",exact:true}).click();
  await expect(directory).toHaveValue(project);
  await expect(templates.locator("option:checked")).toHaveText("网易 A/B 测试");
});

test("妙响计划把发布账号和风格模板相邻展示，切换节点时保持选择", async t => {
  const page = await openQishuiPlanEditor(t);
  const header = page.locator(".plan-workflow-basics");
  const palette = page.getByRole("group", { name: "流程模块" });
  await header.getByLabel("发布平台", { exact: true }).selectOption("fanqie");
  await header.getByLabel("风格模板", { exact: true }).selectOption("folder");
  await palette.getByRole("button", { name: "妙响 · 生成歌曲", exact: true }).click();
  const styles = header.getByRole("combobox", { name: "番茄音乐风格模板" });
  await expect(styles).toHaveValue("folder");
  await expect(page.locator(".plan-workflow-node-settings").getByRole("combobox", { name: /风格模板/ })).toHaveCount(0);
  const labels = await header.locator(":scope > label").evaluateAll(rows => rows.map(row => row.firstChild.textContent));
  assert.deepEqual(labels, ["名称", "发布平台", "发布账号", "风格模板", "歌曲生成次数"]);
  await page.setViewportSize({ width: 1280, height: 800 });
  const positions = await header.locator(":scope > label").evaluateAll(rows => rows.map(row => row.getBoundingClientRect().top));
  assert.equal(new Set(positions).size, 1);
  await palette.getByRole("button", { name: "AI作词", exact: true }).click();
  await page.getByRole("button", { name: "配置AI作词", exact: true }).click();
  await expect(styles).toHaveValue("folder");
  await expect(page.getByRole("group", { name: "风格模板参考" })).toContainText("粤语流行·46-60岁");
  await styles.selectOption("custom");
  await expect(page.getByRole("group", { name: "风格模板参考" })).toHaveCount(0);
  await page.getByRole("button", { name: "配置妙响 · 生成歌曲", exact: true }).click();
  await expect(styles).toHaveValue("custom");
  await page.getByLabel("妙响写歌模式").selectOption("ai");
  await expect(page.getByRole("group", { name: "风格模板参考" })).toHaveCount(0);
  await styles.selectOption("folder");
  await expect(page.getByRole("group", { name: "风格模板参考" })).toContainText("粤语流行·46-60岁");
  await page.setViewportSize({ width: 600, height: 760 });
  await expect(styles).toBeVisible();
  assert.ok(await header.evaluate(root => root.scrollWidth <= root.clientWidth + 1));
});

test("Miaoxiang uses the Fanqie publication template label and retains its original artist ID", async t => {
  const page = await openQishuiPlanEditor(t);
  const platform = page.getByRole("combobox", { name: "发布平台", exact: true });
  await platform.selectOption("qishui");
  await page.getByRole("group", { name: "流程模块" }).getByRole("button", { name: "妙响 · 生成歌曲", exact: true }).click();
  await platform.selectOption("fanqie");
  const styles = page.getByRole("combobox", { name: "番茄音乐风格模板" });
  await expect(styles.locator("option")).toHaveText(["选择风格模板", "粤语流行·46-60岁", "计划引擎"]);
  await styles.selectOption("folder");
  await expect(styles).toHaveValue("folder");
  await expect(page.getByText("甲歌手", { exact: true }).first()).toBeVisible();
});

test("Qishui plan editor only offers the selected account's styles and restores their settings", async t => {
  const page = await openQishuiPlanEditor(t);
  await page.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("qishui");
  await page.getByRole("group", { name: "流程模块" }).getByRole("button", { name: "妙响 · 生成歌曲", exact: true }).click();
  await page.getByLabel("妙响生成账号", { exact: true }).selectOption("third");
  await page.getByLabel("妙响发布账号", { exact: true }).selectOption("first");
  const prompt = page.locator(".plan-workflow-basics").getByLabel("汽水音乐风格模板", { exact: true });
  await expect(page.getByLabel("艺人信息", { exact: true })).toHaveCount(0);
  await expect(prompt.locator("option")).toHaveText(["选择风格模板", "账号引擎", "国风风格"]);
  await expect(prompt.locator("option:checked")).toHaveText("账号引擎");
  await expect(page.getByText("全球", { exact: true })).toBeVisible();
  await page.getByText("查看风格模版", { exact: true }).click();
  await expect(page.getByLabel("提示词内容", { exact: true })).toHaveValue("账号提示词");
  await prompt.selectOption({ label: "国风风格" });
  await expect(page.getByText("中国（含港澳台）", { exact: true })).toBeVisible();
  await page.getByLabel("妙响发布账号", { exact: true }).selectOption("second");
  await expect(prompt).toHaveValue("second");
  await expect(prompt.locator("option:checked")).toHaveText("备用账号引擎");
  await expect(prompt.locator("option")).toHaveText(["选择风格模板", "备用账号引擎", "电音风格"]);
  await expect(page.getByText("中国大陆", { exact: true })).toBeVisible();
  await prompt.selectOption({ label: "电音风格" });
  await expect(page.getByText("中国（含港澳台）", { exact: true })).toBeVisible();
  await page.getByLabel("名称", { exact: true }).fill("汽水测试计划");
  await page.getByLabel("灵感", { exact: true }).fill("一个晴天");
  await page.getByLabel("歌名一", { exact: true }).fill("测试甲曲");
  await page.getByLabel("歌名二", { exact: true }).fill("测试乙曲");
  const autoAuthorize = page.getByRole("checkbox", { name: "允许本计划自动同意汽水歌曲授权并提交审核" });
  await expect(autoAuthorize).toHaveCount(0);
  await page.getByRole("button", { name: "保存计划", exact: true }).click();
  const saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.workflow.accountId, "third");
  assert.equal(saved.workflow.qishuiStudio.publication.styleTemplateId, "studio-style");
  assert.equal(saved.workflow.qishuiStudio.promptTemplateId, undefined);
  assert.equal(saved.workflow.qishuiStudio.inspiration, "一个晴天");
  assert.equal(saved.workflow.qishuiStudio.inputs, undefined);
  assert.equal(Object.hasOwn(saved.workflow.qishuiStudio, "autoAuthorize"), false);
  await page.evaluate(plan => window.renderQishuiPlan(plan), { ...saved, workflow: { ...saved.workflow,
    qishuiStudio: { ...saved.workflow.qishuiStudio, autoAuthorize: false } } });
  await expect(page.getByRole("dialog", { name: "编辑计划" })).toBeVisible();
  await expect(autoAuthorize).toHaveCount(0);
  await expect(prompt.locator("option:checked")).toHaveText("电音风格");
  await page.getByText("查看风格模版", { exact: true }).click();
  await expect(page.getByLabel("提示词内容", { exact: true })).toHaveValue("计划独立提示词");

  const withLegacyPrompt = promptTemplateId => ({ ...saved, id: promptTemplateId, workflow: { ...saved.workflow,
    qishuiStudio: { ...saved.workflow.qishuiStudio, styleTemplateId: undefined, promptTemplateId } } });
  await page.evaluate(plan => window.renderQishuiPlan(plan), withLegacyPrompt("override"));
  await expect(prompt.locator("option:checked")).toHaveText("电音风格");
  await page.evaluate(plan => window.renderQishuiPlan(plan), withLegacyPrompt("unassigned"));
  await expect(prompt.locator("option:checked")).toHaveText("电音风格");
  const save = page.getByRole("button", { name: "保存计划", exact: true });
  await expect(save).toBeEnabled();
});

test("Qishui plan editor chooses upstream fields and saves the active mappings", async t => {
  const page = await openQishuiPlanEditor(t);
  const palette = page.getByRole("group", { name: "流程模块", exact: true });
  const canvas = page.getByLabel("工作流程画布", { exact: true });
  const save = page.getByRole("button", { name: "保存计划", exact: true });
  const configureQishui = canvas.getByRole("button", { name: "配置妙响 · 生成歌曲", exact: true });
  const config = page.getByRole("group", { name: "妙响 · 生成歌曲节点配置", exact: true });
  const mode = config.getByRole("combobox", { name: "创作模式", exact: true });
  const titleA = config.getByRole("combobox", { name: "歌名一", exact: true });
  const titleB = config.getByRole("combobox", { name: "歌名二", exact: true });
  const inspiration = config.getByRole("combobox", { name: "灵感", exact: true });
  const lyrics = config.getByRole("combobox", { name: "歌词", exact: true });
  const style = config.getByRole("combobox", { name: "风格描述", exact: true });
  const fieldOptions = ["选择上游字段", "歌名一", "歌名二", "风格描述", "歌词"];
  const connect = async () => {
    await canvas.getByRole("button", { name: "AI作词输出", exact: true }).click();
    await canvas.getByRole("button", { name: "妙响 · 生成歌曲输入", exact: true }).click();
    await configureQishui.press("Enter");
  };

  await page.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("qishui");
  await page.getByLabel("名称", { exact: true }).fill("汽水手动选字段");
  await palette.getByRole("button", { name: "妙响 · 生成歌曲", exact: true }).click();
  await page.getByLabel("妙响生成账号", { exact: true }).selectOption("third");
  await page.getByLabel("妙响发布账号", { exact: true }).selectOption("first");
  await palette.getByRole("button", { name: "AI作词", exact: true }).click();
  await connect();
  await expect(inspiration.locator("option")).toHaveText(fieldOptions, { timeout: 1800 });
  await expect(inspiration).toHaveValue("");
  await expect(save).toBeDisabled();
  await canvas.getByRole("button", { name: "配置AI作词", exact: true }).click();
  await expect(page.getByText("请在妙响生成节点选择上游字段。", { exact: true })).toBeVisible();
  await configureQishui.press("Enter");
  await titleA.selectOption("title");
  await titleB.selectOption("alternateTitle");
  await inspiration.selectOption("alternateTitle");
  await expect(save).toBeEnabled();
  await save.click();
  let saved = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(saved.workflow.qishuiStudio.inputs, { title: "title", alternateTitle: "alternateTitle", inspiration: "alternateTitle" });

  await mode.selectOption("professional");
  await expect(lyrics.locator("option")).toHaveText(fieldOptions);
  await expect(style.locator("option")).toHaveText(fieldOptions);
  await expect(lyrics).toHaveValue("");
  await expect(style).toHaveValue("");
  await lyrics.selectOption("alternateTitle");
  await expect(save).toBeDisabled();
  await style.selectOption("title");
  await configureQishui.press("ArrowRight");
  await expect(lyrics).toHaveValue("alternateTitle");
  await expect(style).toHaveValue("title");
  await save.click();
  saved = await page.evaluate(() => window.savedPlan);
  assert.deepEqual(saved.workflow.qishuiStudio.inputs, { title: "title", alternateTitle: "alternateTitle", lyrics: "alternateTitle", style: "title" });

  await page.evaluate(plan => window.renderQishuiPlan(plan), saved);
  await expect(page.getByRole("dialog", { name: "编辑计划" })).toBeVisible();
  await expect(lyrics).toHaveValue("alternateTitle");
  await expect(style).toHaveValue("title");
  await canvas.getByRole("button", { name: "断开连接", exact: true }).click();
  await expect(config.getByRole("textbox", { name: "风格描述", exact: true })).toBeVisible();
  await connect();
  await expect(lyrics).toHaveValue("");
  await expect(style).toHaveValue("");
  await expect(save).toBeDisabled();

  await lyrics.selectOption("lyrics");
  await style.selectOption("lyrics");
  await page.getByLabel("妙响发布账号", { exact: true }).selectOption("second");
  await expect(page.getByText("纯音乐", { exact: true }).first()).toBeVisible();
  await expect(lyrics).toHaveCount(0);
  await expect(style.locator("option")).toHaveText(fieldOptions.slice(0, -1));
  await expect(style).toHaveValue("");
  await expect(save).toBeDisabled();
  await titleA.selectOption("title");
  await titleB.selectOption("alternateTitle");
  await style.selectOption("style");
  await save.click();
  saved = await page.evaluate(() => window.savedPlan);
  assert.equal(saved.songType, "instrumental");
  assert.deepEqual(saved.workflow.qishuiStudio.inputs, { title: "title", alternateTitle: "alternateTitle", style: "style" });
});

test("the workflow editor can create and edit a plan at the 100-round limit", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlanWorkflowForm from './src/renderer/components/PlanWorkflowForm';
      import { workflowNodesCatalog } from './src/shared/platform-directory';
      const root = createRoot(document.body);
      window.renderEditor = (account, artist, initial, otherAccount) => {
        window.currentArtist = artist;
        window.artistReads = [];
        const data = { accounts: otherAccount ? [account, otherAccount] : [account], accountLocalArtists: [artist],
          platformWorkflow: { nodes: workflowNodesCatalog, profiles: [], defaults: {} } };
        const onSave = plan => { window.savedPlan = plan; };
        root.render(<Context.Provider value={{ data, call: async (method, input) => {
          if (method === 'accountLocalArtist.list') {
            window.lastArtistRosterRead = input;
            window.artistReads.push({ method, input });
            return !input.accountId || input.accountId === window.currentArtist.accountId ? [window.currentArtist] : [];
          }
          if (method === 'accountLocalArtist.read') {
            window.artistReads.push({ method, input });
            const control = window.nextArtistRead;
            window.nextArtistRead = undefined;
            if (control === 'fail') throw new Error('暂时无法读取艺人');
            if (control === 'hold') return new Promise(resolve => {
              window.releaseArtistRead = () => resolve(window.currentArtist);
            });
            return input.id === artist.id ? window.currentArtist : null;
          }
          return [];
        } }}>
          <PlanWorkflowForm key={initial?.id ?? 'new'} initial={initial} busy={false} error=""
            onClose={() => {}} onSave={onSave} />
        </Context.Provider>);
      };
    ` },
    bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: "<!doctype html><body></body>" })
    : route.abort());
  await page.goto(url);
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.evaluate(({ account, artist }) => window.renderEditor(account, artist), { account, artist });
  const create = page.getByRole("dialog", { name: "新建计划", exact: true });
  await create.getByLabel("名称", { exact: true }).fill("百轮创作");
  await create.getByLabel("艺人信息", { exact: true }).selectOption(artist.id);
  const palette = create.getByRole("group", { name: "流程模块" });
  await palette.getByRole("button", { name: "AI作词", exact: true }).click();
  await palette.getByRole("button", { name: "创作中心", exact: true }).click();
  await create.getByRole("button", { name: "AI作词输出", exact: true }).press("Enter");
  await create.getByRole("button", { name: "创作中心输入", exact: true }).press("Enter");
  const count = create.getByLabel("歌曲生成次数", { exact: true });
  const save = create.getByRole("button", { name: "保存计划", exact: true });
  await expect(count).toHaveAttribute("max", "100");
  await expect(count).toHaveValue("1");
  for (const invalid of ["101", "2.5", "0"]) {
    await count.fill(invalid);
    await expect(save).toBeDisabled();
    await expect(create.getByText("歌曲生成次数须为 1 到 100 的整数。")).toBeVisible();
  }
  await count.fill("100");
  await save.click();
  assert.equal(await page.evaluate(() => window.savedPlan.count), 100);
  await page.evaluate(({ account, artist }) => window.renderEditor(account, artist, window.savedPlan), { account, artist });
  const edit = page.getByRole("dialog", { name: "编辑计划", exact: true });
  const editCount = edit.getByLabel("歌曲生成次数", { exact: true });
  await expect(editCount).toHaveValue("100");
  await editCount.fill("99");
  await editCount.fill("100");
  await edit.getByLabel("名称", { exact: true }).fill("百轮创作已编辑");
  await edit.getByRole("button", { name: "保存计划", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => [window.savedPlan.title, window.savedPlan.count]), ["百轮创作已编辑", 100]);

  await t.test("a scoped legacy plan keeps its previously selected unbound artist", async () => {
    await page.evaluate(({ account, artist }) => window.renderEditor({ ...account, provider: "fanqie" },
      { ...artist, accountId: undefined }, { ...window.savedPlan, id: "legacy-scoped", title: "旧账号计划",
        workflow: { ...window.savedPlan.workflow, platform: "fanqie" } }), { account, artist });
    await expect.poll(() => page.evaluate(() => window.lastArtistRosterRead)).toEqual({ accountId: account.id });
    const retained = edit.getByRole("combobox", { name: "风格模板", exact: true });
    await expect(retained).toHaveValue(artist.id);
    await expect(retained.locator("option:checked")).toHaveText("未关联提示词");
    await expect(edit.getByRole("button", { name: "保存计划", exact: true })).toBeEnabled();
  });

  await t.test("an open workflow editor verifies a reassigned artist without resetting the draft", async () => {
    const otherAccount = { ...account, id: "other-creation-account", name: "另一个创作账号" };
    await page.evaluate(({ account, artist, otherAccount }) => window.renderEditor(account, { ...artist, revision: 1 },
      { ...window.savedPlan, id: "artist-refresh" }, otherAccount), { account, artist, otherAccount });
    const editSave = edit.getByRole("button", { name: "保存计划", exact: true });
    await expect(editSave).toBeEnabled();
    await edit.getByLabel("歌曲生成次数", { exact: true }).fill("4");
    const readsAfterOpen = await page.evaluate(() => window.artistReads.length);
    await page.evaluate(() => {
      const current = window.currentArtist;
      window.currentArtist = { ...current, revision: 2, profile: { ...current.profile, singer: "更新后的歌手" } };
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(edit.getByText("更新后的歌手", { exact: true }).first()).toBeVisible();
    await page.evaluate(accountId => {
      window.currentArtist = { ...window.currentArtist, revision: 3, accountId };
      document.dispatchEvent(new Event("visibilitychange"));
    }, otherAccount.id);
    await expect(edit.getByText("原艺人已关联到其他账号，请重新选择。", { exact: true })).toBeVisible();
    await expect(editSave).toBeDisabled();
    const refreshedReads = await page.evaluate(start => window.artistReads.slice(start), readsAfterOpen);
    assert.ok(refreshedReads.length >= 2);
    for (const read of refreshedReads) assert.deepEqual(read, { method: "accountLocalArtist.read", input: { id: artist.id } });
    const picker = edit.getByLabel("艺人信息", { exact: true });
    await picker.selectOption("");
    await picker.selectOption(artist.id);
    await editSave.click();
    assert.deepEqual(await page.evaluate(() => [window.savedPlan.count, window.savedPlan.workflow.accountId]), [4, otherAccount.id]);
  });

  await t.test("a failed artist read keeps saving disabled until retry returns a verified artist", async () => {
    await page.evaluate(({ account, artist }) => window.renderEditor(account, artist,
      { ...window.savedPlan, id: "retry-artist-read", title: "艺人读取重试",
        workflow: { ...window.savedPlan.workflow, accountId: account.id } }),
    { account, artist });
    const editSave = edit.getByRole("button", { name: "保存计划", exact: true });
    await expect(edit.getByLabel("名称", { exact: true })).toHaveValue("艺人读取重试");
    await expect(editSave).toBeEnabled();
    await page.evaluate(() => {
      window.nextArtistRead = "fail";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const retry = edit.getByRole("button", { name: "重试", exact: true });
    await expect(retry).toBeVisible();
    await expect(editSave).toBeDisabled();
    await page.evaluate(() => { window.nextArtistRead = "hold"; });
    await retry.click();
    await expect.poll(() => page.evaluate(() => typeof window.releaseArtistRead)).toBe("function");
    await expect(editSave).toBeDisabled();
    await page.evaluate(() => window.releaseArtistRead());
    await expect(editSave).toBeEnabled();
    await expect(retry).toHaveCount(0);

    const picker = edit.getByLabel("艺人信息", { exact: true });
    await picker.selectOption("");
    await expect(editSave).toBeDisabled();
    await page.evaluate(() => {
      window.releaseArtistRead = undefined;
      window.nextArtistRead = "hold";
    });
    await picker.selectOption(artist.id);
    await expect.poll(() => page.evaluate(() => typeof window.releaseArtistRead)).toBe("function");
    await expect(editSave).toBeDisabled();
    await page.evaluate(() => window.releaseArtistRead());
    await expect(editSave).toBeEnabled();
  });
});

test("plan center saves a linked graph, starts it directly, and confirms deletion", async t => {
  const renderer = await build({
    absWorkingDir: project, entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build",
  });
  // The workspace snapshot includes the actual output definitions for each provider.
  const { outputFiles: catalogFiles } = await build({
    absWorkingDir: project, entryPoints: ["src/shared/platform-directory.ts"], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external",
  });
  const directory = { exports: {} };
  compileFunction(catalogFiles[0].text, ["module", "exports", "require"])(
    directory, directory.exports, createRequire(import.meta.url));
  const nodeFor = id => {
    const node = directory.exports.workflowNodesCatalog.find(entry => entry.id === id);
    assert.ok(node?.outputs?.length, "Missing output catalog for " + id);
    return node;
  };
  const calls = { overview: [], runDetail: [], legacyReads: [], read: [], save: [], run: [], stop: [], remove: [], archive: [], directoryTasks: [], lyricRead: [], retry: [], fanqieCatalog: [], artistList: [], artistReads: [], snapshotReads: [], pickerReads: [] };
  const firstLoad = Promise.withResolvers();
  let saving, snapshotGate, fanqieCleanup, retryReadStart, mode = "simulation";
  let snapshotRevision = 1;
  const createdAt = "2026-11-20T08:12:00Z";
  const downloadRoot = path.join(project, "download-fixture");
  let archive = { revision: 1, root: null, accountId: account.id };
  const plans = [], runs = [], items = [], stageAttempts = [];
  const blocksStart = run => ["running", "waiting", "stopping"].includes(run.state) ||
    run.state === "blocked" && stageAttempts.some(attempt => attempt.runId === run.id &&
      ["dispatching", "waiting", "unknown"].includes(attempt.state) && !["music_assets", "cover", "materials"].includes(attempt.stage));
  const historyRuns = planId => runs.filter(run => run.planId === planId && run.source !== "publication_task").reverse();
  const historySummary = run => ({ ...run, count: run.snapshot.count,
    completed: items.filter(item => item.runId === run.id && item.state === "completed").length,
    local: run.snapshot.workflow?.graph.nodes.length === 1 });
  const qishui = { id: "qishui-1", name: "汽水默认账号", provider: "qishui" };
  const otherQishui = { id: "qishui-2", name: "汽水另一个账号", provider: "qishui" };
  const fanqie = { id: "fanqie-a", name: "番茄发布账号", provider: "fanqie" };
  const otherFanqie = { id: "fanqie-b", name: "另一个番茄账号", provider: "fanqie" };
  const sunoAccount = { id: "suno-cn", name: "苏诺创作账号", provider: "suno_cn" };
  const fanqieArtist = { ...artist, id: "f-artist", name: "番茄艺人", accountId: fanqie.id,
    defaults: { voice: "female", genre: "民谣", coverResolution: 1440 }, promptTemplateId: "engine-1" };
  const instrumental = { ...fanqieArtist, id: "i-artist", name: "纯音乐艺人",
    defaults: { ...fanqieArtist.defaults, voice: "instrumental" } };
  const otherArtist = { ...artist, id: "other-artist", name: "另一个账号的艺人", accountId: otherFanqie.id };
  const accounts = [account, qishui, otherQishui, fanqie, otherFanqie, sunoAccount];
  const artists = [artist, fanqieArtist, instrumental, otherArtist].map(row => ({ ...row, revision: 1 }));
  const withCurrentArtist = plan => {
    const current = artists.find(row => row.id === plan?.artistId && row.accountId === plan?.workflow?.accountId);
    return current ? {
      ...plan,
      artistSnapshot: { id: current.id, revision: current.revision, name: current.name, defaults: current.defaults },
      workflowSnapshot: { accountName: accounts.find(row => row.id === current.accountId)?.name,
        artist: current.profile, secondSinger: current.secondSinger },
    } : plan;
  };
  let platformWorkflow;
  const ok = value => ({ ok: true, value });
  const failed = (code, details = {}) => ({ ok: false, error: { code, message: code, ...details } });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.exposeFunction("workflowFixtureCall", async (method, input = {}) => {
    switch (method) {
      case "runtime": return ok({});
      case "runtime.settings": return ok({ backgroundEnabled: false, loginAtStartup: false });
      case "snapshot.revision":
        calls.snapshotReads.push(method);
        return ok(String(snapshotRevision));
      case "snapshot":
      case "snapshot.workspace":
        calls.snapshotReads.push(method);
        await snapshotGate?.promise;
        return ok({ mode, revisionToken: String(snapshotRevision), accounts, artists, accountLocalArtists: artists,
          platformWorkflow, platformConfigurations: [{ target: "qishui", accountId: qishui.id }],
          works: [], series: [], exceptions: [], resources: { finished: 0, cost: { available: 0, reserved: 0 },
            candidate: { available: 0, reserved: 0, spent: 0 } } });
      case "accountLocalArtist.list":
        calls.artistList.push(input);
        return ok(input.accountId ? artists.filter(row => row.accountId === input.accountId) : artists);
      case "accountLocalArtist.read":
        calls.artistReads.push(input);
        return ok(artists.find(row => row.id === input.id) ?? null);
      case "accountLocalArtist.save": {
        const index = artists.findIndex(row => row.id === input.id && row.accountId === input.accountId);
        if (index < 0 || input.expected !== artists[index].revision) return failed("REVISION_CONFLICT");
        const saved = { ...artists[index], revision: input.expected + 1, name: input.profile.singer,
          defaults: input.defaults, profile: input.profile, secondSinger: input.secondSinger };
        artists[index] = saved;
        snapshotRevision++;
        return ok(saved);
      }
      case "planCenter.list":
        calls.legacyReads.push(method);
        return ok({ plans, runs, items, stageAttempts, publishAttempts: [], occurrences: [], albumBindings: [], migration: null });
      case "planCenter.dashboard": {
        calls.overview.push(method);
        await firstLoad.promise;
        const rows = plans.map(plan => {
          const history = runs.filter(run => run.planId === plan.id).reverse();
          const standalone = history.filter(run => run.source !== "publication_task");
          return { plan: withCurrentArtist(plan), latest: standalone[0], active: standalone.find(blocksStart),
            deleteBlocked: history.some(blocksStart),
            stopsOnDelete: history.some(run => run.state === "blocked") };
        }).filter(row => row.plan.title.toLocaleLowerCase().includes(String(input.query ?? "").toLocaleLowerCase()))
          .sort((a, b) => Date.parse(b.plan.createdAt ?? "1970-01-01") - Date.parse(a.plan.createdAt ?? "1970-01-01"));
        const pageSize = 50;
        const total = rows.length;
        const page = Math.min(Math.max(1, input.page ?? 1), Math.max(1, Math.ceil(total / pageSize)));
        return ok({ rows: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total });
      }
      case "planCenter.history":
        return ok({ runs: historyRuns(input.id).map(historySummary), legacyHistory: {} });
      case "planCenter.historyPage": {
        const ordered = historyRuns(input.id);
        const pageSize = 20;
        const page = Math.min(input.page, Math.max(1, Math.ceil(ordered.length / pageSize)));
        return ok({ runs: ordered.slice((page - 1) * pageSize, page * pageSize).map(historySummary), page, pageSize,
          total: ordered.length, hasLegacyHistory: false });
      }
      case "planCenter.runDetail": {
        calls.runDetail.push(input);
        const run = runs.find(run => run.id === input.runId);
        if (!run) return failed("NOT_FOUND");
        const ordered = historyRuns(run.planId);
        const index = ordered.indexOf(run);
        return ok({ run, ...(index >= 0 ? { executionNumber: ordered.length - index } : {}),
          fanqieCleanup: run.id === "task-owned-run" ? fanqieCleanup : undefined,
          fanqieDiagnostics: run.id === "task-owned-run",
          items: items.filter(item => item.runId === run.id), stageAttempts: stageAttempts.filter(attempt => attempt.runId === run.id),
          publishAttempts: [], execution: {}, catalog: {} });
      }
      case "planCenter.retryFanqieCleanup":
        assert.deepEqual(input, { runId: "task-owned-run" });
        fanqieCleanup = "queued";
        return ok(input);
      case "planCenter.openFanqieDiagnostics":
        assert.deepEqual(input, { runId: "task-owned-run" });
        return ok(null);
      case "publicationTasks.page": {
        const references = plans.map(row => ({ id: row.id, title: row.title, revision: row.revision,
          artistName: withCurrentArtist(row).artistSnapshot?.name }));
        const linked = runs.find(run => run.id === "task-owned-run");
        if (!linked) return ok({ tasks: [], plans: references, total: 0, page: 1, pageSize: input.pageSize ?? 50 });
        const plan = plans.find(row => row.id === linked.planId);
        if (!plan) return ok({ tasks: [], plans: references, total: 0, page: 1, pageSize: input.pageSize ?? 50 });
        const planRef = { id: plan.id, title: plan.title, revision: plan.revision };
        const task = { id: "linked-task", title: "关联任务测试", revision: 1, enabled: true,
          execution: { kind: "manual" }, steps: [{ kind: "plans", planIds: [plan.id] }] };
        return ok({ plans: [planRef], tasks: [{ task,
          run: { id: "linked-task-run", state: "waiting", detail: "执行计划 " + plan.title, startedAt: createdAt, plans: [planRef],
            linked: [{ id: linked.id, planId: plan.id, owned: true }] },
        }], total: 1, page: 1, pageSize: input.pageSize ?? 50 });
      }
      case "publicationTasks.progress": {
        assert.deepEqual(input, { id: "linked-task" });
        const run = runs.find(row => row.id === "task-owned-run");
        const plan = plans.find(row => row.id === run?.planId);
        return ok(plan && run ? [{ title: plan.title, planId: plan.id, runId: run.id, state: run.state,
          reason: run.reason, owned: true, items: items.filter(item => item.runId === run.id).map(item => ({
            ...item, stages: stageAttempts.filter(stage => stage.itemId === item.id),
          })) }] : []);
      }
      case "publicationTasks.plans":
        calls.legacyReads.push(method);
        return ok(plans.map(row => ({ id: row.id, title: row.title, revision: row.revision,
          artistName: withCurrentArtist(row).artistSnapshot?.name })));
      case "publicationTasks.plansByIds":
      case "publicationTasks.plansPage": {
        calls.pickerReads.push({ method, input });
        const options = plans.map(row => ({ id: row.id, title: row.title, revision: row.revision,
          artistName: withCurrentArtist(row).artistSnapshot?.name }));
        if (method === "publicationTasks.plansByIds") return ok(input.ids.flatMap(id => options.find(plan => plan.id === id) ?? []));
        const query = (input.query ?? "").trim().toLowerCase();
        const matching = options.filter(plan => [plan.id, plan.title, plan.artistName].some(value => value?.toLowerCase().includes(query)));
        const pageSize = input.pageSize ?? 50;
        const page = Math.min(input.page ?? 1, Math.max(1, Math.ceil(matching.length / pageSize)));
        return ok({ plans: matching.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: matching.length });
      }
      case "lyricWriting.read": {
        calls.lyricRead.push(input);
        if (stageAttempts[0]?.reason === "LYRIC_REVIEW_INVALID") return ok({ id: input.id, state: "blocked",
          reason: "LYRIC_REVIEW_INVALID", reviewIssue: "findings", rewrites: 0, maxRewrites: 1,
          versions: [{ id: "fixture-lyric-v1", title: "窗灯", review: null }] });
        if (stageAttempts[0]?.reason === "TEXT_OUTPUT_TRUNCATED") return ok({ id: input.id, state: "blocked",
          reason: "TEXT_OUTPUT_TRUNCATED", rewrites: 0, maxRewrites: 1,
          textIssue: { phase: "rewrite", reason: "TEXT_OUTPUT_TRUNCATED", httpStatus: 200, finishReason: "length",
            hasReceipt: true, completionTokens: 4096, maxOutputTokens: 4096 },
          versions: [{ id: "fixture-lyric-v1", title: "窗灯", review: { score: 76, languageMatches: true, findings: ["保留副歌"] } }] });
        return ok({ id: input.id, state: "rejected", rewrites: 2, maxRewrites: 2,
          resultVersionId: "fixture-lyric-v1", versions: [
          { id: "fixture-lyric-v1", title: "窗灯", review: { score: 78, languageMatches: true,
            rubric: { styleFit: 18, narrative: 16, naturalness: 16, singability: 13, hook: 15 }, findings: ["副歌尾句的断句需更自然"] } },
          { id: "fixture-lyric-v2", title: "窗灯", review: { score: 72, languageMatches: true, findings: ["改写后重音不齐"] } },
          { id: "fixture-lyric-v3", title: "窗灯", review: null, reviewIssue: "rubric" },
        ] });
      }
      case "planCenter.retry": {
        calls.retry.push(input);
        retryReadStart = { details: calls.runDetail.length, dashboard: calls.overview.length };
        const attempt = stageAttempts.find(row => row.id === input.attemptId);
        if (attempt?.state !== "failed") return failed("RECONCILE_REQUIRED");
        runs.find(run => run.id === attempt.runId).state = "running";
        items.find(item => item.id === attempt.itemId).state = "running";
        return ok({ id: input.attemptId });
      }
      case "planCenter.catalog":
        calls.legacyReads.push(method);
        return ok({ profiles: [], routes: [{ id: "pule", label: "谱乐 AI" }], platforms: [],
          accounts: accounts.map(row => ({ ...row, label: row.name })) });
      case "planCenter.status": calls.legacyReads.push(method); return ok({});
      case "planAlbums.status": return ok({ operations: [] });
      case "planCenter.fanqieStatus":
      case "accountIdentity.list":
      case "apiProfile.list":
      case "textConfig.list":
        return ok([]);
      case "promptLibrary.list": return ok([{ id: "engine-1", name: "民谣引擎" }]);
      case "generationConfig.read": return ok({ roles: {}, revision: 0 });
      case "directoryTasks.status": {
        calls.directoryTasks.push(method);
        return ok({ sources: [], plans, requests: [], errors: [] });
      }
      case "downloadArchive.read": return ok(archive);
      case "downloadArchive.chooseDirectory":
      case "downloadArchive.clearDirectory": {
        calls.archive.push({ method, input });
        if (input.expectedRevision !== archive.revision) return failed("REVISION_CONFLICT");
        archive = { ...archive, revision: archive.revision + 1, root: method.endsWith("chooseDirectory") ? downloadRoot : null };
        return ok(archive);
      }
      case "planCenter.save": {
        calls.save.push(input);
        await saving?.promise;
        const plan = withCurrentArtist({ ...input.plan, revision: plans.length ? plans[0].revision + 1 : 1, createdAt, needsConfiguration: [], publishTargets: [] });
        plans[0] = plan;
        return ok(plan);
      }
      case "planCenter.read": {
        calls.read.push(input);
        const plan = plans.find(row => row.id === input.id);
        return plan ? ok(withCurrentArtist(plan)) : failed("NOT_FOUND");
      }
      case "planCenter.preview": return ok({ planRevision: plans[0].revision, summaryHash: "preview-hash", summary: {} });
      case "planCenter.run": {
        calls.run.push(input);
        if (calls.run.length <= 2) return failed("DOWNLOAD_ROOT_REQUIRED");
        const active = runs.find(run => run.planId === input.id && blocksStart(run));
        if (active) return failed("ACTIVE_RUN", { activeRunId: active.id });
        if (plans[0].workflow?.graph.nodes.length === 1) {
          const run = { id: `fixture-directory-run-${calls.run.length}`, planId: input.id, state: "stopped", reason: "FANQIE_DOWNLOADS_EMPTY",
            source: input.source, planRevision: input.expectedRevision, snapshot: plans[0], createdAt };
          runs.push(run);
          return ok(run);
        }
        const run = { id: calls.run.length === 3 ? "fixture-run" : `fixture-run-${calls.run.length}`, planId: input.id, state: "running", source: input.source,
          planRevision: input.expectedRevision, snapshot: plans[0], createdAt: "2026-11-20T08:22:00Z" };
        if (calls.run.length === 3) {
          run.state = "blocked";
          items.push({ id: "fixture-item", runId: run.id, ordinal: 1, state: "failed", versions: [] });
          stageAttempts.push({ id: "fixture-lyric-attempt", itemId: "fixture-item", runId: run.id, ordinal: 1,
            stage: "lyric_write", state: "failed", reason: "LYRIC_SCORE_BELOW_THRESHOLD", externalTaskId: "fixture-lyric-job" });
        }
        runs.push(run);
        return ok(run);
      }
      case "planCenter.stop": {
        calls.stop.push(input);
        const index = runs.findIndex(run => run.id === input.runId);
        runs[index] = { ...runs[index], state: "stopped", stopRequested: true };
        return ok(runs[index]);
      }
      case "planCenter.delete": {
        calls.remove.push(input);
        plans.length = 0;
        return ok({ id: input.id });
      }
      default: return failed(`UNEXPECTED_FIXTURE_CALL: ${method}`);
    }
  });
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.exposeFunction("workflowFanqieUpload", (action, input) => action === "configuration" ? ok({
    configurationHash: "b".repeat(64),
    configuration: { directoryPreferences: input.accountId === fanqie.id
      ? { limit: 5, signContract: false } : { limit: 10, signContract: true } },
  }) : failed("UNEXPECTED_FIXTURE_CALL"));
  await page.exposeFunction("workflowFanqieCatalog", action => {
    calls.fanqieCatalog.push(action);
    return failed("UNEXPECTED_MANUAL_ACCOUNT_CHECK");
  });
  await page.exposeFunction("workflowSetMode", nextMode => {
    mode = nextMode;
    snapshotRevision++;
    return ok(null);
  });
  await page.addInitScript(() => { window.rainfall = {
    call: window.workflowFixtureCall, fanqieUpload: window.workflowFanqieUpload, fanqieCatalog: window.workflowFanqieCatalog,
    setMode: window.workflowSetMode,
  }; });
  await page.goto(url);
  await page.addStyleTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".js")).text });
  const navigation = page.getByRole("navigation");
  const planCenter = navigation.getByRole("button", { name: "计划中心", exact: true });
  await expect(planCenter).toBeVisible();
  await expect(navigation.getByRole("button", { name: "素材列表", exact: true })).toHaveCount(0);
  await planCenter.click();
  const table = page.getByRole("table", { name: "计划列表" });
  await expect(table.getByRole("columnheader")).toHaveText(["名称", "画布流程", "创建时间", "最新执行时间", "执行结果", "操作"]);
  await expect(table).toHaveAttribute("aria-busy", "true");
  await expect(table.locator(".loading-spinner")).toBeVisible();
  snapshotGate = Promise.withResolvers();
  firstLoad.resolve();
  await expect(table.getByText("暂无计划", { exact: true })).toBeVisible();
  snapshotGate.resolve();
  snapshotGate = undefined;
  assert.deepEqual(calls.legacyReads, []);
  assert.equal(calls.overview.length, 1);
  await expect(page.getByText("高级选项", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "＋ 新建计划", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建计划", exact: true });
  await expect(dialog.getByRole("checkbox", { name: "生成封面", exact: true })).toHaveCount(0);
  await expect(dialog.locator("fieldset > legend")).toHaveText(["工作流程"]);
  await expect(dialog.getByText(/高级设置|启用定时执行/)).toHaveCount(0);
  await dialog.getByLabel("名称", { exact: true }).fill("周末旋律");
  await dialog.getByLabel("艺人信息", { exact: true }).selectOption(artist.id);
  await expect(dialog.getByText("甲歌手", { exact: true })).toBeVisible();
  await expect(dialog.getByText("乙歌手", { exact: true })).toBeVisible();
  await expect(dialog.getByText("女声", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/男声|低沉/u)).toHaveCount(0);
  await expect(dialog.getByText("音色", { exact: true })).toBeVisible();
  await expect(dialog.getByText("清亮", { exact: true })).toBeVisible();
  const count = dialog.getByLabel("歌曲生成次数", { exact: true });
  const save = dialog.getByRole("button", { name: "保存计划", exact: true });
  await count.fill("2");
  const canvas = dialog.getByRole("group", { name: "工作流程画布" });
  const palette = dialog.getByRole("group", { name: "流程模块" });
  await canvas.scrollIntoViewIfNeeded();
  await palette.getByRole("button", { name: "创作中心", exact: true }).dragTo(canvas);
  await expect(canvas.getByRole("button", { name: "配置创作中心" })).toBeVisible();
  await palette.getByRole("button", { name: "AI作词", exact: true }).dragTo(canvas);
  await canvas.getByRole("button", { name: "配置AI作词", exact: true }).click();
  const writer = dialog.getByRole("group", { name: "AI作词节点配置" });
  await expect(writer.getByText(artist.name, { exact: true })).toBeVisible();
  await expect(writer.getByRole("combobox", { name: "文本 API" })).toHaveCount(1);
  await expect(writer.getByRole("button", { name: "配置文本 API" })).toBeVisible();
  await expect(writer.getByText("歌名二", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  const output = canvas.getByRole("button", { name: "AI作词输出" });
  const input = canvas.getByRole("button", { name: "创作中心输入" });
  await output.dragTo(input);
  await expect(save).toBeEnabled();
  await canvas.getByRole("button", { name: "断开连接" }).click();
  await expect(save).toBeDisabled();
  await output.press("Enter");
  await input.press("Enter");
  await expect(save).toBeEnabled();
  await canvas.getByRole("button", { name: "移除创作中心" }).click();
  await expect(save).toBeDisabled();
  await palette.getByRole("button", { name: "创作中心", exact: true }).click();
  await expect(save).toBeDisabled();
  await output.press("Enter");
  await input.press("Enter");
  await count.fill("101");
  await expect(save).toBeDisabled();
  await count.fill("2.5");
  await expect(save).toBeDisabled();
  await count.fill("2");
  saving = Promise.withResolvers();
  await save.click();
  const savingNew = dialog.getByRole("button", { name: "正在保存…", exact: true });
  await expect(savingNew).toBeDisabled();
  await expect(savingNew.locator(".loading-spinner")).toBeVisible();
  saving.resolve();
  saving = undefined;
  const row = table.getByRole("row", { name: /周末旋律/ });
  await expect(row.getByText("未执行", { exact: true })).toBeVisible();
  await expect(row.locator("time")).toHaveAttribute("datetime", createdAt);
  const oldSnapshot = structuredClone(plans[0]);
  const plan = calls.save[0].plan;
  assert.deepEqual(plan.workflow, { accountId: account.id,
    graph: { nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }] }, mode: "musician", inspiration: "", maxRewrites: 0 });
  assert.equal(plan.artistId, artist.id);
  assert.equal(plan.count, 2);
  assert.equal(plan.outputs.cover, true);
  assert.equal(plan.enabled, false);
  assert.deepEqual(plan.schedule, { kind: "daily", localTime: "09:00" });
  assert.deepEqual(plan.routing, { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } });
  assert.equal(plan.music.consent, false);
  assert.equal(plan.authorization.music, false);
  const query = page.getByRole("searchbox", { name: "搜索计划名称" });
  await query.fill("不存在");
  await expect(row).toHaveCount(0);
  await query.fill(" 周末 ");
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "详情", exact: true }).click();
  const artistDetails = page.getByRole("dialog", { name: "计划详情" });
  await expect(artistDetails.getByText(artist.name, { exact: true })).toBeVisible();
  artists[0] = { ...artists[0], revision: 2, name: "同步后的艺人",
    profile: { ...artists[0].profile, singer: "同步后的歌手" } };
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(artistDetails.getByText("同步后的艺人", { exact: true })).toBeVisible();
  await expect(artistDetails.getByText("同步后的歌手", { exact: true })).toBeVisible();
  await artistDetails.getByRole("button", { name: "关闭", exact: true }).click();

  const editor = page.getByRole("dialog", { name: "编辑计划" });
  await t.test("the open workflow editor refreshes its selected artist without losing the draft", async () => {
    const snapshotReadsBeforeEdit = calls.snapshotReads.filter(method => method === "snapshot.workspace").length;
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(editor.getByRole("button", { name: "断开连接" })).toBeVisible();
    await editor.getByRole("button", { name: "配置AI作词", exact: true }).click();
    await expect(editor.getByRole("group", { name: "AI作词节点配置" }).getByRole("button", { name: "配置文本 API" })).toBeVisible();
    await editor.getByRole("button", { name: "配置创作中心", exact: true }).click();
    await expect(editor.getByRole("group", { name: "创作中心节点配置", exact: true })
      .getByRole("checkbox", { name: "生成封面", exact: true })).toBeChecked();
    await editor.getByRole("checkbox", { name: "生成封面", exact: true }).uncheck();
    await editor.getByLabel("歌曲生成次数").fill("3");
    const artistListsBeforeRefresh = calls.artistList.length;
    const artistReadsBeforeRefresh = calls.artistReads.length;
    artists[0] = { ...artists[0], revision: 3, profile: { ...artists[0].profile, singer: "新歌手名" } };
    await expect(editor.getByText("新歌手名", { exact: true }).first()).toBeVisible();
    await expect(editor.getByLabel("歌曲生成次数")).toHaveValue("3");
    artists[0] = { ...artists[0], revision: 4, accountId: otherFanqie.id };
    await expect(editor.getByText("原艺人已关联到其他账号，请重新选择。", { exact: true })).toBeVisible();
    await expect(editor.getByRole("button", { name: "保存计划", exact: true })).toBeDisabled();
    await expect(editor.getByLabel("歌曲生成次数")).toHaveValue("3");
    assert.equal(calls.artistList.length, artistListsBeforeRefresh);
    const refreshedArtists = calls.artistReads.slice(artistReadsBeforeRefresh);
    assert.ok(refreshedArtists.length >= 2);
    for (const input of refreshedArtists) assert.deepEqual(input, { id: artist.id });
    const artistChoice = editor.getByLabel("艺人信息", { exact: true });
    await artistChoice.selectOption("");
    await artistChoice.selectOption(artist.id);
    await expect(editor.getByText(otherFanqie.name, { exact: true })).toBeVisible();
    await expect(editor.getByRole("button", { name: "保存计划", exact: true })).toBeEnabled();
    artists[0] = { ...artists[0], revision: 5, accountId: account.id };
    await expect(editor.getByRole("button", { name: "保存计划", exact: true })).toBeDisabled();
    await artistChoice.selectOption("");
    await artistChoice.selectOption(artist.id);
    saving = Promise.withResolvers();
    await editor.getByRole("button", { name: "保存计划", exact: true }).click();
    await expect(editor.getByRole("button", { name: "正在保存…", exact: true }).locator(".loading-spinner")).toBeVisible();
    saving.resolve();
    saving = undefined;
    await expect(editor).toHaveCount(0);
    assert.equal(calls.snapshotReads.filter(method => method === "snapshot.workspace").length, snapshotReadsBeforeEdit);
    assert.equal(calls.save[1].expectedRevision, 1);
    assert.equal(calls.save[1].plan.count, 3);
    assert.equal(calls.save[1].plan.outputs.cover, false);
    assert.equal(calls.save[1].plan.artistId, artist.id);
    assert.equal(calls.save[1].plan.workflow.accountId, account.id);
    assert.equal("artistSnapshot" in calls.save[1].plan, false);
    assert.equal("workflowSnapshot" in calls.save[1].plan, false);
  });

  const run = row.getByRole("button", { name: "立刻执行", exact: true });
  const confirmation = page.getByRole("dialog", { name: "立刻执行此计划？" });
  await expect(page.getByText(/按服务计费/)).toBeVisible();
  await run.click();
  const setup = page.getByRole("alert").getByRole("button", { name: "打开下载目录" });
  await expect(setup).toBeVisible();
  assert.equal(calls.run.length, 1);
  await expect(confirmation).toHaveCount(0);
  await run.click();
  await expect.poll(() => calls.run.length).toBe(2);
  await setup.click();
  assert.equal(calls.run[1].requestId, calls.run[0].requestId);
  await expect(page.getByRole("tab", { name: "下载目录", exact: true, selected: true })).toBeVisible();
  const downloads = page.getByRole("tabpanel", { name: "下载目录", exact: true });
  const downloadPath = downloads.getByRole("textbox", { name: "歌曲和发布材料下载位置" });
  const chooseDownload = downloads.getByRole("button", { name: "选择下载目录" });
  const clearDownload = downloads.getByRole("button", { name: "清除目录配置" });
  await expect(downloads.getByRole("combobox")).toHaveCount(0);
  await expect(downloads.getByRole("tab")).toHaveCount(0);
  await expect(downloads.getByRole("button", { name: "添加任务目录" })).toHaveCount(0);
  await expect(downloadPath).toHaveValue("");
  await chooseDownload.click();
  await expect(downloadPath).toHaveValue(downloadRoot);
  await clearDownload.click();
  await expect(downloadPath).toHaveValue("");
  await expect(clearDownload).toHaveCount(0);
  await chooseDownload.click();
  await expect(downloadPath).toHaveValue(downloadRoot);
  assert.deepEqual(calls.archive, [
    { method: "downloadArchive.chooseDirectory", input: { expectedRevision: 1 } },
    { method: "downloadArchive.clearDirectory", input: { expectedRevision: 2 } },
    { method: "downloadArchive.chooseDirectory", input: { expectedRevision: 3 } },
  ]);
  await page.getByText("首次使用引导", { exact: true }).click();
  const firstSetup = page.getByRole("region", { name: "空间准备" });
  await expect(firstSetup.getByRole("button", { name: "打开计划中心" })).toBeVisible();
  await expect(firstSetup.getByRole("button", { name: "配置任务目录" })).toHaveCount(0);
  assert.deepEqual(calls.directoryTasks, []);
  runs.push({ id: "previous-run", planId: plan.id, state: "completed", source: "scheduled",
    planRevision: 1, snapshot: oldSnapshot, createdAt: "2026-11-20T08:13:00Z" });
  items.push({ id: "previous-song", runId: "previous-run", ordinal: 1, state: "completed",
    material: { title: "上一次的歌曲" }, versions: [] });
  const taskRun = { id: "task-owned-run", planId: plan.id, state: "running", source: "publication_task",
    planRevision: 2, snapshot: plans[0], createdAt: "2026-11-20T08:19:00Z" };
  runs.push(taskRun);
  const taskItem = { id: "task-song", runId: taskRun.id, ordinal: 1, state: "waiting", versions: [] };
  const musicAssets = { id: "task-download", runId: taskRun.id, itemId: taskItem.id, ordinal: 1,
    stage: "music_assets", state: "waiting", reason: "ORIGINAL_ASSETS_PENDING" };
  items.push(taskItem);
  stageAttempts.push(musicAssets);
  await page.getByRole("button", { name: "任务中心", exact: true }).click();
  await page.getByRole("button", { name: "关联任务测试", exact: true }).click();
  const taskPanel = page.getByRole("region", { name: "关联任务测试的关联计划" });
  await expect(taskPanel.getByText("下载歌曲 · 正在获取原曲", { exact: true })).toBeVisible();
  await expect(taskPanel.getByText("ORIGINAL_ASSETS_PENDING")).toHaveCount(0);
  musicAssets.reason = "MUSIC_ASSETS_DOWNLOADING_B";
  snapshotRevision++;
  await expect(taskPanel.getByText("下载歌曲 · 正在下载 B 版", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看执行", exact: true }).click();
  const details = page.getByRole("dialog", { name: "计划详情", exact: true });
  await expect(details.getByRole("heading", { name: "任务执行记录" })).toBeVisible();
  await expect(details.getByText("下载歌曲 · 正在下载 B 版", { exact: true })).toBeVisible();
  stageAttempts.pop();
  items.pop();
  await details.getByRole("button", { name: "打开执行日志", exact: true }).click();
  await expect(details.getByRole("button", { name: "停止后续步骤" })).toHaveCount(0);
  await details.getByRole("button", { name: "返回任务中心", exact: true }).click();
  await expect(page.getByRole("heading", { name: "任务中心", exact: true })).toBeVisible();
  taskRun.state = "failed";
  taskRun.reason = "FANQIE_DOWNLOAD_CLEANUP_FAILED";
  fanqieCleanup = "pending";
  await page.getByRole("button", { name: "关联任务测试", exact: true }).click();
  await page.getByRole("button", { name: "查看执行", exact: true }).click();
  await details.getByRole("button", { name: "重试回收", exact: true }).click();
  await expect(details.getByText("已确认上传，下载文件将在后台重试回收。", { exact: true })).toBeVisible();
  await expect(details.getByText("有下载文件未能移入回收站，请查看执行日志。", { exact: true })).toHaveCount(0);
  fanqieCleanup = "recycled";
  await expect(details.getByText("下载文件已补回收。", { exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: "重试回收", exact: true })).toHaveCount(0);
  await details.getByRole("button", { name: "返回任务中心", exact: true }).click();
  taskRun.state = "running";
  delete taskRun.reason;
  fanqieCleanup = undefined;
  await page.getByRole("button", { name: "计划中心", exact: true }).click();
  await expect(row.getByText("本次已完成", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
  await row.getByRole("button", { name: "详情", exact: true }).click();
  await expect(details.getByRole("heading", { name: "执行记录（共 1 次）" })).toBeVisible();
  await expect(details.getByRole("button", { name: "停止后续步骤" })).toHaveCount(0);
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  assert.equal(taskRun.state, "running");
  taskRun.state = "completed";
  await run.click();
  await expect(run).toBeEnabled();
  assert.equal(calls.run[2].expectedRevision, 2);
  assert.equal(calls.run[2].summaryHash, "preview-hash");
  assert.equal(calls.run[2].source, "manual");
  assert.equal(calls.run[2].confirmGeneration, true);
  assert.equal(calls.lyricRead.length, 0);
  const result = details.getByRole("region", { name: "执行结果", exact: true });
  const back = details.getByRole("button", { name: "返回执行记录", exact: true });
  await expect(result.getByRole("heading", { name: "第 2 次执行", exact: true })).toBeVisible();
  await result.getByText("查看作词记录", { exact: true }).click();
  await expect(result.getByText("第 1 稿 · 78 分", { exact: true })).toBeVisible();
  await expect(result.getByText(/风格贴合 18\/20.*文本可唱性 13\/20/)).toBeVisible();
  await expect(page.getByText("副歌尾句的断句需更自然", { exact: true })).toBeVisible();
  await expect(page.getByText(/第 2 稿.*72 分/)).toBeVisible();
  await expect(result.getByText("第 3 稿 · 五项评分需各填 0 到 20 的整数。", { exact: true })).toBeVisible();
  assert.deepEqual(calls.lyricRead, [{ id: "fixture-lyric-job" }]);
  assert.deepEqual(calls.retry, []);
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 520 });
  const detailClose = await scrollWithPinnedClose(result, details.getByRole("button", { name: "关闭", exact: true }));
  await page.mouse.click(detailClose.x, detailClose.y);
  await expect(details).toHaveCount(0);
  await page.setViewportSize(viewport);
  const openLatestExecution = async () => {
    await row.getByRole("button", { name: "详情", exact: true }).click();
    await details.getByRole("button", { name: /第 2 次执行/ }).click();
  };
  const retryConfirmation = page.getByRole("dialog", { name: "继续本次执行？", exact: true });
  await openLatestExecution();
  await expect(result.getByText(/AI作词.*改写次数已用完/)).toBeVisible();
  await expect(result.getByRole("button", { name: "重试（按服务计费）", exact: true })).toBeVisible();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  assert.deepEqual(calls.retry, []);
  stageAttempts[0].reason = "LYRIC_REVIEW_INVALID";
  const retryReview = { name: "重试作词阶段", exact: true };
  await openLatestExecution();
  await result.getByText("查看作词评分与请求", { exact: true }).click();
  await expect(result.getByText("评审意见字段格式错误。", { exact: true })).toBeVisible();
  await result.getByRole("button", retryReview).click();
  await expect(retryConfirmation.getByText("将使用已保存的歌词继续。", { exact: true })).toBeVisible();
  await retryConfirmation.getByRole("button", { name: "取消", exact: true }).click();
  assert.deepEqual(calls.retry, []);
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  stageAttempts[0].reason = "TEXT_OUTPUT_TRUNCATED";
  const continueLyrics = { name: "继续作词（按服务计费）", exact: true };
  await openLatestExecution();
  await result.getByText("查看作词评分与请求", { exact: true }).click();
  await expect(result.getByText(/最近一次模型异常.*改写.*模型输出达到长度上限.*4096\/4096 token/)).toBeVisible();
  const setVisibility = (state, focus = false) => page.evaluate(({ state, focus }) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
    if (focus) window.dispatchEvent(new Event("focus"));
  }, { state, focus });
  await setVisibility("hidden");
  const readsBeforeCancel = { details: calls.runDetail.length, dashboard: calls.overview.length };
  await result.getByRole("button", continueLyrics).click();
  await expect(retryConfirmation.getByText("从本次失败的作词步骤继续，保留已有稿件和评分。", { exact: true })).toBeVisible();
  await retryConfirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(retryConfirmation).toHaveCount(0);
  assert.deepEqual(calls.retry, []);
  assert.deepEqual({ details: calls.runDetail.length, dashboard: calls.overview.length }, readsBeforeCancel);
  await result.getByRole("button", continueLyrics).click();
  await retryConfirmation.getByRole("button", continueLyrics).click();
  await expect(result.getByRole("heading", { name: "第 2 次执行", exact: true })).toBeVisible();
  const stop = row.getByRole("button", { name: "停止", exact: true });
  await expect(stop).toBeEnabled();
  assert.deepEqual(calls.runDetail.slice(retryReadStart.details), [{ runId: "fixture-run" }]);
  assert.equal(calls.overview.length - retryReadStart.dashboard, 1);
  await expect(result.getByText(/执行中 · 配置快照 v2/)).toBeVisible();
  await setVisibility("visible");
  await expect(run).toHaveCount(0);
  assert.deepEqual(calls.retry, [{ attemptId: "fixture-lyric-attempt" }]);
  assert.equal(calls.run.length, 3);

  await back.click();
  await expect(details.getByRole("heading", { name: "执行记录（共 2 次）" })).toBeVisible();
  await details.getByRole("button", { name: /第 1 次执行/ }).click();
  await expect(result.getByRole("heading", { name: "第 1 次执行", exact: true })).toBeVisible();
  await expect(result.getByRole("heading", { name: "上一次的歌曲", exact: true })).toBeVisible();
  await expect(result.getByText("查看作词记录", { exact: true })).toHaveCount(0);
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("region", { name: "执行结果", exact: true })).toHaveCount(0);
  await stop.click();
  await expect(row.getByText("已停止本次", { exact: true })).toBeVisible();
  await expect(run).toBeEnabled();
  assert.deepEqual(calls.stop, [{ runId: "fixture-run" }]);
  assert.equal(taskRun.state, "completed");

  const blockedRun = runs.find(row => row.id === "fixture-run");
  const blockedItem = items.find(row => row.id === "fixture-item");
  blockedRun.state = "blocked";
  blockedRun.stopRequested = false;
  blockedItem.state = "unknown";
  snapshotRevision++;
  stageAttempts.push({ id: "fixture-music-attempt", itemId: blockedItem.id, runId: blockedRun.id, ordinal: 1,
    stage: "music_submit", state: "unknown", externalTaskId: "fixture-music-receipt" });
  await row.getByRole("button", { name: "详情", exact: true }).click();
  await expect(details).toBeVisible();
  assert.deepEqual(calls.read.at(-1), { id: plan.id });
  await expect(row.getByText("已阻塞", { exact: true })).toBeVisible();
  const remove = row.getByRole("button", { name: "删除", exact: true });
  await expect(remove).toBeDisabled();
  await expect(details.getByRole("button", { name: "删除", exact: true })).toBeDisabled();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await run.click();
  await expect(result.getByRole("heading", { name: "第 2 次执行", exact: true })).toBeVisible();
  await expect(details.getByRole("alert")).toHaveText("该计划已有未结束的执行");
  await expect(result.getByText(/提交音乐生成.*请求可能已发送.*请核对原供应商任务/)).toBeVisible();
  const unknownStage = result.locator(".plan-stage-row").filter({ hasText: "提交音乐生成" });
  await expect(unknownStage.getByRole("button", { name: "核对生成回执", exact: true })).toBeVisible();
  await expect(unknownStage.getByRole("button", { name: /重试/ })).toHaveCount(0);
  await expect(retryConfirmation).toHaveCount(0);
  assert.deepEqual(calls.retry, [{ attemptId: "fixture-lyric-attempt" }]);
  assert.equal(calls.run.length, 4);
  assert.deepEqual(runs.filter(run => run.planId === plan.id && run.source !== "publication_task").map(run => run.id),
    ["previous-run", "fixture-run"]);
  await details.getByRole("button", { name: "关闭", exact: true }).click();

  stageAttempts.pop();
  blockedItem.state = "failed";
  snapshotRevision++;
  await row.getByRole("button", { name: "详情", exact: true }).click();
  await expect(row.getByText("已阻塞", { exact: true })).toBeVisible();
  await expect(remove).toBeEnabled();
  await expect(details.getByRole("button", { name: "删除", exact: true })).toBeEnabled();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await run.click();
  await expect(result.getByRole("heading", { name: "第 3 次执行", exact: true })).toBeVisible();
  assert.equal(calls.run.length, 5);
  assert.notEqual(calls.run[4].requestId, calls.run[2].requestId);
  assert.equal(runs.at(-1).id, "fixture-run-5");
  assert.deepEqual(calls.retry, [{ attemptId: "fixture-lyric-attempt" }]);
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await stop.click();
  await expect(row.getByText("已停止本次", { exact: true })).toBeVisible();
  await remove.click();
  const deletion = page.getByRole("dialog", { name: "删除计划？" });
  await expect(deletion).toBeVisible();
  assert.equal(calls.remove.length, 0);
  await deletion.getByRole("button", { name: "取消", exact: true }).click();
  await remove.click();
  await deletion.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(row).toHaveCount(0);
  assert.deepEqual(calls.remove, [{ id: plan.id, expectedRevision: 2 }]);

  runs.length = 0;
  items.length = 0;
  stageAttempts.length = 0;
  await page.getByRole("button", { name: "＋ 新建计划", exact: true }).click();
  const future = palette.getByRole("button", { name: "新增生成平台", exact: true });
  await expect(future).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  const snapshotsBeforeCatalog = calls.snapshotReads.filter(method => method === "snapshot.workspace").length;
  platformWorkflow = {
    nodes: [
      nodeFor("lyrics"),
      nodeFor("text:deepseek"),
      { id: "music:yourmusic", label: "谱乐 AI", kind: "music", available: true },
      { id: "music:suno_cn", label: "苏诺之音", kind: "music", available: true },
      { id: "publish:fanqie", label: "番茄音乐", kind: "publish", available: true },
      { id: "publish:qishui", label: "汽水音乐", kind: "publish", available: true },
      { id: "publish:netease", label: "网易云音乐", kind: "publish", available: false },
      { id: "music:fixture-provider", label: "新增生成平台", kind: "music", available: true },
    ],
    profiles: [
      { id: "doubao-text", kind: "text", providerId: "doubao", label: "豆包默认", modelId: "doubao", textPricing: {} },
      { id: "deepseek-text", kind: "text", providerId: "deepseek", label: "DeepSeek 配置", modelId: "deepseek-test", textPricing: {} },
      { id: "pule-music", kind: "music", providerId: "yourmusic", label: "谱乐音乐", modelId: "chirp-test", revision: 1 },
      { id: "ark-cover", kind: "image", providerId: "doubao_image", label: "方舟封面", modelId: "doubao-seedream-5-5-261028", revision: 1 },
    ],
    defaults: { text: "doubao-text", music: "pule-music" },
  };
  snapshotRevision++;
  await navigation.getByRole("button", { name: "创作中心", exact: true }).click();
  await expect.poll(() => calls.snapshotReads.filter(method => method === "snapshot.workspace").length).toBeGreaterThan(snapshotsBeforeCatalog);
  await planCenter.click();
  await page.getByRole("button", { name: "＋ 新建计划", exact: true }).click();
  await expect(future).toBeEnabled();
  await expect(palette.getByRole("button", { name: "网易云音乐", exact: true })).toBeDisabled();
  await dialog.getByLabel("名称", { exact: true }).fill("直连发布流程");
  const publishingPlatform = dialog.getByRole("combobox", { name: "发布平台", exact: true });
  const artistPicker = dialog.getByLabel("风格模板", { exact: true });
  await publishingPlatform.selectOption("fanqie");
  await expect(artistPicker).toBeDisabled();
  const publishingAccount = dialog.getByLabel("发布账号", { exact: true });
  await expect(publishingAccount.locator("option")).toHaveText(["选择账号", fanqie.name, otherFanqie.name]);
  await publishingAccount.selectOption(fanqie.id);
  // The two artist records share an engine, so both labels need their artist suffix.
  const fanqieOptions = ["选择风格模板", "民谣引擎 · " + fanqieArtist.name, "民谣引擎 · " + instrumental.name];
  await expect(artistPicker.locator("option")).toHaveText(fanqieOptions);
  await artistPicker.selectOption(fanqieArtist.id);
  await expect(dialog.getByText("1440 × 1440", { exact: true })).toBeVisible();
  await expect(dialog.getByText("民谣引擎", { exact: true })).toBeVisible();
  await expect(dialog.getByText("独家签约", { exact: true })).toBeVisible();
  await publishingAccount.selectOption(otherFanqie.id);
  await expect(artistPicker).toHaveValue("");
  await expect(artistPicker.locator("option")).toHaveText(["选择风格模板", "未关联提示词"]);
  await publishingAccount.selectOption(fanqie.id);
  await artistPicker.selectOption(fanqieArtist.id);
  const missingPublicationInput = dialog.getByRole("status").filter({ hasText: "发布节点需要上游作品" });
  await palette.getByRole("button", { name: "番茄音乐", exact: true }).click();
  await expect(save).toBeEnabled();
  await expect(missingPublicationInput).toHaveCount(0);
  await expect(artistPicker).toHaveCount(0);
  await canvas.getByRole("button", { name: "配置番茄音乐" }).click();
  const fanqieSettings = dialog.getByRole("group", { name: "番茄音乐节点配置", exact: true });
  const batchLimit = fanqieSettings.getByRole("spinbutton", { name: "每批上传上限" });
  const signing = fanqieSettings.getByRole("combobox", { name: "是否签约" });
  await expect(fanqieSettings.getByLabel("番茄音乐发布账号")).toHaveValue(fanqie.id);
  await expect(batchLimit).toHaveValue("5");
  await expect(signing).toHaveValue("false");
  await batchLimit.fill("1");
  await signing.selectOption("true");
  await signing.selectOption("false");
  await expect(fanqieSettings.getByRole("button", { name: /核对番茄账号/ })).toHaveCount(0);
  await expect(batchLimit).toHaveValue("1");
  for (const name of ["DeepSeek", "谱乐 AI", "汽水音乐"]) {
    await palette.getByRole("button", { name, exact: true }).click();
  }
  await canvas.getByRole("button", { name: "DeepSeek输出" }).dragTo(canvas.getByRole("button", { name: "谱乐 AI输入" }));
  await canvas.getByRole("button", { name: "谱乐 AI输出" }).click();
  await canvas.getByRole("button", { name: "汽水音乐输入" }).click();
  await canvas.getByRole("button", { name: "谱乐 AI输出" }).click();
  await canvas.getByRole("button", { name: "番茄音乐输入" }).click();
  await expect(missingPublicationInput).toHaveCount(0);
  await canvas.getByRole("button", { name: "配置汽水音乐" }).press("ArrowDown");
  const nodeColor = label => canvas.getByRole("group", { name: label, exact: true }).evaluate(el => getComputedStyle(el).backgroundColor);
  assert.notEqual(await nodeColor("DeepSeek"), await nodeColor("谱乐 AI"));
  assert.notEqual(await nodeColor("谱乐 AI"), await nodeColor("汽水音乐"));
  await canvas.getByRole("button", { name: "配置DeepSeek" }).click();
  await expect(dialog.getByLabel("DeepSeek 文本 API").locator("option")).toHaveText([
    "匹配配置 · DeepSeek 配置 · deepseek-test", "DeepSeek 配置 · deepseek-test",
  ]);
  await expect(dialog.getByLabel("最多改写次数")).toHaveCount(0);
  await canvas.getByRole("button", { name: "配置谱乐 AI" }).click();
  const generation = dialog.getByRole("group", { name: "谱乐 AI节点配置" });
  await expect(generation.getByLabel("音乐 API")).toHaveCount(0);
  await generation.getByLabel("谱乐 AI 账号").selectOption(account.id);
  await expect(generation.getByText("风格模板", { exact: true })).toBeVisible();
  await expect(generation.getByLabel("提供商 / 渠道", { exact: true })).toHaveValue("");
  await generation.getByLabel("提供商 / 渠道", { exact: true }).selectOption("doubao_image");
  await expect(generation.getByLabel("图像模型", { exact: true })).toHaveValue("");
  await generation.getByLabel("图像模型", { exact: true }).selectOption("doubao-seedream-5-0-pro-260628");
  const titleMapping = generation.getByLabel("歌名", { exact: true });
  await expect(titleMapping.locator("option")).toHaveText(["选择上游字段", "歌名一", "歌名二", "风格描述", "歌词"]);
  await titleMapping.selectOption("alternateTitle");
  await generation.getByLabel("B 版歌名（可选）", { exact: true }).selectOption("title");
  await generation.getByLabel("音乐风格", { exact: true }).selectOption("style");
  await generation.getByLabel("歌词", { exact: true }).selectOption("alternateTitle");
  await artistPicker.selectOption(instrumental.id);
  await expect(generation.getByRole("group", { name: "风格模板", exact: true })).toContainText("纯音乐");
  await expect(generation.getByLabel("歌词", { exact: true })).toHaveCount(0);
  await expect(titleMapping.locator("option")).toHaveText(["选择上游字段", "歌名一", "歌名二", "风格描述"]);
  await expect(titleMapping).toHaveValue("alternateTitle");
  await generation.getByLabel("B 版歌名（可选）", { exact: true }).selectOption("style");
  await canvas.getByRole("button", { name: "配置DeepSeek" }).click();
  await expect(dialog.getByRole("spinbutton", { name: "目标评分" })).toHaveCount(0);
  await canvas.getByRole("button", { name: "配置汽水音乐" }).click();
  const accountPicker = dialog.getByLabel("汽水音乐发布账号");
  await expect(accountPicker).toHaveValue(qishui.id);
  await accountPicker.selectOption(otherQishui.id);
  // A second publication branch must be rejected. Save each target as a single chain.
  await expect(canvas.locator(".plan-workflow-edges path[marker-end]")).toHaveCount(3);
  await expect(save).toBeDisabled();
  await canvas.getByRole("button", { name: "移除汽水音乐" }).click();
  await canvas.getByRole("button", { name: "配置番茄音乐" }).press("ArrowDown");
  await expect(save).toBeEnabled();
  await save.click();
  const graphPlan = calls.save.at(-1).plan;
  assert.deepEqual(graphPlan.workflow.graph.edges, [
    { from: "text:deepseek", to: "music:yourmusic" },
    { from: "music:yourmusic", to: "publish:fanqie" },
  ]);
  assert.ok(graphPlan.workflow.graph.positions["publish:fanqie"].y > 0);
  assert.equal(graphPlan.workflow.platform, "fanqie");
  assert.equal(graphPlan.workflow.accountId, fanqie.id);
  assert.equal(graphPlan.artistId, instrumental.id);
  assert.equal(graphPlan.workflow.maxRewrites, 0);
  assert.equal(graphPlan.workflow.targetScore, undefined);
  assert.deepEqual(graphPlan.workflow.browserMusic, { provider: "yourmusic", creationMode: "custom", accountId: account.id,
    coverImage: { providerId: "doubao_image", profileId: "ark-cover", modelId: "doubao-seedream-5-0-pro-260628" },
    inputs: { title: "alternateTitle", alternateTitle: "style", style: "style", lyrics: "alternateTitle" } });
  assert.equal(graphPlan.songType, "instrumental");
  assert.deepEqual(graphPlan.workflow.publications, [
    { platform: "fanqie", accountId: fanqie.id, fanqieBatch: { limit: 1, signContract: false } },
  ]);
  assert.deepEqual(graphPlan.routing.text, { source: "override", profileId: "deepseek-text" });
  assert.equal(graphPlan.outputs.cover, true);
  assert.equal(graphPlan.authorization.publish, false);
  const graphRow = table.getByRole("row", { name: /直连发布流程/ });
  await graphRow.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(editor.getByRole("combobox", { name: "发布平台", exact: true })).toHaveValue("fanqie");
  await expect(editor.getByLabel("发布账号", { exact: true })).toHaveValue(fanqie.id);
  await expect.poll(() => calls.artistList.at(-1)).toEqual({ accountId: fanqie.id });
  await expect(editor.getByLabel("风格模板", { exact: true }).locator("option"))
    .toHaveText(fanqieOptions);
  await expect(editor.getByLabel("风格模板", { exact: true })).toHaveValue(instrumental.id);
  await expect(editor.getByRole("button", { name: "保存计划", exact: true })).toBeEnabled();
  await editor.getByRole("button", { name: "配置谱乐 AI" }).click();
  await expect(editor.getByLabel("歌名", { exact: true })).toHaveValue("alternateTitle");
  await expect(editor.getByRole("group", { name: "风格模板", exact: true })).toContainText("纯音乐");
  await expect(editor.getByLabel("歌词", { exact: true })).toHaveCount(0);
  await editor.getByLabel("风格模板", { exact: true }).selectOption(fanqieArtist.id);
  await expect(editor.getByLabel("歌词", { exact: true })).toHaveValue("alternateTitle");
  await editor.getByLabel("风格模板", { exact: true }).selectOption(instrumental.id);
  await expect(editor.getByLabel("提供商 / 渠道", { exact: true })).toHaveValue("doubao_image");
  await expect(editor.getByLabel("图像模型", { exact: true })).toHaveValue("doubao-seedream-5-0-pro-260628");
  await editor.getByRole("button", { name: "配置番茄音乐" }).click();
  const savedFanqieSettings = editor.getByRole("group", { name: "番茄音乐节点配置", exact: true });
  const savedBatchLimit = savedFanqieSettings.getByRole("spinbutton", { name: "每批上传上限" });
  await expect(savedBatchLimit).toHaveValue("1");
  await expect(savedFanqieSettings.getByRole("combobox", { name: "是否签约" })).toHaveValue("false");
  await savedBatchLimit.fill("200");
  await expect(editor.getByRole("button", { name: "保存计划", exact: true })).toBeEnabled();
  await savedBatchLimit.fill("201");
  await expect(editor.getByRole("button", { name: "保存计划", exact: true })).toBeDisabled();
  await expect(editor.locator(".plan-workflow-edges path[marker-end]")).toHaveCount(2);
  await savedBatchLimit.fill("1");
  await editor.getByRole("button", { name: "移除番茄音乐" }).click();
  await editor.getByRole("group", { name: "流程模块" }).getByRole("button", { name: "汽水音乐", exact: true }).click();
  await editor.getByRole("button", { name: "谱乐 AI输出" }).click();
  await editor.getByRole("button", { name: "汽水音乐输入" }).click();
  await editor.getByRole("button", { name: "配置汽水音乐" }).click();
  await editor.getByLabel("汽水音乐发布账号").selectOption(otherQishui.id);
  await editor.getByRole("button", { name: "保存计划", exact: true }).click();
  const updatedGraph = calls.save.at(-1).plan.workflow;
  assert.deepEqual(updatedGraph.publications, [{ platform: "qishui", accountId: otherQishui.id }]);
  assert.deepEqual(updatedGraph.graph.edges, [
    { from: "text:deepseek", to: "music:yourmusic" }, { from: "music:yourmusic", to: "publish:qishui" },
  ]);
  await graphRow.getByRole("button", { name: "编辑", exact: true }).click();
  await editor.getByRole("button", { name: "配置汽水音乐" }).click();
  await expect(editor.getByLabel("汽水音乐发布账号")).toHaveValue(otherQishui.id);
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await graphRow.getByRole("button", { name: "立刻执行", exact: true }).click();
  await expect(details.getByText("DeepSeek → 谱乐 AI → 汽水音乐", { exact: true })).toBeVisible();
  await expect(confirmation).toHaveCount(0);
  assert.equal(calls.run.at(-1).confirmPublication, true);
  assert.equal(calls.run.at(-1).confirmGeneration, true);

  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "＋ 新建计划", exact: true }).click();
  await dialog.getByLabel("名称", { exact: true }).fill("本地发布计划");
  await palette.getByRole("button", { name: "番茄音乐", exact: true }).click();
  await expect(dialog.getByText(/作品来源.*配置中心的下载目录/)).toBeVisible();
  await expect(dialog.getByRole("group", { name: "封面配置", exact: true })).toHaveCount(0);
  await expect(save).toBeDisabled();
  await fanqieSettings.getByLabel("番茄音乐发布账号").selectOption(otherFanqie.id);
  await expect(save).toBeEnabled();
  await save.click();
  const savedLocal = calls.save.at(-1).plan;
  assert.deepEqual(savedLocal.workflow.graph, { nodes: ["publish:fanqie"], edges: [] });
  assert.equal(savedLocal.workflow.accountId, otherFanqie.id);
  assert.deepEqual(savedLocal.outputs, { lyrics: false, cover: false, music: false });
  assert.equal(savedLocal.artistId, "");
  assert.equal(savedLocal.routing, undefined);
  await table.getByRole("row", { name: /本地发布计划/ }).getByRole("button", { name: "立刻执行", exact: true }).click();
  await expect(details.getByText("下载目录中没有识别到可用音频，本次已停止", { exact: true })).toBeVisible();
  await expect(confirmation).toHaveCount(0);
  assert.equal(calls.run.at(-1).confirmGeneration, undefined);
  assert.equal(calls.run.at(-1).confirmPublication, true);
  assert.deepEqual(calls.fanqieCatalog, []);

  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "＋ 新建计划", exact: true }).click();
  await dialog.getByLabel("名称", { exact: true }).fill("苏诺双歌手计划");
  await publishingPlatform.selectOption("fanqie");
  await publishingAccount.selectOption(fanqie.id);
  await artistPicker.selectOption(fanqieArtist.id);
  await palette.getByRole("button", { name: "AI作词", exact: true }).click();
  await palette.getByRole("button", { name: "苏诺之音", exact: true }).click();
  await canvas.getByRole("button", { name: "AI作词输出" }).click();
  await canvas.getByRole("button", { name: "苏诺之音输入" }).click();
  await canvas.getByRole("button", { name: "配置苏诺之音" }).click();
  const suno = dialog.getByRole("group", { name: "苏诺之音节点配置" });
  const inherited = suno.getByRole("group", { name: "风格模板", exact: true });
  for (const field of ["甲歌手", "乙歌手", "清亮", "民谣引擎", "1440 × 1440"]) {
    await expect(inherited.getByText(field, { exact: true })).toBeVisible();
  }
  const sunoLogin = suno.getByLabel("苏诺之音 账号");
  await expect(sunoLogin).toHaveValue("");
  await expect(sunoLogin.locator("option")).toHaveText(["选择账号", sunoAccount.name]);
  await sunoLogin.selectOption(sunoAccount.id);
  await expect(suno.getByLabel("图像模型", { exact: true })).toBeDisabled();
  await suno.getByLabel("提供商 / 渠道", { exact: true }).selectOption("doubao_image");
  await suno.getByLabel("图像模型", { exact: true }).selectOption("doubao-seedream-5-0-pro-260628");
  const sunoInputs = [["歌名", "title"], ["B 版歌名（可选）", "alternateTitle"], ["音乐风格", "style"], ["歌词", "lyrics"]];
  for (const [label, value] of sunoInputs) {
    const field = suno.getByLabel(label, { exact: true });
    await expect(field).toHaveValue("");
    await field.selectOption(value);
  }
  await save.click();
  const sunoPlan = calls.save.at(-1).plan;
  assert.equal(sunoPlan.music.route, "suno_cn_browser");
  assert.deepEqual(sunoPlan.workflow.browserMusic, { provider: "suno_cn", creationMode: "custom", accountId: sunoAccount.id,
    coverImage: { providerId: "doubao_image", modelId: "doubao-seedream-5-0-pro-260628", profileId: "ark-cover" },
    inputs: { title: "title", alternateTitle: "alternateTitle", style: "style", lyrics: "lyrics" } });
  await table.getByRole("row", { name: /苏诺双歌手计划/u }).getByRole("button", { name: "编辑", exact: true }).click();
  await editor.getByRole("button", { name: "配置苏诺之音", exact: true }).click();
  await page.setViewportSize({ ...viewport, height: 600 });
  const editorClose = await scrollWithPinnedClose(editor.getByRole("button", { name: "保存计划", exact: true }),
    editor.getByRole("button", { name: "关闭", exact: true }));
  await page.mouse.click(editorClose.x, editorClose.y);
  await expect(editor).toHaveCount(0);
  await page.setViewportSize(viewport);

  const { browserMusic, ...oldWorkflow } = graphPlan.workflow;
  plans[0] = { ...graphPlan, title: "旧谱乐计划", revision: plans[0].revision, createdAt, needsConfiguration: [], publishTargets: [],
    workflow: { ...oldWorkflow, pule: { accountId: browserMusic.accountId, inputs: browserMusic.inputs } },
    routeSnapshot: { image: { source: "override", capability: "image_api", profileId: "ark-cover",
      providerId: "doubao_image", modelId: "doubao-seedream-5-5-261028" } } };
  await navigation.getByRole("button", { name: "创作中心", exact: true }).click();
  await planCenter.click();
  const legacyRow = table.getByRole("row", { name: /旧谱乐计划/u });
  await legacyRow.getByRole("button", { name: "编辑", exact: true }).click();
  await editor.getByRole("button", { name: "配置谱乐 AI" }).click();
  await expect(editor.getByLabel("谱乐 AI 账号", { exact: true })).toHaveValue(account.id);
  await expect(editor.getByLabel("歌名", { exact: true })).toHaveValue("alternateTitle");
  await expect(editor.getByLabel("提供商 / 渠道", { exact: true })).toHaveValue("doubao_image");
  await expect(editor.getByLabel("图像模型", { exact: true })).toHaveValue("doubao-seedream-5-5-261028");
  await editor.getByRole("button", { name: "关闭", exact: true }).click();

  await navigation.getByRole("button", { name: "账号管理", exact: true }).click();
  await page.getByRole("button", { name: `编辑 ${instrumental.name}`, exact: true }).click();
  const artistEditor = page.getByRole("form", { name: `编辑风格模板 · ${instrumental.name}` });
  const updatedSinger = "账号管理刚保存的艺人";
  await artistEditor.getByRole("textbox", { name: "A 版歌手", exact: true }).fill(updatedSinger);
  await artistEditor.getByRole("button", { name: "保存风格模板", exact: true }).click();
  await expect(artistEditor).toHaveCount(0);
  await planCenter.click();
  await legacyRow.getByRole("button", { name: "详情", exact: true }).click();
  await expect(artistDetails.getByText(updatedSinger, { exact: true })).toBeVisible();
  await artistDetails.getByRole("button", { name: "关闭", exact: true }).click();

  // Exercise the task editor's write-enabled UI against the same isolated RPC fixture.
  const workspaceMode = page.getByRole("combobox", { name: "工作区模式" });
  await workspaceMode.selectOption("production");
  await expect(workspaceMode).toHaveValue("production");
  await navigation.getByRole("button", { name: "任务中心", exact: true }).click();
  await page.getByRole("button", { name: "＋ 新建任务", exact: true }).click();
  await page.getByRole("button", { name: "选择关联计划", exact: true }).click();
  const planPicker = page.getByRole("dialog", { name: "选择关联计划", exact: true });
  const planSearch = planPicker.getByRole("searchbox", { name: "搜索计划" });
  await planSearch.fill(updatedSinger);
  const matchingPlan = planPicker.getByRole("checkbox", { name: /旧谱乐计划/u });
  await expect(matchingPlan).toBeVisible();
  await expect(planPicker.getByText(updatedSinger, { exact: true })).toBeVisible();
  await matchingPlan.check();
  const selectedPlanId = plans[0].id;
  const readsBeforePickerFocus = calls.pickerReads.length;
  const snapshotsBeforePickerFocus = calls.snapshotReads.filter(method => method === "snapshot.workspace").length;
  const legacyReadsBeforePickerFocus = calls.legacyReads.length;
  const index = artists.findIndex(row => row.id === instrumental.id);
  const newerName = "另一窗口保存的艺人";
  artists[index] = { ...artists[index], name: newerName, revision: artists[index].revision + 1 };
  await setVisibility("hidden");
  assert.equal(calls.pickerReads.length, readsBeforePickerFocus);
  await setVisibility("visible", true);
  await expect(planPicker.getByRole("region", { name: "执行顺序" }).getByText(newerName, { exact: true })).toBeVisible();
  await expect(planSearch).toHaveValue(updatedSinger);
  await expect(planPicker.getByText("没有匹配的计划。", { exact: true })).toBeVisible();
  const pickerRefreshes = calls.pickerReads.slice(readsBeforePickerFocus);
  assert.equal(pickerRefreshes.length, 2);
  assert.deepEqual(pickerRefreshes.find(read => read.method === "publicationTasks.plansPage")?.input,
    { query: updatedSinger, page: 1, pageSize: 50 });
  assert.deepEqual(pickerRefreshes.find(read => read.method === "publicationTasks.plansByIds")?.input, { ids: [selectedPlanId] });
  assert.equal(calls.snapshotReads.filter(method => method === "snapshot.workspace").length, snapshotsBeforePickerFocus);
  assert.equal(calls.legacyReads.length, legacyReadsBeforePickerFocus);
  await planSearch.clear();
  await expect(matchingPlan).toBeChecked();
  assert.deepEqual(pageErrors, []);
});
