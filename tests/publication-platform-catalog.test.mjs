import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const origin = "http://127.0.0.1/";
const defaultMiguDirectory = String.raw`C:\Fixture Downloads\咪咕账号\咪咕测试模板`;
const fixture = build({
  absWorkingDir: project,
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import PlatformManagement from './src/renderer/pages/PlatformManagement';
    import LyricWriting from './src/renderer/pages/LyricWriting';
    import ImageGenerationDialog from './src/renderer/components/ImageGenerationDialog';
    import PublicationHistory from './src/renderer/components/PublicationHistory';
    import PublicationMusicList from './src/renderer/components/PublicationMusicList';
    import PlanWorkflowForm, { PlanWorkflowSummary } from './src/renderer/components/PlanWorkflowForm';
    import PublicationAutomationDialog from './src/renderer/components/PublicationAutomationDialog';
    import { defaultNeteaseTemplate } from './src/shared/netease-album';
    import { workflowNodesCatalog } from './src/shared/platform-directory';
    import { imageApiProviders } from './src/shared/platform-image';
    import './src/renderer/ui-system.css';
    import './src/renderer/themes.css';
    import './src/renderer/plan-center.css';

    const artist = { id: 'artist', name: '创作艺人', accountId: 'fanqie', defaults: { voice: 'female' } };
    const template = { id: 'template', name: '咪咕测试模板', accountId: 'migu', promptTemplateId: 'prompt',
      instrumental: true, batchLimit: 6, genres: ['流行'], language: '中文', revision: 1 };
    const secondTemplate = { ...template, id: 'second-template', name: '另一个咪咕模板', accountId: 'migu-second', batchLimit: undefined };
    const initial = { id: 'plan', title: '测试计划', artistId: artist.id, count: 1,
      workflow: { accountId: 'fanqie', mode: 'musician', inspiration: '', maxRewrites: 1 },
      outputs: { lyrics: true, cover: false, music: true }, music: { route: 'pule', versionPolicy: 'first' } };
    let currentArtist = artist;
    const netease = {id:crypto.randomUUID(),name:'网易隔离账号',provider:'netease'};
    const neteaseStyle = {id:crypto.randomUUID(),revision:3,accountId:netease.id,name:'网易模板',
      defaults:{coverAssetId:crypto.randomUUID(),neteaseAlbum:{...defaultNeteaseTemplate,name:'网易模板', aName:'甲版',bName:'乙版',
        album:'目录验收',description:'风格描述',genres:['流行'],ai:'否'}}};
    window.netease = {accountId:netease.id, styleId:neteaseStyle.id, calls:[], sessions:[]};
    const artists = () => window.useNetease ? [currentArtist,neteaseStyle] : [currentArtist];
    window.miguScans = [];
    async function call(method, input) {
      if (method === 'accountLocalArtist.list') return artists().filter(row => !input?.accountId || row.accountId === input.accountId);
      if (method === 'accountLocalArtist.read') return artists().find(row=>row.id===input.id) ?? null;
      if (method.startsWith('netease.album.')) {
        window.netease.calls.push([method,input]);
        if (method === 'netease.album.status') return {state:'idle',batches:0,total:0};
        if (method === 'netease.album.preview') return {titles:['隔离测试作品'],batches:1,hasCover:true};
        throw Error('Unexpected album action');
      }
      if (method === 'migu.templates.list') return [template, secondTemplate].filter(row => row.accountId === input.accountId);
      if (method === 'migu.planPath') return { path: ${JSON.stringify(defaultMiguDirectory)} };
      if (method === 'migu.planPreview') window.miguScans.push(input);
      if (method === 'promptLibrary.list') return [{ id: 'prompt', name: '咪咕引擎', revision: 1 }];
      if (method === 'generationConfig.read') return { roles: {} };
      if (method === 'puleBrowser.status' || method === 'sunoCnBrowser.status' || method === 'apiProfile.list') return [];
      if (method === 'publish.history' || method === 'works.page') return { rows: [], items: [], total: 0, pageSize: 50 };
      if (method.includes('history') || method.endsWith('.list')) return { items: [], rows: [], jobs: [], templates: [] };
      return {};
    }
    const root = createRoot(document.getElementById('root'));
    window.rainfall = { call: async (method, input) => ({ ok: true, value: await call(method, input) }),
      neteaseSession: async (method,input) => {
        window.netease.sessions.push([method,input]);
        return {ok:true,value:{opened:false}};
      }};
    window.show = (view, changed = false, savedPublication) => {
      const nodes = changed ? workflowNodesCatalog.filter(node => node.id !== 'publish:netease').map(node =>
        node.id === 'publish:migu' ? { ...node, label: '咪咕测试标签' } : node) : workflowNodesCatalog;
      const legacyMigu = view === 'legacyMigu';
      currentArtist = legacyMigu ? { ...artist, accountId: undefined } : artist;
      const legacyPlan = { ...initial, workflow: { ...initial.workflow, platform: 'migu', accountId: 'migu',
        downloadTarget: { platform: 'migu', accountId: 'migu', templateId: template.id } } };
      window.useNetease = view.startsWith('netease');
      const data = { mode: 'production', accountLocalArtists: artists(), accounts: [
        { id: 'fanqie', name: '创作账号', provider: 'fanqie' }, { id: 'migu', name: '咪咕账号', provider: 'migu' },
        ...(window.useNetease ? [netease] : []),
        ...(view === 'publicationPlan' ? [{ id: 'migu-second', name: '另一个咪咕账号', provider: 'migu' }] : []),
      ], platformWorkflow: { nodes, profiles: [], defaults: {} } };
      const albumDialog = <PublicationAutomationDialog node={nodes.find(row => row.id === 'publish:netease')} platform="netease"
        accounts={[netease]} onClose={() => {}} />;
      const views = {
        neteasePlan: <PlanWorkflowForm initial={savedPublication} busy={false} error="" onClose={() => {}} onSave={plan => { window.saved = plan; }} />,
        neteaseLive: albumDialog,
        neteaseOffline: albumDialog,
        platforms: <PlatformManagement />,
        lyrics: <LyricWriting onTransfer={() => {}} />,
        image: <ImageGenerationDialog provider={imageApiProviders[0]} onClose={() => {}} />,
        history: <PublicationHistory />,
        music: <PublicationMusicList selection={{ workIds: [], targets: [], accountOverrides: {} }} onChange={() => {}}
          query="" busy={false} onVersionBusy={() => {}} />,
        plan: <PlanWorkflowForm initial={initial} busy={false} error="" onClose={() => {}} onSave={plan => { window.saved = plan; }} />,
        legacyMigu: <PlanWorkflowForm initial={legacyPlan} busy={false} error="" onClose={() => {}} onSave={plan => { window.saved = plan; }} />,
        newPlan: <PlanWorkflowForm busy={false} error="" onClose={() => {}} onSave={() => {}} />,
        publicationPlan: <PlanWorkflowForm initial={savedPublication} busy={false} error="" onClose={() => {}} onSave={plan => { window.saved = plan; }} />,
        publicationSummary: <PlanWorkflowSummary plan={savedPublication} profiles={[]} />,
      };
      root.render(<Context.Provider value={{ data, runtime: {offlineAcceptance:view==='neteaseOffline'}, call, notify: () => {}, go: () => {}, refresh: async () => {} }}>
        <main key={savedPublication?.id ?? view}>{views[view]}</main>
      </Context.Provider>);
    };
  ` },
  bundle: true, write: false, outdir: "build",
});

async function open(t) {
  const bundle = await fixture;
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1060, height: 1080 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><div id="root"></div>' }) : route.abort());
  await page.goto(origin);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  return page;
}

test("publication dropdowns and the workflow palette track the Platform Management catalog", async t => {
  const page = await open(t);
  await page.evaluate(() => window.show("platforms"));
  const headings = page.getByRole("region", { name: "发布平台", exact: true }).getByRole("heading", { level: 3 });
  await expect(headings.last()).toHaveText("咪咕音乐");
  const platformNames = await headings.allTextContents();
  await page.getByRole("article", { name: "谱乐 AI", exact: true }).getByRole("button", { name: "执行", exact: true }).click();
  const musicOptions = page.getByRole("dialog", { name: "谱乐 AI · 歌曲制作" })
    .getByLabel("发布平台", { exact: true }).locator('option:not([value=""])');
  await expect(musicOptions).toHaveText(platformNames);
  await page.evaluate(() => window.show("platforms", true));
  await expect(headings.last()).toHaveText("咪咕测试标签");
  const updatedNames = await headings.allTextContents();
  await expect(musicOptions).toHaveText(updatedNames);

  for (const [view, field] of [["lyrics", "发布平台"], ["image", "发布平台"], ["history", "发布平台"],
    ["music", "歌曲状态平台"], ["newPlan", "发布平台"]]) {
    await page.evaluate(view => window.show(view, true), view);
    await expect(page.getByLabel(field, { exact: true }).locator('option:not([value=""])')).toHaveText(updatedNames);
  }
  const palette = page.getByRole("group", { name: "流程模块", exact: true });
  const group = name => palette.getByRole("group", { name, exact: true });
  await expect(group("创作工具").getByRole("button")).toHaveText(["AI作词", "豆包网页版", "网易天音", "创作中心"]);
  await expect(group("文本模型").getByRole("button", { name: "DeepSeek", exact: true })).toBeVisible();
  await expect(group("歌曲生成").getByRole("button", { name: "谱乐 AI", exact: true })).toBeVisible();
  await expect(group("发布平台").getByRole("button")).toHaveText(updatedNames);
  const miguNode = group("发布平台").getByRole("button", { name: "咪咕测试标签" });
  await expect(miguNode).toBeEnabled();
  const canvas = page.getByRole("group", { name: "工作流程画布" });
  await group("创作工具").getByRole("button", { name: "AI作词" }).press("Enter");
  await expect(canvas.getByRole("button", { name: "配置AI作词" })).toBeVisible();
  await expect(miguNode).toBeEnabled();
  await group("创作工具").getByRole("button", { name: "创作中心" }).dragTo(canvas, { targetPosition: { x: 300, y: 80 } });
  await expect(canvas.getByRole("button", { name: "配置创作中心" })).toBeVisible();
});

test("网易云普通专辑 · 离线工作区只允许材料预检，生产窗口按当前账号预检本机歌曲", async t => {
  const page = await open(t);
  await page.evaluate(() => window.show("neteaseOffline"));
  const offline = page.getByRole("dialog",{name:"网易云音乐 · 自动化调试"});
  await expect(offline.getByText("当前工作区支持本地材料预检")).toBeVisible();
  await expect(offline.getByRole("button",{name:"执行预检"})).toBeDisabled();
  await expect(offline.getByLabel("歌曲上传地址")).toHaveCount(0);
  await expect(offline.getByRole("button",{name:"开始上传"})).toHaveCount(0);
  const fixture = await page.evaluate(() => window.netease);
  assert.deepEqual(fixture.calls, []);
  assert.deepEqual(fixture.sessions, []);
  await page.evaluate(() => window.show("neteaseLive"));
  const dialog = page.getByRole("dialog",{name:"网易云音乐 · 普通专辑发布"});
  await expect(dialog.getByLabel("发布账号")).toHaveValue(fixture.accountId);
  await expect(dialog.getByLabel("风格模板")).toHaveValue(fixture.styleId);
  const directory = String.raw`D:\Fixture Songs\网易`;
  await dialog.getByLabel("歌曲上传地址").fill(directory);
  await dialog.getByRole("button",{name:"预检歌曲"}).click();
  await expect(dialog.getByText(/目录验收 · 1 首，共 1 批/)).toBeVisible();
  await expect(dialog.getByRole("button",{name:"开始上传"})).toBeEnabled();
  const { calls,sessions } = await page.evaluate(() => window.netease);
  assert.ok(calls.some(([method])=>method === "netease.album.status"));
  assert.deepEqual(calls.filter(([method])=>method !== "netease.album.status"),
    [["netease.album.preview",{accountId:fixture.accountId,artistId:fixture.styleId,directory,batchLimit:50}]]);
  assert.ok(sessions.length && sessions.every(([action,input]) => action === "status" && input.accountId === fixture.accountId));
});

test("网易云普通专辑 · 仅发布节点选择账号模板后校验歌曲路径，保存并重开不生成单曲封面", async t => {
  const page = await open(t);
  await page.evaluate(() => window.show("neteasePlan"));
  const { accountId,styleId } = await page.evaluate(() => window.netease);
  const form = page.getByRole("dialog", {name:"新建计划"});
  await form.getByLabel("名称", {exact:true}).fill("上传本地专辑");
  await form.getByRole("button",{name:"网易云音乐",exact:true}).press("Enter");
  const save = form.getByRole("button", {name:"保存计划"});
  const directory = form.getByLabel("歌曲上传地址");
  await expect(form.getByLabel("网易云音乐发布账号")).toHaveValue(accountId);
  await expect(form.getByLabel("网易云音乐风格模板")).toHaveValue(styleId);
  await expect(form.getByRole("spinbutton",{name:"每批上传上限"})).toHaveCount(0);
  await expect(save).toBeDisabled();
  await directory.fill("../临时素材");
  await expect(save).toBeDisabled();
  const path = String.raw`E:\Fixture Songs\专辑`;
  await directory.fill(`  "${path}"  `);
  await expect(save).toBeEnabled();
  await save.click();
  const saved = await page.evaluate(() => window.saved);
  assert.deepEqual(saved.workflow.graph, {nodes:["publish:netease"], edges:[]});
  assert.deepEqual(saved.workflow.publications,[{platform:"netease",accountId,neteaseTemplateId:styleId,
    neteaseTemplateRevision:3,neteaseUploadDirectory:path}]);
  assert.deepEqual(saved.outputs, {lyrics:false,cover:false,music:false});
  await page.evaluate(plan => window.show("publicationSummary",false,plan),saved);
  await expect(page.getByText(path, {exact:true})).toBeVisible();
  await page.evaluate(plan => window.show("neteasePlan",false,plan),saved);
  const editor = page.getByRole("dialog",{name:"编辑计划"});
  await expect(editor.getByLabel("歌曲上传地址")).toHaveValue(path);
  await expect(editor.getByLabel("网易云音乐风格模板")).toHaveValue(styleId);
  await expect(editor.getByRole("button",{name:"保存计划"})).toBeEnabled();
  assert.deepEqual(await page.evaluate(()=>window.netease.calls),[]);
});

test("the plan's main Migu selection uses its account and template without an artist", async t => {
  const page = await open(t);
  await page.evaluate(() => window.show("plan"));
  const form = page.getByRole("dialog", { name: "编辑计划" });
  await form.getByRole("combobox", { name: "发布平台", exact: true }).selectOption("migu");
  await expect(form.getByRole("combobox", { name: "创作艺人", exact: true })).toHaveCount(0);
  await expect(form.getByRole("combobox", { name: "发布账号", exact: true })).toHaveValue("migu");
  const save = form.getByRole("button", { name: "保存计划" });
  await expect(save).toBeDisabled();
  await form.getByLabel("风格模板").selectOption("template");
  await save.click();
  const plan = await page.evaluate(() => window.saved);
  assert.equal(plan.workflow.platform, "migu");
  assert.equal(plan.workflow.accountId, "migu");
  assert.equal(plan.artistId, "");
  assert.deepEqual(plan.workflow.downloadTarget, { platform: "migu", accountId: "migu", templateId: "template" });
  assert.equal(plan.outputs.lyrics, false);
  assert.equal(plan.outputs.cover, true);
});

test("a Migu publishing plan selects the account and template without requiring an artist", async t => {
  const page = await open(t);
  await page.evaluate(() => window.show("publicationPlan"));
  const form = page.getByRole("dialog", { name: "新建计划" });
  const platform = form.getByRole("combobox", { name: "发布平台", exact: true });
  const account = form.getByRole("combobox", { name: "发布账号", exact: true });
  const template = form.getByRole("combobox", { name: "风格模板", exact: true });
  const save = form.getByRole("button", { name: "保存计划" });

  await platform.selectOption("fanqie");
  await expect(account).toHaveValue("fanqie");
  await expect(template.locator("option")).toHaveText(["选择风格模板", "未关联提示词"]);

  await platform.selectOption("migu");
  await form.getByRole("textbox", { name: "名称" }).fill("咪咕目录发布");
  await expect(account).toHaveValue("");
  await expect(form.getByRole("spinbutton", { name: "歌曲生成次数" })).toHaveCount(0);
  await expect(template).toHaveCount(0);
  await account.selectOption("migu");
  await template.selectOption("template");
  await expect(save).toBeDisabled();
  await account.selectOption("migu-second");
  await expect(template.locator("option")).toHaveText(["选择风格模板", "另一个咪咕模板"]);
  await expect(template).toHaveValue("");
  await template.selectOption("second-template");
  const miguNode = form.getByRole("button", { name: "咪咕音乐", exact: true });
  await expect(miguNode).toHaveAttribute("draggable", "true");
  await miguNode.press("Enter");
  await expect(form.getByRole("button", { name: "配置咪咕音乐" })).toBeVisible();
  await expect(form.getByRole("button", { name: "AI作词", exact: true })).toBeEnabled();
  await expect(template).toHaveValue("second-template");
  const batchLimit = form.getByRole("spinbutton", { name: "每批上传上限" });
  await expect(batchLimit).toHaveValue("10");
  await batchLimit.press("ArrowDown");
  await expect(batchLimit).toHaveValue("9");
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => page.evaluate(() => window.saved?.workflow?.platform)).toBe("migu");
  const plan = await page.evaluate(() => window.saved);
  assert.equal(plan.artistId, "");
  assert.equal(plan.workflow.accountId, "migu-second");
  assert.equal(plan.workflow.platform, "migu");
  assert.deepEqual(plan.workflow.graph, { nodes: ["publish:migu"], edges: [] });
  assert.deepEqual(plan.workflow.publications, [{ platform: "migu", accountId: "migu-second", miguTemplateId: "second-template", miguBatchLimit: 9 }]);
  assert.equal(plan.workflow.downloadTarget, undefined);
  assert.deepEqual(plan.outputs, { lyrics: false, cover: false, music: false });

  await page.setViewportSize({ width: 440, height: 850 });
  await page.evaluate(saved => window.show("publicationPlan", false, saved), plan);
  const editor = page.getByRole("dialog", { name: "编辑计划" });
  await expect(editor.getByRole("combobox", { name: "发布账号", exact: true })).toHaveValue("migu-second");
  await expect(editor.getByRole("combobox", { name: "风格模板", exact: true })).toHaveValue("second-template");
  await expect(editor.getByRole("combobox", { name: /艺人/ })).toHaveCount(0);
  await expect(editor.getByRole("spinbutton", { name: "每批上传上限" })).toHaveValue("9");
  await expect(editor.getByRole("button", { name: "保存计划" })).toBeEnabled();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 440);
});

test("a Migu node saves a validated batch limit and directory without manual scanning", async t => {
  const page = await open(t);
  const plan = { id: "existing-migu", title: "旧咪咕发布计划", artistId: "", count: 1, needsConfiguration: [],
    workflow: { platform: "migu", accountId: "migu", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["publish:migu"], edges: [] }, publications: [{ platform: "migu", accountId: "migu", miguTemplateId: "template" }] },
    outputs: { lyrics: false, cover: false, music: false }, music: { route: "manual", versionPolicy: "first" } };
  const summaryLimit = page.getByText("每批上传上限", { exact: true }).locator("..").locator("dd");
  await page.evaluate(plan => window.show("publicationSummary", false, plan), plan);
  await expect(summaryLimit).toHaveText("6");
  await page.evaluate(plan => window.show("publicationPlan", false, plan), plan);
  const form = page.getByRole("dialog", { name: "编辑计划" });
  const node = form.getByRole("button", { name: "配置咪咕音乐" });
  const settings = form.getByRole("group", { name: "咪咕音乐节点配置" });
  const input = settings.getByRole("textbox", { name: "上传目录" });
  const batchLimit = settings.getByRole("spinbutton", { name: "每批上传上限" });
  const save = form.getByRole("button", { name: "保存计划" });
  await expect(batchLimit).toHaveValue("6");
  await expect(settings.getByText(defaultMiguDirectory, { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(settings.getByRole("button", { name: "扫描上传目录" })).toHaveCount(0);
  await expect(settings.getByText("执行时自动扫描", { exact: false })).toBeVisible();
  await page.evaluate(() => {
    window.nodeScrolls = [];
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args) {
      if (this.matches(".plan-workflow-node-settings")) window.nodeScrolls.push(true);
      return scrollIntoView.apply(this, args);
    };
  });
  await node.click();
  await expect.poll(() => page.evaluate(() => window.nodeScrolls.length)).toBe(1);

  await input.fill("相对目录");
  await expect(save).toBeDisabled();
  const nextPath = String.raw`D:\Fixture Songs\第二批`;
  await input.fill(`  "${nextPath}"  `);
  for (const invalid of ["0", "11", "1.5", ""]) {
    await batchLimit.fill(invalid);
    await expect(batchLimit).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();
  }
  await batchLimit.fill("1");
  await expect(save).toBeEnabled();
  await save.click();
  const saved = await page.evaluate(() => window.saved);
  assert.equal(saved.workflow.publications[0].miguUploadDirectory, nextPath);
  assert.equal(saved.workflow.publications[0].miguBatchLimit, 1);

  await page.evaluate(plan => window.show("publicationSummary", false, plan), saved);
  await expect(page.getByText(nextPath, { exact: true })).toBeVisible();
  await expect(summaryLimit).toHaveText("1");
  await page.evaluate(plan => window.show("publicationPlan", false, plan), saved);
  await expect(input).toHaveValue(nextPath);
  await form.getByRole("combobox", { name: "发布账号", exact: true }).selectOption("migu-second");
  await form.getByRole("combobox", { name: "风格模板", exact: true }).selectOption("second-template");
  await expect(input).toHaveValue("");
  await expect(batchLimit).toHaveValue("1");
  await expect(save).toBeEnabled();
  await save.click();
  assert.deepEqual(await page.evaluate(() => window.saved.workflow.publications[0]),
    { platform: "migu", accountId: "migu-second", miguTemplateId: "second-template", miguBatchLimit: 1 });
  assert.deepEqual(await page.evaluate(() => window.miguScans), []);
});

test("an existing generation plan keeps its Migu account and selected template on edit", async t => {
  const page = await open(t);
  await page.evaluate(() => window.show("legacyMigu"));
  const form = page.getByRole("dialog", { name: "编辑计划" });
  await expect(form.getByRole("combobox", { name: "创作艺人", exact: true })).toHaveCount(0);
  await expect(form.getByRole("combobox", { name: "发布账号", exact: true })).toHaveValue("migu");
  await expect(form.getByRole("combobox", { name: "风格模板", exact: true })).toHaveValue("template");
  await form.getByRole("button", { name: "保存计划" }).click();
  const plan = await page.evaluate(() => window.saved);
  assert.equal(plan.workflow.accountId, "migu");
  assert.deepEqual(plan.workflow.downloadTarget, { platform: "migu", accountId: "migu", templateId: "template" });
});
