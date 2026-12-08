import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { headlessChromiumOptions } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("../src/main/qishui-browser-window.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm",
});
const { setQishuiWindowMode } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("Qishui keeps the same form window minimized until the user opens it", async () => {
  const states = [];
  let windowState = "normal";
  let detached = 0;
  const page = {
    context: () => ({ async newCDPSession(target) {
      assert.equal(target, page);
      return {
        async send(method, input) {
          if (method === "Browser.getWindowForTarget") return { windowId: 42, bounds: { windowState } };
          assert.equal(method, "Browser.setWindowBounds");
          assert.equal(input.windowId, 42);
          windowState = input.bounds.windowState;
          states.push(windowState);
        },
        async detach() { detached++; },
      };
    } }),
  };
  await setQishuiWindowMode(page, "background");
  await setQishuiWindowMode(page, "background");
  await setQishuiWindowMode(page, "visible");
  assert.deepEqual(states, ["minimized", "normal", "maximized"]);
  assert.equal(detached, 3);
});

test("Qishui uses the global window mode on launches and preserves the account's other tabs", async t => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/main/browser-accounts.ts", import.meta.url))],
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  });
  const compiled = { exports: {} };
  compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
    compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
  );
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "rainfall-qishui-tabs-"));
  let context, startup;
  let mode = "background";
  const windowStates = new Map();
  t.after(async () => {
    await context?.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const sessions = new compiled.exports.PlatformBrowserSessions(root, async profile => {
    context = await chromium.launchPersistentContext(profile, headlessChromiumOptions(chromium));
    context.newCDPSession = async page => ({
      async send(method, input) {
        if (method === "Browser.getWindowForTarget") {
          return { windowId: 1, bounds: { windowState: windowStates.get(page) ?? "normal" } };
        }
        assert.equal(method, "Browser.setWindowBounds");
        windowStates.set(page, input.bounds.windowState);
      },
      async detach() {},
    });
    await context.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<h1>创作页</h1>" }));
    const tabs = context.pages();
    assert.deepEqual(tabs.map(tab => tab.url()), ["about:blank"]);
    startup = tabs[0];
    return context;
  }, undefined, () => mode);
  const account = { id: randomUUID(), name: "隔离汽水账号", provider: "qishui" };
  mode = "visible";
  const first = await sessions.openQishuiStudio(account, () => {}, "background");
  assert.ok(first === startup, "the creation page must reuse the startup tab");
  assert.equal(windowStates.get(first), "minimized");
  assert.deepEqual(context.pages().map(tab => tab.url()), ["https://music.douyin.com/studio/create"]);

  mode = "visible";
  const openingRelease = first.waitForEvent("popup");
  await first.evaluate(() => { window.open("/console/release", "_blank", "popup"); });
  const release = await openingRelease;
  await expect.poll(() => windowStates.get(release)).toBe("minimized");

  const userTab = await context.newPage();
  const second = await sessions.openQishuiStudio(account, () => {});
  assert.ok(second !== first, "a later run must not overwrite the existing tab");
  assert.equal(windowStates.get(second), "maximized");
  assert.equal(first.isClosed(), false);
  assert.equal(userTab.url(), "about:blank");
});
