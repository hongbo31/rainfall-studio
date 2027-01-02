import { rollingLines } from "./rolling-lines";
import { lyricLines, lyricBody, lyricInput, readLyric, sungText, writeLyric } from "./album-lyrics";
import { randomInt } from "node:crypto";
import path from "node:path";
import { audioRecovery, trackHeader, audioName as barSelector } from "./album-transfer";
import type { Locator } from "playwright-core";
import { fillNeteaseCredits } from "./album-credits";
import type { NeteaseCredits, NeteaseTemplate } from "../../shared/netease-album";
import { AlbumControls, exact, field, normalize, uploadTimeout, visible } from "./album-controls";

export type NeteaseTrack = { version?: "B"; title: string; path: string; stamp?: string; lyrics: string; description?: string };
const songForm = 'form[data-msform-id="uploadProcessSongForm"], form:has(input[placeholder*="输入歌曲名"])';
const timecode = /\[\d{1,3}:\d{2}[.:]\d{1,3}\]/u;

const timelineBody = (text: string) => lyricLines(text).split("\n").map(lyricBody).filter(Boolean).join("\n");
const savedLyric = /^(?:已制作滚动歌词|编辑滚动歌词|修改滚动歌词|重新制作滚动歌词|滚动歌词已保存)$/u;
const smartLabel = /^智能识别(?:滚动歌词)?$/u;
const recognitionButton = (scope: Locator) => visible(scope.getByText(smartLabel)).and(
  scope.locator(':not([aria-disabled=true], [aria-disabled=true] *, [disabled], [disabled] *)'));
const finishedLabel = /^(?:制作完成|识别完成|识别成功|滚动歌词制作完成|智能识别完成|滚动歌词已生成|滚动歌词制作成功)$/u;

// NetEase shows a dash before recognition and a separate time column afterwards.
// Ignore the player clock and source timecodes. Only inspect lines in the open lyric window.
async function rollingPreview(dialog: Locator, expected: string, prefix: string) {
  const rows = await dialog.evaluate(rollingLines, undefined, {timeout:1500});
  if (!rows.length) return;
  if (timelineBody(rows.map(row => row.text).join("\n")) !== expected)
    throw Error(prefix + "与滚动歌词窗口不一致，请人工核对。");
  return { total:rows.length, timed:rows.filter(row => row.timed).length };
}

// Only an unchanged, idle recognition dialog may be put back into the queue.
class IdleRecognition extends Error {}

async function fillLyric(ui: AlbumControls, song: Locator, track: NeteaseTrack, index: number,
  progress: (message: string) => void, uploaded: () => Promise<boolean>) {
  const editor = field(song, "lyricObj", "歌词");
  const sung = sungText(track.lyrics);
  const prefix = "第" + (index + 1) + "首歌词";
  const expected = timelineBody(sung);
  if (!expected.trim()) throw Error(prefix + "未找到可识别的正文，请检查同名 TXT。");
  const title = song.locator('input[placeholder*="输入歌曲名"]:visible');
  const checkSong = async () => {
    if (await title.count() !== 1 || normalize(await title.inputValue({timeout:2000})) !== normalize(track.title))
      throw Error(prefix + "所在表单歌曲名已变化，请核对当前歌曲。");
  };
  const modal = ui.dialog.filter({ has: ui.page.getByText(/滚动歌词|智能识别/u) });
  const processing = (scope: Locator) => visible(scope.getByText(/^(?:智能)?(?:识别中|制作中|正在制作|正在识别|匹配中|正在匹配|生成中)/u));
  const busy = (scope: Locator) => processing(scope)
    .or(scope.locator(".ant-spin-spinning:visible, .ant-btn-loading:visible, [aria-busy=true]:visible"));
  const save = async (scope: Locator) => {
    const label = /^\s*保\s*存(?:滚动歌词)?\s*$/u;
    if (scope === modal) {
      const footer = modal.locator('[class*="footer--"] button[class*="buttonSave--"]:visible').filter({hasText:label});
      if (await footer.count()) return footer;
    }
    const buttons = scope.locator('button:visible, [role=button]:visible').filter({ hasText:label });
    // Some versions render an unlabelled custom footer action instead of a native button.
    const custom = visible(scope.getByText(label)).and(scope.locator(':not(button, button *, [role=button], [role=button] *)'));
    return buttons.or(custom);
  };
  let lastStatus = "";
  const report = (message: string) => {
    if (message !== lastStatus) progress(prefix + message);
    lastStatus = message;
  };
  let acknowledged = false;
  let untouched = false;
  let clicked = false;
  let idleSince = 0;
  const checkResult = async (scope: Locator) => {
    untouched = false;
    if (await scope.count() !== 1) {
      idleSince = 0;
      return false;
    }
    if (await visible(scope.getByText(/^(?:智能识别失败|识别失败|制作失败|无法识别|生成失败|滚动歌词识别失败)/u)).count())
      throw Error(prefix + "智能识别失败，请核对本首歌曲。");
    if (await busy(scope).count()) {
      // A short loading animation can end with the original dashes and no job.
      idleSince = 0;
      if (!clicked && await processing(scope).count()) acknowledged = true;
      return false;
    }
    if (scope === modal) {
      const preview = await rollingPreview(modal, expected, prefix);
      if (preview) {
        if (preview.timed) acknowledged = true;
        if (preview.timed === preview.total) return true;
        untouched = !preview.timed;
        if (untouched && !idleSince) idleSince = Date.now();
        report(preview.timed ? "等待时间点补齐（" + preview.timed + "/" + preview.total + "行）" : "等待官网返回首个时间点");
        return false;
      }
    }
    idleSince = 0;
    return !!await visible(scope.getByText(finishedLabel)).count();
  };
  await checkSong();
  const recognize = async (scope: Locator) => {
    // Opening the dialog can show a spinner before the recognition button becomes interactive.
    // Do not confuse that initial load with a successful click or a started recognition job.
    let finished = false;
    await ui.wait(async () => {
      if (await processing(scope).count()) {
        acknowledged = true;
        finished = true;
        return true;
      }
      if (!await scope.count() || await busy(scope).count()) return false;
      finished = await checkResult(scope);
      if (finished || acknowledged) return true;
      const action = recognitionButton(scope);
      return await action.count() === 1 && await action.isEnabled({ timeout:1000 }).catch(() => false);
    }, prefix + "智能识别按钮未就绪，请核对制作窗口。", 45_000);
    if (finished || acknowledged) return;
    await checkSong();
    progress(prefix + "正在点击智能识别滚动歌词");
    await ui.click(recognitionButton(scope), prefix + "智能识别按钮尚不可用。");
    acknowledged = false;
    clicked = true;
    idleSince = Date.now();
  };
  let scope = modal;
  if (await modal.count()) {
    if (!await rollingPreview(modal, expected, prefix))
      throw Error(prefix + "无法确认滚动歌词窗口对应本首歌曲，请人工核对。");
  } else {
    const existingInput = lyricInput(editor);
    const existing = await existingInput.count() === 1 ? await readLyric(existingInput) : "";
    if (await visible(editor.getByText(savedLyric)).count() || hasTimeline(existing, sung)) {
      await verifyLyric(ui, song, track, index);
      return;
    }
    progress(prefix + "正在等待音频上传成功和歌词框可编辑");
    await writeLyric(ui, song, track.title, sung, index + 1, progress, uploaded);
    await checkSong();
    const entry = visible(editor.getByText("制作滚动歌词", { exact:true }));
    if (await entry.count()) await ui.click(entry, prefix + "未找到滚动歌词制作入口。");
    else scope = editor;
  }
  progress(prefix + "正在智能识别滚动歌词");
  await recognize(scope);
  if (scope === editor) {
    // A direct action can start an inline job or open the separate recognition dialog.
    await ui.wait(async () => !!await modal.count() || !!await busy(editor).count() || !!await (await save(editor)).count() ||
      await checkResult(editor), prefix + "未确认智能识别已启动。");
    if (await modal.count()) {
      scope = modal;
      await recognize(scope);
    }
  }
  report("等待官网返回识别结果");
  let stable = 0;
  const readyToSave = async () => {
    if (!await checkResult(scope)) return false;
    const action = await save(scope);
    const enabled = await action.count() === 1 && await action.isEnabled({timeout:1000}).catch(() => false) &&
      !await action.locator('xpath=ancestor-or-self::*[@aria-disabled="true" or @disabled]').count();
    if (!enabled) report("已识别，等待保存按钮可用");
    return enabled;
  };
  if (!await ui.until(async () => {
    stable = await readyToSave() ? stable + 1 : 0;
    // A working player and an enabled Save are both present before the first timestamp.
    if (clicked && !acknowledged && untouched && Date.now() - idleSince >= 10_000 &&
        await recognitionButton(modal).count() === 1 && await recognitionButton(modal).isEnabled({timeout:1000}).catch(() => false)) {
      await checkSong();
      if (!await checkResult(modal) && untouched && !acknowledged)
        throw new IdleRecognition(prefix + "点击后 10 秒仍未启动，全部时间点为空。");
    }
    return stable >= 2;
  }, 180_000)) throw Error(prefix + lastStatus + "超时，请核对当前滚动歌词窗口。");
  await ui.idle(scope);
  await checkSong();
  if (!await readyToSave()) throw Error(prefix + "制作状态已变化，请核对官网。");
  progress(prefix + "正在保存并回读");
  await ui.click(await save(scope), prefix + "未找到滚动歌词保存按钮。");
  await ui.wait(async () => !await modal.count() && !await busy(editor).count() &&
    (scope !== editor || !await (await save(editor)).count()), prefix + "保存仍未完成，请核对官网。", 45_000);
  await checkSong();
  await verifyLyric(ui, song, track, index);
  progress(prefix + "已保存并核对");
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

function songOptions(form: Locator, template: NeteaseTemplate) {
  const options: [string, string, string | string[]][] = [
    ["songTag", "歌曲类型", template.songType],
    ["songVersion", "歌曲版本", template.songVersion],
    ["language", "语种", [template.language]],
    ["genre", "曲风标签", template.genres],
    ["tagInfoEmotion", "情绪标签", template.moods],
    ["tagInfoScene", "场景标签", template.scenes],
    ["aiTag", "是否AI作品", template.ai],
  ];
  return options.map(([key, label, value]) => ({ key, row: field(form, key, label), label, value }));
}

const uploadFailed = /上传失败|上传出错|上传异常|上传错误|上传中断|解析失败|转码失败|上传已取消|重新上传/u;
const uploadPending = /等待上传|上传中|正在上传|上传进度|排队中|上传排队|解析中|正在解析|转码中|处理中|正在处理|校验中|准备上传/u;

// A bar and local playback can both appear before the server accepts the audio.
async function audioReady(container: Locator, position: number) {
  const bar = container.locator('[class*="barCtn--"]:visible');
  if (await container.count() !== 1) return false;
  const status = (pattern: RegExp) => visible(container.getByText(pattern)).and(
    container.locator(':not(form *, [class*="barMusicName--"], [class*="barMusicName--"] *)'));
  const error = container.locator(".ant-progress-status-exception:visible, .ant-upload-list-item-error:visible");
  if (await status(/^文件传输出错$/u).count()) return false;
  if (await status(uploadFailed).count() || await error.count())
    throw Error("第" + position + "首歌曲上传失败，请核对官网，勿重复上传。");
  if (await status(uploadPending).count() || await status(/^\s*\d{1,3}(?:\.\d+)?\s*%\s*$/u).count() ||
    await container.locator('.ant-progress-status-active:visible, .ant-spin-spinning:visible, [aria-busy=true]:visible, ' +
      '[role=progressbar]:visible:not([aria-valuenow="100"]), [class*="uploading--"]:visible').count()) return false;
  if (await status(/^(?:(?:歌曲|音频|文件)?上传(?:成功|完成)|已上传)$/u).count()) return true;
  // The supplied finished form has no status label. It shows a duration and a replace action.
  const duration = bar.locator('[class*="barMusicTime--"]:visible');
  if (await duration.count() !== 1 || !await visible(bar.getByText(/替换/u)).count()) return false;
  const total = (await duration.allTextContents()).join("").split("/").at(-1)?.trim() ?? "";
  return /^(?:\d+:)?\d{1,3}:\d{2}$/u.test(total) && /[1-9]/u.test(total);
}

async function songDetails(ui: AlbumControls, track: NeteaseTrack, index: number, repair: () => Promise<boolean>) {
  const name = trackHeader(ui, track);
  await ui.ready(name, "无法定位本首歌曲，请核对官网列表。");
  // Resolve from this track's header even when the site mounts the form only on expansion.
  const container = name.locator('xpath=ancestor::*[(.//form or contains(@class,"container--"))' +
    ' and count(.//*[contains(@class,"barMusicName--")])=1][1]');
  const uploaded = async () => await repair() && await audioReady(container, index + 1);
  await ui.wait(uploaded, `第${index + 1}首歌曲等待音频上传完成超时，请核对官网上传状态。`, uploadTimeout);
  const form = container.locator(songForm);
  if (!await form.isVisible()) {
    const bar = name.locator('xpath=ancestor::*[contains(@class,"barCtn--")][1]');
    const button = bar.getByRole("button", { name: "详情", exact: true });
    const detail = visible(bar.getByText("详情", { exact: true }));
    await ui.click(await button.count() ? button : detail, "未找到本首歌曲的详情。");
  }
  await ui.ready(form, "未能核对歌曲详情与音频的关联。");
  await ui.idle(container, 180_000);
  const title = form.locator('input[placeholder*="输入歌曲名"]:visible');
  await ui.ready(title, "无法核对上传后的歌曲名。");
  if (normalize(await title.inputValue()) !== normalize(track.title)) throw Error("上传后的歌曲名与本地文件名不一致，请核对官网。");
  return { form, uploaded };
}

async function setOption(ui: AlbumControls, option: ReturnType<typeof songOptions>[number], index: number) {
  const { row, value, label } = option;
  const reason = `第${index + 1}首歌曲未确认${label}，请核对当前风格模板。`;
  if (Array.isArray(value)) await ui.tags(row, value, reason);
  else await ui.choose(row, value, reason);
}

// Saving can leave the original "制作滚动歌词" link and write only LRC to the editor.
function hasTimeline(saved: string, source: string) {
  if (timecode.test(source)) return false;
  const lines = lyricLines(saved).split("\n").filter(line => lyricBody(line));
  return lines.length > 0 && lines.every(line => /^\[\d{1,3}:[0-5]\d[.:]\d{1,3}\]/u.test(line)) &&
    timelineBody(saved) === timelineBody(source);
}

async function verifyLyric(ui: AlbumControls, form: Locator, track: NeteaseTrack, index: number) {
  const editor = field(form, "lyricObj", "歌词");
  const input = lyricInput(editor);
  const sung = sungText(track.lyrics);
  const expected = lyricBody(sung);
  let validReads = 0;
  await ui.wait(async () => {
    const saved = await input.count() === 1 ? await readLyric(input).catch(() => "") : "";
    const confirmed = expected && lyricBody(saved) === expected && (
      await visible(editor.getByText(savedLyric)).count() === 1 || hasTimeline(saved, sung));
    validReads = confirmed ? validReads + 1 : 0;
    return validReads >= 2;
  }, `第${index + 1}首滚动歌词与同名 TXT 不一致，请核对本首歌曲。`, 5000);
}

export async function verifyNeteaseSongs(ui: AlbumControls, template: NeteaseTemplate, tracks: NeteaseTrack[],
  progress: (message: string) => void, repair: () => Promise<boolean>) {
  if (await ui.main.locator(barSelector).count() !== tracks.length) throw Error("官网歌曲数量已变化，请核对本批作品。");
  for (const [index, track] of tracks.entries()) {
    progress(`逐首核对模板和歌词（${index + 1}/${tracks.length}）`);
    const { form } = await songDetails(ui, track, index, repair);
    const options = songOptions(form, template);
    const matches = ({ row, value }: typeof options[number]) =>
      Array.isArray(value) ? ui.tagsMatch(row, value) : ui.choiceMatches(row, value);
    // Late validation or filling another song can reset a previously confirmed field.
    // Repair only changed controls. Never repeat the audio upload, activities or lyric recognition.
    let repaired = false;
    for (const option of options) {
      if (await matches(option)) continue;
      await setOption(ui, option, index);
      if (option.key === "aiTag") await declareAiTool(ui, form, template);
      repaired = true;
    }
    if (repaired) {
      await ui.idle(form);
      for (const option of options) {
        if (!await matches(option)) throw Error(`第${index + 1}首歌曲的${option.label}已变化，请核对官网。`);
      }
    }
    if (template.language !== "纯音乐") await verifyLyric(ui, form, track, index);
  }
}

async function songFields(ui: AlbumControls, details: Awaited<ReturnType<typeof songDetails>>, track: NeteaseTrack, template: NeteaseTemplate, index: number,
  progress: (message: string) => void, credits?: NeteaseCredits) {
  const { form } = details;
  const title = form.locator('input[placeholder*="输入歌曲名"]:visible');
  for (const option of songOptions(form, template)) await setOption(ui, option, index);
  await declareAiTool(ui, form, template);
  if (template.language !== "纯音乐") await fillLyric(ui, form, track, index, progress, details.uploaded);
  await activities(ui, form);
  if (credits) await fillNeteaseCredits(ui, form, credits, track.version);
  if (normalize(await title.inputValue()) !== normalize(track.title)) throw Error("歌曲表单发生变化，请核对当前歌曲。");
}

export async function uploadNeteaseSongs(ui: AlbumControls, template: NeteaseTemplate, tracks: NeteaseTrack[],
  progress: (message: string) => void, beforeUpload?: () => Promise<void>, credits?: NeteaseCredits, checkScope?: () => Promise<void>,
  captureIdle?: () => Promise<void>) {
  const { main } = ui;
  const bars = main.locator(barSelector);
  const repair = audioRecovery(ui, tracks, progress, checkScope);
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
  await ui.wait(async () => {
    if (await visible(main.getByText(/歌曲上传失败|上传出错|音频上传失败|文件上传失败/u)).count())
      throw Error("歌曲上传失败，请核对本批次的官网上传状态。");
    if (await bars.count() > tracks.length) throw Error("上传列表含有本批次之外的歌曲，已停止。");
    if (await bars.count() !== tracks.length) return false;
    const actual = (await bars.allTextContents()).map(normalize);
    return tracks.every(track => actual.filter(name => name === normalize(track.title) ||
      name === normalize(path.basename(track.path))).length === 1);
  }, "音频上传未完成或歌曲名不匹配，请核对当前批次。", uploadTimeout);
  const dismissIdle = async (index: number, track: NeteaseTrack, error: IdleRecognition) => {
    const dialog = ui.dialog.filter({has:ui.page.getByText(/滚动歌词制作|制作滚动歌词/u)});
    const close = dialog.locator('[class*="header--"] i.anticon-close:visible, button.ant-modal-close:visible, button[aria-label="关闭"]:visible, [role=button][aria-label="关闭"]:visible');
    if (await ui.dialog.count() !== 1 || await close.count() !== 1) throw error;
    await captureIdle?.().catch(() => undefined);
    ui.guard();
    await checkScope?.();
    const preview = await rollingPreview(dialog, timelineBody(sungText(track.lyrics)), "第" + (index + 1) + "首歌词");
    if (!preview || preview.timed || await dialog.locator('[aria-busy=true]:visible,.ant-spin-spinning:visible,.ant-btn-loading:visible').count() ||
        await recognitionButton(dialog).count() !== 1 ||
        await visible(dialog.getByText(/识别中|正在识别|制作中|正在制作|匹配中|正在匹配|生成中/u)).count()) throw error;
    await ui.click(close, "无法关闭空时间轴制作窗口，请保留原页。");
    await ui.wait(async () => !await ui.dialog.count(), "制作窗口未关闭，请保留原页。", 5000);
  };
  const maxRetries = 5;
  const unresolved: number[] = [];
  for (const [index, track] of tracks.entries()) {
    progress(`等待第${index + 1}首歌曲上传成功（共${tracks.length}首）`);
    const details = await songDetails(ui, track, index, repair);
    progress(`填写歌曲信息（${index + 1}/${tracks.length}）`);
    try {
      await songFields(ui, details, track, template, index, progress, credits);
    } catch (error) {
      if (!(error instanceof IdleRecognition)) throw error;
      let idle = error;
      for (let retry = 1; retry <= maxRetries; retry++) {
        await dismissIdle(index, track, idle);
        progress(`第${index + 1}首歌词未返回时间点，重新打开制作窗（重试 ${retry}/${maxRetries}）`);
        // Re-resolve the song after closing. Do not upload the batch or repeat field selection.
        const current = await songDetails(ui, track, index, repair);
        try {
          await fillLyric(ui, current.form, track, index, progress, current.uploaded);
        } catch (retryError) {
          if (!(retryError instanceof IdleRecognition)) throw retryError;
          idle = retryError;
          if (retry === maxRetries) {
            unresolved.push(index + 1);
            progress(`第${index + 1}首歌词已重试 ${maxRetries} 次，仍未返回时间点，待核对`);
            if (index + 1 < tracks.length) await dismissIdle(index, track, idle);
          }
          continue;
        }
        await activities(ui, current.form);
        if (credits) await fillNeteaseCredits(ui, current.form, credits, track.version);
        break;
      }
    }
  }
  if (unresolved.length) {
    progress("请核对第" + unresolved.join("、") + "首歌词");
    throw Error("第" + unresolved.slice(0,10).join("、") + `首歌词已重试 ${maxRetries} 次仍未启动，共` + unresolved.length + "首，请保留原页核对。");
  }
  return repair;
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
