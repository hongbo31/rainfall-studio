import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const bundled = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { Studio } from './src/core/studio';
  export { startBrowserStudio } from './src/main/browser-studio';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const mod = { exports: {} };
compileFunction(bundled.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd());
const { Studio, startBrowserStudio } = mod.exports;

test("data dashboard exports every filtered page and can separately export all records", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-export-ui-"));
  const studio = new Studio(root, "production", { now: () => new Date("2026-11-27T08:00:00Z") });
  const accountId = randomUUID();
  studio.repo.save("accounts", { id: accountId, provider: "fanqie", name: "测试账号" });
  for (let index = 0; index < 55; index++) {
    const id = String(7619704199712094351n + BigInt(index));
    studio.repo.save("settings", { id: `plan-fanqie:${randomUUID()}`, value: {
      state: "uploaded", accountId, workId: randomUUID(), updatedAt: "2026-11-27T08:00:00Z",
      singer: index < 53 ? "歌手甲" : "歌手乙",
      record: { id, title: `测试歌曲${String(index + 1).padStart(2, "0")}`, stage: "published",
        createdAtText: index === 0 ? "2026-11-26 09:00" : "2026-11-27 09:00" },
    } });
  }
  const ui = path.join(root, "browser-ui");
  await build({ entryPoints: ["src/renderer/main.tsx"], outdir: path.join(ui, "assets"),
    entryNames: "app", bundle: true, format: "esm" });
  fs.writeFileSync(path.join(ui, "index.html"), `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
    <link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div>
    <script type="module" src="/assets/app.js"></script></body></html>`);
  const exports = [];
  let failNextExport = false;
  const server = startBrowserStudio(ui, {
    dispatch: async (channel, [method, input]) => {
      assert.equal(channel, "rainfall:call");
      if (method === "runtime") return { ok: true, value: {} };
      if (method === "publish.history.export") {
        exports.push(input);
        if (failNextExport) {
          failNextExport = false;
          return { ok: false, error: { code: "TEST_EXPORT_FAILURE", message: "离线导出失败" } };
        }
      }
      return { ok: true, value: await studio.call(method, input) };
    },
    media: async () => new Response(null, { status: 404 }),
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(async () => {
    await browser.close();
    await server.close();
    studio.repo.close();
    const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(root));
    if (!relative.startsWith("rainfall-history-export-ui-") || relative.includes(path.sep))
      throw Error("UNSAFE_TEST_CLEANUP_PATH");
    fs.rmSync(root, { recursive: true, force: true });
  });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 850, height: 780 } });
  await page.goto(await server.ready);
  await page.getByRole("button", { name: /数据看板/ }).click();
  const history = page.getByRole("region", { name: "歌曲上传记录" });
  await expect(history.getByLabel("发布平台", { exact: true })).toHaveValue("fanqie");
  await expect(history.getByRole("status").first()).toHaveText("共 55 条上传记录");
  await history.getByLabel("上传时间开始日期（北京时间）").fill("2026-11-27");
  await history.getByLabel("上传时间截至日期（北京时间）").fill("2026-11-27");
  await history.getByLabel("歌手", { exact: true }).fill("歌手甲");
  await expect(history.getByRole("status").first()).toHaveText("共 52 条上传记录");
  await expect(history.getByRole("navigation", { name: "上传记录分页" })).toContainText("第 1 / 2 页");

  const [filteredDownload] = await Promise.all([
    page.waitForEvent("download"),
    history.getByRole("button", { name: "导出筛选结果" }).click(),
  ]);
  const filteredWorkbook = fs.readFileSync(await filteredDownload.path());
  assert.match(filteredDownload.suggestedFilename(), /\.xlsx$/u);
  assert.deepEqual(filteredWorkbook.subarray(0, 2), Buffer.from("PK"));
  assert.equal(exports.at(-1).scope, "filtered");
  assert.equal(exports.at(-1).fromDay, "2026-11-27");
  assert.equal(exports.at(-1).toDay, "2026-11-27");
  assert.equal(exports.at(-1).singer, "歌手甲");
  await expect(history.getByText("已生成 52 条记录的 XLSX 下载")).toBeVisible();

  const [allDownload] = await Promise.all([
    page.waitForEvent("download"),
    history.getByRole("button", { name: "导出全部数据" }).click(),
  ]);
  const allWorkbook = fs.readFileSync(await allDownload.path());
  assert.match(allDownload.suggestedFilename(), /\.xlsx$/u);
  assert.deepEqual(allWorkbook.subarray(0, 2), Buffer.from("PK"));
  assert.deepEqual(exports.at(-1), { scope: "all" });
  await expect(history.getByText("已生成 55 条记录的 XLSX 下载")).toBeVisible();

  await history.getByRole("button", { name: "重置筛选" }).click();
  await expect(history.getByLabel("发布平台", { exact: true })).toHaveValue("fanqie");
  await expect(history.getByLabel("上传时间开始日期（北京时间）")).toHaveValue("");
  await history.getByLabel("上传时间开始日期（北京时间）").fill("2026-11-28");
  await history.getByLabel("上传时间截至日期（北京时间）").fill("2026-11-27");
  await expect(history.getByRole("alert")).toHaveText("开始日期不能晚于截至日期。");
  await expect(history.getByRole("button", { name: "导出筛选结果" })).toBeDisabled();
  await history.getByRole("button", { name: "重置筛选" }).click();
  await expect(history.getByRole("status").first()).toHaveText("共 55 条上传记录");
  failNextExport = true;
  await history.getByRole("button", { name: "导出筛选结果" }).click();
  await expect(history.getByText("导出失败，请重试。")).toBeVisible();
  const [retryDownload] = await Promise.all([
    page.waitForEvent("download"),
    history.getByRole("button", { name: "导出筛选结果" }).press("Enter"),
  ]);
  assert.match(retryDownload.suggestedFilename(), /\.xlsx$/u);
  assert.deepEqual(fs.readFileSync(await retryDownload.path()).subarray(0, 2), Buffer.from("PK"));
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(history.getByRole("button", { name: "导出全部数据" })).toBeVisible();
  await expect(history.getByRole("button", { name: "导出筛选结果" })).toBeVisible();
});
