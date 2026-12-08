import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("Configuration Center reports a stalled update and continues observing the original installer", async t => {
  const project = path.resolve(import.meta.dirname, "..");
  const renderer = await build({
    absWorkingDir: project, entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build",
  });
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  const url = "http://rainfall.test/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  const ok = value => ({ ok: true, value });
  const initial = { supported: true, currentVersion: "1.0.0" };
  let status = { ...initial, state: "idle" }, checks = 0, installs = 0;
  await page.exposeFunction("studioCall", method => {
    if (method === "runtime") return ok({});
    if (method === "snapshot" || method === "snapshot.workspace") return ok({ mode: "production", revisionToken: "fixture", accounts: [], artists: [],
      accountLocalArtists: [], works: [], assets: [], series: [], exceptions: [], resources: { finished: 0, cost: {}, candidate: {} } });
    if (method === "snapshot.revision") return ok({ revisionToken: "fixture" });
    if (method === "appUpdate.status") return ok(status);
    if (method === "appUpdate.check") {
      checks++;
      status = { ...initial, state: "checking" };
      return ok(status);
    }
    if (method === "appUpdate.install") {
      installs++;
      return ok(null);
    }
    return { ok: false, error: { code: "UNEXPECTED_FIXTURE_CALL", message: method } };
  });
  await page.addInitScript(() => { window.rainfall = { call: window.studioCall }; });
  await page.goto(url);
  await page.addScriptTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByRole("navigation").getByRole("button", { name: "配置中心", exact: true }).click();
  await page.getByRole("tab", { name: "客户端更新", exact: true }).click();
  const panel = page.getByRole("region", { name: "客户端更新", exact: true });
  const check = panel.getByRole("button", { name: "检查更新", exact: true });
  const install = panel.getByRole("button", { name: "重启并更新", exact: true });
  await check.click();
  await expect(panel.getByRole("status")).toContainText("正在检查更新");
  status = { ...initial, state: "error", failure: "download-timeout", pending: true };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("status")).toContainText("新版下载等待超时");
  await expect(panel.getByRole("status")).toContainText("更新程序仍在处理");
  await expect(check).toBeDisabled();
  await expect(install).toHaveCount(0);

  status = { ...initial, state: "downloaded", releaseName: "1.0.1" };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("status")).toContainText("1.0.1");
  await expect(install).toBeEnabled();
  assert.deepEqual([checks, installs], [1, 0]);
});
