import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compileFunction } from "node:vm";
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

test("Qishui automation uses isolated contexts, global modes, and preserves account tabs", async t => {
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
  let accountContext, startup, sessions;
  let mode = "background";
  const automationLaunches = [];
  const automationContexts = [];
  const windowStates = [];
  t.after(async () => {
    await sessions?.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  sessions = new compiled.exports.PlatformBrowserSessions(root, async profile => {
    accountContext = await chromium.launchPersistentContext(profile, headlessChromiumOptions(chromium));
    await accountContext.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<h1>账号页</h1>" }));
    const tabs = accountContext.pages();
    assert.deepEqual(tabs.map(tab => tab.url()), ["about:blank"]);
    startup = tabs[0];
    return accountContext;
  }, undefined, () => mode, async (_provider, _storageState, requestedMode) => {
    automationLaunches.push(requestedMode);
    const browser = await chromium.launch(headlessChromiumOptions(chromium));
    const context = await browser.newContext();
    const states = new Map();
    windowStates.push(states);
    context.newCDPSession = async page => ({
      async send(method, input) {
        if (method === "Browser.getWindowForTarget") {
          return { windowId: 1, bounds: { windowState: states.get(page) ?? "normal" } };
        }
        assert.equal(method, "Browser.setWindowBounds");
        states.set(page, input.bounds.windowState);
      },
      async detach() {},
    });
    await context.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<h1>自动化创作页</h1>" }));
    automationContexts.push(context);
    return { context, close: () => browser.close() };
  });
  const account = { id: randomUUID(), name: "隔离汽水账号", provider: "qishui" };
  await sessions.open(account, "https://music.douyin.com/console/home", () => {});
  const userTab = await accountContext.newPage();
  await userTab.goto("https://music.douyin.com/console/profile");

  const first = await sessions.openQishuiStudio(account, () => {});
  assert.notEqual(first, startup, "automation must not reuse the account window tab");
  assert.notEqual(first.context(), accountContext, "automation must use an isolated context");
  assert.equal(first.url(), "https://music.douyin.com/studio/create");
  assert.equal(startup.isClosed(), false);
  assert.equal(userTab.url(), "https://music.douyin.com/console/profile");
  assert.deepEqual(accountContext.pages().map(tab => new URL(tab.url()).pathname).sort(), ["/console/home", "/console/profile"]);

  const second = await sessions.openQishuiStudio(account, () => {});
  assert.notEqual(second, first, "a later run opens a new task tab");
  assert.equal(second.context(), first.context(), "same-account background runs reuse their mode context");
  assert.deepEqual(automationLaunches, ["background"]);

  mode = "visible";
  const visiblePage = await sessions.openQishuiStudio(account, () => {});
  assert.notEqual(visiblePage.context(), first.context(), "global visible mode receives its own context");
  assert.deepEqual(automationLaunches, ["background", "visible"]);
  assert.equal(windowStates[1].get(visiblePage), "maximized", "visible mode maximizes its task page");
  assert.equal(startup.isClosed(), false);
  assert.equal(userTab.url(), "https://music.douyin.com/console/profile");
  assert.equal(automationContexts.length, 2);
});