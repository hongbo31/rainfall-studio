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

async function tianyinFixture(t, failures = 0) {
  const { listTianyinWriters, writeTianyinLyrics } = await adapter("netease/tianyin");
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
    <main><span onclick="document.body.dataset.historyClicked='1'">重试</span>
      <article><strong>旧结果</strong><time>2020-01-01 10:00:00</time></article></main>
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
        const chat = document.querySelector('main');
        chat.append(echo);
        let remaining = ${failures};
        function answer() {
          if (!remaining) return chat.append(card);
          const failed = document.createElement('div');
          failed.innerHTML = '生成失败 <span>重试</span>';
          failed.querySelector('span').onclick = () => {
            document.body.dataset.retries = String(Number(document.body.dataset.retries || 0) + 1);
            remaining--;
            // A slow redraw leaves the clicked action visible for another poll.
            setTimeout(() => { failed.remove(); answer(); }, 1600);
          };
          chat.append(failed);
        }
        answer();
      };
    </script>`;
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: makePage(route.request().url().endsWith("/ai-lyric")) }));
  const writers = await listTianyinWriters(page);
  assert.deepEqual(writers.writers, [{ name: "小雨", style: "抒情", code: "fixture" }]);
  return { page, prompt, lyrics, writeTianyinLyrics };
}

test("网易天音计划只提交一次并回传本轮歌名和歌词", { timeout: 20_000 }, async t => {
  const { page, prompt, lyrics, writeTianyinLyrics } = await tianyinFixture(t);
  const { TianyinLyricRunner } = await adapter("tianyin-lyric-runner");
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
    generate: async (input, accept) => accept(await writeTianyinLyrics(page, input, async () => {
      assert.equal(await page.locator("body").getAttribute("data-submits"), null);
      guardChecked = true;
    })),
  });
  await runner.pump();
  assert.equal(guardChecked, true);
  assert.equal(await page.locator("body").getAttribute("data-submits"), "1");
  assert.deepEqual(replies, [{ method: "internal.tianyinLyrics.answer",
    input: { requestId: turn.requestId, turnId: turn.turnId, title: "檐下的灯", lyrics, writer: "小雨" } }]);
});

for (const failures of [3, 4]) test(`网易天音本轮出现 ${failures} 次失败时只点击三次重试，忽略历史按钮`, { timeout: 25_000 }, async t => {
  const { page, prompt, lyrics, writeTianyinLyrics } = await tianyinFixture(t, failures);
  const run = writeTianyinLyrics(page, { prompt, writer: "小雨" });
  if (failures === 3) assert.deepEqual(await run, { title: "檐下的灯", lyrics, writer: "小雨" });
  else await assert.rejects(run, { message: "TIANYIN_RETRY_EXHAUSTED" });
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
  assert.equal(await page.locator("body").getAttribute("data-submits"), "1");
  assert.equal(await page.locator("body").getAttribute("data-history-clicked"), null);
});

test("网易天音停止作词后不点击已出现的本轮重试", { timeout: 15_000 }, async t => {
  const { page, prompt, writeTianyinLyrics } = await tianyinFixture(t, 1);
  await assert.rejects(writeTianyinLyrics(page, { prompt, writer: "小雨" }, undefined, async () => {
    if (await page.locator("main span").count() === 2) throw Error("TIANYIN_RUN_STOPPED");
  }), { message: "TIANYIN_RUN_STOPPED" });
  assert.equal(await page.locator("body").getAttribute("data-retries"), null);
});

test("天音返回缺少标题时在本轮关页前发现，保留计划归属并且只回传一次", async () => {
  const { TianyinLyricRunner } = await adapter("tianyin-lyric-runner");
  const owner = { runId: "plan", attemptId: "plan:lyric:1", itemId: "row" };
  const events = [];
  const runner = new TianyinLyricRunner({
    available: () => true,
    rpc: async (method, input) => {
      if (method.endsWith(".ready")) return { ok: true, value: [{ requestId: "lyrics" }] };
      if (method.endsWith(".next")) return { ok:true, value: { requestId: "lyrics", turnId: "turn", owner } };
      events.push(method);
      return { ok: true, value: { state: "failed", reason: "TIANYIN_RESULT_TITLE_MISSING" } };
    },
    generate: async (input, accept) => {
      assert.deepEqual(input.owner, owner);
      try { await accept({ title: "", lyrics: "fixture text" }); }
      catch (error) { events.push(error.message); throw error; }
      finally { events.push("close"); }
    },
  });
  await runner.pump();
  assert.deepEqual(events, ["internal.tianyinLyrics.answer", "TIANYIN_RESULT_TITLE_MISSING", "close"]);
});
