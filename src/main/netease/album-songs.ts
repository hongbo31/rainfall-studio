import { randomInt } from "node:crypto";
import path from "node:path";
import type { Locator } from "playwright-core";
import { fillNeteaseCredits } from "./album-credits";
import type { NeteaseCredits, NeteaseTemplate } from "../../shared/netease-album";
import { AlbumControls, exact, field, normalize, visible } from "./album-controls";

export type NeteaseTrack = { version?: "B"; title: string; path: string; lyrics: string; description?: string };
const barSelector = '[class*="barMusicName--"]';
const songForm = 'form[data-msform-id="uploadProcessSongForm"], form:has(input[placeholder*="输入歌曲名"])';
const timecode = /\[\d{1,3}:\d{2}[.:]\d{1,3}\]/u;

async function fillLyric(ui: AlbumControls, song: Locator, lyrics: string) {
  const editor = field(song, "lyricObj", "歌词");
  const input = editor.locator('textarea:visible, [contenteditable=true]:visible:not(.ql-clipboard)');
  // Keep the source file intact. Inline performance cues in the creation text are not sung.
  const sung = lyrics.replace(/\[(?:声音断裂|换气哽咽|轻声|哭腔)\]/gu, "").replace(/[ \t]+$/gmu, "").trim();
  if (!sung) throw Error("未找到可识别的歌词正文。");
  const direct = visible(editor.getByText("智能识别滚动歌词", { exact:true }));
  const entry = await direct.count() ? direct : visible(editor.getByText("制作滚动歌词", { exact:true }));
  const done = visible(editor.getByText(/^(?:已制作滚动歌词|编辑滚动歌词|修改滚动歌词|重新制作滚动歌词|滚动歌词已保存)$/u));
  const timed = async (scope: Locator) => !!await scope.locator('.ql-editor:visible, [contenteditable=true]:visible, textarea:visible')
    .evaluateAll((nodes, pattern) => nodes.some(node => new RegExp(pattern, "u").test(
      node instanceof HTMLTextAreaElement ? node.value : node.textContent ?? "")), timecode.source);
  const modal = ui.dialog.filter({ has: ui.page.getByText(/滚动歌词|智能识别/u) });
  if (await modal.count()) {
    const lines = await modal.locator('[class*="lyricItem--"]:visible [class*="lyric--"]:visible').allInnerTexts();
    if (!lines.length || normalize(lines.join(" ")) !== normalize(sung)) throw Error("滚动歌词窗口与本首歌词不一致，请人工核对。");
  } else {
    await ui.fill(input, sung, "歌词填写失败，请检查同名 TXT 内容和官网长度上限。");
    await ui.click(entry, "未找到本首歌曲的滚动歌词制作入口。");
  }
  const recognize = visible(modal.getByText(/^(?:智能识别滚动歌词|智能识别)$/u));
  const complete = visible(modal.getByText(/^(?:制作完成|识别完成|识别成功|滚动歌词制作完成|智能识别完成|滚动歌词已生成)$/u));
  const processing = visible(modal.getByText(/识别中|制作中/u));
  await ui.wait(async () => !!await recognize.count() || !!await done.count() || !!await complete.count() || !!await processing.count() || await timed(modal),
    "未找到智能识别滚动歌词按钮。");
  if (!await complete.count() && !await processing.count() && await recognize.count()) {
    await ui.click(recognize, "滚动歌词识别按钮尚不可用。");
  }
  if (!await done.count()) {
    await ui.wait(async () => {
      if (await visible(modal.getByText(/识别失败|制作失败|无法识别/u)).count()) throw Error("官网滚动歌词识别失败，请检查歌词。");
      return !await processing.count() && (!!await complete.count() || !await recognize.count() && await timed(modal));
    }, "等待滚动歌词制作完成超时。", 180_000);
    await ui.idle(modal);
    const save = modal.locator('button:visible, [role=button]:visible').filter({ hasText:/^\s*保\s*存(?:滚动歌词)?\s*$/u });
    await ui.click(save, "未找到滚动歌词保存按钮。");
  }
  await ui.wait(async () => !await modal.count() && (!!await done.count() || await timed(editor)),
    "未确认滚动歌词已保存，请核对官网。", 45_000);
}

async function activities(ui: AlbumControls, song: Locator) {
  const row = field(song, "applyActivityId", "活动");
  if (!await row.count() || !await row.getByText(/参与活动投稿期间/u).count()) return;
  await ui.idle(row);
  const eligible = row.locator('.ant-tag-checkable:visible:not([aria-disabled=true]):not(.ant-tag-disabled)');
  const selected = eligible.and(ui.page.locator(".ant-tag-checkable-checked, [aria-checked=true]"));
  const count = await eligible.count();
  if (!count || await selected.count()) return;
  const ids = Array.from({ length: count }, (_, index) => index);
  const wanted = randomInt(1, Math.min(count, 6) + 1);
  const labels: string[] = [];
  for (let i = 0; i < wanted; i++) {
    const [index] = ids.splice(randomInt(ids.length), 1);
    labels.push(normalize(await eligible.nth(index).innerText()));
  }
  for (const label of labels) {
    // Re-locate after each selection: some activities can disable other tags.
    const entry = eligible.filter({ hasText: exact(label) });
    if (!await entry.count()) break;
    await ui.click(entry, "活动标签不可操作，请核对官网活动。");
    await ui.wait(async () => await selected.filter({ hasText: exact(label) }).count() === 1, "未能确认活动标签的勾选结果。", 5000);
  }
  const total = await selected.count();
  if (!total || total > 6) throw Error("官网活动互斥或已超出可选数量，请核对活动。");
}

async function declareAiTool(ui: AlbumControls, form: Locator, template: NeteaseTemplate) {
  if (template.ai !== "是") return;
  if (!template.aiTool) throw Error("请在风格模板中配置 AI 工具。");
  // Only search within the current song. The provider mounts the tool row after AI is selected.
  const label = ui.page.getByText(/^AI\s*(?:工具|创作工具|生成工具|工具名称)(?:[（(]必填[）)])?$/iu);
  const inline = form.locator('[data-schemaform-field="aiTag"] .ant-select:visible');
  const tool = visible(form.locator('[data-schemaform-field="aiTool"],[data-ne2e-name="aiTool"],' +
    '[data-schemaform-field="aiTools"],[data-schemaform-field="aiToolName"]').or(
    form.locator(".ant-row,.ant-form-item").filter({ has: label }))).or(inline);
  const reason = "未确认本首歌曲的 AI 工具，请在官网核对工具选项。";
  await ui.ready(tool, reason);
  await ui.idle(tool);
  await ui.choose(tool, template.aiTool, reason);
  if (template.aiTool === "其他") {
    if (!template.otherAiTool?.trim()) throw Error("请在风格模板中填写其他 AI 工具名称。");
    const custom = form.locator('[data-schemaform-field="otherAiTool"],[data-schemaform-field="aiToolOther"],' +
      '[data-schemaform-field="aiToolDesc"]').or(form.locator(".ant-row,.ant-form-item")
      .filter({ has: ui.page.getByText(/^其他\s*AI\s*工具(?:名称)?$/iu) }));
    const text = tool.or(custom).locator('input:not([type]):visible, input[type=text]:visible, textarea:visible')
      .and(form.locator(':not(.ant-select *, [role=combobox], [role=combobox] *)'));
    const inlineName = form.locator('[data-schemaform-field="aiTag"] input[placeholder*="其他AI工具"]:visible');
    await ui.fill(text.or(inlineName), template.otherAiTool, "未确认其他 AI 工具名称，请核对本首作品。");
  }
}

async function songFields(ui: AlbumControls, form: Locator, track: NeteaseTrack, template: NeteaseTemplate, credits?: NeteaseCredits) {
  await ui.idle(form);
  const row = (key: string, label: string) => field(form, key, label);
  const title = form.locator('input[placeholder*="输入歌曲名"]:visible');
  await ui.ready(title, "无法核对上传后的歌曲名。");
  if (normalize(await title.inputValue()) !== normalize(track.title)) throw Error("上传后的歌曲名与本地文件名不一致，请核对官网。");
  await ui.choose(row("songTag", "歌曲类型"), template.songType, "未确认歌曲类型。");
  await ui.choose(row("songVersion", "歌曲版本"), template.songVersion, "未确认歌曲版本。");
  await ui.tags(row("language", "语种"), [template.language], "未确认语种。");
  await ui.tags(row("genre", "曲风标签"), template.genres, "未确认曲风标签。");
  await ui.tags(row("tagInfoEmotion", "情绪标签"), template.moods, "未确认情绪标签。");
  await ui.tags(row("tagInfoScene", "场景标签"), template.scenes, "未确认场景标签。");
  await ui.choose(row("aiTag", "是否AI作品"), template.ai, "未确认是否 AI 作品。");
  await declareAiTool(ui, form, template);
  if (template.language !== "纯音乐") await fillLyric(ui, form, track.lyrics);
  await activities(ui, form);
  if (credits) await fillNeteaseCredits(ui, form, credits, track.version);
  if (normalize(await title.inputValue()) !== normalize(track.title)) throw Error("歌曲表单发生变化，请核对当前歌曲。");
}

export async function uploadNeteaseSongs(ui: AlbumControls, template: NeteaseTemplate, tracks: NeteaseTrack[],
  progress: (message: string) => void, beforeUpload?: () => Promise<void>, credits?: NeteaseCredits) {
  const { main } = ui;
  const bars = main.locator(barSelector);
  const upload = main.locator('input[type=file][accept*="audio"][multiple]');
  const empty = async () => {
    if (await bars.count() || await main.locator(songForm).count()) throw Error("上传页已有作品，请先核对官网草稿，避免重复上传。");
  };
  await ui.idle();
  await empty();
  await ui.wait(async () => await upload.count() === 1 && await upload.isEnabled({ timeout: 1000 }),
    "未确认歌曲批量上传入口，请检查音频格式。");
  await beforeUpload?.();
  ui.guard();
  await empty();
  await ui.upload(upload, tracks.map(track => track.path), "未确认歌曲批量上传入口，请检查音频格式。");
  const entries = tracks.map(track => {
    const name = bars.filter({ hasText: exact(track.title) }).or(bars.filter({ hasText: exact(path.basename(track.path)) }));
    // A collapsed song can have no form until its own Details button is clicked.
    const container = name.locator('xpath=ancestor::*[.//form and count(.//*[contains(@class,"barMusicName--")])=1][1]');
    return { name, container, form: container.locator(songForm) };
  });
  await ui.wait(async () => {
    if (await visible(main.getByText(/歌曲上传失败|上传出错|音频上传失败|文件上传失败/u)).count())
      throw Error("歌曲上传失败，请核对本批次的官网上传状态。");
    if (await bars.count() > tracks.length) throw Error("上传列表含有本批次之外的歌曲，已停止。");
    if (await bars.count() !== tracks.length) return false;
    const actual = (await bars.allTextContents()).map(normalize);
    return tracks.every(track => actual.filter(name => name === normalize(track.title) ||
      name === normalize(path.basename(track.path))).length === 1) &&
      !await main.locator(".ant-progress-status-active:visible,.ant-spin-spinning:visible,[aria-busy=true]:visible").count();
  }, "音频上传未完成或歌曲名不匹配，请核对当前批次。", 30 * 60_000);
  for (const [index, track] of tracks.entries()) {
    progress(`填写歌曲信息（${index + 1}/${tracks.length}）`);
    const { name, container, form } = entries[index];
    await ui.ready(name, "无法定位当前歌曲。");
    if (!await form.isVisible()) {
      const bar = name.locator('xpath=ancestor::*[contains(@class,"barCtn--")][1]');
      await ui.click(visible(bar.getByText("详情", { exact: true })), "未找到本首歌曲的详情。");
    }
    await ui.ready(form, "未能核对歌曲详情与音频的关联。");
    await ui.idle(container, 180_000);
    await songFields(ui, form, track, template, credits);
  }
}

export async function polishNeteaseNote(ui: AlbumControls, template: NeteaseTemplate, tracks: NeteaseTrack[],
  progress: (message: string) => void) {
  const note = ui.main.locator('textarea[placeholder*="用笔记"]:visible');
  const group = note.locator('xpath=ancestor::*[.//*[contains(@class,"aiAction--") or normalize-space(.)="AI润色"]][1]');
  const action = group.locator('[class*="aiAction--"]:visible').or(visible(group.getByText("AI润色", { exact: true })));
  const busy = group.locator(".ant-spin-spinning:visible, [aria-busy=true]:visible, [class*=loading--]:visible, [class*=Loading--]:visible");
  const idle = async () => !await busy.count() && await action.count() === 1 && await action.isEnabled({ timeout: 1500 }) &&
    !await action.locator('xpath=ancestor-or-self::*[@aria-disabled="true" or @disabled]').count() &&
    await note.isEditable({ timeout: 1500 });
  const description = tracks[0]?.description?.trim() || template.description;
  const lyrics = [...tracks.slice(1), tracks[0]].map(item => item.lyrics).filter(text => text.trim());
  for (let attempt = 0; attempt < 10; attempt++) {
    progress(`发布站内笔记 · AI 润色（${attempt + 1}/10）`);
    const source = attempt && lyrics.length ? lyrics[(attempt - 1) % lyrics.length] : description;
    await ui.fill(note, source, "未能核对发布站内笔记。");
    const failure = visible(ui.page.getByText(/润色失败|润色未成功|未能润色|润色出错/u));
    const previous = await failure.count();
    await ui.click(action, "未找到站内笔记的 AI 润色入口。");
    let draft = "", stable = 0;
    const finished = await ui.until(async () => {
      if (await failure.count() > previous) return true;
      if (!await idle()) { stable = 0; return false; }
      const text = (await note.inputValue({ timeout: 2000 })).trim();
      if (!text || text === source.trim() || /^(?:正在)?(?:AI)?润色中[.…]*$/u.test(text)) { stable = 0; return false; }
      stable = text === draft ? stable + 1 : 1;
      draft = text;
      return stable >= 4;
    }, 60_000);
    if (stable >= 4) return;
    if (!finished) {
      // A timeout alone does not establish failure: a streaming reply may still be in progress.
      const unchanged = async () => await idle() &&
        normalize(await note.inputValue({ timeout: 1500 })) === normalize(source);
      await ui.idle(group);
      if (draft || !await unchanged()) throw Error("笔记仍在润色或已有部分结果，请在官网核对。");
      let idleChecks = 0;
      await ui.wait(async () => {
        if (!await unchanged()) throw Error("官网笔记状态发生变化，请核对润色结果。");
        return ++idleChecks >= 4;
      }, "笔记润色结果未确认，请核对当前页面。");
    }
    if (attempt < 9) {
      await ui.wait(async () => !await failure.count(), "官网仍显示润色失败，请查看官方提示。");
    } else {
      // The last retry can leave an entire song in a public-facing note. Restore only our own input.
      await ui.idle(group);
      if (description.trim() && source !== description && await idle() &&
          normalize(await note.inputValue({ timeout:1500 })) === normalize(source)) {
        await ui.fill(note, description, "连续 10 次润色未成功，笔记仍需手动核对。");
        throw Error("站内笔记润色连续 10 次未成功，已恢复风格描述，请在官网核对。");
      }
    }
  }
  throw Error("站内笔记润色连续 10 次未成功，已暂停。");
}
