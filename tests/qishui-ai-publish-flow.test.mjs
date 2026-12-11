import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { contents: 'export { QishuiFlow } from "./src/main/qishui-flow";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const cache = path.resolve("node_modules/.cache/rainfall-ai-publish-flow");
await mkdir(cache, { recursive: true });
const modulePath = path.join(cache, "flow.cjs");
await writeFile(modulePath, outputFiles[0].contents);
const { QishuiFlow } = createRequire(import.meta.url)(modulePath);
const url = "https://music.douyin.com/console/complete-publish?from=agent";
const input = publishUrl => ({ accountId: randomUUID(), workId: randomUUID(), variant: "A", writingMode: "ai",
  publishUrl, performer: "测试艺人", composer: "测试艺人", lyricist: "测试艺人", ai: true, aiTool: "其他" });

for (const publishUrl of [url, "https://music.douyin.com/console/complete-publish-astra?from=agent"]) {
test(`AI publisher waits for preloaded audio and fills metadata on ${new URL(publishUrl).pathname}`, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const root = await mkdtemp(path.join(os.tmpdir(), "rainfall-ai-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = await browser.newContext();
  await context.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body:
    route.request().url().includes("/console/songs") ? "<h1>我的歌曲</h1><button disabled>Next</button>" : `
      <div>音频片段</div><div>完整版音频</div><div id="loading">加载中</div>
      <input aria-label="歌曲标题*" value="AI歌曲"><textarea aria-label="歌词*">歌词</textarea>
      <section><div>以下歌曲均使用AI创作*</div><label><input type="radio" name="ai">是</label><label><input type="radio" name="ai">否</label></section>
      <button role="combobox" aria-label="使用的AI工具" onclick="document.querySelector('#tool').hidden=false">请选择</button>
      <button id="tool" role="option" hidden onclick="this.hidden=true">tick 其他</button>
      <section><div>是否是纯音乐*</div><label><input type="radio" name="ins">是</label><label><input type="radio" name="ins" checked>否</label></section>
      <section><div>表演者*</div><div role="combobox"><button>测试艺人 close</button></div></section>
      <section><div>曲作者*</div><div role="combobox"></div><button onclick="this.previousElementSibling.innerHTML='<button>测试艺人 close</button>'">添加自己</button></section>
      <section><div>词作者*</div><div role="combobox"></div><button onclick="this.previousElementSibling.innerHTML='<button>测试艺人 close</button>'">添加自己</button></section>
      <script>setTimeout(()=>document.querySelector('#loading').remove(),100)</script>` }));
  const page = await context.newPage();
  await page.goto(publishUrl);
  const flow = new QishuiFlow(root);
  const result = await flow.fillAiUrl(page, input(publishUrl), () => {});
  assert.equal(result.stage, "form_ready");
  assert.equal(await page.getByRole("textbox", { name: "歌曲标题*" }).inputValue(), "AI歌曲");
  assert.equal(await page.getByRole("radio", { name: "是" }).first().isChecked(), true);
});
}
