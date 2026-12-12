import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { contents: 'export * from "./src/main/qishui-studio-page"; export { QishuiStudio } from "./src/main/qishui-studio";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const {
  prepareQishuiCreation, generateQishuiCandidate, openQishuiCandidateRelease,
  prepareQishuiAuthorization, authorizeQishuiRelease, waitForQishuiExportDialogReady,
  findQishuiExportDialog, clickQishuiExportWithReceipt, exportQishuiCandidate, splitQishuiClassicTwoTracks, QishuiStudio,
} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const origin = "https://music.douyin.com";
const studio = `
  <div data-testid="create-mode-buttons">
    <button data-testid="inspiration-mode-button" onclick="mode(false)">灵感创作</button>
    <button data-testid="advanced-mode-button" onclick="mode(true)">专业模式</button>
  </div>
  <div id="simple">
    <textarea placeholder="输入你的灵感，例如：写一首回忆的歌"></textarea>
    <div data-testid="pure-music-switch-toggle"><input type="checkbox" role="switch"></div>
  </div>
  <div id="advanced" hidden>
    <div data-testid="lyric-editor"><div contenteditable="true" style="min-height:20px"></div></div>
    <textarea data-testid="style-prompt-textarea"></textarea>
    <div class="genderSection-fixture"><span>人声性别</span>
      <div role="radio" aria-checked="false" onclick="this.setAttribute('aria-checked','true')">男声</div>
      <div role="radio" aria-checked="false" onclick="this.setAttribute('aria-checked','true')">女声</div>
    </div>
  </div>
  <button data-testid="model-select" onclick="document.querySelector('#models').hidden=false"><span>自动</span></button>
  <div id="models" hidden>
    <input type="checkbox" role="switch" checked aria-label="自动选择模型">
    <div data-testid="model-option-9" onclick="this.parentElement.hidden=true; document.querySelector('[data-testid=model-select] span').textContent='Sodance v3.0'"><span>Sodance v3.0</span></div>
  </div>
  <button data-testid="create-song-button" onclick="generate()">生成歌曲</button>
  <button>来自PC</button>
  <section id="assets"></section>
  <aside class="detailPanel-fixture" id="details" hidden>
    <h2>歌曲详情</h2>
    <p class="infoTitle-fixture" id="detail-title"></p>
    <a id="release"><span>发行全曲</span></a>
  </aside>
  <script>
    function mode(professional) {
      document.querySelector('#simple').hidden = professional;
      document.querySelector('#advanced').hidden = !professional;
    }
    function addCard(id, title, duration) {
      const row = document.createElement('button');
      row.dataset.libraryMaterialId = id;
      row.dataset.title = title;
      row.dataset.duration = duration;
      row.dataset.vid = duration ? 'audio' : '';
      row.textContent = title;
      row.onclick = () => {
        const release = document.querySelector('#release');
        release.href = '/console/complete-publish?title=' + encodeURIComponent(row.dataset.title);
        document.querySelector('#detail-title').textContent = row.dataset.title;
        document.querySelector('#details').hidden = false;
      };
      document.querySelector('#assets').prepend(row);
      return row;
    }
    addCard('301_302', '历史作品', 120000);
    function generate() {
      document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1);
      const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);
      setTimeout(() => {
        for (const [row, title] of [[a, '新歌甲'], [b, '新歌乙']]) {
          row.dataset.title = title;
          row.dataset.duration = '180000';
          row.dataset.vid = 'audio';
          row.textContent = title;
        }
      }, 500);
    }
  </script>`;
const release = title => `
  <input maxlength="200" value="${title}">
  <div class="semi-form-field"><label for="authRegionType">发行范围</label>
    <div role="combobox" onclick="this.nextElementSibling.hidden=false">全球</div>
    <div role="listbox" hidden><div role="option" onclick="this.parentElement.previousElementSibling.textContent=this.textContent;this.parentElement.hidden=true">中国（含港澳台）</div></div>
  </div>
  <div data-release-slot="homeLinks"><label><input type="radio" name="home" checked>关联</label>
    <label><input type="radio" name="home">不关联</label></div>
  <button onclick="document.querySelector('#agreement').hidden=false">发布歌曲</button>
  <div role="dialog" aria-label="歌曲授权确认" id="agreement" hidden>
    <h5>歌曲授权确认</h5>
    <div id="douyin-music-modal-body">本次授权条款</div>
    <label><input type="checkbox" onchange="document.querySelector('#accept').disabled=!this.checked">我已阅读并理解<span>《汽水音乐合作平台授权协议》</span></label>
    <button id="accept" disabled onclick="location.href='/console/review'">同意授权</button>
  </div>`;

async function setup(t, studioPage = studio, releasePage = release) {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const body = url.pathname === "/studio/create" ? studioPage
      : /^\/console\/complete-publish(?:-astra)?$/u.test(url.pathname)
        ? releasePage(url.searchParams.get("title")) : "<h1>已完成作品上传，审核中...</h1>";
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  const page = await context.newPage();
  await page.goto(origin + "/studio/create");
  const accountId = randomUUID();
  return { page, input: { accountId, requestId: randomUUID(), creationMode: "inspiration", inspiration: "测试灵感", style: "测试风格", lyrics: "测试歌词" },
    settings: { accountId, promptTemplateId: null, songType: "instrumental", region: "china", artistLink: "none", voice: "female" },
    guard: () => {} };
}

test("妙响经典模式等确认导出按钮挂载后才进入填写阶段", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.className = "exportModal-test";
    dialog.innerHTML = '<div class="exportTitle-test">导出</div>' +
      '<div class="songNameSection-test"><input type="text"></div>' +
      '<button value="MixingAIMastering">智能混音</button><button value="AIMastering">智能母带</button>';
    document.body.append(dialog);
    setTimeout(() => {
      const confirm = document.createElement("button");
      confirm.setAttribute("aria-label", "确认导出");
      confirm.textContent = "确认导出";
      confirm.disabled = true;
      dialog.append(confirm);
    }, 500);
  });
  const started = Date.now();
  const confirm = await waitForQishuiExportDialogReady(page.locator('[role="dialog"][class*="exportModal"]'), guard);
  assert.ok(Date.now() - started >= 500);
  assert.equal(await confirm.isEnabled(), false, "required export fields may keep the button disabled until filled");
  assert.equal(await page.locator('[class*="songNameSection"] input').inputValue(), "");
});

test("汽水导出弹窗外层类名变化时仍按表单控件识别", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.className = "semi-modal-current";
    dialog.innerHTML = '<div class="exportTitle-current">导出</div>' +
      '<div class="songNameSection-current"><input type="text" value="新项目"></div>' +
      '<button value="MixingAIMastering">智能混音</button>' +
      '<button value="AIMastering">智能母带</button>' +
      '<button aria-label="确认导出">导出</button>';
    document.body.append(dialog);
  });
  const { dialog, confirmExport } = await findQishuiExportDialog(page, guard);
  assert.equal(await dialog.count(), 1);
  assert.equal(await confirmExport.innerText(), "导出");
  assert.equal(await dialog.locator('input[type="text"]').inputValue(), "新项目");
});

test("汽水新版导出标题为 heading 且按钮保留确认标签时等待完整表单", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.className = "agentDialog-current";
    dialog.innerHTML = '<div data-export-stage="settings"><header><h2>导出</h2></header>' +
      '<div class="songNameSection-current"><input type="text" value="新项目"></div>' +
      '<button value="MixingAIMastering">智能混音</button>' +
      '<button value="AIMastering">智能母带</button>' +
      '<button aria-label="确认导出">导出</button></div>';
    document.body.append(dialog);
    setTimeout(() => {
      const settings = dialog.querySelector('[data-export-stage="settings"]');
      settings.insertAdjacentHTML("beforeend", '<label>开始时间<input type="text" value="00:00.0"></label>' +
        '<label>结束时间<input type="text" value="03:11.5"></label>' +
        '<label><input type="checkbox" checked>去除首尾无声片段</label>' +
        '<div>选择模式</div><button value="Merge">轨道合并</button>');
    }, 700);
  });
  const started = Date.now();
  const { confirmExport } = await findQishuiExportDialog(page, guard);
  assert.ok(Date.now() - started >= 1_200, "wait for delayed settings despite the legacy button label");
  assert.equal(await confirmExport.getAttribute("aria-label"), "确认导出");
});

test("导出点击没有请求或页面变化时仅补点一次", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML = '<button aria-label="确认导出">导出</button>';
    document.body.append(dialog);
    let clicks = 0;
    dialog.querySelector("button").addEventListener("click", () => {
      document.body.dataset.exportClicks = String(++clicks);
      if (clicks === 2) dialog.remove();
    });
  });
  const dialog = page.locator('[role="dialog"]');
  await clickQishuiExportWithReceipt(page, dialog, dialog.getByRole("button"), guard,
    async () => await dialog.count() === 0, 500);
  assert.equal(await page.locator("body").getAttribute("data-export-clicks"), "2");
  assert.equal(await dialog.count(), 0);
});

test("导出点击已发请求时不重复点击", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML = '<button aria-label="确认导出">导出</button>';
    document.body.append(dialog);
    dialog.querySelector("button").addEventListener("click", () => {
      document.body.dataset.exportClicks = String(Number(document.body.dataset.exportClicks || "0") + 1);
      void fetch("/studio/export-acceptance-test", { method: "POST" });
    });
  });
  const dialog = page.locator('[role="dialog"]');
  await clickQishuiExportWithReceipt(page, dialog, dialog.getByRole("button"), guard,
    async () => false, 500);
  assert.equal(await page.locator("body").getAttribute("data-export-clicks"), "1");
});

test("导出两次点击均无请求和页面变化时明确停止", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML = '<button aria-label="确认导出">导出</button>';
    document.body.append(dialog);
    dialog.querySelector("button").addEventListener("click", () => {
      document.body.dataset.exportClicks = String(Number(document.body.dataset.exportClicks || "0") + 1);
    });
  });
  const dialog = page.locator('[role="dialog"]');
  await assert.rejects(clickQishuiExportWithReceipt(page, dialog, dialog.getByRole("button"), guard,
    async () => false, 500), /QISHUI_EXPORT_CLICK_NOT_ACCEPTED/);
  assert.equal(await page.locator("body").getAttribute("data-export-clicks"), "2");
});

for (const platform of ["qishui", "fanqie"]) {
  test(`经典新版导出成功后按发布平台完成交接（${platform}）`, async t => {
    const { page, input } = await setup(t);
    let phase = "打开候选编辑器";
    const phases = [];
    const deadline = Date.now() + 20_000;
    const guard = () => { assert.ok(Date.now() < deadline, `经典新版导出等待超时：${phase}`); };
    const title = "测试导出歌名";
    const releaseUrl = `${origin}/console/complete-publish-astra?enter_from=astra&issuedId=${randomUUID()}`;
    await page.evaluate(({ title, releaseUrl }) => {
      const source = document.querySelector('[data-library-material-id="301_302"]');
      source.textContent = "本轮经典候选";
      source.dataset.title = source.textContent;
      const details = document.querySelector("#details");
      const editorButton = document.createElement("button");
      editorButton.textContent = "编辑器";
      details.append(editorButton);
      editorButton.onclick = () => {
        const editor = document.createElement("section");
        editor.innerHTML = '<div data-testid="track-header"><span title="双击重命名">本轮经典候选</span></div>' +
          '<button data-audio-control-bar-button-type="export">发布</button>' +
          '<section class="chatPanel-current" data-parked="false"></section>' +
          '<div style="height:10px" data-testid="track-volume-slider"></div>'.repeat(3);
        document.body.append(editor);
        const trackTitle = editor.querySelector('[title="双击重命名"]');
        trackTitle.ondblclick = () => {
          const field = document.createElement("input");
          field.onkeydown = event => {
            if (event.key === "Enter") {
              trackTitle.textContent = field.value;
              field.remove();
            }
          };
          trackTitle.after(field);
        };
        const conversation = editor.querySelector('[data-parked="false"]');
        const reply = (id, content) => {
          const row = document.createElement("article");
          row.className = "assistantMessageRow-current";
          row.dataset.agentMessageId = id;
          row.innerHTML = content;
          conversation.append(row);
          return row;
        };
        const work = `<div class="projectExportCard-current" aria-label="${title}">` +
          `<span>${title}</span><button aria-label="更多操作">更多</button></div>`;
        reply("historical", `${work}<p>已完成思考，《${title}》旧回复</p>` +
          '<a href="/console/complete-publish-astra?issuedId=obsolete">历史链接</a>')
          .querySelector("button").onclick = () => { document.body.dataset.historicalMore = "clicked"; };
        editor.querySelector('[data-audio-control-bar-button-type="export"]').onclick = () => {
          const modal = document.createElement("div");
          modal.setAttribute("role", "dialog");
          modal.setAttribute("aria-modal", "true");
          modal.innerHTML = '<h2>导出</h2><div class="songNameSection-current"><input type="text"></div>' +
            '<button value="MixingAIMastering" aria-pressed="false">智能混音</button>' +
            '<button value="AIMastering" aria-pressed="false">智能母带</button>' +
            '<div class="masteringStyleSection-current"><div role="radiogroup" aria-label="母带风格选择">' +
            '<button role="radio" aria-label="标准风格" aria-checked="false">标准</button></div></div>' +
            '<button aria-label="确认导出">导出</button>';
          modal.querySelector('button[value="MixingAIMastering"]').onclick = event => event.currentTarget.setAttribute("aria-pressed", "true");
          modal.querySelector('[role="radio"]').onclick = event => event.currentTarget.setAttribute("aria-checked", "true");
          modal.querySelector('[aria-label="确认导出"]').onclick = () => {
            document.body.dataset.exportedTitle = modal.querySelector('input[type="text"]').value;
            document.body.dataset.exportClicks = String(Number(document.body.dataset.exportClicks ?? "0") + 1);
            modal.innerHTML = '<h2>导出</h2><span>98%</span><p>为你导出中，即将完成</p>';
            const row = reply("latest-export", `${work}<p>已为你导出，可在下方卡片中下载作品。</p>` +
              '<button aria-label="下载作品">下载作品</button>');
            row.querySelector('[aria-label="下载作品"]').onclick = () => { document.body.dataset.backgroundDownload = "clicked"; };
            row.querySelector("button").onclick = () => {
              document.body.dataset.currentMore = "clicked";
              const issue = document.createElement("button");
              issue.textContent = "发行歌曲";
              issue.onclick = () => {
                document.body.dataset.issue = "clicked";
                issue.remove();
                const issued = reply("latest-release", `<p>《${title}》的发行链接准备中。</p><a href="${releaseUrl}">查看链接</a>`);
                setTimeout(() => {
                  issued.prepend("已完成思考");
                  document.body.dataset.replyFinished = "true";
                }, 500);
              };
              row.append(issue);
            };
            setTimeout(() => {
              modal.innerHTML = `<h2>导出</h2><p>导出成功</p><div data-testid="agent-export-result-card">${title}</div>` +
                '<button aria-label="关闭导出弹窗">×</button><button hidden>下载作品</button><button>发布作品</button>';
              const [close, download, release] = modal.querySelectorAll("button");
              close.onclick = () => {
                document.body.dataset.exportClosed = "true";
                document.body.dataset.closeBeforeDownloadReady = String(download.hidden);
                modal.remove();
              };
              download.onclick = () => {
                document.body.dataset.downloaded = "true";
                const link = document.createElement("a");
                link.href = URL.createObjectURL(new Blob(["classic export audio"], { type: "audio/mpeg" }));
                link.download = "classic-test.mp3";
                link.click();
              };
              release.onclick = () => { document.body.dataset.modalPublish = "true"; };
              setTimeout(() => { download.hidden = false; }, 1_100);
            }, 1_300);
          };
          document.body.append(modal);
        };
      };
    }, { title, releaseUrl });
    const result = await exportQishuiCandidate(page, { id: "301_302", title: "本轮经典候选" }, title,
      { ...input, publication: { platform }, exportMode: "mixing-mastering", masteringStyle: "standard" }, guard,
      step => { phase = step; phases.push(step); });
    const state = await page.locator("body").evaluate(body => ({ ...body.dataset }));
    assert.equal(state.exportedTitle, title);
    assert.equal(state.exportClicks, "1");
    assert.equal(state.backgroundDownload, undefined);
    assert.ok(phases.includes("export-in-progress"));
    assert.equal(state.modalPublish, undefined);
    assert.equal(state.historicalMore, undefined);
    if (platform === "qishui") {
      assert.deepEqual(result, { releaseUrl });
      assert.equal(state.exportClosed, "true");
      assert.equal(state.closeBeforeDownloadReady, "false");
      assert.equal(state.currentMore, "clicked");
      assert.equal(state.issue, "clicked");
      assert.equal(state.replyFinished, "true");
      assert.equal(state.downloaded, undefined);
      assert.equal(page.url(), `${origin}/studio/create`);
      assert.equal(page.context().pages().length, 1);
    } else {
      t.after(() => rm(result.file, { force: true }));
      assert.equal(await readFile(result.file, "utf8"), "classic export audio");
      assert.equal(result.lyrics, input.lyrics);
      assert.equal(state.downloaded, "true");
      assert.equal(state.currentMore, undefined);
      assert.equal(state.issue, undefined);
    }
  });
}

test("经典模式音轨分离超时只刷新同一编辑器并最多重试三次", async () => {
  let attempts = 0;
  let refreshes = 0;
  await splitQishuiClassicTwoTracks(() => {}, async () => {
    attempts++;
    if (attempts < 4) throw Error("QISHUI_AI_SPLIT_TIMEOUT");
  }, async () => { refreshes++; });
  assert.equal(attempts, 4);
  assert.equal(refreshes, 3);
});

test("经典模式音轨分离三次刷新后仍超时则停止", async () => {
  let attempts = 0;
  let refreshes = 0;
  await assert.rejects(splitQishuiClassicTwoTracks(() => {}, async () => {
    attempts++;
    throw Error("QISHUI_AI_SPLIT_TIMEOUT");
  }, async () => { refreshes++; }), /QISHUI_CLASSIC_SPLIT_TIMEOUT/);
  assert.equal(attempts, 4);
  assert.equal(refreshes, 3);
});

test("经典模式音轨定位错误不会刷新并重提操作", async () => {
  let refreshes = 0;
  await assert.rejects(splitQishuiClassicTwoTracks(() => {}, async () => {
    throw Error("QISHUI_AI_TRACK_CANVAS_AMBIGUOUS");
  }, async () => { refreshes++; }), /QISHUI_AI_TRACK_CANVAS_AMBIGUOUS/);
  assert.equal(refreshes, 0);
});

test("汽水导出弹窗分批挂载时等全部字段稳定后才写歌名", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.className = "exportModal-test";
    dialog.innerHTML = '<div class="exportTitle-test">导出</div>' +
      '<div class="songNameSection-test"><input type="text"></div>';
    document.body.append(dialog);
    setTimeout(() => { dialog.innerHTML += '<label>开始时间</label><label>结束时间</label>' +
      '<label><input type="checkbox" checked>去除首尾无声片段</label><div>选择模式</div>' +
      '<button value="MixingAIMastering">智能混音</button><button value="AIMastering">智能母带</button>' +
      '<button>轨道合并</button>'; }, 650);
    setTimeout(() => { dialog.innerHTML += '<button>导出</button>'; }, 900);
    setTimeout(() => { dialog.querySelectorAll('label')[0].append(document.createElement('input'));
      dialog.querySelectorAll('label')[1].append(document.createElement('input')); }, 1250);
  });
  const started = Date.now();
  const action = await waitForQishuiExportDialogReady(page.locator('[role="dialog"][class*="exportModal"]'), guard);
  assert.ok(Date.now() - started >= 1_900);
  assert.equal(await action.innerText(), "导出");
  assert.equal(await page.locator('[class*="songNameSection"] input').inputValue(), "");
});

test("汽水导出弹窗重复挂载时停止填写", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    for (let index = 0; index < 2; index++) {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.className = "exportModal-test";
      dialog.innerHTML = '<div class="exportTitle-test">导出</div><div class="songNameSection-test"><input type="text"></div>' +
        '<button value="MixingAIMastering">智能混音</button><button value="AIMastering">智能母带</button>' +
        '<button aria-label="确认导出">确认导出</button>';
      document.body.append(dialog);
    }
  });
  await assert.rejects(waitForQishuiExportDialogReady(page.locator('[role="dialog"][class*="exportModal"]'), guard),
    /QISHUI_EXPORT_DIALOG_AMBIGUOUS/);
});

test("旧导出弹窗按钮显示导出但保留确认导出标签时不等待时间字段", async t => {
  const { page, guard } = await setup(t);
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.className = "exportModal-test";
    dialog.innerHTML = '<div class="exportTitle-test">导出</div><div class="songNameSection-test"><input type="text"></div>' +
      '<button value="MixingAIMastering">智能混音</button><button value="AIMastering">智能母带</button>' +
      '<button aria-label="确认导出">导出</button>';
    document.body.append(dialog);
  });
  const action = await waitForQishuiExportDialogReady(page.locator('[role="dialog"][class*="exportModal"]'), guard);
  assert.equal(await action.getAttribute("aria-label"), "确认导出");
});

test("汽水点发布歌曲后三秒并等授权标题出现才交给协议流程", async t => {
  const releasePage = title => release(title).replace("<h5>歌曲授权确认</h5>", "<h5 hidden>歌曲授权确认</h5>")
    .replace('aria-label="歌曲授权确认"', "") + `<script>
    document.querySelector('button').addEventListener('click', () => {
      document.body.dataset.publishAt = String(performance.now());
      setTimeout(() => { document.querySelector('#agreement h5').hidden = false; }, 3500);
    });
  </script>`;
  const { page, settings, guard } = await setup(t, studio, releasePage);
  const title = "等待授权标题";
  await page.goto(origin + "/console/complete-publish?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  const elapsed = await page.evaluate(() => performance.now() - Number(document.body.dataset.publishAt));
  assert.ok(elapsed >= 3_500, `authorization advanced after ${elapsed}ms`);
  assert.equal(await page.locator("#agreement h5").isVisible(), true);
  assert.equal(terms, "本次授权条款");
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

const semiModelMenu = studio.slice(0, studio.indexOf('  <button data-testid="model-select"')) + `
  <div data-testid="model-selection">
    <div role="combobox" aria-disabled="false" aria-expanded="false" aria-controls="semi-select-models"
      aria-haspopup="listbox" aria-label="selected" tabindex="0" data-testid="model-select"
      onclick="this.setAttribute('aria-expanded','true');setTimeout(()=>document.querySelector('#semi-select-models').hidden=false,100)">
      <span class="semi-select-selection-text">自动</span>
    </div>
  </div>
  <div id="semi-select-models" role="listbox" hidden>
    <div role="option"><span>自动</span></div>
    <div role="option"><span>Sway v5.5 预览</span></div>
    <div role="option" onclick="this.parentElement.hidden=true;setTimeout(()=>{
      const picker=document.querySelector('[data-testid=model-select]');
      picker.setAttribute('aria-expanded','false');
      picker.querySelector('span').textContent='Sway v5.5';
    },100)"><span>Sway v5.5</span><small>适合人声</small></div>
  </div>
  <div role="listbox" aria-label="无关弹层">
    <div role="option" onclick="document.body.dataset.otherClicked='1'">Sway v5.5</div>
  </div>` + studio.slice(studio.indexOf('  <button data-testid="create-song-button"'));

test("汽水从官网组合框选择指定模型并等待选中值回显", async t => {
  const { page, input, settings, guard } = await setup(t, semiModelMenu);
  const values = { ...input, creationMode: "professional", model: "Sway v5.5" };
  await prepareQishuiCreation(page, values, { ...settings, songType: "vocal" }, guard);
  assert.equal(await page.getByTestId("model-select").innerText(), "Sway v5.5");
  assert.equal(await page.getByTestId("lyric-editor").innerText(), "测试歌词");
  assert.equal(await page.locator("body").getAttribute("data-other-clicked"), null);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水模型名单同名时停止且保留当前选择", async t => {
  const ambiguous = semiModelMenu.replace('<span>自动</span></div>\n    <div role="option">',
    '<span>Sway v5.5</span></div>\n    <div role="option">');
  const { page, input, settings, guard } = await setup(t, ambiguous);
  await assert.rejects(prepareQishuiCreation(page, { ...input, model: "Sway v5.5" }, settings, guard),
    /QISHUI_STUDIO_MODEL_UNAVAILABLE/);
  assert.equal(await page.getByTestId("model-select").innerText(), "自动");
});

test("汽水首次切换被网页初始化丢弃时，确认专业表单就绪再选模型和填写内容", async t => {
  const initializing = semiModelMenu.replace('onclick="mode(true)"',
    `onclick="if(this.dataset.hydrated) mode(true); else setTimeout(()=>this.dataset.hydrated='true', 200)"`);
  const { page, input, settings, guard } = await setup(t, initializing);
  const lyrics = "第一行\r\n第二行";
  await prepareQishuiCreation(page, { ...input, creationMode: "professional", model: "Sway v5.5", lyrics },
    { ...settings, songType: "vocal" }, guard);
  assert.equal(await page.getByTestId("model-select").innerText(), "Sway v5.5");
  assert.equal(await page.getByTestId("lyric-editor").innerText(), "第一行\n第二行");
  assert.equal(await page.getByTestId("style-prompt-textarea").inputValue(), input.style);
  assert.equal(await page.getByRole("radio", { name: "女声" }).getAttribute("aria-checked"), "true");
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水专业模式等待女声状态回显后再完成填写", async t => {
  const delayed = studio.replace(`onclick="this.setAttribute('aria-checked','true')">女声`,
    `onclick="setTimeout(()=>this.setAttribute('aria-checked','true'), 300)">女声`);
  const { page, input, settings, guard } = await setup(t, delayed);
  await prepareQishuiCreation(page, { ...input, creationMode: "professional" }, { ...settings, songType: "vocal" }, guard);
  assert.equal(await page.getByRole("radio", { name: "女声" }).getAttribute("aria-checked"), "true");
});

test("汽水经典创作模式已打开时等待页面加载，不再点击侧栏或同名标题", async t => {
  const loading = `<div role="button" aria-current="page" data-panel="ai-music-creation"
    onclick="document.body.dataset.reopened='yes'"><span>经典创作模式</span></div>` +
    studio.replace('<div data-testid="create-mode-buttons">', '<div data-testid="create-mode-buttons" hidden>') + `
    <script>setTimeout(()=>{
      const heading=document.createElement('h2');
      heading.textContent='经典创作模式';
      document.body.append(heading);
      document.querySelector('[data-testid=create-mode-buttons]').hidden=false;
    }, 900)</script>`;
  const { page, input, settings, guard } = await setup(t, loading);
  await prepareQishuiCreation(page, input, settings, guard);
  assert.equal(await page.locator("body").getAttribute("data-reopened"), null);
  assert.equal(await page.locator("#simple textarea").inputValue(), input.inspiration);
});

test("汽水灵感创作已选中时等待输入框挂载，兼容残留专业表单", async t => {
  const hydrating = studio.replace('data-testid="inspiration-mode-button" onclick="mode(false)"',
    `data-testid="inspiration-mode-button" class="aiMusicCreationModeButtonsActive-fixture" onclick="document.body.dataset.reclicked='yes'"`)
    .replace('<div id="simple">', '<div id="simple" hidden>')
    .replace('<div id="advanced" hidden>', '<div id="advanced">') + `
    <script>setTimeout(()=>{document.querySelector('#simple').hidden=false;}, 800)</script>`;
  const { page, input, settings, guard } = await setup(t, hydrating);
  await prepareQishuiCreation(page, input, settings, guard);
  assert.equal(await page.locator("body").getAttribute("data-reclicked"), null);
  assert.equal(await page.getByRole("switch").filter({ visible: true }).isChecked(), true);
  assert.equal(await page.locator("#simple textarea").inputValue(), input.inspiration);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水灵感创作确认纯音乐切换完成后再填词稿风格，空作品列表仍可生成", async t => {
  const nativeSwitch = `<div class="semi-switch" data-testid="pure-music-switch-toggle"
    style="width:30px;height:18px;background:#777" onclick="setTimeout(()=>{
      const checkbox=this.querySelector('input'); checkbox.checked=!checkbox.checked;
      checkbox.setAttribute('aria-checked',String(checkbox.checked));
      document.querySelector('#simple textarea').value='';
    },250)"><input type="checkbox" role="switch" class="semi-switch-native-control"
      style="position:absolute;opacity:0;pointer-events:none" aria-checked="false"></div>`;
  const emptyStudio = studio.replace('<div data-testid="pure-music-switch-toggle"><input type="checkbox" role="switch"></div>', nativeSwitch)
    .replace('<div id="advanced" hidden>', '<div id="advanced" hidden><textarea placeholder="输入你的灵感（隐藏编辑器）"></textarea>')
    .replace('<button>来自PC</button>', '<p>期待你的作品</p>')
    .replace("addCard('301_302', '历史作品', 120000);", "");
  const { page, input, settings, guard } = await setup(t, emptyStudio);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  assert.equal(await page.getByRole("switch").isChecked(), true);
  assert.equal(await page.locator("#simple textarea").inputValue(), input.inspiration);
  assert.equal(await page.getByTestId("model-select").innerText(), "自动");
  let submitted = 0;
  await generateQishuiCandidate(page, creation, () => { submitted++; });
  assert.equal(submitted, 1);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
});

test("汽水遇到两个可见灵感输入框时明确报错，并保持未提交", async t => {
  const ambiguous = studio.replace('<div id="simple">',
    '<div id="simple"><textarea placeholder="输入你的灵感（另一个输入框）"></textarea>');
  const { page, input, settings, guard } = await setup(t, ambiguous);
  await assert.rejects(prepareQishuiCreation(page, input, settings, guard), /QISHUI_STUDIO_INSPIRATION_UNVERIFIED/);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水历史候选确认授权后关闭单次执行页面", async t => {
  const { page, input, settings, guard } = await setup(t);
  const checkpoints = [];
  const automation = new QishuiStudio("", async record => { checkpoints.push(record); });
  let opened = 0;
  const open = async () => { opened++; return page; };
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
  await automation.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, open);
  await page.getByRole("dialog", { name: "歌曲授权确认" }).waitFor();
  assert.equal(opened, 1);
  assert.deepEqual(checkpoints.map(record => record.phase), ["releasing"]);
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
  await waitForRound(automation, input.accountId);
  assert.equal(automation.status(input.accountId).state, "authorization");
  const closed = page.waitForEvent("close", { timeout: 7000 });
  automation.authorize(input.accountId, input.requestId);
  await closed;
  await waitForRound(automation, input.accountId);
  assert.equal(automation.status(input.accountId).state, "completed");
  assert.deepEqual(checkpoints.map(record => record.phase), ["releasing", "submitting", "reviewing"]);
});

test("汽水计划接续历史候选，自动提交授权并记录审核回执", async t => {
  const { page, input, settings, guard } = await setup(t);
  const checkpoints = [], runId = randomUUID();
  let checks = 0, opened = 0;
  const open = async () => { opened++; return page; };
  const automation = new QishuiStudio("", async record => { checkpoints.push(record.phase); });
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
  await automation.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, open, undefined, undefined, { runId, check: async () => { checks++; } });
  await page.getByText("已完成作品上传，审核中...", { exact: true }).waitFor({ timeout: 10_000 });
  for (let attempt = 0; attempt < 30 && automation.status(input.accountId)?.state !== "completed"; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(automation.status(input.accountId).state, "completed");
  assert.equal(opened, 1);
  assert.deepEqual(checkpoints, ["releasing", "submitting", "reviewing"]);
  assert.equal(checks, 1);
});

test("汽水计划实际开始时按最新配置校正预开窗口模式", async t => {
  const { page, input, settings, guard } = await setup(t);
  const runId = randomUUID();
  const modes = [];
  const automation = new QishuiStudio("", async () => {});
  await automation.preparePlan(input.accountId, runId, guard, async () => {
    modes.push("background");
    return page;
  });
  automation.start(input, settings, guard, async () => page,
    { runId, check: async () => {} }, "visible", async (_page, mode) => { modes.push(mode); });
  for (let attempt = 0; attempt < 40 && modes.length < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(modes, ["background", "visible"]);
  const closed = page.waitForEvent("close", { timeout: 7000 });
  automation.stopPlan(runId);
  await automation.closePlanPages(runId);
  await closed;
});

test("停止等待作词的汽水计划会关闭本次预先打开的创作页", async t => {
  const { page, input, guard } = await setup(t);
  const runId = randomUUID();
  const automation = new QishuiStudio("", async () => {});
  await automation.preparePlan(input.accountId, runId, guard, async () => page);
  const closed = page.waitForEvent("close");
  automation.stopPlan(runId);
  await closed;
});

test("汽水计划接续多首历史候选，每轮关闭独立发行页并保留用户标签", async t => {
  const studioPage = studio.replace('<a id="release">', '<a id="release" target="_blank">')
    .replace("addCard('301_302', '历史作品', 120000);",
      "addCard('301_302', '历史作品', 120000); addCard('401_402', '第二首历史作品', 120000);");
  const { page, input, settings, guard } = await setup(t, studioPage);
  const context = page.context();
  const runId = randomUUID();
  const automation = new QishuiStudio("", async () => {});
  const userTab = await context.newPage();
  await userTab.goto(origin + "/studio/create");
  async function finishRound(requestId, candidate) {
    await page.bringToFront();
    const popup = page.waitForEvent("popup", { timeout: 12_000 });
    await automation.releaseCandidate(input.accountId, requestId, candidate, settings, guard, async () => page,
      undefined, undefined, { runId, check: async () => {} });
    const releaseTab = await popup;
    await waitForRound(automation, input.accountId);
    assert.equal(automation.status(input.accountId).state, "completed");
    assert.equal(releaseTab.isClosed(), true);
    assert.deepEqual(context.pages(), [page, userTab]);
  }
  await finishRound(input.requestId, { id: "301_302", title: "历史作品" });
  await finishRound(randomUUID(), { id: "401_402", title: "第二首历史作品" });
  await automation.closePlanPages(runId);
  assert.deepEqual(context.pages(), [userTab]);
});

async function waitForRound(automation, accountId) {
  for (let attempt = 0; attempt < 240 && ["candidate_ready", "running"].includes(automation.status(accountId)?.state); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

for (const platform of ["fanqie", "qishui"]) {
  test(`妙响经典模式在歌曲生成后等五秒并确认本曲发行入口就绪（${platform}）`, async t => {
    const loading = studio.replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"')
      .replace('<a id="release"><span>发行全曲</span></a>',
        '<button type="button" onclick="followup()">编辑器</button><a id="release"><span>发布全曲</span></a>')
      .replace('    function generate() {', `    function followup() {
      const release = document.querySelector('#release');
      sessionStorage.setItem('followup', JSON.stringify({
        ready: release.dataset.ready === 'true', title: document.querySelector('#detail-title').textContent,
        candidateDelay: Number(sessionStorage.getItem('candidateDelay')),
      }));
    }
    function generate() {`)
      .replace("      setTimeout(() => {\n        for (const [row, title]", "      setTimeout(() => {\n        window.generatedAt = performance.now();\n        for (const [row, title]")
      .replace("        document.querySelector('#details').hidden = false;", `        document.querySelector('#details').hidden = false;
        sessionStorage.setItem('candidateDelay', String(performance.now() - window.generatedAt));
        document.querySelector('#detail-title').textContent = '历史作品';
        release.dataset.ready = 'false';
        release.onclick = () => followup();
        setTimeout(() => { document.querySelector('#detail-title').textContent = row.dataset.title; }, 450);
        setTimeout(() => { release.dataset.ready = 'true'; }, 850);`);
    const { page, input, settings, guard } = await setup(t, loading);
    const automation = new QishuiStudio("", async () => {});
    const runId = randomUUID();
    automation.start({ ...input, titleA: "测试甲", titleB: "测试乙", publication: { platform } }, settings,
      guard, async () => page, { runId, check: async () => {} }, undefined, undefined, async () => {});
    try {
      const signal = await page.waitForFunction(() => sessionStorage.getItem('followup'), undefined, { timeout: 18_000 })
        .catch(error => { throw Error(`后续入口未触发，任务状态 ${JSON.stringify(automation.status(input.accountId))}`, { cause: error }); });
      const observed = JSON.parse(await signal.jsonValue());
      assert.equal(observed.ready, true);
      assert.match(observed.title, /^新歌[甲乙]$/u);
      assert.ok(observed.candidateDelay >= 5_000, `生成后仅等了 ${observed.candidateDelay}ms`);
    } finally {
      automation.stopPlan(runId);
      await automation.closePlanPages(runId);
    }
  });
}

test("汽水计划接续历史候选在原标签完成同页发行，关闭计划时保留用户标签", async t => {
  const { page, input, settings, guard } = await setup(t);
  const runId = randomUUID();
  const context = page.context();
  const checkpoints = [];
  const automation = new QishuiStudio("", async record => { checkpoints.push(record.phase); });
  const userTab = await context.newPage();
  await userTab.goto(origin + "/studio/create");
  await page.bringToFront();
  await automation.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, async () => page, undefined, undefined, { runId, check: async () => {} });
  await waitForRound(automation, input.accountId);
  const status = automation.status(input.accountId);
  assert.equal(status.state, "completed", `${status.step}: ${status.reason ?? ""}`);
  assert.deepEqual(context.pages(), [page, userTab]);
  assert.match(page.url(), /\/console\/review$/u);
  assert.deepEqual(checkpoints, ["releasing", "submitting", "reviewing"]);
  await automation.closePlanPages(runId);
  assert.deepEqual(context.pages(), [userTab]);
});

test("汽水等原生成队列清空后才提交并识别本轮作品", async t => {
  const busy = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, busy);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await page.evaluate(() => {
    const row = document.createElement("div");
    row.dataset.libraryMaterialId = "390_391";
    row.dataset.duration = "0";
    row.textContent = "旧作品正在生成";
    const progress = document.createElement("span");
    progress.textContent = "0/2首歌曲生成中…";
    document.querySelector("#assets").append(row, progress);
    setTimeout(() => {
      row.dataset.title = "上轮作品";
      row.dataset.duration = "180000";
      row.dataset.vid = "old-audio";
      row.textContent = "上轮作品";
      progress.remove();
    }, 800);
  });
  let submitted = 0;
  const waitStates = [];
  const pair = await generateQishuiCandidate(page, creation, async () => {
    assert.equal(await page.getByText("0/2首歌曲生成中…", { exact: true }).count(), 0);
    submitted++;
  }, true, undefined, waiting => waitStates.push(waiting));
  assert.deepEqual(waitStates, [true, false]);
  assert.equal(submitted, 1);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  assert.deepEqual(pair.map(item => item.id).sort(), ["401_402", "401_403"]);
});

test("汽水提交检查期间出现旧队列时停在点击前且等待可取消", async t => {
  const styled = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings } = await setup(t, styled);
  let stopped = false;
  const creation = await prepareQishuiCreation(page, input, settings, () => {
    if (stopped) throw Error("QISHUI_STUDIO_STOPPED");
  });
  let clickMarked = false;
  await assert.rejects(generateQishuiCandidate(page, creation, () => page.evaluate(() => {
    const progress = document.createElement("div");
    progress.textContent = "0 / 2 首歌曲生成中…";
    document.body.append(progress);
  }), true, () => { clickMarked = true; }, waiting => { stopped = waiting; }),
  { message: "QISHUI_STUDIO_STOPPED" });
  assert.equal(clickMarked, false);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水作品列表刷新时继续等待新生成的两首歌", async t => {
  const refreshing = studio.replace(
    "const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);",
    `const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);
      addCard('300_301', '滚动后出现的旧作品甲', 195000);
      addCard('300_302', '滚动后出现的旧作品乙', 190000);
      const placeholder = document.createElement('div');
      placeholder.textContent = '加载中';
      document.querySelector('#assets').prepend(placeholder);
      setTimeout(() => placeholder.remove(), 180);
      b.hidden = true;
      setTimeout(() => { b.hidden = false; }, 350);`).replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, refreshing);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  let submitted = 0;
  const candidate = await generateQishuiCandidate(page, creation, () => { submitted++; });
  assert.ok(["401_402", "401_403"].includes(candidate.id));
  assert.equal(submitted, 1);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
});

test("汽水提交前清除上次失败通知，本次生成成功不误触发重新作词", async t => {
  const stale = studio.replace('<section id="assets"></section>', `<section id="assets"></section>
    <div class="semi-notification-notice semi-notification-notice-error" role="alert">
      <div class="semi-notification-notice-title">歌曲生成失败</div>
      <div class="semi-notification-notice-content">描述暂不支持生成，请调整后重试</div>
      <button class="semi-notification-notice-icon-close" onclick="this.closest('[role=alert]').remove()">关闭</button>
    </div>`).replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, stale);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  const result = await generateQishuiCandidate(page, creation, guard);
  assert.ok(["401_402", "401_403"].includes(result.id));
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  assert.equal(await page.locator(".semi-notification-notice-error").count(), 0);
});

test("汽水提交后新出现生成失败通知时关闭提示并交给画布重跑", async t => {
  const rejected = studio.replace("function generate() {", `function generate() {
      document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1);
      const toast = document.createElement('div');
      toast.className = 'semi-notification-notice semi-notification-notice-error';
      toast.setAttribute('role', 'alert');
      toast.innerHTML = '<div class="semi-notification-notice-title">歌曲生成失败</div>' +
        '<div class="semi-notification-notice-content">描述暂不支持生成，请调整后重试</div>' +
        '<button class="semi-notification-notice-icon-close" onclick="this.closest(\\'[role=alert]\\').remove()">关闭</button>';
      document.body.append(toast);
      return;`).replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, rejected);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await assert.rejects(generateQishuiCandidate(page, creation, guard), /QISHUI_GENERATION_RETRYABLE_REJECTION/);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  assert.equal(await page.locator(".semi-notification-notice-error").count(), 0);
});

test("汽水明确拒绝生成时关闭控件不可用也保留拒绝结果", async t => {
  const rejected = studio.replace("function generate() {", `function generate() {
      document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1);
      const toast = document.createElement('div');
      toast.className = 'semi-notification-notice-error';
      toast.innerHTML = '<div class="semi-notification-notice-title">歌曲生成失败</div>' +
        '<div>描述暂不支持生成，请调整后重试</div>' +
        '<button class="semi-notification-notice-icon-close" disabled>关闭</button>';
      document.body.append(toast);
      return;`).replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, rejected);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await assert.rejects(generateQishuiCandidate(page, creation, guard), { message: "QISHUI_GENERATION_RETRYABLE_REJECTION" });
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
});

for (const refreshStatus of [200, 503]) test(
  refreshStatus === 200 ? "汽水明确拒绝后刷新原页，再向画布报告可重跑"
    : "汽水明确拒绝后刷新原页失败，保留已拒绝且暂停重跑", async t => {
  const styled = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, styled);
  await page.getByTestId("create-song-button").evaluate(button => {
    button.onclick = () => {
      const toast = document.createElement("div");
      toast.className = "semi-notification-notice-error";
      toast.innerHTML = '<div class="semi-notification-notice-title">歌曲生成失败</div>' +
        '<div>描述暂不支持生成，请调整后重试</div>';
      document.body.append(toast);
    };
  });
  const phases = [];
  const repo = path.resolve(import.meta.dirname, "..");
  const evidenceRoot = path.join(path.dirname(repo), path.basename(repo) + "-build", "qishui-rejection-test");
  await mkdir(evidenceRoot, { recursive: true });
  const automation = new QishuiStudio(evidenceRoot, async record => { phases.push(record.phase); });
  const statesDuringReload = [];
  await page.route(origin + "/studio/create", route => {
    statesDuringReload.push(automation.status(input.accountId)?.state);
    return route.fulfill({ status: refreshStatus, contentType: "text/html; charset=utf-8", body: styled });
  });
  const runId = randomUUID();
  automation.start({ ...input, publication: { platform: "qishui" } }, settings, guard, async () => page,
    { runId, check: async () => {} });
  await waitForRound(automation, input.accountId);
  const result = automation.status(input.accountId);
  assert.equal(result.state, "failed");
  assert.equal(result.reason, refreshStatus === 200 ? "QISHUI_GENERATION_RETRYABLE_REJECTION"
    : "QISHUI_GENERATION_RETRY_REFRESH_FAILED");
  assert.deepEqual(statesDuringReload, ["running"]);
  assert.deepEqual(phases, ["generating"]);
  assert.equal(await page.locator(".semi-notification-notice-error").count(), 0);
  await automation.closePlanPages(runId);
});

test("汽水两首歌曲持续生成超过十五秒后出现失败提示仍重跑画布", async t => {
  const rejected = studio.replace("function generate() {", `function generate() {
      document.body.dataset.sent = String(Number(document.body.dataset.sent || 0) + 1);
      addCard('401_402', '未命名歌曲', 0);
      addCard('401_403', '未命名歌曲', 0);
      setTimeout(() => {
        const toast = document.createElement('div');
        toast.className = 'semi-notification-notice semi-notification-notice-error';
        toast.setAttribute('role', 'alert');
        toast.innerHTML = '<div class="semi-notification-notice-title">歌曲生成失败</div>' +
          '<div class="semi-notification-notice-content">歌曲生成失败，请调整后重试</div>' +
          '<button class="semi-notification-notice-icon-close">关闭</button>';
        toast.querySelector('button').onclick = () => toast.remove();
        document.body.append(toast);
      }, 16_000);
      return;`).replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, rejected);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await assert.rejects(generateQishuiCandidate(page, creation, guard), /QISHUI_GENERATION_RETRYABLE_REJECTION/);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  assert.equal(await page.locator(".semi-notification-notice-error").count(), 0);
});

test("汽水生成按钮中心被浮层挡住时改用按钮内可点击位置", async t => {
  const { page, input, settings, guard } = await setup(t);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await page.getByTestId("create-song-button").evaluate(button => {
    Object.assign(button.style, { position: "fixed", left: "40px", top: "80px", width: "400px", height: "60px", zIndex: "1" });
    const overlay = document.createElement("div");
    Object.assign(overlay.style, { position: "fixed", left: "200px", top: "80px", width: "80px", height: "60px", zIndex: "2" });
    document.body.append(overlay);
  });
  let submitted = 0;
  const candidate = await generateQishuiCandidate(page, creation, () => { submitted++; });
  assert.ok(["新歌甲", "新歌乙"].includes(candidate.title));
  assert.equal(submitted, 1);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
});

test("汽水同时出现两个新的生成批次时停止自动选择", async t => {
  const concurrent = studio.replace(
    "const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);",
    `const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);
      addCard('501_502', '未命名歌曲', 0);
      addCard('501_503', '未命名歌曲', 0);`);
  const { page, input, settings, guard } = await setup(t, concurrent);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await assert.rejects(generateQishuiCandidate(page, creation, guard), /QISHUI_GENERATION_AMBIGUOUS/);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  assert.equal(await page.getByRole("link", { name: "发行全曲" }).count(), 0);
});

test("汽水达到当日生成次数上限时立即返回官网提示并停止等待歌曲", async t => {
  const limited = studio.replace("function generate() {", `function generate() {
      const toast = document.createElement('div');
      toast.className = 'semi-toast-content-text';
      toast.textContent = '今日生成次数已达上限， 明日0点左右重置';
      document.body.append(toast);
      return;`).replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, limited);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  await assert.rejects(generateQishuiCandidate(page, creation, guard), /QISHUI_GENERATION_DAILY_LIMIT/);
  assert.equal(await page.locator('[data-library-material-id]').count(), 1);
  assert.equal(await page.getByText('今日生成次数已达上限， 明日0点左右重置', { exact: true }).count(), 1);
});

test("汽水开始生成前已显示每日次数上限时不标记请求已提交", async t => {
  const limited = studio.replace('<section id="assets"></section>',
    '<section id="assets"></section><div>今日生成次数已达上限， 明日0点左右重置</div>');
  const { page, input, settings, guard } = await setup(t, limited);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  let submitted = 0;
  await assert.rejects(generateQishuiCandidate(page, creation, () => { submitted++; }), /QISHUI_GENERATION_DAILY_LIMIT/);
  assert.equal(submitted, 0);
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水灵感创作只发行本次候选，授权内容被修改时停止提交", async t => {
  const { page, input, settings, guard } = await setup(t);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  assert.equal(await page.getByRole("switch").filter({ visible: true }).isChecked(), true);
  assert.equal(await page.getByTestId("model-select").innerText(), "自动");
  const candidate = await generateQishuiCandidate(page, creation, guard);
  assert.ok(["新歌甲", "新歌乙"].includes(candidate.title));
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
  const target = await openQishuiCandidateRelease(page, candidate, creation, guard, guard);
  const terms = await prepareQishuiAuthorization(target, candidate.title, settings, guard);
  assert.equal(await target.getByRole("radio", { name: "不关联" }).isChecked(), true);
  assert.equal(await target.getByRole("combobox").innerText(), "中国（含港澳台）");
  assert.equal(await target.getByRole("checkbox").isChecked(), false);
  const body = target.locator("#douyin-music-modal-body");
  await body.evaluate(element => { element.textContent = "另一份授权"; });
  await assert.rejects(authorizeQishuiRelease(target, candidate.title, terms, settings, guard, guard), /QISHUI_AUTHORIZATION_CHANGED/);
  assert.equal(await target.getByRole("checkbox").isChecked(), false);
  await body.evaluate((element, text) => { element.textContent = text; }, terms);
  const range = target.getByRole("combobox");
  await range.evaluate(element => { element.textContent = "全球"; });
  await assert.rejects(authorizeQishuiRelease(target, candidate.title, terms, settings, guard, guard), /QISHUI_REGION_UNVERIFIED/);
  await range.evaluate(element => { element.textContent = "中国（含港澳台）"; });
  await authorizeQishuiRelease(target, candidate.title, terms, settings, guard, guard);
  assert.equal(new URL(target.url()).pathname, "/console/review");
});

for (const delayMs of [120, 5_700]) test(
  `汽水发布后 ${delayMs} 毫秒的截断提示只在五秒内触发画布重跑`, async t => {
  const { page, settings, guard } = await setup(t, studio, title => release(title).replace(
    '<button onclick="document.querySelector(\'#agreement\').hidden=false">发布歌曲</button>',
    `<button id="publish"><span>发布歌曲</span></button><script>
      document.getElementById("publish").onclick = () => {
        document.body.dataset.publishClicks = String(Number(document.body.dataset.publishClicks || 0) + 1);
        setTimeout(() => {
          const rejection = document.createElement("div");
          rejection.textContent = "音频结尾有明显截断感，请调整淡出效果后重新上传";
          document.body.append(rejection);
        }, ${delayMs});
      };
    </script>`));
  const candidate = { id: "301_302", title: "历史作品" };
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  const expected = delayMs < 5_000 ? "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE" : "QISHUI_RELEASE_AUDIO_CUTOFF";
  await assert.rejects(prepareQishuiAuthorization(target, candidate.title, settings, guard, undefined, true),
    { message: expected });
  assert.equal(await target.locator("body").getAttribute("data-publish-clicks"), "1");
});

test("汽水计划接续历史候选遇到发布截断时报告明确拒绝", async t => {
  const { page, input, settings, guard } = await setup(t, studio, title => release(title).replace(
    '<button onclick="document.querySelector(\'#agreement\').hidden=false">发布歌曲</button>',
    `<button onclick="document.querySelector('#cutoff').hidden=false"><span>发布歌曲</span></button>
     <div hidden id="cutoff">音频结尾有明显截断感，请调整淡出效果后重新上传</div>`));
  const repo = path.resolve(import.meta.dirname, "..");
  const evidenceRoot = path.join(path.dirname(repo), path.basename(repo) + "-build", "qishui-rejection-test");
  await mkdir(evidenceRoot, { recursive: true });
  const phases = [];
  const automation = new QishuiStudio(evidenceRoot, async record => { phases.push(record.phase); });
  const runId = randomUUID();
  let releaseNavigations = 0;
  page.context().on("request", request => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === "/console/complete-publish")
      releaseNavigations++;
  });
  await automation.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, async () => page, undefined, undefined, { runId, check: async () => {} });
  await waitForRound(automation, input.accountId);
  const result = automation.status(input.accountId);
  assert.equal(result.state, "failed");
  assert.equal(result.reason, "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE");
  assert.equal(releaseNavigations, 1);
  assert.deepEqual(phases, ["releasing"]);
  assert.ok(result.screenshotId);
  await automation.closePlanPages(runId);
});

test("汽水发行关闭遮挡按钮的收藏提示，只点击本曲详情中的入口", async t => {
  const { page, settings, guard } = await setup(t);
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(() => {
    const details = document.querySelector("#details");
    details.style.cssText = "position: fixed; right: 24px; bottom: 24px; width: 300px;";
    const unrelated = document.createElement("button");
    unrelated.textContent = "发行全曲";
    unrelated.onclick = () => { document.body.dataset.wrongRelease = "1"; };
    document.body.append(unrelated);
    document.querySelector("#assets button").addEventListener("click", () => {
      const reminder = document.createElement("div");
      reminder.className = "floating-feedback";
      reminder.style.cssText = "position: fixed; right: 24px; bottom: 24px; z-index: 1999; width: 300px; height: 180px; background: gray;";
      reminder.innerHTML = '<h3 class="floating-feedback-title">收藏汽水音乐，随时回来创作吧～</h3>' +
        '<label><input type="checkbox">不再提醒</label>' +
        '<button class="floating-feedback-confirm-button">我知道了</button>';
      reminder.querySelector("button").onclick = () => {
        if (!reminder.querySelector("input").checked) sessionStorage.setItem("reminderDismissed", "1");
        reminder.remove();
      };
      document.body.append(reminder);
    });
  });
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(await target.evaluate(() => sessionStorage.getItem("reminderDismissed")), "1");
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
  await prepareQishuiAuthorization(target, candidate.title, settings, guard);
  assert.equal(await target.getByRole("checkbox").isChecked(), false);
});

test("汽水发行全曲入口被推荐问卷遮挡时先关闭问卷再继续", async t => {
  const { page, guard } = await setup(t);
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(() => {
    document.querySelector("#details").style.cssText = "position:fixed;right:24px;bottom:24px;width:300px";
    const survey = document.createElement("div");
    survey.className = "athena-survey-widget athena-survey-nps";
    survey.style.cssText = "position:fixed;right:24px;bottom:24px;width:300px;height:260px;z-index:999;background:white";
    survey.innerHTML = '<div class="athena-widget-close-icon" style="position:absolute;right:8px;top:8px">×</div>' +
      '<p>你愿意向音乐创作者及爱好者推荐我们的AI工具吗?</p>';
    survey.querySelector(".athena-widget-close-icon").onclick = () => survey.remove();
    document.body.append(survey);
  });

  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(await page.getByText(/你愿意向音乐创作者及爱好者推荐我们的AI工具吗/u).count(), 0);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
});

test("汽水推荐问卷未遮挡发行入口时保留问卷", async t => {
  const studioPage = studio.replace('<a id="release">', '<a id="release" target="_blank">');
  const { page, guard } = await setup(t, studioPage);
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(() => {
    document.querySelector("#details").style.cssText = "position:fixed;right:24px;bottom:24px;width:300px";
    const survey = document.createElement("div");
    survey.className = "athena-survey-widget athena-survey-nps";
    survey.style.cssText = "position:fixed;left:24px;top:24px;width:300px;height:260px;z-index:999;background:white";
    survey.innerHTML = '<div class="athena-widget-close-icon" style="position:absolute;right:8px;top:8px">×</div>' +
      '<p>你愿意向音乐创作者及爱好者推荐我们的AI工具吗?</p>';
    survey.querySelector(".athena-widget-close-icon").onclick = () => survey.remove();
    document.querySelector("#assets button").addEventListener("click", () => document.body.append(survey), { once: true });
  });

  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(await page.locator(".athena-survey-widget").isVisible(), true);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
});

test("汽水从候选歌名区域打开详情，点击命中卡片也能避开遮挡和同名旧作品", async t => {
  const { page, guard } = await setup(t);
  const candidate = { id: "501_502", title: "红妆戏山河" };
  await page.evaluate(({ id, title }) => {
    const historical = addCard('301_303', title, 180000);
    historical.onclick = () => { sessionStorage.setItem('wrongSong', '1'); };
    const generated = addCard(id, title, 275000);
    const card = document.createElement('div');
    for (const {name, value} of generated.attributes) card.setAttribute(name, value);
    card.onclick = generated.onclick;
    generated.replaceWith(card);
    document.querySelector('#assets').style.cssText = 'display:grid;width:700px';
    card.style.cssText = 'text-align:left;height:80px';
    card.innerHTML = '<span class="titleRow-test" style="pointer-events:none"><span>' + title + '</span></span>';
    card.style.border = '3px solid transparent';
    const bounds = card.getBoundingClientRect();
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;z-index:100;left:' + (bounds.left + 200) +
      'px;top:' + bounds.top + 'px;width:400px;height:80px;';
    document.body.append(overlay);
  }, candidate);
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
  assert.equal(await target.evaluate(() => sessionStorage.getItem("wrongSong")), null);
});

test("汽水候选卡片换版时等待重复的同 ID 卡片收敛", async t => {
  const { page, guard } = await setup(t);
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(() => {
    const card = document.querySelector('#assets button');
    const duplicate = card.cloneNode(true);
    duplicate.dataset.title = '未命名歌曲';
    duplicate.addEventListener('click', () => { throw Error('占位卡片不可点击'); });
    card.before(duplicate);
    setTimeout(() => duplicate.remove(), 800);
  });
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
});

test("汽水歌名中心被遮挡时仍从原卡片打开静泉养息，不触发更多菜单", async t => {
  const { page, guard } = await setup(t);
  const candidate = { id: "723766_731634", title: "静泉养息" };
  await page.evaluate(({ id, title }) => {
    const duplicate = addCard('123_456', title, 280000);
    duplicate.onclick = () => sessionStorage.setItem('wrongSong', '1');
    const generated = addCard(id, title, 288400);
    const card = document.createElement('div');
    for (const { name, value } of generated.attributes) card.setAttribute(name, value);
    card.className = 'libraryItemWrapper-fixture clickable-fixture';
    card.style.cssText = 'display:flex;align-items:center;gap:12px;width:700px;height:88px';
    card.onclick = generated.onclick;
    card.innerHTML = '<div class="coverWrapper-fixture" style="width:64px;height:64px"></div>' +
      '<div class="textWrapper-fixture"><div class="titleRow-fixture"><span class="semi-typography"><span>' +
      title + '</span></span></div><div class="durationRow-fixture">04:48</div></div>' +
      '<div class="buttonsWrapper-fixture" style="margin-left:auto"><button>...</button></div>';
    generated.replaceWith(card);
    card.querySelector('button').onclick = event => {
      event.stopPropagation();
      sessionStorage.setItem('clickedMenu', '1');
    };
    const label = card.querySelector('.titleRow-fixture');
    const bounds = label.getBoundingClientRect();
    const overlay = document.createElement('div');
    overlay.style.cssText = `position:fixed;z-index:100;left:${bounds.left}px;top:${bounds.top}px;` +
      `width:${bounds.width}px;height:${bounds.height}px`;
    document.body.append(overlay);
  }, candidate);
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
  assert.equal(await target.evaluate(() => sessionStorage.getItem("wrongSong")), null);
  assert.equal(await target.evaluate(() => sessionStorage.getItem("clickedMenu")), null);
});

test("汽水进入歌名已核对的新发行页时允许发行设置尚未挂载", async t => {
  const studioPage = studio.replace("'/console/complete-publish?title='", "'/console/complete-publish-astra?title='")
    .replace('<a id="release">', '<a id="release" target="_blank">');
  const { page, guard } = await setup(t, studioPage, title =>
    `<h1>发布全曲</h1><section data-step-panel="songs"><div data-song="0">
      <div data-field="songs.0.title"><input value="${title}"></div></div></section>`);
  const candidate = { id: "301_302", title: "历史作品" };
  const opened = [];
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, popup => opened.push(popup));
  assert.deepEqual(opened, [target]);
  assert.notEqual(target, page);
  assert.equal(new URL(target.url()).pathname, "/console/complete-publish-astra");
  assert.equal(await target.getByRole("button", { name: "发布设置" }).count(), 0);
});

test("汽水发行只接管歌名匹配的官方发行新窗口", async t => {
  const { page, guard } = await setup(t);
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(() => {
    const otherForm = document.createElement("div");
    otherForm.innerHTML = '<input maxlength="200" value="另一首歌">' +
      '<div class="semi-form-field"><label for="authRegionType">发行范围</label><div role="combobox">全球</div></div>';
    document.body.append(otherForm);
    document.querySelector("#release").addEventListener("click", event => {
      event.preventDefault();
      window.open(event.currentTarget.href, "_blank");
    });
  });
  const opened = [];
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, popup => opened.push(popup));
  assert.deepEqual(opened, [target]);
  assert.notEqual(target, page);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
});

const astraRelease = (title, clipTitle = title) => release(title)
  .replace(`<input maxlength="200" value="${title}">`,
    `<h1>发布全曲</h1><nav data-step-nav="true">
      <button data-nav-step="songs" data-status="complete" onclick="openUploadPanel()">上传歌曲</button>
      <button data-nav-step="authInfo" onclick="openReleaseSettings()">
        <span role="img" aria-label="tick_circle"></span><span>发布设置</span>
      </button>
      </nav>
      <section data-step-panel="songs"><button data-section-toggle="songs" onclick="openUploadPanel()">上传歌曲</button>
      <div id="upload-details" hidden><div data-song="0" data-song-started="true">
        <div data-field="songs.0.audios"><div data-audio-row="full">
          <div class="CB0O9"><svg class="yT8Of"></svg></div><span data-popupid="full-title">${title}</span>
        </div></div>
        <div data-field="songs.0.title">歌曲标题<input maxlength="200" value="${title}"></div>
      </div></div></section>
      <section data-step-panel="authInfo"><button data-section-toggle="authInfo">发布设置</button>
      <div data-settings-card="clips"><div data-clips-slot="true">
        <div data-empty="false">音频片段</div>
        <div data-audio-row="clips"><div data-variant="filled">
          <div class="CB0O9"><svg class="yT8Of"></svg></div>
          <span data-popupid="clip-title">${clipTitle}</span><span>(剪辑版)</span>
        </div></div>
      </div></div>
      <script>
        function openUploadPanel() {
          document.body.dataset.uploadOpened = "1";
          document.querySelector("#upload-details").hidden = false;
        }
        function openReleaseSettings() {
          document.body.dataset.settingsOpened = "1";
          const settings = document.querySelector('[data-step-panel="authInfo"]');
          settings.hidden = false;
          settings.scrollIntoView();
        }
      </script>`)
  .replace('<button onclick="document.querySelector(\'#agreement\').hidden=false">',
    '</section><button data-action="submit" data-ready="true" onclick="document.querySelector(\'#agreement\').hidden=false">');

test("汽水发布按钮中心有遮挡时点同一按钮的可用区域，且只打开一次授权", async t => {
  const { page, settings, guard } = await setup(t, studio, astraRelease);
  const title = "水羽沉眠";
  const releaseUrl = new URL("/console/complete-publish-astra", origin);
  releaseUrl.searchParams.set("title", title);
  await page.goto(releaseUrl.href);
  await page.evaluate(() => {
    const button = document.querySelector('[data-action="submit"]');
    button.style.cssText = 'position:fixed;left:40%;bottom:20px;width:240px;height:40px';
    const { left, top, width, height } = button.getBoundingClientRect();
    const overlay = document.createElement('div');
    overlay.style.cssText = `position:fixed;z-index:100;left:${left + width / 2 - 12}px;top:${top}px;width:24px;height:${height}px`;
    document.body.append(overlay);
    button.addEventListener('click', () => { document.body.dataset.releaseClicks = String(Number(document.body.dataset.releaseClicks || 0) + 1); });
  });
  assert.equal(await prepareQishuiAuthorization(page, title, { ...settings, region: "global" }, guard), "本次授权条款");
  assert.equal(await page.locator("body").getAttribute("data-release-clicks"), "1");
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

test("汽水从上半页直达发布设置，只操作发布设置入口", async t => {
  const studioPage = studio.replace("'/console/complete-publish?title='", "'/console/complete-publish-astra?title='")
    .replace('<a id="release">', '<a id="release" target="_blank">');
  const releasePage = title => astraRelease(title)
    .replace('<section data-step-panel="songs">', '<section data-step-panel="songs" style="min-height:150vh">')
    .replace('<section data-step-panel="authInfo">', '<section data-step-panel="authInfo" hidden>');
  const { page, settings, guard } = await setup(t, studioPage, releasePage);
  const candidate = { id: "301_302", title: "历史作品" };
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
  assert.equal(await target.locator('[data-step-panel="authInfo"]').isVisible(), false);
  await prepareQishuiAuthorization(target, candidate.title, settings, guard);
  const body = target.locator("body");
  assert.equal(await body.getAttribute("data-settings-opened"), "1");
  assert.equal(await body.getAttribute("data-upload-opened"), null);
  assert.equal(await target.locator('[data-field="songs.0.title"] input').inputValue(), candidate.title);
  assert.equal(await target.getByRole("checkbox").isChecked(), false);
});

for (const settingsOpen of [true, false]) {
  test(`汽水侧栏导航不可用时${settingsOpen ? "沿用已展开的发布设置" : "使用设置区自己的展开按钮"}`, async t => {
    const { page, settings } = await setup(t, studio, astraRelease);
    const title = "深潭沉眠";
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    await page.evaluate(settingsOpen => {
      const nav = document.querySelector('[data-nav-step="authInfo"]');
      nav.hidden = true;
      const panel = document.querySelector('[data-step-panel="authInfo"]');
      const toggle = panel.querySelector('[data-section-toggle="authInfo"]');
      if (!settingsOpen) {
        for (const element of [...panel.children]) {
          if (element !== toggle && element.tagName !== "SCRIPT") element.hidden = true;
        }
        toggle.setAttribute("aria-expanded", "false");
        toggle.onclick = () => {
          for (const element of panel.children) element.hidden = false;
          toggle.setAttribute("aria-expanded", "true");
          document.body.dataset.settingsOpened = "1";
        };
      }
    }, settingsOpen);
    const finishBy = Date.now() + 7500;
    assert.equal(await prepareQishuiAuthorization(page, title, settings, () => {
      if (Date.now() > finishBy) throw Error("TEST_RELEASE_SETTINGS_NOT_REACHED");
    }), "本次授权条款");
    const body = page.locator("body");
    assert.equal(await body.getAttribute("data-settings-opened"), settingsOpen ? null : "1");
    assert.equal(await body.getAttribute("data-upload-opened"), null);
    assert.equal(await page.getByRole("checkbox").isChecked(), false);
  });
}

test("汽水忽略发布后的临时音频标记，等授权弹窗和条款就绪后再继续", async t => {
  const releasePage = title => astraRelease(title).split('<div role="dialog"')[0]
    .replace('onclick="document.querySelector(\'#agreement\').hidden=false"', "") + `
    <div role="dialog" aria-modal="true" aria-labelledby="agreement-title" id="agreement" hidden>
      <h5 id="agreement-title">歌曲授权确认</h5>
      <div id="douyin-music-modal-body"></div>
      <span class="douyin-music-checkbox">
        <span class="douyin-music-checkbox-inner">
          <input type="checkbox" style="opacity:0" aria-labelledby="agreement-ack">
          <span class="douyin-music-checkbox-inner-display" onclick="selectConsent()">□</span>
        </span>
        <span id="agreement-ack">我已阅读并理解<span onclick="document.body.dataset.linkOpened='1'">《汽水音乐合作平台授权协议》</span></span>
      </span>
      <button id="accept" aria-disabled="true" onclick="submitAgreement()">同意授权</button>
    </div>
    <div id="review" hidden>已完成作品上传, 审核中...</div>
    <script>
      document.querySelector('[data-action="submit"]').addEventListener("click", () => {
        const step = document.querySelector('[data-nav-step="songs"]');
        const audio = document.querySelector('[data-field="songs.0.audios"]');
        document.body.dataset.publishClicks = String(Number(document.body.dataset.publishClicks || 0) + 1);
        step.dataset.status = "error";
        audio.insertAdjacentHTML("beforeend", '<div role="alert"> </div>');
        setTimeout(() => {
          document.querySelector("#agreement").hidden = false;
        }, 950);
        setTimeout(() => {
          document.querySelector("#douyin-music-modal-body").textContent = "本次歌曲授权条款";
          step.dataset.status = "complete";
          audio.querySelector('[role="alert"]').remove();
        }, 1550);
      });
      function selectConsent() {
        document.querySelector('[type="checkbox"]').checked = true;
        document.querySelector("#accept").setAttribute("aria-disabled", "false");
      }
      function submitAgreement() {
        if (document.querySelector("#accept").getAttribute("aria-disabled") === "true") return;
        document.body.dataset.submissions = String(Number(document.body.dataset.submissions || 0) + 1);
        document.querySelector("#agreement").hidden = true;
        setTimeout(() => { document.querySelector("#review").hidden = false; }, 800);
      }
    </script>`;
  const { page, settings, guard } = await setup(t, studio, releasePage);
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const steps = [];
  const terms = await prepareQishuiAuthorization(page, title, settings, guard, step => steps.push(step));
  assert.deepEqual(steps, ["opening-release-settings", "waiting-release-data", "filling-release", "waiting-authorization"]);
  assert.equal(await page.locator("body").getAttribute("data-publish-clicks"), "1");
  const checkbox = page.getByRole("checkbox", { name: /我已阅读并理解/u });
  assert.equal(terms, "本次歌曲授权条款");
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await page.locator("#review").isVisible(), false);
  await authorizeQishuiRelease(page, title, terms, settings, guard, async () => {
    assert.equal(await checkbox.isChecked(), true);
    assert.equal(await page.locator("body").getAttribute("data-submissions"), null);
  });
  assert.equal(await page.locator("#review").isVisible(), true);
  assert.equal(await page.locator("body").getAttribute("data-submissions"), "1");
  assert.equal(await page.locator("body").getAttribute("data-link-opened"), null);
});

for (const [noticeTiming, label] of [
  ["initial", "打开页面即出现上新提示"],
  ["late", "打开发行范围后才出现上新提示"],
  ["absent", "无上新提示"],
]) {
  test(`汽水新版发行页${label}时核对已折叠的预填歌名并进入授权确认`, async t => {
    const studioPage = studio.replace("'/console/complete-publish?title='", "'/console/complete-publish-astra?title='")
      .replace('<a id="release">', '<a id="release" target="_blank">');
    const releasePage = title => astraRelease(title) + (noticeTiming === "absent" ? "" : `
      <div ${noticeTiming === "late" ? "hidden" : ""} style="position:fixed;inset:0;background:#0008;z-index:999" id="notice">
        <div role="dialog" aria-modal="true" class="douyin-music-modal-content"
          style="position:absolute;left:30%;top:30%;background:white;padding:16px">
          <h2>数据中心上新啦！</h2>
          ${noticeTiming === "initial" ? `<button class="douyin-music-modal-close" aria-label="close"
            onclick="document.body.dataset.noticeClosed='close';document.querySelector('#notice').remove()">×</button>` : ""}
          <button onclick="document.body.dataset.noticeClosed='acknowledge';document.querySelector('#notice').remove()">知道了</button>
          <button onclick="location.href='/console/data-center'">去查看</button>
        </div>
      </div>
      ${noticeTiming === "late" ? `<script>
        document.querySelector('[role=combobox]').addEventListener("click", () => {
          document.querySelector("#notice").hidden = false;
        }, { once: true });
      </script>` : ""}`);
    const { page, settings, guard } = await setup(t, studioPage, releasePage);
    const candidate = { id: "301_302", title: "历史作品" };
    const target = await openQishuiCandidateRelease(page, candidate, guard, guard, guard);
    assert.notEqual(target, page);
    assert.equal(new URL(target.url()).pathname, "/console/complete-publish-astra");
    assert.equal(await target.locator("#notice").isVisible(), false);
    const title = target.locator('[data-field="songs.0.title"] input');
    assert.equal(await title.isVisible(), false);
    const terms = await prepareQishuiAuthorization(target, candidate.title, settings, guard);
    assert.equal(terms, "本次授权条款");
    assert.equal(await target.locator("body").getAttribute("data-settings-opened"), null);
    const expectedDismissal = { initial: "close", late: "acknowledge", absent: null };
    assert.equal(await target.locator("body").getAttribute("data-notice-closed"), expectedDismissal[noticeTiming]);
    assert.equal(await target.locator("body").getAttribute("data-upload-opened"), null);
    assert.equal(await title.isVisible(), false);
    assert.equal(await title.inputValue(), candidate.title);
    assert.equal(await target.getByRole("checkbox").isChecked(), false);
    await title.evaluate(input => { input.value = "另一首歌"; });
    await assert.rejects(authorizeQishuiRelease(target, candidate.title, terms, settings, guard, guard), /QISHUI_RELEASE_SONG_MISMATCH/);
  });
}

for (const lastAudio of ["完整版音频", "音频片段"]) {
  test(`汽水等待两处音频实际就绪再设置发行范围和主页关联，最后加载${lastAudio}`, async t => {
    const { page, settings, guard } = await setup(t, studio, title => astraRelease(title, "上一首歌"));
    const title = "红妆唱山河";
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    await page.evaluate(({ song, lastAudio }) => {
      const events = [];
      const log = name => {
        events.push(name);
        document.body.dataset.events = events.join(",");
      };
      const clips = document.querySelector("[data-clips-slot]");
      const fullAudio = document.querySelector('[data-audio-row="full"]');
      const clipRow = clips.querySelector('[data-audio-row="clips"]');
      const publish = document.querySelector('[data-action="submit"]');
      for (const row of [fullAudio, clipRow]) {
        row.querySelector(".CB0O9").innerHTML = '<span class="D91e_" aria-hidden="true"></span>';
        row.insertAdjacentHTML("beforeend", '<div class="if_yu"><div class="a3SHG" style="width:97%"></div></div>');
      }
      clips.setAttribute("aria-busy", "true");
      publish.dataset.ready = "false";
      document.querySelector('[role="combobox"]').addEventListener("click", () => log("发行范围"));
      document.querySelector('[data-release-slot="homeLinks"]').addEventListener("change", () => {
        log("主页关联");
        setTimeout(() => {
          publish.dataset.ready = "true";
          log("发布就绪");
        }, 1200);
      });
      publish.addEventListener("click", () => log("发布歌曲"));
      setTimeout(() => {
        clips.querySelector('[data-popupid="clip-title"]').textContent = song;
        clips.removeAttribute("aria-busy");
        log("表单已显示");
      }, 1200);
      for (const [row, label] of [[fullAudio, "完整版音频"], [clipRow, "音频片段"]]) {
        setTimeout(() => {
          row.querySelector(".CB0O9").innerHTML = '<svg class="yT8Of"></svg>';
          row.querySelector(".if_yu").remove();
          log(label);
        }, label === lastAudio ? 3600 : 1900);
      }
    }, { song: title, lastAudio });
    const terms = await prepareQishuiAuthorization(page, title, settings, guard);
    assert.equal(terms, "本次授权条款");
    const firstAudio = lastAudio === "完整版音频" ? "音频片段" : "完整版音频";
    assert.equal(await page.locator("body").getAttribute("data-events"),
      `表单已显示,${firstAudio},${lastAudio},发行范围,主页关联,发布就绪,发布歌曲`);
    assert.equal(await page.locator("body").getAttribute("data-upload-opened"), null);
    const prefilledTitle = page.locator('[data-field="songs.0.title"] input');
    assert.equal(await prefilledTitle.isVisible(), false);
    assert.equal(await prefilledTitle.inputValue(), title);
    assert.equal(await page.getByRole("checkbox").isChecked(), false);
  });
}

for (const [scenario, reason] of [
  ["发布前", "QISHUI_RELEASE_PREFILLED_AUDIO_INVALID"],
  ["弹窗超时且保留校验错误", "QISHUI_RELEASE_PREFILLED_AUDIO_INVALID"],
  ["弹窗超时且没有校验错误", "QISHUI_AUTHORIZATION_DIALOG_TIMEOUT"],
]) {
  test(`汽水${scenario}时保留失败原因且不重复提交`, async t => {
    const alreadyInvalid = scenario === "发布前";
    const postClickError = scenario === "弹窗超时且保留校验错误";
    const releasePage = title => astraRelease(title).replace(
      `onclick="document.querySelector('#agreement').hidden=false"`,
      `onclick="${postClickError ? "showAudioValidationError();" : ""} document.body.dataset.published = '1'"`,
    ) + `<script>
      function showAudioValidationError() {
        document.querySelector('[data-nav-step="songs"]').dataset.status = "error";
        document.querySelector('[data-field="songs.0.audios"]')
          .insertAdjacentHTML("beforeend", '<div role="alert"> </div>');
      }
      ${alreadyInvalid ? "showAudioValidationError();" : ""}
    </script>`;
    const { page, settings } = await setup(t, studio, releasePage);
    const title = "线绕千匝";
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await assert.rejects(prepareQishuiAuthorization(page, title, settings, () => {}, step => {
      if (step === "waiting-authorization") setImmediate(() => t.mock.timers.setTime(Date.now() + 90_001));
    }), { message: reason });
    const body = page.locator("body");
    assert.equal(await body.getAttribute("data-published"), alreadyInvalid ? null : "1");
    assert.equal(await body.getAttribute("data-upload-opened"), null);
    assert.equal(await page.locator("#upload-details").isVisible(), false);
    assert.equal(await page.getByRole("dialog", { name: "歌曲授权确认" }).isVisible(), false);
  });
}

test("汽水专业模式能选择模型和人声，纯音乐跳过歌词", async t => {
  const { page, input, settings, guard } = await setup(t);
  const values = { ...input, creationMode: "professional", model: "Sodance v3.0" };
  await prepareQishuiCreation(page, values, { ...settings, songType: "vocal" }, guard);
  assert.equal(await page.getByTestId("model-select").innerText(), "Sodance v3.0");
  assert.equal(await page.getByRole("radio", { name: "女声", exact: true }).getAttribute("aria-checked"), "true");
  assert.equal(await page.getByTestId("lyric-editor").innerText(), "测试歌词");
  await prepareQishuiCreation(page, values, settings, guard);
  assert.equal((await page.getByTestId("lyric-editor").innerText()).trim(), "");
  assert.match(await page.getByTestId("style-prompt-textarea").inputValue(), /纯音乐/u);
});
