import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/main/qishui-ai-song-page";',
  resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", format: "esm" });
const { sendQishuiAiSongPrompt, waitForQishuiAiSongPair, openQishuiAiSongEditor,
  splitQishuiAiSongTwoTracks, exportQishuiAiSong, resolveQishuiAiMaterials,
  configureQishuiAiSongMaterials, readQishuiAiSongLyrics,
  selectQishuiAiSongModel, waitForQishuiEditorExportReady } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));

async function setup(t, body = "") {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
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

test("AI 写歌明确失败时只点击本次回复的刷新按钮并等待结果", async t => {
  const page = await setup(t, `<div data-agent-message-id="new" class="assistantMessageRow-test">
    <div class="songCard-test songFailedCard-test"><button class="songFailedButton-test"
      onclick="window.refreshes=(window.refreshes||0)+1;this.parentElement.outerHTML='<div class=&quot;songCard-test&quot; aria-label=&quot;生成中甲&quot;></div><div class=&quot;songCard-test&quot; aria-label=&quot;生成中乙&quot;></div>';setTimeout(()=>{for(const [i,c] of [...document.querySelectorAll('[data-agent-message-id=new] .songCard-test')].entries()){c.classList.add('songCompletedCard-test');c.setAttribute('aria-label',i?'完成乙':'完成甲')}},500)">刷新</button></div></div>`);
  const pair = await waitForQishuiAiSongPair(page, new Set(["old"]), () => {});
  assert.deepEqual(pair.map(song => song.title), ["完成甲", "完成乙"]);
  assert.equal(await page.evaluate(() => window.refreshes), 1);
});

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

test("AI 写歌指定音乐模型时关闭自动并选择精确型号", async t => {
  const page = await setup(t, '<button aria-label="选择模型">模型</button>');
  await page.evaluate(() => {
    document.querySelector('[aria-label="选择模型"]').onclick = () => {
      const popup = document.createElement("div");
      popup.setAttribute("role", "dialog");
      popup.innerHTML = `<div>模型选择</div><button role="switch" aria-checked="true">自动</button>
        <div>音乐</div><div>视频</div><div>Sway v5.5</div>`;
      popup.querySelector('[role="switch"]').onclick = event => event.currentTarget.setAttribute("aria-checked", "false");
      [...popup.querySelectorAll("div")].at(-1).onclick = () => { document.body.dataset.model = "Sway v5.5"; };
      document.body.append(popup);
    };
  });
  await selectQishuiAiSongModel(page,
    { inspiration: "创作歌曲", modelCategory: "music", model: "Sway v5.5" }, () => {});
  assert.equal(await page.locator("body").getAttribute("data-model"), "Sway v5.5");
  assert.equal(await page.getByRole("switch").getAttribute("aria-checked"), "false");
});

test("AI 写歌旧视频模型配置匹配官网 Seedance 2.5", async t => {
  const page = await setup(t, '<button aria-label="选择模型">模型</button>');
  await page.evaluate(() => {
    document.querySelector('[aria-label="选择模型"]').onclick = () => {
      const popup = document.createElement("div");
      popup.setAttribute("role", "dialog");
      popup.innerHTML = `<div>模型选择</div><button role="switch" aria-checked="true">自动</button>
        <div>音乐</div><div>视频</div><div>Seedance 2.5</div>`;
      popup.querySelector('[role="switch"]').onclick = event => event.currentTarget.setAttribute("aria-checked", "false");
      [...popup.querySelectorAll("div")].at(-1).onclick = () => { document.body.dataset.model = "Seedance 2.5"; };
      document.body.append(popup);
    };
  });
  await selectQishuiAiSongModel(page,
    { inspiration: "创作歌曲", modelCategory: "video", model: "modelName-aATc2D" }, () => {});
  assert.equal(await page.locator("body").getAttribute("data-model"), "Seedance 2.5");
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
    { messageId: "old", ordinal: 0, title: "同名歌" }, () => {}), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/);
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

test("2 轨点击未被网页接受时及时报告而不空等十分钟", async t => {
  const page = await setup(t, '<div data-testid="track-volume-slider" style="width:100px;height:12px"></div>' +
    '<canvas width="120" height="60"></canvas><div role="menuitem">音轨分离</div>' +
    '<div>2轨（人声+伴奏）</div>');
  await assert.rejects(splitQishuiAiSongTwoTracks(page, () => {}),
    /QISHUI_AI_SPLIT_TWO_TRACKS_NOT_ACCEPTED/);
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
    row.querySelector("button").onclick = () => {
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
          const dialog = document.createElement("div");
          dialog.setAttribute("role", "dialog");
          dialog.setAttribute("aria-modal", "true");
          dialog.className = "exportModal-test";
          const addStyles = () => {
            dialog.insertAdjacentHTML("beforeend", '<div role="radio" aria-label="标准风格">标准</div>' +
              '<div role="radio" aria-label="强劲风格">强劲</div>' +
              '<div role="radio" aria-label="温暖风格">温暖</div>');
            window.exportStyleReadyAt = performance.now();
            dialog.querySelectorAll('[role="radio"]').forEach(radio => radio.onclick = () => {
              dialog.querySelectorAll('[role="radio"]').forEach(other => other.setAttribute("aria-checked", "false"));
              radio.setAttribute("aria-checked", "true");
            });
          };
          const addForm = () => {
            dialog.insertAdjacentHTML("afterbegin", `<div class="songNameSection-test">${fullLayoutDelayMs ? "<span>歌曲名</span>" : ""}<input type="text"></div>` +
              `<button value="MixingAIMastering">${fullLayoutDelayMs ? "智能混音 & 母带" : "智能混音"}</button>` +
              `<button value="AIMastering">${fullLayoutDelayMs ? "智能母带" : "母带"}</button>`);
            window.exportFormReadyAt = performance.now();
            if (fullLayoutDelayMs) setTimeout(() => {
              dialog.insertAdjacentHTML("afterbegin", '<label>开始时间<input type="text" disabled></label>' +
                '<label>结束时间<input type="text" disabled></label>' +
                '<label>去除首尾无声片段<input type="checkbox" checked></label>' +
                '<div>选择模式</div><div>轨道合并</div>');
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
          confirm.setAttribute("aria-label", fullLayoutDelayMs ? "导出" : "确认导出");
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
          if (confirmDelayMs) setTimeout(() => dialog.append(confirm), confirmDelayMs);
          else dialog.append(confirm);
          if (formDelayMs) setTimeout(addForm, formDelayMs);
          else addForm();
        };
        document.body.append(publish);
      };
      document.body.append(entry);
    };
  }, { confirmDelayMs, formDelayMs, styleDelayMs, fullLayoutDelayMs, clearTitleOnMode, legacyConfirmText });
}

test("AI 写歌等待确认导出按钮就绪后才填写歌名", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page, 2_000);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "发布歌名", exportMode: "mixing-mastering", masteringStyle: "standard", destination: "download" }, () => {});
  assert.equal(await page.evaluate(() => !!window.exportInputBeforeReady), false);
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

test("汽水导出关闭成功窗口，从本次作品更多菜单等新回复取得动态发行链接", { timeout: 30_000 }, async t => {
  const page = await setup(t);
  await installExportFixture(page);
  const issueId = String(Date.now());
  await page.evaluate(value => { window.issueId = value; }, issueId);
  const result = await exportQishuiAiSong(page, { messageId: "export-message", ordinal: 0, title: "源歌曲" },
    { title: "发布歌名", exportMode: "ai-mastering", masteringStyle: "warm", destination: "qishui" }, () => {});
  assert.equal(result.releaseUrl, `https://music.douyin.com/console/complete-publish-astra?enter_from=astra&issuedId=${issueId}`);
  assert.deepEqual(await page.evaluate(() => [window.moreClickedAfterClose, window.issueClicks, !!window.oldCardClicked,
    !!window.downloadClicked, !!window.modalPublishClicked]), [true, 1, false, false, false]);
  assert.equal(page.url(), "https://music.douyin.com/studio");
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
