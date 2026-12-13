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

test("汽水工程和发行可以在同一浏览器的两个窗口隔离登录", async t => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/main/browser-accounts.ts", import.meta.url))],
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  });
  const compiled = { exports: {} };
  const require = createRequire(import.meta.url);
  const launches = [];
  const requireFixture = id => {
    if (id !== "playwright-core") return require(id);
    return { ...require(id), chromium: { async launch(options) {
      assert.equal(options.headless, true);
      const browser = await chromium.launch({ ...options, ...headlessChromiumOptions(chromium) });
      launches.push(browser);
      const createContext = browser.newContext.bind(browser);
      browser.newContext = async options => {
        const context = await createContext(options);
        await context.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<h1>汽水测试页</h1>" }));
        return context;
      };
      return browser;
    } } };
  };
  compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
    compiled, compiled.exports, requireFixture, process.cwd(),
  );
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "rainfall-qishui-tabs-"));
  const sessions = new compiled.exports.PlatformBrowserSessions(root, async () => assert.fail("测试无需打开账号档案"),
    undefined, () => "background");
  t.after(async () => {
    await sessions.closeTaskWindows();
    await Promise.allSettled(launches.map(browser => browser.close()));
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const miaoxiang = { id: randomUUID(), name: "妙响账号", provider: "miaoxiang" };
  const publisher = { id: randomUUID(), name: "汽水账号", provider: "qishui" };
  const url = "https://music.douyin.com/console/complete-publish-astra?issuedId=test";
  const studio = await sessions.openQishuiStudio(miaoxiang, () => {});
  const release = await sessions.openQishuiStudioRelease(publisher, url, () => {}, studio);
  assert.equal(launches.length, 1);
  assert.equal(studio.context().browser(), release.context().browser());
  assert.notEqual(studio.context(), release.context());
  const windowId = async page => {
    const cdp = await page.context().newCDPSession(page);
    try { return (await cdp.send("Browser.getWindowForTarget")).windowId; }
    finally { await cdp.detach(); }
  };
  assert.notEqual(await windowId(studio), await windowId(release));
  await studio.evaluate(() => { document.cookie = "account=miaoxiang"; });
  await release.evaluate(() => { document.cookie = "account=publisher"; });
  assert.equal(await studio.evaluate(() => document.cookie), "account=miaoxiang");
  assert.equal(await release.evaluate(() => document.cookie), "account=publisher");

  const planA = randomUUID();
  const planB = randomUUID();
  const firstPlan = await sessions.openQishuiStudio(miaoxiang, () => {}, "background", undefined, planA);
  const secondPlan = await sessions.openQishuiStudio(miaoxiang, () => {}, "background", undefined, planB);
  await assert.rejects(sessions.openQishuiStudioRelease(publisher, url, () => {}, secondPlan, planA),
    /QISHUI_RELEASE_BROWSER_SCOPE_CHANGED/);
  const firstPlanRelease = await sessions.openQishuiStudioRelease(publisher, url, () => {}, firstPlan, planA);
  const secondPlanRelease = await sessions.openQishuiStudioRelease(publisher, url.replace("test", "second"), () => {}, secondPlan, planB);
  assert.equal(launches.length, 1);
  assert.equal(firstPlan.context().browser(), secondPlan.context().browser());
  assert.notEqual(firstPlan.context(), secondPlan.context());
  assert.notEqual(firstPlan.context(), studio.context());
  assert.notEqual(firstPlanRelease.context(), release.context());
  assert.notEqual(firstPlanRelease.context(), secondPlanRelease.context());
  const formUrl = "https://music.douyin.com/console/publish";
  await sessions.open(publisher, formUrl + "?plan=first", () => {}, undefined, "background", planA);
  await sessions.open(publisher, formUrl + "?plan=second", () => {}, undefined, "background", planB);
  assert.equal((await sessions.qishuiPage(publisher.id, planA)).url(), formUrl + "?plan=first");
  assert.equal((await sessions.qishuiPage(publisher.id, planB)).url(), formUrl + "?plan=second");
  await assert.rejects(sessions.qishuiPage(publisher.id, randomUUID()), /QISHUI_WINDOW_REQUIRED/);
  await firstPlan.evaluate(() => {
    document.cookie = "activePlan=first";
    localStorage.setItem("conversation", "first");
  });
  assert.deepEqual(await secondPlan.evaluate(() => [document.cookie, localStorage.getItem("conversation")]), ["", null]);
  const firstContext = firstPlan.context();
  await firstPlan.close();
  await sessions.closeIdleQishuiStudio(miaoxiang.id, firstContext);
  const nextStage = await sessions.openQishuiStudio(miaoxiang, () => {}, "background", undefined, planA);
  assert.equal(nextStage.context(), firstContext);
  assert.equal(await nextStage.evaluate(() => localStorage.getItem("conversation")), "first");
  await nextStage.close();
  await sessions.closeIdleQishuiStudio(miaoxiang.id, firstContext, planB);
  const ownPage = await sessions.openQishuiStudio(miaoxiang, () => {}, "background", undefined, planA);
  assert.equal(ownPage.context(), firstContext);
  await ownPage.close();
  await sessions.closeIdleQishuiStudio(miaoxiang.id, firstContext, planA);
  const freshStage = await sessions.openQishuiStudio(miaoxiang, () => {}, "background", undefined, planA);
  assert.notEqual(freshStage.context(), firstContext);
  assert.equal(firstPlanRelease.isClosed(), false);
  await sessions.closeQishuiPlanSessions(planA);
  assert.equal(freshStage.isClosed(), true);
  assert.equal(firstPlanRelease.isClosed(), true);
  assert.equal(secondPlan.isClosed(), false);
  assert.equal(secondPlanRelease.isClosed(), false);
  assert.equal(studio.isClosed(), false);
  await sessions.closeQishuiPlanSessions(planB);
  assert.equal(secondPlan.isClosed(), true);

  const extra = await sessions.openQishuiStudio(miaoxiang, () => {});
  assert.notEqual(extra, studio);
  assert.equal(extra.context(), studio.context());
  await studio.close();
  await sessions.closeIdleQishuiStudio(miaoxiang.id, studio.context());
  assert.equal(extra.isClosed(), false);
  await extra.close();
  await sessions.closeIdleQishuiStudio(miaoxiang.id, extra.context());
  assert.equal(studio.isClosed(), true);
  assert.equal(extra.isClosed(), true);
  assert.equal(release.isClosed(), false);
  await release.close();
  await sessions.closeIdleQishuiStudio(publisher.id, release.context());
  assert.equal(release.isClosed(), true);
  assert.equal(launches[0].isConnected(), false);
});
