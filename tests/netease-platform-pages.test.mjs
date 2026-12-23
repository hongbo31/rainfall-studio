import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

async function adapter(entry) {
  const result = await build({
    stdin: {
      contents: `export * from "./src/main/${entry}.ts";`,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    },
    bundle: true, platform: "node", format: "esm", write: false,
  });
  return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
}

test("网易云旧上传地址失效后在同一窗口打开音乐人首页", async t => {
  const { neteaseUploadUrl, openNeteaseUploadPage } = await adapter("netease/session");
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requested = [];
  let uploadStatus = 404;
  await page.route("**/*", async route => {
    requested.push([route.request().method(), route.request().url()]);
    const upload = route.request().url() === neteaseUploadUrl;
    await route.fulfill({ status: upload ? uploadStatus : 200, contentType: "text/html",
      body: upload ? "<p>上传入口</p>" : "<p>音乐人首页</p>" });
  });
  assert.equal(await openNeteaseUploadPage(page, false, () => {}), true);
  const home = new URL("..", neteaseUploadUrl + "/").href.replace(/\/$/u, "");
  assert.equal(page.url(), home);
  assert.deepEqual(requested, [["GET", neteaseUploadUrl], ["GET", home]]);
  uploadStatus = 200;
  assert.equal(await openNeteaseUploadPage(page, false, () => {}), false);
  assert.equal(await openNeteaseUploadPage(page, true, () => {}), false);
  assert.equal(requested.length, 3);
});

test("网易天音延迟显示网络异常时停止读取或发起作词", async t => {
  const { listTianyinWriters, writeTianyinLyrics } = await adapter("netease/tianyin");
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requests = [];
  await page.route("**/*", async route => {
    requests.push(route.request().method());
    await route.fulfill({ contentType: "text/html; charset=utf-8",
      body: '<div id="notice"></div><script>setTimeout(() => { document.getElementById("notice").textContent = "网络开小差了，请稍后重试"; }, 100);</script>' });
  });
  await assert.rejects(listTianyinWriters(page), { message: "TIANYIN_SITE_UNAVAILABLE" });
  let submitted = false;
  await assert.rejects(writeTianyinLyrics(page, { writer: "作词人", prompt: "测试" }, async () => {
    submitted = true;
  }), { message: "TIANYIN_SITE_UNAVAILABLE" });
  assert.equal(submitted, false);
  assert.deepEqual(requests, ["GET", "GET"]);
});

test("网易天音在当前页面延迟显示登录提示时停在提交之前", { timeout: 8_000 }, async t => {
  const { enterTianyinWriterPage, tianyinStatus } = await adapter("netease/tianyin");
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: `
      <div data-log="btn_web_aisong_nav_lyric" onclick="setTimeout(showLogin, 150)">AI作词</div>
      <textarea></textarea>
      <div id="login" hidden><h2>请先登录</h2><p>登录后即可使用该功能</p><button>去登录</button></div>
      <script>function showLogin() { document.querySelector('#login').hidden = false; }</script>` }));
  await enterTianyinWriterPage(page);
  const state = await tianyinStatus(page);
  assert.equal(new URL(page.url()).pathname, "/st/tianyin");
  assert.equal(state.needsLogin, true);
  assert.deepEqual(state.writers, []);
});

test("网易天音计划只提交一次并回传本轮歌名和歌词", { timeout: 20_000 }, async t => {
  const { listTianyinWriters, writeTianyinLyrics } = await adapter("netease/tianyin");
  const { TianyinLyricRunner } = await adapter("tianyin-lyric-runner");
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const lyrics = "细雨推开窗\n檐下灯还亮";
  const prompt = "写雨中的归途";
  const makePage = writerPage => `
    <button data-log="btn_web_aisong_nav_lyric" onclick="location.href='/st/tianyin/ai-lyric'">AI作词</button>
    <section>
      <textarea class="ai-lyric-input" placeholder="说说你的想法或故事"></textarea>
      <button data-log="lyricist_select" onclick="document.querySelector('#writers').hidden = false">选择词人</button>
      <div id="writers" hidden><button data-log='btn_web_aisong_lyric_writer_item {"s_cid":"fixture"}'
        onclick="this.parentElement.hidden=true; document.querySelector('section').dataset.writer='小雨'">
        <span>小雨</span><span>抒情</span></button></div>
      <button id="generate">生成</button>
    </section>
    <main><article><strong>旧结果</strong><time>2020-01-01 10:00:00</time></article></main>
    <aside><button>复制</button><h2>旧结果</h2><pre>历史歌词不得回流</pre><button>去作歌</button></aside>
    <script>
      document.querySelector('#generate').onclick = () => {
        if (document.querySelector('section').dataset.writer !== '小雨') return;
        document.body.dataset.submits = String(Number(document.body.dataset.submits || 0) + 1);
        if (!${writerPage}) history.pushState({}, '', '/st/tianyin/ai-lyric');
        const echo = document.createElement('p');
        echo.textContent = document.querySelector('textarea').value;
        const stamp = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai', dateStyle:'short', timeStyle:'medium'}).format(new Date());
        const card = document.createElement('article');
        card.innerHTML = '<strong>檐下的灯</strong><time></time>';
        card.querySelector('time').textContent = stamp;
        card.onclick = () => {
          document.querySelector('aside h2').textContent = '檐下的灯';
          document.querySelector('aside pre').textContent = ${JSON.stringify(lyrics)};
        };
        document.querySelector('main').append(echo, card);
      };
    </script>`;
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: makePage(route.request().url().endsWith("/ai-lyric")) }));
  const writers = await listTianyinWriters(page);
  assert.deepEqual(writers.writers, [{ name: "小雨", style: "抒情", code: "fixture" }]);
  const turn = { requestId: "plan-song", turnId: "turn-1", accountId: "test-account", writer: "小雨", prompt };
  const replies = [];
  let guardChecked = false;
  const runner = new TianyinLyricRunner({
    available: () => true,
    rpc: async (method, input) => {
      if (method.endsWith(".ready")) return { ok: true, value: [{ requestId: turn.requestId }] };
      if (method.endsWith(".next")) return { ok: true, value: turn };
      replies.push({ method, input });
      return { ok: true };
    },
    generate: input => writeTianyinLyrics(page, input, async () => {
      assert.equal(await page.locator("body").getAttribute("data-submits"), null);
      guardChecked = true;
    }),
  });
  await runner.pump();
  assert.equal(guardChecked, true);
  assert.equal(await page.locator("body").getAttribute("data-submits"), "1");
  assert.deepEqual(replies, [{ method: "internal.tianyinLyrics.answer",
    input: { requestId: turn.requestId, turnId: turn.turnId, title: "檐下的灯", lyrics, writer: "小雨" } }]);
});
