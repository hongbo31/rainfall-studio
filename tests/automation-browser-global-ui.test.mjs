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
  const page = await browser.newPage({ viewport: { width: 560, height: 700 }, timezoneId: "UTC" });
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
    if (method === "automation.screenshot.history") return failureHistory("2026-12-05", input);
    throw Error(method);
  });

  const panel = page.getByRole("tabpanel", { name: "浏览器自动化" });
  const settings = panel.getByRole("region", { name: "窗口显示方式", exact: true });
  const setting = settings.getByRole("combobox", { name: "窗口显示方式", exact: true });
  await expect(settings.getByRole("combobox")).toHaveCount(1);
  await expect(setting.getByRole("option")).toHaveText(["显示窗口", "后台运行"]);
  await expect(setting).toBeEnabled();
  await expect(setting).toHaveValue("background");
  await setting.selectOption("visible");
  await expect(settings.getByRole("status")).toHaveText("已保存，下次启动自动化时生效。");
  await expect(setting).toHaveValue("visible");

  await page.getByRole("tab", { name: "外观" }).click();
  await expect(setting).toHaveCount(0);
  await page.getByRole("tab", { name: "浏览器自动化" }).click();
  await expect(setting).toHaveValue("visible");
  assert.equal(reads, 2);

  await setting.selectOption("background");
  await expect(settings.getByRole("status")).toHaveText("已保存，下次启动自动化时生效。");
  await expect(setting).toHaveValue("background");
  assert.deepEqual(saves, [{ mode: "visible" }, { mode: "background" }]);
});

function failureHistory(today, input = {}, groups = {}) {
  const days = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(Date.parse(today) - offset * 86_400_000).toISOString().slice(0, 10);
    return { date, count: groups[date]?.length ?? 0 };
  });
  const date = days.some(day => day.date === input.date) ? input.date : today;
  return { date, days, failures: groups[date] ?? [] };
}

test("failure history starts today and filters Beijing dates with counts, refresh and screenshots", async t => {
  const id = "c90e2330-171c-42d1-bb3a-f6ef27b97403";
  const today = "2026-12-05";
  const groups = {
    [today]: [
      { id: "a90e2330-171c-42d1-bb3a-f6ef27b97403", platform: "suno_cn", step: "login",
        at: "2026-12-04T16:30:00Z", hasScreenshot: false, hasHtml: true, screenshotReason: "no-page" },
    ],
    "2026-12-04": [
      { id, platform: "migu", step: "uploading-audio", at: "2026-12-04T15:59:59Z", hasScreenshot: true, hasHtml: true },
      { id: "c90e2330-171c-42d1-bb3a-f6ef27b97404", platform: "migu", step: "waiting-for-result",
        at: "2026-12-04T15:00:00Z", hasScreenshot: false, screenshotReason: "no-page" },
    ],
  };
  const reads = [];
  const images = [];
  const page = await openConfiguration(t, (method, input) => {
    if (method === "automation.browser.settings") return { mode: "visible" };
    if (method === "automation.screenshot.list") return groups[today];
    if (method === "automation.screenshot.history") {
      reads.push(input ?? {});
      return failureHistory(today, input, groups);
    }
    if (method === "automation.screenshot.open") { images.push(input); return null; }
    throw Error(method);
  });

  const failures = page.getByRole("region", { name: "最近执行失败" });
  const dates = failures.getByRole("combobox", { name: "日期（北京时间）", exact: true });
  await expect(dates).toHaveValue(today);
  assert.deepEqual(reads, [{}]);
  await expect(dates.getByRole("option")).toHaveCount(7);
  await expect(dates.getByRole("option", { name: "今天 · 2026-12-05 · 1 条", exact: true })).toHaveCount(1);
  await expect(dates.getByRole("option", { name: "2026-12-04 · 2 条", exact: true })).toHaveCount(1);
  await expect(dates.getByRole("option", { name: "2026-11-29 · 0 条", exact: true })).toHaveCount(1);
  await expect(dates.locator('option[value="2026-11-28"]')).toHaveCount(0);
  await expect(failures.getByText("报错时没有可截图的页面")).toBeVisible();
  await expect(failures.locator("time")).toContainText("00:30:00");
  await expect(failures.getByRole("button", { name: /^查看截图/u })).toHaveCount(0);

  await failures.getByRole("button", { name: "定位 HTML" }).click();
  await expect.poll(() => images).toEqual([{ id: groups[today][0].id, artifact: "html" }]);
  images.length = 0;
  await dates.selectOption("2026-12-04");
  await failures.getByRole("button", { name: "定位 HTML" }).click();
  await expect.poll(() => images).toEqual([{ id, artifact: "html" }]);
  images.length = 0;
  await expect(failures.getByRole("listitem")).toHaveCount(2);
  await expect(failures.locator("time").first()).toContainText("23:59:59");
  const screenshot = failures.getByRole("button", { name: "查看截图 · 咪咕音乐 · uploading-audio", exact: true });
  await screenshot.click();
  await expect.poll(() => images).toEqual([{ id }]);
  await failures.getByRole("button", { name: "刷新", exact: true }).click();
  await expect.poll(() => reads.filter(input => input.date === "2026-12-04").length).toBe(2);
  await expect(dates).toHaveValue("2026-12-04");
  await expect(screenshot).toBeVisible();

  await dates.selectOption("2026-12-03");
  await expect(failures.getByText("当天暂无失败记录", { exact: true })).toBeVisible();
  await expect(failures.getByRole("listitem")).toHaveCount(0);
});

test("date switches ignore late results and the current day follows the rolling window", async t => {
  const slow = Promise.withResolvers();
  const reads = [];
  let today = "2026-12-05";
  const page = await openConfiguration(t, (method, input) => {
    if (method === "automation.browser.settings") return { mode: "background" };
    if (method === "automation.screenshot.list") return [];
    if (method !== "automation.screenshot.history") throw Error(method);
    reads.push(input ?? {});
    if (input?.date === "2026-12-04") return slow.promise;
    return failureHistory(today, input);
  });

  const failures = page.getByRole("region", { name: "最近执行失败" });
  const dates = failures.getByRole("combobox", { name: "日期（北京时间）", exact: true });
  const refresh = failures.getByRole("button", { name: "刷新", exact: true });
  await expect(dates).toHaveValue(today);
  await dates.selectOption("2026-12-04");
  await expect.poll(() => reads.at(-1)).toEqual({ date: "2026-12-04" });
  await expect(dates).toHaveValue("2026-12-04");
  await dates.selectOption("2026-12-03");
  await expect(failures.getByText("当天暂无失败记录", { exact: true })).toBeVisible();

  slow.resolve(failureHistory(today, { date: "2026-12-04" }, {
    "2026-12-04": [{ id: "c90e2330-171c-42d1-bb3a-f6ef27b97403", platform: "migu", step: "late-response",
      at: "2026-12-04T08:00:00Z", hasScreenshot: false }],
  }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(dates).toHaveValue("2026-12-03");
  await expect(failures.getByText(/late-response/u)).toHaveCount(0);

  await dates.selectOption("2026-11-29");
  await expect(failures.getByText("当天暂无失败记录", { exact: true })).toBeVisible();
  today = "2026-12-06";
  await refresh.click();
  await expect(dates).toHaveValue(today);
  await expect(dates.locator('option[value="2026-11-29"]')).toHaveCount(0);
  await expect.poll(() => reads.at(-1)).toEqual({});

  today = "2026-12-07";
  await refresh.click();
  await expect(dates).toHaveValue(today);
  await expect(dates.getByRole("option")).toHaveCount(7);
  assert.deepEqual(reads.at(-1), {});
});
