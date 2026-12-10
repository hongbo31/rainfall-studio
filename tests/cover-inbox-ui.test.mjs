import test from "node:test";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("plan details explain a cover address failure and retry only the original request", async t => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: path.resolve(import.meta.dirname, ".."),
      loader: "tsx",
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Context } from './src/renderer/context';
        import PlanRunAssets from './src/renderer/components/PlanRunAssets';

        const item = { id: 'song-one', workId: 'original-work', ordinal: 1, reason: 'HTTP_ADDRESS_REJECTED', versions: [] };
        const run = { state: 'blocked', snapshot: {
          artistId: 'artist', material: { source: 'workflow' },
          workflow: { browserMusic: { provider: 'suno_cn' } },
          outputs: { music: true, cover: true }, music: { route: 'pule' }, authorization: { publish: false },
        } };
        const failed = {
          workId: item.workId, planItemId: item.id, requestId: 'original-request', directory: 'fixture/original-cover',
          state: 'waiting', provider: 'doubao_image', modelId: 'doubao-seedream-5-5-261028',
          generation: { state: 'failed', reason: 'HTTP_ADDRESS_REJECTED' },
        };
        const unrelated = { ...failed, planItemId: 'different-plan-item', requestId: 'different-request',
          directory: 'fixture/different-cover', generation: { state: 'failed', reason: 'IMAGE_HTTP_429' } };
        const legacy = { ...failed, planItemId: undefined, requestId: 'legacy-request', directory: 'fixture/legacy-cover' };
        const unknown = { ...failed, generation: { state: 'unknown', reason: 'IMAGE_DOWNLOAD_FAILED' } };
        let current = failed;
        window.coverCalls = [];
        window.coverStatusTimes = [];
        const context = { go: () => {}, call: async (method, input) => {
          window.coverCalls.push({ method, input });
          if (method === 'cover.inboxStatus') {
            window.coverStatusTimes.push(Date.now());
            if (window.coverFixture === 'legacy') return [legacy, unrelated];
            if (window.coverFixture === 'unrelated') return [unrelated];
            if (window.coverFixture === 'unknown') return [unknown, unrelated];
            return [current, legacy, unrelated];
          }
          if (method === 'cover.retryImage') {
            current = { ...failed, generation: undefined };
            return current;
          }
          throw Error('Unexpected cover call: ' + method);
        } };
        createRoot(document.getElementById('root')).render(
          <Context.Provider value={context}>
            <PlanRunAssets item={item} run={run} coverRequestId={failed.requestId} workPicker={{ items: [] }} />
          </Context.Provider>,
        );
      `,
    },
    bundle: true,
    write: false,
  });
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  const url = "http://rainfall.test/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(url);
  await page.addScriptTag({ content: outputFiles[0].text });

  const summary = page.locator("summary", { hasText: "导入专属封面" });
  const message = page.getByText("封面域名未解析到可用的公网地址，出图请求未发送。请检查网络后重试封面。", { exact: true });
  const retry = page.getByRole("button", { name: /^重试豆包封面/ });
  await expect(summary).toHaveText("导入专属封面 · 封面网络地址校验失败");
  await expect(message).toBeHidden();
  await expect(retry).toHaveCount(0);

  await summary.click();
  await expect(message).toBeVisible();
  const directory = page.getByRole("textbox", { name: "图片保存目录" });
  await expect(directory).toHaveValue("fixture/original-cover");
  await expect(retry).toContainText("参考 ¥0.13/张");
  await retry.click();

  const retries = () => page.evaluate(() => window.coverCalls.filter(({ method }) => method === "cover.retryImage"));
  await expect.poll(retries).toEqual([{
    method: "cover.retryImage",
    input: { workId: "original-work", requestId: "original-request", confirmedModelId: "doubao-seedream-5-5-261028" },
  }]);
  await expect(summary).toHaveText("导入专属封面");
  await expect(retry).toHaveCount(0);

  await page.evaluate(() => { window.coverFixture = "unknown"; });
  await page.clock.runFor(5000);
  await expect(summary).toHaveText("导入专属封面 · 生成结果待核对");
  await expect(page.getByText("已出图，图片下载失败。", { exact: true })).toBeVisible();
  await expect(directory).toHaveValue("fixture/original-cover");
  await expect(retry).toHaveCount(0);

  await page.evaluate(() => { window.coverFixture = "legacy"; });
  await page.clock.runFor(5000);
  await expect(directory).toHaveCount(0);
  await expect(retry).toHaveCount(0);

  await page.evaluate(() => { window.coverFixture = "unrelated"; });
  await page.clock.runFor(5000);
  await expect(directory).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect.poll(async () => (await retries()).length).toBe(1);

  const statusCalls = () => page.evaluate(() => window.coverCalls.filter(({ method }) => method === "cover.inboxStatus").length);
  await summary.click();
  await page.clock.runFor(100);
  await page.clock.runFor(29_000);
  expect(await page.evaluate(() => Date.now() - window.coverStatusTimes.at(-1))).toBeGreaterThan(20_000);
  const collapsed = await statusCalls();
  await page.clock.runFor(10_000);
  await expect.poll(statusCalls).toBe(collapsed + 1);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hidden = await statusCalls();
  await page.clock.runFor(60_000);
  expect(await statusCalls()).toBe(hidden);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(statusCalls).toBe(hidden + 1);
  await summary.click();
  await expect.poll(statusCalls).toBe(hidden + 2);
});
