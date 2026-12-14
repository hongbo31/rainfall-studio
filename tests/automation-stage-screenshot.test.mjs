import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("task stages open their own screenshot and match a historical capture by code and time", async t => {
  const runId = randomUUID();
  const at = "2026-12-04T09:29:01.584Z";
  const later = "2026-12-04T10:10:00.000Z";
  const code = "SUNO_CN_WAV_PROVIDER_TIMEOUT_B";
  const screenshot = { runId, platform: "suno_cn", hasScreenshot: true, step: "download", code, at };
  const first = { ...screenshot, id: randomUUID() };
  const second = { ...screenshot, id: randomUUID(), at: later, attemptId: "second-download" };
  const third = { ...screenshot, id: randomUUID(), attemptId: "third-download", hasScreenshot: false, screenshotReason: "no-page" };
  const qishuiScreenshot = randomUUID();
  const unrelated = [{ ...screenshot, id: randomUUID(), attemptId: "other-attempt" },
    { ...screenshot, id: randomUUID(), step: "rename" }, { ...screenshot, id: randomUUID(), at: "2026-12-04T08:30:00.000Z" }];
  const item = (id, number, state, updatedAt, fields) => ({ id, ordinal: number, state, stages: [{
    id, stage: "music_assets", state, updatedAt, reason: state === "failed" ? code : undefined, ...fields,
  }] });
  const plans = [{ planId: "test-plan", title: "苏诺计划", runId, updatedAt: later, state: "failed", reason: code, items: [
    item("first-download", 1, "failed", at), item("second-download", 2, "failed", later),
    item("third-download", 3, "failed", later), item("successful-download", 4, "succeeded", later),
    item("qishui-submit", 5, "unknown", later,
      { stage: "music_submit", reason: "QISHUI_RELEASE_DATA_TIMEOUT", screenshotId: qishuiScreenshot }),
    item("qishui-private", 6, "unknown", later,
      { stage: "music_submit", reason: "QISHUI_AUTHORIZATION_UNVERIFIED", screenshotReason: "private-page" }),
    item("local-failure", 7, "failed", later, { stage: "lyric_write", reason: "TEXT_API_KEY_REQUIRED" }),
  ] }];
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {Context} from './src/renderer/context';
    import PublicationTaskProgress from './src/renderer/components/PublicationTaskProgress';
    createRoot(document.body).render(<Context.Provider value={{call:window.testCall, data:{mode:'production'}}}>
      <PublicationTaskProgress plans={${JSON.stringify(plans)}} formatIssue={value=>value} />
    </Context.Provider>);
  ` }, bundle: true, write: false, platform: "browser" });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.abort());
  const opened = [];
  await page.exposeFunction("testCall", (method, input) => {
    if (method === "automation.screenshot.list") {
      assert.deepEqual(input, { runId });
      return [...unrelated, second, first, third];
    }
    if (method === "automation.screenshot.open") { opened.push(input.id); return; }
    throw Error(method);
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByText("阶段明细", { exact: true }).click();
  const stages = page.locator(".publication-plan-stage-list li");
  await stages.nth(0).getByRole("button", { name: "查看失败截图" }).click({ timeout: 2500 });
  await stages.nth(1).getByRole("button", { name: "查看失败截图" }).click();
  await stages.nth(4).getByRole("button", { name: "查看失败截图" }).click();
  await expect.poll(() => opened).toEqual([first.id, second.id, qishuiScreenshot]);
  await expect(stages.nth(2).getByText("报错时没有可截图的页面")).toBeVisible();
  await expect(stages.nth(3).getByRole("button")).toHaveCount(0);
  await expect(stages.nth(5).getByText("页面含登录或验证信息")).toBeVisible();
  await expect(stages.nth(6).getByText("未记录失败截图")).toBeVisible();
});

test("run-scoped screenshot reads include older retained records and persist attempt identity", async t => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    export {listAutomationFailures, recordAutomationFailure} from './src/main/automation-diagnostics';
  ` }, bundle: true, write: false, platform: "node", format: "esm" });
  const { listAutomationFailures, recordAutomationFailure } = await import("data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-stage-evidence-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runId = randomUUID(), other = randomUUID();
  const attemptId = `${runId}:${runId}:item:1:music_assets:1`;
  const folder = path.join(root, "diagnostics", "automation");
  await recordAutomationFailure(root, "suno_cn", "download", { reason: "no-page" }, "SUNO_CN_WAV_PROVIDER_TIMEOUT_B", runId, undefined, attemptId);
  const [file] = await fs.readdir(folder);
  const saved = JSON.parse(await fs.readFile(path.join(folder, file), "utf8"));
  assert.equal(saved.attemptId, attemptId);
  saved.at = new Date(Date.now() - 60_000).toISOString();
  await fs.writeFile(path.join(folder, file), JSON.stringify(saved));
  await Promise.all(Array.from({ length: 52 }, () => recordAutomationFailure(root, "suno_cn", "download", { reason: "no-page" }, undefined, other)));
  assert.equal((await listAutomationFailures(root)).length, 50);
  assert.deepEqual(await listAutomationFailures(root, runId), [saved]);
});
