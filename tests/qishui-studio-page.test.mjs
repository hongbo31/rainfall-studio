import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { installSplitAudio } from "./fixtures/qishui-split-audio.mjs";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  stdin: { contents: 'export { recordQishuiStudioCheckpoint } from "./src/core/qishui-studio"; export * from "./src/main/qishui-studio-page"; export { QishuiStudio } from "./src/main/qishui-studio"; export { clickQishuiSongDetailAction, retryQishuiDetailAction } from "./src/main/qishui-song-detail-action"; export { readBrowserStepLogs, withBrowserStepLog } from "./src/main/browser-step-log";', resolveDir: process.cwd() },
  bundle: true, packages: "external", write: false, platform: "node", format: "cjs",
});
// Load native dependencies with the desktop host's CommonJS resolution for redacted screenshots.
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), import.meta.dirname);
const {
  recordQishuiStudioCheckpoint, prepareQishuiCreation, generateQishuiCandidate, openQishuiCandidateRelease,
  prepareQishuiAuthorization, authorizeQishuiRelease, waitForQishuiExportDialogReady,
  findQishuiExportDialog, clickQishuiExportWithReceipt, exportQishuiCandidate, renameQishuiClassicSource, openQishuiClassicCandidateEditor, splitQishuiClassicTwoTracks,
  deleteQishuiUnlinkedProjects, releaseAudioReadiness, QishuiStudio, clickQishuiSongDetailAction, retryQishuiDetailAction,
  readBrowserStepLogs, withBrowserStepLog,
} = mod.exports;

const origin = "https://music.douyin.com";

for (const [scenario, reason] of [
  ["点击未获得切换回执", "QISHUI_EDITOR_OPEN_UNCONFIRMED"],
  ["官网提示工程数量过多", "QISHUI_EDITOR_PROJECT_LIMIT"],
  ["编辑器出现但没有源轨", "QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT"],
  ["编辑器出现且本曲原轨波形延迟", undefined],
]) test(`经典歌曲编辑器分别验证${scenario}`, async t => {
  const { page, guard } = await setup(t);
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(({ scenario, title }) => {
    const panel = document.querySelector("#details");
    const button = document.createElement("button");
    button.innerHTML = '<span>编辑器</span><span aria-hidden="true"> ›</span>';
    if (scenario === "编辑器出现且本曲原轨波形延迟")
      document.body.insertAdjacentHTML("beforeend", '<div class="semi-toast">工程文件太多，请先清理</div>');
    button.onclick = event => {
      document.body.dataset.editorClicks = String(Number(document.body.dataset.editorClicks ?? 0) + 1);
      document.body.dataset.editorTrusted = String(event.isTrusted);
      if (scenario === "点击未获得切换回执") return;
      if (scenario === "官网提示工程数量过多") {
        document.body.insertAdjacentHTML("beforeend", '<div class="semi-toast"><span>工程数量已达到上限，请清理后重试</span></div>');
        return;
      }
      const editor = document.createElement("section");
      editor.innerHTML = '<button data-audio-control-bar-button-type="export">发布</button>' +
        '<div data-tracks-container="true"><div data-track-id="fixture"><div data-clip-id="original" aria-busy="true"></div></div></div>';
      document.body.append(editor);
      if (scenario === "编辑器出现但没有源轨") return;
      editor.insertAdjacentHTML("beforeend", '<div data-testid="track-header" data-track-id="fixture">' +
        '<span title="双击重命名"></span><button data-testid="track-volume-slider">轨道音量</button></div>');
      editor.querySelector('[title="双击重命名"]').textContent = title;
      setTimeout(() => {
        const clip = editor.querySelector('[data-clip-id="original"]');
        clip.removeAttribute("aria-busy");
        clip.innerHTML = '<canvas class="waveformCanvas-fixture" width="100" height="20"></canvas>';
        document.body.dataset.waveformReady = "true";
      }, 400);
    };
    panel.append(button);
  }, { scenario, title: candidate.title });
  const root = await studioLogRoot(t);
  const requestId = randomUUID();
  const operation = withBrowserStepLog(root, "qishui", requestId, () => openQishuiClassicCandidateEditor(
    page, candidate, guard, { entryTimeout: 450, trackTimeout: 1_600 }));
  if (reason) await assert.rejects(operation, { message: reason });
  else {
    await operation;
    assert.equal(await page.locator("body").getAttribute("data-waveform-ready"), "true");
  }
  assert.equal(await page.locator("body").getAttribute("data-editor-clicks"), "1");
  assert.equal(await page.locator("body").getAttribute("data-editor-trusted"), "true");
  const rows = await readBrowserStepLogs(root, { requestId });
  assert.equal(rows.some(row => row.step === "editor-opened"), !reason || reason === "QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT");
  assert.equal(rows.some(row => row.step === "editor-source-ready"), !reason);
  if (reason) assert.ok(rows.some(row => row.code === reason));
  if (reason === "QISHUI_EDITOR_PROJECT_LIMIT") {
    assert.ok(rows.some(row => row.step === "editor-entry-state" && row.target === "editor-project-limit-notice"));
    assert.ok(!rows.some(row => row.step === "editor-source-state"));
  }
});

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

async function studioLogRoot(t) {
  const root = path.resolve("../rainfall-studio-build", `qishui-authorize-test-${randomUUID()}`);
  await mkdir(root, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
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
    document.body.insertAdjacentHTML("beforeend",
      '<div role="dialog" aria-modal="true"><h2>帮助</h2><button aria-label="确认导出">导出</button></div>');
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
      '<div class="songNameSection-current"><div>歌曲名</div><input type="text" value="新项目"></div>' +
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

test("经典编辑器按同一条原音轨核对完整改名，覆盖遮罩、失焦和同前缀错误", async t => {
  const { page, guard } = await setup(t);
const goal = "凌晨街角那盏没有熄灭的灯";
  async function mount(mode) {
    await page.evaluate(({ mode, goal }) => {
      document.body.innerHTML = '<section data-track-id="12-first"><div data-testid="track-header">' +
        '<div class="trackNameInputWrapper-replay"></div></div></section>' +
        '<div data-testid="track-header" data-track-id="another"><span title="双击重命名">伴奏</span></div>';
      const box = document.querySelector(".trackNameInputWrapper-replay");
      let stored = "旧名称";
      const render = () => {
        const control = document.createElement("div");
        if (stored === "旧名称") control.title = "双击重命名";
        else control.className = "trackNameDisabledOverlay-replay";
        control.textContent = mode.startsWith("ellipsis") && stored !== "旧名称" ? stored.slice(0, 6) + "…" : stored;
        if (mode === "ellipsis-tooltip" && stored !== "旧名称") control.title = stored;
        if (mode === "ellipsis-stored" && stored !== "旧名称") {
          const previous = document.createElement("input");
          previous.value = stored;
          previous.readOnly = true;
          box.replaceChildren(previous, control);
          return;
        }
        control.ondblclick = () => {
          if (mode === "ellipsis-tooltip" && stored !== "旧名称") throw Error("must use tooltip");
          const field = document.createElement("input");
          field.value = stored;
          field.onkeydown = event => {
            if (event.key === "Escape") return render();
            if (event.key !== "Enter" || mode === "blur" || mode === "draft") return;
            stored = mode === "ellipsis-wrong" ? goal.slice(0, 6) + "错误后缀" : field.value;
            if (mode === "replacement") box.closest("section").dataset.trackId = "different";
            if (mode === "other") {
              document.querySelector('[data-track-id="another"] span').textContent = goal;
              stored = "旧名称";
            }
            render();
          };
          field.onblur = () => {
            if (mode !== "blur") return;
            stored = field.value;
            render();
          };
          box.replaceChildren(field);
          field.focus();
        };
        box.replaceChildren(control);
      };
      render();
    }, { mode, goal });
  }
  for (const mode of ["full", "ellipsis", "ellipsis-tooltip", "ellipsis-stored", "blur"]) {
    await mount(mode);
    await renameQishuiClassicSource(page, "旧名称", goal, guard, 3300);
    assert.equal(await page.locator("input:enabled:not([readonly])").count(), 0, mode);
    assert.equal(await page.getByTestId("track-header").last().innerText(), "伴奏");
  }
  await mount("full");
  await page.evaluate(() => {
    const header = document.querySelector('[data-testid="track-header"]');
    header.after(header.cloneNode(true));
  });
  await assert.rejects(renameQishuiClassicSource(page, "旧名称", goal, guard, 1200), /QISHUI_EXPORT_RENAME_UNVERIFIED/u);
  for (const mode of ["ellipsis-wrong", "other", "replacement", "draft"]) {
    await mount(mode);
    await assert.rejects(renameQishuiClassicSource(page, "旧名称", goal, guard, 1700), /QISHUI_EXPORT_RENAME_UNVERIFIED/u, mode);
  }
});

for (const scenario of ["qishui", "fanqie", "split-ready", "unrelated-split"]) {
  const platform = scenario === "fanqie" ? "fanqie" : "qishui";
  const unrelated = scenario === "unrelated-split";
  const splitReady = scenario === "split-ready" || unrelated;
  const name = unrelated ? "经典编辑器不导出其他歌曲的三轨工程"
    : splitReady ? "经典编辑器识别三轨工程的本次原音轨并直接导出"
    : platform === "fanqie" ? "02:22 回放：第一首已下载，第二首从空工程恢复后分轨并导出"
    : "经典新版导出成功后交接汽水音乐";
  test(name, async t => {
    const { page, input } = await setup(t);
    const candidate = platform === "fanqie" ? { id: "301_303", title: "本轮第二首" }
      : { id: "301_302", title: "本轮经典候选" };
    const finishedUrl = origin + "/test-download-finished";
    let downloadState;
    if (platform === "fanqie") await page.evaluate(() => sessionStorage.setItem("fixtureFirstSong", "downloaded"));
    if (platform === "fanqie") page.once("download", transfer => {
      transfer.failure = async () => "canceled";
      page.once("download", accepted => {
        const failure = accepted.failure.bind(accepted);
        accepted.failure = async () => {
          downloadState = await page.locator("body").evaluate(body => ({ ...body.dataset }));
          await page.goto(finishedUrl);
          return failure();
        };
      });
    });
    let phase = "打开候选编辑器";
    const phases = [];
    const deadline = Date.now() + (unrelated ? 6_000 : platform === "fanqie" ? 70_000 : 40_000);
    const transferGuard = () => { assert.ok(Date.now() < deadline, `经典新版导出等待超时：${phase}`); };
    const guard = () => {
      transferGuard();
      if (page.url() === finishedUrl) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
    };
    const title = "测试导出歌名";
    const projectUrl = `${origin}/studio/agent?locate_type=music_project&session_id=test-session&locate_payload=` +
      encodeURIComponent(JSON.stringify({ v: 1, project_id: "7718520900253223720", request_id: "music-editor-fixture" }));
    const releaseUrl = `${origin}/console/complete-publish-astra?enter_from=astra&issuedId=${randomUUID()}`;
    const installEditorFixture = ({ candidate, title, releaseUrl, projectUrl, retryExport, splitReady, unrelated }) => {
      const first = document.querySelector('[data-library-material-id="301_302"]');
      if (retryExport) {
        first.textContent = first.dataset.title = "本轮第一首";
        first.addEventListener("click", () => sessionStorage.setItem("fixtureFirstSong", "reopened"));
        document.querySelector('[data-testid="create-song-button"]').onclick = () =>
          sessionStorage.setItem("fixtureGenerateClicked", "true");
      }
      const source = retryExport ? addCard(candidate.id, candidate.title, 120000) : first;
      source.textContent = source.dataset.title = candidate.title;
      const details = document.querySelector("#details");
      const editorButton = document.createElement(retryExport ? "div" : "button");
      if (retryExport) {
        editorButton.setAttribute("role", "button");
        editorButton.setAttribute("aria-label", "打开歌曲工作区");
      }
      editorButton.textContent = "编辑器";
      details.append(editorButton);
      source.addEventListener("click", () => {
        const { x, y, width, height } = details.getBoundingClientRect();
        const reminder = document.createElement("div");
        reminder.className = "floating-feedback";
        reminder.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px;z-index:100;background:gray`;
        reminder.innerHTML = "<h3>收藏汽水音乐，随时回来创作吧～</h3><button>我知道了</button>";
        reminder.querySelector("button").onclick = () => reminder.remove();
        document.body.append(reminder);
      }, { once: true });
      const openEditor = () => {
        const editor = document.createElement("section");
        editor.innerHTML = '<div data-testid="track-header"><span title="双击重命名"></span></div>' +
          '<button data-audio-control-bar-button-type="export">发布</button>' +
          '<section class="chatPanel-current" data-parked="false"></section>' +
          '<div style="height:10px" data-testid="track-volume-slider"></div>';
        document.body.append(editor);
        editor.querySelector('[title="双击重命名"]').textContent = unrelated ? "另一首已分轨作品" : candidate.title;
        const slider = editor.querySelector('[data-testid="track-volume-slider"]');
        const header = editor.querySelector('[data-testid="track-header"]');
        header.dataset.trackId = "target-track";
        header.append(slider);
        editor.insertAdjacentHTML("beforeend", '<canvas width="150" height="30" id="other-canvas"></canvas>' +
          '<div id="tracks-direct-container" data-tracks-container="true">' +
            '<div data-track-id="other-track"><div data-clip-id="other-clip"><canvas class="waveformCanvas-other" width="120" height="30"></canvas></div></div>' +
            '<div data-track-id="target-track"><div data-clip-id="offscreen" data-offscreen="true"><canvas class="waveformCanvas-offscreen" width="120" height="30"></canvas></div>' +
            '<div data-clip-id="target-clip" aria-busy="false"><canvas class="waveformCanvas-target" width="120" height="30"></canvas></div></div></div>');
        const clip = editor.querySelector('[data-clip-id="target-clip"]');
        for (const canvas of editor.querySelectorAll("canvas:not(.waveformCanvas-target)")) {
          canvas.oncontextmenu = () => { document.body.dataset.wrongWaveform = "true"; };
        }
        slider.onclick = () => {
          clip.setAttribute("aria-busy", "true");
          clip.replaceChildren();
          setTimeout(() => {
            clip.innerHTML = '<canvas class="waveformCanvas-updated" width="120" height="30"></canvas>'.repeat(2);
            clip.setAttribute("aria-busy", "false");
          }, 650);
        };
        clip.oncontextmenu = event => {
          event.preventDefault();
          const menu = document.createElement("button");
          menu.textContent = "音轨分离";
          menu.onmouseenter = () => {
            if (editor.querySelector("#split-option")) return;
            const two = document.createElement("button");
            two.id = "split-option";
            two.textContent = "2轨（人声+伴奏）";
            two.onclick = () => {
              document.body.dataset.sourceSplit = String(Number(document.body.dataset.sourceSplit ?? "0") + 1);
              editor.insertAdjacentHTML("beforeend", '<div style="height:10px" data-testid="track-volume-slider"></div>'.repeat(2));
              window.renderSplitAudio();
              document.body.dataset.splitTracksReadyAt = String(performance.now());
              two.remove();
              menu.remove();
            };
            editor.append(two);
          };
          editor.append(menu);
        };
        const trackTitle = editor.querySelector('[title="双击重命名"]');
        if (splitReady) {
          for (const [kind, id] of [["人声", "vocals"], ["伴奏", "backing"]]) {
            header.before(Object.assign(document.createElement("div"), {
              innerHTML: `<div data-testid="track-header" data-track-id="${id}">
                <span title="双击重命名">${kind}</span><div style="height:10px" data-testid="track-volume-slider"></div></div>`,
            }));
          }
          window.renderSplitAudio();
          document.body.dataset.splitTracksReadyAt = String(performance.now());
        }
        trackTitle.ondblclick = () => {
          const field = document.createElement("input");
          field.onkeydown = event => {
            if (event.key === "Enter") {
              trackTitle.textContent = field.value;
              // Same track, changed DOM after Enter, as seen on the failed first export.
              trackTitle.removeAttribute("title");
              trackTitle.className = "trackNameDisabledOverlay-current";
              field.remove();
            }
          };
          trackTitle.after(field);
        };
        const conversation = editor.querySelector('[data-parked="false"]');
        conversation.dataset.testid = "agent-message-list";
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
          document.body.dataset.editorPublishClickedAt = String(performance.now());
          const modal = document.createElement("div");
          modal.setAttribute("role", "dialog");
          modal.setAttribute("aria-modal", "true");
          modal.innerHTML = '<h2>导出</h2><div class="songNameSection-current"><input type="text"></div>' +
            '<button value="MixingAIMastering" aria-pressed="false">智能混音</button>' +
            '<button value="AIMastering" aria-pressed="false">智能母带</button>' +
            '<div class="masteringStyleSection-current"><div role="radiogroup" aria-label="母带风格选择">' +
            '<button role="radio" aria-label="标准风格" aria-checked="false">标准</button></div></div>' +
            '<button aria-label="确认导出">导出</button>';
          if (retryExport) {
            modal.className = "semi-modal-content agentDialog-current";
            modal.innerHTML = '<div data-export-stage="settings">' + modal.innerHTML +
              '<label>开始时间<input type="text" value="00:00.0"></label>' +
              '<label>结束时间<input type="text" value="03:29.4"></label>' +
              '<label><input type="checkbox" checked>去除首尾无声片段</label>' +
              '<div>选择模式</div><button value="BasicMixing">轨道合并</button></div>';
          }
          modal.querySelector('button[value="MixingAIMastering"]').onclick = event => event.currentTarget.setAttribute("aria-pressed", "true");
          modal.querySelector('[role="radio"]').onclick = event => event.currentTarget.setAttribute("aria-checked", "true");
          modal.querySelector('[aria-label="确认导出"]').onclick = () => {
            document.body.dataset.exportedTitle = modal.querySelector('input[type="text"]').value;
            document.body.dataset.exportClicks = String(Number(document.body.dataset.exportClicks ?? "0") + 1);
            const finishExport = () => {
              modal.removeAttribute("data-export-stage");
              modal.innerHTML = '<h2>导出</h2><span>98%</span><p>为你导出中，即将完成</p>';
              const row = reply("latest-export", `${work}<p>已为你导出，可在下方卡片中下载作品。</p>` +
                '<button aria-label="下载作品">下载作品</button>');
              row.querySelector('[aria-label="下载作品"]').onclick = () => { document.body.dataset.backgroundDownload = "clicked"; };
              const more = row.querySelector("button");
              if (!retryExport) {
                const card = more.parentElement;
                const actions = document.createElement("div");
                actions.className = "projectExportActions-test";
                more.removeAttribute("aria-label");
                more.setAttribute("aria-haspopup", "true");
                more.hidden = true;
                card.append(actions);
                actions.append(more);
                card.onmouseenter = () => { more.hidden = false; };
                const floating = row.cloneNode(true);
                floating.querySelector("button").onclick = () => { document.body.dataset.wrongExportCard = "clicked"; };
                editor.append(floating);
              }
              more.onclick = () => {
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
                  '<button aria-label="关闭导出弹窗">×</button><button disabled>下载作品</button><button>发布作品</button>';
                const [close, download, release] = modal.querySelectorAll("button");
                close.onclick = () => {
                  document.body.dataset.exportClosed = "true";
                  document.body.dataset.closeBeforeDownloadReady = String(download.disabled);
                  modal.remove();
                };
                download.onclick = () => {
                  document.body.dataset.downloaded = "true";
                  document.body.dataset.downloadClicks = String(Number(document.body.dataset.downloadClicks ?? "0") + 1);
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(new Blob(["classic export audio"], { type: "audio/mpeg" }));
                  link.download = "classic-test.mp3";
                  link.click();
                };
                release.onclick = () => { document.body.dataset.modalPublish = "true"; };
                setTimeout(() => {
                  if (!retryExport) history.replaceState({}, "", projectUrl);
                  download.disabled = false;
                }, 1_100);
              }, 1_300);
            };
            if (retryExport) {
              reply("export-interrupted", '<div class="songFailedCard-test">导出失败，请重试</div>');
              setTimeout(() => {
                modal.innerHTML = '<div data-export-stage="failure"><h2>导出</h2>' +
                  '<p role="alert">导出失败，请重试</p><button>重试导出</button></div>';
                modal.querySelector("button").onclick = () => {
                  document.body.dataset.exportRetryClicks = "1";
                  finishExport();
                };
              }, 850);
            } else finishExport();
          };
          document.body.append(modal);
        };
      };
      editorButton.onclick = () => {
        if (!retryExport) return openEditor();
        if (!sessionStorage.getItem("fixtureBlankEditor")) {
          sessionStorage.setItem("fixtureBlankEditor", "1");
          document.body.insertAdjacentHTML("beforeend", "<section><h2>未命名工程 1</h2><p>将音频片段/文件直接拖拽到此处</p></section>");
          return;
        }
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        dialog.innerHTML = '<h5><span>是否打开新的编辑器</span></h5>' +
          '<button aria-label="confirm"><span>保存并打开</span></button>';
        dialog.querySelector("button").onclick = () => {
          document.body.dataset.editorSaved = "true";
          dialog.remove();
          openEditor();
        };
        document.body.append(dialog);
      };
    };
    const fixture = { candidate, title, releaseUrl, projectUrl, retryExport: platform === "fanqie", splitReady, unrelated };
    if (platform === "fanqie") page.on("domcontentloaded", () => {
      void page.evaluate(installEditorFixture, fixture).catch(() => undefined);
    });
    await page.addInitScript(installSplitAudio);
    await page.evaluate(installSplitAudio);
    await page.evaluate(installEditorFixture, fixture);
    const operation = exportQishuiCandidate(page, candidate, title,
      { ...input, publication: { platform }, exportMode: "mixing-mastering", masteringStyle: "standard" }, guard,
      step => { phase = step; phases.push(step); }, transferGuard);
    if (unrelated) {
      await assert.rejects(operation, /经典新版导出等待超时：打开候选编辑器/u);
      assert.equal(await page.getByTestId("track-header").getByText("另一首已分轨作品", { exact: true }).count(), 1);
      assert.equal(await page.locator("body").getAttribute("data-export-clicks"), null);
      assert.equal(await page.locator("body").getAttribute("data-source-split"), null);
      return;
    }
    const result = await operation;
    const state = downloadState ?? await page.locator("body").evaluate(body => ({ ...body.dataset }));
    assert.equal(state.editorSaved, platform === "fanqie" ? "true" : undefined);
    assert.equal(phases.includes("editor-reopening-1"), platform === "fanqie");
    assert.equal(state.exportedTitle, title);
    assert.equal(state.exportClicks, "1");
    assert.equal(state.exportRetryClicks, platform === "fanqie" ? "1" : undefined);
    assert.equal(phases.includes("export-retrying-1"), platform === "fanqie");
    assert.equal(state.backgroundDownload, undefined);
    assert.ok(phases.includes("export-in-progress"));
    assert.equal(state.modalPublish, undefined);
    assert.equal(state.historicalMore, undefined);
    assert.equal(state.wrongWaveform, undefined);
    assert.equal(state.sourceSplit, splitReady ? undefined : "1");
    // The editor now gates on stable loaded tracks rather than a fixed ten-second sleep.
    assert.ok(Number(state.editorPublishClickedAt) - Number(state.splitTracksReadyAt) >= 1_200);
    if (platform === "qishui") {
      assert.equal(await page.getByTestId("track-header").getByText(title, { exact: true }).count(), 1);
      assert.deepEqual(result, { projectUrl });
      assert.ok(phases.includes("export-reading-project-link"));
      assert.equal(state.exportClosed, undefined);
      assert.equal(state.currentMore, undefined);
      assert.equal(state.wrongExportCard, undefined);
      assert.equal(state.issue, undefined);
      assert.equal(state.downloaded, undefined);
      assert.equal(page.url(), projectUrl);
      assert.equal(page.context().pages().length, 1);
    } else {
      t.after(() => rm(result.file, { force: true }));
      assert.equal(await readFile(result.file, "utf8"), "classic export audio");
      const fixtureState = await page.evaluate(() => ({
        firstSong: sessionStorage.getItem("fixtureFirstSong"),
        regenerateClicked: sessionStorage.getItem("fixtureGenerateClicked"),
      }));
      assert.deepEqual(fixtureState, { firstSong: "downloaded", regenerateClicked: null });
      assert.deepEqual(phases.filter(step => step.startsWith("editor-reopening-")), ["editor-reopening-1"]);
      assert.equal(result.lyrics, input.lyrics);
      assert.equal(state.downloaded, "true");
      assert.equal(state.downloadClicks, "2");
      assert.equal(page.url(), finishedUrl);
      assert.ok(phases.includes("export-download-retrying-1"));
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

test("经典模式源轨未加载时重开原候选，分轨回执未确认时停止重发", async () => {
  let attempts = 0;
  let restores = 0;
  await assert.rejects(splitQishuiClassicTwoTracks(() => {}, async () => {
    if (++attempts === 1) throw Error("QISHUI_AI_TRACK_CANVAS_UNAVAILABLE");
    throw Error("QISHUI_AI_SPLIT_RESULT_UNCONFIRMED");
  }, async () => { restores++; }), /QISHUI_AI_SPLIT_RESULT_UNCONFIRMED/u);
  assert.equal(attempts, 2);
  assert.equal(restores, 1);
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

test("汽水灵感创作按 500 字容量保留歌名参考，并在延迟重绘后恢复内容", async t => {
  const delayed = studio.replace('placeholder="输入你的灵感，例如：写一首回忆的歌"',
    `maxlength="500" placeholder="输入你的灵感，例如：写一首回忆的歌" oninput="
      if (this.value.length !== 500 || document.body.dataset.resetScheduled) return;
      document.body.dataset.resetScheduled = 'yes';
      setTimeout(() => {
        document.querySelector('#simple textarea').replaceWith(this.cloneNode());
        document.querySelector('#simple textarea').value = '';
        document.body.dataset.replaced = 'yes';
      }, 200)"`);
  const { page, input, settings, guard } = await setup(t, delayed);
  const inspiration = "幽".repeat(527);
  await prepareQishuiCreation(page, { ...input, titleA: "霜弦沉寐", titleB: "落叶铜磬远", inspiration }, settings, guard);
  const value = await page.locator("#simple textarea").inputValue();
  assert.equal(value.length, 500);
  assert.match(value, /^歌名参考：霜弦沉寐、落叶铜磬远\n\n幽/u);
  assert.equal(await page.locator("body").getAttribute("data-replaced"), "yes");
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
});

test("汽水专业模式在提交前复核并恢复重绘清空的歌词和风格", { timeout: 45_000 }, async t => {
  const styled = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, styled);
  const fields = { ...input, creationMode: "professional", style: "箫声与中阮", lyrics: "第一行\n第二行" };
  const creation = await prepareQishuiCreation(page, fields, { ...settings, songType: "vocal" }, guard);
  await page.evaluate(() => {
    document.querySelector('[data-testid="style-prompt-textarea"]').value = "";
    document.querySelector('[data-testid="lyric-editor"] [contenteditable]').textContent = "";
  });
  const result = await generateQishuiCandidate(page, creation, async () => {
    assert.equal(await page.getByTestId("lyric-editor").innerText(), fields.lyrics);
    assert.equal(await page.getByTestId("style-prompt-textarea").inputValue(), fields.style);
    assert.equal(await page.locator("body").getAttribute("data-sent"), null);
  }, true);
  assert.equal(result.length, 2);
  assert.equal(await page.locator("body").getAttribute("data-sent"), "1");
});

for (const [variant, labelled, decorative, delayedPointer] of [
  ["旧版开关", false, false],
  ["官网开关滑块", true, false],
  ["官网装饰滑块，轨道可点击", true, true],
  ["官网滑块的指针核对延迟", true, false, true],
]) test(`汽水灵感创作确认纯音乐切换完成后再填词稿风格，空作品列表仍可生成（${variant}）`, async t => {
  const knob = `<div class="semi-switch-knob" aria-hidden="true"
    style="position:absolute;left:9px;width:4px;height:18px;background:white;${decorative ? "pointer-events:none" : ""}"></div>`;
  const nativeSwitch = `<div class="semi-switch" data-testid="pure-music-switch-toggle"
    style="position:relative;width:30px;height:18px;background:#777" onclick="
    document.body.dataset.pureTarget=event.target.className;
    document.body.dataset.pureTrusted=String(event.isTrusted);
    setTimeout(()=>{
      const checkbox=this.querySelector('input'); checkbox.checked=!checkbox.checked;
      checkbox.setAttribute('aria-checked',String(checkbox.checked));
      document.body.dataset.pureClicks=String(Number(document.body.dataset.pureClicks||0)+1);
      document.querySelector('#simple textarea').value='';
    },250)">${labelled ? knob : ""}<input type="checkbox" role="switch" class="semi-switch-native-control"
      style="position:absolute;opacity:0;pointer-events:none" aria-checked="false"></div>`;
  const switchMarkup = labelled
    ? `<div data-testid="pure-music-switch" style="position:relative"><label style="display:block;height:18px">纯音乐</label>${nativeSwitch}
         ${decorative ? "" : '<span style="position:absolute;top:18px;left:0;width:9px;height:18px;background:#aaa"></span>' +
           '<span style="position:absolute;top:18px;left:13px;width:17px;height:18px;background:#aaa"></span>'}</div>`
    : nativeSwitch;
  const emptyStudio = studio.replace('<div data-testid="pure-music-switch-toggle"><input type="checkbox" role="switch"></div>', switchMarkup)
    .replace('<div id="advanced" hidden>', '<div id="advanced" hidden><textarea placeholder="输入你的灵感（隐藏编辑器）"></textarea>')
    .replace('<button data-testid="create-song-button"', '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"')
    .replace('<button>来自PC</button>', '<p>期待你的作品</p>')
    .replace("addCard('301_302', '历史作品', 120000);", "");
  const { page, input, settings, guard } = await setup(t, emptyStudio);
  if (delayedPointer) {
    const move = page.mouse.move.bind(page.mouse);
    page.mouse.move = async (...args) => {
      await page.waitForTimeout(550);
      return move(...args);
    };
  }
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  assert.equal(await page.getByRole("switch").isChecked(), true);
  assert.equal(await page.locator("body").getAttribute("data-pure-clicks"), "1");
  assert.equal(await page.locator("body").getAttribute("data-pure-trusted"), "true");
  assert.equal(await page.locator("body").getAttribute("data-pure-target"), labelled && !decorative ? "semi-switch-knob" : "semi-switch");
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
  const automation = new QishuiStudio(await studioLogRoot(t), async record => { checkpoints.push(record); });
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

test("妙响经典纯音乐生成后结束，汽水重开经典页发行本次第一首", { timeout: 45_000 }, async t => {
  const { page, input, settings, guard } = await setup(t, studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"'));
  const context = page.context();
  const checkpoints = [];
  let assetsVisited = 0;
  await context.route("**/studio/assets", route => {
    assetsVisited++;
    assert.equal(checkpoints.at(-1).phase, "classic-instrumental-ready");
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: '<div>工程文件</div>' });
  });
  const automation = new QishuiStudio(await studioLogRoot(t), async record => checkpoints.push(record));
  const releaseSettings = { ...settings, region: "global" };
  await automation.start({ ...input, writingMode: "classic", publication: { platform: "qishui" } },
    releaseSettings, guard, async () => page);
  await waitForRound(automation, input.accountId);
  const source = automation.status(input.accountId);
  assert.equal(source.step, "classic-instrumental-ready");
  assert.equal(source.title, "新歌乙");
  assert.equal(source.projectUrl, undefined);
  assert.equal(page.isClosed(), true);
  assert.equal(assetsVisited, 1);
  assert.deepEqual(checkpoints.map(row => row.phase), ["generating", "classic-instrumental-ready"]);
  await context.route("**/studio/create", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: studio + "<script>addCard('401_403','新歌乙',180000);addCard('501_502','其他执行的新作品',180000)</script>" }));
  const releasePage = await context.newPage();
  automation.releaseClassicInstrumental(source, releaseSettings, guard, async () => releasePage, undefined,
    { confirmAuthorization: true });
  await waitForRound(automation, input.accountId);
  const published = automation.status(input.accountId);
  assert.equal(published.step, "in-review", JSON.stringify(published));
  assert.equal(published.title, source.title);
  assert.deepEqual(checkpoints.slice(2).map(row => row.phase), ["releasing", "submitting", "reviewing"]);
});

test("同账号经典模式锁定未完成候选后，AI 写歌独立提交且不会抢走候选", { timeout: 50_000 }, async t => {
  const delayedStudio = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"') +
    '<script>window.generate = () => { document.body.dataset.sent = "1"; };</script>';
  const { page, input, settings, guard } = await setup(t, delayedStudio);
  const aiContext = await page.context().browser().newContext();
  const classicContext = page.context();
  const aiPage = await aiContext.newPage();
  const assetPage = '<div>工程文件</div>';
  await classicContext.route("**/studio/assets", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: assetPage }));
  await aiContext.route(origin + "/**", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: new URL(route.request().url()).pathname === "/studio/assets" ? assetPage : `
      <div data-testid="agent-composer-editor" contenteditable="true"></div>
      <button aria-label="发送" onclick="document.body.dataset.sent = '1';
        history.replaceState({}, '', '/studio/agent?session_id=mixed-ai')">发送</button>`,
  }));
  const checkpoints = [];
  const automation = new QishuiStudio(await studioLogRoot(t), async row => { checkpoints.push(row); });
  const publication = { platform: "qishui" };
  const aiRequestId = randomUUID();
  automation.start({ ...input, writingMode: "classic", publication }, settings, guard, async () => page,
    { runId: "classic-mixed", check: async () => {} });
  await page.waitForFunction(() => document.body.dataset.sent === "1", undefined, { timeout: 18_000 });

  automation.start({ ...input, requestId: aiRequestId, writingMode: "ai", publication,
    titleA: "第一首", titleB: "第二首", aiSong: { modelCategory: "auto", inspiration: "独立的旋律" } },
  settings, guard, async () => aiPage, { runId: "ai-mixed", check: async () => {} });
  await aiPage.getByTestId("agent-composer-editor").waitFor({ timeout: 5_000 });
  const deadline = Date.now() + 8_000;
  while (automation.status(input.accountId, aiRequestId)?.step !== "waiting-generation-identity" && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(automation.status(input.accountId, aiRequestId)?.step, "waiting-generation-identity");
  assert.equal(await aiPage.locator("body").getAttribute("data-sent"), null);

  await page.evaluate(() => {
    window.addCard("401_402", "未命名歌曲", 0);
    window.addCard("401_403", "未命名歌曲", 0);
  });
  await aiPage.waitForFunction(() => document.body.dataset.sent === "1", undefined, { timeout: 6_000 });
  assert.equal(automation.status(input.accountId, input.requestId).state, "running");
  assert.equal(await page.locator('[data-library-material-id="401_403"]').getAttribute("data-duration"), "0");
  assert.equal(page.isClosed(), false);
  await page.evaluate(() => {
    window.addCard("501_502", "其他窗口候选", 0);
    window.addCard("501_503", "其他窗口候选", 0);
    const firstBatch = document.querySelectorAll('[data-library-material-id^="401_"]');
    for (const [index, row] of [...firstBatch].entries()) {
      row.dataset.title = "经典本轮" + (index + 1);
      row.dataset.duration = "180000";
      row.dataset.vid = "audio";
    }
  });
  await aiPage.evaluate(() => {
    const row = document.createElement("section");
    row.className = "assistantMessageRow-fixture";
    row.dataset.agentMessageId = "mixed-ai-pair";
    row.innerHTML = '<div class="songCard-fixture songCompletedCard-fixture" aria-label="AI 本轮甲"></div>' +
      '<div class="songCard-fixture songCompletedCard-fixture" aria-label="AI 本轮乙"></div>';
    document.body.append(row);
  });
  for (const requestId of [input.requestId, aiRequestId]) {
    const deadline = Date.now() + 10_000;
    while (automation.status(input.accountId, requestId)?.state === "running" && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(automation.status(input.accountId, requestId)?.state, "completed",
      JSON.stringify(automation.status(input.accountId, requestId)));
  }
  assert.ok(checkpoints.some(row => row.requestId === input.requestId && row.phase === "classic-instrumental-ready" &&
    row.candidateId === "401_403" && row.title === "经典本轮1"));
  assert.ok(checkpoints.some(row => row.requestId === aiRequestId && row.phase === "conversation-ready" &&
    row.conversationUrl.endsWith("session_id=mixed-ai") && row.title === "AI 本轮甲"));
});

test("汽水计划接续历史候选，自动提交授权并记录审核回执", async t => {
  const { page, input, settings, guard } = await setup(t);
  const checkpoints = [], runId = randomUUID();
  const checkPhases = [];
  let opened = 0;
  const open = async () => { opened++; return page; };
  const automation = new QishuiStudio(await studioLogRoot(t), async record => { checkpoints.push(record.phase); });
  assert.equal(await page.locator("body").getAttribute("data-sent"), null);
  await automation.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, open, undefined, undefined, { runId, check: async () => { checkPhases.push(checkpoints.at(-1)); } });
  await page.getByText("已完成作品上传，审核中...", { exact: true }).waitFor({ timeout: 25_000 });
  for (let attempt = 0; attempt < 30 && automation.status(input.accountId)?.state !== "completed"; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(automation.status(input.accountId).state, "completed");
  assert.equal(opened, 1);
  assert.deepEqual(checkpoints, ["releasing", "submitting", "reviewing"]);
  assert.deepEqual(checkPhases, ["releasing", "releasing"]);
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

test("停止等待作词的汽水计划只关闭本次预先打开的创作页", async t => {
  const { page, input, guard } = await setup(t);
  const runId = randomUUID();
  const otherRunId = randomUUID();
  const otherPage = await page.context().newPage();
  const automation = new QishuiStudio("", async () => {});
  await automation.preparePlan(input.accountId, runId, guard, async () => page);
  await automation.preparePlan(input.accountId, otherRunId, guard, async () => otherPage);
  assert.equal(page.isClosed(), false);
  const closed = page.waitForEvent("close");
  automation.stopPlan(runId);
  await closed;
  assert.equal(otherPage.isClosed(), false);
  const otherClosed = otherPage.waitForEvent("close");
  automation.stopPlan(otherRunId);
  await otherClosed;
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
  for (let attempt = 0; attempt < 440 && ["candidate_ready", "running"].includes(automation.status(accountId)?.state); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

for (const platform of ["fanqie", "qishui"]) {
  test(`妙响经典模式在歌曲生成后等五秒并确认本曲发行入口就绪（${platform}）`, async t => {
    const loading = studio.replace('<button data-testid="create-song-button"',
      '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"')
      .replace('<a id="release"><span>发行全曲</span></a>',
        '<button type="button" id="classic-editor" hidden onclick="followup(this)">编辑器</button><a id="release"><span>发布全曲</span></a>')
      .replace('    function generate() {', `    function followup(action) {
      sessionStorage.setItem('followup', JSON.stringify({
        ready: action.dataset.ready === 'true', title: document.querySelector('#detail-title').textContent,
        candidateDelay: Number(sessionStorage.getItem('candidateDelay')),
      }));
    }
    function generate() {`)
      .replace("      setTimeout(() => {\n        for (const [row, title]", "      setTimeout(() => {\n        window.generatedAt = performance.now();\n        for (const [row, title]")
      .replace("        document.querySelector('#details').hidden = false;", `        document.querySelector('#details').hidden = false;
        sessionStorage.setItem('candidateDelay', String(performance.now() - window.generatedAt));
        document.querySelector('#detail-title').textContent = '历史作品';
        release.dataset.ready = 'false';
        release.onclick = () => followup(release);
        setTimeout(() => { document.querySelector('#detail-title').textContent = row.dataset.title; }, 450);
        setTimeout(() => {
          release.dataset.ready = 'true';
          const editor = document.querySelector('#classic-editor');
          editor.dataset.ready = 'true';
          editor.hidden = false;
        }, 850);`);
    const { page, input, settings, guard } = await setup(t, loading);
    const automation = new QishuiStudio(await studioLogRoot(t), async () => {});
    const runId = randomUUID();
    automation.start({ ...input, titleA: "测试甲", titleB: "测试乙", publication: { platform } }, { ...settings, songType: "vocal" },
      guard, async () => page, { runId, check: async () => {} }, undefined, undefined, async () => {});
    try {
      const signal = await page.waitForFunction(() => sessionStorage.getItem('followup'), undefined, { timeout: 40_000 })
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
  const automation = new QishuiStudio(await studioLogRoot(t), async record => { checkpoints.push(record.phase); });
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

for (const recoverPair of [true, false]) test(recoverPair
  ? "汽水生成超时刷新后复用原来的迟到候选"
  : "汽水生成超时刷新后不把别批候选当成本次歌曲", async t => {
  const stalled = studio.replace("}, 500);", "}, 60_000);").replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background-color: rgb(12, 180, 120)" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, stalled);
  const creation = await prepareQishuiCreation(page, input, settings, guard);
  let submissions = 0, refreshes = 0;
  const nextLibrary = studio.replace("addCard('301_302', '历史作品', 120000);", `
    addCard('601_602', '其他批次甲', 150000);
    addCard('601_603', '其他批次乙', 150000);
    ${recoverPair ? "addCard('401_402', '原候选甲', 180000); addCard('401_403', '原候选乙', 180000);" : ""}
  `);
  await page.route(origin + "/studio/create", route =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: nextLibrary }));
  const generation = generateQishuiCandidate(page, creation, () => {}, true, () => { submissions++; },
    undefined, false, undefined, { timeoutMs: 1_200, async refreshAfterTimeout() {
      refreshes++;
      await page.reload();
    } });
  if (recoverPair) assert.deepEqual((await generation).map(candidate => candidate.id), ["401_402", "401_403"]);
  else await assert.rejects(generation, { message: "QISHUI_GENERATION_RETRYABLE_TIMEOUT" });
  assert.equal(submissions, 1);
  assert.equal(refreshes, 1);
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
    button.classList.add("createBtnEnabled-test");
    button.style.background = "green";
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

for (const [scenario, cards] of [
  ["两组候选都已显示", `const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);
      addCard('501_502', '未命名歌曲', 0);
      addCard('501_503', '未命名歌曲', 0);`],
  ["各显示一首", "const a = addCard('401_402', '未命名歌曲', 0), b = addCard('501_503', '未命名歌曲', 0);"],
]) test(`汽水同时出现两个新的生成批次时停止自动选择（${scenario}）`, async t => {
  const concurrent = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"')
    .replace("const a = addCard('401_402', '未命名歌曲', 0), b = addCard('401_403', '未命名歌曲', 0);", cards);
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
  const readyStudio = studio.replace('<button data-testid="create-song-button"',
    '<button class="createBtnEnabled-test" style="background:green" data-testid="create-song-button"');
  const { page, input, settings, guard } = await setup(t, readyStudio);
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

for (const [delayMs, plan] of [[120, true], [5_700, true], [120, false]]) test(
  `汽水发布后 ${delayMs} 毫秒的截断提示归到${plan ? "画布重跑" : "单独发行"}`, async t => {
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
  const expected = plan ? "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE" : "QISHUI_RELEASE_AUDIO_CUTOFF";
  await assert.rejects(prepareQishuiAuthorization(target, candidate.title, settings, guard, undefined, plan),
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

const releaseWorkInfoDialog = `<div role="dialog" aria-modal="true" id="work-info-error">
  <h5><span>作品信息获取失败</span></h5>
  <div>作品信息获取失败，请刷新页面重试</div>
  <button>返回创作实验室</button><button>刷新</button>
</div>`;

test("汽水新发布窗口未载入歌名就提示作品信息获取失败时记录截图并结束本次尝试", { timeout: 20_000 }, async t => {
  const { page, input, settings, guard } = await setup(t,
    studio.replace('<a id="release">', '<a id="release" target="_blank">'), () => releaseWorkInfoDialog);
  const phases = [];
  const automation = new QishuiStudio(await studioLogRoot(t), async record => { phases.push(record.phase); });
  const runId = randomUUID();
  await automation.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, async () => page, undefined, undefined, { runId, check: async () => {} });
  await waitForRound(automation, input.accountId);
  const result = automation.status(input.accountId);
  assert.equal(result.state, "failed");
  assert.equal(result.reason, "QISHUI_RELEASE_WORK_INFO_FAILED");
  assert.ok(result.screenshotId);
  assert.deepEqual(phases, ["releasing"]);
  const popup = page.context().pages().find(tab => tab !== page);
  assert.ok(popup);
  assert.equal(await popup.locator("#work-info-error").isVisible(), true);
  await automation.closePlanPages(runId);
  assert.equal(popup.isClosed(), true);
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

test("汽水发行按钮被完全遮挡时等浮层消失后用真实点击打开一次", { timeout: 15_000 }, async t => {
  const { page, guard } = await setup(t, studio.replace('<a id="release">', '<a id="release" target="_blank">'));
  const candidate = { id: "301_302", title: "历史作品" };
  await page.evaluate(() => {
    document.querySelector("#details").style.cssText = "position:fixed;right:24px;bottom:24px;width:300px";
    const unrelated = document.createElement("button");
    unrelated.textContent = "发行全曲";
    unrelated.onclick = () => { document.body.dataset.wrongRelease = "true"; };
    document.body.append(unrelated);
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;right:24px;bottom:24px;width:300px;height:180px;z-index:999;background:gray";
    overlay.onclick = () => { document.body.dataset.overlayClicked = "true"; };
    document.querySelector("#assets button").addEventListener("click", () => {
      document.body.append(overlay);
      setTimeout(() => overlay.remove(), 3500);
    });
    document.querySelector("#release").onclick = event => {
      document.body.dataset.releaseClicks = String(Number(document.body.dataset.releaseClicks ?? "0") + 1);
      document.body.dataset.trustedRelease = String(event.isTrusted);
    };
  });
  const tracked = [];
  const target = await openQishuiCandidateRelease(page, candidate, guard, guard, popup => tracked.push(popup));
  assert.deepEqual(tracked, [target]);
  assert.equal(new URL(target.url()).searchParams.get("title"), candidate.title);
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.releaseClicks, document.body.dataset.wrongRelease,
    document.body.dataset.overlayClicked, document.body.dataset.trustedRelease]), ["1", undefined, undefined, "true"]);
});

test("汽水歌曲详情按钮不可用时恰好重试三次，每次间隔至少五秒", { timeout: 22_000 }, async () => {
  const attempts = [];
  await assert.rejects(retryQishuiDetailAction(() => {}, "release-song-button", ["UNAVAILABLE"], async retry => {
    assert.equal(retry, attempts.length);
    attempts.push(performance.now());
    throw Error("UNAVAILABLE");
  }), { message: "UNAVAILABLE" });
  assert.equal(attempts.length, 4);
  assert.ok(attempts.slice(1).every((time, index) => time - attempts[index] >= 5000));
});

test("汽水详情入口在模态弹窗或禁用状态下不会自动点击", async t => {
  const { page, guard } = await setup(t, '<button id="editor" onclick="document.body.dataset.clicked=1">编辑器</button>' +
    '<div aria-modal="true" role="dialog" style="position:fixed;inset:0;background:gray">现有提示</div>');
  const editor = page.getByRole("button", { name: "编辑器" });
  const root = await studioLogRoot(t), requestId = randomUUID();
  const click = timeout => withBrowserStepLog(root, "qishui", requestId,
    () => clickQishuiSongDetailAction(page, editor, guard, timeout, "TEST_BLOCKED", "editor"));
  await assert.rejects(click(1100),
    { message: "TEST_BLOCKED" });
  await page.evaluate(() => {
    document.querySelector("[aria-modal]").remove();
    document.querySelector("#editor").disabled = true;
  });
  await assert.rejects(click(500),
    { message: "TEST_BLOCKED" });
  assert.equal(await page.evaluate(() => document.body.dataset.clicked), undefined);
  const logs = await readBrowserStepLogs(root, { requestId });
  assert.deepEqual(logs.filter(row => row.step === "song-detail-action-diagnostic").reverse().map(row => row.code),
    ["QISHUI_SONG_DETAIL_ACTION_MODAL_BLOCKED", "QISHUI_SONG_DETAIL_ACTION_NOT_READY"]);
});

test("汽水详情可以点击使用 ARIA 按钮角色的编辑器入口", async t => {
  const { page, guard } = await setup(t, '<div role="button" tabindex="0" onclick="document.body.dataset.clicked=1">编辑器</div>');
  const editor = page.getByRole("button", { name: "编辑器", exact: true });
  assert.equal(await editor.isVisible(), true);
  await clickQishuiSongDetailAction(page, editor, guard, 600, "TEST_BLOCKED", "editor");
  assert.equal(await page.evaluate(() => document.body.dataset.clicked), "1");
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

async function projectAssets(t, scenario = "") {
  const { page } = await setup(t);
  const linked = "7718520900253223720";
  const unused = "7718520900253223721";
  await page.context().route("**/studio/assets", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
    ${scenario === "nested" ? `<div class="tabNavigation-fixture">
      <button class="tabButton-fixture tabButtonActive-fixture">历史项目</button>
      <button class="tabButton-fixture" type="button" onclick="showProducts(this)"><span class="tabLabel-fixture">生成产物</span></button>
      <button class="tabButton-fixture">我的素材</button>
    </div>
    <div class="secondaryTabs-fixture"></div>
    <script>
      function showProducts(button) {
        window.productClicks = (window.productClicks || 0) + 1;
        button.classList.add("tabButtonActive-fixture");
        setTimeout(() => {
          const nav = document.querySelector(".secondaryTabs-fixture");
          nav.innerHTML = '<button role="tab">歌曲</button><button role="tab" onclick="load()">工程文件</button>';
          setTimeout(() => { nav.innerHTML = nav.innerHTML; }, 50);
        }, 250);
      }
    </script>
    ` : '<button onclick="load()">工程文件</button>'}<div data-assets-page-v2-scroll-root style="overflow:auto;height:95px">
      <div role="list" aria-label="工程文件列表"></div>
    </div>
    <script>
      window.removed = [];
      const root = document.querySelector("[data-assets-page-v2-scroll-root]");
      const list = root.firstElementChild;
      const scenario = "${scenario}";
      const unnamed = "未命名工程 1";
      const song = "风吹过 (Live) [A+B] 2.0?";
      function add(id, name) {
        const row = document.createElement("div");
        row.role = "listitem";
        if (id) row.dataset.assetId = id;
        row.innerHTML = '<article style="height:85px" aria-label="' + name + '">' +
          '<div class="cardTitle-fixture">' + name + '</div><span class="fileTag-fixture">工程文件</span>' +
          '<div role="button" aria-label="更多操作">...</div></article>';
        list.append(row);
        row.querySelector('[role=button]').onclick = () => {
          const menu = document.createElement("div");
          menu.role = "menu";
          menu.innerHTML = "<span>删除</span>";
          document.body.append(menu);
          menu.onclick = () => {
            menu.remove();
            const modal = document.createElement("div");
            modal.role = "dialog";
            const target = scenario === "wrong" ? "风吹过 (Live) [A+B] 2.0? 续篇" : name;
            modal.innerHTML = '<h5>确定删除工程文件？</h5><p>确认删除<span class="deleteConfirmTarget-test">' +
              target + '</span>吗？</p><button aria-label="confirm"><span>删除</span></button>';
            document.body.append(modal);
            if (scenario === "rename") row.querySelector(".cardTitle-fixture").textContent = "已经改名";
            modal.querySelector("button").onclick = () => {
              window.removed.push(id);
              modal.remove();
              row.remove();
            };
          };
        };
        return row;
      }
      function load() {
        if (scenario === "invalid") {
          add("", unnamed).firstChild.dataset.projectId = "12345";
          add("123", unnamed).firstChild.dataset.projectId = "456";
          add("789", unnamed);
          add("789", unnamed);
        } else if (scenario) {
          add("${unused}", song);
        } else {
          add("${linked}", unnamed);
          add("222", "未命名工程 1 的故事");
          add("223", "未命名工程 2");
          add("224", song);
          add("227", song);
          root.onscroll = () => {
            root.onscroll = null;
            setTimeout(() => {
              add("${unused}", unnamed);
              add("225", "新项目");
              add("226", song);
            }, 300);
          };
        }
      }
    </script>` }));
  return { page, linked, unused };
}

test("生成产物二级工程文件延迟重绘后只切换一次，保留全部关联工程", async t => {
  const { page, unused } = await projectAssets(t, "nested");
  await deleteQishuiUnlinkedProjects(page, () => {}, new Set([unused]));
  assert.equal(await page.evaluate(() => window.productClicks), 1);
  assert.equal(await page.locator("[data-asset-id]").count(), 1);
  assert.deepEqual(await page.evaluate(() => window.removed), []);
});

test("工程文件按完整字符串 ID 跨页清理，保护已关联的同名歌曲和默认名工程", async t => {
  const { page, linked, unused } = await projectAssets(t);
  assert.equal(Number(linked), Number(unused));
  await deleteQishuiUnlinkedProjects(page, () => {}, new Set([linked, "224"]), async () => [linked, "224", "226"]);
  assert.deepEqual(await page.evaluate(() => window.removed), ["222", "223", "227", unused, "225"]);
  assert.deepEqual(await page.locator("[data-asset-id]").evaluateAll(rows => rows.map(row => row.dataset.assetId)),
    [linked, "224", "226"]);
});

for (const scenario of ["invalid", "wrong", "rename", "linked"]) {
  test("工程文件缺失或冲突的 ID、弹窗错位、改名、新关联均禁止确认 " + scenario, async t => {
    const { page, unused } = await projectAssets(t, scenario);
    await assert.rejects(deleteQishuiUnlinkedProjects(page, () => {}, new Set(),
      async () => scenario === "linked" ? [unused] : []), /QISHUI_PROJECT_CLEANUP_UNVERIFIED/u);
    assert.deepEqual(await page.evaluate(() => window.removed), []);
  });
}

test("工程文件等待四秒并逐项删除，只确认当前工程，保留有链接的工程", async t => {
  const { page } = await setup(t);
  const removed = [];
  await page.exposeFunction("saveRemovedProject", (id, elapsed) => {
    assert.ok(elapsed >= 4000);
    removed.push(id);
  });
  await page.context().route("**/studio/assets", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
    <header aria-busy="true">网页其他区域正在刷新</header>
    <div id="projects-tab"><span>工程文件</span></div><section role="tabpanel" aria-busy="true"></section>
    <span onclick="window.wrongDelete = true">删除</span>
    <button onclick="window.wrongConfirm = true">确定</button>
    <button aria-label="confirm" onclick="window.wrongDialogDelete = true"><span>删除</span></button>
    <style>article:not(:hover) [aria-label="更多操作"] { visibility:hidden }</style>
    <script>
      setInterval(() => fetch("/project-list-telemetry"), 150);
      document.querySelector('#projects-tab').onclick = () => {
        const tabOpened = performance.now();
        const list = document.querySelector('section');
        setTimeout(() => {
          list.innerHTML = ["old-1", "protected", "old-2"].map(id =>
            '<article aria-label="新项目" data-project-id="' + id + '"><div>新项目</div><div></div>' +
            '<div><div aria-label="更多操作">更多</div></div></article>').join('');
          for (const row of list.children) row.querySelector('[aria-label="更多操作"]').onclick = () => {
            setTimeout(() => {
              const menu = document.createElement("div");
              menu.setAttribute("role", "menu");
              menu.innerHTML = '<span>删除</span>';
              document.body.append(menu);
              menu.onclick = () => {
                menu.remove();
                const modal = document.createElement("div");
                if (row.dataset.projectId === "old-1") {
                  modal.className = "semi-modal-content";
                  modal.setAttribute("role", "dialog");
                  modal.setAttribute("aria-labelledby", "semi-modal-title");
                  modal.innerHTML = '<h5 id="semi-modal-title"><div>确定删除工程文件？</div></h5>' +
                    '<div>确认删除<span class="deleteConfirmTarget-fixture">新项目</span>吗？删除后将进入回收站。</div>' +
                    '<button aria-label="cancel"><span>取消</span></button><button aria-label="confirm" disabled>' +
                    '<span class="semi-button-content">删除</span></button>';
                } else {
                  modal.className = "semi-popconfirm";
                  modal.innerHTML = '<button aria-label="确认删除"><span>确定</span></button>';
                }
                document.body.append(modal);
                const action = modal.querySelector("button:last-child");
                setTimeout(() => { action.disabled = false; }, 250);
                action.onclick = async () => {
                  await saveRemovedProject(row.dataset.projectId, performance.now() - tabOpened);
                  setTimeout(() => {
                    row.remove();
                    modal.remove();
                  }, 220);
                };
              };
            }, 150);
          };
          list.insertAdjacentHTML("beforeend", '<article aria-label="新项目">没有更多操作的工程</article>');
          list.setAttribute("aria-busy", "false");
        }, 750);
      };
    </script>` }));
  await deleteQishuiUnlinkedProjects(page, () => {}, new Set(["protected"]));
  assert.deepEqual(removed, ["old-1", "old-2"]);
  assert.equal(await page.locator('article[aria-label="新项目"]').count(), 2);
  assert.equal(await page.evaluate(() => window.wrongDelete), undefined);
  assert.equal(await page.evaluate(() => window.wrongConfirm), undefined);
  assert.equal(await page.evaluate(() => window.wrongDialogDelete), undefined);
});

for (const mode of ["点击链接", "链接被遮挡", "手填工程链接", "手填工程授权提交", "计划授权提交", "计划截断重跑"]) test(`汽水工程跳转从当前作品更多菜单等待本次 AI 回复，再进入发布设置（${mode}）`, { timeout: 45_000 }, async t => {
  const blocked = mode === "链接被遮挡";
  const manualSubmit = mode === "手填工程授权提交";
  const manual = mode === "手填工程链接" || manualSubmit;
  const automatic = mode === "计划授权提交" || manualSubmit;
  const rejected = mode === "计划截断重跑";
  const title = "扫露";
  const { page, settings } = await setup(t, studio, () => astraRelease(title));
  const projectUrl = origin + "/studio/agent?locate_type=music_project&session_id=fixture-project&locate_payload=" +
    encodeURIComponent(JSON.stringify({ project_id: "7718520900253223720" }));
  const issueUrl = origin + "/console/complete-publish-astra?enter_from=astra&issuedId=7718521611351034624";
  let projectVisits = 0;
  const releaseVisits = [];
  let reviewVisits = 0;
  await page.context().route("**/console/review", route => {
    reviewVisits++;
    assert.equal(checkpoints.at(-1)?.phase, "submitting");
    assert.equal(runner.status(settings.accountId)?.step, "waiting-review");
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>已完成作品上传，审核中...</h1>" });
  });
  await page.context().route("**/console/complete-publish-astra?**", route => {
    releaseVisits.push(route.request().url());
    let body = astraRelease(title).replace('id="accept" disabled', 'id="accept" aria-label="确认提交" disabled')
      .replace('>同意授权</button>', '><span>同意授权</span></button>');
    if (rejected) body = body.replace(
      '<button data-action="submit" data-ready="true" onclick="document.querySelector(\'#agreement\').hidden=false">发布歌曲</button>',
      '<button data-action="submit" data-ready="true" onclick="document.getElementById(\'cutoff\').hidden=false">发布歌曲</button>' +
      '<div id="cutoff" hidden>音频结尾有明显截断感，请调整淡出效果后重新上传</div>');
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  await page.context().route("**/studio/agent?**", route => {
    assert.equal(route.request().url(), projectUrl);
    projectVisits++;
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `
      <div class="chatPanel-fixture" data-parked="true">
        <div class="assistantMessageRow-fixture" data-agent-message-id="export">
          <div class="projectExportCard-fixture" aria-label="${title}"><button aria-label="更多操作"
            onclick="document.body.dataset.wrong='parked'">更多</button></div>
        </div>
      </div>
      <main data-testid="agent-message-list">
        <div class="assistantMessageRow-fixture" data-agent-message-id="old">
          已完成思考 <a href="/console/complete-publish-astra?issuedId=old">历史发行链接</a>
        </div>
      </main>
      <script>
        window.addEventListener("load", () => setTimeout(() => {
          const messages = document.querySelector("main");
          const exported = document.createElement("div");
          exported.className = "assistantMessageRow-fixture";
          exported.dataset.agentMessageId = "export";
          exported.innerHTML = '<div class="projectExportCard-fixture" aria-label="${title}" aria-disabled="true">' +
            '<button aria-label="更多操作">更多</button></div>';
          messages.append(exported);
          exported.querySelector("button").onclick = () => {
            document.body.dataset.more = "yes";
            const item = document.createElement("button");
            item.textContent = "发行歌曲";
            item.setAttribute("aria-busy", "true");
            setTimeout(() => item.removeAttribute("aria-busy"), 850);
            document.body.append(item);
            item.onclick = () => {
              if (item.hasAttribute("aria-busy")) return;
              item.remove();
              const reply = document.createElement("div");
              reply.className = "assistantMessageRow-fixture";
              reply.dataset.agentMessageId = "new-issue";
              reply.innerHTML = '<p>已完成思考</p><div class="markdownContent-fixture"><a target="_blank" href="/console/complete-publish-astra?issuedId=partial">未完成</a></div>';
              messages.append(reply);
              setTimeout(() => {
                reply.setAttribute("aria-busy", "false");
                reply.innerHTML = '<p>已完成思考</p><p>这首歌可以发行，可以复制打开下面的链接，提交发行信息：</p>' +
                  '<div class="markdownContent-fixture"><a target="_blank" href="${issueUrl}">打开正式发行链接</a></div>' +
                  '<button aria-label="点赞回复">点赞</button>';
                if (${blocked}) {
                  const link = reply.querySelector('a');
                  link.style.cssText = 'position:fixed;left:30px;top:180px;';
                  const cover = document.createElement("div");
                  cover.style.cssText = 'position:fixed;left:0;top:140px;width:100vw;height:150px;z-index:100';
                  document.body.append(cover);
                }
              }, 850);
            };
          };
        }, 650));
      </script>` });
  });
  const checkpoints = [];
  const root = path.resolve("../rainfall-studio-build", `qishui-project-release-test-${randomUUID()}`);
  await mkdir(root, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = new QishuiStudio(root, async checkpoint => checkpoints.push(checkpoint));
  const source = { requestId: randomUUID(), state: "completed", step: "project-link-ready", title,
    candidateId: "301_302", projectUrl };
  assert.throws(() => runner.releaseConversation(source, projectUrl.replace("fixture-project", "another-project"),
    settings, () => {}, async () => page), /QISHUI_CANDIDATE_UNAVAILABLE/u);
  if (manual) {
    runner.releaseProject({ accountId: settings.accountId, publicationAccountId: randomUUID(), writingMode: "classic", projectUrl,
      ...(manualSubmit ? { confirmAuthorization: true } : {}) },
      { ...settings, region: "global" }, () => {}, async () => page,
      async (url, check, editor) => {
        check();
        assert.equal(editor, page);
        assert.equal(editor.url(), projectUrl);
        assert.equal(editor.context().pages().length, 1);
        const publisher = await editor.context().newPage();
        await publisher.goto(url);
        return publisher;
      });
  } else runner.releaseConversation(source, projectUrl, { ...settings, region: "global" }, () => {}, async () => page, undefined,
    automatic || rejected ? { runId: "fixture-plan", check: async () => {}, releaseSource: { field: "projectUrl" } } : undefined);
  const waitUntilIdle = async () => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const status = runner.status(settings.accountId);
      if (status?.state !== "running") return status;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return runner.status(settings.accountId);
  };
  const pending = await waitUntilIdle();
  assert.equal(pending?.state, rejected ? "failed" : automatic ? "completed" : "authorization", JSON.stringify(pending));
  assert.deepEqual(checkpoints.map(record => [record.phase, record.projectUrl, record.releaseUrl]),
    [...(manual ? [["exported", projectUrl, undefined]] : []),
      ["releasing", projectUrl, undefined], ["releasing", projectUrl, issueUrl],
      ...(automatic ? [["submitting", projectUrl, issueUrl], ["reviewing", projectUrl, issueUrl]] : [])]);
  if (manual) {
    assert.equal(pending.title, title);
    assert.ok(checkpoints.every(record => record.manualProject && record.title === title));
  }
  assert.equal(projectVisits, 1);
  assert.deepEqual(releaseVisits, [issueUrl]);
  assert.equal(page.url(), projectUrl);
  if (!blocked && !manualSubmit) {
    assert.equal(await page.locator("body").getAttribute("data-more"), "yes");
    assert.equal(await page.locator("body").getAttribute("data-wrong"), null);
  }
  if (rejected) {
    assert.equal(pending.reason, "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE");
    assert.equal(reviewVisits, 0);
    assert.ok(pending.screenshotId);
  } else if (automatic) {
    assert.equal(pending.step, "in-review");
    assert.equal(reviewVisits, 1);
    if (manualSubmit && !page.isClosed()) await page.waitForEvent("close", { timeout: 5_000 });
  } else {
    const publisher = page.context().pages().find(tab => tab.url() === issueUrl);
  assert.notEqual(publisher, page);
    assert.equal(await publisher.getByRole("dialog", { name: "歌曲授权确认" }).isVisible(), true);
    assert.equal(await publisher.getByRole("checkbox").isChecked(), false);
    assert.equal(await publisher.getByRole("button", { name: "确认提交" }).isEnabled(), false);
    assert.equal(reviewVisits, 0);
    if (manual) {
      runner.authorize(settings.accountId, pending.requestId);
      assert.equal((await waitUntilIdle())?.state, "completed");
      assert.equal(reviewVisits, 1);
      assert.deepEqual(checkpoints.slice(-2).map(item => item.phase), ["submitting", "reviewing"]);
    }
  }
});

test("汽水手填工程打开失败后保存本次参数", async t => {
  const dir = path.resolve("../rainfall-studio-build", `qishui-manual-failure-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const accountId = randomUUID();
  const params = { accountId, publicationAccountId: randomUUID(), writingMode: "ai",
    projectUrl: origin + "/studio/agent?locate_type=music_project&session_id=project&locate_payload=" +
      encodeURIComponent('{"project_id":"1234"}'), releaseLyrics: "第一行\n第二行" };
  let recorded;
  const saved = new Promise(resolve => { recorded = resolve; });
  const runner = new QishuiStudio(dir, async () => assert.fail("未加载时不能创建检查点"), undefined, async failure => recorded(failure));
  const run = runner.releaseProject(params, { accountId, promptTemplateId: null }, () => {},
    async () => { throw Error("QISHUI_PROJECT_URL_UNVERIFIED"); }, async () => assert.fail("发行页未打开"));
  const failure = await saved;
  assert.deepEqual(Object.fromEntries(Object.keys(params).map(key => [key, failure[key]])), params);
  assert.equal(failure.reason, "QISHUI_PROJECT_URL_UNVERIFIED");
  assert.equal(failure.requestId, run.requestId);
});

const astraWithMissingLyricsAndCover = (title, confirmCover, existingLyrics, layout = "standard", uploadFailures = 0) => astraRelease(title) + `
  <script>
  const publish = document.querySelector('[data-action="submit"]');
  const upload = document.querySelector("#upload-details [data-song]");
  const coverData = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="1440"><rect width="1440" height="1440" fill="blue"/></svg>');
  const liveLabels = ${layout === "live-labels"};
  if (liveLabels) publish.innerHTML = "<span>发布歌曲</span>";
  let attempts = 0;
  publish.onclick = () => {
    document.body.dataset.publishAttempts = String(++attempts);
    if (attempts > 1) {
      if (document.body.dataset.uploaded === "yes") document.querySelector("#agreement").hidden = false;
      else document.body.dataset.premature = "yes";
      return;
    }
    if (liveLabels) publish.setAttribute("aria-label", "提交发行资料");
    upload.hidden = false;
    upload.parentElement.hidden = false;
    upload.insertAdjacentHTML("beforeend",
      '<div data-field="songs.0.lyricText"><div>歌词</div><textarea maxlength="10000"></textarea>' +
      (${existingLyrics === undefined} ? '<div role="alert">您上传的音频非纯音乐，请填写歌词</div>' : '') + '</div>' +
      '<div data-field="album.cover"><div role="button" data-action="pick-file"><input type="file" hidden>' +
      '<span>点击添加或将图片拖到此处上传，</span><span>或选择</span>' +
      '<span data-cover-entry ${layout === "standard" ? 'role="button" data-action="ai-cover" tabindex="-1"' : ""}>智能生成封面</span></div>' +
      '<div role="alert">请上传专辑封面</div></div>');
    upload.querySelector("textarea").value = ${JSON.stringify(existingLyrics ?? "")};
    upload.querySelector("textarea").oninput = event => {
      document.body.dataset.lyrics = event.target.value;
      upload.querySelector('[data-field="songs.0.lyricText"] [role="alert"]')?.remove();
    };
    const field = upload.querySelector('[data-field="album.cover"]');
    const failures = ${uploadFailures};
    if (failures) {
      const unrelatedRetry = document.createElement("div");
      unrelatedRetry.textContent = "重试";
      unrelatedRetry.onclick = () => { document.body.dataset.unrelatedRetry = "yes"; };
      field.before(unrelatedRetry);
    }
    field.querySelector('[data-action="pick-file"]').onclick = event => {
      if (event.target.matches('input')) return;
      document.body.dataset.uploadPicker = "yes";
      field.querySelector('input').click();
    };
    const smart = field.querySelector("[data-cover-entry]");
    if (${layout === "blocked"}) smart.style.pointerEvents = "none";
    if (${layout === "blur-reflow"}) {
      field.querySelector('[data-action="pick-file"]').style.minWidth = "650px";
      smart.style.display = "inline-block";
      upload.querySelector("textarea").addEventListener("blur", () => {
        smart.style.transform = "translateX(200px)";
        document.body.dataset.lyricsBlurred = "yes";
      });
    }
    smart.onclick = event => {
      event.stopPropagation();
      document.body.dataset.smartCover = "yes";
      document.body.dataset.smartClicks = String(Number(document.body.dataset.smartClicks || 0) + 1);
      document.body.dataset.smartTrusted = String(event.isTrusted);
      const notice = document.createElement("div");
      notice.setAttribute("role", "dialog");
      notice.innerHTML = "<h5>使用须知</h5><button><span>暂不使用</span></button><button><span>我已知晓</span></button>";
      document.body.append(notice);
      const acknowledge = notice.querySelector("button:last-child");
      if (liveLabels) acknowledge.setAttribute("aria-label", "确认阅读");
      acknowledge.onclick = () => {
        document.body.dataset.notice = "yes";
        notice.remove();
        setTimeout(() => {
          const editor = document.createElement("div");
          editor.setAttribute("role", "dialog");
          editor.innerHTML = liveLabels
            ? '<h4>智能封面</h4><section><div><h5><span>1.</span> 描述封面内容</h5></div><div><textarea></textarea></div>' +
              '<button aria-label="生成图片"><span>一键生成封面 </span><strong>（今日已使用 1/20）</strong></button>' +
              '<button disabled aria-label="采用生成结果"><span>使用封面</span></button></section>'
            : '<section><div><h5>描述封面内容</h5></div><textarea maxlength="20"></textarea>' +
              '<button><span>一键生成封面</span></button></section>';
          document.body.append(editor);
          editor.querySelector("button").onclick = () => {
            document.body.dataset.prompt = editor.querySelector("textarea").value;
            if (liveLabels) {
              editor.insertAdjacentHTML("beforeend", '<div>封面生成中请耐心等待</div>');
              editor.querySelector("button:last-child").disabled = false;
              editor.querySelector("button:last-child").onclick = () => { document.body.dataset.earlyUse = "yes"; };
            }
            setTimeout(() => {
              editor.innerHTML = liveLabels
                ? '<button aria-label="采用生成结果"><span>使用封面</span></button>'
                : '<button><span>使用封面</span></button>';
              editor.querySelector("button").onclick = () => {
                let uploads = 0;
                const uploadCover = () => {
                  editor.remove();
                  field.setAttribute("aria-busy", "true");
                  field.querySelector("[data-cover-retry]")?.remove();
                  setTimeout(() => {
                    field.setAttribute("aria-busy", "false");
                    if (uploads++ < failures) {
                      field.insertAdjacentHTML("afterbegin", '<div data-cover-retry>重试</div>');
                      field.querySelector("[data-cover-retry]").onclick = () => {
                        document.body.dataset.coverRetries = String(Number(document.body.dataset.coverRetries || 0) + 1);
                        // The previous button stays visible briefly while the server starts the retry.
                        setTimeout(uploadCover, 850);
                      };
                      return;
                    }
                    field.innerHTML = '<img alt="本次封面" src="' + coverData + '">';
                    document.body.dataset.uploaded = "yes";
                  }, 950);
                };
                if (!${confirmCover}) return uploadCover();
                setTimeout(() => {
                  const confirmation = liveLabels ? document.createElement("div") : editor;
                  if (liveLabels) {
                    confirmation.setAttribute("role", "dialog");
                    document.body.append(confirmation);
                  }
                  confirmation.innerHTML = liveLabels
                    ? '<h5>使用须知</h5><button aria-label="确认采用"><span>确定使用</span></button>'
                    : '<button><span>确定使用</span></button>';
                  confirmation.querySelector("button").onclick = () => {
                    document.body.dataset.confirmed = "yes";
                    if (liveLabels) confirmation.remove();
                    uploadCover();
                  };
                }, 500);
              };
            }, 650);
          };
        }, 450);
      };
    };
  };
  if (${layout === "notice-open"}) {
    publish.click();
    document.querySelector("[data-cover-entry]").click();
  }
  </script>`;

for (const confirmCover of [false, true]) test(`汽水使用上游歌词补填并等智能封面上传（${confirmCover ? "需要确认" : "直接使用"}）`, { timeout: 45_000 }, async t => {
  const title = "线断余尘";
  const { page, settings, guard } = await setup(t, studio, () => astraWithMissingLyricsAndCover(title, confirmCover));
  await page.goto(origin + "/console/complete-publish-astra?issuedId=123");
  const lyrics = "线断余尘，等旧梦醒来\n窗沿听见雨落又停\n原歌词应完整保留";
  assert.equal(await prepareQishuiAuthorization(page, title, { ...settings, songType: "vocal", region: "global" },
    guard, undefined, false, lyrics.replaceAll("\n", "\r\n")), "本次授权条款");
  const state = await page.locator("body").evaluate(node => ({ ...node.dataset }));
  assert.equal(state.lyrics, lyrics);
  assert.equal(state.prompt, lyrics.slice(0, 20).trimEnd());
  assert.equal(state.publishAttempts, "2");
  assert.equal(state.notice, "yes");
  assert.equal(state.uploaded, "yes");
  assert.equal(state.confirmed, confirmCover ? "yes" : undefined);
  assert.equal(state.premature, undefined);
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

test("汽水按官网文字接续智能封面，等生成和上传完成再发布", { timeout: 45_000 }, async t => {
  const title = "灯灭了字还温";
  const lyrics = "窗沿听见雨落，借一程风雪换一程真。".repeat(6);
  const { page, settings, guard } = await setup(t, studio, () => astraWithMissingLyricsAndCover(title, true, lyrics, "live-labels"));
  await page.goto(origin + "/console/complete-publish-astra?issuedId=127");
  assert.equal(await prepareQishuiAuthorization(page, title, { ...settings, region: "global" },
    guard, undefined, false, lyrics), "本次授权条款");
  const state = await page.locator("body").evaluate(node => ({ ...node.dataset }));
  assert.equal(state.notice, "yes");
  assert.equal(state.prompt, lyrics.slice(0, 50));
  assert.equal(state.earlyUse, undefined);
  assert.equal(state.confirmed, "yes");
  assert.equal(state.uploaded, "yes");
  assert.equal(state.premature, undefined);
  assert.equal(state.publishAttempts, "2");
  assert.equal(await page.locator('[data-field="songs.0.lyricText"] textarea').inputValue(), lyrics);
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

for (const failures of [2, 4]) test(`汽水专辑封面只重试当前上传，最多三次（初始上传后${failures === 2 ? "重试成功" : "仍失败"}）`,
  { timeout: 45_000 }, async t => {
    const title = "灯灭了字还温";
    const lyrics = "山外可有人叩柴门";
    const { page, settings, guard } = await setup(t, studio,
      () => astraWithMissingLyricsAndCover(title, true, lyrics, "standard", failures));
    await page.goto(origin + "/console/complete-publish-astra?issuedId=128");
    const publish = prepareQishuiAuthorization(page, title, { ...settings, region: "global" }, guard, undefined, false, lyrics);
    if (failures === 2) {
      assert.equal(await publish, "本次授权条款");
    } else {
      await assert.rejects(publish, /QISHUI_RELEASE_COVER_UPLOAD_RETRY_EXHAUSTED/u);
    }
    const state = await page.locator("body").evaluate(node => ({ ...node.dataset }));
    assert.equal(state.coverRetries, failures === 2 ? "2" : "3");
    assert.equal(state.unrelatedRetry, undefined);
    assert.equal(state.smartClicks, "1");
    assert.equal(state.publishAttempts, failures === 2 ? "2" : "1");
  });

for (const layout of ["bare", "blocked", "notice-open"]) test(`汽水使用实际封面文字入口并处理使用须知（${layout}）`, { timeout: 45_000 }, async t => {
  const title = "薜荔香";
  const existing = "莫问来路\n此身已化山岚";
  const { page, settings, guard } = await setup(t, studio, () => astraWithMissingLyricsAndCover(title, false, existing, layout));
  await page.goto(origin + "/console/complete-publish-astra?issuedId=125");
  const pickers = [];
  page.on("filechooser", picker => pickers.push(picker));
  assert.equal(await prepareQishuiAuthorization(page, title, { ...settings, region: "global" },
    guard, undefined, false, "不同的上游歌词"), "本次授权条款");
  const body = await page.locator("body").evaluate(node => ({ ...node.dataset }));
  assert.equal(await page.locator('[data-field="songs.0.lyricText"] textarea').inputValue(), existing);
  assert.equal(body.lyrics, undefined);
  assert.equal(body.prompt, existing);
  assert.equal(body.smartCover, "yes");
  assert.equal(body.smartClicks, "1");
  assert.equal(body.smartTrusted, "false");
  assert.equal(body.uploadPicker, undefined);
  assert.equal(pickers.length, 0);
  assert.equal(body.publishAttempts, "2");
  assert.equal(await page.getByRole("checkbox").isChecked(), false);
});

test("汽水填写歌词后封面入口重排时仍只触发智能封面", { timeout: 40_000 }, async t => {
  const title = "壁生烟";
  const lyrics = "烟从壁间起\n旧梦见花开";
  const { page, settings, guard } = await setup(t, studio,
    () => astraWithMissingLyricsAndCover(title, false, undefined, "blur-reflow"));
  await page.goto(origin + "/console/complete-publish-astra?issuedId=126");
  const pickers = [];
  page.on("filechooser", picker => pickers.push(picker));
  assert.equal(await prepareQishuiAuthorization(page, title, { ...settings, songType: "vocal", region: "global" },
    guard, undefined, false, lyrics), "本次授权条款");
  const body = await page.locator("body").evaluate(node => ({ ...node.dataset }));
  assert.equal(body.lyricsBlurred, "yes");
  assert.equal(body.smartClicks, "1");
  assert.equal(body.notice, "yes");
  assert.equal(body.uploadPicker, undefined);
  assert.equal(pickers.length, 0);
  assert.equal(body.publishAttempts, "2");
});

test("汽水保留缺少上游歌词的发布表单并报告原因", { timeout: 25_000 }, async t => {
  const title = "线断余尘";
  const { page, settings, guard } = await setup(t, studio, () => astraWithMissingLyricsAndCover(title, false));
  await page.goto(origin + "/console/complete-publish-astra?issuedId=124");
  await assert.rejects(prepareQishuiAuthorization(page, title, { ...settings, songType: "vocal", region: "global" }, guard),
    /QISHUI_RELEASE_LYRICS_REQUIRED/u);
  assert.equal(await page.locator("body").getAttribute("data-publish-attempts"), "1");
  assert.equal(await page.locator("body").getAttribute("data-notice"), null);
});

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
    .replace('<section data-step-panel="authInfo">', '<section data-step-panel="authInfo" hidden>') +
    releaseWorkInfoDialog.replace('id="work-info-error"', 'id="work-info-error" hidden');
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

test("汽水等待发行音频时出现作品信息获取失败，终止等待且不点击发布", { timeout: 15_000 }, async t => {
  const { page, settings, guard } = await setup(t, studio, astraRelease);
  const title = "历史作品";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  await page.evaluate(() => {
    document.querySelector('[data-clips-slot]').setAttribute('aria-busy', 'true');
    document.querySelector('button[data-ready]').addEventListener('click', () => { document.body.dataset.publishClicked = '1'; });
  });
  const steps = [];
  let showFailure;
  await assert.rejects(prepareQishuiAuthorization(page, title, settings, guard, step => {
    steps.push(step);
    if (step === "waiting-release-data") showFailure = page.evaluate(dialog => {
      setTimeout(() => document.body.insertAdjacentHTML('beforeend', dialog), 500);
    }, releaseWorkInfoDialog);
  }),
    { message: "QISHUI_RELEASE_WORK_INFO_FAILED" });
  await showFailure;
  assert.ok(steps.includes("waiting-release-data"));
  assert.equal(await page.locator("body").getAttribute("data-publish-clicked"), null);
});

test("汽水等待授权弹窗时报告作品信息获取失败", { timeout: 15_000 }, async t => {
  const { page, settings, guard } = await setup(t, studio, title => release(title).replace(
    '<button onclick="document.querySelector(\'#agreement\').hidden=false">',
    '<button onclick="document.querySelector(\'#work-info-error\').hidden=false">') +
    releaseWorkInfoDialog.replace('id="work-info-error"', 'id="work-info-error" hidden'));
  const title = "历史作品";
  await page.goto(origin + "/console/complete-publish?title=" + encodeURIComponent(title));
  const steps = [];
  await assert.rejects(prepareQishuiAuthorization(page, title, settings, guard, step => steps.push(step)),
    { message: "QISHUI_RELEASE_WORK_INFO_FAILED" });
  assert.equal(steps.at(-1), "waiting-authorization");
  assert.equal(await page.getByRole("dialog", { name: "歌曲授权确认" }).count(), 0);
});

for (const settingsOpen of [true, false]) {
  test(`汽水侧栏导航不可用时${settingsOpen ? "沿用已展开的发布设置" : "使用设置区自己的展开按钮"}`, { timeout: 35_000 }, async t => {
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
    let settingsReached = false;
    assert.equal(await prepareQishuiAuthorization(page, title, settings, () => {
      if (!settingsReached && Date.now() > finishBy) throw Error("TEST_RELEASE_SETTINGS_NOT_REACHED");
    }, step => {
      if (step === "waiting-release-data") settingsReached = true;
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

const inlineAstraRelease = title => astraRelease(title).split('<button data-action="submit"')[0] + `
  <div>
    <button type="button" data-action="submit" aria-disabled="true" disabled onclick="submitRelease()"><span>确认授权并发布</span></button>
    <div>
      <span class="douyin-music-checkbox"><span class="douyin-music-checkbox-inner">
        <input type="checkbox" aria-checked="false" aria-labelledby="inline-consent-label" style="opacity:0">
        <span class="douyin-music-checkbox-inner-display" onclick="checkConsent()">□</span>
      </span><span id="inline-consent-label">我已阅读并同意</span></span>
      <button type="button" onclick="document.body.dataset.linkOpened='1'">《汽水音乐合作平台授权协议》</button>
    </div>
  </div>
  <div id="review" hidden>已完成作品上传，审核中...</div>
  <script>
    const events = [];
    function checkConsent() {
      const input = document.querySelector('[type="checkbox"]');
      input.checked = !input.checked;
      input.setAttribute('aria-checked', String(input.checked));
      events.push('checkbox');
      document.body.dataset.events = JSON.stringify(events);
      setTimeout(() => {
        const submit = document.querySelector('[data-action="submit"]');
        submit.disabled = !input.checked;
        submit.setAttribute('aria-disabled', String(submit.disabled));
      }, 350);
    }
    function submitRelease() {
      if (!document.querySelector('[type="checkbox"]').checked) return;
      events.push('submit');
      document.body.dataset.events = JSON.stringify(events);
      document.querySelector('#review').hidden = false;
    }
  </script>`;

for (const outcome of ["通过", "再次截断", "手动", "回执冲突", "缺失"]) test(
  `汽水确认授权并发布后截断只换本批第二首（${outcome}）`, { timeout: 55_000 }, async t => {
    const warning = "音频结尾有明显截断感，请调整淡出效果后重新上传";
    const library = studio.replace("/console/complete-publish?title=", "/console/complete-publish-astra?title=") +
      "<script>addCard('401_403','原曲甲',180000);" +
      (outcome === "缺失" ? "" : "addCard('401_402','原曲乙',180000);") +
      "addCard('501_502','原曲乙',180000)</script>";
    const { page, input, settings, guard } = await setup(t, library, title => {
      const rejected = title === "原曲甲" || outcome === "再次截断";
      return inlineAstraRelease(title).replace('<div id="review"', '<div id="cutoff" hidden>' + warning + '</div><div id="review"')
        .replace("document.querySelector('#review').hidden = false;", `
          console.log("submitted:" + ${JSON.stringify(title)});
          setTimeout(() => {
            document.querySelector('#cutoff').hidden = ${!rejected};
            document.querySelector('#review').hidden = ${rejected && outcome !== "回执冲突"};
          }, 180);`);
    });
    const submitted = [];
    page.context().on("console", msg => {
      if (msg.text().startsWith("submitted:")) submitted.push(msg.text().slice(10));
    });
    const root = await studioLogRoot(t);
    const records = [], rows = new Map();
    const repo = {
      transaction: action => action(),
      maybe: (table, id) => table === "accounts" ? { id, provider: "miaoxiang" } : rows.get(id),
      save: (_, row) => rows.set(row.id, row),
      invalidatePublicationHistory: () => {},
    };
    const source = { requestId: input.requestId, state: "completed", step: "classic-instrumental-ready",
      candidateId: "401_403", title: "原曲甲", alternateTitle: "原曲乙" };
    const base = { accountId: input.accountId, requestId: input.requestId, promptTemplateId: null, at: new Date().toISOString() };
    recordQishuiStudioCheckpoint(repo, { ...base, phase: "generating" });
    recordQishuiStudioCheckpoint(repo, { ...base, candidateId: source.candidateId, title: source.title,
      alternateTitle: source.alternateTitle, phase: source.step });
    const runner = new QishuiStudio(root, async row => {
      recordQishuiStudioCheckpoint(repo, row);
      records.push(row);
    });
    const runId = randomUUID();
    runner.releaseClassicInstrumental(source, settings, guard, async () => page, undefined,
      outcome === "手动" ? { confirmAuthorization: true } : { plan: { runId, check: async () => {}, releaseSource: { field: "candidateId" } } });
    await waitForRound(runner, input.accountId);
    const result = runner.status(input.accountId);
    const switched = !["回执冲突", "缺失"].includes(outcome);
    assert.equal(result.candidateId, switched ? "401_402" : "401_403", JSON.stringify(result));
    assert.deepEqual(submitted, switched && outcome !== "手动" ? ["原曲甲", "原曲乙"] : ["原曲甲"]);
    assert.equal(result.state, { 通过: "completed", 再次截断: "failed", 手动: "authorization",
      回执冲突: "unknown", 缺失: "failed" }[outcome], JSON.stringify(result));
    if (switched) {
      assert.equal(records[2].cutoffCandidateId, source.candidateId);
      assert.throws(() => recordQishuiStudioCheckpoint(repo, records[0]), /CHECKPOINT_CHANGED/u);
    }
    if (outcome === "通过") {
      assert.deepEqual(records.map(row => row.phase), ["releasing", "submitting", "releasing", "submitting", "reviewing"]);
      const folder = path.join(root, "diagnostics", "automation");
      const files = await readdir(folder);
      const json = files.find(file => file.endsWith(".json"));
      const evidence = JSON.parse(await readFile(path.join(folder, json), "utf8"));
      assert.equal(evidence.code, "QISHUI_RELEASE_SUBMITTED_AUDIO_CUTOFF");
      assert.equal(evidence.runId, runId);
      assert.ok(files.includes(json.replace(".json", ".png")));
      assert.doesNotMatch(await readFile(path.join(folder, json.replace(".json", ".html")), "utf8"), /原曲甲|<script/u);
    }
    await runner.closePlanPages(runId);
  });


test("汽水确认授权并发布前重新等待完整版和高光片段上传", async t => {
  const { page, settings, guard } = await setup(t, studio, inlineAstraRelease);
  const title = "暖罄鸣弦";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await page.evaluate(() => {
    const full = document.querySelector('[data-audio-row="full"]');
    const clips = document.querySelector('[data-clips-slot]');
    const notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.textContent = "第 1 首《暖罄鸣弦》-高光片段: 尚未上传完成, 请等待上传完成";
    document.body.append(notice);
    full.setAttribute("aria-busy", "true");
    clips.setAttribute("aria-busy", "true");
    setTimeout(() => {
      full.removeAttribute("aria-busy");
      document.body.dataset.fullUploaded = "yes";
    }, 700);
    setTimeout(() => {
      clips.removeAttribute("aria-busy");
      document.body.dataset.clipUploaded = "yes";
    }, 1300);
    setTimeout(() => notice.remove(), 2300);
  });
  let dispatches = 0;
  await authorizeQishuiRelease(page, title, terms, settings, guard, async () => {
    dispatches++;
    const { fullUploaded, clipUploaded } = await page.locator("body").evaluate(body => body.dataset);
    assert.equal(fullUploaded, "yes");
    assert.equal(clipUploaded, "yes");
    assert.equal(await page.getByRole("alert").count(), 0);
  });
  assert.equal(dispatches, 1);
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

test("汽水片段类型标签在93%和进度消失但无法播放时均不能确认就绪", async t => {
  const { page } = await setup(t, studio, inlineAstraRelease);
  const title = "旧时光慢趟";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const audio = releaseAudioReadiness(page, title);
  const clip = page.locator('[data-audio-row="clips"] [data-variant="filled"]');
  await clip.evaluate(row => {
    row.querySelector(".CB0O9").innerHTML = '<span class="spinGrey-D91e_i" aria-hidden="true"></span>';
    row.insertAdjacentHTML("beforeend", '<div class="progressBar-if_yu_"><div class="progress-a3SHGC" style="width: 93%"></div></div>');
  });
  assert.equal(await audio.pending(), "release-audio-loading");
  await clip.evaluate(row => {
    row.querySelector(".CB0O9").innerHTML = '<svg class="playStatusIcon-yT8Of4"></svg>';
    row.querySelector('[class^="progressBar-"]').firstElementChild.style.width = "100%";
  });
  assert.equal(await audio.pending(), "release-audio-loading");
  await clip.evaluate(row => {
    row.querySelector('[class^="progressBar-"]').remove();
    row.querySelector(".CB0O9").innerHTML = "";
  });
  assert.equal(await audio.pending(), "release-clip-unverified");
  await clip.evaluate(row => { row.querySelector(".CB0O9").innerHTML = '<svg class="playStatusIcon-yT8Of4"></svg>'; });
  assert.equal(await audio.pending(), undefined);
  const full = page.locator('[data-audio-row="full"]');
  await full.evaluate(row => {
    row.insertAdjacentHTML("beforeend", '<div class="detectingMessage-QXLV7Q">完整版音频检测中，请稍后</div>');
  });
  assert.equal(await audio.pending(), "release-audio-loading");
  await full.getByText("完整版音频检测中，请稍后", { exact: true }).evaluate(message => message.remove());
  const clips = page.locator('[data-audio-row="clips"]');
  await clips.evaluate(row => {
    row.insertAdjacentHTML("beforeend", '<div data-variant="filled" id="another-clip">另一段音频<span>剪辑版</span></div>');
  });
  assert.equal(await audio.pending(), "release-clip-unverified");
  await clips.locator("#another-clip").evaluate(row => {
    row.insertAdjacentHTML("beforeend", '<button aria-label="播放"></button>');
  });
  assert.equal(await audio.pending(), undefined);
});

test("汽水完整版检测和片段上传未结束时不点击确认授权并发布", async t => {
  const { page, settings, guard } = await setup(t, studio, inlineAstraRelease);
  const title = "旧时光慢趟";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await page.evaluate(() => {
    const full = document.querySelector('[data-audio-row="full"]');
    const clip = document.querySelector('[data-audio-row="clips"] [data-variant="filled"]');
    const fullIcon = full.querySelector(".CB0O9");
    const clipIcon = clip.querySelector(".CB0O9");
    const spinner = '<span class="spinGrey-D91e_i" aria-hidden="true"><img class="spinGreyRing-wOsMcN" alt=""></span>';
    const playable = '<svg class="playStatusIcon-yT8Of4" aria-hidden="true"></svg>';
    fullIcon.className = clipIcon.className = "playIconArea-CB0O9o";
    fullIcon.innerHTML = clipIcon.innerHTML = spinner;
    full.insertAdjacentHTML("beforeend", '<div class="detectingMessage-QXLV7Q">完整版音频检测中，请稍后</div>');
    clip.insertAdjacentHTML("beforeend", '<div class="progressBar-if_yu_"><div class="progress-a3SHGC" style="width: 4%"></div></div>');
    const progress = clip.querySelector(".progressBar-if_yu_");
    document.body.dataset.audioStage = "detecting-and-4";
    document.querySelector('[data-action="submit"]').addEventListener("click", () => {
      document.body.dataset.audioStageAtClick = document.body.dataset.audioStage;
    });
    setTimeout(() => {
      fullIcon.innerHTML = playable;
      full.querySelector('[class^="detectingMessage-"]').remove();
      progress.firstElementChild.style.width = "93%";
      document.body.dataset.audioStage = "full-ready-clip-93";
    }, 600);
    setTimeout(() => {
      progress.firstElementChild.style.width = "100%";
      clipIcon.innerHTML = playable;
      document.body.dataset.audioStage = "clip-100-progress-still-visible";
    }, 1800);
    setTimeout(() => {
      progress.remove();
      clipIcon.innerHTML = "";
      document.body.dataset.audioStage = "clip-label-only";
    }, 3100);
    setTimeout(() => {
      clipIcon.innerHTML = playable;
      document.body.dataset.audioStage = "both-playable";
    }, 4300);
  });
  await authorizeQishuiRelease(page, title, terms, settings, guard, () => {});
  assert.equal(await page.locator("body").getAttribute("data-audio-stage-at-click"), "both-playable");
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

test("汽水记录提交后音频再次上传时仍等到就绪才点击发布", async t => {
  const { page, settings, guard } = await setup(t, studio, inlineAstraRelease);
  const title = "青灯听晚风";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await authorizeQishuiRelease(page, title, terms, settings, guard, async () => {
    await page.locator('[data-audio-row="full"]').evaluate(row => {
      row.setAttribute("data-uploading", "true");
      const button = document.querySelector('[data-action="submit"]');
      button.addEventListener("click", () => {
        document.body.dataset.fullUploadingAtClick = row.getAttribute("data-uploading") ?? "no";
      });
      setTimeout(() => row.removeAttribute("data-uploading"), 1100);
    });
  });
  assert.equal(await page.locator("#review").isVisible(), true);
  assert.equal(await page.locator("body").getAttribute("data-full-uploading-at-click"), "no");
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

test("汽水官网拒绝未上传完成的音频时保留原因且不重复发布", async t => {
  const { page, settings, guard } = await setup(t, studio, title => inlineAstraRelease(title)
    .replace("document.querySelector('#review').hidden = false;",
      `document.body.insertAdjacentHTML('beforeend', '<div role="alert">高光片段: 尚未上传完成, 请等待上传完成</div>');`));
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await assert.rejects(authorizeQishuiRelease(page, title, terms, settings, guard, () => {}),
    { message: "QISHUI_RELEASE_AUDIO_NOT_READY" });
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

test("汽水页内授权先勾选协议，等待按钮启用后仅提交一次", async t => {
  const { page, settings, guard } = await setup(t, studio, inlineAstraRelease);
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  assert.match(terms, /汽水音乐合作平台授权协议/u);
  const checkbox = page.getByRole("checkbox", { name: "我已阅读并同意", exact: true });
  const button = page.getByRole("button", { name: "确认授权并发布", exact: true });
  const events = async () => JSON.parse(await page.locator("body").getAttribute("data-events") ?? "[]");
  assert.deepEqual(await events(), []);
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await button.isEnabled(), false);
  let dispatches = 0;
  await authorizeQishuiRelease(page, title, terms, settings, guard, async () => {
    dispatches++;
    assert.deepEqual(await events(), ["checkbox"]);
    assert.equal(await checkbox.isChecked(), true);
    assert.equal(await button.isEnabled(), true);
  });
  assert.equal(dispatches, 1);
  assert.deepEqual(await events(), ["checkbox", "submit"]);
  assert.equal(await page.locator("body").getAttribute("data-link-opened"), null);
});

test("汽水页内授权勾选被官网重置后阻止提交", async t => {
  const { page, settings, guard } = await setup(t, studio, inlineAstraRelease);
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await assert.rejects(authorizeQishuiRelease(page, title, terms, settings, guard, async () => {
    await page.getByRole("checkbox", { name: "我已阅读并同意", exact: true }).evaluate(input => {
      input.checked = false;
    });
  }), /QISHUI_AUTHORIZATION_UNVERIFIED/u);
  assert.equal(await page.locator("#review").isVisible(), false);
});

test("汽水发布后原表单仍在，分行的上传回执只确认一次", async t => {
  const { page, settings, guard } = await setup(t, studio, title => inlineAstraRelease(title)
    .replace('<div id="review" hidden>已完成作品上传，审核中...</div>',
      '<section id="review" hidden><div><div><h2>已完成作品上传</h2><p>审核中...</p></div>' +
      '<div><button><span>查看作品</span></button></div></div><img></section>'));
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  let submittedAt, dispatches = 0;
  await authorizeQishuiRelease(page, title, terms, settings, () => {
    if (submittedAt && Date.now() - submittedAt > 4500) throw Error("fixture missing split review receipt");
  }, () => { submittedAt = Date.now(); dispatches++; });
  assert.equal(dispatches, 1);
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
  assert.equal(await page.locator("#review").isVisible(), true);
});

test("汽水忽略隐藏分行回执、其他作品状态和仅上传成功的提示，超时不重发", async t => {
  const { page, settings, guard } = await setup(t, studio, title => inlineAstraRelease(title)
    .replace("document.querySelector('#review').hidden = false;", `
      document.body.insertAdjacentHTML('beforeend',
        '<section hidden><h2>已完成作品上传</h2><p>审核中...</p><button>查看</button></section>' +
        '<section><h2>作品上传成功</h2><p>请等待上传完成</p><button>返回</button></section>' +
        '<section><h2>其他作品</h2><p>审核中</p><button>查看</button></section>' +
        '<section><h2>发布成功</h2><p>审核中，提交失败</p><button>查看</button></section>');
    `));
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let dispatches = 0;
  await assert.rejects(authorizeQishuiRelease(page, title, terms, settings, guard, () => {
    dispatches++;
    setTimeout(() => t.mock.timers.setTime(Date.now() + 90_001), 1200);
  }), /QISHUI_RELEASE_RECEIPT_UNKNOWN/u);
  assert.equal(dispatches, 1);
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

test("汽水已有审核回执时阻止再次点击发布", async t => {
  const { page, settings, guard } = await setup(t, studio, inlineAstraRelease);
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await page.locator("#review").evaluate(node => { node.hidden = false; });
  let dispatches = 0;
  await assert.rejects(authorizeQishuiRelease(page, title, terms, settings, guard, () => {
    dispatches++;
  }), /QISHUI_RELEASE_PAGE_UNVERIFIED/u);
  assert.equal(dispatches, 0);
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox"]);
});

test("汽水分行结果显示发布失败时优先报告页面错误，避免用同时出现的回执冲掉错误", async t => {
  const { page, settings, guard } = await setup(t, studio, title => inlineAstraRelease(title)
    .replace("document.querySelector('#review').hidden = false;", `
      document.querySelector('#review').hidden = false;
      document.body.insertAdjacentHTML('beforeend',
        '<section><h2>作品发布失败</h2><p>请核对发布状态</p><button>返回</button></section>');
    `));
  const title = "本次候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  const terms = await prepareQishuiAuthorization(page, title, settings, guard);
  await assert.rejects(authorizeQishuiRelease(page, title, terms, settings, guard, () => {}),
    /QISHUI_RELEASE_REVIEW_PAGE_ERROR/u);
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

test("汽水已点发布后发现页面报错，为待对账步骤保存截图", { timeout: 35_000 }, async t => {
  const { page, input, settings, guard } = await setup(t, studio, title => inlineAstraRelease(title)
    .replace("document.querySelector('#review').hidden = false;",
      "document.body.insertAdjacentHTML('beforeend', '<div role=\"alert\">发布失败，请稍后查看</div>');"));
  const root = await studioLogRoot(t);
  const checkpoints = [], runId = randomUUID();
  const runner = new QishuiStudio(root, async record => { checkpoints.push(record.phase); });
  await runner.releaseCandidate(input.accountId, input.requestId, { id: "301_302", title: "历史作品" },
    settings, guard, async () => page, undefined, undefined, { runId, check: async () => {} });
  await waitForRound(runner, input.accountId);
  const result = runner.status(input.accountId);
  assert.equal(result.state, "unknown");
  assert.equal(result.step, "waiting-review");
  assert.equal(result.reason, "QISHUI_RELEASE_REVIEW_PAGE_ERROR");
  assert.ok(result.screenshotId);
  assert.equal(result.screenshotReason, undefined);
  const evidence = JSON.parse(await readFile(path.join(root, "diagnostics", "automation", result.screenshotId + ".json"), "utf8"));
  assert.equal(evidence.hasScreenshot, true);
  assert.equal(evidence.step, "waiting-review");
  assert.equal(evidence.runId, runId);
  assert.equal(evidence.hasHtml, true);
  assert.equal(evidence.code, result.reason);
  const html = await readFile(path.join(root, "diagnostics", "automation", result.screenshotId + ".html"), "utf8");
  assert.doesNotMatch(html, /历史作品|https:|<script|发布失败/u);
  assert.deepEqual(checkpoints, ["releasing", "submitting"]);
  assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
});

for (const restored of [true, false]) test(`汽水已点发布后等待本次窗口登录${restored ? "恢复" : "确认"}且只提交一次`,
  { timeout: 30_000 }, async t => {
    const { page, settings, guard } = await setup(t, studio, title => inlineAstraRelease(title)
      .replace("document.querySelector('#review').hidden = false;", `
        document.body.insertAdjacentHTML('beforeend', '<div role="dialog" id="login"><input placeholder="请输入手机号"></div>');
        ${restored ? "setTimeout(() => { document.querySelector('#login').remove(); document.querySelector('#review').hidden = false; }, 700);" : ""}
      `));
    const title = "本次候选";
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    const terms = await prepareQishuiAuthorization(page, title, settings, guard);
    let dispatches = 0;
    const publish = authorizeQishuiRelease(page, title, terms, settings, guard, () => { dispatches++; });
    if (restored) await publish;
    else await assert.rejects(publish, /QISHUI_RELEASE_REVIEW_LOGIN_REQUIRED/u);
    assert.equal(dispatches, 1);
    assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
  });

function collapsedInlineRelease(title, renamedControls = false) {
  return inlineAstraRelease(title)
    .replace('data-nav-step="songs" data-status="complete"', 'data-nav-step="songs" data-status="incomplete"')
    .replace('  <div>\n    <button type="button" data-action="submit" aria-disabled',
      '  <footer><div>\n    <button type="button" data-test-submit aria-disabled')
    .replace('const submit = document.querySelector(\'[data-action="submit"]\');', 'const submit = document.querySelector("[data-test-submit]");')
    .replace('<span>确认授权并发布</span></button>', '<span>确认授权并发布</span></button></div><div>')
    .replace('<div id="review" hidden>', '</footer><div id="review" hidden>')
    .replaceAll('class="CB0O9"><svg class="yT8Of"></svg>', renamedControls ? 'class="wave-a"><button aria-label="播放"></button>' :
      'class="playIconArea-CB0O9o"><svg class="playStatusIcon-yT8Of4"></svg>')
    .replace('<span data-popupid="full-title">' + title + '</span>',
      '<span data-popupid="full-title">' + title + '</span><span>完整版</span><span role="img" aria-label="scissors_stroked"></span>')
    .replace('<span>(剪辑版)</span>', '<span>（剪辑版）</span>')
    .replace('<div data-field="songs.0.title">歌曲标题<input maxlength="200" value="' + title + '"></div>',
      '<div data-field="songs.0.title">歌曲标题<input maxlength="200" value="' + title + '"></div>' +
      '<div data-field="songs.0.lyricText"><div class="fieldLabel-test">歌词<span>*</span></div><textarea maxlength="10000"></textarea></div>' +
      '<div data-field="album.cover"><div data-cover-upload-box><span role="img" aria-label="image">□</span>' +
      '<span data-action="ai-cover" role="button" onclick="openCover()">智能生成封面</span></div></div>') + `
    <script>
      function openCover() {
        const editor = document.createElement("div");
        editor.innerHTML = '<div><h5>描述封面内容</h5><textarea></textarea><button>一键生成封面</button></div>';
        document.body.append(editor);
        editor.querySelector("button").onclick = () => {
          editor.innerHTML = '<button>使用封面</button>';
          editor.querySelector("button").onclick = () => {
            editor.remove();
            document.querySelector('[data-action="ai-cover"]').closest('[data-field]').innerHTML = '<img alt="封面" src="data:image/svg+xml,' + encodeURIComponent(
              '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="1440"><rect width="1440" height="1440" fill="blue"/></svg>') + '">';
            document.querySelector('[data-nav-step="songs"]').dataset.status = "complete";
          };
        };
      }
    </script>`;
}

for (const renamed of [false, true]) test(`汽水按当前音频控件打开折叠必填项并识别页内授权（${renamed ? "无图标类名" : "附件样式类名"}）`,
  { timeout: 25_000 }, async t => {
    const { page, settings, guard } = await setup(t, studio, title => collapsedInlineRelease(title, renamed));
    const title = "验收候选";
    const lyrics = "第一句测试歌词\n第二句测试歌词";
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    const vocalSettings = { ...settings, songType: "vocal" };
    const terms = await prepareQishuiAuthorization(page, title, vocalSettings, guard, undefined, false, lyrics);
    assert.match(terms, /汽水音乐合作平台授权协议/u);
    assert.equal(await page.locator('[data-field="songs.0.lyricText"] textarea').inputValue(), lyrics);
    assert.equal(await page.locator('[data-field="album.cover"] img').isVisible(), true);
    assert.equal(await page.getByRole("checkbox", { name: "我已阅读并同意" }).isChecked(), false);
    assert.equal(await page.locator("#review").isVisible(), false);
    let dispatches = 0;
    await authorizeQishuiRelease(page, title, terms, vocalSettings, guard, () => { dispatches++; });
    assert.equal(dispatches, 1);
    assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
  });

test("汽水新版折叠上传页缺少必填歌词时提示并保留表单", { timeout: 18_000 }, async t => {
  const { page, settings, guard } = await setup(t, studio, collapsedInlineRelease);
  const title = "验收候选";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  await assert.rejects(prepareQishuiAuthorization(page, title, { ...settings, songType: "vocal" }, guard),
    /QISHUI_RELEASE_LYRICS_REQUIRED/u);
  assert.equal(await page.locator('[data-field="album.cover"] [data-action="ai-cover"]').isVisible(), true);
  assert.equal(await page.getByRole("checkbox", { name: "我已阅读并同意" }).isChecked(), false);
});

for (const officialInstrumental of [false, true]) test(
  `汽水按${officialInstrumental ? "官网音频识别" : "计划纯音乐配置"}跳过歌词校验并补封面`, { timeout: 25_000 }, async t => {
    const { page, settings, guard } = await setup(t, studio, title => collapsedInlineRelease(title)
      .replace('<textarea maxlength="10000"></textarea>',
        `<textarea maxlength="10000"${officialInstrumental ? ' placeholder="当前音频识别为纯音乐，可不上传歌词"' : ""}></textarea>
         <div>您上传的音频非纯音乐，请填写歌词</div><div>请选择作词</div>`));
    const title = "晨林舒息";
    const releaseSettings = { ...settings, songType: officialInstrumental ? "vocal" : "instrumental" };
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    const terms = await prepareQishuiAuthorization(page, title, releaseSettings, guard);
    assert.match(terms, /汽水音乐合作平台授权协议/u);
    assert.equal(await page.locator('[data-field="album.cover"] img').isVisible(), true);
    assert.equal(await page.getByRole("checkbox", { name: "我已阅读并同意" }).isChecked(), false);
    assert.equal(await page.locator("#review").isVisible(), false);
    let dispatches = 0;
    await authorizeQishuiRelease(page, title, terms, releaseSettings, guard, () => { dispatches++; });
    assert.equal(dispatches, 1);
    assert.deepEqual(JSON.parse(await page.locator("body").getAttribute("data-events")), ["checkbox", "submit"]);
    assert.equal(await page.locator('[data-field="songs.0.lyricText"] textarea').inputValue(), "");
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

for (const recovers of [true, false]) {
  test(`汽水音频片段失败时只重试本曲，${recovers ? "第三次恢复后继续" : "三次仍失败时停止"}`, { timeout: 40_000 }, async t => {
    const { page, settings, guard } = await setup(t, studio, astraRelease);
    const title = "空山候";
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    await page.evaluate(canRecover => {
      const row = document.querySelector('[data-audio-row="clips"]');
      const card = row.querySelector('[data-variant="filled"]');
      const icon = card.querySelector('.CB0O9');
      const failure = document.createElement('div');
      failure.innerHTML = '<div>上传高光片段失败</div>';
      failure.hidden = true;
      row.insertBefore(failure, card.nextSibling);
      const retry = document.createElement('button');
      retry.innerHTML = '<span role="img" aria-label="refresh">↻</span>';
      retry.hidden = true;
      card.append(retry);
      const wrong = retry.cloneNode(true);
      wrong.hidden = false;
      wrong.onclick = () => { document.body.dataset.wrongRetry = '1'; };
      document.body.append(wrong);
      const publish = document.querySelector('[data-action="submit"]');
      publish.addEventListener('click', () => { document.body.dataset.published = '1'; });
      const pending = () => {
        failure.hidden = retry.hidden = true;
        icon.innerHTML = '<span class="D91e_">生成中</span>';
        publish.dataset.ready = 'false';
      };
      const fail = () => {
        icon.innerHTML = '<span role="img" aria-label="alert_circle">!</span>';
        failure.hidden = retry.hidden = false;
      };
      pending();
      setTimeout(fail, 500);
      retry.onclick = () => {
        const count = Number(document.body.dataset.clipRetries || 0) + 1;
        document.body.dataset.clipRetries = String(count);
        // The old error and control can remain visible while the retry takes effect.
        setTimeout(pending, 600);
        setTimeout(() => {
          if (!canRecover || count !== 3) return fail();
          icon.innerHTML = '<svg class="yT8Of"></svg>';
          publish.dataset.ready = 'true';
        }, 1200);
      };
    }, recovers);

    const result = prepareQishuiAuthorization(page, title, settings, () => {
      t.signal.throwIfAborted();
      guard();
    });
    if (recovers) assert.equal(await result, "本次授权条款");
    else await assert.rejects(result, /QISHUI_RELEASE_CLIP_RETRY_EXHAUSTED/u);
    assert.equal(await page.locator('body').getAttribute('data-clip-retries'), '3');
    assert.equal(await page.locator('body').getAttribute('data-wrong-retry'), null);
    assert.equal(await page.locator('body').getAttribute('data-published'), recovers ? '1' : null);
  });
}

for (const [width, height, lazy] of [[800, 500, true], [1440, 900, false]]) {
  test(`汽水按页面字段定位视口外的发行信息（${width}×${height}）`, { timeout: 40_000 }, async t => {
    const { page, settings } = await setup(t, studio, astraRelease);
    const title = "视口外的发行表单";
    await page.setViewportSize({ width, height });
    await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
    await page.evaluate(lazy => {
      const panel = document.querySelector('[data-step-panel="authInfo"]');
      const range = panel.querySelector(".semi-form-field");
      const links = panel.querySelector('[data-release-slot="homeLinks"]');
      const scroller = document.createElement("div");
      scroller.style.cssText = "height:55vh;overflow:auto;overflow-anchor:none";
      panel.before(scroller);
      scroller.append(panel);
      const spacer = document.createElement("div");
      spacer.style.height = "1300px";
      const info = document.createElement("section");
      info.innerHTML = '<h2>发行信息</h2>';
      const timing = document.createElement("label");
      timing.innerHTML = '汽水上架时间 <input value="审核通过立即上架">';
      range.before(spacer, info);
      panel.style.paddingBottom = "400px";
      const attachFields = () => {
        info.append(range, timing, links);
        document.body.dataset.fieldsMounted = "1";
      };
      if (lazy) {
        range.querySelector("label").removeAttribute("for");
        range.querySelector('[role="combobox"]').setAttribute("aria-label", "发行范围");
        links.removeAttribute("data-release-slot");
        links.setAttribute("role", "radiogroup");
        links.setAttribute("aria-label", "关联其他平台音乐人主页");
        range.remove();
        links.remove();
        const observer = new IntersectionObserver(entries => {
          if (!entries.some(entry => entry.isIntersecting)) return;
          observer.disconnect();
          attachFields();
        }, { root: scroller });
        observer.observe(info.querySelector("h2"));
      } else attachFields();
      const footer = document.createElement("div");
      footer.innerHTML = `
        <button id="inline-publish" disabled>确认授权并发布</button>
        <label><input type="checkbox" aria-label="我已阅读并同意">我已阅读并同意
          <span>《汽水音乐合作平台授权协议》</span></label>`;
      panel.append(footer);
      document.querySelector('[data-action="submit"]').remove();
      const publish = footer.querySelector("button");
      footer.querySelector("input").onchange = event => { publish.disabled = !event.target.checked; };
      publish.onclick = () => {
        sessionStorage.setItem("publishClicks", String(Number(sessionStorage.getItem("publishClicks") || 0) + 1));
        location.href = "/console/review";
      };
    }, lazy);
    const heading = page.getByRole("heading", { name: "发行信息", exact: true });
    assert.ok((await heading.boundingBox()).y > height);
    assert.equal(await page.locator("body").getAttribute("data-fields-mounted"), lazy ? null : "1");
    let settingsOpened = false;
    const settingsDeadline = Date.now() + 8_000;
    const terms = await prepareQishuiAuthorization(page, title, settings, () => {
      t.signal.throwIfAborted();
      if (!settingsOpened && Date.now() > settingsDeadline) throw Error("TEST_RELEASE_INFO_NOT_FOUND");
    }, step => {
      if (step === "waiting-release-data") settingsOpened = true;
    });
    assert.match(terms, /汽水音乐合作平台授权协议/u);
    assert.equal(await page.getByRole("combobox").innerText(), "中国（含港澳台）");
    assert.equal(await page.getByRole("radio", { name: "不关联", exact: true }).isChecked(), true);
    assert.equal(await page.getByLabel("汽水上架时间").inputValue(), "审核通过立即上架");
    assert.equal(await page.getByRole("checkbox", { name: "我已阅读并同意" }).isChecked(), false);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("publishClicks")), null);
    let intents = 0;
    await authorizeQishuiRelease(page, title, terms, settings, () => t.signal.throwIfAborted(), () => { intents++; });
    assert.equal(intents, 1);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("publishClicks")), "1");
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

test("汽水发布按钮已启用时仍等待重新上传的片段", async t => {
  const { page, settings, guard } = await setup(t, studio, astraRelease);
  const title = "暖罄鸣弦";
  await page.goto(origin + "/console/complete-publish-astra?title=" + encodeURIComponent(title));
  await page.evaluate(() => {
    const button = document.querySelector('[data-action="submit"]');
    const clips = document.querySelector('[data-clips-slot]');
    button.addEventListener("mouseenter", () => {
      clips.setAttribute("data-upload-status", "uploading");
      setTimeout(() => {
        clips.removeAttribute("data-upload-status");
        document.body.dataset.clipUploaded = "yes";
      }, 1300);
    }, { once: true });
    button.addEventListener("click", () => {
      document.body.dataset.clipReadyAtClick = document.body.dataset.clipUploaded || "no";
    });
  });
  assert.equal(await prepareQishuiAuthorization(page, title, settings, guard), "本次授权条款");
  assert.equal(await page.locator("body").getAttribute("data-clip-ready-at-click"), "yes");
});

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
