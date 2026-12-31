import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";
import {chromium} from "playwright-core";
import {launchHeadlessChromium} from "../scripts/lib/headless-chromium.mjs";

// The watcher that attaches the automatic signing machine must recognize the
// live “数据安全验证 / 意愿认证” modal even when its title is a <div>/<p> or the
// heading is absent and only the code controls are rendered. The strict legacy
// classifier only matched a single <span>, which left the upload flow stuck.
const {outputFiles} = await build({
  stdin: {
    contents: `export {readFanqieSigningPage} from "./src/main/fanqie/directory-signature";`,
    resolveDir: process.cwd(),
  },
  write: false,
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
});
const mod = {exports: {}};
new Function("require", "module", "exports", outputFiles[0].text)(
  createRequire(import.meta.url), mod, mod.exports,
);
const {readFanqieSigningPage} = mod.exports;

const origin = "https://signing.invalid";

const verificationControls = `
  <input placeholder="数字验证码" type="text" />
  <button type="button">获取验证码</button>
  <button type="button">确定</button>`;

const pages = {
  "/div-title": `<div class="modal-title">数据安全验证</div><p>通过验证维护文件数据安全</p>${verificationControls}`,
  "/will-auth": `<h3>意愿认证</h3>${verificationControls}`,
  "/controls-only": verificationControls,
  "/document": `<h2>文件签署</h2>
    <div class="signature-card"><div class="ds-signature-base">最近签名</div><small>最近手写签名</small></div>
    <button type="button">签署</button>`,
  "/receipt": `<div><div><div><img alt="电子牵 | 签文件就用电子牵" /></div></div><p>牵起理想合作</p></div>`,
  "/invalid": `<div class="title">数据安全验证</div>
    <div role="alert">请输入正确的6位验证码</div>${verificationControls}`,
};

async function classified(browser, pathname, followSigning = true) {
  const context = await browser.newContext();
  try {
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && Object.hasOwn(pages, url.pathname)) {
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<!doctype html><html><body>${pages[url.pathname]}</body></html>`,
        });
      }
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + pathname);
    // Let visibility/layout settle like the production 500ms watcher tick.
    await page.waitForTimeout(50);
    return await readFanqieSigningPage(page, followSigning);
  } finally {
    await context.close();
  }
}

test("verification modal is detected for non-span titles and code-only variants", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  for (const pathname of ["/div-title", "/will-auth", "/controls-only"]) {
    assert.equal(await classified(browser, pathname), "security_verification", pathname);
  }
});

test("document, receipt and error toasts map to the existing watcher stages", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  assert.equal(await classified(browser, "/document"), "signing");
  assert.equal(await classified(browser, "/receipt"), "receipt_pending");
  assert.equal(await classified(browser, "/invalid"), "invalid_code");
});

test("unsigned link-not-ready redirect is still classified", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  try {
    const target = origin + "/result?text=" + encodeURIComponent("未进入签约阶段，签约链接未生成。");
    await context.route("**/*", route => route.fulfill({contentType: "text/html", body: "暂时无法打开"}));
    const page = await context.newPage();
    await page.goto(target);
    assert.equal(await readFanqieSigningPage(page, true), "link_not_ready");
  } finally {
    await context.close();
  }
});
