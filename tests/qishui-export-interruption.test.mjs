import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { contents: `
    export { withBrowserStepLog, recordBrowserStep } from "./src/main/browser-step-log";
    export { saveExportPage, finishExportPage, listAutomationFailures, automationScreenshotFile, interruptedExportStatus } from "./src/main/automation-diagnostics";
    export { Repository } from "./src/core/database";
    export { readQishuiStudioRun, recordQishuiStudioCheckpoint } from "./src/core/qishui-studio";
    export { clickQishuiExportWithReceipt } from "./src/main/qishui-studio-page";
    export { qishuiEditorExportProgress, waitForQishuiEditorExportReady } from "./src/main/qishui-ai-song-page";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
new Function("require", "module", "exports", "__dirname", outputFiles[0].text)(
  createRequire(import.meta.url), mod, mod.exports, import.meta.dirname);
const { withBrowserStepLog, recordBrowserStep, saveExportPage, finishExportPage, listAutomationFailures, automationScreenshotFile, interruptedExportStatus,
  Repository, readQishuiStudioRun, recordQishuiStudioCheckpoint, clickQishuiExportWithReceipt,
  qishuiEditorExportProgress, waitForQishuiEditorExportReady } = mod.exports;

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "qishui-export-checkpoint-"));
  const file = path.join(root, "fixture.sqlite");
  let repo = new Repository(file);
  t.after(async () => {
    repo.close();
    await rm(root, { force: true, recursive: true });
  });
  const accountId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "miaoxiang", name: "隔离测试" });
  const checkpoint = { accountId, requestId: randomUUID(), promptTemplateId: null, at: new Date().toISOString(),
    publication: { platform: "fanqie", accountId: randomUUID(), artistId: randomUUID() } };
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, phase: "generating" });
  const recordExport = entry => recordQishuiStudioCheckpoint(repo, { ...checkpoint, phase: "exporting", ...entry });
  const reopen = () => {
    repo.close();
    repo = new Repository(file);
    return readQishuiStudioRun(repo, accountId, checkpoint.requestId);
  };
  return { root, recordExport, reopen, requestId: checkpoint.requestId,
    status: () => readQishuiStudioRun(repo, accountId, checkpoint.requestId) };
}

test("经典导出旧检查点中断后保留原请求和待核对状态", async t => {
  const { recordExport, reopen, requestId } = await fixture(t);
  recordExport({ title: "甲", candidateId: "301_302" });
  const recovered = reopen();
  assert.equal(recovered.requestId, requestId);
  assert.equal(recovered.state, "unknown");
  assert.equal(recovered.reason, "QISHUI_EXPORT_RECEIPT_UNKNOWN");
  assert.equal(recovered.step, "exporting-first");
  assert.ok(!recovered.exportCanResume);
  assert.equal(recovered.screenshotId, undefined);
  assert.equal(recovered.screenshotReason, "interrupted");
});

test("经典双工程回放：A 等待 366 秒后成功，B 进度 132 秒时被中断，重开核对 B 且不重派", { timeout: 25_000 }, async t => {
  const { root, recordExport, reopen, requestId, status } = await fixture(t);
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main></main>" }));
  await page.goto("https://music.douyin.com/studio");
  await page.setContent('<div id="active" role="dialog"></div>');
  const dialog = page.locator("#active");
  const clicks = [];
  await page.exposeFunction("observeClick", action => { clicks.push(action); });
  const guard = () => {};
  async function submit(variant) {
    await dialog.evaluate((node, key) => {
      node.innerHTML = "<button>确认导出</button>";
      node.querySelector("button").onclick = () => {
        window.lastClick = window.observeClick("confirm-" + key);
        node.innerHTML = "<p>为你导出中，即将完成</p>";
      };
    }, variant);
    await clickQishuiExportWithReceipt(page, dialog, dialog.getByRole("button"), guard,
      async () => await qishuiEditorExportProgress(page).count() === 1);
  }
  const showResult = title => dialog.evaluate((node, name) => {
    node.innerHTML = '<div data-testid="agent-export-result-card"></div><button>下载作品</button>';
    node.firstChild.textContent = name;
    node.querySelector("button").onclick = () => window.lastClick = window.observeClick("download-" + name);
  }, title);

  const first = { candidateId: "301_302", title: "甲", alternateTitle: "乙" };
  recordExport({ ...first, exportVariant: "A" });
  await submit("A");
  const firstShot = (await saveExportPage(root, page, requestId, "export-in-progress")).screenshotId;
  assert.ok(firstShot);
  recordExport({ ...first, exportVariant: "A", exportScreenshotId: firstShot });
  assert.equal(status().screenshotId, firstShot);
  await showResult("甲");
  const a = await waitForQishuiEditorExportReady(page, "甲", guard, { submittedAt: Date.now() - 366_609 });
  await a.download.click();
  await page.evaluate(() => window.lastClick);
  assert.deepEqual(clicks, ["confirm-A", "download-甲"]);

  // Keep the first result visible to check that B never downloads an old receipt.
  await dialog.evaluate(node => {
    const stale = node.cloneNode(true);
    stale.removeAttribute("id");
    document.body.append(stale);
  });
  recordExport({ ...first, exportVariant: "B" });
  await finishExportPage(root, firstShot, requestId);
  await assert.rejects(automationScreenshotFile(root, firstShot));
  assert.equal(status().screenshotId, undefined, "第二首不可沿用第一首截图");
  await submit("B");
  const observed = Promise.withResolvers();
  const waiting = waitForQishuiEditorExportReady(page, "乙", guard, {
    submittedAt: Date.now() - 132_000, onProgress: () => observed.resolve(),
  });
  const interrupted = assert.rejects(waiting, /(?:page|context|browser) has been closed/iu);
  await Promise.race([observed.promise, waiting.then(() => assert.fail("不可把第一首的回执认成第二首"))]);
  assert.equal(await qishuiEditorExportProgress(page).count(), 1);
  const secondShot = (await saveExportPage(root, page, requestId, "export-in-progress")).screenshotId;
  assert.ok(secondShot);
  assert.deepEqual(await listAutomationFailures(root), []);
  recordExport({ ...first, exportVariant: "B", exportScreenshotId: secondShot });
  await page.evaluate(() => window.lastClick);
  await page.close();
  await interrupted;

  const recovered = reopen();
  assert.equal(recovered.requestId, requestId);
  assert.equal(recovered.step, "exporting-second");
  assert.equal(recovered.title, "乙");
  assert.equal(recovered.screenshotId, secondShot);
  const runId = randomUUID();
  assert.deepEqual(await interruptedExportStatus(root, recovered, { runId, attemptId: "B-2" }), recovered);
  const [failure] = await listAutomationFailures(root, runId);
  assert.equal(failure.id, secondShot);
  assert.equal(failure.attemptId, "B-2");
  const image = await readFile(await automationScreenshotFile(root, recovered.screenshotId));
  assert.equal(image.subarray(1, 4).toString(), "PNG");
  assert.equal(recovered.screenshotReason, undefined);
  assert.equal(recovered.state, "unknown");
  assert.equal(recovered.reason, "QISHUI_EXPORT_RECEIPT_UNKNOWN");
  assert.ok(!recovered.exportCanResume);
  assert.deepEqual(reopen(), recovered);
  assert.deepEqual(clicks, ["confirm-A", "download-甲", "confirm-B"]);
});


test("旧版本中断仅按同一请求的第二首日志修正显示，不能据此派发或补造图片", async t => {
  const { root, recordExport, reopen, requestId } = await fixture(t);
  recordExport({ title: "甲", alternateTitle: "乙", candidateId: "301_302" });
  const recovered = reopen();
  const log = id => withBrowserStepLog(root, "qishui", id, () => recordBrowserStep("stage", "begin", "exporting-second"));
  await log(randomUUID());
  assert.equal((await interruptedExportStatus(root, recovered)).step, "exporting-first");
  await log(requestId);
  const result = await interruptedExportStatus(root, recovered);
  assert.equal(result.title, "乙");
  assert.equal(result.step, "exporting-second");
  assert.equal(result.state, "unknown");
  assert.equal(result.screenshotReason, "interrupted");
  assert.equal(result.screenshotId, undefined);
  assert.ok(!result.exportCanResume);
});
