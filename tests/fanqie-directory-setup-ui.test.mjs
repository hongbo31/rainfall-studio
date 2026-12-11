import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("first-time Fanqie directory setup is available in the execution panel and saves without uploading", async t => {
  const bundle = await build({
    stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import FanqieDownloadUpload from "./src/renderer/components/FanqieDownloadUpload";
      createRoot(document.body).render(<FanqieDownloadUpload accountId="test-account" onBusy={() => {}} />);
    ` },
    bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  let configuration;
  let scans = 0;
  const calls = [];
  const authors = { lyricist: "测试词作者", composer: "测试曲作者", singer: "测试歌手" };
  await page.exposeFunction("fixtureUpload", (action, input) => {
    calls.push({ action, input });
    assert.equal(input.accountId, "test-account");
    if (action === "previewDownloads") {
      scans++;
      return { ok: true, value: { fingerprint: "a".repeat(64), configurationRequired: !configuration, limit: 100,
        items: [{ id: "song-1", title: "测试歌曲", singer: authors.singer, folder: "测试目录", audioName: "测试歌曲.wav" }] } };
    }
    if (action === "configuration") return { ok: true, value: { configuration: configuration ?? null, suggestedAuthors: authors } };
    if (action === "saveConfiguration") {
      configuration = input;
      return { ok: true, value: { configuration } };
    }
    assert.fail("Unexpected operation " + action);
  });
  await page.evaluate(() => { window.rainfall = { fanqieUpload: window.fixtureUpload }; });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const settings = page.getByRole("region", { name: "番茄发布设置", exact: true });
  const save = settings.getByRole("button", { name: "保存上传授权", exact: true });
  await expect(settings.getByLabel("备用歌手")).toHaveValue(authors.singer);
  await expect(save).toBeDisabled();
  await settings.getByRole("checkbox", { name: /允许上传已核对/ }).check();
  await save.click();
  await expect(settings).toHaveCount(0);
  const consent = page.getByRole("checkbox", { name: /确认发布权、AI 标注/ });
  const upload = page.getByRole("button", { name: "执行上传", exact: true });
  await expect(consent).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(upload).toBeDisabled();
  assert.equal(scans, 2);
  assert.deepEqual(configuration.authors, authors);
  assert.equal(configuration.authorizationPreference.confirmContractManually, true);
  assert.equal(configuration.publicationConsent, true);
  assert.deepEqual(calls.map(call => call.action), ["previewDownloads", "configuration", "saveConfiguration", "previewDownloads"]);

  await page.getByRole("button", { name: "发布设置", exact: true }).click();
  await expect(settings.getByLabel("备用歌手")).toHaveValue(authors.singer);
  await settings.getByRole("button", { name: "取消编辑", exact: true }).click();
  await expect(settings).toHaveCount(0);
  assert.equal(calls.filter(call => call.action === "saveConfiguration").length, 1);
});
