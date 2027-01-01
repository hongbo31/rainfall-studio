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
  export { captureAutomationFailure, listAutomationFailures, automationScreenshotFile, pruneExpiredAutomationFailures, saveExportPage, finishExportPage } from './src/main/automation-diagnostics';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external", supported: { "dynamic-import": false } });
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { captureAutomationFailure, listAutomationFailures, automationScreenshotFile, pruneExpiredAutomationFailures, saveExportPage, finishExportPage } = module.exports;

test("苏诺错误保留可定位的静态 HTML，隔离敏感内容、截图异常和七天期限", async t => {
  const root = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = "https://www.suno.cn/home/#/create?token=secret-url";
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
    <main class="c-suno"><section role="dialog" aria-label="提示" data-session="secret-session">
    <button class="dialog-close" onclick="secretCode()">×</button><h2>提示</h2><p>下载失败</p>
    <input class="secret-input" id="secret-identifier" value="secret-input"><textarea>secret-lyrics</textarea>
    <a href="https://example.org/secret-link">secret-account</a><img src="/secret-image">
    <script>window.secretScript=true</script><div contenteditable>secret-edit</div></section></main>` }));
  await page.goto(url);
  const result = await captureAutomationFailure(root, "suno_cn", "download", page, "SUNO_CN_TEST");
  const [row] = await listAutomationFailures(root);
  assert.equal(row.hasHtml, true);
  const file = await automationScreenshotFile(root, row.id, Date.now(), "html");
  assert.equal(file, result.screenshotPath.replace(/\.png$/u, ".html"));
  const source = await fs.readFile(file, "utf8");
  assert.match(source, /<main class="c-suno">/u);
  assert.match(source, /role="dialog" aria-label="提示"/u);
  assert.match(source, /dialog-close/u);
  assert.match(source, /下载失败/u);
  assert.doesNotMatch(source, /secret|<script|onclick|href=|src=|value=/iu);
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async () => { throw Error("fixture screenshot failed"); };
  await captureAutomationFailure(root, "suno_cn", "form", page, "FORM_FAILED");
  const fallback = (await listAutomationFailures(root)).find(entry => entry.step === "form");
  assert.equal(fallback.hasHtml, true);
  page.screenshot = screenshot;
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (fn, argument) => {
    if (argument?.before) throw Error("fixture DOM failed");
    return evaluate(fn, argument);
  };
  const onlyImage = await captureAutomationFailure(root, "suno_cn", "unreadable-dom", page);
  page.evaluate = evaluate;
  assert.ok(onlyImage.screenshotId);
  const partial = (await listAutomationFailures(root)).find(entry => entry.id === onlyImage.screenshotId);
  assert.equal(partial.htmlReason, "dom-unavailable");
  assert.equal(partial.hasHtml, undefined);
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<input type="password">'));
  await captureAutomationFailure(root, "suno_cn", "session", page);
  await page.goto("https://outside.invalid/home/");
  await captureAutomationFailure(root, "suno_cn", "outside", page);
  for (const entry of await listAutomationFailures(root)) {
    if (entry.step === "outside") {
      assert.equal(entry.hasHtml, undefined);
      await assert.rejects(automationScreenshotFile(root, entry.id, Date.now(), "html"));
    } else if (entry.step === "session") {
      assert.equal(entry.hasScreenshot, true);
      const html = await fs.readFile(await automationScreenshotFile(root, entry.id, Date.now(), "html"), "utf8");
      assert.match(html, /<input/u);
      assert.doesNotMatch(html, /secret|dialog-close|下载失败|password|提示/iu);
    }
  }
  const later = Date.now() + 8 * 86400000;
  await assert.rejects(automationScreenshotFile(root, row.id, later, "html"));
  await pruneExpiredAutomationFailures(root, later);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("网易云首帧布局读取异常时仅重读脱敏布局，PNG 与静态 HTML 同号", async t => {
  const root = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html",
    body: '<main><input value="PRIVATE"><button>PRIVATE</button></main>' }));
  await page.goto("https://music.163.com/musician/artist/manage/album/nalbum/songupload");
  page.screenshot = async () => assert.fail("no raw pixels");
  const evaluate = page.evaluate.bind(page);
  let layouts = 0;
  page.evaluate = async (fn, arg) => {
    if (!arg && ++layouts === 1) throw Error("fixture layout detached");
    return evaluate(fn, arg);
  };
  const failure = await captureAutomationFailure(root, "netease", "browser-operation", page, "NETEASE_ALBUM_FAILED");
  assert.ok(failure.screenshotId, failure.screenshotReason);
  const html = await automationScreenshotFile(root, failure.screenshotId, Date.now(), "html");
  assert.equal(html, failure.screenshotPath.replace(/\.png$/u, ".html"));
  assert.doesNotMatch(await fs.readFile(html, "utf8"), /PRIVATE/u);
  assert.equal(layouts, 2);
});

test("all platform error pages save a matching PNG and inert HTML with no account or input text", async t => {
  const root = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body:
    '<main><div role="alert">上传失败</div><button>重试</button><input value="PRIVATE"/><p>PRIVATE</p>' +
    '<script>window.test=true</script><a href="/PRIVATE">PRIVATE</a></main>' }));
  const sites = { fanqie: "www.novelfm.com", migu: "poke.migu.cn", yourmusic: "app.yourmusic.fun",
    suno_cn: "www.suno.cn", qishui: "music.douyin.com", tme: "y.tencentmusic.com",
    doubao_web: "www.doubao.com", tianyin: "music.163.com", netease: "music.163.com" };
  for (const [platform, host] of Object.entries(sites)) {
    await page.goto("https://" + host + "/fixture?session=PRIVATE");
    const shot = await captureAutomationFailure(root, platform, "fixture", page, "FAILED");
    assert.ok(shot.screenshotId, platform + ": " + shot.screenshotReason);
    const file = await automationScreenshotFile(root, shot.screenshotId, Date.now(), "html");
    assert.equal(file, shot.screenshotPath.replace(/\.png$/u, ".html"));
    const html = await fs.readFile(file, "utf8");
    assert.match(html, /<button/u);
    assert.doesNotMatch(html, /PRIVATE|<script|href=|src=|value=/iu);
    if (["doubao_web", "tianyin", "netease"].includes(platform)) assert.doesNotMatch(html, /上传失败|重试/u);
    else assert.match(html, /上传失败/u);
  }
});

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

test("export page survives process loss, stays private until reconciled and never leaks into the next variant", async t => {
  const root = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  const url = "https://music.douyin.com/studio";
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Waiting for export</main>" }));
  await page.goto(url);
  const { randomUUID } = await import("node:crypto");
  const requestId = randomUUID(), runId = randomUUID();
  const first = await saveExportPage(root, page, requestId, "export-in-progress");
  assert.ok(first.screenshotId);
  assert.deepEqual(await listAutomationFailures(root), []);
  await finishExportPage(root, first.screenshotId, requestId);
  await assert.rejects(automationScreenshotFile(root, first.screenshotId));
  await assert.rejects(fs.stat(first.screenshotPath.replace(/\.png$/u, ".html")), { code: "ENOENT" });
  const second = await saveExportPage(root, page, requestId, "export-in-progress");
  assert.ok(second.screenshotId);
  assert.notEqual(first.screenshotId, second.screenshotId);
  await page.close();
  const interruption = { code: "QISHUI_EXPORT_RECEIPT_UNKNOWN", runId, attemptId: "B-2" };
  await finishExportPage(root, second.screenshotId, randomUUID(), interruption);
  assert.deepEqual(await listAutomationFailures(root), []);
  await finishExportPage(root, second.screenshotId, requestId, interruption);
  await finishExportPage(root, second.screenshotId, requestId, interruption);
  const rows = await listAutomationFailures(root, runId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, interruption.code);
  assert.equal(rows[0].attemptId, "B-2");
  assert.equal(rows[0].hasHtml, true);
  assert.match(await fs.readFile(await automationScreenshotFile(root, second.screenshotId, Date.now(), "html"), "utf8"), /<main>/u);
  const png = await fs.readFile(await automationScreenshotFile(root, second.screenshotId));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
});

test("authentication and contract errors preserve control geometry without reading identity, SMS or contract pixels", async t => {
  const root = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 300, height: 240 } });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html",
    body: '<main><input type="password" value="sensitive"><button>verify</button><div role="alert">sensitive</div></main>' }));
  await page.goto("https://music.douyin.com/contract");
  page.screenshot = async () => assert.fail("no page pixels on a contract");
  const first = await captureAutomationFailure(root, "qishui", "contract", page, "VERIFICATION_FAILED");
  assert.ok(first.screenshotId, first.screenshotReason);
  await page.evaluate(() => document.querySelector("input").value = "another-user");
  const second = await captureAutomationFailure(root, "qishui", "contract", page, "VERIFICATION_FAILED");
  assert.ok(second.screenshotId);
  assert.deepEqual(await fs.readFile(first.screenshotPath), await fs.readFile(second.screenshotPath));
});
