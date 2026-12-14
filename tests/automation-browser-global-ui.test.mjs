import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const bundle = await build({
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import ConfigurationCenter from './src/renderer/pages/ConfigurationCenter';
    createRoot(document.body).render(<Context.Provider value={{data:{mode:'production'},go:()=>{},call:window.callFixture}}>
      <ConfigurationCenter initialCategory="automation" />
    </Context.Provider>);
  ` }, bundle: true, write: false, platform: "browser",
});

async function openConfiguration(t, call) {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 560, height: 700 } });
  await page.route("**/*", route => route.abort());
  await page.exposeFunction("callFixture", call);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return page;
}

test("one browser mode applies through configuration and is read back on reentry", async t => {
  let mode = "background";
  let reads = 0;
  const saves = [];
  const page = await openConfiguration(t, (method, input) => {
    if (method === "automation.browser.settings") { reads++; return { mode }; }
    if (method === "automation.browser.configure") { saves.push(input); mode = input.mode; return { mode }; }
    if (method === "automation.screenshot.list") return [];
    throw Error(method);
  });

  const panel = page.getByRole("tabpanel", { name: "浏览器自动化" });
  const setting = panel.getByRole("combobox", { name: "窗口显示方式", exact: true });
  await expect(panel.getByRole("combobox")).toHaveCount(1);
  await expect(setting.getByRole("option")).toHaveText(["显示窗口", "后台运行"]);
  await expect(setting).toBeEnabled();
  await expect(setting).toHaveValue("background");
  await setting.selectOption("visible");
  await expect(panel.getByRole("status")).toHaveText("已保存，下次启动自动化时生效。");
  await expect(setting).toHaveValue("visible");

  await page.getByRole("tab", { name: "外观" }).click();
  await expect(setting).toHaveCount(0);
  await page.getByRole("tab", { name: "浏览器自动化" }).click();
  await expect(setting).toHaveValue("visible");
  assert.equal(reads, 2);

  await setting.selectOption("background");
  await expect(panel.getByRole("status")).toHaveText("已保存，下次启动自动化时生效。");
  await expect(setting).toHaveValue("background");
  assert.deepEqual(saves, [{ mode: "visible" }, { mode: "background" }]);
});
