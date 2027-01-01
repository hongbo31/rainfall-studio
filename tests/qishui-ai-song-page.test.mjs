import assert from "node:assert/strict";
import test from "node:test";
import { installSplitAudio } from "./fixtures/qishui-split-audio.mjs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/main/qishui-ai-song-page"; export { openQishuiReleaseFromButton } from "./src/main/qishui-studio-page"; export { readBrowserStepLogs, withBrowserStepLog } from "./src/main/browser-step-log";',
  resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm" });
const { generateQishuiAiSongs, sendQishuiAiSongPrompt, waitForQishuiAiSongPair, openQishuiAiSongEditor,
  splitQishuiAiSongTwoTracks, exportQishuiAiSong, resolveQishuiAiMaterials,
  findQishuiSourceWaveform, qishuiEditorTrackVolumes, saveQishuiEditorExportDownload,
  configureQishuiAiSongMaterials, readQishuiAiSongLyrics,
  selectQishuiAiSongModel, waitForQishuiEditorExportReady, waitForQishuiEditorPublishButton, ensureQishuiSplitAudioReady,
  currentQishuiExportProject, openQishuiAiReleaseEntry,
  openQishuiReleaseFromButton, readBrowserStepLogs, withBrowserStepLog } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));

async function setup(t, body = "") {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(installSplitAudio);
  await page.route("**/*", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body:
    route.request().url().includes("/console/complete-publish")
      ? '<input aria-label="歌曲标题*" value="发布歌名">' : `<meta charset="utf-8">
    <div contenteditable="true" data-testid="agent-composer-editor"></div>
    <button aria-label="发送" onclick="document.body.dataset.sent='1'">发送</button>
    <div data-agent-message-id="old" class="assistantMessageRow-test">
      <div class="songCard-test songCompletedCard-test" aria-label="旧歌甲"></div>
      <div class="songCard-test songCompletedCard-test" aria-label="旧歌乙"></div>
    </div>${body}` }));
  await page.goto("https://music.douyin.com/studio");
  return page;
}

test("汽水 AI 发行打开本次两首中的指定歌曲，等待全曲发行后进入官网表单", async t => {
  const page = await setup(t, `
    <div data-agent-message-id="current" class="assistantMessageRow-test">
      <div class="songCard-test">生成中</div><div class="songCard-test">生成中</div>
    </div>
    <template id="completed-current">
      <div class="songCard-test songCompletedCard-test" aria-label="发布歌名">
        <button class="assetTitle-test" onclick="openDetail(this)">发布歌名</button>
      </div>
      <div class="songCard-test songCompletedCard-test" aria-label="另一首">
        <button class="assetTitle-test" onclick="openDetail(this)">另一首</button>
      </div>
    </template>
    <div data-agent-message-id="different" class="assistantMessageRow-test">
      <div class="songCard-test songCompletedCard-test" aria-label="发布歌名"><button onclick="sessionStorage.setItem('wrongSong','true')">发布歌名</button></div>
      <div class="songCard-test songCompletedCard-test" aria-label="另一轮歌曲"></div>
    </div>
    <aside hidden>
      <div data-testid="agent-song-workspace-body"><div class="songTitle-test"></div></div>
      <div data-testid="agent-song-workspace-footer"></div>
    </aside>
    <script>
      setTimeout(() => {
        document.querySelector('[data-agent-message-id="current"]').replaceChildren(
          document.getElementById("completed-current").content.cloneNode(true));
      }, 900);
      function openDetail(title) {
        document.querySelector("aside").hidden = false;
        document.querySelector(".songTitle-test").textContent = title.textContent;
        sessionStorage.setItem("openedSong", title.textContent);
        setTimeout(() => {
          const footer = document.querySelector('[data-testid="agent-song-workspace-footer"]');
          footer.innerHTML = '<button disabled>发布全曲</button>';
          const release = footer.querySelector("button");
          release.onclick = () => location.href = '/console/complete-publish-astra?issuedId=8100';
          setTimeout(() => { release.disabled = false; }, 400);
        }, 250);
      }
    </script>`);
  const { button: release } = await openQishuiAiReleaseEntry(page, candidate =>
    candidate.messageId === "current" && candidate.ordinal === 0 && candidate.title === "发布歌名", () => {});
  await release.evaluate(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;z-index:100;left:" + x + "px;top:" + y + "px;width:" + width +
      "px;height:" + height + "px;background:gray";
    document.body.append(overlay);
    setTimeout(() => overlay.remove(), 3500);
  });
  const target = await openQishuiReleaseFromButton(page, release, "发布歌名", () => {}, () => {}, () => {});
  assert.match(target.url(), /\/console\/complete-publish-astra\?issuedId=8100$/);
  assert.equal(await target.evaluate(() => sessionStorage.getItem("openedSong")), "发布歌名");
  assert.equal(await target.evaluate(() => sessionStorage.getItem("wrongSong")), null);
});

test("汽水等页面和歌曲详情加载稳定后才点击已经可见的发行全曲", { timeout: 12_000 }, async t => {
  const page = await setup(t);
  await page.route("**/slow-detail-cover.png", async route => {
    await new Promise(resolve => setTimeout(resolve, 1400));
    await route.fulfill({ status: 204, body: "" });
  });
  await page.setContent(`<aside data-testid="agent-right-workspace">
    <div data-testid="agent-song-workspace-body"><div class="songTitle-test">发布歌名</div>
      <img src="/slow-detail-cover.png" alt="封面">
      <div id="loading" class="semi-spin-spinning">详情加载中</div>
    </div>
    <div data-testid="agent-song-workspace-footer"><button onclick="openRelease()"><span>发行全曲</span></button></div>
    </aside><script>
      window.addEventListener('load', () => setTimeout(() => {
        document.querySelector('#loading').remove();
        sessionStorage.setItem('detailReadyAt', String(Date.now()));
      }, 1100));
      function openRelease() {
        sessionStorage.setItem('releaseClickedAt', String(Date.now()));
        if (document.readyState !== 'complete' || document.querySelector('#loading'))
          sessionStorage.setItem('earlyReleaseClick', '1');
        location.href = '/console/complete-publish-astra?issuedId=8101';
      }
    </script>`, { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "发行全曲", exact: true });
  assert.equal(await button.isEnabled(), true);
  let readyWhenDispatched;
  const target = await openQishuiReleaseFromButton(page, button, "发布歌名", () => {}, () => {}, () => {}, undefined, {
    beforeClick: async () => {
      readyWhenDispatched = await page.evaluate(() => document.readyState === "complete" && !document.querySelector("#loading"));
    },
  });
  assert.equal(readyWhenDispatched, true);
  const observed = await target.evaluate(() => ({ early: sessionStorage.getItem("earlyReleaseClick"),
    stableMs: Number(sessionStorage.getItem("releaseClickedAt")) - Number(sessionStorage.getItem("detailReadyAt")) }));
  assert.equal(observed.early, null);
  assert.ok(observed.stableMs >= 2_000);
});

test("汽水详情的发行全曲使用已验证的屏幕坐标，避免边框偏移导致点击失败", { timeout: 14_000 }, async t => {
  const page = await setup(t, `<aside data-testid="agent-right-workspace">
    <div data-testid="agent-song-workspace-body"><div class="songTitle-test">发布歌名</div></div>
    <div data-testid="agent-song-workspace-footer">
      <button type="button" style="position:fixed;right:36px;bottom:24px;width:180px;height:44px;border:14px solid transparent"
        onclick="sessionStorage.setItem('releaseTrusted', String(event.isTrusted));
          sessionStorage.setItem('releaseClicks', Number(sessionStorage.getItem('releaseClicks') ?? '0') + 1);
          location.href='/console/complete-publish-astra?issuedId=8105'"><span>发行全曲</span></button>
    </div></aside>`);
  const release = page.getByRole("button", { name: "发行全曲", exact: true });
  await release.evaluate(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    const center = x + width / 2;
    for (const [left, right] of [[x, center - 5], [center + 5, x + width]]) {
      const covering = document.createElement("div");
      covering.style.cssText = `position:fixed;z-index:5;left:${left}px;top:${y}px;width:${right - left}px;height:${height}px`;
      covering.onclick = () => sessionStorage.setItem("wrongReleaseClick", "1");
      document.body.append(covering);
    }
  });
  let checkpoints = 0;
  const target = await openQishuiReleaseFromButton(page, release, "发布歌名", () => {}, () => {}, () => {}, undefined, {
    entryTimeout: 2800, beforeClick: async () => { checkpoints++; },
  });
  assert.match(target.url(), /issuedId=8105$/u);
  assert.equal(checkpoints, 1);
  assert.deepEqual(await target.evaluate(() => [
    sessionStorage.getItem("releaseTrusted"), sessionStorage.getItem("releaseClicks"), sessionStorage.getItem("wrongReleaseClick"),
  ]), ["true", "1", null]);
});

test("汽水发行检查点后遇到弹窗及按钮重绘，只在弹窗关闭后点击一次", { timeout: 13_000 }, async t => {
  const page = await setup(t, `<aside data-testid="agent-right-workspace">
    <div data-testid="agent-song-workspace-body"><div class="songTitle-test">发布歌名</div></div>
    <div data-testid="agent-song-workspace-footer"><button type="button" style="position:fixed;right:20px;bottom:20px"
      onclick="sessionStorage.setItem('releaseClicks', Number(sessionStorage.getItem('releaseClicks') ?? '0') + 1);
        sessionStorage.setItem('releaseTrusted', String(event.isTrusted));
        location.href='/console/complete-publish-astra?issuedId=8106'">发行全曲</button></div></aside>`);
  const release = page.getByRole("button", { name: "发行全曲", exact: true });
  let checkpoints = 0;
  const target = await openQishuiReleaseFromButton(page, release, "发布歌名", () => {}, () => {}, () => {}, undefined, {
    entryTimeout: 5000,
    beforeClick: async () => {
      checkpoints++;
      await release.evaluate(button => {
        const previous = button.getBoundingClientRect();
        const replacement = button.cloneNode(true);
        replacement.style.right = "180px";
        button.replaceWith(replacement);
        const modal = document.createElement("div");
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-modal", "true");
        modal.textContent = "测试弹窗";
        modal.style.cssText = `position:fixed;z-index:10;left:${previous.x}px;top:${previous.y}px;
          width:${previous.width}px;height:${previous.height}px`;
        modal.onclick = () => sessionStorage.setItem("modalClicked", "1");
        document.body.append(modal);
        setTimeout(() => {
          sessionStorage.setItem("modalClosed", "1");
          modal.remove();
        }, 600);
      });
    },
  });
  assert.match(target.url(), /issuedId=8106$/u);
  assert.equal(checkpoints, 1);
  assert.deepEqual(await target.evaluate(() => ["releaseTrusted", "releaseClicks", "modalClosed", "modalClicked"]
    .map(key => sessionStorage.getItem(key))), ["true", "1", "1", null]);
});

test("汽水在对话底部等待同名双候选，并从正确时长的详情重试编辑器按钮", { timeout: 18_000 }, async t => {
  const page = await setup(t, `
    <section class="chatPanel-test">
      <div class="chatContent-test" style="height:200px;overflow:auto">
        <div data-testid="agent-message-list">
          <div style="height:800px"></div>
          <div class="assistantMessageRow-test" data-agent-message-id="current" data-agent-message-ids="current,original">
            <div role="button" aria-label="天天美" class="songCard-test songCompletedCard-test">
              <div class="assetTitle-test" onclick="openFirst()">天天美</div><span class="songDuration-test">3:18</span>
            </div>
            <div role="button" aria-busy="true" aria-label="天天美" class="songCard-test songCompletedCard-test">
              <div class="assetTitle-test" onclick="document.body.dataset.wrong='1'">天天美</div><span class="songDuration-test">3:19</span>
            </div>
          </div>
        </div>
      </div>
    </section>
    <aside data-testid="agent-right-workspace">
      <div data-testid="agent-song-workspace-body"><div class="songTitle-test">天天美</div>
        <div class="sourceMeta-test"><span>03:19 · 2026-12-14 23:59</span></div></div>
      <div data-testid="agent-song-workspace-footer">
        <button onclick="openEditor()"><span>编辑器</span></button>
        <div><button><span>发行全曲</span></button></div>
      </div>
    </aside>
    <script>
      const chat = document.querySelector('.chatContent-test');
      let bottomReached = false;
      chat.addEventListener('scroll', () => {
        if (chat.scrollHeight - chat.clientHeight - chat.scrollTop > 5) {
          document.body.dataset.scrolledUp = '1';
        } else if (!bottomReached) {
          bottomReached = true;
          setTimeout(() => document.querySelector('[aria-busy=true]').removeAttribute('aria-busy'), 1700);
        }
      });
      function openFirst() {
        document.body.dataset.opened = 'first';
        setTimeout(() => document.querySelector('.sourceMeta-test span').textContent = '03:18 · 2026-12-14 23:59', 900);
      }
      function openEditor() {
        document.body.dataset.editor = document.querySelector('.sourceMeta-test span').textContent;
        const track = document.createElement('div');
        track.dataset.testid = 'track-volume-slider';
        track.style.height = '20px';
        document.body.append(track);
      }
    </script>`);
  const release = await openQishuiAiReleaseEntry(page, candidate => candidate.messageId === "original" && candidate.ordinal === 0,
    () => {}, { savedPair: ["天天美", "天天美"], timeout: 5_000 });
  assert.equal(await release.button.innerText(), "发行全曲");
  assert.equal(await page.locator("body").getAttribute("data-opened"), "first");
  assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
  await release.verifyTarget();
  const source = page.locator(".sourceMeta-test span");
  await source.evaluate(element => { element.textContent = "03:19 · 2026-12-14 23:59"; });
  await assert.rejects(release.verifyTarget(), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/);
  await source.evaluate(element => { element.textContent = "03:18 · 2026-12-14 23:59"; });
  await page.getByRole("button", { name: "编辑器" }).evaluate(button => {
    button.disabled = true;
    setTimeout(() => { button.disabled = false; }, 1400);
  });
  const waitStarted = performance.now();
  await openQishuiAiSongEditor(page, { messageId: "current", ordinal: 0, title: "天天美", duration: "3:18" }, () => {}, true, 500);
  assert.ok(performance.now() - waitStarted >= 5000);
  assert.match(await page.locator("body").getAttribute("data-editor"), /^03:18/u);
  assert.equal(await page.locator("body").getAttribute("data-scrolled-up"), null);
});

test("汽水已打开本轮正确版本时保留歌曲详情并打开其发行表单", async t => {
  const page = await setup(t, `<div data-testid="agent-message-list">
    <div data-agent-message-id="current" class="assistantMessageRow-test">
      <div class="songCard-test songCompletedCard-test"><img class="songCover-test" src="/cover-a.png">
        <div class="assetTitle-test" onclick="document.body.dataset.reopened='yes'">发布歌名</div><span class="songDuration-test">3:18</span></div>
      <div class="songCard-test songCompletedCard-test"><img class="songCover-test" src="/cover-b.png">
        <div class="assetTitle-test" onclick="document.body.dataset.reopened='yes'">发布歌名</div><span class="songDuration-test">3:19</span></div>
    </div></div><aside data-testid="agent-right-workspace">
      <button aria-label="收起面板" onclick="document.body.dataset.closed='yes'">关闭</button>
      <div data-testid="agent-song-workspace-body"><section class="summary-test">
        <img src="/cover-a.png" width="40" height="40" alt="发布歌名"><div class="songTitle-test">发布歌名</div>
        <div class="sourceMeta-test">03:18 · 2026-12-14 23:59</div></section></div>
      <div data-testid="agent-song-workspace-footer"><button onclick="location.href='/console/complete-publish-astra?issuedId=8102'">
        <span>发行全曲</span></button></div></aside>`);
  const entry = await openQishuiAiReleaseEntry(page, candidate => candidate.messageId === "current" && candidate.ordinal === 0,
    () => {}, { savedPair: ["发布歌名", "发布歌名"], timeout: 2500 });
  assert.equal(await page.locator("body").getAttribute("data-reopened"), null);
  assert.equal(await page.locator("body").getAttribute("data-closed"), null);
  const detailCover = page.locator(".summary-test img");
  await detailCover.evaluate(image => { image.src = "/cover-b.png"; });
  await assert.rejects(entry.verifyTarget(), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/u);
  await detailCover.evaluate(image => { image.src = "/cover-a.png"; });
  const release = await openQishuiReleaseFromButton(page, entry.button, entry.title, () => {}, () => {}, () => {}, undefined,
    { verifyAiDetail: entry.verifyTarget });
  assert.match(release.url(), /issuedId=8102$/u);
});

test("汽水候选已核对后在同一详情等待五秒重试禁用的发行全曲", { timeout: 18_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="current" class="assistantMessageRow-test">
    <div class="songCard-test songCompletedCard-test"><div class="assetTitle-test">发布歌名</div></div>
    <div class="songCard-test songCompletedCard-test"><div class="assetTitle-test">本轮乙</div></div></div>
    <aside><div data-testid="agent-song-workspace-body"><div class="songTitle-test">发布歌名</div></div>
    <div data-testid="agent-song-workspace-footer"><button disabled onclick="sessionStorage.setItem('trusted', String(event.isTrusted));
      location.href='/console/complete-publish-astra?issuedId=8104'"><span>发行全曲</span></button></div></aside>`);
  const release = await openQishuiAiReleaseEntry(page, candidate => candidate.messageId === "current" && candidate.ordinal === 0,
    () => {}, { savedPair: ["发布歌名", "本轮乙"], timeout: 2500, detailTimeout: 1200 });
  assert.equal(await release.button.isEnabled(), false);
  await release.button.evaluate(button => { setTimeout(() => { button.disabled = false; }, 1400); });
  const started = performance.now();
  let dispatches = 0;
  const target = await openQishuiReleaseFromButton(page, release.button, release.title, () => {}, () => {}, () => {}, undefined, {
    entryTimeout: 700, verifyAiDetail: release.verifyTarget,
    beforeClick: async () => { dispatches++; assert.ok(await release.button.isEnabled()); },
  });
  assert.equal(dispatches, 1);
  assert.ok(performance.now() - started >= 5000);
  assert.match(target.url(), /issuedId=8104$/u);
  assert.equal(await target.evaluate(() => sessionStorage.getItem("trusted")), "true");
});

for (const [scenario, pairs] of [
  ["两个相同的歌曲组合", [["本轮甲", "本轮乙"], ["本轮甲", "本轮乙"]]],
  ["顺序相反的歌曲组合", [["本轮乙", "本轮甲"]]],
  ["没有原回复 ID 的改名组合", [["润色后的甲", "本轮乙"]]],
]) test(`汽水恢复发行时拒绝${scenario}`, async t => {
  const page = await setup(t);
  await page.setContent(pairs.map(([first, second], index) => `
    <div class="assistantMessageRow-test" data-agent-message-id="reopened-${index}">
      <div class="songCard-test songCompletedCard-test"><span class="assetTitle-test" onclick="document.body.dataset.clicked='yes'">${first}</span></div>
      <div class="songCard-test songCompletedCard-test"><span class="assetTitle-test" onclick="document.body.dataset.clicked='yes'">${second}</span></div>
    </div>`).join(""));
  await assert.rejects(openQishuiAiReleaseEntry(page, () => false, () => {},
    { timeout: 850, savedPair: ["本轮甲", "本轮乙"] }), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/);
  assert.equal(await page.locator("body").getAttribute("data-clicked"), null);
});

for (const [scenario, savedDurations, rows, expected] of [
  ["旧检查点按官网首个版本续发", undefined, [["3:23", "3:24"]], "3:23"],
  ["按保存时长找回已换序的原版本", ["3:23", "3:24"], [["3:24", "3:23"]], "3:23"],
  ["同一对话存在多组候选时要求核对", undefined, [["3:23", "3:24"], ["3:25", "3:26"]], undefined],
  ["两个候选时长也相同且无原回复 ID 时要求核对", undefined, [["3:23", "3:23"]], undefined],
]) test(`汽水恢复同名歌曲时${scenario}`, async t => {
  const page = await setup(t);
  await page.route("**/console/complete-publish-astra?issuedId=8103", route =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: '<input maxlength="200" value="好运来好运常在">' }));
  await page.setContent(`<main data-testid="agent-message-list">${rows.map((durations, index) =>
    `<div class="assistantMessageRow-test" data-agent-message-id="reopened-${index}">${durations.map(duration =>
      `<div class="songCard-test songCompletedCard-test"><span class="assetTitle-test" onclick="openSong('${duration}')">好运来好运常在</span>
      <span class="songDuration-test">${duration}</span></div>`).join("")}</div>`).join("")}</main>
    <aside hidden><div data-testid="agent-song-workspace-body"><div class="songTitle-test">好运来好运常在</div>
      <div class="sourceMeta-test"></div></div>
      <div data-testid="agent-song-workspace-footer"><button onclick="location.href='/console/complete-publish-astra?issuedId=8103'">发行全曲</button></div></aside>
    <script>function openSong(duration) {
      document.body.dataset.opened = duration;
      document.querySelector('aside').hidden = false;
      document.querySelector('.sourceMeta-test').textContent = '0' + duration + ' · 2026-12-15 00:23';
    }</script>`);
  const loading = openQishuiAiReleaseEntry(page, candidate => candidate.messageId === "original", () => {},
    { timeout: 1500, savedPair: ["好运来好运常在", "好运来好运常在"], savedDurations });
  if (expected) {
    const entry = await loading;
    await entry.verifyTarget();
  } else {
    await assert.rejects(loading, /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/u);
  }
  assert.equal(await page.locator("body").getAttribute("data-opened"), expected ?? null);
  if (expected) {
    const entry = await loading;
    const target = await openQishuiReleaseFromButton(page, entry.button, entry.title, () => {}, () => {}, () => {}, undefined,
      { verifyAiDetail: entry.verifyTarget });
    assert.match(target.url(), /issuedId=8103$/u);
  }
});

for (const firstTitle of ["本轮甲", "润色后的甲"]) test(`汽水恢复发行滚动加载旧回复，用原 ID 的别名锁定换序后的「${firstTitle}」`,
  { timeout: 12_000 }, async t => {
  const page = await setup(t, `<section data-testid="agent-message-list" style="height:260px;overflow:auto">
    <div style="height:630px"></div><div class="assistantMessageRow-test" data-agent-message-id="decoy">
      <div class="songCard-test songCompletedCard-test"><button class="assetTitle-test" onclick="document.body.dataset.wrong='1'">本轮甲</button></div>
      <div class="songCard-test songCompletedCard-test"><button class="assetTitle-test">另一首</button></div>
    </div></section><aside hidden><div data-testid="agent-song-workspace-body"><div class="songTitle-test"></div></div>
    <div data-testid="agent-song-workspace-footer"><button>发行全曲</button></div></aside>
    <script>
      const list=document.querySelector('section');
      list.scrollTop=list.scrollHeight;
      list.onscroll=()=>{
        if(list.scrollTop>400 || list.querySelector('[data-agent-message-id="hydrated"]')) return;
        list.insertAdjacentHTML('afterbegin', '<div data-agent-message-id="hydrated" data-agent-message-ids="hydrated, original" class="assistantMessageRow-test">' +
          '<div class="songCard-test songCompletedCard-test" aria-label="播放本轮乙"><button class="assetTitle-test" onclick="document.body.dataset.wrong=1">本轮乙</button></div>' +
          '<div class="songCard-test songCompletedCard-test" aria-label="播放本轮甲"><button class="assetTitle-test" onclick="openSong(this)">${firstTitle}</button></div></div>');
      };
      function openSong(button){
        document.querySelector('aside').hidden=false;
        document.querySelector('.songTitle-test').textContent=button.textContent;
        document.body.dataset.opened=button.textContent;
      }
    </script>`);
  const release = await openQishuiAiReleaseEntry(page, candidate =>
    candidate.messageId === "original" && candidate.ordinal === 0 && candidate.title === "本轮甲", () => {},
    { timeout: 4_000, savedPair: ["本轮甲", "本轮乙"] });
  assert.equal(await release.button.isEnabled(), true);
  assert.equal(release.title, firstTitle);
  assert.equal(await page.locator("body").getAttribute("data-opened"), firstTitle);
  assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
});

test("汽水恢复发行认出原回复但两首都无法区分时不点击历史组合", { timeout: 8_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="changed" data-agent-message-ids="original,changed" class="assistantMessageRow-test">
    <div class="songCard-test songCompletedCard-test"><button class="assetTitle-test" onclick="document.body.dataset.click='1'">已改名</button></div>
    <div class="songCard-test songCompletedCard-test"><button class="assetTitle-test">已换曲</button></div>
    </div><div data-agent-message-id="history" class="assistantMessageRow-test">
    <div class="songCard-test songCompletedCard-test"><button class="assetTitle-test" onclick="document.body.dataset.click='1'">本轮甲</button></div>
    <div class="songCard-test songCompletedCard-test"><button class="assetTitle-test">本轮乙</button></div></div>`);
  await assert.rejects(openQishuiAiReleaseEntry(page, candidate =>
    candidate.messageId === "original" && candidate.ordinal === 0 && candidate.title === "本轮甲", () => {},
    { timeout: 850, savedPair: ["本轮甲", "本轮乙"] }), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/);
  assert.equal(await page.locator("body").getAttribute("data-click"), null);
});

test("AI 写歌发送后只接收新回复中的两首完成歌曲", async t => {
  const page = await setup(t);
  let dispatches = 0;
  const baseline = await sendQishuiAiSongPrompt(page, { inspiration: "创作一首睡眠音乐", modelCategory: "auto" },
    () => {}, () => { dispatches++; });
  assert.equal(dispatches, 1);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  await page.evaluate(() => {
    const row = document.createElement("div");
    row.setAttribute("data-agent-message-id", "new");
    row.className = "assistantMessageRow-test";
    row.innerHTML = '<div class="songCard-test songCompletedCard-test" aria-label="新歌甲"></div>' +
      '<div class="songCard-test songCompletedCard-test" aria-label="新歌乙"></div>';
    document.body.append(row);
  });
  assert.deepEqual(await waitForQishuiAiSongPair(page, baseline, () => {}), [
    { messageId: "new", ordinal: 0, title: "新歌甲" },
    { messageId: "new", ordinal: 1, title: "新歌乙" },
  ]);
});

for (const [scenario, retainDraft, newSession] of [
  ["草稿保留", true, false], ["草稿清空", false, false], ["只有新会话地址", true, true],
]) {
  test("AI 写歌缺少发送回执时提前结束并保留待核对（" + scenario + "）",
    { timeout: 10_000 }, async t => {
      const page = await setup(t);
      await page.evaluate(({ retainDraft, newSession }) => {
        history.replaceState(null, "", "/studio/agent");
        const button = document.querySelector('[aria-label="发送"]');
        button.dataset.actionState = "send";
        button.setAttribute("aria-disabled", "false");
        button.onclick = () => {
          document.body.dataset.sends = String(Number(document.body.dataset.sends ?? 0) + 1);
          if (!retainDraft) document.querySelector('[data-testid="agent-composer-editor"]').replaceChildren();
          if (newSession) history.replaceState(null, "", "/studio/agent?session_id=empty-fixture");
        };
      }, { retainDraft, newSession });
      let now = Date.now();
      t.mock.method(Date, "now", () => now);
      let accepted = 0;
      const outcome = generateQishuiAiSongs(page, { inspiration: "【风格描述】\n缓慢古琴与自然声景", modelCategory: "auto" },
        () => {}, () => {}, () => assert.fail("新对话未确认"), undefined, () => { accepted++; });
      const checked = assert.rejects(outcome, { message: retainDraft ? "QISHUI_AI_SEND_DRAFT_RETAINED" : "QISHUI_AI_SEND_RECEIPT_UNKNOWN" });
      await page.locator('body[data-sends="1"]').waitFor();
      await new Promise(resolve => setTimeout(resolve, 650));
      now += 26_000;
      await checked;
      assert.equal(accepted, 0);
      assert.equal(await page.locator("body").getAttribute("data-sends"), "1");
    });
}

test("AI 写歌先确认新对话，再等待本轮两首完成", { timeout: 9_000 }, async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    document.querySelector('[aria-label="发送"]').onclick = () => {
      document.body.dataset.sends = String(Number(document.body.dataset.sends ?? 0) + 1);
      history.replaceState({}, "", "/studio/agent?session_id=receipt-fixture");
      document.querySelector('[data-testid="agent-composer-editor"]').replaceChildren();
    };
  });
  let readReceipt;
  const receipt = new Promise(resolve => { readReceipt = resolve; });
  const urls = [];
  const pending = generateQishuiAiSongs(page, { inspiration: "缓慢古琴", modelCategory: "auto" },
    () => {}, () => {}, url => urls.push(url), undefined, () => readReceipt());
  await receipt;
  assert.deepEqual(urls, ["https://music.douyin.com/studio/agent?session_id=receipt-fixture"]);
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend",
    '<div data-agent-message-id="new" class="assistantMessageRow-test">' +
    '<div class="songCard-test songCompletedCard-test" aria-label="新曲甲"></div>' +
    '<div class="songCard-test songCompletedCard-test" aria-label="新曲乙"></div></div>'));
  assert.deepEqual((await pending).map(song => song.title), ["新曲甲", "新曲乙"]);
  assert.equal(await page.locator("body").getAttribute("data-sends"), "1");
});

test("AI 写歌两首处于生成中时等待同一回复变成可用歌曲", async t => {
  const page = await setup(t, `<div data-agent-message-id="new" class="assistantMessageRow-test">
    <div class="songCard-test" aria-label="生成中甲"></div><div class="songCard-test" aria-label="生成中乙"></div></div>`);
  await page.evaluate(() => setTimeout(() => {
    for (const [index, card] of [...document.querySelectorAll('[data-agent-message-id="new"] .songCard-test')].entries()) {
      card.classList.add("songCompletedCard-test");
      card.setAttribute("aria-label", index ? "完成乙" : "完成甲");
    }
  }, 500));
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["完成甲", "完成乙"]);
});

test("AI 写歌等待回复完成且生成按钮可点击才提交一次", { timeout: 15_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="params" class="assistantMessageRow-test" aria-busy="true">
    <div class="textContent-test"><div class="markdownContent-test">准备歌曲参数。</div></div>
    <h3>歌曲参数</h3><button id="generate">生成歌曲</button>
  </div><div id="cover" style="position:fixed;inset:0;z-index:10"></div>
  <script>
    const row = document.querySelector('[data-agent-message-id="params"]');
    const generate = document.getElementById('generate');
    generate.onclick = () => {
      document.body.dataset.clicks = String(Number(document.body.dataset.clicks || 0) + 1);
      if (row.hasAttribute('aria-busy') || document.getElementById('cover')) document.body.dataset.early = '1';
      document.body.insertAdjacentHTML('beforeend', '<div class="assistantMessageRow-test" data-agent-message-id="songs">' +
        '<div class="songCard-test songCompletedCard-test" aria-label="饭又热了"></div>' +
        '<div class="songCard-test songCompletedCard-test" aria-label="别再牵挂"></div></div>');
    };
    setTimeout(() => row.removeAttribute('aria-busy'), 2000);
    setTimeout(() => document.getElementById('cover').remove(), 7400);
  </script>`);
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {}, { suppliedLyrics: true });
  assert.deepEqual(pair.map(song => song.title), ["饭又热了", "别再牵挂"]);
  assert.equal(await page.locator("body").getAttribute("data-clicks"), "1");
  assert.equal(await page.locator("body").getAttribute("data-early"), null);
});

for (const scenario of ["matched-panel", "stale-panel", "edge-hit"]) test(`AI 确认卡遮挡时只操作已核对的按钮（${scenario}）`, { timeout: 12_000 }, async t => {
  const edge = scenario === "edge-hit";
  const style = "隔离参数，用短句和低密度打击乐反复对白并逐步抬高副歌层次，收束时保留余韵。";
  const page = await setup(t, `<div data-agent-message-id="params" class="assistantMessageRow-test">
    <div class="textContent-test"><div class="markdownContent-test">确认卡已准备好，请确认生成。</div></div>
    <h3>歌曲参数</h3><p>${style}</p><div style="position:relative;width:160px;height:40px">
    <button id="inline" style="width:100%;height:100%">生成歌曲</button>
    <div style="position:absolute;top:0;bottom:0;${edge ? "left:49%;right:49%" : "left:0;right:0"}"></div></div></div>
    <div data-testid="agent-right-workspace" ${scenario === "stale-panel" ? 'data-agent-message-id="old"' : ""}>
    <h3>歌曲参数</h3><textarea>${style}</textarea><button id="side">生成歌曲</button></div>
    <script>
      const record = (id,event) => {
        document.body.dataset[id] = String(Number(document.body.dataset[id] || 0) + 1);
        if (!event.isTrusted) document.body.dataset.untrusted = '1';
        document.body.insertAdjacentHTML('beforeend','<div class="assistantMessageRow-test" data-agent-message-id="results">' +
          '<div class="songCard-test songCompletedCard-test" aria-label="验收甲"></div>' +
          '<div class="songCard-test songCompletedCard-test" aria-label="验收乙"></div></div>');
      };
      inline.onclick = event => record('inline',event);
      side.onclick = event => record('side',event);
    </script>`);
  const realNow = Date.now.bind(Date);
  let offset = 0;
  t.mock.method(Date, "now", () => realNow() + offset);
  const pair = waitForQishuiAiSongPair(page, new Set(["old"]), () => {}, { suppliedLyrics: true });
  // Advance only the application clock, after it has observed the action and tried a click.
  const clock = setTimeout(() => { offset = scenario === "stale-panel" ? 26_000 : 610_000; }, 4800);
  try {
    if (scenario === "stale-panel") {
      await assert.rejects(pair, { message: "QISHUI_AI_REPLY_ACTION_UNAVAILABLE" });
      assert.equal(await page.locator("body").getAttribute("data-side"), null);
      assert.equal(await page.locator("body").getAttribute("data-inline"), null);
    } else {
      assert.deepEqual((await pair).map(card => card.title), ["验收甲", "验收乙"]);
      assert.equal(await page.locator("body").getAttribute(edge ? "data-inline" : "data-side"), "1");
      assert.equal(await page.locator("body").getAttribute(edge ? "data-side" : "data-inline"), null);
      assert.equal(await page.locator("body").getAttribute("data-untrusted"), null);
    }
    assert.equal(await page.locator("body").getAttribute("data-sent"), null);
  } finally { clearTimeout(clock); }
});

test("AI 写歌不在回复流式输出时跟进提问或接收成品", { timeout: 12_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="question" class="assistantMessageRow-test">
    <span class="reasoningToggleText-test">正在思考</span>
    <div class="textContent-test"><div class="markdownContent-test">你希望我先写歌词吗？</div></div></div>
    <script>
      document.querySelector('[aria-label="发送"]').onclick = () => {
        if (document.querySelector('.reasoningToggleText-test').textContent === '正在思考') document.body.dataset.earlySend = '1';
        document.body.dataset.replies = String(Number(document.body.dataset.replies || 0) + 1);
        document.body.insertAdjacentHTML('beforeend', '<button id="stop">停止回复</button>' +
          '<div class="assistantMessageRow-test" data-agent-message-id="songs">' +
          '<div class="songCard-test songCompletedCard-test" aria-label="甲"></div>' +
          '<div class="songCard-test songCompletedCard-test" aria-label="乙"></div></div>');
        setTimeout(() => {
          document.getElementById('stop').remove();
          document.body.dataset.replyComplete = '1';
        }, 1700);
      };
      setTimeout(() => document.querySelector('.reasoningToggleText-test').textContent = '已完成思考', 1900);
    </script>`);
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["甲", "乙"]);
  assert.equal(await page.locator("body").getAttribute("data-early-send"), null);
  assert.equal(await page.locator("body").getAttribute("data-replies"), "1");
  assert.equal(await page.locator("body").getAttribute("data-reply-complete"), "1");
});

test("AI 写歌不把生成回执、单首完成或旧对话歌曲判作本轮成功", async t => {
  const page = await setup(t, `<div data-agent-message-id="current" class="assistantMessageRow-test">
    <div class="textContent-test"><div class="markdownContent-test">已经提交生成。</div></div>
    <div class="songCard-test songCompletedCard-test" aria-label="本轮甲"></div>
    <div class="songCard-test"></div></div>`);
  const outcome = waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  const observed = await Promise.race([outcome.then(() => "completed"), new Promise(resolve => setTimeout(() => resolve("waiting"), 900))]);
  assert.equal(observed, "waiting");
  await page.locator('[data-agent-message-id="current"] .songCard-test').last().evaluate(song => {
    song.classList.add("songCompletedCard-test");
    song.setAttribute("aria-label", "本轮乙");
  });
  const pair = await outcome;
  assert.deepEqual(pair.map(({ messageId, ordinal, title }) => [messageId, ordinal, title]),
    [["current", 0, "本轮甲"], ["current", 1, "本轮乙"]]);
});

test("AI 写歌两张候选标注完成但仍忙碌或时长为零时继续等待", { timeout: 8_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="current" class="assistantMessageRow-test">
    <div class="songCard-test songCompletedCard-test" aria-label="本轮甲" aria-busy="true"><span class="songDuration-test">01:20</span></div>
    <div class="songCard-test songCompletedCard-test" aria-label="本轮乙"><span class="songDuration-test">00:00</span></div></div>`);
  const outcome = waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  const first = await Promise.race([outcome.then(() => "completed"), new Promise(resolve => setTimeout(() => resolve("waiting"), 700))]);
  assert.equal(first, "waiting");
  await page.getByLabel("本轮甲").evaluate(card => card.removeAttribute("aria-busy"));
  await page.getByLabel("本轮乙").locator("span").evaluate(span => { span.textContent = "03:15"; });
  assert.deepEqual((await outcome).map(song => song.title), ["本轮甲", "本轮乙"]);
});

for (const source of ["当前弹窗", "当前助手回复"]) test(`AI 写歌及时报告官网明确拒绝的创作描述（${source}）`, { timeout: 8_000 }, async t => {
  const page = await setup(t);
  await page.evaluate(source => {
    document.querySelector('[aria-label="发送"]').onclick = () => {
      document.body.insertAdjacentHTML("beforeend", source === "当前弹窗"
        ? '<div class="semi-notification-notice-error"><div class="semi-notification-notice-title">歌曲生成失败</div><p>描述暂不支持生成</p></div>'
        : '<div data-agent-message-id="rejected" class="assistantMessageRow-test"><div class="textContent-test">' +
          '<div class="markdownContent-test">本次请求未生成歌曲，当前风格描述不支持生成。</div></div></div>');
    };
  }, source);
  await assert.rejects(generateQishuiAiSongs(page, { inspiration: "测试灵感", modelCategory: "auto" }, () => {}, () => {}),
    { message: "QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED" });
});

test("AI 写歌忽略发送前残留的失败弹窗，仍可拿到本轮两首", { timeout: 8_000 }, async t => {
  const page = await setup(t, '<div class="semi-notification-notice-error"><div class="semi-notification-notice-title">歌曲生成失败</div>' +
    '<p>描述暂不支持生成</p></div>');
  await page.evaluate(() => {
    document.querySelector('[aria-label="发送"]').onclick = () => setTimeout(() => {
      document.body.insertAdjacentHTML("beforeend", '<div data-agent-message-id="pair" class="assistantMessageRow-test">' +
        '<div class="songCard-test songCompletedCard-test" aria-label="甲"></div>' +
        '<div class="songCard-test songCompletedCard-test" aria-label="乙"></div></div>');
    }, 700);
  });
  const pair = await generateQishuiAiSongs(page, { inspiration: "测试灵感", modelCategory: "auto" }, () => {}, () => {});
  assert.deepEqual(pair.map(song => song.title), ["甲", "乙"]);
});

test("AI 写歌发送后官网重新载入对话时丢弃上一页的旧弹窗", { timeout: 8_000 }, async t => {
  const page = await setup(t, '<div class="semi-notification-notice-error"><div class="semi-notification-notice-title">歌曲生成失败</div>' +
    '<p>描述暂不支持生成</p></div>');
  await page.route("**/studio/agent?session_id=full-navigation", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: '<div data-agent-message-id="pair" class="assistantMessageRow-test">' +
      '<div class="songCard-test songCompletedCard-test" aria-label="甲"></div>' +
      '<div class="songCard-test songCompletedCard-test" aria-label="乙"></div></div>',
  }));
  await page.evaluate(() => {
    document.querySelector('[aria-label="发送"]').onclick = () => { location.href = "/studio/agent?session_id=full-navigation"; };
  });
  const pair = await generateQishuiAiSongs(page, { inspiration: "测试灵感", modelCategory: "auto" }, () => {}, () => {});
  assert.deepEqual(pair.map(song => song.title), ["甲", "乙"]);
});

test("AI 写歌官网明确提示额度不足后不再回复或生成", async t => {
  const page = await setup(t, `<div data-agent-message-id="limited" class="assistantMessageRow-test">
    <div class="textContent-test"><div class="markdownContent-test">今天的创作次数已用完，是否需要继续？</div></div>
    <button onclick="document.body.dataset.generated='1'">生成歌曲</button></div>`);
  await assert.rejects(waitForQishuiAiSongPair(page, new Set(["old"]), () => {}, { suppliedLyrics: true }),
    { message: "QISHUI_AI_CONVERSATION_QUOTA_REACHED" });
  assert.equal(await page.locator("body").getAttribute("data-generated"), null);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

for (const afterRetry of [false, true]) test(`AI 写歌失败卡遇到额度限制时停止操作（${afterRetry ? "重试已点" : "尚未重试"}）`, async t => {
  const page = await setup(t, `<div data-agent-message-id="failed" class="assistantMessageRow-test">
    <div class="songCard-test songFailedCard-test"><button class="songFailedButton-test">刷新</button></div></div>`);
  await page.evaluate(afterRetry => {
    const quota = () => document.body.insertAdjacentHTML("beforeend", `<div data-agent-message-id="quota" class="assistantMessageRow-test">
      <div class="textContent-test"><div class="markdownContent-test">今日创作次数已用完。</div></div></div>`);
    document.querySelector(".songFailedButton-test").onclick = () => {
      document.body.dataset.refreshes = "1";
      quota();
    };
    if (!afterRetry) quota();
  }, afterRetry);
  await assert.rejects(waitForQishuiAiSongPair(page, new Set(["old"]), () => {}),
    { message: afterRetry ? "QISHUI_AI_CONVERSATION_QUOTA_AFTER_SUBMISSION" : "QISHUI_AI_CONVERSATION_QUOTA_REACHED" });
  assert.equal(await page.locator("body").getAttribute("data-refreshes"), afterRetry ? "1" : null);
});

test("AI 写歌登录弹窗阻止发送，执行中登录过期后停止点击", async t => {
  const page = await setup(t, `<div role="dialog" id="login"><input placeholder="请输入手机号"></div>
    <div data-agent-message-id="pending" class="assistantMessageRow-test"><button
      onclick="document.body.dataset.generated='1'">生成歌曲</button></div>`);
  let dispatches = 0;
  await assert.rejects(sendQishuiAiSongPrompt(page, { inspiration: "测试风格", modelCategory: "auto" }, () => {}, () => { dispatches++; }),
    { message: "QISHUI_STUDIO_LOGIN_REQUIRED" });
  assert.equal(dispatches, 0);
  await assert.rejects(waitForQishuiAiSongPair(page, new Set(["old"]), () => {}, { suppliedLyrics: true }),
    { message: "QISHUI_AI_CONVERSATION_LOGIN_EXPIRED" });
  assert.equal(await page.locator("body").getAttribute("data-generated"), null);
});

test("AI 写歌切换到另一对话后保留原地址并且不处理新对话", async t => {
  const page = await setup(t);
  await page.evaluate(() => history.replaceState({}, "", "/studio/agent/original-session"));
  const conversations = [];
  const pending = waitForQishuiAiSongPair(page, new Set(["old"]), () => {}, {
    onConversation: url => {
      conversations.push(url);
      void page.evaluate(() => {
        history.replaceState({}, "", "/studio/agent?session_id=other-session");
        document.body.insertAdjacentHTML("beforeend", '<div data-agent-message-id="unrelated" class="assistantMessageRow-test">' +
          '<div class="songCard-test songCompletedCard-test" aria-label="别的歌甲"></div>' +
          '<div class="songCard-test songCompletedCard-test" aria-label="别的歌乙"></div></div>');
      });
    },
  });
  await assert.rejects(pending, { message: "QISHUI_AI_CONVERSATION_CHANGED" });
  assert.deepEqual(conversations, ["https://music.douyin.com/studio/agent/original-session"]);
});

test("AI 写歌等待失败卡重试按钮就绪，并忽略夹在前面的工程卡", async t => {
  const page = await setup(t, `<div data-agent-message-id="failed" class="assistantMessageRow-test">
    <div class="songCard-test projectExportCard-test" aria-label="旧工程"><button class="songFailedButton-test"
      onclick="document.body.dataset.wrong='1'">重试</button></div>
    <div class="songCard-test songFailedCard-test" id="failed-card"></div></div>`);
  await page.evaluate(() => setTimeout(() => {
    const failed = document.querySelector("#failed-card");
    const button = document.createElement("button");
    button.className = "songFailedButton-test";
    button.textContent = "重试";
    button.disabled = true;
    failed.append(button);
    setTimeout(() => { button.disabled = false; }, 600);
    button.onclick = () => {
      document.body.dataset.retried = "1";
      failed.outerHTML = '<div class="songCard-test songCompletedCard-test" aria-label="恢复甲"></div>' +
        '<div class="songCard-test songCompletedCard-test" aria-label="恢复乙"></div>';
    };
  }, 600));
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["恢复甲", "恢复乙"]);
  assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
  assert.equal(await page.locator("body").getAttribute("data-retried"), "1");
});

test("AI 写歌三张混合状态候选有歧义时不上报成功也不重试第三张", async t => {
  const page = await setup(t, `<div data-agent-message-id="ambiguous" class="assistantMessageRow-test">
    <div class="songCard-test songCompletedCard-test" aria-label="本轮甲"></div>
    <div class="songCard-test songCompletedCard-test" aria-label="本轮乙"></div>
    <div class="songCard-test songFailedCard-test"><button class="songFailedButton-test"
      onclick="document.body.dataset.retried='1'">重试</button></div></div>`);
  await assert.rejects(waitForQishuiAiSongPair(page, new Set(["old"]), () => {}),
    { message: "QISHUI_AI_SONG_PAIR_AMBIGUOUS" });
  assert.equal(await page.locator("body").getAttribute("data-retried"), null);
});

test("AI 写歌连续追问只回复四次，第五次保留原对话", { timeout: 10_000 }, async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const question = index => document.body.insertAdjacentHTML("beforeend", `<div data-agent-message-id="question-${index}" class="assistantMessageRow-test">
      <div class="textContent-test"><div class="markdownContent-test">你希望我先写歌词吗？</div></div></div>`);
    question(0);
    document.querySelector('[aria-label="发送"]').onclick = () => {
      const sent = Number(document.body.dataset.sent ?? 0) + 1;
      document.body.dataset.sent = String(sent);
      question(sent);
    };
  });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const clock = setInterval(() => { now += 1200; }, 125);
  t.after(() => clearInterval(clock));
  await assert.rejects(waitForQishuiAiSongPair(page, new Set(["old"]), () => {}),
    { message: "QISHUI_AI_CONVERSATION_CONFIRMATION_EXHAUSTED" });
  assert.equal(await page.locator("body").getAttribute("data-sent"), "4");
});

test("AI 写歌空歌词卡有生成按钮时仍先要求写词", { timeout: 10_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="empty" class="assistantMessageRow-test">
    <div class="lyricsCard-test"><div class="ql-editor">[Verse]</div></div><h3>歌曲参数</h3>
    <button onclick="document.body.dataset.wrong='1'">生成歌曲</button></div>`);
  await page.evaluate(() => {
    document.querySelector('[aria-label="发送"]').onclick = () => {
      document.body.dataset.reply = document.querySelector('[data-testid="agent-composer-editor"]').innerText;
      document.body.insertAdjacentHTML("beforeend", '<div data-agent-message-id="ready" class="assistantMessageRow-test">' +
        '<div class="lyricsCard-test"><div class="ql-editor">[Verse] 这才是歌词</div></div><button>生成歌曲</button></div>');
      document.querySelector('[data-agent-message-id="ready"] button').onclick = () => {
        document.body.insertAdjacentHTML("beforeend", '<div data-agent-message-id="pair" class="assistantMessageRow-test">' +
          '<div class="songCard-test songCompletedCard-test" aria-label="甲"></div>' +
          '<div class="songCard-test songCompletedCard-test" aria-label="乙"></div></div>');
      };
    };
  });
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["甲", "乙"]);
  assert.match(await page.locator("body").getAttribute("data-reply"), /先写一版完整的原创歌词/u);
  assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
});

test("AI 写歌点击后迟迟无回执时保留原结果待核对，禁止重提", { timeout: 8_000 }, async t => {
  const page = await setup(t, `<div data-agent-message-id="params" class="assistantMessageRow-test">
    <h3>歌曲参数</h3><button onclick="document.body.dataset.clicks=String(Number(document.body.dataset.clicks||0)+1)">生成歌曲</button></div>`);
  const realNow = Date.now.bind(Date);
  let offset = 0;
  t.mock.method(Date, "now", () => realNow() + offset);
  const outcome = waitForQishuiAiSongPair(page, new Set(["old"]), () => {}, { suppliedLyrics: true });
  await page.locator('body[data-clicks="1"]').waitFor({ timeout: 4_000 });
  const timedOut = assert.rejects(outcome, { message: "QISHUI_AI_SONG_PAIR_TIMEOUT" });
  offset += 590_000;
  await new Promise(resolve => setTimeout(resolve, 650));
  offset += 11_000;
  await timedOut;
  assert.equal(await page.locator("body").getAttribute("data-clicks"), "1");
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("AI 写歌明确失败时只点击本次回复的刷新按钮并等待结果", async t => {
  const page = await setup(t, `<div data-agent-message-id="new" class="assistantMessageRow-test">
    <div class="songCard-test songFailedCard-test"><button class="songFailedButton-test"
      onclick="window.refreshes=(window.refreshes||0)+1;this.parentElement.outerHTML='<div class=&quot;songCard-test&quot; aria-label=&quot;生成中甲&quot;></div><div class=&quot;songCard-test&quot; aria-label=&quot;生成中乙&quot;></div>';setTimeout(()=>{for(const [i,c] of [...document.querySelectorAll('[data-agent-message-id=new] .songCard-test')].entries()){c.classList.add('songCompletedCard-test');c.setAttribute('aria-label',i?'完成乙':'完成甲')}},500)">刷新</button></div></div>`);
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["完成甲", "完成乙"]);
  assert.equal(await page.evaluate(() => window.refreshes), 1);
});

test("AI 写歌重试的新回复生成中时忽略仍在页面上的旧失败卡", async t => {
  const page = await setup(t, `<div data-agent-message-id="failed" class="assistantMessageRow-test">
    <div class="songCard-test songFailedCard-test"><button class="songFailedButton-test">刷新</button></div></div>`);
  await page.evaluate(() => {
    document.querySelector(".songFailedButton-test").onclick = () => {
      document.body.dataset.refreshes = String(Number(document.body.dataset.refreshes ?? 0) + 1);
      const row = document.createElement("div");
      row.className = "assistantMessageRow-test";
      row.dataset.agentMessageId = "retry";
      row.innerHTML = '<div class="songCard-test songPendingCard-test"></div>' +
        '<div class="songCard-test songPendingCard-test"></div>';
      document.body.append(row);
    };
  });
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let settled = false;
  const outcome = waitForQishuiAiSongPair(page, new Set(["old"]), () => {})
    .then(pair => ({ pair }), error => ({ error })).finally(() => { settled = true; });
  await page.locator('[data-agent-message-id="retry"]').waitFor({ state: "attached" });
  now += 22_000;
  await new Promise(resolve => setTimeout(resolve, 650));
  assert.equal(settled, false);
  assert.equal(await page.locator("body").getAttribute("data-refreshes"), "1");
  await page.locator('[data-agent-message-id="retry"] [class*="songCard-"]').evaluateAll(cards => {
    cards.forEach((card, index) => {
      card.className = "songCard-test songCompletedCard-test";
      card.setAttribute("aria-label", `完成${index + 1}`);
    });
  });
  assert.deepEqual((await outcome).pair, [
    { messageId: "retry", ordinal: 0, title: "完成1" }, { messageId: "retry", ordinal: 1, title: "完成2" },
  ]);
});

test("AI 写歌重试回复迟迟未出现时共用 10 分钟等待且不重复点击旧卡", async t => {
  const page = await setup(t, `<div data-agent-message-id="failed" class="assistantMessageRow-test">
    <div class="songCard-test songFailedCard-test"><button class="songFailedButton-test"
      onclick="document.body.dataset.refreshes=String(Number(document.body.dataset.refreshes||0)+1)">刷新</button></div></div>`);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let settled = false;
  const result = waitForQishuiAiSongPair(page, new Set(["old"]), () => {})
    .then(() => "unexpected-success", error => error.message).finally(() => { settled = true; });
  await page.locator('body[data-refreshes="1"]').waitFor();
  now += 599_000;
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(settled, false);
  now += 1_000;
  assert.equal(await result, "QISHUI_AI_SONG_PAIR_TIMEOUT");
  assert.equal(await page.locator("body").getAttribute("data-refreshes"), "1");
});

test("AI 写歌 3 次重试上限跨新回复累计", async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const addFailure = index => {
      const row = document.createElement("div");
      row.className = "assistantMessageRow-test";
      row.dataset.agentMessageId = `failed-${index}`;
      row.innerHTML = '<div class="songCard-test songFailedCard-test"><button class="songFailedButton-test">刷新</button></div>';
      row.querySelector("button").onclick = () => {
        document.body.dataset.refreshes = String(Number(document.body.dataset.refreshes ?? 0) + 1);
        addFailure(index + 1);
      };
      document.body.append(row);
    };
    addFailure(0);
  });
  await assert.rejects(waitForQishuiAiSongPair(page, new Set(["old"]), () => {}),
    { message: "QISHUI_AI_SONG_REFRESH_EXHAUSTED" });
  assert.equal(await page.locator("body").getAttribute("data-refreshes"), "3");
});

for (const covered of [false, true]) test(`AI 歌词右栏只点击本轮可命中的创作按钮（${covered ? "全遮挡" : "中心遮挡"}）`, { timeout: 25_000 }, async t => {
  const page = await setup(t, `<div class="assistantMessageRow-test" data-agent-message-id="lyric">
    <div class="assetCard-test lyricsCard-test"><div class="assetTitle-test">本轮词卡</div>
    <div class="ql-editor">[Verse] 本次歌词</div></div></div>
    <aside data-testid="agent-right-workspace" class="rightWorkspace-test" aria-hidden="false">
      <div class="lyricsTitle-test">本轮词卡</div>
      <div class="footer-test"><div class="generateAction-test" style="position:relative;width:240px;height:56px">
        <button type="button" class="generateButton-test" style="width:100%;height:100%">去创作歌曲</button>
        <div data-cover style="position:absolute;top:0;bottom:0;${covered ? "left:0;right:0" : "left:46%;right:46%"}"></div>
      </div></div>
    </aside>`);
  await page.evaluate(() => {
    document.querySelector("[data-cover]").onclick = () => document.body.dataset.wrong = "yes";
    document.querySelector(".generateButton-test").onclick = event => {
      if (!event.isTrusted) throw Error("untrusted");
      document.body.dataset.builds = String(Number(document.body.dataset.builds ?? 0) + 1);
      document.body.insertAdjacentHTML("beforeend", '<div class="assistantMessageRow-test" data-agent-message-id="pair">' +
        '<div class="songCard-test songCompletedCard-test" aria-label="离线甲"></div>' +
        '<div class="songCard-test songCompletedCard-test" aria-label="离线乙"></div></div>');
    };
  });
  const now = Date.now.bind(Date);
  let offset = 0;
  t.mock.method(Date, "now", () => now() + offset);
  const guard = setTimeout(() => { offset = 26_000; }, 5200);
  try {
    const work = waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
    if (covered) await assert.rejects(work, { message: "QISHUI_AI_REPLY_ACTION_UNAVAILABLE" });
    else assert.deepEqual((await work).map(card => card.title), ["离线甲", "离线乙"]);
    assert.equal(await page.locator("body").getAttribute("data-builds"), covered ? null : "1");
    assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
    assert.equal(await page.locator("body").getAttribute("data-sent"), null);
  } finally {
    clearTimeout(guard);
  }
});

for (const scenario of ["footer", "delayed-editor", "same-title", "changed-during-trial", "source-mismatch", "loading-body"]) {
  test(`AI 写歌只从本次歌词编辑面板进入创作（${scenario}）`, { timeout: 15_000 }, async t => {
    const page = await setup(t, `
      <div data-agent-message-id="draft" data-agent-message-ids="draft,asset" class="messageRow-test assistantMessageRow-test">
        <div class="textContent-test"><div class="markdownContent-test">歌词已完成，可以进入歌曲确认。</div></div>
        <div class="assetCard-test lyricsCard-test">
          <div class="lyricsHeader-test"><div class="assetTitle-test">样例</div>
            <button aria-label="更多操作" onclick="window.more=true">…</button></div>
          <div class="lyricsBody-test"><div class="ql-editor" aria-label="编辑歌词" contenteditable="true">
            <p>[Verse]</p><p>测试正文甲</p><p>测试正文乙</p>
          </div></div>
        </div>
      </div>
      <button onclick="window.unrelated=true">去创作歌曲</button>
      <aside data-testid="agent-right-workspace" aria-hidden="false">
        <div class="workspace-new"><div class="headerTitle-new">歌词编辑</div>
          <div class="lyricsTitle-new">样例</div>
          <section class="editorSection-new"><div class="editorBox-new ql-container">
            <div class="ql-editor" contenteditable="true"><div>[Verse]</div><div>测试正文甲</div><p>测试正文乙</p></div>
          </div></section>
          <div class="footer-new"><div class="generateAction-new">
            <button type="button" class="generateButton-new">去创作歌曲</button>
          </div></div>
        </div>
      </aside>`);
    await page.evaluate(scenario => {
      const panel = document.querySelector('aside[aria-hidden="false"]');
      const button = panel.querySelector("button");
      const editor = panel.querySelector(".ql-editor");
      window.actions = [];
      const render = () => {
        editor.innerHTML = "<div>[Verse]</div><div>测试正文甲</div><p>测试正文乙</p>";
        panel.dataset.agentMessageId = "asset";
        button.disabled = false;
        window.ready = true;
      };
      if (scenario === "footer") {
        panel.insertAdjacentHTML("beforebegin", '<aside data-testid="agent-right-workspace" aria-hidden="true">' +
          '<div class="lyricsTitle-old">样例</div><button onclick="window.unrelated=true">去创作歌曲</button></aside>');
        panel.querySelector(".lyricsTitle-new").remove();
        window.ready = true;
      } else if (scenario === "changed-during-trial") {
        button.addEventListener("pointerover", () => {
          editor.innerHTML = "<p>已换到其他版本</p>";
          setTimeout(render, 850);
        }, { once: true });
      } else {
        if (scenario === "same-title") editor.innerHTML = "<p>[Verse]</p><p>另一版正文</p>";
        if (scenario === "source-mismatch") panel.dataset.agentMessageId = "historical";
        if (scenario === "delayed-editor") {
          panel.removeAttribute("data-testid");
          panel.className = "rightWorkspace-new";
          button.textContent = "创作歌曲";
          button.disabled = true;
        }
        if (scenario === "loading-body") {
          editor.remove();
          setTimeout(() => panel.querySelector(".ql-container").append(editor), 2600);
        }
        setTimeout(render, 2600);
      }
      button.onclick = () => {
        window.actions.push(window.ready ? "current" : "stale");
        document.body.insertAdjacentHTML("beforeend", '<div data-agent-message-id="params" class="assistantMessageRow-test">' +
          '<button>生成歌曲</button></div>');
        document.querySelector('[data-agent-message-id="params"] button').onclick = () => {
          window.actions.push("confirm");
          document.body.insertAdjacentHTML("beforeend", '<div data-agent-message-id="songs" class="assistantMessageRow-test">' +
            '<div class="songCard-test songCompletedCard-test" aria-label="歌甲"></div>' +
            '<div class="songCard-test songCompletedCard-test" aria-label="歌乙"></div></div>');
        };
      };
    }, scenario);
    const deadline = Date.now() + 10_000;
    const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {
      if (Date.now() >= deadline) throw Error("本轮歌词未进入创作");
    });
    assert.deepEqual(pair.map(song => song.title), ["歌甲", "歌乙"]);
    assert.deepEqual(await page.evaluate(() => window.actions), ["current", "confirm"]);
    assert.equal(await page.evaluate(() => Boolean(window.more || window.unrelated || document.body.dataset.sent)), false);
  });
}

test("AI 写歌先收到歌词及确认时沿同一对话继续，不重复发送灵感", async t => {
  const page = await setup(t, `<div data-agent-message-id="lyric" class="assistantMessageRow-test">
    <div class="lyricsCard-test"><div class="ql-editor">[Verse]\n这是本次歌词</div>
    <button aria-label="更多操作">...</button></div></div>`);
  await page.evaluate(() => {
    document.querySelector('.lyricsCard-test button').onclick = () => {
      const menu = document.createElement("button");
      menu.textContent = "去创作歌曲";
      menu.onclick = () => {
        menu.remove();
        const confirmation = document.createElement("div");
        confirmation.className = "assistantMessageRow-test";
        confirmation.dataset.agentMessageId = "confirm";
        confirmation.innerHTML = '<button>生成歌曲</button>';
        confirmation.querySelector("button").onclick = () => {
          const songs = document.createElement("div");
          songs.className = "assistantMessageRow-test";
          songs.dataset.agentMessageId = "songs";
          songs.innerHTML = '<div class="songCard-test songCompletedCard-test" aria-label="歌甲"></div>' +
            '<div class="songCard-test songCompletedCard-test" aria-label="歌乙"></div>';
          document.body.append(songs);
        };
        document.body.append(confirmation);
      };
      document.body.append(menu);
    };
  });
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["歌甲", "歌乙"]);
  assert.equal(await readQishuiAiSongLyrics(page, pair[0]), "[Verse] 这是本次歌词");
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

for (const scenario of ["style-only", "natural-question", "lyrics-button", "empty-parameters", "supplied-lyrics", "text-confirmation", "instrumental",
  "post-click-question", "auto-generation-acknowledgment", "lyrics-in-progress"]) {
  test(`AI 写歌按当前页面继续对话和操作（${scenario}）`, { timeout: 18_000 }, async t => {
    const page = await setup(t, `<div data-testid="agent-message-list"></div>
      <aside data-testid="agent-right-workspace" aria-hidden="false"></aside>
      <div data-agent-message-id="historical" class="assistantMessageRow-test"><button
        onclick="window.oldGeneration=true">生成歌曲</button></div>`);
    const suppliedLyrics = ["supplied-lyrics", "text-confirmation", "post-click-question", "auto-generation-acknowledgment"].includes(scenario);
    const instrumental = scenario === "instrumental";
    await page.evaluate(scenario => {
      window.followups = [];
      window.lyricActions = 0;
      window.generationActions = 0;
      window.confirmationClicks = 0;
      const workspace = document.querySelector('[data-testid="agent-right-workspace"]');
      const list = document.querySelector('[data-testid="agent-message-list"]');
      const response = (id, text, controls = "") => {
        const message = document.createElement("div");
        message.className = "assistantMessageRow-test";
        message.dataset.agentMessageId = id;
        message.innerHTML = '<div class="textContent-test"><div class="markdownContent-test"><p>' + text + '</p></div></div>' + controls;
        list.append(message);
        return message;
      };
      const generate = () => {
        window.generationActions++;
        response("working", "已经提交生成，稍后可试听。", '<div class="songCard-test"></div><div class="songCard-test"></div>');
        setTimeout(() => {
          list.querySelectorAll('[data-agent-message-id="working"] .songCard-test').forEach((node, i) => {
            node.classList.add("songCompletedCard-test");
            node.setAttribute("aria-label", i ? "测试乙" : "测试甲");
          });
        }, 600);
      };
      const parameters = () => {
        const row = response(`params-${list.children.length}`, "确认卡已经生成。", (scenario === "supplied-lyrics" ? "" : '<span>歌曲参数</span>') +
          (scenario === "lyrics-button" ? '<button>生成歌曲</button>' : ""));
        workspace.innerHTML = '<h3>歌曲参数</h3><button aria-label="开始制作"><span>生成歌曲</span></button>';
        workspace.querySelector("button").onclick = () => {
          window.confirmationClicks++;
          if (scenario === "post-click-question") {
            response("after-click", "开始生成前还需要你确认一下，是否沿用当前歌词和风格？",
              '<button onclick="window.confirmationClicks++">生成歌曲</button>');
          } else generate();
        };
        if (row.querySelector("button")) row.querySelector("button").onclick = generate;
      };
      const writeLyrics = () => {
        window.lyricActions++;
        response("lyrics", "歌词已经写好了，可以直接进入生歌确认。",
          '<div class="lyricsCard-test"><span class="assetTitle-test">晨光</span><div class="ql-editor">[verse] 晨光照过山岗</div></div>');
        workspace.innerHTML = '<div class="headerTitle-test">歌词编辑</div><div class="lyricsTitle-test">晨光</div>' +
          '<div class="footer-test"><button>去创作歌曲</button></div>';
        workspace.querySelector("button").onclick = parameters;
      };
      document.querySelector('[aria-label="发送"]').onclick = () => {
        const prompt = document.querySelector('[data-testid="agent-composer-editor"]').innerText;
        if (!window.initialPrompt) {
          window.initialPrompt = prompt;
          beginConversation();
          return;
        }
        window.followups.push(prompt);
        if (["style-only", "natural-question", "empty-parameters"].includes(scenario)) writeLyrics();
        else if (["instrumental", "post-click-question"].includes(scenario)) generate();
        else parameters();
      };
      function beginConversation() {
        if (scenario === "style-only") response("question", "你想让我先写歌词，还是你自己提供歌词？");
        else if (scenario === "natural-question") response("question", "我可以先按这些要求写一版歌词。这样安排合适吗？");
        else if (scenario === "lyrics-button") {
          response("ask", "请先生成歌词。", '<button>生成歌词</button>').querySelector("button").onclick = writeLyrics;
        } else if (scenario === "lyrics-in-progress") {
          response("writing", "已经开始生成歌词，正在为你制作歌词。");
          setTimeout(writeLyrics, 650);
        } else if (["supplied-lyrics", "empty-parameters", "post-click-question"].includes(scenario)) parameters();
        else if (scenario === "text-confirmation") {
          response("approve", "你可以确认用这版歌词，告诉我开始生成。");
        } else if (scenario === "auto-generation-acknowledgment") {
          response("acknowledged", "这就按确认的参数开始生成。");
          setTimeout(() => response("late-status", "确认后可以生成歌曲。"), 700);
          setTimeout(generate, 2_500);
        } else response("pure", "确认后告诉我开始生成纯音乐。");
      }
    }, scenario);
    let dispatched = 0;
    const result = await generateQishuiAiSongs(page, { writingMode: "ai", songType: instrumental ? "instrumental" : "vocal", aiSong: {
      modelCategory: "auto", inspiration: suppliedLyrics ? "民谣\n\n【歌词】\n风来过山间" : "草原民谣，描述清晨",
    } }, () => {}, () => { dispatched++; });
    assert.deepEqual(result.map(song => song.title), ["测试甲", "测试乙"]);
    assert.equal(dispatched, 1);
    const observed = await page.evaluate(() => ({ prompt: window.initialPrompt, replies: window.followups, lyrics: window.lyricActions,
      generated: window.generationActions, historical: window.oldGeneration, confirmationClicks: window.confirmationClicks }));
    assert.match(observed.prompt, instrumental ? /^请创作纯音乐/u : /没有歌词请先生成完整歌词/u);
    assert.equal(observed.generated, 1);
    assert.equal(observed.historical, undefined);
    if (["style-only", "natural-question", "empty-parameters"].includes(scenario)) assert.match(observed.replies[0], /先写一版完整的原创歌词/u);
    if (scenario === "text-confirmation") assert.match(observed.replies[0], /沿用现在这版完整歌词/u);
    if (scenario === "post-click-question") {
      assert.match(observed.replies[0], /沿用现在这版完整歌词/u);
      assert.equal(observed.confirmationClicks, 1);
    }
    if (instrumental) assert.match(observed.replies[0], /不添加歌词或人声/u);
    assert.equal(observed.lyrics, ["style-only", "natural-question", "lyrics-button", "empty-parameters", "lyrics-in-progress"].includes(scenario) ? 1 : 0);
    assert.equal(observed.replies.length, ["style-only", "natural-question", "empty-parameters", "text-confirmation", "instrumental", "post-click-question"].includes(scenario) ? 1 : 0);
  });
}

test("AI 写歌目录素材只选择允许类型，并在未识别上传入口时拒绝发送", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-ai-material-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, "ignore.txt"), "not media");
  await fs.writeFile(path.join(directory, "sample.png"), "fixture");
  const materials = { referenceImages: [directory], characters: [], scenes: [] };
  const resolved = await resolveQishuiAiMaterials(materials);
  assert.equal(resolved.referenceImages[0], path.join(directory, "sample.png"));
  const page = await setup(t, '<button aria-label="更多上传能力">+</button>');
  let dispatches = 0;
  await assert.rejects(() => sendQishuiAiSongPrompt(page,
    { inspiration: "创作歌曲", modelCategory: "auto", materials }, () => {}, () => { dispatches++; }),
  /QISHUI_AI_REFERENCE_UPLOAD_UNVERIFIED/);
  assert.equal(dispatches, 0);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("AI 写歌参考图等待素材在输入区可见后才允许发送", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-ai-reference-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "reference.png");
  await fs.writeFile(file, "fixture image");
  const page = await setup(t, `<div class="agentComposer-test">输入区
    <div data-material-picker-toolbar="true">
      <input type="file" aria-label="选择上传图片" multiple hidden></div></div>`);
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="选择上传图片"]');
    input.onchange = () => {
      setTimeout(() => {
        const name = document.createElement("span");
        name.textContent = input.files[0].name;
        document.querySelector(".agentComposer-test").append(name);
      }, 300);
    };
  });
  await configureQishuiAiSongMaterials(page,
    { referenceImages: [file], characters: [], scenes: [] }, () => {});
  assert.equal(await page.locator(".agentComposer-test span").textContent(), "reference.png");
});

test("AI 写歌已有音频及角色素材按名称选择并配置音频范围", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-ai-material-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const audio = path.join(directory, "reference.mp3");
  const character = path.join(directory, "actor.png");
  await fs.writeFile(audio, "audio");
  await fs.writeFile(character, "image");
  const page = await setup(t, '<button aria-label="从素材库添加" aria-expanded="false">素材</button>');
  await page.evaluate(() => {
    document.querySelector('[aria-label="从素材库添加"]').onclick = event => {
      event.currentTarget.setAttribute("aria-expanded", "true");
      const picker = document.createElement("div");
      picker.setAttribute("role", "dialog");
      picker.innerHTML = `<div role="tab">音频</div><div role="tab">角色</div>
        <div role="tab">场景</div><div role="tab">风格</div>
        <div class="audio-entry"><span>reference.mp3</span> <button>选择片段</button></div>
        <div class="character-entry">角色甲</div>`;
      picker.querySelector('.audio-entry button').onclick = () => {
        const range = document.createElement("div");
        range.setAttribute("role", "dialog");
        range.innerHTML = '<div>高光片段1</div><div>高光片段2</div><button>确认</button>';
        range.querySelectorAll("div")[1].onclick = () => { document.body.dataset.range = "highlight2"; };
        range.querySelector("button").onclick = () => { range.remove(); };
        document.body.append(range);
      };
      picker.querySelector('.character-entry').onclick = () => { document.body.dataset.character = "selected"; };
      document.body.append(picker);
    };
  });
  await configureQishuiAiSongMaterials(page, { referenceImages: [], audio: { path: audio, range: "highlight2" },
    characters: [{ path: character, name: "角色甲" }], scenes: [] }, () => {});
  assert.equal(await page.locator("body").getAttribute("data-range"), "highlight2");
  assert.equal(await page.locator("body").getAttribute("data-character"), "selected");
});

async function aiModelFixture(t, { initiallyAuto = true, emptyMusic = false, refuseAuto = false, legacy = false,
  ignoreFirstSelection = false, initiallyOpen = false, genericOptions = false } = {}) {
  const page = await setup(t, `<button aria-label="选择模型" id="outside-model">另一个模型入口</button>
    <div data-composer-left-actions="true">
      <span ${legacy ? "" : 'aria-controls="model-panel-test"'} aria-haspopup="dialog" aria-expanded="false">
        <button aria-label="选择模型" aria-describedby="model-tooltip-test" aria-expanded="false">模型</button></span>
    </div><div id="model-panel-test" ${legacy ? 'role="dialog"' : ""} hidden></div>`);
  await page.evaluate(options => {
    const state = document.body.dataset;
    const panel = document.querySelector("#model-panel-test");
    const trigger = document.querySelector('[data-composer-left-actions] button');
    document.querySelector("#outside-model").onclick = () => { state.wrongModelEntry = "1"; };
    let automatic = options.initiallyAuto;
    let category = "视频";
    let selected = "";
    let selections = 0;
    const expanded = value => {
      trigger.setAttribute("aria-expanded", String(value));
      trigger.parentElement.setAttribute("aria-expanded", String(value));
      panel.hidden = !value;
    };
    const render = () => {
      state.automatic = String(automatic);
      panel.innerHTML = `<div>模型选择</div><button role="switch" aria-checked="${automatic}">自动</button>`;
      panel.querySelector('[role="switch"]').onclick = () => {
        if (options.refuseAuto && !automatic) return;
        setTimeout(() => { automatic = !automatic; render(); }, 250);
      };
      if (automatic) return;
      for (const name of ["音乐", "视频"]) {
        const tab = document.createElement("button");
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(category === name));
        tab.textContent = name;
        tab.onclick = () => setTimeout(() => { category = name; render(); }, 250);
        panel.append(tab);
      }
      const names = category === "音乐" ? (options.emptyMusic ? ["MiniMax v2.6"] : ["MiniMax v2.6", "Sway v5.5"]) : ["Seedance 2.5"];
      for (const name of names) {
        const item = document.createElement(options.genericOptions ? "div" : "button");
        if (!options.genericOptions) {
          item.setAttribute("role", "option");
          item.setAttribute("aria-selected", String(selected === name));
        }
        item.innerHTML = `<span>${name}</span><span>限时畅用</span><small>模型说明</small>`;
        if (options.genericOptions && (selected || "MiniMax v2.6") === name) {
          item.insertAdjacentHTML("beforeend", '<span aria-label="tick">✓</span>');
        }
        item.onclick = () => {
          if (++selections === 1 && options.ignoreFirstSelection) return;
          selected = name;
          state.model = name;
          expanded(false);
        };
        panel.append(item);
      }
    };
    trigger.onclick = () => {
      if (panel.hidden) render();
      expanded(panel.hidden);
    };
    if (options.initiallyOpen) { render(); expanded(true); }
  }, { initiallyAuto, emptyMusic, refuseAuto, ignoreFirstSelection, initiallyOpen, genericOptions });
  return page;
}

async function fixedMusicPanel(t, music = "自动") {
  const page = await setup(t, `
    <div data-composer-left-actions="true">
      <button aria-label="选择模型" aria-haspopup="dialog" aria-expanded="true"
        onclick="const dialog = document.querySelector('[role=dialog]'); dialog.hidden = !dialog.hidden; this.setAttribute('aria-expanded',String(!dialog.hidden))">模型</button>
    </div>
    <div role="dialog" data-composer-panel="true" aria-label="模型选择">
      <div data-model-actions="true">
        <div>模型选择</div>
        <div><span aria-hidden="true"></span><span>音乐</span><span>${music}</span></div>
        <button aria-haspopup="menu" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true'); document.querySelector('[role=menu]').hidden=false">
          <span>视频</span><span id="video-name">Seedance 2.0 Mini</span>
        </button>
      </div>
    </div>
    <div role="menu" hidden><button role="menuitem" onclick="document.querySelector('#video-name').textContent=this.textContent;this.parentElement.hidden=true">Seedance 2.0 Pro</button></div>`);
  return page;
}

test("AI 写歌识别只读音乐自动，指定音乐型号兜底且只发送一次", async t => {
  const page = await fixedMusicPanel(t);
  assert.equal(await selectQishuiAiSongModel(page, { modelCategory: "auto" }, () => {}), "auto");
  const events = [];
  await sendQishuiAiSongPrompt(page, { inspiration: "测试", modelCategory: "music", model: "Sway v5.5" },
    () => {}, () => events.push("dispatch"), () => events.push("fallback"));
  assert.deepEqual(events, ["fallback", "dispatch"]);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.locator("[aria-haspopup=menu]").getAttribute("aria-expanded"), "false");
});

test("AI 写歌新版视频下拉按型号选择并读回", async t => {
  const page = await fixedMusicPanel(t);
  assert.equal(await selectQishuiAiSongModel(page, { modelCategory: "video", model: "Seedance 2.0 Pro" },
    () => {}), "selected");
  assert.equal(await page.locator("#video-name").textContent(), "Seedance 2.0 Pro");
});

test("AI 写歌视频自动不能替代音乐自动", async t => {
  const page = await fixedMusicPanel(t, "未知");
  await page.locator("#video-name").evaluate(node => { node.textContent = "自动"; });
  await assert.rejects(selectQishuiAiSongModel(page, { modelCategory: "auto" }, () => {}),
    /QISHUI_AI_MODEL_AUTO_CONTROL_UNAVAILABLE/u);
});

test("AI 写歌从已展开的新模型面板选择精确型号并读回", async t => {
  const page = await aiModelFixture(t, { initiallyOpen: true, genericOptions: true });
  assert.equal(await selectQishuiAiSongModel(page,
    { inspiration: "创作歌曲", modelCategory: "music", model: "Sway v5.5" }, () => {}), "selected");
  assert.equal(await page.locator("body").getAttribute("data-model"), "Sway v5.5");
  assert.equal(await page.locator("body").getAttribute("data-automatic"), "false");
  assert.equal(await page.locator("body").getAttribute("data-wrong-model-entry"), null);
  assert.equal(await page.locator("#model-panel-test").isVisible(), false);
});

test("AI 写歌旧视频模型配置匹配官网 Seedance 2.5", async t => {
  const page = await aiModelFixture(t, { legacy: true });
  assert.equal(await selectQishuiAiSongModel(page,
    { inspiration: "创作歌曲", modelCategory: "video", model: "modelName-aATc2D" }, () => {}), "selected");
  assert.equal(await page.locator("body").getAttribute("data-model"), "Seedance 2.5");
});

test("AI 写歌主动恢复自动模式，覆盖上次保留的手动模型状态", async t => {
  const page = await aiModelFixture(t, { initiallyAuto: false });
  assert.equal(await selectQishuiAiSongModel(page,
    { inspiration: "创作歌曲", modelCategory: "auto" }, () => {}), "auto");
  assert.equal(await page.locator("body").getAttribute("data-automatic"), "true");
});

test("AI 写歌模型点击未生效时重试指定型号", async t => {
  const page = await aiModelFixture(t, { ignoreFirstSelection: true });
  assert.equal(await selectQishuiAiSongModel(page,
    { inspiration: "创作歌曲", modelCategory: "music", model: "Sway v5.5" }, () => {}), "selected");
  assert.equal(await page.locator("body").getAttribute("data-model"), "Sway v5.5");
});

test("AI 写歌缺少指定音乐模型时确认自动兜底后仅发送一次", async t => {
  const page = await aiModelFixture(t, { emptyMusic: true });
  const events = [];
  await sendQishuiAiSongPrompt(page, { inspiration: "创作歌曲", modelCategory: "music", model: "Sway v5.5" },
    () => {}, async () => {
      assert.equal(await page.locator("body").getAttribute("data-automatic"), "true");
      assert.equal(await page.locator("body").getAttribute("data-sent"), null);
      events.push("dispatch");
    }, () => events.push("fallback"));
  assert.deepEqual(events, ["fallback", "dispatch"]);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
});

test("AI 写歌无法确认自动兜底时保留草稿且不发送", async t => {
  const page = await aiModelFixture(t, { emptyMusic: true, refuseAuto: true });
  let dispatches = 0;
  await assert.rejects(sendQishuiAiSongPrompt(page, { inspiration: "创作歌曲", modelCategory: "music", model: "Sway v5.5" },
    () => {}, () => { dispatches++; }), /QISHUI_AI_MODEL_AUTO_CONTROL_UNAVAILABLE/u);
  assert.equal(dispatches, 0);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("AI 写歌没有同名角色时上传并创建带描述素材", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-ai-role-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "role.png");
  await fs.writeFile(file, "image");
  const page = await setup(t, '<button aria-label="从素材库添加" aria-expanded="false">素材</button>');
  await page.evaluate(() => {
    document.querySelector('[aria-label="从素材库添加"]').onclick = event => {
      event.currentTarget.setAttribute("aria-expanded", "true");
      const picker = document.createElement("div");
      picker.setAttribute("role", "dialog");
      picker.innerHTML = '<div role="tab">音频</div><div role="tab">角色</div>' +
        '<div role="tab">场景</div><div role="tab">风格</div><button>创建素材</button>';
      picker.querySelector("button").onclick = () => {
        const creation = document.createElement("div");
        creation.setAttribute("role", "dialog");
        creation.innerHTML = '<span>创建素材</span><button>上传</button>' +
          '<input aria-label="角色"><textarea aria-label="描述"></textarea><button>创建</button>' +
          '<input type="file" hidden>';
        creation.querySelector("button").onclick = () => creation.querySelector('[type="file"]').click();
        creation.querySelectorAll("button")[1].onclick = () => {
          document.body.dataset.roleName = creation.querySelector('[aria-label="角色"]').value;
          document.body.dataset.roleDescription = creation.querySelector('[aria-label="描述"]').value;
          creation.remove();
          const item = document.createElement("span");
          item.textContent = document.body.dataset.roleName;
          item.onclick = () => { document.body.dataset.roleSelected = "yes"; };
          picker.append(item);
        };
        document.body.append(creation);
      };
      document.body.append(picker);
    };
  });
  await configureQishuiAiSongMaterials(page, { referenceImages: [],
    characters: [{ path: file, name: "角色甲", description: "安静的歌者" }], scenes: [] }, () => {});
  assert.equal(await page.locator("body").getAttribute("data-role-name"), "角色甲");
  assert.equal(await page.locator("body").getAttribute("data-role-description"), "安静的歌者");
  assert.equal(await page.locator("body").getAttribute("data-role-selected"), "yes");
});

test("AI 写歌按回复与位置打开指定歌曲，处理保存并打开，再分离双轨", async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const row = document.createElement("div");
    row.className = "assistantMessageRow-test";
    row.dataset.agentMessageId = "fresh";
    row.innerHTML = `<div class="songCard-test songCompletedCard-test" aria-label="同名歌">
      <button aria-label="更多操作">更多</button></div>
      <div class="songCard-test songCompletedCard-test" aria-label="同名歌">
      <button aria-label="更多操作">更多</button></div>`;
    document.body.append(row);
    [...row.querySelectorAll("button")].forEach((button, index) => button.onclick = () => {
      document.body.dataset.selected = String(index);
      const menu = document.createElement("div");
      menu.innerHTML = '<div role="menuitem">编辑器</div>';
      menu.querySelector('[role="menuitem"]').onclick = () => {
        menu.remove();
        const confirmation = document.createElement("button");
        confirmation.textContent = "保存并打开";
        confirmation.onclick = () => {
          confirmation.remove();
          const slider = document.createElement("div");
          slider.dataset.testid = "track-volume-slider";
          slider.style.cssText = "width:100px;height:12px";
          slider.onclick = () => { document.body.dataset.trackSelected = "true"; };
          document.body.append(slider);
          const canvas = document.createElement("canvas");
          canvas.width = 100;
          canvas.height = 100;
          canvas.oncontextmenu = event => {
            event.preventDefault();
            const split = document.createElement("div");
            split.setAttribute("role", "menuitem");
            split.textContent = "音轨分离 ✦ AI";
            split.onmouseover = () => {
              const two = document.createElement("div");
              two.setAttribute("role", "menuitem");
              two.textContent = "2轨 (人声 + 伴奏)";
              two.onclick = () => {
                for (let i = 0; i < 2; i++) {
                  const stem = document.createElement("div");
                  stem.dataset.testid = "track-volume-slider";
                  stem.style.cssText = "width:100px;height:12px";
                  document.body.append(stem);
                }
                window.renderSplitAudio();
                split.remove();
                two.remove();
              };
              document.body.append(two);
            };
            document.body.append(split);
          };
          document.body.append(canvas);
        };
        document.body.append(confirmation);
      };
      document.body.append(menu);
    });
  });
  const candidate = { messageId: "fresh", ordinal: 1, title: "同名歌" };
  await openQishuiAiSongEditor(page, candidate, () => {});
  assert.equal(await page.locator("body").getAttribute("data-selected"), "1");
  const splitStarted = Date.now();
  await splitQishuiAiSongTwoTracks(page, () => {});
  assert.equal(await page.locator("body").getAttribute("data-track-selected"), "true");
  assert.ok(Date.now() - splitStarted >= 2_000);
  assert.equal(await page.getByTestId("track-volume-slider").count(), 3);
  await assert.rejects(() => openQishuiAiSongEditor(page,
    { ...candidate, title: "另一首歌" }, () => {}), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/);
  await assert.rejects(() => openQishuiAiSongEditor(page,
    { messageId: "old", ordinal: 0, title: "同名歌" }, () => {}), /QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE/);
});

test("带 AI 标记的音轨分离父项无菜单角色时仍能展开并点击 2 轨", async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const slider = document.createElement("div");
    slider.dataset.testid = "track-volume-slider";
    slider.style.cssText = "width:100px;height:12px";
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 60;
    canvas.oncontextmenu = event => {
      event.preventDefault();
      const menu = document.createElement("div");
      menu.innerHTML = "<span>音轨分离</span><span>AI</span>";
      menu.onclick = () => {
        document.body.dataset.splitMenuClicked = "true";
        const option = document.createElement("div");
        option.innerHTML = "<span>2轨（人声+伴奏）</span>";
        option.onclick = () => {
          document.body.dataset.twoTracksClicked = "true";
          menu.remove();
          option.remove();
          for (let index = 0; index < 2; index++) {
            const stem = document.createElement("div");
            stem.dataset.testid = "track-volume-slider";
            stem.style.cssText = "width:100px;height:12px";
            document.body.append(stem);
          }
          window.renderSplitAudio();
        };
        menu.onmouseleave = () => option.remove();
        document.body.append(option);
      };
      document.body.append(menu);
    };
    document.body.append(slider, canvas);
  });
  await splitQishuiAiSongTwoTracks(page, () => {});
  assert.equal(await page.locator("body").getAttribute("data-split-menu-clicked"), "true");
  assert.equal(await page.locator("body").getAttribute("data-two-tracks-clicked"), "true");
  assert.equal(await page.getByTestId("track-volume-slider").count(), 3);
});

test("新版妙响分轨菜单选择“两轨”而不是“全轨”", async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const slider = document.createElement("div");
    slider.dataset.testid = "track-volume-slider";
    slider.style.cssText = "width:100px;height:12px";
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 60;
    canvas.oncontextmenu = event => {
      event.preventDefault();
      const menu = document.createElement("div");
      menu.className = "custom-menu-hOXiC9";
      menu.innerHTML = `
        <div class="trackSeparation-gyraFO">
          <span class="trackSeparationLabel-EQ_owL">音轨分离<span class="aiBadge">AI</span><span class="newBadge">NEW</span></span>
        </div>`;
      const submenu = document.createElement("div");
      submenu.className = "options-qhIyzZ";
      submenu.innerHTML = `
        <div role="menu" aria-label="分轨类型">
          <button type="button" role="menuitem" class="subMenuItem-rV1Y0e">
            <span>两轨</span><span class="description-vVbOCf">人声+伴奏</span>
          </button>
          <button type="button" role="menuitem" class="subMenuItem-rV1Y0e">
            <span>全轨</span><span class="description-vVbOCf">主人声、伴唱、鼓组、贝斯、吉他、键盘+其他</span>
          </button>
        </div>`;
      submenu.querySelector('[aria-label="分轨类型"] button:first-child').addEventListener("click", () => {
        document.body.dataset.twoTracksClicked = "true";
        menu.remove();
        submenu.remove();
        for (let index = 0; index < 2; index++) {
          const stem = document.createElement("div");
          stem.dataset.testid = "track-volume-slider";
          stem.style.cssText = "width:100px;height:12px";
          document.body.append(stem);
        }
        window.renderSplitAudio();
      });
      submenu.querySelector('[aria-label="分轨类型"] button:last-child').addEventListener("click", () => {
        document.body.dataset.fullTracksClicked = "true";
      });
      document.body.append(menu, submenu);
    };
    document.body.append(slider, canvas);
  });

  await splitQishuiAiSongTwoTracks(page, () => {});
  assert.equal(await page.locator("body").getAttribute("data-two-tracks-clicked"), "true");
  assert.equal(await page.locator("body").getAttribute("data-full-tracks-clicked"), null);
  assert.equal(await page.getByTestId("track-volume-slider").count(), 3);
});

test("音轨分离只等待源轨的唯一就绪片段", async t => {
  const page = await setup(t, `
    <div data-track-id="source"><div data-testid="track-volume-slider" style="height:12px"></div></div>
    <div data-tracks-container="true">
      <div data-track-id="source">
        <div data-clip-id="active" aria-busy="true"><canvas class="waveformCanvas-active"></canvas></div>
        <div data-clip-id="extra" data-offscreen="true"><canvas class="waveformCanvas-extra"></canvas></div>
      </div>
      <div data-track-id="unrelated"><div data-clip-id="wrong"><canvas class="waveformCanvas-wrong"></canvas></div></div>
    </div>`);
  const waveform = () => findQishuiSourceWaveform(page, qishuiEditorTrackVolumes(page));
  assert.equal(await waveform(), undefined);
  await page.locator('[data-clip-id="active"]').evaluate(node => node.setAttribute("aria-busy", "false"));
  assert.equal(await (await waveform()).getAttribute("class"), "waveformCanvas-active");
  await page.locator('[data-clip-id="extra"]').evaluate(node => node.setAttribute("data-offscreen", "false"));
  assert.equal(await waveform(), undefined);
});

test("编辑器分批加载时等源轨、波形和 2 轨选项可用再分离", async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const slider = () => {
      const element = document.createElement('div');
      element.dataset.testid = 'track-volume-slider';
      element.style.cssText = 'width:100px;height:12px';
      return element;
    };
    setTimeout(() => document.body.append(slider()), 600);
    setTimeout(() => {
      const canvas = document.createElement('canvas');
      canvas.oncontextmenu = event => {
        event.preventDefault();
        const separation = document.createElement('div');
        separation.textContent = '音轨分离';
        separation.onmouseover = () => setTimeout(() => {
          const two = document.createElement('button');
          two.textContent = '2轨（人声+伴奏）';
          two.disabled = true;
          two.addEventListener('click', () => {
            if (two.disabled) { document.body.dataset.earlySplit = '1'; return; }
            document.body.append(slider(), slider());
            window.renderSplitAudio();
            separation.remove();
            two.remove();
          });
          document.body.append(two);
          setTimeout(() => { two.disabled = false; }, 650);
        }, 1400);
        separation.onclick = () => { document.body.dataset.earlyMenuClick = '1'; };
        document.body.append(separation);
      };
      document.body.append(canvas);
    }, 1250);
  });
  await assert.doesNotReject(splitQishuiAiSongTwoTracks(page, () => {}));
  assert.equal(await page.locator('body').getAttribute('data-early-menu-click'), null);
  assert.equal(await page.locator('body').getAttribute('data-early-split'), null);
  assert.equal(await qishuiEditorTrackVolumes(page).count(), 3);
});

test("慢分轨等本轮 AI 回执和两轨波形，历史预计时间不阻塞导出", async t => {
  const page = await setup(t, `
    <section data-testid="agent-message-list">
      <div class="assistantMessageRow-test" data-agent-message-id="old-split">正在分轨，预计需要 1 分钟</div>
    </section>
    <div data-testid="track-volume-slider" style="height:12px"></div>
    <canvas width="120" height="60"></canvas><div role="menuitem">音轨分离</div>
    <div onclick="splitOnce()">2轨（人声+伴奏）</div>
    <script>
      function splitOnce() {
        document.body.dataset.requests = String(Number(document.body.dataset.requests || 0) + 1);
        setTimeout(() => {
          document.querySelector("section").insertAdjacentHTML("beforeend",
            '<div class="assistantMessageRow-test" data-agent-message-id="new-split" aria-busy="true">已开始把这个片段分成两轨了</div>');
        }, 5400);
        setTimeout(() => {
          document.body.insertAdjacentHTML("beforeend", '<div data-testid="track-volume-slider" style="height:12px"></div>'.repeat(2));
          window.renderSplitAudio();
        }, 8600);
        setTimeout(() => document.querySelector('[data-agent-message-id="new-split"]').removeAttribute("aria-busy"), 10800);
      }
    </script>`);
  await splitQishuiAiSongTwoTracks(page, () => {}, 17_000);
  assert.equal(await page.locator('[data-agent-message-id="new-split"]').getAttribute("aria-busy"), null);
  assert.equal(await page.locator("body").getAttribute("data-requests"), "1");
  assert.equal(await qishuiEditorTrackVolumes(page).count(), 3);
});

test("2 轨点击未被网页接受时及时报告而不空等十分钟", async t => {
  const page = await setup(t, '<div data-testid="track-volume-slider" style="width:100px;height:12px"></div>' +
    '<canvas width="120" height="60"></canvas><div role="menuitem">音轨分离</div>' +
    '<div>2轨（人声+伴奏）</div>');
  await assert.rejects(splitQishuiAiSongTwoTracks(page, () => {}, 1_500),
    /QISHUI_AI_SPLIT_TWO_TRACKS_NOT_ACCEPTED/);
});

test("源轨已显示分轨失败时只点本曲片段的重试并等待人声和伴奏", async t => {
  const page = await setup(t, `
    <button onclick="document.body.dataset.wrongRetry='1'">重试</button>
    <div data-track-id="source"><div data-testid="track-volume-slider" style="height:12px"></div></div>
    <div data-tracks-container="true"><div data-track-id="source"><div data-clip-id="clip" aria-busy="true">
      <button onclick="retrySource()"><span>重试</span></button>
    </div></div></div>
    <script>
      function retrySource() {
        document.body.dataset.sourceRetry = String(Number(document.body.dataset.sourceRetry || 0) + 1);
        document.querySelector('[data-clip-id="clip"]').textContent = '正在分离音轨';
        setTimeout(() => {
          document.querySelector('[data-clip-id="clip"]').textContent = '';
          document.body.insertAdjacentHTML('beforeend',
            '<div data-testid="track-volume-slider" style="height:12px"></div>'.repeat(2));
          window.renderSplitAudio();
        }, 200);
      }
    </script>`);
  await splitQishuiAiSongTwoTracks(page, () => {}, 3_000);
  assert.equal(await page.locator("body").getAttribute("data-source-retry"), "1");
  assert.equal(await page.locator("body").getAttribute("data-wrong-retry"), null);
});

test("新版波形样式被遮挡时从同一个片段唤起分轨菜单，未知回执不重发", async t => {
  const page = await setup(t, `
    <div data-track-id="source"><div data-testid="track-volume-slider" style="height:12px"></div></div>
    <div data-tracks-container="true"><div data-track-id="source"><div data-clip-id="clip">
      <canvas class="changed-waveform" width="120" height="50" oncontextmenu="openTrackMenu(event)"></canvas>
    </div></div></div>
    <div style="position:fixed;inset:0;z-index:9"></div>
    <script>
      function openTrackMenu(event) {
        event.preventDefault();
        document.body.insertAdjacentHTML('beforeend',
          '<button style="position:fixed;z-index:10" onclick="this.remove();showTwoTracks()">音轨拆分 AI</button>');
      }
      function showTwoTracks() {
        document.body.insertAdjacentHTML('beforeend', '<button onclick="this.remove();submitSplit()">双轨（人声＋伴奏）</button>');
      }
      function submitSplit() {
        document.body.dataset.splitCount = String(Number(document.body.dataset.splitCount || 0) + 1);
        void fetch('/fixture-editor-request').catch(() => {});
      }
    </script>`);
  await page.route("**/fixture-editor-request", route => route.abort("timedout"));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "qishui-stem-network-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const requestId = randomUUID();
  await assert.rejects(withBrowserStepLog(root, "qishui", requestId, () => splitQishuiAiSongTwoTracks(page, () => {}, 600)),
    { message: "QISHUI_AI_SPLIT_RESULT_UNCONFIRMED" });
  assert.equal(await page.locator("body").getAttribute("data-split-count"), "1");
  const evidence = (await readBrowserStepLogs(root, { requestId })).find(row => row.step === "editor-network-evidence");
  assert.equal(evidence?.code, "QISHUI_EDITOR_NETWORK_ERR_TIMED_OUT");
});

test("分轨后官网仅保留人声和伴奏两条轨道时可继续", async t => {
  const page = await setup(t, ["人声-本轮歌曲", "伴奏-本轮歌曲"].map(name =>
    `<div data-testid="track-header"><span>${name}</span><div data-testid="track-volume-slider" style="height:12px"></div></div>`).join(""));
  await page.evaluate(() => window.renderSplitAudio());
  await splitQishuiAiSongTwoTracks(page, () => {}, 3_000);
  assert.equal(await qishuiEditorTrackVolumes(page).count(), 2);
});

test("轨道头和分轨占位先出现时，等待处理完成与波形加载", async t => {
  const slider = '<div data-testid="track-volume-slider" style="height:12px"></div>';
  const waveform = '<canvas class="waveformCanvas-test" width="120" height="40"></canvas>';
  const page = await setup(t, `
    <div data-testid="track-header"><span>穷风撒野</span>${slider}</div>
    <div data-testid="track-header"><span>人声轨</span>${slider}</div>
    <div data-testid="track-header"><span>伴奏轨</span>${slider}</div>
    <div data-track-lane="source">${waveform}</div>
    <div data-track-lane="vocal"><div class="splitProgress">分轨中，预计需要 1 分钟</div></div>
    <div data-track-lane="accompaniment"><div class="splitProgress">分轨中，预计需要 1 分钟</div></div>
  `);
  await page.evaluate(() => new Promise(resolve => setTimeout(() => {
    document.querySelector('[data-track-lane="source"] canvas').getContext("2d").fillRect(24, 7, 60, 24);
    document.querySelectorAll(".splitProgress").forEach(node => node.remove());
    for (const lane of ["vocal", "accompaniment"]) {
      const canvas = document.createElement("canvas");
      canvas.className = "waveformCanvas-loaded";
      canvas.width = 120;
      canvas.height = 40;
      canvas.getContext("2d").fillRect(32, 8, 32, 24);
      document.querySelector(`[data-track-lane="${lane}"]`).append(canvas);
    }
    resolve();
  }, 300)));

  const startedAt = Date.now();
  await splitQishuiAiSongTwoTracks(page, () => {}, 5_000);
  assert.ok(Date.now() - startedAt >= 900, "不应在分轨占位和稳定波形出现前放行导出");
  assert.equal(await qishuiEditorTrackVolumes(page).count(), 3);
});

test("音量、片段和画布均已出现，伴奏延迟画出有效波形并稳定后才点击导出", async t => {
  const page = await setup(t, '<div data-testid="track-volume-slider">音量</div>'.repeat(3) +
    '<button data-audio-control-bar-button-type="export" onclick="window.exportAt=performance.now()">导出</button>');
  await page.evaluate(() => {
    window.renderSplitAudio();
    const canvas = document.querySelector('[data-track-id="track-2"] canvas');
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, 192, 48);
    ctx.fillRect(0, 24, 192, 1);
    setTimeout(() => {
      ctx.fillRect(134, 12, 32, 24);
      window.waveAt = performance.now();
    }, 1700);
  });
  const button = await waitForQishuiEditorPublishButton(page, () => {}, "QISHUI_EXPORT_BUTTON_UNAVAILABLE");
  await button.click();
  assert.ok(await page.evaluate(() => window.exportAt - window.waveAt >= 1200));
});

test("原轨多片段和隐藏波形不能替代空白人声，加载状态解除后重新计时", async t => {
  const page = await setup(t, '<div data-testid="track-volume-slider">音量</div>'.repeat(3));
  await page.evaluate(() => {
    window.renderSplitAudio();
    const [source, vocal] = document.querySelectorAll("[data-clip-id]");
    const copy = document.createElement("canvas");
    copy.className = "waveformCanvas-copy";
    copy.getContext("2d").fillRect(10, 22, 80, 111);
    const extra = document.createElement("div");
    extra.dataset.clipId = "extra";
    extra.append(copy);
    source.after(extra);
    vocal.querySelector("canvas").getContext("2d").clearRect(0, 0, 192, 48);
    vocal.insertAdjacentHTML("afterend", '<div data-clip-id="hidden" data-offscreen="true"></div>');
    const hidden = document.createElement("canvas");
    hidden.className = "waveformCanvas-hidden";
    hidden.getContext("2d").fillRect(10, 22, 80, 111);
    vocal.nextElementSibling.append(hidden);
  });
  const blocked = () => assert.rejects(splitQishuiAiSongTwoTracks(page, () => {}, 1_800),
    { message: "QISHUI_AI_SPLIT_RESULT_UNCONFIRMED" });
  await blocked();
  await page.evaluate(() => {
    const vocal = document.querySelector('[data-clip-id="clip-1"]');
    vocal.querySelector("canvas").getContext("2d").fillRect(90, 12, 55, 20);
    vocal.setAttribute("aria-busy", "true");
  });
  await blocked();
  await page.evaluate(() => document.querySelector('[data-clip-id="clip-1"]').setAttribute("aria-busy", "false"));
  await splitQishuiAiSongTwoTracks(page, () => {}, 3_000);
});

test("填写导出设置期间波形清空，重新加载并稳定后才允许确认", async t => {
  const page = await setup(t, '<div data-testid="track-volume-slider">音量</div>'.repeat(3));
  await page.evaluate(() => {
    window.renderSplitAudio();
    const ctx = document.querySelector('[data-clip-id="clip-1"] canvas').getContext("2d");
    ctx.clearRect(0, 0, 192, 48);
    setTimeout(() => {
      ctx.fillRect(124, 12, 32, 24);
      window.redrawnAt = performance.now();
    }, 800);
  });
  await ensureQishuiSplitAudioReady(page, () => {});
  assert.ok(await page.evaluate(() => performance.now() - window.redrawnAt >= 1200));
});

test("三条音量控件没有音频片段时超时暂停", async t => {
  const page = await setup(t, '<div data-testid="track-volume-slider">音量</div>'.repeat(3));
  await assert.rejects(splitQishuiAiSongTwoTracks(page, () => {}, 1_800),
    { message: "QISHUI_AI_SPLIT_RESULT_UNCONFIRMED" });
});

test("分轨回执超时后打开已核对的原工程收取迟到结果，提交次数仍为一次", async t => {
  const slider = '<div data-testid="track-volume-slider" style="height:12px"></div>';
  const page = await setup(t, `${slider}<canvas width="120" height="50" oncontextmenu="showSplit(event)"></canvas>
    <script>
      function showSplit(event) {
        event.preventDefault();
        document.body.insertAdjacentHTML('beforeend', '<button>音轨分离</button><button onclick="submitSplit(this)">2轨（人声+伴奏）</button>');
      }
      function submitSplit(button) {
        button.remove();
        sessionStorage.setItem('fixtureSplitSubmissions', String(Number(sessionStorage.getItem('fixtureSplitSubmissions') || 0) + 1));
      }
    </script>`);
  const projectUrl = new URL("https://music.douyin.com/studio/agent?session_id=fixture&locate_type=music_project");
  projectUrl.searchParams.set("locate_payload", JSON.stringify({ project_id: "12345" }));
  let opened = 0;
  await page.route(url => url.href === projectUrl.href, route => ++opened === 1 ? route.fallback()
    : route.fulfill({ contentType: "text/html", body: slider.repeat(3) + '<script>renderSplitAudio()</script>' }));
  await page.goto(projectUrl.href);
  await splitQishuiAiSongTwoTracks(page, () => {}, 600);
  assert.equal(opened, 2);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("fixtureSplitSubmissions")), "1");
});

async function installExportFixture(page, confirmDelayMs = 0, formDelayMs = 0, styleDelayMs = 0,
  fullLayoutDelayMs = 0, clearTitleOnMode = false, legacyConfirmText = "确认导出") {
  await page.evaluate(({ confirmDelayMs, formDelayMs, styleDelayMs, fullLayoutDelayMs, clearTitleOnMode, legacyConfirmText }) => {
    const old = document.createElement("div");
    old.className = "assistantMessageRow-test";
    old.dataset.agentMessageId = "prior-export";
    old.innerHTML = '<div class="projectExportCard-test" aria-label="发布歌名"><button aria-label="更多操作">旧卡片</button></div>' +
      '<p>已完成思考 《发布歌名》<a href="/console/complete-publish-astra?issuedId=999">历史发行链接</a></p>';
    old.querySelector("button").onclick = () => { window.oldCardClicked = true; };
    document.body.append(old);
    const row = document.createElement("div");
    row.className = "assistantMessageRow-test";
    row.dataset.agentMessageId = "export-message";
    row.innerHTML = '<div class="songCard-test songCompletedCard-test" aria-label="源歌曲">' +
      '<button aria-label="更多操作">更多</button></div>' +
      '<div class="songCard-test songCompletedCard-test" aria-label="源歌曲2">' +
      '<button aria-label="更多操作">更多</button></div>';
    document.body.append(row);
    row.querySelectorAll("button[aria-label='更多操作']").forEach((cardButton, cardIndex) => {
      cardButton.onclick = () => {
        window.openedOrdinal = cardIndex;
      const entry = document.createElement("div");
      entry.setAttribute("role", "menuitem");
      entry.textContent = "编辑器";
      entry.onclick = () => {
        entry.remove();
        const slider = document.createElement("div");
        slider.dataset.testid = "track-volume-slider";
        slider.style.cssText = "width:100px;height:12px";
        document.body.append(slider);
        const canvas = document.createElement("canvas");
        canvas.width = 100;
        canvas.height = 100;
        canvas.oncontextmenu = event => {
          event.preventDefault();
          const split = document.createElement("div");
          split.setAttribute("role", "menuitem");
          split.textContent = "音轨分离";
          split.onmouseover = () => {
            const two = document.createElement("div");
            two.setAttribute("role", "menuitem");
            two.textContent = "2轨 (人声 + 伴奏)";
            two.onclick = () => {
              for (let index = 0; index < 2; index++) {
                const stem = document.createElement("div");
                stem.dataset.testid = "track-volume-slider";
                stem.style.cssText = "width:100px;height:12px";
                document.body.append(stem);
              }
              window.renderSplitAudio();
              window.splitTracksReadyAt = performance.now();
              split.remove();
              two.remove();
            };
            document.body.append(two);
          };
          document.body.append(split);
        };
        document.body.append(canvas);
        const publish = document.createElement("button");
        publish.textContent = "发布";
        publish.onclick = () => {
          window.editorPublishClickedAt = performance.now();
          const dialog = document.createElement("div");
          dialog.setAttribute("role", "dialog");
          dialog.setAttribute("aria-modal", "true");
          dialog.className = fullLayoutDelayMs
            ? "semi-modal-content agentDialog-BB0JV8 dialogContent-rZTSkr" : "exportModal-test";
          if (fullLayoutDelayMs) dialog.innerHTML = '<div data-export-stage="settings"><h2>导出</h2></div>';
          const form = dialog.querySelector('[data-export-stage="settings"]') ?? dialog;
          const addStyles = () => {
            form.insertAdjacentHTML("beforeend", '<div role="radio" aria-label="标准风格">标准</div>' +
              '<div role="radio" aria-label="强劲风格">强劲</div>' +
              '<div role="radio" aria-label="温暖风格">温暖</div>');
            window.exportStyleReadyAt = performance.now();
            dialog.querySelectorAll('[role="radio"]').forEach(radio => radio.onclick = () => {
              dialog.querySelectorAll('[role="radio"]').forEach(other => other.setAttribute("aria-checked", "false"));
              radio.setAttribute("aria-checked", "true");
            });
          };
          const addForm = () => {
            form.insertAdjacentHTML("afterbegin", `<div class="songNameSection-test">${fullLayoutDelayMs ? "<span>歌曲名</span>" : ""}<input type="text"></div>` +
              `<button value="MixingAIMastering">${fullLayoutDelayMs ? "智能混音 & 母带" : "智能混音"}</button>` +
              `<button value="AIMastering">${fullLayoutDelayMs ? "智能母带" : "母带"}</button>`);
            window.exportFormReadyAt = performance.now();
            if (fullLayoutDelayMs) setTimeout(() => {
              form.insertAdjacentHTML("afterbegin", '<label>开始时间<input type="text" value="00:00.0"></label>' +
                '<label>结束时间<input type="text" value="03:29.4"></label>' +
                '<label>去除首尾无声片段<input type="checkbox" checked></label>' +
                '<div>选择模式</div><button value="BasicMixing" aria-pressed="true">轨道合并</button>');
              window.exportFullLayoutReadyAt = performance.now();
            }, fullLayoutDelayMs);
            dialog.querySelector("input").addEventListener("input", () => {
              window.exportNameFilledAt = performance.now();
              if (!confirm.isConnected) window.exportInputBeforeReady = true;
              if (confirm.isConnected) confirm.disabled = false;
            });
            dialog.querySelectorAll('button[value]').forEach(mode => mode.onclick = () => {
              dialog.querySelectorAll('button[value]').forEach(other => other.setAttribute("aria-pressed", "false"));
              mode.setAttribute("aria-pressed", "true");
              if (clearTitleOnMode) dialog.querySelector('.songNameSection-test input').value = '';
              if (styleDelayMs) setTimeout(addStyles, styleDelayMs);
            });
            if (!styleDelayMs) addStyles();
          };
          const confirm = document.createElement("button");
          confirm.setAttribute("aria-label", "确认导出");
          confirm.textContent = fullLayoutDelayMs ? "导出" : legacyConfirmText;
          confirm.disabled = confirmDelayMs > 0;
          confirm.onclick = () => {
            window.exportConfirmClickedAt = performance.now();
            const title = dialog.querySelector(".songNameSection-test input").value;
            dialog.remove();
            const result = document.createElement("div");
            result.setAttribute("role", "dialog");
            result.innerHTML = `<button aria-label="关闭导出弹窗">×</button>
              <span>导出成功</span><div data-testid="agent-export-result-card">
              <div class="songTitle-test"></div></div>
              <button>下载作品</button><button>发布作品</button>`;
            result.querySelector(".songTitle-test").textContent = title;
            result.querySelectorAll("button")[0].onclick = () => {
              window.resultClosed = true;
              result.remove();
            };
            result.querySelectorAll("button")[1].onclick = () => {
              window.downloadClicked = true;
              const link = document.createElement("a");
              link.href = URL.createObjectURL(new Blob(["fixture audio"], { type: "audio/mpeg" }));
              link.download = "test.mp3";
              link.click();
            };
            result.querySelectorAll("button")[2].onclick = () => {
              window.modalPublishClicked = true;
            };
            const reply = document.createElement("div");
            reply.className = "assistantMessageRow-test";
            reply.dataset.agentMessageId = "current-export";
            const card = document.createElement("div");
            card.className = "projectExportCard-test";
            card.setAttribute("aria-label", title);
            card.innerHTML = '<button aria-label="更多操作">...</button>';
            card.querySelector("button").onclick = () => {
              window.moreClickedAfterClose = window.resultClosed === true;
              const menu = document.createElement("div");
              menu.innerHTML = '<span>发行歌曲</span>';
              menu.onclick = () => {
                menu.remove();
                window.issueClicks = (window.issueClicks ?? 0) + 1;
                const answer = document.createElement("div");
                answer.className = "assistantMessageRow-test";
                answer.dataset.agentMessageId = "current-issue";
                answer.setAttribute("aria-busy", "true");
                answer.innerHTML = '<p></p><a href="/console/complete-publish-astra?issuedId=222">未完成回复</a>';
                answer.querySelector("p").textContent = `已完成思考 《${title}》`;
                document.body.append(answer);
                setTimeout(() => {
                  answer.querySelector("p").textContent = `已完成思考 《${title}》还没发行`;
                  answer.querySelector("a").href = `/console/complete-publish-astra?enter_from=astra&issuedId=${window.issueId || "333"}`;
                  answer.removeAttribute("aria-busy");
                }, 950);
              };
              document.body.append(menu);
            };
            reply.append(card);
            document.body.append(reply);
            document.body.append(result);
          };
          document.body.append(dialog);
          if (confirmDelayMs) setTimeout(() => form.append(confirm), confirmDelayMs);
          else form.append(confirm);
          if (formDelayMs) setTimeout(addForm, formDelayMs);
          else addForm();
        };
        document.body.append(publish);
      };
      document.body.append(entry);
      };
    });
  }, { confirmDelayMs, formDelayMs, styleDelayMs, fullLayoutDelayMs, clearTitleOnMode, legacyConfirmText });
}

test("AI 写歌等待确认导出按钮就绪后才填写歌名", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page, 2_000);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "发布歌名", exportMode: "mixing-mastering", masteringStyle: "standard", destination: "download" }, () => {});
  assert.equal(await page.evaluate(() => !!window.exportInputBeforeReady), false);
  assert.ok(await page.evaluate(() => window.editorPublishClickedAt >= window.splitTracksReadyAt));
  assert.equal(await fs.readFile(result.file, "utf8"), "fixture audio");
  await fs.rm(result.file, { force: true });
});

test("AI 写歌等待导出表单和选中模式后的风格分步加载", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page, 0, 1_600, 1_200);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "慢网歌名", exportMode: "mixing-mastering", masteringStyle: "warm", destination: "download" }, () => {});
  const observed = await page.evaluate(() => ({ form: window.exportFormReadyAt, name: window.exportNameFilledAt,
    style: window.exportStyleReadyAt, confirm: window.exportConfirmClickedAt }));
  assert.ok(observed.name >= observed.form);
  assert.ok(observed.confirm >= observed.style);
  assert.equal(await fs.readFile(result.file, "utf8"), "fixture audio");
  await fs.rm(result.file, { force: true });
});

test("AI 写歌新版导出窗口等时间输入与模式选项完整挂载后才写歌名", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page, 0, 400, 400, 1_600);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "完整窗口歌名", exportMode: "ai-mastering", masteringStyle: "standard", destination: "download" }, () => {});
  const observed = await page.evaluate(() => ({ layout: window.exportFullLayoutReadyAt,
    name: window.exportNameFilledAt, confirm: window.exportConfirmClickedAt }));
  assert.ok(observed.name >= observed.layout);
  assert.ok(observed.confirm >= observed.name);
  await fs.rm(result.file, { force: true });
});

test("AI 写歌模式切换重绘清空歌名时重新填入后导出", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page, 0, 0, 0, 0, true);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "重绘后歌名", exportMode: "mixing-mastering", masteringStyle: "warm", destination: "download" }, () => {});
  assert.equal(await fs.readFile(result.file, "utf8"), "fixture audio");
  await fs.rm(result.file, { force: true });
});

test("AI 写歌旧确认导出按钮文字变成导出时仍兼容旧表单", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page, 0, 0, 0, 0, false, "导出");
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "兼容歌名", exportMode: "ai-mastering", masteringStyle: "standard", destination: "download" }, () => {});
  assert.equal(await fs.readFile(result.file, "utf8"), "fixture audio");
  await fs.rm(result.file, { force: true });
});

test("AI 写歌导出后保存临时音频，供其他平台归档", async t => {
  const page = await setup(t);
  await installExportFixture(page);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "发布歌名", exportMode: "mixing-mastering", masteringStyle: "standard", destination: "download" }, () => {});
  assert.equal((await fs.readFile(result.file, "utf8")), "fixture audio");
  assert.deepEqual(await page.evaluate(() => [window.downloadClicked, window.issueClicks ?? 0, !!window.modalPublishClicked]),
    [true, 0, false]);
  await fs.rm(result.file, { force: true });
});

test("非汽水 AI 写歌回到对话底部找回第二张卡片，经受遮挡的编辑器按钮导出", { timeout: 40_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page);
  await page.evaluate(() => {
    const previous = document.createElement("aside");
    previous.innerHTML = '<button aria-label="收起面板">收起</button>';
    previous.querySelector("button").onclick = () => {
      document.body.dataset.previousDetailCollapsed = "true";
      previous.remove();
    };
    document.body.append(previous);
    const row = document.querySelector('[data-agent-message-id="export-message"]');
    const chat = document.createElement("section");
    chat.className = "chatPanel-test";
    chat.innerHTML = '<div data-testid="agent-message-list"><p>长提示词</p></div><button>回到底部</button>';
    chat.querySelector("button").onclick = () => {
      document.body.dataset.returnedToBottom = String(Number(document.body.dataset.returnedToBottom || 0) + 1);
      chat.querySelector("button").remove();
      setTimeout(() => chat.querySelector('[data-testid="agent-message-list"]').append(row), 250);
    };
    row.remove();
    document.body.append(chat);
    [...row.querySelectorAll('[class*="songCompletedCard-"]')].forEach((card, index) => {
      const title = document.createElement("div");
      title.className = "assetTitle-test";
      title.textContent = card.getAttribute("aria-label");
      card.prepend(title);
      title.onclick = () => {
        document.body.dataset.openedOrdinal = String(index);
        const detail = document.createElement("aside");
        detail.innerHTML = `<div data-testid="agent-song-workspace-body">
          <div class="songTitle-test"></div>
          <section class="detailLyricsSection-test"><div class="lyricsPreview-test"></div></section></div>
          <div data-testid="agent-song-workspace-footer">
            <button style="position:fixed;right:36px;top:180px;width:180px;height:44px;border:14px solid transparent">编辑器</button><button>发行全曲</button></div>
          <button aria-label="收起面板">收起</button>`;
        detail.querySelector('.songTitle-test').textContent = card.getAttribute("aria-label");
        setTimeout(() => { detail.querySelector('.lyricsPreview-test').textContent = `第${index + 1}首的歌词`; }, 1200);
        detail.querySelector('[aria-label="收起面板"]').onclick = () => detail.remove();
        detail.querySelector('[data-testid="agent-song-workspace-footer"] button').onclick = event => {
          document.body.dataset.detailEditorClicked = String(event.isTrusted);
          detail.remove();
          document.querySelectorAll(".editor-hit-test-cover").forEach(cover => cover.remove());
          row.querySelector('button[aria-label="更多操作"]').click();
          document.querySelector('[role="menuitem"]').click();
        };
        document.body.append(detail);
        const editor = detail.querySelector('[data-testid="agent-song-workspace-footer"] button');
        const { x, y, width, height } = editor.getBoundingClientRect();
        const center = x + width / 2;
        for (const [left, right] of [[x, center - 5], [center + 5, x + width]]) {
          const blocker = document.createElement("div");
          blocker.className = "editor-hit-test-cover";
          blocker.style.cssText = `position:fixed;z-index:5;left:${left}px;top:${y}px;width:${right-left}px;height:${height}px`;
          blocker.onclick = () => { document.body.dataset.wrongEditorClick = "true"; };
          document.body.append(blocker);
        }
        const footerBounds = detail.querySelector('[data-testid="agent-song-workspace-footer"]').getBoundingClientRect();
        const reminder = document.createElement("div");
        reminder.className = "floating-feedback";
        reminder.style.cssText = `position:fixed;z-index:100;left:${footerBounds.left}px;top:${footerBounds.top}px;width:300px;height:80px;background:gray`;
        reminder.innerHTML = '<div>收藏汽水音乐，随时回来创作吧～</div><button>我知道了</button>';
        reminder.querySelector("button").onclick = () => {
          document.body.dataset.bookmarkDismissed = "true";
          reminder.remove();
        };
        document.body.append(reminder);
      };
    });
  });
  const result = await exportQishuiAiSong(page,
    { messageId: "export-message", ordinal: 1, title: "源歌曲2" },
    { title: "发布歌名", exportMode: "mixing-mastering", masteringStyle: "standard", destination: "download" },
    () => {});
  assert.equal(result.lyrics, "第2首的歌词");
  assert.equal(await fs.readFile(result.file, "utf8"), "fixture audio");
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.openedOrdinal,
    document.body.dataset.detailEditorClicked, document.body.dataset.previousDetailCollapsed, document.body.dataset.bookmarkDismissed,
    document.body.dataset.returnedToBottom, document.body.dataset.wrongEditorClick, document.body.dataset.sent]),
  ["1", "true", "true", "true", "1", undefined, undefined]);
  await fs.rm(result.file, { force: true });
});

test("临时回复号失效时拒绝跨会话、同名双卡及多组重复候选", async t => {
  const page = await setup(t);
  const conversationUrl = page.url() + "/agent?session_id=fixture";
  await page.evaluate(url => {
    history.replaceState({}, "", url);
    const list = document.createElement("div");
    list.dataset.testid = "agent-message-list";
    for (const id of ["saved-reply", "duplicate-reply"]) {
      const row = document.createElement("div");
      row.dataset.agentMessageId = id;
      row.className = "assistantMessageRow-test";
      row.innerHTML = ["源歌曲", "源歌曲2"].map(title =>
        '<div class="songCard-test songCompletedCard-test"><span class="assetTitle-test">' + title + '</span></div>').join("");
      row.onclick = () => { document.body.dataset.wrongReply = "true"; };
      list.append(row);
    }
    document.body.append(list);
  }, conversationUrl);
  const save = originalTitles => exportQishuiAiSong(page,
    { messageId: "local-assistant-message-7", ordinal: 1, title: "源歌曲2" },
    { title: "乙", exportMode: "mixing-mastering", masteringStyle: "standard", destination: "download",
      originalTitles, conversationUrl }, () => {});
  const changed = { message: "QISHUI_AI_CANDIDATE_IDENTITY_CHANGED" };
  await assert.rejects(save(["源歌曲", "源歌曲2"]), changed);
  await page.locator('[data-agent-message-id="duplicate-reply"]').evaluate(row => row.remove());
  await page.evaluate(() => setTimeout(() => history.replaceState({}, "", "?session_id=other"), 300));
  await assert.rejects(save(["源歌曲", "源歌曲2"]), changed);
  await page.evaluate(url => history.replaceState({}, "", url), conversationUrl);
  await page.locator('[data-agent-message-id="saved-reply"] span').first().evaluate(title => title.textContent = "源歌曲2");
  await assert.rejects(save(["源歌曲2", "源歌曲2"]), changed);
  assert.equal(await page.locator("body").getAttribute("data-wrong-reply"), null);
});

test("第二首导出前收起第一首工程工作区并返回原对话选择 ordinal 1", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  const conversationUrl = "https://music.douyin.com/studio/agent?session_id=two-song-session";
  await page.evaluate(url => {
    history.replaceState({}, "", url);
    const workspace = document.createElement("aside");
    workspace.dataset.testid = "agent-right-workspace";
    workspace.innerHTML = '<div data-testid="studio-workspace-tabs">' +
      '<div class="tab-test tabActive-test" data-tab-key="project:two-song-session:12345">音乐创作（第一首）</div></div>';
    document.body.append(workspace);
  }, conversationUrl);

  let navigationCount = 0;
  let fixtureInstalled = false;
  page.on("framenavigated", frame => {
    if (frame !== page.mainFrame() || fixtureInstalled || !frame.url().startsWith(conversationUrl)) return;
    fixtureInstalled = true;
    navigationCount++;
    void installExportFixture(page).catch(() => undefined);
  });

  const result = await exportQishuiAiSong(page,
    { messageId: "export-message", ordinal: 1, title: "源歌曲2" },
    {
      title: "第二首歌名", exportMode: "mixing-mastering", masteringStyle: "standard", destination: "download",
      conversationUrl,
    }, () => {});

  assert.equal(fixtureInstalled, true);
  assert.equal(navigationCount, 1);
  assert.equal(page.url(), conversationUrl);
  assert.equal(await page.evaluate(() => window.openedOrdinal), 1);
  assert.equal(await fs.readFile(result.file, "utf8"), "fixture audio");
  await fs.rm(result.file, { force: true });
});

test("汽水导出后原样返回浏览器里的工程导航链接", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page);
  const projectUrl = "https://music.douyin.com/studio/agent?locate_type=music_project&session_id=current-session&locate_payload=" +
    encodeURIComponent(JSON.stringify({ v: 1, project_id: "7718520900253223720", request_id: "music-editor-test" }));
  await page.evaluate(value => history.replaceState({}, "", value), projectUrl);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "发布歌名", exportMode: "ai-mastering", masteringStyle: "warm", destination: "qishui" }, () => {});
  assert.equal(result.projectUrl, projectUrl);
  assert.deepEqual(await page.evaluate(() => [window.moreClickedAfterClose, window.issueClicks, !!window.oldCardClicked,
    !!window.downloadClicked, !!window.modalPublishClicked]), [undefined, undefined, false, false, false]);
  assert.equal(page.url(), projectUrl);
});

test("导出进度到 100% 仍需等待弹窗下载按钮，超时明确提示", async t => {
  const page = await setup(t, '<div role="dialog" aria-modal="true"><h2>导出</h2>' +
    '<span>100%</span><p>为你导出中，即将完成</p></div><button>下载作品</button>');
  let progressCount = 0;
  await assert.rejects(waitForQishuiEditorExportReady(page, "发布歌名", () => {}, {
    timeoutMs: 950, onProgress: () => { progressCount++; },
  }), { message: "QISHUI_EXPORT_RESULT_TIMEOUT" });
  assert.equal(progressCount, 1);
});

test("导出在第 12 分钟取得下载按钮仍能继续，第 15 分钟超时", async t => {
  const page = await setup(t, '<div role="dialog"><div data-testid="agent-export-result-card">发布歌名</div>' +
    '<button>下载作品</button></div>');
  const result = await waitForQishuiEditorExportReady(page, "发布歌名", () => {}, {
    submittedAt: Date.now() - 12 * 60_000,
  });
  assert.equal(await result.download.isVisible(), true);
  await assert.rejects(waitForQishuiEditorExportReady(page, "发布歌名", () => {}, {
    submittedAt: Date.now() - 15 * 60_000,
  }), { message: "QISHUI_EXPORT_RESULT_TIMEOUT" });
});

async function setupExportRetry(t, successOn, retryLabel = "重试导出", fastFailure = false) {
  const page = await setup(t, '<button id="unrelated">重试导出</button>' +
    '<div role="dialog" aria-modal="true"><div id="stage" data-export-stage="failure">' +
    `<h2>导出</h2><p role="alert">导出失败，请重试</p><button aria-label="${retryLabel}">重试导出</button></div></div>`);
  await page.evaluate(({ successOn, fastFailure }) => {
    const stage = document.querySelector("#stage");
    const failed = stage.innerHTML;
    document.body.dataset.retries = "0";
    document.querySelector("#unrelated").addEventListener("click", () => { document.body.dataset.wrongClick = "1"; });
    stage.addEventListener("click", event => {
      if (event.target.textContent !== "重试导出") return;
      const attempts = Number(document.body.dataset.retries) + 1;
      document.body.dataset.retries = String(attempts);
      if (successOn === 0) return;
      if (fastFailure && attempts !== successOn) {
        stage.dataset.exportStage = "progress";
        stage.dataset.exportStage = "failure";
        return;
      }
      // Leave the old failure visible for longer than one poll.
      setTimeout(() => {
        stage.dataset.exportStage = "progress";
        stage.innerHTML = "<h2>导出</h2><p>为你导出中，即将完成</p>";
        setTimeout(() => {
          stage.dataset.exportStage = attempts === successOn ? "success" : "failure";
          stage.innerHTML = attempts === successOn
            ? '<h2>导出</h2><div data-testid="agent-export-result-card">重试歌曲</div><button>下载作品</button>'
            : failed;
        }, 700);
      }, 650);
    });
  }, { successOn, fastFailure });
  return page;
}

for (const outcome of ["saved", "stopped", "old-guard"]) test(`经典导出离开编辑页后处理已接收的下载（${outcome}）`, async t => {
  const page = await setup(t, `
    <div role="dialog"><div data-export-stage="success">
      <div data-testid="agent-export-result-card">等雪落</div>
      <button onclick="downloadWork()">下载作品</button>
    </div></div>
    <script>
      function downloadWork() {
        sessionStorage.setItem('downloadClicks', String(Number(sessionStorage.getItem('downloadClicks') || '0') + 1));
        const link = document.createElement('a');
        link.download = 'fixture.wav';
        link.href = URL.createObjectURL(new Blob(['isolated download fixture']));
        link.click();
      }
    </script>`);
  const editorUrl = page.url();
  let transferred = 0;
  const guard = () => {
    if (page.url() !== editorUrl) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
  };
  const transferGuard = () => {
    if (outcome === "stopped" && page.url() !== editorUrl) throw Error("QISHUI_STUDIO_STOPPED");
  };
  page.on("download", download => {
    transferred++;
    const failure = download.failure.bind(download);
    download.failure = async () => {
      await page.goto("https://music.douyin.com/download-finished");
      return failure();
    };
  });
  const result = saveQishuiEditorExportDownload(page, "等雪落", guard, outcome === "old-guard" ? {} : { transferGuard });
  if (outcome === "saved") {
    const file = await result;
    t.after(() => fs.rm(file, { force: true }));
    assert.equal(await fs.readFile(file, "utf8"), "isolated download fixture");
  } else {
    await assert.rejects(result, { message: outcome === "stopped" ? "QISHUI_STUDIO_STOPPED" : "QISHUI_STUDIO_PAGE_CHANGED" });
  }
  assert.equal(transferred, 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("downloadClicks")), "1");
});

test("经典导出离开编辑页后拒收无关联的下载", async t => {
  const page = await setup(t, `
    <div role="dialog"><div data-export-stage="success">
      <div data-testid="agent-export-result-card">等雪落</div>
      <button onclick="location.href='/other-page'">下载作品</button>
    </div></div>`);
  await page.route("**/other-page", route => route.fulfill({ contentType: "text/html", body: `
    <script>
      setTimeout(() => {
        const link = document.createElement('a');
        link.download = 'unrelated.wav';
        link.href = URL.createObjectURL(new Blob(['unrelated']));
        link.click();
      }, 100);
    </script>` }));
  const editorUrl = page.url();
  let received = 0;
  page.on("download", () => { received++; });
  await assert.rejects(saveQishuiEditorExportDownload(page, "等雪落", () => {
    if (page.url() !== editorUrl) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
  }, { transferGuard: () => {} }), /QISHUI_EXPORT_DOWNLOAD_SOURCE_UNVERIFIED/);
  assert.equal(received, 1);
});

test("导出成功后的下载连续中断时最多下载三次同一作品", async t => {
  const page = await setup(t, `
    <button onclick="document.body.dataset.wrong='true'">下载作品</button>
    <div role="dialog"><div data-export-stage="success">
      <div data-testid="agent-export-result-card"><div title="原歌曲">原歌曲</div></div>
      <button onclick="downloadWork()">下载作品</button>
      <button onclick="document.body.dataset.published='true'">发布作品</button>
    </div></div>
    <script>
      function downloadWork() {
        document.body.dataset.downloadClicks = String(Number(document.body.dataset.downloadClicks || '0') + 1);
        const link = document.createElement('a');
        link.download = 'test.mp3';
        link.href = URL.createObjectURL(new Blob(['test audio'], { type: 'audio/mpeg' }));
        link.click();
      }
    </script>`);
  page.on("download", transfer => { transfer.failure = async () => "canceled"; });
  const retries = [];
  await assert.rejects(saveQishuiEditorExportDownload(page, "原歌曲", () => {}, { onRetry: count => retries.push(count) }),
    /QISHUI_EXPORT_DOWNLOAD_RETRY_EXHAUSTED/);
  assert.deepEqual(retries, [1, 2]);
  assert.equal(await page.locator("body").getAttribute("data-download-clicks"), "3");
  assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
  assert.equal(await page.locator("body").getAttribute("data-published"), null);
});

test("导出失败后只点击本次弹窗的重试按钮，成功后继续等待下载作品", async t => {
  const page = await setupExportRetry(t, 2);
  const clicks = [];
  const result = await waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, {
    timeoutMs: 15_000, onRetry: count => clicks.push(count),
  });
  assert.equal(await result.download.count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "2");
  assert.equal(await page.locator("body").getAttribute("data-wrong-click"), null);
  assert.deepEqual(clicks, [1, 2]);
});

test("连续四次导出失败只点击三次重试", async t => {
  const page = await setupExportRetry(t, -1);
  await assert.rejects(waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, { timeoutMs: 15_000 }),
    { message: "QISHUI_EXPORT_RETRY_EXHAUSTED" });
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
});

test("导出按按钮可见文本重试，第三次恢复后等待下载作品", async t => {
  const page = await setupExportRetry(t, 3, "retry-export");
  const result = await waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, { timeoutMs: 8_000 });
  assert.equal(await result.download.count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
  assert.equal(await page.locator("body").getAttribute("data-wrong-click"), null);
});

test("同一个导出弹窗快速返回失败时继续重试，第三次成功后接续", async t => {
  const page = await setupExportRetry(t, 3, "重试导出", true);
  const { download } = await waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, { timeoutMs: 15_000 });
  assert.equal(await download.count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
  assert.equal(await page.locator("body").getAttribute("data-wrong-click"), null);
});

test("同一个导出弹窗快速返回失败时也最多重试三次", async t => {
  const page = await setupExportRetry(t, -1, "重试导出", true);
  await assert.rejects(waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, { timeoutMs: 15_000 }),
    { message: "QISHUI_EXPORT_RETRY_EXHAUSTED" });
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
});

async function setupProjectRecovery(t, successOn = -1) {
  const page = await setupExportRetry(t, successOn, "重试导出", true);
  await page.evaluate(() => {
    const url = new URL("/studio/agent?session_id=test&locate_type=music_project", location.origin);
    url.searchParams.set("locate_payload", JSON.stringify({ project_id: "12345" }));
    history.replaceState(null, "", url);
    const failure = document.querySelector("#stage");
    const close = document.createElement("button");
    close.className = "closeButton-test";
    close.textContent = "×";
    close.onclick = () => failure.parentElement.remove();
    const header = document.createElement("div");
    header.className = "dialogHeader-test";
    header.append(close);
    failure.prepend(header);
    document.body.insertAdjacentHTML("beforeend", '<div data-testid="track-volume-slider">音量</div>'.repeat(3) +
      '<button data-audio-control-bar-button-type="export">导出</button>');
    window.renderSplitAudio();
    document.querySelector("[data-audio-control-bar-button-type]").onclick = () => {
      const form = document.createElement("div");
      form.setAttribute("role", "dialog");
      form.setAttribute("aria-modal", "true");
      form.innerHTML = '<div class="songNameSection-test"><input type="text"></div>' +
        '<button value="BasicMixing" aria-pressed="true">轨道合并</button>' +
        '<button value="MixingAIMastering">智能混音</button><button value="AIMastering">母带</button>' +
        '<button role="radio" aria-label="温暖风格">温暖</button><button aria-label="确认导出">确认导出</button>';
      form.querySelectorAll("button").forEach(button => button.onclick = () => {
        if (button.value) form.querySelector('[aria-pressed=true]').setAttribute("aria-pressed", "false");
        button.setAttribute(button.value ? "aria-pressed" : "aria-checked", "true");
      });
      form.lastChild.onclick = () => {
        window.resubmitted = [form.querySelector("input").value, form.querySelector("[aria-pressed=true]")?.value,
          form.querySelector("[aria-checked=true]")?.ariaLabel];
        if (window.failAgain) {
          form.innerHTML = '<div data-export-stage="failure"><div class="dialogHeader-test">' +
            '<button class="closeButton-test">×</button></div><p role="alert">导出失败，请重试</p>' +
            '<button onclick="window.extraClick = true">重试导出</button></div>';
          return;
        }
        form.innerHTML = '<div data-export-stage="progress">为你导出中…</div>';
        setTimeout(() => {
          form.innerHTML = '<div data-testid="agent-export-result-card">重试歌曲</div><button>下载作品</button>';
          form.lastChild.onclick = () => {
            const link = document.createElement("a");
            link.download = "isolated.txt";
            link.href = URL.createObjectURL(new Blob(["export recovery fixture"]));
            link.click();
          };
        }, 900);
      };
      document.body.append(form);
    };
  });
  return page;
}

const recovery = { projectId: "12345", mode: "ai",
  settings: { title: "重试歌曲", exportMode: "ai-mastering", masteringStyle: "warm" } };

test("原工程三次重试失败后复用分轨和原设置，重新提交一次并核对下载卡", async t => {
  const page = await setupProjectRecovery(t);
  let progress = 0;
  const { download } = await waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, {
    recovery, timeoutMs: 15_000, onProgress: () => progress++,
  });
  assert.equal(progress, 1);
  assert.equal(await download.count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
  assert.deepEqual(await page.evaluate(() => window.resubmitted), ["重试歌曲", "AIMastering", "温暖风格"]);
  const file = await saveQishuiEditorExportDownload(page, "重试歌曲", () => {});
  t.after(() => fs.rm(file, { force: true }));
  assert.equal(await fs.readFile(file, "utf8"), "export recovery fixture");
});

test("新版工作区按可见活动标签核对会话和工程，兼容无定位参数的对话地址", async t => {
  const page = await setup(t, '<div data-testid="studio-workspace-tabs">' +
    '<div data-tab-key="project:test:12345" class="tab-test tabActive-test">当前工程</div>' +
    '<div data-tab-key="project:test:23456" class="tab-test">其他工程</div></div>');
  await page.evaluate(() => history.replaceState(null, "", "/studio/agent?session_id=test"));
  assert.equal(await currentQishuiExportProject(page), "12345");
  await page.locator("[class*=tabActive]").evaluate(tab => tab.dataset.tabKey = "project:other:12345");
  await assert.rejects(currentQishuiExportProject(page), { message: "QISHUI_EXPORT_RECOVERY_UNVERIFIED" });
});

test("工程变化时保留失败弹窗并停止兜底提交", async t => {
  const page = await setupProjectRecovery(t);
  await assert.rejects(waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, {
    recovery: { ...recovery, projectId: "54321" }, timeoutMs: 10_000,
  }), { message: "QISHUI_EXPORT_RECOVERY_UNVERIFIED" });
  assert.equal(await page.locator("#stage").count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "0");
  assert.equal(await page.evaluate(() => window.resubmitted), undefined);
});

test("兜底提交再次明确失败时停在原弹窗，不重复提交", async t => {
  const page = await setupProjectRecovery(t);
  await page.evaluate(() => { window.failAgain = true; });
  await assert.rejects(waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, { recovery, timeoutMs: 15_000 }),
    { message: "QISHUI_EXPORT_RETRY_EXHAUSTED" });
  assert.ok(await page.evaluate(() => window.resubmitted));
  assert.equal(await page.evaluate(() => window.extraClick), undefined);
  assert.equal(await page.locator('[data-export-stage=failure]').count(), 1);
});

test("点击重试后原失败界面一直显示时不会重复点击", async t => {
  const page = await setupProjectRecovery(t, 0);
  const before = performance.now();
  await assert.rejects(waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, {
    recovery, timeoutMs: 12_000, retryResponseTimeoutMs: 900,
  }),
    { message: "QISHUI_EXPORT_RETRY_UNCONFIRMED" });
  assert.ok(performance.now() - before < 6_000, "unchanged failure should use the retry response deadline");
  assert.equal(await page.locator("body").getAttribute("data-retries"), "1");
});

test("重试精确激活导出按钮，避开鼠标按下后按钮重绘丢失的点击", async t => {
  const page = await setupExportRetry(t, 1);
  await page.locator("#stage button").evaluate(button => {
    button.addEventListener("pointerdown", () => { button.replaceWith(button.cloneNode(true)); });
  });
  const { download } = await waitForQishuiEditorExportReady(page, "重试歌曲", () => {}, { timeoutMs: 6_000 });
  assert.equal(await download.count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "1");
  assert.equal(await page.locator("body").getAttribute("data-wrong-click"), null);
});

test("对话先显示导出中断时等待延迟挂载的重试导出按钮", async t => {
  const page = await setup(t, '<article class="assistantMessageRow-test" data-agent-message-id="old-failure">' +
    '<div class="songFailedCard-test">导出失败，请重试<button onclick="window.oldClicked = true">重试</button></div></article>');
  await page.evaluate(() => {
    const failure = document.createElement("article");
    failure.className = "assistantMessageRow-test";
    failure.dataset.agentMessageId = "current-failure";
    failure.innerHTML = '<div class="songFailedCard-test">导出过程已中断，请重试</div>';
    document.body.append(failure);
    setTimeout(() => {
      const modal = document.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.innerHTML = '<h2>导出</h2><p role="alert">导出失败，请重试</p><button>重试导出</button>';
      modal.querySelector("button").onclick = () => {
        document.body.dataset.retried = "yes";
        modal.innerHTML = '<h2>导出成功</h2><div data-testid="agent-export-result-card">原歌曲</div><button>下载作品</button>';
      };
      document.body.append(modal);
    }, 850);
  });
  const { download } = await waitForQishuiEditorExportReady(page, "原歌曲", () => {}, {
    beforeExport: new Set(["old", "old-failure"]), timeoutMs: 6_000,
  });
  assert.equal(await download.count(), 1);
  assert.equal(await page.locator("body").getAttribute("data-retried"), "yes");
  assert.equal(await page.evaluate(() => window.oldClicked), undefined);
});

test("AI 回复完成后才点本轮失败卡的重试，累计新回复的重试次数", async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const appendFailure = index => {
      const reply = document.createElement("article");
      reply.className = "assistantMessageRow-test";
      reply.dataset.agentMessageId = "failed-export-" + index;
      reply.innerHTML = '<div class="songFailedCard-test">导出失败，请重试<button>重试</button></div>';
      if (index === 0) {
        reply.setAttribute("aria-busy", "true");
        setTimeout(() => reply.removeAttribute("aria-busy"), 2200);
      }
      reply.querySelector("button").onclick = () => {
        if (reply.hasAttribute("aria-busy")) document.body.dataset.earlyRetry = "1";
        document.body.dataset.retries = String(index + 1);
        appendFailure(index + 1);
      };
      document.body.append(reply);
    };
    appendFailure(0);
  });
  await assert.rejects(waitForQishuiEditorExportReady(page, "原歌曲", () => {}, {
    beforeExport: new Set(["old"]), timeoutMs: 10_000,
  }), { message: "QISHUI_EXPORT_RETRY_EXHAUSTED" });
  assert.equal(await page.locator("body").getAttribute("data-early-retry"), null);
  assert.equal(await page.locator("body").getAttribute("data-retries"), "3");
});
