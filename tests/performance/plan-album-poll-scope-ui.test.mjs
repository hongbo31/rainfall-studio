import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const origin = "http://127.0.0.1:9083";
const { outputFiles: [bundle] } = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import PlanAlbumOperations from './src/renderer/components/PlanAlbumOperations';
    const calls = window.fixtureCalls = [];
    const run = { id: 'run', stopRequested: false, snapshot: { publishTargets: [
      { platform: 'qqmusic', accountId: 'account', enabled: true, album: { mode: 'existing', albumId: 'album' } },
    ] } };
    const call = async (method, input, options) => {
      calls.push({ method, priority: options?.queryPriority });
      if (method === 'planAlbums.status') return { operations: [], bindings: [] };
      if (method === 'planAlbums.catalog') return [];
      if (method === 'planAlbums.capabilities') return { create: { available: false }, append: { available: false } };
      throw Error(method);
    };
    createRoot(document.getElementById('root')).render(
      <Context.Provider value={{ call }}>
        <PlanAlbumOperations run={run} items={[]} busy={false} act={async action => action()} />
      </Context.Provider>);
  ` }, bundle: true, write: false,
});

test("album status polls every four seconds while catalog and capabilities refresh less often", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  await page.route("**/*", route => route.request().url() === origin + "/"
    ? route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><div id="root"></div>' })
    : route.abort());
  await page.goto(origin + "/");
  await page.addScriptTag({ content: bundle.text });
  const readCounts = () => page.evaluate(() => Object.fromEntries(
    ["planAlbums.status", "planAlbums.catalog", "planAlbums.capabilities"].map(method =>
      [method, window.fixtureCalls.filter(call => call.method === method).length]),
  ));
  await assert.doesNotReject(async () => {
    await page.waitForFunction(() => window.fixtureCalls?.length === 3);
    assert.deepEqual(await readCounts(), {
      "planAlbums.status": 1, "planAlbums.catalog": 1, "planAlbums.capabilities": 1,
    });
  });

  await page.clock.fastForward(4_100);
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.method === "planAlbums.status").length === 2);
  assert.deepEqual(await readCounts(), {
    "planAlbums.status": 2, "planAlbums.catalog": 1, "planAlbums.capabilities": 1,
  });
  await page.getByRole("button", { name: "刷新专辑状态" }).click();
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.method === "planAlbums.catalog").length === 2);
  assert.deepEqual(await readCounts(), {
    "planAlbums.status": 3, "planAlbums.catalog": 2, "planAlbums.capabilities": 2,
  });
  await page.clock.fastForward(26_000);
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call.method === "planAlbums.catalog").length === 3);
  const after = await readCounts();
  assert.equal(after["planAlbums.catalog"], 3);
  assert.equal(after["planAlbums.capabilities"], 3);
  assert.ok(after["planAlbums.status"] >= 3);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const beforeHidden = await readCounts();
  await page.clock.fastForward(60_000);
  assert.deepEqual(await readCounts(), beforeHidden);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(expected => ["planAlbums.status", "planAlbums.catalog", "planAlbums.capabilities"]
    .every(method => window.fixtureCalls.filter(call => call.method === method).length === expected[method] + 1), beforeHidden);
  assert.deepEqual(await readCounts(), Object.fromEntries(
    Object.entries(beforeHidden).map(([method, count]) => [method, count + 1]),
  ));
});
