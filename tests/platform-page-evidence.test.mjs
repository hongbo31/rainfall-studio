import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { qishuiOrigin } from "./src/shared/qishui";
    export { QishuiStudio } from "./src/main/qishui-studio";
    export { waitForQishuiEditorExportReady } from "./src/main/qishui-ai-song-page";
    export { fanqieOrigin } from "./src/shared/fanqie";
    export { QishuiFlow, isQishuiCatalogFailure } from "./src/main/qishui-flow";
    export { FanqieCatalogSession } from "./src/main/fanqie/catalog-session";
    export { executeFanqieNativeUpload } from "./src/main/fanqie/native-upload";
    export { TmeAiCloudSessionManager } from "./src/main/tme/ai-cloud-session";
    export { createTmeAlbumBrowserTransport } from "./src/main/tme/album-browser";
    export { createTmeAiTransportProvider } from "./src/main/tme/unified-publish";
    export { automationScreenshotFile, listAutomationFailures } from "./src/main/automation-diagnostics";
  ` },
  platform: "node", bundle: true, packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
new Function("require", "module", "exports", "__dirname", outputFiles[0].text)(
  createRequire(import.meta.url), compiled, compiled.exports, import.meta.dirname);
const { qishuiOrigin, QishuiStudio, waitForQishuiEditorExportReady, fanqieOrigin, QishuiFlow, isQishuiCatalogFailure, FanqieCatalogSession, executeFanqieNativeUpload,
  TmeAiCloudSessionManager, createTmeAlbumBrowserTransport, createTmeAiTransportProvider, automationScreenshotFile, listAutomationFailures } = compiled.exports;

async function setup(t, url, body) {
  const root = await mkdtemp(path.join(os.tmpdir(), "page-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body }));
  const page = await context.newPage();
  await page.goto(url);
  const evidence = async (platform, step) => {
    const rows = await listAutomationFailures(root);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.platform, platform);
    assert.equal(row.step, step);
    assert.equal(row.hasScreenshot, true, row.screenshotReason);
    assert.equal(row.hasHtml, true, row.htmlReason);
    const html = await readFile(await automationScreenshotFile(root, row.id, Date.now(), "html"), "utf8");
    assert.match(html, /<!doctype html>/iu);
    assert.doesNotMatch(html, /<script|href=|src=|value=|重复标题|测试艺人/iu);
    const image = await readFile(await automationScreenshotFile(root, row.id));
    assert.equal(image.subarray(1, 4).toString(), "PNG");
    return row;
  };
  return { root, browser, page, context, evidence };
}

test("妙响同一弹窗快速失败三轮，每次点击前保留独立脱敏 PNG 和 HTML", async t => {
  const { root, page } = await setup(t, qishuiOrigin + "/studio/agent?session_id=test", `
    <div role="dialog" aria-modal="true" data-export-stage="failure">
      <h2>导出</h2><p role="alert">导出失败，请重试</p><input value="重复标题">
      <button onclick="retry(this.parentElement)">重试导出</button>
    </div>
    <script>
      function retry(dialog) {
        dialog.dataset.exportStage = "progress";
        dialog.dataset.exportStage = "failure";
      }
    </script>`);
  const requestId = randomUUID();
  const studio = new QishuiStudio(root, async () => {});
  await assert.rejects(studio.withTaskLog({ page, view: { requestId, step: "ai-exporting-first" } },
    () => waitForQishuiEditorExportReady(page, "重复标题", () => {}, { timeoutMs: 20_000 })),
    { message: "QISHUI_EXPORT_RETRY_EXHAUSTED" });
  const rows = (await listAutomationFailures(root)).filter(row => row.code === "QISHUI_EXPORT_FAILED_CARD");
  assert.equal(new Set(rows.map(row => row.id)).size, 3);
  for (const row of rows) {
    assert.equal(row.runId, requestId);
    assert.ok(row.hasScreenshot && row.hasHtml);
    const html = await readFile(await automationScreenshotFile(root, row.id, Date.now(), "html"), "utf8");
    assert.doesNotMatch(html, /<script|onclick=|value=|重复标题/iu);
    const png = await readFile(await automationScreenshotFile(root, row.id));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
  }
});

for (const ai of [false, true]) test("汽水临时作品页在关闭前留图并只记一次 " + (ai ? "AI" : "经典"), async t => {
  const url = qishuiOrigin + "/console/complete-publish";
  const { root, page, context, evidence } = await setup(t, url, `
    <main><p>音频片段</p><p>完整版音频</p>
    <input aria-label="歌曲标题*" value="重复标题">
    <section><span>表演者*</span><div role="combobox"><button>测试艺人 close</button></div></section>
    <h1>我的歌曲</h1><a href="/console/songs/detail/77">重复标题</a><button disabled>Next</button></main>`);
  const flow = new QishuiFlow(root);
  const planRunId = randomUUID();
  const input = { accountId: randomUUID(), workId: randomUUID(), planRunId, performer: "测试艺人" };
  const file = path.join(root, "fixture.txt");
  await writeFile(file, "fixture");
  const artifact = { file, sha256: createHash("sha256").update("fixture").digest("hex"), bytes: 7 };
  const request = ai ? flow.fillAiUrl(page, { ...input, writingMode: "ai", publishUrl: url }, () => {})
    : flow.fill(page, input, { title: "重复标题", audio: artifact, cover: artifact }, () => {});
  await assert.rejects(request, error => isQishuiCatalogFailure(error) && error.message === "QISHUI_POSSIBLE_DUPLICATE");
  assert.deepEqual(context.pages(), [page]);
  const row = await evidence("qishui", "catalog");
  assert.equal(row.runId, planRunId);
  assert.equal(row.code, "QISHUI_POSSIBLE_DUPLICATE");
});

test("番茄独立查询失败在临时账号页关闭前留图，已接目录跟踪时不重复", async t => {
  const { root, context, page, evidence } = await setup(t, fanqieOrigin, "<main><button>重试</button></main>");
  const failure = Error("FANQIE_ACCOUNT_ID_UNVERIFIED");
  const session = new FanqieCatalogSession({ root, available: () => true, generation: () => 1,
    account: async () => { throw failure; } });
  await assert.rejects(session.inspect(context, () => {}), error => error === failure);
  assert.deepEqual(context.pages(), [page]);
  const events = [];
  const trace = { watch: () => () => {}, trace: (step, phase) => events.push([step, phase]) };
  await assert.rejects(session.inspect(context, () => {}, false, trace), error => error === failure);
  assert.equal(events.filter(([, phase]) => phase === "error").length, 1);
  await evidence("fanqie", "catalog:account");
});

test("番茄非目录上传核对账号失败时使用真实探针页，避免对空白表单截图", async t => {
  const { context } = await setup(t, fanqieOrigin,
    '<main><div class="profile-desc"><span>UID</span> 123456</div></main>');
  const errors = [];
  await assert.rejects(executeFanqieNativeUpload(context, { scope: { accountId: "654321" }, title: "隔离用例",
    assets: { audio: { file: "fixture.mp3", bytes: 7 } } },
    { guard() {}, intent: async () => {}, progress() {}, trace: {
      trace: (step, phase, page) => {
        if (phase === "error") errors.push({ step, origin: new URL(page.url()).origin, open: !page.isClosed() });
      },
    } }), /FANQIE_CATALOG_SCOPE_CHANGED/u);
  assert.deepEqual(errors, [{ step: "catalog:account", origin: fanqieOrigin, open: true }]);
});

test("腾讯音乐账号临时页失败后关闭，只保存一次脱敏布局", async t => {
  const { root, browser, page, context, evidence } = await setup(t, "https://y.tencentmusic.com/#/user/manage",
    '<main><div class="mod_top_login"><div class="top_login__links"><span class="name">隔离</span></div></div>' +
      '<button role="tab" aria-selected="true">绑定其他平台账号</button>' +
      '<div class="account-item"><b class="account-item-content-label">QQ音乐</b>' +
      '<span class="account-item-content-value">已绑定个人账号：测试</span></div>' +
      '<div class="account-item"><b class="account-item-content-label">酷狗音乐</b>' +
      '<span class="account-item-content-value">已绑定酷狗ID：12345678</span></div></main>');
  const pixels = [];
  context.on("page", tab => { tab.screenshot = async () => { pixels.push(true); throw Error("No profile pixels"); }; });
  const manager = new TmeAiCloudSessionManager({ diagnosticsRoot: root, enableExistingAlbum: true, connectCDP: async () => browser });
  await manager.connect({ allowConnection: true });
  await assert.rejects(manager.inspectAccount(), /BROWSER_ACCOUNT_IDENTITY_UNVERIFIED/u);
  assert.deepEqual(context.pages(), [page]);
  await evidence("tme", "account-profile");
  assert.deepEqual(pixels, []);
});

test("腾讯音乐云端操作抛出时保留原错误并捕获当前页面", async t => {
  const { root, page, evidence } = await setup(t, "https://y.tencentmusic.com/#/user/manage", "<main><button>核对</button></main>");
  const transport = createTmeAiTransportProvider({
    diagnosticsRoot: root, platform: "linux", cloudExistingAlbumSession: () => ({ page, account: async () => {} }),
    native: { request: async () => assert.fail("no native transport") }, nativeObserve: async () => assert.fail("no native observer"),
  });
  await assert.rejects(transport.observe({}), /PREPARATION_REQUIRED/u);
  await evidence("tme", "observe");
});

test("腾讯音乐拦截结果保留原状态并生成布局，不执行专辑写入", async t => {
  const { root, page, evidence } = await setup(t, "https://y.tencentmusic.com/#/user/manage", "<main><button>检查</button></main>");
  const transport = createTmeAlbumBrowserTransport({ page, diagnosticsRoot: root,
    account: async () => assert.fail("uncalibrated contract must not dispatch") });
  const result = await transport.create({});
  assert.equal(result.status, "blocked");
  const row = await evidence("tme", "album-create");
  assert.equal(row.code, result.reason);
});
