import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const built = await build({ entryPoints: ["src/main/pule-session.ts"], bundle: true, write: false, platform: "node", format: "esm" });
const { dismissPuleStartupPopups, inspectPuleSession } = await import(
  "data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text).toString("base64"));

test("new startup overlay can be closed before the original creative form step", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => {
    if (route.request().url() !== "https://app.yourmusic.fun/create") return route.abort();
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `
      <aside><button aria-haspopup="dialog" aria-label="验收账号 · 更多">个人空间</button></aside>
      <main><button id="form">自定义模式</button><label hidden id="lyrics">歌词 <textarea></textarea></label></main>
      <dialog id="announcement"><h2>十二月创作活动</h2>
        <p>新活动页面已开放。</p>
        <button type="button" id="close" aria-label="Dismiss"><svg width="15" height="15" aria-hidden="true"><path d="M1 1l12 12 M13 1L1 13"/></svg></button>
        <button type="button" id="details">活动详情</button></dialog>
      <script>
        window.calls=[];
        const announcement=document.querySelector("#announcement");
        announcement.showModal();
        document.querySelector("#close").onclick=()=>{calls.push("dismiss");announcement.close()};
        document.querySelector("#details").onclick=()=>calls.push("details");
        document.querySelector("#form").onclick=()=>{calls.push("form");document.querySelector("#lyrics").hidden=false};
      </script>` });
  });
  await page.goto("https://app.yourmusic.fun/create");
  assert.equal(await inspectPuleSession(page), "signed_in");
  await dismissPuleStartupPopups(page, () => undefined, 3000);
  await page.getByRole("button", { name: "自定义模式", exact: true }).click({ timeout: 1400 }).catch(error => {
    throw Error("PLATFORM_CASE_BLOCKED_BY_NEW_POPUP", { cause: error });
  });
  assert.equal(await page.getByRole("textbox", { name: "歌词" }).isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.calls), ["dismiss", "form"]);
});
