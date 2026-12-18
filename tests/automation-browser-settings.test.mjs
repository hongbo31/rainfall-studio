import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = buildSync({ stdin: { resolveDir: project, contents: `
  export { captureAutomationFailure, listAutomationFailures, automationScreenshotFile } from './src/main/automation-diagnostics';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { captureAutomationFailure, listAutomationFailures, automationScreenshotFile } = module.exports;

async function fixture(t) {
  const buildRoot = path.join(path.dirname(project), `${path.basename(project)}-build`);
  await fs.mkdir(buildRoot, { recursive: true });
  const root = await fs.mkdtemp(path.join(buildRoot, "automation-settings-"));
  t.after(async () => {
    assert.equal(path.dirname(root), buildRoot);
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test("records a screenshot for an official failure, and a reason for unavailable and login pages", async t => {
  const root = await fixture(t);
  let shots = 0;
  const makePage = url => ({ url: () => url, isClosed: () => false, async evaluate() { return false; },
    mainFrame: () => ({}), on() {}, off() {}, async screenshot(options) {
      shots++;
      assert.match(options.style, /input/u);
      return Buffer.from("fixture image");
    },
  });
  const captured = await captureAutomationFailure(root, "migu", "uploading-audio", makePage("https://poke.migu.cn/#/home/publishAudio"), "UPLOAD_FAILED");
  assert.ok(captured.screenshotPath);
  assert.equal((await captureAutomationFailure(root, "migu", "login", makePage("https://poke.migu.cn/login"))).screenshotReason, "private-page");
  assert.equal((await captureAutomationFailure(root, "yourmusic", "launch", undefined)).screenshotReason, "no-page");
  assert.equal(shots, 1);
  const entries = await listAutomationFailures(root);
  assert.equal(entries.length, 3);
  const image = entries.find(entry => entry.hasScreenshot);
  assert.equal(image.step, "uploading-audio");
  assert.equal(await automationScreenshotFile(root, image.id), captured.screenshotPath);
  await assert.rejects(() => automationScreenshotFile(root, "../outside"));
  const stalledPage = { ...makePage("https://poke.migu.cn/#/home/publishAudio"), async screenshot() {
    throw Object.assign(new Error("screenshot timed out"), { name: "TimeoutError" });
  } };
  const stalled = await captureAutomationFailure(root, "migu", "uploading-audio", stalledPage, "UPLOAD_FAILED");
  assert.equal(stalled.screenshotReason, "capture-timeout");
  assert.equal(stalled.screenshotId, undefined);
});

test("captures a real headless official-page error and masks protected inputs", async t => {
  const root = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 240, height: 180 } });
  const origin = "https://poke.migu.cn";
  await page.route("**/*", route => route.request().url() === `${origin}/fixture`
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><p>上传失败</p>
      <input style="position:absolute;top:60px;left:20px;width:50px;height:50px;background:rgb(255,0,0);border:0">` })
    : route.abort());
  await page.goto(`${origin}/fixture`);
  const result = await captureAutomationFailure(root, "migu", "uploading-audio", page, "FIXTURE_ERROR");
  assert.ok(result.screenshotPath);
  const { data } = await createRequire(import.meta.url)("sharp")(result.screenshotPath)
    .extract({ left: 45, top: 85, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data], [255, 255, 255]);
  assert.equal((await listAutomationFailures(root))[0].code, "FIXTURE_ERROR");
});

test("retries a changed screenshot page once and excludes a redirect to login", async t => {
  const root = await fixture(t);
  for (const login of [false, true]) {
    let url = "https://music.douyin.com/console/complete-publish-astra";
    let shots = 0;
    const page = { url: () => url, isClosed: () => false, async evaluate() { return false; },
      mainFrame: () => ({}), on() {}, off() {}, async screenshot() {
        if (++shots === 1) url = "https://music.douyin.com/" + (login ? "login" : "console/review");
        return Buffer.from(shots === 1 ? "discard this" : "stable screenshot");
      },
    };
    const result = await captureAutomationFailure(root, "qishui", "waiting-review", page, "QISHUI_RELEASE_RECEIPT_UNKNOWN");
    if (login) {
      assert.equal(result.screenshotReason, "private-page");
      assert.equal(result.screenshotId, undefined);
      assert.equal(shots, 1);
    } else {
      assert.equal(await fs.readFile(result.screenshotPath, "utf8"), "stable screenshot");
      assert.equal(shots, 2);
    }
  }
});
