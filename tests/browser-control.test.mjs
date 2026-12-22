import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  entryPoints: ["src/main/browser-control.ts"], bundle: true, platform: "node", format: "esm", write: false,
});
const { clickBrowserControl } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("search mounts the target in a nested list and dispatches once at an unobstructed point", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 600, height: 320 } });
  await page.setContent(`
    <main id="list" style="width:380px;height:220px;overflow:auto;position:relative">
      <div style="height:780px"></div><div id="sentinel" style="height:120px"></div>
    </main>
    <script>
      const list = document.getElementById("list");
      const sentinel = document.getElementById("sentinel");
      const observer = new IntersectionObserver(([item]) => {
        if (!item.isIntersecting) return;
        sentinel.innerHTML = '<button style="width:260px;height:50px" onclick="document.body.dataset.clicks=String(Number(document.body.dataset.clicks||0)+1)">目标</button>' +
          '<div style="position:absolute;z-index:2;left:90px;width:80px;height:50px;top:780px" onclick="document.body.dataset.wrong=1"></div>';
        observer.disconnect();
      }, {root:list});
      observer.observe(sentinel);
    </script>`);
  const control = page.getByRole("button", { name: "目标", exact: true });
  assert.equal(await control.count(), 0);
  const options = { timeout: 3500, searchWithin: page.locator("#list"), guard: () => {} };
  await clickBrowserControl(page, control, { ...options, trial: true });
  assert.equal(await page.locator("body").getAttribute("data-clicks"), null);
  await assert.rejects(control.click({ timeout: 400 }), { name: "TimeoutError" });
  await clickBrowserControl(page, control, options);
  assert.equal(await page.locator("body").getAttribute("data-clicks"), "1");
  assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
});

test("a blocking modal, ambiguous target, and a guard failure all prevent dispatch", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const control = page.getByRole("button", { name: "确认", exact: true });
  const options = { timeout: 500, guard: () => {} };
  await page.setContent('<button onclick="document.body.dataset.clicked=1">确认</button><dialog>待人工确认</dialog>');
  await page.locator("dialog").evaluate(node => node.showModal());
  await assert.rejects(clickBrowserControl(page, control, options), /BROWSER_CONTROL_UNAVAILABLE/);
  await page.locator("dialog").evaluate(node => node.close());
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", "<button>确认</button>"));
  await assert.rejects(clickBrowserControl(page, control, options), /BROWSER_CONTROL_UNAVAILABLE/);
  await page.locator("button").last().evaluate(node => node.remove());
  let checked = 0;
  await assert.rejects(clickBrowserControl(page, control, {
    ...options, guard() { if (++checked > 1) throw Error("WORKSPACE_CHANGED"); },
  }), /WORKSPACE_CHANGED/);
  assert.equal(await page.locator("body").getAttribute("data-clicked"), null);
});
