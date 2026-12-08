import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build, buildSync } from "esbuild";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const bundled = buildSync({ stdin: { contents: "export { Repository } from './src/core/database';", resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundled.outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Repository } = mod.exports;

test("1k series with 100 work IDs each read 50 rows in legacy order", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  repo.transaction(() => {
    for (let index = 0; index < 1000; index++) repo.save("series", {
      id: `series-${index}`, title: `系列 ${index}`, story: `故事 ${index}`,
      workIds: Array.from({ length: 100 }, (_, work) => `work-${index}-${work}`),
    });
  });
  samples.length = 0;
  const first = repo.seriesPage(50);
  assert.equal(first.items.length, 50);
  assert.equal(first.items[0].id, "series-0");
  assert.equal(first.items.at(-1).id, "series-49");
  assert.ok(first.nextCursor);
  assert.equal(samples.at(-1).rows, 51);
  const second = repo.seriesPage(50, first.nextCursor);
  assert.equal(second.items[0].id, "series-50");
  assert.equal(second.items.at(-1).id, "series-99");
  assert.deepEqual(repo.all("series").slice(0, 100).map(item => item.id), [...first.items, ...second.items].map(item => item.id));
  assert.ok(JSON.stringify(first).length < JSON.stringify(repo.all("series")).length / 10);
  t.diagnostic(`legacy overview would request ${Math.ceil(1000 * 100 / 200)} works.readMany batches; first page decoded 51 series`);
});

test("shared Renderer opens series lazily and loads more without scanning all work IDs", async t => {
  const { outputFiles } = await build({ entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build" });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 1000 } });
  page.setDefaultTimeout(6000);
  const url = "http://rainfall.test/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.addInitScript(() => {
    const series = Array.from({ length: 1000 }, (_, index) => ({
      id: `series-${index}`, title: `系列 ${index}`, story: `故事 ${index}`,
      workIds: Array.from({ length: 100 }, (_, work) => `work-${index}-${work}`),
    }));
    const data = { mode: "production", revisionToken: "0", artists: [], works: [],
      resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
      series: [], exceptions: [], revisions: [], runs: [], accounts: [], bindings: [], batches: [], units: [], targets: [] };
    window.testSeriesCalls = [];
    window.testWorkReads = [];
    window.rainfall = {
      call: async (method, input) => {
        if (method === "runtime") return { ok: true, value: {} };
        if (method === "snapshot" || method === "snapshot.workspace") return { ok: true, value: structuredClone(data) };
        if (method === "snapshot.revision") return { ok: true, value: data.revisionToken };
        if (method === "series.page") {
          window.testSeriesCalls.push(input);
          if (input.cursor === 50 && window.testFailPage50) {
            window.testFailPage50 = false;
            throw Error("临时读取失败");
          }
          if (input.cursor === 100 && window.testHoldPage) await new Promise(resolve => { window.testReleasePage = resolve; });
          const start = input.cursor ?? 0;
          return { ok: true, value: { items: series.slice(start, start + input.limit),
            nextCursor: start + input.limit < series.length ? start + input.limit : null } };
        }
        if (method === "works.readMany") {
          window.testWorkReads.push(input.ids);
          return { ok: true, value: input.ids.map(id => ({ id, title: `作品 ${id}` })) };
        }
        if (method === "works.summary") return { ok: true, value: { total: 0, audioA: 0, recent: [] } };
        if (method === "exceptions.summary") return { ok: true, value: { total: 0, recent: [] } };
        if (method === "series.save") {
          series.push({ ...input, id: `series-${series.length}` });
          data.revisionToken = String(Number(data.revisionToken) + 1);
          return { ok: true, value: series.at(-1) };
        }
        throw Error(`Unexpected call: ${method}`);
      },
    };
  });
  await page.goto(url);
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
  await expect(page.getByRole("heading", { name: "系列 0" })).toBeVisible();
  assert.equal(await page.evaluate(() => window.testSeriesCalls.length), 1);
  assert.equal(await page.evaluate(() => window.testWorkReads.length), 0);
  await page.getByText("管理系列", { exact: true }).click();
  const rows = page.locator("details.row");
  await expect(rows).toHaveCount(50);
  assert.equal(await page.evaluate(() => window.testWorkReads.length), 0);
  await rows.first().locator("summary").click();
  await expect(rows.first().getByText("作品 work-0-0")).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.testWorkReads.map(ids => ids.length)), [100]);
  await page.evaluate(() => { window.testFailPage50 = true; });
  await page.getByRole("button", { name: "加载更多系列" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "加载更多系列失败" })).toBeVisible();
  await page.getByRole("alert").filter({ hasText: "加载更多系列失败" }).getByRole("button", { name: "重试" }).click();
  await expect(rows).toHaveCount(100);
  await expect(rows.nth(50).getByText("系列 50")).toBeVisible();
  assert.equal(await page.evaluate(() => window.testWorkReads.length), 1);
  assert.deepEqual(await page.evaluate(() => window.testSeriesCalls.map(call => call.cursor ?? 0)), [0, 50, 50]);
  await page.evaluate(() => { window.testHoldPage = true; });
  await page.getByRole("button", { name: "加载更多系列" }).click();
  await expect.poll(() => page.evaluate(() => !!window.testReleasePage)).toBe(true);
  await page.getByLabel("新系列 / 专辑名").fill("新系列");
  await page.getByRole("button", { name: "按当前选择顺序建立系列" }).click();
  await expect(rows).toHaveCount(50);
  await page.evaluate(() => window.testReleasePage());
  await expect(rows).toHaveCount(50);
  assert.deepEqual(await page.evaluate(() => window.testSeriesCalls.map(call => call.cursor ?? 0)), [0, 50, 50, 100, 0]);
});
