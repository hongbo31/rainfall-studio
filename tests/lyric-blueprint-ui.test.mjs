import test from "node:test";
import { Buffer } from "node:buffer";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const url = "http://127.0.0.1/";
const promptId = "2b88bc38-1484-4839-a4e5-c2594daf34ac";
const chart = "https://music.163.com/discover/toplist?id=5059642708";
const otherChart = "https://music.163.com/discover/toplist?id=5059661515";
const track = {
  title: "夜色里的弦",
  artist: "示例歌手",
  trackUrl: "https://music.163.com/song?id=1234",
  sourceUrl: chart,
  sourceName: "国风热歌榜",
  observedOn: "2026-12-05",
  rank: 2,
};
const blueprint = { requestedCount: 1, tracks: [track], selectedAt: "2026-12-05T00:00:00.000Z" };
const snapshot = {
  mode: "production", artists: [], accountLocalArtists: [], accounts: [], works: [], series: [], exceptions: [], runs: [],
  revisions: [], assets: [], resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
};
const { outputFiles } = await build({
  entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build",
});

async function mount(t, call, renderer = outputFiles) {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 680 } });
  page.setDefaultTimeout(4500);
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.exposeFunction("blueprintFixtureCall", async (method, input) => {
    if (method === "snapshot") return { ok: true, value: snapshot };
    if (method === "runtime") return { ok: true, value: {} };
    if (method === "apiProfile.list") return { ok: true, value: [] };
    if (method === "generationConfig.read") return { ok: true, value: { roles: { text: null, image: null, music: null } } };
    return call(method, input);
  });
  await page.addInitScript(() => { window.rainfall = { call: window.blueprintFixtureCall }; });
  await page.goto(url);
  const style = renderer.find(file => file.path.endsWith(".css"));
  if (style) await page.addStyleTag({ content: style.text });
  await page.addScriptTag({ content: renderer.find(file => file.path.endsWith(".js") || file.path === "<stdout>").text });
  return page;
}

test("prompt settings load, save and sync chart sources and import a local candidate list", async t => {
  const requests = [];
  let failedOnce = false;
  let view = { count: null, effectiveCount: 1, sources: [chart], candidates: 12, recent: 3, available: 9, lastSyncedAt: null };
  const page = await mount(t, (method, input) => {
    if (method === "promptLibrary.list") return {
      ok: true, value: [{ id: promptId, name: "国风技法", revision: 2, updatedAt: "2026-12-05T00:00:00.000Z" }],
    };
    if (method.startsWith("promptLibrary.blueprints.")) {
      requests.push([method, input]);
      if (method.endsWith(".save")) view = { ...view, count: input.count, effectiveCount: input.count, sources: input.sources };
      if (method.endsWith(".sync")) {
        if (!failedOnce) {
          failedOnce = true;
          return { ok: false, error: { code: "LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED", message: "fixture" } };
        }
        view = { ...view, candidates: 50, available: 47, lastSyncedAt: "2026-12-05T00:00:00.000Z", failedSources: 1 };
      }
      if (method.endsWith(".import")) view = { ...view, candidates: 51, available: 48 };
      return { ok: true, value: view };
    }
    return { ok: false, error: { code: "UNEXPECTED_TEST_CALL", message: method } };
  });
  await page.getByRole("button", { name: "配置中心", exact: true }).click();
  await page.getByRole("tab", { name: "提示词管理" }).click();
  await page.setViewportSize({ width: 560, height: 520 });
  const entry = page.getByRole("button", { name: /蓝本歌曲.*国风技法/u });
  await entry.click();
  const dialog = page.getByRole("dialog", { name: "蓝本歌曲" });
  await expect(dialog.getByText(/候选 12 首.*可选 9 首.*3\/500 首/u)).toBeVisible();
  await expect(dialog.getByLabel("网易云榜单链接")).toHaveValue(chart);
  expect((await dialog.boundingBox()).width).toBeLessThanOrEqual(560);
  await dialog.getByLabel("每次选用").selectOption("2");
  await dialog.getByLabel("网易云榜单链接").fill(otherChart);
  await dialog.getByRole("button", { name: "保存并同步" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(/读取网易云榜单失败/u);
  expect(requests.slice(0, 3)).toEqual([
    ["promptLibrary.blueprints.read", { id: promptId }],
    ["promptLibrary.blueprints.save", { id: promptId, count: 2, sources: [otherChart] }],
    ["promptLibrary.blueprints.sync", { id: promptId }],
  ]);
  await dialog.getByRole("button", { name: "同步榜单" }).click();
  await expect(dialog.getByText(/候选 50 首.*可选 47 首/u)).toBeVisible();
  await expect(dialog.getByText(/1 个榜单同步失败/u)).toBeVisible();

  const text = "歌名,歌手,歌曲链接,来源链接,来源名称\n夜色里的弦,示例歌手,https://music.163.com/song?id=1234," + chart + ",国风热歌榜";
  const importer = dialog.getByLabel("导入曲目");
  const oversized = Buffer.from('"\n'.repeat(280_000));
  await importer.setInputFiles({ name: "cannot-fit-request.csv", mimeType: "text/csv", buffer: oversized });
  await expect(dialog.getByRole("alert")).toHaveText("曲目文件过大，请拆分后重新导入。");
  expect(requests.some(([method]) => method.endsWith(".import"))).toBe(false);
  await importer.setInputFiles({ name: "国风.csv", mimeType: "text/csv", buffer: Buffer.from(text) });
  await expect(dialog.getByText(/候选 51 首.*可选 48 首/u)).toBeVisible();
  expect(requests.at(-1)).toEqual(["promptLibrary.blueprints.import", { id: promptId, text }]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
});

test("writing history shows source-linked tracks or an original-work status and accepts legacy records", async t => {
  const completed = { state: "complete", phase: "generate", profileLabel: "离线夹具", modelId: "fixture", songType: "instrumental",
    currency: "CNY", maxRewrites: 0, rewrites: 0, spentMicros: 0, budgetMicros: 3000, createdAt: "2026-12-05T00:00:00.000Z",
    versions: [{ id: "first", title: "新作", alternateTitle: "备选", style: "国风", review: null }] };
  const jobs = [
    { ...completed, id: "selected", title: "已选蓝本记录", blueprint },
    { ...completed, id: "empty", title: "原创记录", blueprint: { ...blueprint, tracks: [] } },
    { ...completed, id: "legacy", title: "旧作词记录" },
  ];
  const page = await mount(t, (method, input) => {
    if (method === "lyricWriting.list") return { ok: true, value: jobs };
    if (method === "lyricWriting.read") return { ok: true, value: jobs.find(job => job.id === input.id) };
    if (method === "promptLibrary.list") return { ok: true, value: [] };
    return { ok: false, error: { code: "UNEXPECTED_TEST_CALL", message: method } };
  });
  await page.getByRole("button", { name: "AI作词", exact: true }).click();
  const open = title => page.getByRole("listitem").filter({ hasText: title }).getByRole("button", { name: "查看", exact: true }).click();
  await open("已选蓝本记录");
  await page.getByText("参考蓝本 · 1 首", { exact: true }).click();
  const song = page.getByRole("link", { name: track.title });
  const source = page.getByRole("link", { name: track.sourceName });
  await expect(song).toHaveAttribute("href", track.trackUrl);
  await expect(song).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("href", chart);
  await expect(source).toHaveAttribute("rel", "noopener noreferrer");
  await expect(page.getByText(/示例歌手/u)).toBeVisible();
  await expect(page.locator('time[datetime="2026-12-05"]')).toBeVisible();

  await page.getByRole("button", { name: "返回 AI作词" }).click();
  await open("原创记录");
  await expect(page.getByText("本轮暂无可用蓝本，按提示词原创。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回 AI作词" }).click();
  await open("旧作词记录");
  await expect(page.getByText(/参考蓝本|本轮暂无可用蓝本/u)).toHaveCount(0);
});

test("completed instrumental plan loads its blueprint evidence only when opened", async t => {
  const result = await build({
    stdin: { sourcefile: "blueprint-plan-fixture.tsx", resolveDir: process.cwd(), loader: "tsx", contents: [
      "import React from 'react'; import {createRoot} from 'react-dom/client';",
      "import { Context } from './src/renderer/context';",
      "import PlanCenter from './src/renderer/pages/PlanCenter';",
      "const call = async (method, input) => {const response = await window.rainfall.call(method, input); if (!response.ok) throw Error(response.error.code); return response.value;};",
      "const data = {mode:'production',artists:[],works:[]};",
      "createRoot(document.getElementById('root')).render(<Context.Provider value={{ data, call, notify:()=>{} }}><PlanCenter initialRunId='run' /></Context.Provider>);",
    ].join("\n") },
    write: false, bundle: true,
  });
  const plan = { id: "plan", title: "纯音乐测试", songType: "instrumental", publishTargets: [], material: { source: "creation" },
    music: { route: "pule" }, outputs: { cover: false, music: false }, authorization: { publish: false } };
  const run = { id: "run", planId: plan.id, snapshot: plan, state: "completed", planRevision: 1, createdAt: blueprint.selectedAt };
  const item = { id: "item", runId: run.id, ordinal: 1, state: "completed", versions: [] };
  const attempt = { id: "attempt", runId: run.id, itemId: item.id, stage: "lyric_write", state: "succeeded", externalTaskId: "job",
    result: { hasLyricBlueprint: true } };
  let lyricReads = 0;
  const page = await mount(t, method => {
    if (method === "planCenter.listPreferences") return { ok: true, value: { platform: null, pageSize: 50 } };
    if (method === "planCenter.dashboard") return { ok: true, value: { rows: [], page: 1, pageSize: 50, total: 0 } };
    if (method === "planCenter.runDetail") return { ok: true, value: { run, items: [item], stageAttempts: [attempt], publishAttempts: [] } };
    if (method === "lyricWriting.read") {
      lyricReads++;
      return { ok: true, value: { versions: [], blueprint: { ...blueprint, tracks: [
        { ...track, sourceUrl: "file:///local-data.csv", sourceName: "本地文件地址" },
      ] } } };
    }
    return { ok: false, error: { code: "NOT_FOUND", message: method } };
  }, result.outputFiles);
  await expect(page.getByRole("region", { name: "执行结果" })).toBeVisible();
  expect(lyricReads).toBe(0);
  await page.getByText("查看蓝本歌曲", { exact: true }).click();
  await page.getByText("参考蓝本 · 1 首", { exact: true }).click();
  expect(lyricReads).toBe(1);
  await expect(page.getByRole("link", { name: track.title })).toHaveAttribute("href", track.trackUrl);
  await expect(page.getByText("本地文件地址", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "本地文件地址" })).toHaveCount(0);
});
