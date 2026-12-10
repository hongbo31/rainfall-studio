import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("Platform Management explains image network failures and waits for a manual retry", async t => {
  const project = path.resolve(import.meta.dirname, "..");
  const renderer = await build({
    absWorkingDir: project, entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build",
  });
  const profile = { id: "00000000-0000-4000-8000-000000000001", kind: "image", providerId: "doubao_image",
    modelId: "doubao-seedream-5-5-261028", label: "方舟测试配置", executionEnabled: false, revision: 1 };
  const account = { id: "00000000-0000-4000-8000-000000000002", name: "测试账号", provider: "tme", dailyLimit: 3 };
  const artist = { id: "00000000-0000-4000-8000-000000000003", accountId: account.id, name: "测试艺人",
    defaults: { coverResolution: 1440 } };
  const snapshot = { mode: "production", revisionToken: "fixture", accounts: [account], artists: [artist], accountLocalArtists: [artist],
    works: [], assets: [], series: [], exceptions: [], resources: { finished: 0, cost: {}, candidate: {} }, platformConfigurations: [],
    platformWorkflow: { profiles: [profile], defaults: { image: profile.id, text: null, music: null } } };
  const pending = Promise.withResolvers();
  const generationCalls = [];
  const ok = value => ({ ok: true, value });
  const rawProviderMessage = "fixture provider response with private details";
  const failure = code => ({ ok: false, error: { code, message: rawProviderMessage } });
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.exposeFunction("studioCall", (method, input) => {
    if (method === "runtime") return ok({});
    if (method === "snapshot" || method === "snapshot.workspace") return ok(snapshot);
    if (method === "snapshot.revision") return ok({ revisionToken: snapshot.revisionToken });
    if (method === "platformImage.generate") {
      generationCalls.push(input);
      return generationCalls.length === 1 ? pending.promise : failure("HTTP_TIMEOUT");
    }
    return { ok: false, error: { code: "UNEXPECTED_FIXTURE_CALL", message: method } };
  });
  await page.exposeFunction("studioCredentialStatus", input => {
    assert.deepEqual(input, { profileId: profile.id });
    return ok({ profileId: profile.id, configured: true, state: "stored_unverified" });
  });
  const url = "http://rainfall.test/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.addInitScript(() => {
    window.rainfall = { call: window.studioCall, apiCredentialStatus: window.studioCredentialStatus };
  });
  await page.goto(url);
  await page.addScriptTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".js")).text });

  await page.getByRole("navigation").getByRole("button", { name: "平台管理", exact: true }).click();
  const ark = page.getByRole("region", { name: "图像模型", exact: true })
    .getByRole("article", { name: "豆包 / 火山方舟", exact: true });
  await ark.getByRole("button", { name: "账号信息", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "豆包 / 火山方舟 · 账号信息", exact: true });
  await dialog.getByLabel("发布平台", { exact: true }).selectOption("qqmusic");
  await dialog.getByLabel("艺人", { exact: true }).selectOption(artist.id);
  await dialog.getByLabel("创意描述", { exact: true }).fill("离线封面测试");
  const generate = dialog.getByRole("button", { name: "生成图片", exact: true });
  await generate.click();
  await expect(dialog.getByRole("button", { name: "正在生成…", exact: true })).toBeDisabled();
  await expect.poll(() => generationCalls.length).toBe(1);

  pending.resolve(failure("HTTP_ADDRESS_REJECTED"));
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("HTTP_ADDRESS_REJECTED");
  await expect(alert).toContainText(/DNS|网络代理/u);
  await expect(alert).not.toContainText(rawProviderMessage);
  await expect(generate).toBeEnabled();
  assert.equal(generationCalls.length, 1);

  await generate.click();
  await expect(alert).toContainText("HTTP_TIMEOUT");
  await expect(alert).toContainText(/核对生成结果/u);
  await expect(alert).not.toContainText(rawProviderMessage);
  await expect(dialog.getByRole("img", { name: "生成的封面", exact: true })).toHaveCount(0);
  assert.deepEqual(generationCalls, Array(2).fill({ profileId: profile.id, expectedRevision: profile.revision,
    providerId: profile.providerId, modelId: profile.modelId, platform: "qqmusic", artistId: artist.id, resolution: 1440,
    prompt: "离线封面测试" }));
  assert.deepEqual(pageErrors, []);
});
