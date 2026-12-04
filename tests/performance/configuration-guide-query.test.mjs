import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import ConfigurationCenter from './src/renderer/pages/ConfigurationCenter';
    window.fixtureCalls = [];
    window.fixturePlans = 5;
    const value = {
      data: { mode: 'production' }, go: () => {}, notify: () => {},
      call: async method => {
        window.fixtureCalls.push(method);
        if (method === 'configuration.setupStatus') return { profiles: 2, plans: window.fixturePlans };
        if (method === 'planCenter.list') return { plans: [] };
        return [];
      },
    };
    createRoot(document.getElementById('root')).render(
      <Context.Provider value={value}><ConfigurationCenter initialCategory="prompts" /></Context.Provider>
    );
  ` },
  bundle: true, write: false, outdir: "configuration-guide-fixture",
});

test("configuration guide only requests a compact summary while expanded", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.abort());
  await page.clock.install();
  await page.setContent('<meta charset="utf-8"><div id="root"></div>');
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });

  const button = page.getByText("首次使用引导", { exact: true });
  const checklist = page.getByRole("region", { name: "空间准备" });
  const guideCalls = () => page.evaluate(() => window.fixtureCalls.filter(method => method !== "promptLibrary.list"));
  await expect(button).toBeVisible();
  await page.clock.fastForward(6100);
  assert.deepEqual(await guideCalls(), []);

  await button.click();
  await expect(checklist.getByText("已保存 5 项")).toBeVisible();
  assert.deepEqual(await guideCalls(), ["configuration.setupStatus"]);
  await page.evaluate(() => { window.fixturePlans = 6; });
  await page.clock.fastForward(6100);
  await expect(checklist.getByText("已保存 6 项")).toBeVisible();
  assert.deepEqual(await guideCalls(), ["configuration.setupStatus", "configuration.setupStatus"]);

  await button.click();
  await expect(page.locator(".first-setup")).toHaveCount(0);
  await page.clock.fastForward(6100);
  assert.deepEqual(await guideCalls(), ["configuration.setupStatus", "configuration.setupStatus"]);
});
