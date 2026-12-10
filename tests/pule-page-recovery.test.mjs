import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles: [bundle] } = await build({
  entryPoints: ["src/main/pule-page-recovery.ts"], bundle: true, write: false, format: "esm", platform: "node",
});
const { repairPuleEntryDisplay } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));
const origin = "https://app.yourmusic.fun";
const cdn = "https://static.yourmusic.fun";
const css = "/_next/static/css/7bc91e0207220220.css";
const script = "/_next/static/chunks/webpack-18219c1eabd55b47.js";

test("谱乐入口从官网主域恢复静态资源并保留登录页面数据", { concurrency: true }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  await Promise.all([
    ["/home", "recover"],
    ["/create", "recover"],
    ["/create", "healthy"],
    ["/", "failure"],
  ].map(([pathname, mode]) => t.test(`${pathname} ${mode}`, async t => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();
    const fallbackRequests = [];
    let navigations = 0;
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin && url.pathname === pathname && request.resourceType() === "document") {
        navigations++;
        const shell = pathname === "/create" ? '<button role="tab" id="custom" hidden>自定义模式</button>'
          : '<a href="/create">创作</a>';
        return route.fulfill({
          contentType: "text/html;charset=utf-8",
          body: `<!doctype html><link rel="stylesheet" href="${cdn}${css}"><script defer src="${cdn}${script}"></script>
          <a href="/home"><svg class="w-4" viewBox="0 0 24 24"></svg>首页</a>${shell}`,
        });
      }
      if (![css, script].includes(url.pathname) || ![origin, cdn].includes(url.origin)) return route.abort();
      if (url.origin === origin) fallbackRequests.push(url.pathname);
      if (mode === "failure" || url.origin === cdn && mode === "recover") return route.abort();
      return url.pathname === css
        ? route.fulfill({ contentType: "text/css", body: "html{background-color:rgb(10, 20, 30)}.w-4{width:16px}" })
        : route.fulfill({ contentType: "application/javascript", body: "document.getElementById('custom')?.removeAttribute('hidden')" });
    });

    await page.goto(origin + pathname, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.setItem("fixture", "retained"));
    if (mode === "failure") {
      await assert.rejects(repairPuleEntryDisplay(page), { message: "PULE_PAGE_STYLES_UNAVAILABLE" });
    } else {
      await repairPuleEntryDisplay(page);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), "rgb(10, 20, 30)");
      if (pathname === "/create") assert.equal(await page.getByRole("tab", { name: "自定义模式" }).isVisible(), true);
    }
    assert.equal(navigations, mode === "healthy" ? 1 : 2);
    assert.deepEqual(fallbackRequests.sort(), mode === "healthy" ? [] : [css, script].sort());
    assert.equal(await page.evaluate(() => localStorage.getItem("fixture")), "retained");
  })));
});
