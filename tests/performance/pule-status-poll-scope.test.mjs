import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const origin = "http://127.0.0.1:9087";
const { outputFiles: [bundle] } = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import PuleBrowserGeneration from './src/renderer/components/PuleBrowserGeneration';
    const calls = window.fixtureCalls = [];
    const inputs = window.fixtureInputs = [];
    const jobs = window.fixtureJobs = { puleBrowser: [], sunoCnBrowser: [] };
    window.rainfall = {
      call: async (method, input = {}) => {
        calls.push(method);
        inputs.push({ method, input });
        if (method.endsWith('.status')) return { ok: true, value: jobs[method.split('.')[0]] };
        if (method.endsWith('.historyPage')) return { ok: true, value: { rows: [], total: 0 } };
        throw Error(method);
      },
    };
    const value = { data: { mode: 'production', accounts: [], artists: [] }, runtime: {},
      call: async () => {}, go: () => {}, refresh: async () => {}, notify: () => {},
      play: () => {}, selected: [], setSelected: () => {}, importAsset: async () => {},
      exportArtifact: async () => {} };
    createRoot(document.getElementById('root')).render(<Context.Provider value={value}>
      <PuleBrowserGeneration node={{ id: 'yourmusic', label: '谱乐 AI', available: true }} accounts={[]} />
      <PuleBrowserGeneration node={{ id: 'suno_cn', label: '苏诺之音', available: true }} accounts={[]} provider="suno_cn" />
    </Context.Provider>);
  ` }, bundle: true, write: false,
});

test("Pule and Suno status polls run only while visible and relevant", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.clock.install();
  await page.route("**/*", route => route.request().url() === origin + "/"
    ? route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><div id="root"></div>' })
    : route.abort());
  await page.goto(origin + "/");
  await page.addScriptTag({ content: bundle.text });
  const counts = () => page.evaluate(() => Object.fromEntries(
    ["puleBrowser.status", "sunoCnBrowser.status", "puleBrowser.historyPage"].map(method =>
      [method, window.fixtureCalls.filter(call => call === method).length]),
  ));
  await page.waitForFunction(() => window.fixtureCalls?.filter(call => call.endsWith(".status")).length === 2);
  assert.deepEqual(await counts(), { "puleBrowser.status": 1, "sunoCnBrowser.status": 1, "puleBrowser.historyPage": 0 });
  assert.equal(await page.evaluate(() => window.fixtureInputs.some(item => item.input.force)), false);

  await page.clock.runFor(3_700);
  assert.deepEqual(await counts(), { "puleBrowser.status": 1, "sunoCnBrowser.status": 1, "puleBrowser.historyPage": 0 },
    "closed, idle cards should not scan history every 1.2 seconds");

  await page.getByRole("button", { name: "执行" }).first().click();
  await page.waitForFunction(() => window.fixtureCalls.filter(call => call === "puleBrowser.status").length === 2);
  assert.deepEqual(await page.evaluate(() => window.fixtureInputs.filter(item => item.method === "puleBrowser.status").at(-1).input),
    { force: true });
  await page.clock.runFor(2_500);
  const open = await counts();
  assert.ok(open["puleBrowser.status"] >= 4, JSON.stringify(open));
  assert.equal(open["sunoCnBrowser.status"], 2, "closed Suno card performs one five-second check");
  await page.getByRole("button", { name: "执行记录" }).click();
  await page.waitForFunction(() => window.fixtureCalls.includes("puleBrowser.historyPage"));
  assert.equal((await counts())["puleBrowser.historyPage"], 1);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hidden = await counts();
  await page.clock.runFor(5_000);
  assert.deepEqual(await counts(), hidden, "hidden tabs should not poll");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(expected => window.fixtureCalls.filter(call => call === "puleBrowser.status").length === expected + 1,
    hidden["puleBrowser.status"]);
  assert.deepEqual(await page.evaluate(() => window.fixtureInputs.filter(item => item.method === "puleBrowser.status").at(-1).input),
    { force: true });
  await page.getByRole("dialog", { name: "谱乐 AI · 执行记录" }).getByRole("button", { name: "关闭" }).click();
  await page.getByRole("dialog", { name: "谱乐 AI · 歌曲制作" }).getByRole("button", { name: "关闭" }).click();
  await page.evaluate(() => {
    window.fixtureJobs.puleBrowser = [{ id: "active", accountId: "account", title: "制作中", status: "running",
      step: "generation", updatedAt: new Date().toISOString(), files: [] }];
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByText("1 个制作任务进行中").waitFor();
  const active = await counts();
  await page.clock.runFor(2_500);
  const whileActive = await counts();
  assert.ok(whileActive["puleBrowser.status"] >= active["puleBrowser.status"] + 2, JSON.stringify({ active, whileActive }));
  assert.equal(whileActive["sunoCnBrowser.status"], active["sunoCnBrowser.status"]);
  await page.evaluate(() => {
    window.fixtureJobs.puleBrowser = [{ ...window.fixtureJobs.puleBrowser[0], status: "completed" }];
  });
  await page.clock.runFor(1_300);
  await page.getByText("1 个制作任务进行中").waitFor({ state: "hidden" });
  const completed = await counts();
  await page.clock.runFor(3_700);
  const quiet = await counts();
  assert.equal(quiet["puleBrowser.status"], completed["puleBrowser.status"],
    "completed Pule job returns to idle polling");
  assert.ok(quiet["sunoCnBrowser.status"] <= completed["sunoCnBrowser.status"] + 1,
    "closed Suno card remains on a five-second cadence");
  await page.clock.runFor(1_400);
  const idleCycle = await counts();
  assert.equal(idleCycle["puleBrowser.status"], completed["puleBrowser.status"] + 1,
    "an idle card checks status every five seconds");
  assert.ok(idleCycle["sunoCnBrowser.status"] <= completed["sunoCnBrowser.status"] + 2);
  await page.evaluate(() => {
    window.fixtureJobs.sunoCnBrowser = [{ id: "external", accountId: "account", title: "其他入口制作中", status: "running",
      step: "generation", updatedAt: new Date().toISOString(), files: [] }];
  });
  await page.clock.runFor(5_100);
  await page.getByText("1 个制作任务进行中").waitFor();
  const discovered = await counts();
  assert.ok(discovered["sunoCnBrowser.status"] > idleCycle["sunoCnBrowser.status"],
    "the closed card discovers a job started elsewhere within five seconds");
  assert.deepEqual(pageErrors, []);
});
