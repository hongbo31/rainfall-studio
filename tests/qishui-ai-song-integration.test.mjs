import assert from "node:assert/strict";
import test from "node:test";
import { installSplitAudio } from "./fixtures/qishui-split-audio.mjs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({ stdin: { contents: 'export { QishuiStudio } from "./src/main/qishui-studio"; export { readQishuiStudioRun, recordQishuiStudioCheckpoint } from "./src/core/qishui-studio";',
  resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const fixtureModule = { exports: {} };
new Function("require", "module", "exports", "__dirname", outputFiles[0].text)(
  createRequire(import.meta.url), fixtureModule, fixtureModule.exports, import.meta.dirname);
const { QishuiStudio, readQishuiStudioRun, recordQishuiStudioCheckpoint } = fixtureModule.exports;

const fixtureConversationPath = "/studio/agent?enter_from=astra_home_page_new&session_id=fixture-session";
const fixtureConversationUrl = "https://music.douyin.com" + fixtureConversationPath;

for (const [scenario, reason, expectedState] of [
  ["quota", "QISHUI_AI_CONVERSATION_QUOTA_REACHED", "failed"],
  ["quota-after-start", "QISHUI_AI_CONVERSATION_QUOTA_AFTER_SUBMISSION", "unknown"],
  ["unsupported-description", "QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED", "failed"],
]) test(`AI 写歌异常状态和原对话保留（${scenario}）`, { timeout: 18_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-qishui-ai-exception-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const conversation = `/studio/agent?session_id=exception-${scenario}`;
  const text = scenario === "unsupported-description" ? "当前风格描述不支持生成。" : "今日创作次数已用完。";
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin !== "https://music.douyin.com") return route.abort();
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<div contenteditable data-testid="agent-composer-editor"></div>
      <button aria-label="发送" onclick="send()">发送</button><script>
      function send() {
        history.replaceState({}, '', ${JSON.stringify(conversation)});
        document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(`<div data-agent-message-id="current" class="assistantMessageRow-test">
          <div class="textContent-test"><div class="markdownContent-test">${text}</div></div>
          ${scenario === "quota-after-start" ? '<div class="songCard-test" aria-busy="true"></div>' : ""}</div>`)});
      }</script>` });
  });
  const [accountId, requestId] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const settings = { accountId, promptTemplateId: null, songType: "vocal", region: "global", artistLink: "none", voice: "female" };
  const input = { accountId, requestId, writingMode: "ai", aiSong: { modelCategory: "auto", inspiration: "测试描述",
    materials: { referenceImages: [], characters: [], scenes: [] } },
    creationMode: "inspiration", inspiration: "", style: "", lyrics: "", titleA: "测试甲", titleB: "测试乙",
    exportMode: "mixing-mastering", masteringStyle: "standard", publication: { platform: "qishui" } };
  const checkpoints = [];
  const studio = new QishuiStudio(root, async checkpoint => { checkpoints.push(checkpoint); });
  studio.start(input, settings, () => {}, async () => page);
  const deadline = Date.now() + 12_000;
  while (studio.status(accountId)?.state === "running" && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 75));
  const status = studio.status(accountId);
  assert.equal(status.state, expectedState);
  assert.equal(status.reason, reason);
  assert.equal(status.conversationUrl, `https://music.douyin.com${conversation}`);
  assert.ok(status.screenshotId);
  assert.deepEqual(checkpoints.map(checkpoint => checkpoint.phase), ["generating"]);
});

const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
  <div class="agentComposer-test"><div contenteditable="true" data-testid="agent-composer-editor"></div>
  <button aria-label="发送">发送</button></div>
  <script>
    (${installSplitAudio.toString()})();
    document.querySelector('[aria-label="发送"]').onclick = () => {
      document.body.dataset.sends = String(Number(document.body.dataset.sends || 0) + 1);
      history.replaceState({}, '', '/studio/agent?session_id=fixture-session');
      showFixturePair();
    };
    function showFixturePair() {
      const row = document.createElement('div');
      row.className = 'assistantMessageRow-test';
      row.dataset.agentMessageId = 'generated-pair';
      row.innerHTML = '<div class="songCard-test songCompletedCard-test" role="button" aria-label="生成甲">' +
        '<span class="assetTitle-test">生成甲</span><button aria-label="更多操作">更多</button></div>' +
        '<div class="songCard-test songCompletedCard-test" role="button" aria-label="生成乙">' +
        '<span class="assetTitle-test">生成乙</span><button aria-label="更多操作">更多</button></div>';
      if (window.sameTitle) {
        [...row.children].forEach((card, index) => {
          card.setAttribute('aria-label', '生成甲');
          card.querySelector('.assetTitle-test').textContent = '生成甲';
          const duration = document.createElement('span');
          duration.className = 'songDuration-test';
          duration.textContent = index ? '2:59' : '2:57';
          card.append(duration);
        });
      }
      const list = window.virtualizedConversation ? document.createElement('div') : null;
      if (list) {
        list.dataset.testid = 'agent-message-list';
        list.style.cssText = 'height:240px;overflow-y:auto;border:1px solid transparent';
        list.append(row);
        document.body.append(list);
      } else document.body.append(row);
      [...row.querySelectorAll('button')].forEach((button, index) => {
        const card = button.parentElement;
        card.querySelector('.assetTitle-test').onclick = () => {
          document.body.dataset.details = String(Number(document.body.dataset.details || 0) + 1);
          if (list) openedFixtureSong(card.getAttribute('aria-label'));
          document.querySelectorAll('[data-testid="agent-song-workspace-body"], [data-testid="agent-song-workspace-footer"], [aria-label="收起面板"]').forEach(node => node.remove());
          const detail = document.createElement('section');
          detail.dataset.testid = 'agent-song-workspace-body';
          detail.innerHTML = '<div class="songTitle-test"></div><div class="detailLyricsSection-test"><div class="lyricsPreview-test"></div></div>';
          detail.querySelector('.songTitle-test').textContent = card.querySelector('.assetTitle-test').textContent;
          if (window.sameTitle) {
            const meta = document.createElement('div');
            meta.className = 'sourceMeta-test';
            meta.textContent = index ? '02:59 · 12-31' : '02:57 · 12-31';
            detail.append(meta);
          }
          detail.querySelector('.lyricsPreview-test').textContent = index ? '乙歌独立歌词' : '甲歌独立歌词';
          const footer = document.createElement('footer');
          footer.dataset.testid = 'agent-song-workspace-footer';
          footer.innerHTML = '<button>编辑器</button><button>发行全曲</button>';
          footer.querySelector('button').onclick = () => {
            if (!list || index === 0) return openEditor();
            setTimeout(() => {
              const dialog = document.createElement('div');
              dialog.setAttribute('role', 'dialog');
              dialog.setAttribute('aria-modal', 'true');
              dialog.setAttribute('aria-labelledby', 'semi-modal-title');
              dialog.innerHTML = '<h5 id="semi-modal-title"><span>是否打开新的编辑器</span></h5>' +
                '<button>取消</button><button aria-label="confirm" disabled><span>保存并打开</span></button>';
              const save = dialog.querySelector('button[aria-label="confirm"]');
              const decoy = document.createElement('div');
              decoy.setAttribute('role', 'dialog');
              decoy.innerHTML = '<h5>其他提示</h5><button>保存并打开</button>';
              decoy.querySelector('button').onclick = () => savedFixtureEditor('wrong dialog');
              save.onclick = () => {
                savedFixtureEditor('生成乙');
                save.disabled = true;
                setTimeout(() => {
                  dialog.remove();
                  decoy.remove();
                  openEditor();
                }, 350);
              };
              document.body.append(dialog, decoy);
              setTimeout(() => { save.disabled = false; }, 500);
            }, 450);
          };
          footer.lastElementChild.onclick = () => location.href = '/console/complete-publish?issuedId=8100';
          const collapse = document.createElement('button');
          collapse.setAttribute('aria-label', '收起面板');
          collapse.onclick = () => { detail.remove(); footer.remove(); collapse.remove(); };
          document.body.append(detail, footer, collapse);
        };
        button.onclick = () => {
        const entry = document.createElement('div');
        entry.setAttribute('role', 'menuitem');
        entry.textContent = '编辑器';
        entry.onclick = () => openEditor();
        document.body.append(entry);
        };
        function openEditor() {
          document.body.dataset.editors = String(Number(document.body.dataset.editors || 0) + 1);
          document.querySelector('[role="menuitem"]')?.remove();
          document.querySelectorAll('[data-testid="track-volume-slider"], [data-testid="track-header"], [data-tracks-container], canvas, .editor-publish')
            .forEach(node => node.remove());
          const header = document.createElement('div');
          header.dataset.testid = 'track-header';
          const trackTitle = document.createElement('span');
          trackTitle.textContent = card.getAttribute('aria-label');
          header.append(trackTitle);
          document.body.append(header);
          const slider = document.createElement('div');
          slider.dataset.testid = 'track-volume-slider';
          slider.style.height = '12px';
          document.body.append(slider);
          const canvas = document.createElement('canvas');
          canvas.width = 100;
          canvas.height = 100;
          // A prior separation receipt and a mounted but inactive options panel survive the editor switch.
          if (index === 1) {
            document.body.insertAdjacentHTML('beforeend',
              '<div data-testid="agent-message-list"><span class="separationTag-fixture">音轨分离</span></div>' +
              '<div role="dialog" aria-hidden="false"><div aria-hidden="true" class="options-fixture">' +
              '<div role="menu"><button role="menuitem" disabled><span>两轨</span><span>人声+伴奏</span></button>' +
              '<button role="menuitem" disabled>全轨</button></div></div></div>');
          }
          canvas.oncontextmenu = event => {
            event.preventDefault();
            openedSplitMenu(index);
            const split = document.createElement('div');
            split.setAttribute('role', 'menuitem');
            split.textContent = '音轨分离';
            const showOptions = () => {
              const two = document.createElement('div');
              two.setAttribute('role', 'menuitem');
              two.textContent = '2轨 (人声 + 伴奏)';
              two.onclick = () => {
                for (let count = 0; count < 2; count++) {
                  const stem = document.createElement('div');
                  stem.dataset.testid = 'track-volume-slider';
                  stem.style.height = '12px';
                  document.body.append(stem);
                }
                window.renderSplitAudio();
                split.remove();
                two.remove();
              };
              document.body.append(two);
            };
            if (index === 0) split.onmouseover = showOptions;
            else split.onclick = showOptions;
            document.body.append(split);
          };
          document.body.append(canvas);
          const publish = document.createElement('button');
          publish.className = 'editor-publish';
          publish.textContent = '发布';
          publish.onclick = () => {
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.className = 'exportModal-test';
            dialog.innerHTML = '<div class="songNameSection-test"><input type="text"></div>' +
              '<button value="MixingAIMastering">智能混音</button>' +
              '<button value="AIMastering">母带</button>' +
              '<div role="radio" aria-label="标准风格">标准</div>' +
              '<div role="radio" aria-label="温暖风格">温暖</div>' +
              '<button>确认导出</button>';
            dialog.querySelector('button:last-child').onclick = () => {
              const title = dialog.querySelector('input').value;
              window.fixtureExportConfirmed?.(title);
              dialog.remove();
              const result = document.createElement('div');
              result.setAttribute('role', 'dialog');
              result.innerHTML = '<button aria-label="关闭导出弹窗">关闭</button>' +
                '<div data-testid="agent-export-result-card"><span class="songTitle-test"></span></div>' +
                '<button>下载作品</button><button>发布作品</button>';
              result.querySelector('.songTitle-test').textContent = title;
              result.querySelectorAll('button')[0].onclick = () => {
                result.remove();
                if (index === 0 && window.fixtureFailSecond)
                  row.querySelectorAll('.assetTitle-test')[1].textContent = '不匹配的候选';
                if (!list || index !== 0) return;
                const floating = document.createElement('section');
                floating.dataset.testid = 'editor-floating-window';
                floating.setAttribute('aria-hidden', 'true');
                floating.append(row.cloneNode(true));
                document.body.append(floating);
                const earlier = row.cloneNode(true);
                earlier.dataset.agentMessageId = 'earlier-pair';
                earlier.querySelectorAll('[class*="assetTitle-"]').forEach(title => {
                  title.onclick = () => openedFixtureSong('wrong earlier song');
                });
                const history = document.createElement('div');
                history.style.height = '1400px';
                row.remove();
                list.append(earlier, history);
                list.scrollTop = list.scrollHeight;
                function mountEarlierReply() {
                  if (list.scrollTop > 300) return;
                  list.removeEventListener('scroll', mountEarlierReply);
                  setTimeout(() => {
                    row.dataset.agentMessageIds = row.dataset.agentMessageId;
                    row.dataset.agentMessageId = 'hydrated-pair';
                    list.prepend(row);
                    restoredFixtureHistory();
                  }, 200);
                }
                list.addEventListener('scroll', mountEarlierReply);
              };
              result.querySelectorAll('button')[1].onclick = () => {
                const link = document.createElement('a');
                link.href = '/fixture-audio.mp3';
                link.download = title + '.mp3';
                link.click();
              };
              const exported = document.createElement('div');
              exported.className = 'assistantMessageRow-test';
              exported.dataset.agentMessageId = 'exported-' + index;
              const card = document.createElement('div');
              card.className = 'projectExportCard-test';
              card.setAttribute('aria-label', title);
              card.innerHTML = '<button aria-label="更多操作">更多</button>';
              card.querySelector('button').onclick = () => {
                const action = document.createElement('button');
                action.textContent = '发行歌曲';
                action.onclick = () => {
                  action.remove();
                  const reply = document.createElement('div');
                  reply.className = 'assistantMessageRow-test';
                  reply.dataset.agentMessageId = 'issued-' + index;
                  reply.innerHTML = '<span>已完成思考</span><p></p><a>发行链接</a>';
                  reply.querySelector('p').textContent = '《' + title + '》还没发行';
                  reply.querySelector('a').href = '/console/complete-publish-astra?enter_from=astra&issuedId=' + (8100 + index);
                  document.body.append(reply);
                };
                document.body.append(action);
              };
              exported.append(card);
              document.body.append(exported);
              document.body.append(result);
            };
            document.body.append(dialog);
          };
          document.body.append(publish);
        }
      });
    };
  </script></body></html>`;

const projects = `<meta charset="utf-8"><span onclick="openProjects()">工程文件</span>
  <section id="projects"></section><script>
  function openProjects() {
    const list = document.querySelector('#projects');
    list.setAttribute('aria-busy', 'true');
    setTimeout(() => {
      const items = [['新项目', 'old'], ['同一首歌', 'keep'], ['同一首歌', 'current']];
      if (window.fixtureUnidentifiedProject) items.push(['新项目', 'unknown']);
      for (const [name, id] of items) {
        const card = document.createElement('article');
        card.setAttribute('aria-label', name);
        if (id !== 'unknown') card.dataset.projectId = id;
        card.innerHTML = '<div></div><div></div><div><div aria-label="更多操作">更多</div></div>';
        card.querySelector('[aria-label="更多操作"]').onclick = () => {
          const menu = document.createElement('div');
          menu.innerHTML = '<span>删除</span>';
          menu.onclick = () => {
            menu.remove();
            setTimeout(() => {
              const dialog = document.createElement('div');
              dialog.setAttribute('role', 'dialog');
              dialog.innerHTML = '<p>确定删除工程吗？</p><button><span>确定</span></button>';
              dialog.querySelector('button').onclick = async () => {
                await deletedProject(id);
                dialog.remove();
                card.remove();
              };
              list.after(dialog);
            }, 150);
          };
          list.after(menu);
        };
        list.append(card);
      }
      list.removeAttribute('aria-busy');
    }, 650);
  }
  </script>`;

const releaseForm = `<meta charset="utf-8">
  <input maxlength="200" value="生成甲">
  <div class="semi-form-field"><label for="authRegionType">发行范围</label><div role="combobox">全球</div></div>
  <div data-release-slot="homeLinks"><label><input type="radio" checked>不关联</label></div>
  <button onclick="document.querySelector('#agreement').hidden=false">发布歌曲</button>
  <div role="dialog" aria-label="歌曲授权确认" id="agreement" hidden>
    <h5>歌曲授权确认</h5>
    <div id="douyin-music-modal-body">本次授权条款</div>
    <label><input type="checkbox" onchange="document.querySelector('#accept').disabled=!this.checked">我已阅读并理解<span>《汽水音乐合作平台授权协议》</span></label>
    <button id="accept" disabled onclick="location.href='/console/review'">同意授权</button>
  </div>`;

for (const stopFirst of [false, true]) test(`同账号 AI 写歌并行隔离${stopFirst ? "与停止" : "与工程清理"}`,
  { timeout: 35_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-qishui-concurrency-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const accountId = "11111111-1111-4111-8111-111111111111";
    const settings = { accountId, promptTemplateId: null, songType: "instrumental", region: "global", artistLink: "none", voice: "female" };
    const checkpoints = [];
    const cleanup = [];
    const studio = new QishuiStudio(root, async checkpoint => { checkpoints.push(checkpoint); });
    const runs = await Promise.all(["first", "second"].map(async (name, index) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await context.route("https://music.douyin.com/**", route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === "/studio/assets") cleanup.push(name);
        const body = pathname === "/studio/assets" ? '<div>工程文件</div>' : html
          .replace("fixture-session", name + "-session")
          .replace("generated-pair", name + "-pair")
          .replace("} else document.body.append(row);", "} else window.finishFixturePair = () => document.body.append(row);");
        return route.fulfill({ contentType: "text/html; charset=utf-8", body });
      });
      const requestId = `22222222-2222-4222-8222-22222222222${index + 1}`;
      const plan = { runId: name, check: async () => {} };
      const input = { accountId, requestId, writingMode: "ai", aiSong: { modelCategory: "auto", inspiration: name },
        titleA: "第一首", titleB: "第二首", publication: { platform: "qishui" } };
      studio.start(input, settings, () => {}, async () => page, plan);
      return { input, page, plan };
    }));
    await Promise.all(runs.map(({ page }) => page.waitForFunction(() => document.body.dataset.sends === "1")));
    const [first, second] = runs;
    const status = run => studio.status(accountId, run.input.requestId);
    async function waitState(run, expected) {
      const deadline = Date.now() + 15_000;
      while (status(run)?.state === "running" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(status(run)?.state, expected, JSON.stringify(status(run)));
    }
    if (stopFirst) {
      assert.equal(studio.stopPlan(first.plan.runId), true);
      await studio.closePlanPages(first.plan.runId);
      await waitState(first, "stopped");
    } else {
      await first.page.evaluate(() => window.finishFixturePair());
      await waitState(first, "completed");
      assert.match(status(first).conversationUrl, /session_id=first-session$/u);
      assert.equal(first.page.isClosed(), true);
    }
    assert.equal(second.page.isClosed(), false);
    assert.equal(status(second).state, "running");
    assert.deepEqual(cleanup, []);

    await second.page.evaluate(() => window.finishFixturePair());
    await waitState(second, "completed");
    assert.match(status(second).conversationUrl, /session_id=second-session$/u);
    assert.deepEqual(cleanup, ["second"]);
    assert.equal(second.page.isClosed(), true);
    const saved = checkpoints.filter(checkpoint => checkpoint.phase === "conversation-ready");
    assert.deepEqual(saved.map(checkpoint => checkpoint.requestId),
      (stopFirst ? [second] : runs).map(run => run.input.requestId));
  });

for (const [scenario, title] of [
  ["download", "AI 写歌非汽水目标在第一首下载后向上找回本轮第二首并归档两首"],
  ["download-resume", "番茄妙响 A 已下载 B 失败后重开原任务只补 B，两版齐后归档"],
  ["download-same-title", "同名双卡延迟加载且临时回复号已变化时按原时长只补 B"],
  ["link", "AI 写歌汽水目标完成两首后返回对话地址，不进入编辑器"],
  ["plan", "AI 写歌计划将当前对话地址写入 conversation-ready 检查点"],
  ["publish", "AI 写歌以妙响润色后的歌名和歌词在所选发布账号完成模拟发行"],
  ["cutoff", "AI 写歌汽水确认截断后回原对话向独立发行账号交接第二首"],
  ["publish-live", "AI 带歌词计划在后台清理后从原生成页直接完成模拟发行"],
  ["instrumental", "AI 纯音乐返回原对话并关闭生成窗口，汽水从原对话发行第一首"],
  ["instrumental-empty", "AI 纯音乐的工程列表无匹配项时正常关闭生成窗口"],
]) test(title, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const otherTab = await context.newPage();
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => { pageErrors.push(error.message); });
  const archived = [];
  const exportConfirms = [];
  const sameTitle = scenario === "download-same-title";
  const resumeDownload = scenario === "download-resume" || sameTitle;
  const deleted = [];
  const checkpoints = [];
  const releasePageRequests = [];
  const openedSongs = [];
  const savedEditors = [];
  const splitMenus = [];
  const instrumental = scenario === "instrumental" || scenario === "instrumental-empty";
  const cutoff = scenario === "cutoff";
  const liveRelease = scenario === "publish-live";
  let conversationReopens = 0;
  const polishedTitle = "妙响润色后的歌名";
  const polishedLyrics = "妙响润色后的歌词";
  const cutoffForm = url => new URL(url).searchParams.get("issuedId") === "8100"
    ? releaseForm.replace("location.href='/console/review'",
      "this.closest('[role=dialog]').hidden=true;document.querySelector('#cutoff').hidden=false") +
      '<div hidden id="cutoff">音频结尾有明显截断感，请调整淡出效果后重新上传</div>'
    : releaseForm.replace("生成甲", "生成乙");
  const publisherForm = scenario === "publish" ? releaseForm.replace("生成甲", polishedTitle) +
    `<div data-field="songs.0.lyricText"><textarea>${polishedLyrics}</textarea></div>` : releaseForm;
  let projectsTabOpenedAt;
  let historyRestored = 0;
  await context.exposeFunction("openedFixtureProjects", () => { projectsTabOpenedAt = performance.now(); });
  await context.exposeFunction("openedFixtureSong", title => { openedSongs.push(title); });
  await context.exposeFunction("savedFixtureEditor", title => { savedEditors.push(title); });
  await context.exposeFunction("openedSplitMenu", index => { splitMenus.push(index); });
  await page.exposeFunction("restoredFixtureHistory", () => { historyRestored++; });
  await context.exposeFunction("deletedProject", id => {
    deleted.push(id);
    if (scenario === "download" || resumeDownload) {
      assert.equal(archived.length, 2);
      assert.equal(checkpoints.at(-1).phase, "exported");
    } else {
      assert.equal(checkpoints.at(-1).phase, "conversation-ready");
      assert.ok(checkpoints.at(-1).conversationUrl);
    }
  });
  let sends = 0;
  let sentPrompt;
  await page.exposeFunction("sentGeneration", prompt => { sends++; sentPrompt = prompt; });
  await context.exposeFunction("fixtureExportConfirmed", title => { exportConfirms.push(title); });
  await context.route("https://music.douyin.com/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.startsWith("/console/")) releasePageRequests.push(pathname);
    if (pathname === "/fixture-audio.mp3") return route.fulfill({ status: 200, contentType: "audio/mpeg",
      headers: { "Content-Disposition": 'attachment; filename="fixture.mp3"' }, body: "fixture audio" });
    let body = pathname === "/studio/assets"
      ? scenario === "instrumental-empty"
        ? '<div onclick="openedFixtureProjects()">工程文件</div><article aria-label="新项目"></article>'
        : (scenario === "publish" ? '<script>window.fixtureUnidentifiedProject = true;</script>' : "") + projects
      : pathname === "/console/complete-publish" ? cutoff ? cutoffForm(route.request().url()) : publisherForm
      : new URL(route.request().url()).searchParams.get("session_id") === "fixture-session"
        ? html.replace("history.replaceState({}, '', '/studio/agent?session_id=fixture-session');", "")
          .replace("</body>", "<script>document.querySelector('[aria-label=发送]').click()</script></body>")
        : html.replace("document.body.dataset.sends =",
          'sentGeneration(document.querySelector(\'[data-testid="agent-composer-editor"]\').textContent); document.body.dataset.sends =');
    if (scenario === "download" && pathname === "/studio")
      body = body.replace("<script>", "<script>window.virtualizedConversation = true;")
        .replace("<button>发行全曲</button>", "<button disabled>发行全曲</button>");
    if (resumeDownload && pathname === "/studio")
      body = body.replace("<script>", "<script>window.fixtureFailSecond=true;")
        .replace("'generated-pair'", "'local-assistant-message-7'");
    if (resumeDownload && pathname === "/studio/agent") {
      conversationReopens++;
      body = body.replace("document.querySelector('[aria-label=发送]').click()", "showFixturePair()")
        .replace("'generated-pair'", "'server-saved-reply'")
        .replace("<script>", "<script>window.virtualizedConversation=true;");
    }
    if (sameTitle && pathname.startsWith("/studio")) {
      body = body.replace("<script>", "<script>window.sameTitle = true;");
      if (pathname === "/studio/agent")
        body = body.replace("showFixturePair()</script>", `setTimeout(() => {
          showFixturePair();
          const row = document.querySelector('[data-agent-message-id="server-saved-reply"]');
          row.setAttribute('data-streaming', 'true');
          setTimeout(() => {
            row.prepend(row.lastElementChild);
            row.removeAttribute('data-streaming');
          }, 1800);
        }, 3500)</script>`);
    }
    if (cutoff && pathname === "/studio/agent") {
      body = body.replace("if (list) openedFixtureSong", "openedFixtureSong")
        .replace("location.href = '/console/complete-publish?issuedId=8100'",
          "location.href = '/console/complete-publish?issuedId=' + (index ? '8101' : '8100')");
    }
    if (scenario === "instrumental" && pathname === "/studio/agent") {
      body = body.replace("'generated-pair'", "'reopened-reply'")
        .replace('role="button" aria-label="生成甲"', 'role="button"')
        .replace('role="button" aria-label="生成乙"', 'role="button"');
    }
    if (scenario === "publish" && pathname === "/studio/agent")
      body = body.replaceAll("生成甲", polishedTitle).replace("甲歌独立歌词", polishedLyrics);
    if (liveRelease && pathname === "/studio/agent") {
      conversationReopens++;
      body = "原对话重载时不会返回刚生成的候选";
    }
    if (instrumental && pathname === "/studio") {
      const projectPath = fixtureConversationPath + "&locate_type=music_project&locate_payload=" +
        encodeURIComponent(JSON.stringify({ project_id: "12345" }));
      body = body.replace("history.replaceState({}, '', '/studio/agent?session_id=fixture-session');",
        `history.replaceState({}, '', ${JSON.stringify(projectPath)});
        setTimeout(() => history.replaceState({}, '', ${JSON.stringify(fixtureConversationPath)}), 1500);`);
    }
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
  });
  const accountId = "11111111-1111-4111-8111-111111111111";
  const requestId = "22222222-2222-4222-8222-222222222222";
  const settings = { accountId, promptTemplateId: null, songType: instrumental ? "instrumental" : "vocal", region: "global",
    artistLink: "none", voice: "female" };
  const input = { accountId, requestId, writingMode: "ai", aiSong: { modelCategory: "auto",
    inspiration: "创作两首歌曲", materials: { referenceImages: [], characters: [], scenes: [] } },
  creationMode: "inspiration", inspiration: "", style: "", lyrics: "", titleA: "发布甲", titleB: "发布乙",
  exportMode: "mixing-mastering", masteringStyle: "standard",
  publication: scenario === "download" ? { platform: "migu", accountId, templateId: "33333333-3333-4333-8333-333333333333" }
    : resumeDownload ? { platform: "fanqie", accountId, artistId: "33333333-3333-4333-8333-333333333333" }
    : { platform: "qishui" } };
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-qishui-export-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const closedPlanIds = [];
  const persisted = new Map();
  const repo = {
    transaction: action => action(),
    maybe: (table, id) => table === "accounts" ? { id, provider: "miaoxiang" } : persisted.get(id),
    save: (_table, row) => persisted.set(row.id, structuredClone(row)),
    invalidatePublicationHistory: () => {},
  };
  const record = async checkpoint => {
    if (resumeDownload || cutoff) recordQishuiStudioCheckpoint(repo, checkpoint);
    checkpoints.push(structuredClone(checkpoint));
  };
  const linkedProjectIds = async () => scenario === "publish" ? ["old", "keep"] : ["keep"];
  let studio = new QishuiStudio(root, record, linkedProjectIds, undefined,
    async (_accountId, _context, runId) => {
      closedPlanIds.push({ runId, pageClosed: page.isClosed(), phase: checkpoints.at(-1).phase });
    });
  const plan = cutoff ? { runId: requestId, check: async () => {}, releaseSource: { field: "conversationUrl" } }
    : scenario === "plan" || instrumental || liveRelease ? { runId: "fixture-plan", check: async () => {},
    ...(liveRelease ? { releaseSource: { field: "conversationUrl" } } : {}) } : undefined;
  const archive = async (file, variant, title, lyrics) => {
    assert.ok((await fs.stat(file)).size > 0);
    if (resumeDownload) assert.deepEqual(exportConfirms, ["发布甲", "发布乙"]);
    archived.push({ variant, title, lyrics });
  };
  studio.start(input, settings, () => {}, async () => page, plan, undefined, undefined, archive);
  let status;
  // The download path processes two editors, each with the production post-split wait, before checking cleanup.
  const deadline = Date.now() + (scenario === "download" ? 100_000 : 60_000);
  do {
    status = studio.status(accountId);
    if (status?.state === "completed" || status?.state === "failed" || status?.state === "unknown") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  if (resumeDownload) {
    assert.equal(status?.reason, "QISHUI_AI_EXPORT_REVIEW_REQUIRED", JSON.stringify(status));
    const saved = readQishuiStudioRun(repo, accountId, requestId);
    assert.deepEqual(saved?.exportProgress, ["downloaded", "missing"]);
    assert.equal(saved.aiExport[1].candidate.messageId, "local-assistant-message-7");
    if (sameTitle) assert.deepEqual(saved.aiExport.map(item => item.candidate.duration), ["2:57", "2:59"]);
    assert.equal(saved?.exportCanResume, true);
    assert.deepEqual(archived, []);
    assert.deepEqual(exportConfirms, ["发布甲"]);
    await page.close();
    const resumedPage = await context.newPage();
    // A fresh studio instance verifies recovery using the original durable checkpoint and files.
    studio = new QishuiStudio(root, record, linkedProjectIds);
    studio.start(input, settings, () => {}, async () => resumedPage, undefined, undefined, undefined, archive, saved);
    const resumeDeadline = Date.now() + 60_000;
    while (studio.status(accountId)?.state === "running" && Date.now() < resumeDeadline)
      await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(studio.status(accountId)?.state, "completed", JSON.stringify(studio.status(accountId)));
    assert.deepEqual(archived.map(item => [item.variant, item.title, item.lyrics]),
      [["A", "发布甲", "甲歌独立歌词"], ["B", "发布乙", "乙歌独立歌词"]]);
    assert.equal(sends, 1);
    assert.deepEqual(exportConfirms, ["发布甲", "发布乙"]);
    assert.equal(conversationReopens, 1);
    assert.deepEqual(openedSongs, [sameTitle ? "生成甲" : "生成乙"]);
    assert.deepEqual(splitMenus, [0, 1]);
    assert.equal(checkpoints.at(-1).aiExport[1].candidate.messageId, "local-assistant-message-7");
    assert.deepEqual(releasePageRequests, []);
    assert.equal(checkpoints.filter(checkpoint => checkpoint.phase === "generating").length, 1);
    assert.equal(checkpoints.at(-1).phase, "exported");
    return;
  }
  assert.equal(status?.state, "completed", JSON.stringify({ status, pageErrors,
    body: !page.isClosed() && await page.locator("body").innerText() }));
  assert.equal(sends, 1);
  assert.deepEqual(archived.map(item => [item.variant, item.title]), scenario === "download" ? [["A", "发布甲"], ["B", "发布乙"]] : []);
  assert.deepEqual(checkpoints.map(item => item.phase), scenario === "download"
    ? ["generating", "exporting", "exported"] : ["generating", "conversation-ready"]);
  if (scenario === "download") {
    assert.deepEqual(archived.map(item => item.lyrics), ["甲歌独立歌词", "乙歌独立歌词"]);
    assert.deepEqual(openedSongs, ["生成甲", "生成乙"]);
    assert.deepEqual(splitMenus, [0, 1]);
    assert.deepEqual(savedEditors, ["生成乙"]);
    assert.equal(historyRestored, 1);
  } else {
    assert.equal(status.conversationUrl, instrumental ? fixtureConversationUrl
      : "https://music.douyin.com/studio/agent?session_id=fixture-session");
    assert.equal(checkpoints.at(-1).conversationUrl, status.conversationUrl);
    assert.equal(status.releaseUrl, undefined);
    if (instrumental) {
      assert.match(sentPrompt, /^请创作纯音乐/u);
    }
    assert.deepEqual(openedSongs, []);
  }
  assert.deepEqual(releasePageRequests, []);
  if (instrumental) assert.deepEqual(closedPlanIds, [{ runId: plan.runId, pageClosed: true, phase: "conversation-ready" }]);
  if (scenario === "publish" || scenario === "instrumental" || liveRelease || cutoff) {
    if (scenario === "publish") assert.ok(status.warnings.includes("QISHUI_PROJECT_CLEANUP_UNVERIFIED"));
    const studioPage = liveRelease ? page : await context.newPage();
    const publisherContext = await browser.newContext();
    await publisherContext.route("https://music.douyin.com/**", route => route.fulfill({ contentType: "text/html; charset=utf-8",
      body: new URL(route.request().url()).pathname === "/console/review" ? "已完成作品上传，审核中"
        : cutoff ? cutoffForm(route.request().url()) : publisherForm }));
    let publisherPage = await publisherContext.newPage();
    const release = studio.releaseConversation(status, status.conversationUrl, settings, () => {}, async () => {
      assert.equal(liveRelease, false, "计划必须使用本次生成的原页面");
      return studioPage;
    },
      async (url, guard) => {
        guard();
        if (liveRelease) assert.equal(conversationReopens, 0);
        if (publisherPage.isClosed()) publisherPage = await publisherContext.newPage();
        await publisherPage.goto(url);
        return publisherPage;
      }, plan);
    assert.equal(release.step, "opening-release");
    const deadline = Date.now() + (liveRelease || cutoff ? 40_000 : 15_000);
    let pending;
    while (Date.now() < deadline) {
      pending = studio.status(accountId);
      if (pending?.state !== "running") break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (cutoff) {
      assert.equal(pending?.step, "in-review", JSON.stringify({pending, openedSongs, pageErrors}));
      assert.equal(pending.title, "生成乙");
      assert.deepEqual(openedSongs, ["生成乙"]);
      assert.deepEqual(checkpoints.filter(row => row.phase === "submitting").map(row => row.title), ["生成甲", "生成乙"]);
      assert.equal(sends, 1);
      assert.deepEqual(checkpoints.map(row => row.phase), ["generating", "conversation-ready",
        "releasing", "submitting", "releasing", "submitting", "reviewing"]);
      assert.equal(checkpoints.at(-1).cutoffCandidateId, status.candidateId);
      await studio.closePlanPages(requestId);
      return;
    }
    if (liveRelease) {
      assert.equal(pending?.step, "in-review", JSON.stringify(pending));
      assert.equal(pending?.state, "completed");
      assert.deepEqual(checkpoints.map(item => item.phase), ["generating", "conversation-ready", "releasing", "submitting", "reviewing"]);
      assert.deepEqual(releasePageRequests, ["/console/complete-publish"]);
      await studio.closePlanPages(plan.runId);
      assert.equal(page.isClosed(), true);
      assert.equal(otherTab.isClosed(), false);
      assert.deepEqual(deleted, ["old", "current"]);
      assert.equal(sends, 1);
      return;
    }
    assert.equal(pending?.state, "authorization", JSON.stringify(pending));
    assert.equal(pending.terms, "本次授权条款");
    assert.deepEqual(releasePageRequests, ["/console/complete-publish"]);
    assert.deepEqual(checkpoints.map(item => item.phase), ["generating", "conversation-ready", "releasing"]);
    assert.equal(studioPage.url(), status.conversationUrl);
    assert.equal(studioPage.context().browser(), publisherPage.context().browser());
    assert.equal(await studioPage.getByRole("dialog", { name: "歌曲授权确认" }).isVisible(), false);
    assert.equal(await publisherPage.getByRole("dialog", { name: "歌曲授权确认" }).isVisible(), true);
    assert.equal(await publisherPage.getByRole("checkbox").isChecked(), false);
    assert.equal(await publisherPage.getByRole("button", { name: "同意授权" }).isEnabled(), false);
    if (scenario === "publish") {
      assert.equal(await publisherPage.locator("textarea").inputValue(), polishedLyrics);
      assert.equal(checkpoints.at(-1).title, "生成甲");
      studio.authorize(accountId, requestId);
      const deadline = Date.now() + 8_000;
      while (studio.status(accountId).state === "running" && Date.now() < deadline)
        await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(studio.status(accountId).step, "in-review", JSON.stringify(studio.status(accountId)));
      assert.equal(checkpoints.at(-1).title, "生成甲");
      assert.equal(sends, 1);
    }
  }
  const expectedDeleted = scenario === "instrumental-empty" ? [] : scenario === "publish" ? ["current"] : ["old", "current"];
  assert.deepEqual(deleted, expectedDeleted);
  if (scenario === "instrumental-empty") {
    assert.ok(projectsTabOpenedAt !== undefined && performance.now() - projectsTabOpenedAt >= 4_000);
    assert.equal(status.warnings, undefined);
  }
  assert.equal(page.isClosed(), true);
  assert.equal(otherTab.isClosed(), false);
});
