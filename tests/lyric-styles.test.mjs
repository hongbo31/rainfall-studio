import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { createRequire } from "node:module";
import { ZipArchive } from "archiver";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const core = await build({ stdin: { resolveDir: project, contents: `
  export { Repository } from './src/core/database';
  export { styleEngine, drawStylePrompt, lyricStylesAction } from './src/core/lyric-styles';
  export { lyricStyleChunkSize } from './src/shared/lyric-styles';
  export { saveAccountLocalArtist, listAccountLocalArtists } from './src/core/account-local-artists';
  export { saveMiguTemplate, listMiguTemplates, resolveMiguCreation } from './src/core/migu-templates';
  export { saveQishuiStyle, listQishuiStyles } from './src/core/qishui-studio';
  export { baseArtistDefaults } from './src/shared/local-artist';
  export { DoubaoLyrics } from './src/core/doubao-lyrics';
  export { validate } from './src/shared/schemas';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const mod = { exports: {} };
compileFunction(core.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(mod, mod.exports, createRequire(import.meta.url), project);
const { Repository, styleEngine, drawStylePrompt, lyricStylesAction, lyricStyleChunkSize, saveAccountLocalArtist, listAccountLocalArtists,
  saveMiguTemplate, listMiguTemplates, resolveMiguCreation, saveQishuiStyle, listQishuiStyles, baseArtistDefaults, DoubaoLyrics, validate } = mod.exports;
const category = "流行抒情·通用";
const all = { emotion: "", query: "", page: 1, includeInstrumental: false };
const promptSummary = { id: randomUUID(), name: "旧引擎", revision: 2 };

function fixture(t) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  repo.save("promptTemplates", { ...promptSummary, content: "旧提示词全文" });
  const studio = { repo, mode: "production" };
  const call = (method, raw) => lyricStylesAction(studio, method, validate(method, raw));
  return { repo, call };
}

async function zipFixture() {
  const zip = new ZipArchive(), chunks = [];
  zip.on("data", chunk => chunks.push(chunk));
  const files = {
    [`output/${category}/风格1/示例/歌词分析.txt`]: "示例 歌词分析\n一、基础信息\n副歌用短句，第一人称叙事。原 Hook：专属原句。",
    [`output/${category}/风格1/示例/风格描述词.txt`]: "示例 风格描述词\n\n吉他与鼓刷。",
    "output/纯音乐BGM·通用/风格1/音乐/歌词分析.txt": "音乐 歌词分析\n纯音乐。",
    "output/纯音乐BGM·通用/风格1/音乐/风格描述词.txt": "音乐 风格描述词\n钢琴。",
    "output/汇总.csv": "歌名,歌手,音乐文件,歌词文件,大类,风格编号,风格名,年龄段,核心情绪,BPM,Hook\n示例,歌手,,,,S02,unknown,,怀念,,专属原句",
    "output/.cache/raw.json": '{"prompt":"不要导入"}',
  };
  for (const [name, content] of Object.entries(files)) zip.append(content, { name });
  await zip.finalize();
  return Buffer.concat(chunks);
}

async function importZip(call, zip) {
  const total = Math.ceil(zip.length / lyricStyleChunkSize), uploadId = randomUUID();
  let result;
  for (let index = 0; index < total; index++) result = await call("lyricStyles.uploadChunk", { uploadId, index, total,
    base64: zip.subarray(index * lyricStyleChunkSize, (index + 1) * lyricStyleChunkSize).toString("base64") });
  return result;
}

test("the built-in category samples only complete file pairs from its own subfolders", t => {
  const { repo, call } = fixture(t);
  const category = "粤语流行·46-60岁";
  assert.equal(call("lyricStyles.options", {}).length, 53);
  const list = call("lyricStyles.list", { ...all, genre: "粤语流行", age: "46-60岁" });
  assert.deepEqual([list.builtInCount, list.count, list.total], [1349, 1349, 5]);
  const entries = new Map(list.rows.map(row => {
    assert.equal(row.category, category);
    assert.equal(row.analysis, undefined);
    const [pair] = call("lyricStyles.read", { ids: [row.id] });
    assert.ok(pair.analysis.trim() && pair.description.trim());
    return [row.id, pair];
  }));
  for (let i = 0; i < 20; i++) {
    const sampled = drawStylePrompt(repo, category);
    const pair = entries.get(sampled.referenceId);
    assert.ok(pair);
    assert.ok(sampled.content.endsWith(["【风格描述词】", pair.description, "【歌词分析】", pair.analysis].join("\n")));
  }
  assert.throws(() => drawStylePrompt(repo, category, false, 80), /LYRIC_STYLE_PROMPT_TOO_LONG/u);
  const web = drawStylePrompt(repo, category, false, 3000);
  assert.ok(web.content.length <= 3000 && web.content.includes(entries.get(web.referenceId).analysis));
  assert.throws(() => drawStylePrompt(repo, category + "缺失"), /LYRIC_STYLE_NOT_FOUND/u);
});

test("the supplied ZIP imports paired Chinese paths and searchable emotions without exposing raw lyrics", {
  skip: !process.env.RAINFALL_LYRIC_STYLE_ZIP,
}, async t => {
  const { call } = fixture(t);
  const source = await fs.readFile(process.env.RAINFALL_LYRIC_STYLE_ZIP);
  assert.deepEqual(await importZip(call, source), { count: 1349 });
  assert.equal(call("lyricStyles.options", {}).length, 53);
  const list = call("lyricStyles.list", { ...all, query: "天上掉下个林妹妹" });
  assert.ok(list.rows.some(row => row.emotion.includes("认命")));
  assert.ok(call("lyricStyles.list", { ...all, genre: "国风古风", age: "18-30岁", query: "天上掉下个林妹妹" }).total);
  assert.ok(call("lyricStyles.list", all).total < 1349);
  assert.equal(call("lyricStyles.list", { ...all, includeInstrumental: true }).total, 1349);
  const [detail] = call("lyricStyles.read", { ids: [list.rows[0].id] });
  assert.ok(detail.rules.length && detail.music);
  await importZip(call, source);
  await assert.rejects(importZip(call, Buffer.from("not a ZIP")), /LYRIC_STYLE_INVALID/u);
  assert.equal(call("lyricStyles.list", all).count, 1349);
});

test("Doubao plan-owned jobs keep the paired prompt across reads and never use the custom prompt", t => {
  const { repo } = fixture(t);
  const accountId = randomUUID(), requestId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "doubao_web", name: "隔离账号" });
  const category = "粤语流行·46-60岁", engine = styleEngine(repo, category), pair = drawStylePrompt(repo, category);
  const service = new DoubaoLyrics(repo);
  service.start({ accountId, requestId, promptTemplateId: engine.id, mode: "fast", maxRounds: 1, targetScore: 90 },
    { runId: randomUUID(), attemptId: randomUUID(), itemId: randomUUID(), templateContent: pair.content,
      styleReferenceId: pair.referenceId, kind: "vocal" });
  const first = service.next(requestId);
  assert.ok(first.prompt.includes(pair.content));
  assert.doesNotMatch(first.prompt, /旧提示词全文/u);
  assert.equal(service.status({ accountId, requestId }).styleReferenceId, undefined);
});

test("manual Doubao combines the existing engine with only the selected style rules", async t => {
  const { repo, call } = fixture(t);
  const accountId = randomUUID(), requestId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "doubao_web", name: "豆包" });
  await importZip(call, await zipFixture());
  const { rows: [item] } = call("lyricStyles.list", { ...all, query: "歌手" });
  const [reference] = call("lyricStyles.read", { ids: [item.id] });
  const service = new DoubaoLyrics(repo);
  const input = { accountId, requestId, promptTemplateId: promptSummary.id, mode: "fast", maxRounds: 1, targetScore: 90,
    styleGuidance: reference.rules.join("\n") };
  service.start(input);
  assert.equal(service.start(input).requestId, requestId);
  assert.throws(() => service.start({ ...input, styleGuidance: "不同风格" }), /DOUBAO_REQUEST_CONFLICT/u);
  const { prompt } = service.next(requestId);
  assert.match(prompt, /旧提示词全文/u);
  assert.match(prompt, /用第一人称叙事/u);
  assert.doesNotMatch(prompt, /专属原句|吉他与鼓刷/u);
});

test("legacy platform templates keep the same custom prompt and enforce one source on save", async t => {
  const { repo, call } = fixture(t);
  await importZip(call, await zipFixture());
  const [fanqie, netease, tme, qishui, migu] = ["fanqie", "netease", "tme", "qishui", "migu"].map(provider =>
    repo.save("accounts", { id: randomUUID(), provider, name: provider }));
  for (const account of [fanqie, netease, tme]) {
    const old = repo.save("accountLocalArtists", { id: randomUUID(), accountId: account.id, name: "歌手甲", revision: 4,
      defaults: baseArtistDefaults, profile: { singer: "歌手甲" }, promptTemplateId: promptSummary.id });
    const [read] = listAccountLocalArtists(repo, account.id);
    assert.equal(read.id, old.id);
    assert.equal(read.revision, 4);
    assert.equal(read.promptTemplateId, promptSummary.id);
    const change = { id: old.id, expected: 4, accountId: account.id, defaults: old.defaults, profile: old.profile, lyricStyleId: category };
    assert.throws(() => saveAccountLocalArtist(repo, { ...change, promptTemplateId: promptSummary.id }), /LYRIC_STYLE_SOURCE_CONFLICT/u);
    const updated = saveAccountLocalArtist(repo, { ...change, promptTemplateId: null });
    assert.deepEqual([updated.promptTemplateId, updated.lyricStyleId, updated.revision], [null, category, 5]);
  }
  const qishuiSettings = { accountId: qishui.id, promptTemplateId: promptSummary.id, songType: "vocal", region: "global", artistLink: "none", voice: "female" };
  repo.save("settings", { id: `qishui-studio:${qishui.id}`, value: qishuiSettings });
  assert.equal(listQishuiStyles(repo, qishui.id)[0].settings.promptTemplateId, promptSummary.id);
  assert.equal(saveQishuiStyle(repo, { ...qishuiSettings, templateId: qishui.id, name: "旧模板",
    promptTemplateId: null, lyricStyleId: category }).settings.lyricStyleId, category);
  const oldQishuiValue = repo.get("settings", `qishui-studio:${qishui.id}`).value;
  assert.equal(oldQishuiValue.promptTemplateId, promptSummary.id);
  assert.equal(oldQishuiValue.lyricStyleId, undefined);
  assert.equal(listQishuiStyles(repo, qishui.id)[0].settings.promptTemplateId, null);

  const miguSettings = { accountId: migu.id, name: "测试模板", promptTemplateId: promptSummary.id, language: "中文",
    instrumental: false, genres: ["流行"], copyrightScope: "全球", creatorDeclaration: "AI工具原创生成", aName: "A版", bName: "B版" };
  const miguId = randomUUID();
  repo.save("settings", { id: `migu-templates:${migu.id}`, value: [{ ...miguSettings, id: miguId, revision: 1 }] });
  assert.equal(listMiguTemplates(repo, { accountId: migu.id })[0].promptTemplateId, promptSummary.id);
  assert.equal(resolveMiguCreation(repo, { accountId: migu.id, templateId: miguId }).prompt.content, "旧提示词全文");
  const changed = saveMiguTemplate(repo, { ...miguSettings, templateId: miguId, expectedRevision: 1, promptTemplateId: null, lyricStyleId: category });
  assert.deepEqual([changed.id, changed.promptTemplateId, changed.lyricStyleId], [miguId, null, category]);
  assert.equal(listMiguTemplates(repo, { accountId: migu.id })[0].lyricStyleId, category);
  const [oldMiguValue] = repo.get("settings", `migu-templates:${migu.id}`).value;
  assert.equal(oldMiguValue.promptTemplateId, promptSummary.id);
  assert.equal(oldMiguValue.lyricStyleId, undefined);
  const style = resolveMiguCreation(repo, { accountId: migu.id, templateId: miguId });
  assert.equal(style.prompt.lyricStyleId, category);
  assert.equal(style.prompt.name, category);
  assert.notEqual(style.prompt.id, promptSummary.id);
});

test("the prompt-management modules, single source selector and two manual forms use local data without dispatching", async t => {
  const { call } = fixture(t);
  const bundle = await build({ stdin: { resolveDir: project, loader: "tsx", contents: `
    import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {Context} from './src/renderer/context';
    import ConfigurationCenter from './src/renderer/pages/ConfigurationCenter';
    import LyricStyleSourceSelect from './src/renderer/components/LyricStyleSourceSelect';
    import {DoubaoLyricCard} from './src/renderer/components/DoubaoLyricAutomation';
    import TianyinLyricCard from './src/renderer/components/TianyinLyricAutomation';
    const runtime={};const data={mode:'production',artists:[],accountLocalArtists:[]};
    window.rainfall={neteaseTianyin:async(action)=>{await window.uiCall('tianyin:'+action,{});return {ok:true,value:{}};}};
    function Fixture(){const [source,change]=useState({promptTemplateId:${JSON.stringify(promptSummary.id)}});return <Context.Provider value={{runtime,data,call:window.uiCall,go(){},notify(){}}}>
      <ConfigurationCenter initialCategory='prompts'/><section aria-label='模板'><LyricStyleSourceSelect value={source} onChange={change}/></section>
      <DoubaoLyricCard accounts={[{id:crypto.randomUUID(),name:'豆包账号',provider:'doubao_web'}]}/>
      <TianyinLyricCard accounts={[{id:crypto.randomUUID(),name:'天音账号',provider:'netease_tianyin'}]}/>
    </Context.Provider>}; createRoot(document.getElementById('root')).render(<Fixture/>);
  ` }, bundle: true, platform: "browser", outdir: "fixture", write: false });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  const dispatches = [];
  await page.exposeFunction("uiCall", (method, input) => {
    if (method.startsWith("lyricStyles.")) return call(method, input);
    if (method === "promptLibrary.list") return [promptSummary];
    if (method.startsWith("doubaoLyrics.start") || method === "tianyin:generate") dispatches.push(method);
    return null;
  });
  await page.route("**/*", route => route.request().url() === "http://localhost/styles" ?
    route.fulfill({ contentType: "text/html; charset=utf-8", body: '<meta charset="utf-8"><div id="root"></div>' }) : route.abort());
  await page.goto("http://localhost/styles");
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const config = page.getByRole("region", { name: "提示词管理", exact: true });
  await expect(config.getByText("旧引擎", { exact: true })).toBeVisible();
  await config.getByRole("button", { name: "风格模块", exact: true }).click();
  await expect(config.locator('input[type="file"]')).toHaveCount(0);
  await expect(config.getByText(/导入作词风格 ZIP|内置 \d+ 组参考|共 \d+ 个风格目录/u)).toHaveCount(0);
  const directories = config.getByRole("group", { name: "风格目录", exact: true });
  await expect(directories.getByRole("button")).toHaveCount(53);
  await expect(directories.getByRole("button", { name: /纯音乐BGM·通用/u })).toBeVisible();
  await expect(config.getByRole("group", { name: "选择参考（最多 2 首）" })).toHaveCount(0);
  await config.getByLabel("搜索风格目录或参考").fill("粤语流行·46-60岁");
  await expect(directories.getByRole("button")).toHaveCount(1);
  await directories.getByRole("button", { name: /粤语流行·46-60岁.*5 组/u }).click();
  const children = config.getByRole("group", { name: "参考子目录" });
  await expect(children.getByRole("button")).toHaveCount(5);
  await children.getByRole("button", { name: "千千阕歌", exact: true }).click();
  await expect(config.getByText("歌词分析", { exact: true })).toBeVisible();
  await expect(config.getByText("风格描述词", { exact: true })).toBeVisible();
  await config.getByRole("button", { name: "全部风格目录" }).click();
  await expect(directories.getByRole("button")).toHaveCount(53);
  await expect(config.getByText("歌词分析", { exact: true })).toHaveCount(0);
  await importZip(call, await zipFixture());
  const selector = page.getByRole("region", { name: "模板", exact: true });
  await expect(selector.getByRole("radio", { name: "自定义提示词" })).toBeChecked();
  await expect(selector.getByRole("combobox", { name: "自定义提示词" })).toHaveValue(promptSummary.id);
  await selector.getByRole("radio", { name: "风格模块" }).check();
  const options = selector.getByRole("combobox", { name: "风格", exact: true });
  await options.selectOption("粤语流行·46-60岁");
  await expect(options).toHaveValue("粤语流行·46-60岁");
  await options.selectOption(category);
  await expect(selector.getByRole("radio", { name: "自定义提示词" })).not.toBeChecked();
  await expect(selector.getByRole("combobox", { name: "自定义提示词" })).toHaveCount(0);
  for (const provider of ["豆包网页版", "网易天音"]) {
    await page.getByRole("article", { name: provider, exact: true }).getByRole("button", { name: "执行" }).click();
    const dialog = page.getByRole("dialog");
    const tianyin = provider === "网易天音";
    if (tianyin) await dialog.getByLabel("作词文案").fill("写一首关于归家的歌");
    await dialog.getByText("从风格模块选择", { exact: true }).click();
    await dialog.getByRole("searchbox").fill("示例");
    await dialog.getByRole("checkbox", { name: /示例 · 流行抒情/ }).check();
    await dialog.getByRole("button", { name: "填入作词规则" }).click();
    const value = await dialog.getByLabel(tianyin ? "作词文案" : "作词风格补充").inputValue();
    assert.match(value, /第一人称/u);
    assert.doesNotMatch(value, /专属原句/u);
    if (tianyin) assert.ok(value.startsWith("写一首关于归家的歌"));
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);
  }
  assert.deepEqual(dispatches, []);
});
