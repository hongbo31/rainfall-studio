import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { observeVisibleBrowserWindows, sizeOpenedBrowserPage, showBrowserPage } from './src/main/browser-window';
  export { launchAccountBrowser } from './src/main/browser-accounts';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { observeVisibleBrowserWindows, sizeOpenedBrowserPage, showBrowserPage, launchAccountBrowser } = module.exports;

test("managed visible Chromium maximizes the first and later windows and leaves minimized windows alone until opened", async () => {
  const calls = [];
  const context = new EventEmitter();
  const makePage = (id, windowState = "normal") => ({ id, windowState, context: () => context,
    async bringToFront() { calls.push([id, "foreground"]); } });
  const first = makePage(1);
  const separateWindow = makePage(2);
  const minimized = makePage(3, "minimized");
  context.pages = () => [first];
  context.newCDPSession = async page => ({
    async send(method, input) {
      if (method === "Browser.getWindowForTarget") return { windowId: page.id, bounds: { windowState: page.windowState } };
      assert.equal(method, "Browser.setWindowBounds");
      assert.equal(input.windowId, page.id);
      page.windowState = input.bounds.windowState;
      calls.push([page.id, page.windowState]);
    },
    async detach() {},
  });
  await observeVisibleBrowserWindows(context);
  context.emit("page", separateWindow);
  context.emit("page", minimized);
  await sizeOpenedBrowserPage(context, separateWindow);
  await sizeOpenedBrowserPage(context, minimized);
  assert.deepEqual(calls, [[1, "maximized"], [2, "maximized"]]);
  await showBrowserPage(minimized);
  assert.deepEqual(calls.slice(2), [[3, "normal"], [3, "maximized"], [3, "foreground"]]);
});

test("an actual headless account browser gives its first page and new pages a desktop-sized viewport", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-window-layout-"));
  let context;
  t.after(async () => {
    await context?.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  context = await launchAccountBrowser(root, "suno_cn", true);
  const first = context.pages()[0] ?? await context.newPage();
  const next = await context.newPage();
  for (const page of [first, next]) {
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.deepEqual(viewport, { width: 1920, height: 1080 });
  }
});
