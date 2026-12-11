import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(path.dirname(repo), `${path.basename(repo)}-build`, "pule-popup-recovery", "automation.cjs");
await fs.mkdir(path.dirname(output), { recursive: true });
await build({
  stdin: { resolveDir: repo, contents: 'export { refreshPulePageForExitPrompt, dismissPuleStartupPopups, inspectPuleSession } from "./src/main/pule-session";' },
  outfile: output, bundle: true, platform: "node", format: "cjs",
});
const { refreshPulePageForExitPrompt, dismissPuleStartupPopups, inspectPuleSession } =
  createRequire(import.meta.url)(output);

const account = '<aside><button aria-haspopup="dialog" aria-label="测试账号 · 更多">个人空间</button></aside>';
const prompt = '<div role="dialog" aria-hidden="true" style="position:fixed;left:40%;top:35%;z-index:1100;pointer-events:none;background:#fff;width:400px;height:350px"><h2>新用户登录即送积分</h2><img alt="新用户登录即送积分" width="100" height="100"><button id="login">登录领取积分</button><button id="dismiss">关闭</button></div>';
const announcement = '<div role="dialog" style="position:fixed;left:25%;top:25%;z-index:1000;pointer-events:auto;background:#111;color:white;width:600px;height:450px"><h2>谱乐 AI 上线 Nano Banana 3</h2><button aria-label="关闭" id="dismiss-announcement">×</button></div>';
const pageHtml = (modal, stacked = false) => `<!doctype html><html><body style="pointer-events:none">${account}${stacked ? announcement : ""}${modal ? prompt : ""}<script>document.getElementById('dismiss')?.addEventListener('click', () => document.getElementById('dismiss').closest('[role=dialog]').remove());document.getElementById('dismiss-announcement')?.addEventListener('click', () => document.getElementById('dismiss-announcement').closest('[role=dialog]').remove())</script></body></html>`;

test("积分离开弹窗触发一次刷新并重新核对账号", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  let loads = 0;
  await page.route("https://app.yourmusic.fun/create", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: pageHtml(++loads === 1),
  }));
  await page.goto("https://app.yourmusic.fun/create");
  const codes = [];
  assert.equal(await refreshPulePageForExitPrompt(page, () => undefined, 10_000, event => codes.push(event.code)), true);
  assert.equal(loads, 2);
  assert.equal(await refreshPulePageForExitPrompt(page, () => undefined, 10_000), false);
  assert.equal(loads, 2);
  assert.equal(await inspectPuleSession(page), "signed_in");
  assert.deepEqual(codes, ["PULE_EXIT_PROMPT_REFRESH_STARTED", "PULE_EXIT_PROMPT_REFRESHED"]);
});

test("Radix 指针锁下只点击积分弹窗的关闭按钮", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://app.yourmusic.fun/create", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: pageHtml(true, true),
  }));
  await page.goto("https://app.yourmusic.fun/create");
  const events = [];
  assert.equal(await dismissPuleStartupPopups(page, () => undefined, 8_000, true, event => events.push(event)), true);
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.equal(await page.locator("#login").count(), 0);
  assert.equal(await inspectPuleSession(page), "signed_in");
  const codes = events.map(event => event.code);
  assert.ok(codes.includes("PULE_POPUP_POINTER_CLICK_DISPATCHED"));
  assert.equal(codes.filter(code => code === "PULE_POPUP_DISMISSED").length, 2);
  assert.deepEqual(events.filter(event => event.code === "PULE_POPUP_DISMISSED").map(event => event.popupKind),
    ["announcement", "leave_prompt"]);
});

test("谱乐关闭控件被重绘时重新扫描原弹窗", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(pageHtml(true));
  let replaced = false;
  const dismissed = await dismissPuleStartupPopups(page, () => undefined, 2_500, true, async event => {
    if (replaced || event.code !== "PULE_POPUP_PAGE_ACTIVATION_STARTED") return;
    replaced = true;
    await page.locator("#dismiss").evaluate(button => {
      button.disabled = true;
      setTimeout(() => {
        const replacement = button.cloneNode(true);
        replacement.disabled = false;
        replacement.onclick = () => replacement.closest('[role="dialog"]').remove();
        button.replaceWith(replacement);
      }, 130);
    });
  });
  assert.equal(replaced, true);
  assert.equal(dismissed, true);
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
});
