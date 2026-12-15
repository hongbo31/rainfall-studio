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
  status = { ...initial, state: "downloading", pending: true, download: {
    kind: "delta", receivedBytes: 1_150_000, totalBytes: 2_309_692, bytesPerSecond: 1_150_000, idleSeconds: 0,
  } };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("progressbar", { name: "客户端下载进度" })).toHaveAttribute("value", "1150000");
  await expect(panel).toContainText("已下载 1.2 MB / 2.3 MB");
  await expect(panel).toContainText("49.8%");
  await expect(panel).toContainText("1.2 MB/s");
  status = { ...status, download: {
    kind: "full", receivedBytes: 275_000_000, totalBytes: 550_000_000, bytesPerSecond: 10_240_000, idleSeconds: 0,
  } };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("progressbar", { name: "客户端下载进度" })).toHaveAttribute("value", "275000000");
  await expect(panel).toContainText("已下载 275 MB / 550 MB");
  await expect(panel).toContainText("50.0%");
  await expect(panel).toContainText("10.2 MB/s");
  status = { ...status, download: { ...status.download, bytesPerSecond: 0, idleSeconds: 12 } };
  await page.clock.runFor(1500);
  await expect(panel).toContainText("12 秒未收到新数据");
  status = { ...initial, state: "error", failure: "download-timeout", pending: true };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("status")).toContainText("新版下载等待超时");
  await expect(panel.getByRole("status")).toContainText("更新程序仍在处理");
  await expect(check).toBeDisabled();
  await expect(install).toHaveCount(0);

  status = { ...initial, state: "downloading", pending: true, download: {
    kind: "full", receivedBytes: 102_400, totalBytes: 102_400, bytesPerSecond: 0, idleSeconds: 12,
  } };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("status")).toContainText("正在校验并准备安装");
  await expect(panel).toContainText("100.0%");
  await expect(panel.getByText("12 秒未收到新数据")).toHaveCount(0);
  await expect(install).toHaveCount(0);

  status = { ...initial, state: "downloaded", releaseName: "1.0.1" };
  await page.clock.runFor(1500);
  await expect(panel.getByRole("status")).toContainText("1.0.1");
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await expect(install).toBeEnabled();
  assert.deepEqual([checks, installs], [1, 0]);

  status = { ...initial, supported: false, state: "unsupported" };
  await page.getByRole("tab", { name: "外观", exact: true }).click();
  await page.getByRole("tab", { name: "客户端更新", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("此运行方式不支持客户端内更新");
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await expect(check).toBeDisabled();
});
