import { setTimeout as delay } from "node:timers/promises";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import type { Download, Locator, Page } from "playwright-core";
import type { QishuiAiSongInput, QishuiStudioInput } from "../shared/qishui";
import { QishuiAiPublishUrlSchema, QishuiProjectUrlSchema, qishuiExportResultTimeoutMs } from "../shared/qishui";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";
import { clickQishuiSongDetailAction } from "./qishui-song-detail-action";
import { configureQishuiExportDialog, findQishuiExportDialog,
  qishuiExportDialogTimeout as exportFormTimeout } from "./qishui-editor-export-dialog";

export type QishuiAiSongCandidate = { messageId: string; ordinal: 0 | 1; title: string; lyricsMessageId?: string };
export type QishuiAiSongRequest = Pick<QishuiAiSongInput, "inspiration" | "modelCategory" | "model"> &
  Partial<Pick<QishuiAiSongInput, "materials">>;
type AiInput = QishuiStudioInput | QishuiAiSongRequest;
function aiRequest(input: AiInput): QishuiAiSongRequest {
  if ("writingMode" in input) {
    if (input.writingMode !== "ai" || !input.aiSong) throw Error("QISHUI_AI_INPUT_REQUIRED");
    return input.aiSong;
  }
  return input;
}
type Guard = () => void;
type Message = {
  id: string;
  lyrics: boolean;
  completed: { title: string }[];
  pending: number;
  failedOrdinals: number[];
};

const messageRows = "[data-agent-message-id][class*='assistantMessageRow-']";
const songCards = "[class*='songCard-']";
const songCardTitle = "[class*='assetTitle-']";
const fullSongReleaseName = /^(?:发行|发布)全曲$/u;
const lyricsCards = "[class*='lyricsCard-']";
const generationTimeout = 10 * 60_000;
const editorTimeout = 5 * 60_000;
const editorControlTimeout = 30_000;
const splitTimeout = 10 * 60_000;
const postSplitLoadMs = 10_000;

async function waitUntil(guard: Guard, check: () => Promise<boolean>, timeout: number, error: string) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    guard();
    if (await check()) return;
    await delay(400);
  }
  throw Error(error);
}

async function readSongReplies(replies: Locator): Promise<Message[]> {
  return replies.evaluateAll((nodes, titleSelector) => nodes.map(node => {
    const cards = [...node.querySelectorAll("[class*='songCard-']:not([class*='projectExportCard-'])")];
    return {
      id: node.getAttribute("data-agent-message-id") ?? "",
      lyrics: !!node.querySelector("[class*='lyricsCard-']"),
      completed: cards.filter(card => card.className.includes("songCompletedCard-"))
        .map(card => ({ title: card.getAttribute("aria-label")?.trim() ||
          (card.querySelectorAll(titleSelector).length === 1 ? card.querySelector(titleSelector)?.textContent?.trim() : "") || "" })),
      pending: cards.filter(card => !card.className.includes("songCompletedCard-") &&
        !card.className.includes("songFailedCard-")).length,
      failedOrdinals: cards.flatMap((card, index) => card.className.includes("songFailedCard-") ? [index] : []),
    };
  }), songCardTitle);
}

const readMessages = (page: Page) => readSongReplies(editorReplies(page));

async function uniqueVisible(page: Page, selector: ReturnType<Page["locator"]>, code: string) {
  const matching = selector.filter({ visible: true });
  await waitUntil(() => {}, async () => {
    const count = await matching.count();
    if (count > 1) throw Error(code);
    return count === 1;
  }, 10_000, code);
  return matching;
}

const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const audioExtensions = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac"]);

export async function resolveQishuiAiMaterialFile(configuredPath: string, kind: "image" | "audio") {
  if (!path.isAbsolute(configuredPath)) throw Error("QISHUI_AI_MATERIAL_PATH_NOT_ABSOLUTE");
  const allowed = kind === "image" ? imageExtensions : audioExtensions;
  let item;
  try { item = await fs.stat(configuredPath); } catch { throw Error("QISHUI_AI_MATERIAL_PATH_UNAVAILABLE"); }
  if (item.isFile()) {
    if (!allowed.has(path.extname(configuredPath).toLowerCase())) throw Error("QISHUI_AI_MATERIAL_TYPE_UNSUPPORTED");
    return configuredPath;
  }
  if (!item.isDirectory()) throw Error("QISHUI_AI_MATERIAL_PATH_UNAVAILABLE");
  const entries = (await fs.readdir(configuredPath, { withFileTypes: true }))
    .filter(entry => entry.isFile() && allowed.has(path.extname(entry.name).toLowerCase()))
    .map(entry => path.join(configuredPath, entry.name));
  if (!entries.length) throw Error("QISHUI_AI_MATERIAL_DIRECTORY_EMPTY");
  return entries[randomInt(entries.length)]!;
}

type ResolvedNamedMaterial = { path: string; name: string; description?: string };
type ResolvedMaterials = {
  referenceImages: string[];
  audio?: { path: string; name: string; range: "full" | "highlight1" | "highlight2" | "highlight3" };
  characters: ResolvedNamedMaterial[];
  scenes: ResolvedNamedMaterial[];
  style?: ResolvedNamedMaterial;
};

export async function resolveQishuiAiMaterials(materials: QishuiAiSongInput["materials"]): Promise<ResolvedMaterials> {
  if (materials.referenceImages.length > 30 || materials.characters.length > 20 || materials.scenes.length > 30)
    throw Error("QISHUI_AI_MATERIAL_COUNT_INVALID");
  const named = (entries: ResolvedNamedMaterial[], kind: "image" | "audio") =>
    Promise.all(entries.map(async entry => ({ ...entry, path: await resolveQishuiAiMaterialFile(entry.path, kind) })));
  const referenceImages = await Promise.all(materials.referenceImages.map(value => resolveQishuiAiMaterialFile(value, "image")));
  const audio = materials.audio ? { ...materials.audio,
    path: await resolveQishuiAiMaterialFile(materials.audio.path, "audio") } : undefined;
  const characters = await named(materials.characters, "image");
  const scenes = await named(materials.scenes, "image");
  const style = materials.style ? (await named([materials.style], "image"))[0] : undefined;
  return { referenceImages, audio: audio ? { ...audio, name: path.basename(audio.path) } : undefined,
    characters, scenes, style };
}

async function materialPicker(page: Page, guard: Guard): Promise<Locator> {
  const trigger = await uniqueVisible(page, page.getByRole("button", { name: "从素材库添加", exact: true }),
    "QISHUI_AI_MATERIAL_TRIGGER_UNVERIFIED");
  if (await trigger.getAttribute("aria-expanded") !== "true") { guard(); await trigger.click(); }
  const popup = page.getByRole("dialog").filter({ hasText: "音频" }).filter({ visible: true });
  await waitUntil(guard, async () => await popup.count() === 1, 10_000, "QISHUI_AI_MATERIAL_PICKER_UNVERIFIED");
  return popup;
}

async function selectMaterialTab(popup: Locator, name: "音频" | "角色" | "场景" | "风格") {
  let tab = popup.getByRole("tab", { name, exact: true }).filter({ visible: true });
  if (await tab.count() !== 1) tab = popup.getByText(name, { exact: true }).filter({ visible: true });
  if (await tab.count() !== 1) throw Error("QISHUI_AI_MATERIAL_TAB_UNVERIFIED");
  await tab.click();
}

async function uploadThroughButton(page: Page, button: Locator, file: string, guard: Guard) {
  if (await button.count() !== 1) throw Error("QISHUI_AI_MATERIAL_UPLOAD_UNVERIFIED");
  guard();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 15_000 }), button.click()]);
  await chooser.setFiles(file);
}

async function configureAudioMaterial(page: Page, audio: NonNullable<ResolvedMaterials["audio"]>, guard: Guard) {
  let popup = await materialPicker(page, guard);
  await selectMaterialTab(popup, "音频");
  let entry = popup.getByText(audio.name, { exact: true }).filter({ visible: true });
  if (await entry.count() > 1) throw Error("QISHUI_AI_AUDIO_NAME_AMBIGUOUS");
  if (!await entry.count()) {
    const upload = popup.getByRole("button", { name: "上传本地音频", exact: true }).filter({ visible: true });
    await uploadThroughButton(page, upload, audio.path, guard);
    popup = await materialPicker(page, guard);
    await selectMaterialTab(popup, "音频");
    entry = popup.getByText(audio.name, { exact: true }).filter({ visible: true });
    await waitUntil(guard, async () => await entry.count() === 1, 120_000, "QISHUI_AI_AUDIO_UPLOAD_UNVERIFIED");
  }
  await entry.hover();
  const segment = popup.getByText("选择片段", { exact: true }).filter({ visible: true });
  if (await segment.count() !== 1) throw Error("QISHUI_AI_AUDIO_SEGMENT_UNVERIFIED");
  await segment.click();
  const rangeDialog = page.getByRole("dialog").filter({ hasText: "高光片段" }).filter({ visible: true });
  await waitUntil(guard, async () => await rangeDialog.count() === 1, 30_000,
    "QISHUI_AI_AUDIO_RANGE_UNVERIFIED");
  const rangeLabels = { full: "全曲", highlight1: "高光片段1", highlight2: "高光片段2",
    highlight3: "高光片段3" } as const;
  const range = rangeDialog.getByText(rangeLabels[audio.range], { exact: true }).filter({ visible: true });
  if (await range.count() !== 1) throw Error("QISHUI_AI_AUDIO_RANGE_UNVERIFIED");
  await range.click();
  const confirm = rangeDialog.getByRole("button", { name: "确认", exact: true }).filter({ visible: true });
  if (await confirm.count() !== 1) throw Error("QISHUI_AI_AUDIO_CONFIRM_UNVERIFIED");
  guard();
  await confirm.click();
}

async function configureNamedMaterial(page: Page, type: "角色" | "场景" | "风格",
  item: ResolvedNamedMaterial, guard: Guard) {
  let popup = await materialPicker(page, guard);
  await selectMaterialTab(popup, type);
  let existing = popup.getByText(item.name, { exact: true }).filter({ visible: true });
  if (await existing.count() > 1) throw Error("QISHUI_AI_MATERIAL_NAME_AMBIGUOUS");
  if (!await existing.count()) {
    const create = popup.getByRole("button", { name: "创建素材", exact: true }).filter({ visible: true });
    if (await create.count() !== 1) throw Error("QISHUI_AI_MATERIAL_CREATE_UNVERIFIED");
    await create.click();
    const dialog = page.getByRole("dialog").filter({
      has: page.getByRole("textbox", { name: type, exact: true }),
    }).filter({ visible: true });
    await waitUntil(guard, async () => await dialog.count() === 1, 30_000,
      "QISHUI_AI_MATERIAL_CREATE_DIALOG_UNVERIFIED");
    const upload = dialog.getByRole("button", { name: /上传/u }).filter({ visible: true });
    await uploadThroughButton(page, upload, item.path, guard);
    const name = dialog.getByRole("textbox", { name: type, exact: true }).filter({ visible: true });
    if (await name.count() !== 1) throw Error("QISHUI_AI_MATERIAL_NAME_FIELD_UNVERIFIED");
    await name.fill(item.name);
    if (item.description) {
      const description = dialog.getByRole("textbox", { name: "描述", exact: true }).filter({ visible: true });
      if (await description.count() !== 1) throw Error("QISHUI_AI_MATERIAL_DESCRIPTION_FIELD_UNVERIFIED");
      await description.fill(item.description);
    }
    const submit = dialog.getByRole("button", { name: "创建", exact: true }).filter({ visible: true });
    if (await submit.count() !== 1 || !await submit.isEnabled())
      throw Error("QISHUI_AI_MATERIAL_CREATE_SUBMIT_UNVERIFIED");
    guard();
    await submit.click();
    popup = await materialPicker(page, guard);
    await selectMaterialTab(popup, type);
    existing = popup.getByText(item.name, { exact: true }).filter({ visible: true });
    await waitUntil(guard, async () => await existing.count() === 1, 120_000,
      "QISHUI_AI_MATERIAL_CREATION_UNVERIFIED");
  }
  guard();
  await existing.click();
}

export async function configureQishuiAiSongMaterials(page: Page, materials: QishuiAiSongInput["materials"],
  guard: Guard) {
  const resolved = await resolveQishuiAiMaterials(materials);
  if (resolved.referenceImages.length) {
    const input = page.locator('[data-material-picker-toolbar="true"] input[type="file"][aria-label="选择上传图片"]');
    if (await input.count() !== 1) throw Error("QISHUI_AI_REFERENCE_UPLOAD_UNVERIFIED");
    guard();
    await input.setInputFiles(resolved.referenceImages);
    // The composer must expose all selected files before the prompt is sent.
    const composer = page.locator('[class*="agentComposer-"]').filter({ visible: true });
    if (await composer.count() !== 1) throw Error("QISHUI_AI_REFERENCE_UPLOAD_UNVERIFIED");
    for (const file of resolved.referenceImages) {
      const name = path.basename(file);
      await waitUntil(guard, async () => {
        return await composer.getByText(name, { exact: true }).count() === 1 ||
          await composer.locator("[title], [alt]").evaluateAll((nodes, expected) =>
            nodes.filter(node => node.getAttribute("title") === expected || node.getAttribute("alt") === expected).length === 1,
          name);
      }, 120_000, "QISHUI_AI_REFERENCE_UPLOAD_UNVERIFIED");
    }
  }
  if (resolved.audio) await configureAudioMaterial(page, resolved.audio, guard);
  for (const item of resolved.characters) await configureNamedMaterial(page, "角色", item, guard);
  for (const item of resolved.scenes) await configureNamedMaterial(page, "场景", item, guard);
  if (resolved.style) await configureNamedMaterial(page, "风格", resolved.style, guard);
}

export async function selectQishuiAiSongModel(page: Page, request: QishuiAiSongRequest, guard: Guard) {
  if (request.modelCategory === "auto") return;
  if (!request.model?.trim()) throw Error("QISHUI_AI_MODEL_REQUIRED");
  guard();
  await (await uniqueVisible(page, page.getByRole("button", { name: "选择模型", exact: true }),
    "QISHUI_AI_MODEL_CONTROL_UNAVAILABLE")).click();
  const popup = await uniqueVisible(page, page.getByRole("dialog").filter({ hasText: "模型选择" }),
    "QISHUI_AI_MODEL_PANEL_UNAVAILABLE");
  const automatic = popup.getByRole("switch").filter({ visible: true });
  if (await automatic.count() !== 1) throw Error("QISHUI_AI_MODEL_AUTO_CONTROL_UNAVAILABLE");
  if (await automatic.getAttribute("aria-checked") === "true") await automatic.click();
  const category = request.modelCategory === "music" ? "音乐" : "视频";
  await (await uniqueVisible(page, popup.getByText(category, { exact: true }),
    "QISHUI_AI_MODEL_CATEGORY_UNAVAILABLE")).click();
  const modelName = request.model === "modelName-aATc2D" ? "Seedance 2.5" : request.model;
  await (await uniqueVisible(page, popup.getByText(modelName, { exact: true }),
    "QISHUI_AI_MODEL_UNAVAILABLE")).click();
  guard();
}

export async function sendQishuiAiSongPrompt(page: Page, input: AiInput, guard: Guard,
  dispatched: () => void | Promise<void>) {
  const request = aiRequest(input);
  const inspiration = request.inspiration.trim();
  if (!inspiration || inspiration.length > 50_000) throw Error("QISHUI_AI_INSPIRATION_INVALID");
  const prompt = "songType" in input && input.songType === "instrumental"
    ? (`请创作纯音乐，不添加人声或歌词。\n\n${inspiration}`).slice(0, 50_000).replace(/[\uD800-\uDBFF]$/u, "")
    : inspiration;
  if (new URL(page.url()).origin !== "https://music.douyin.com" ||
    !/^\/studio(?:\/agent)?\/?$/u.test(new URL(page.url()).pathname))
    throw Error("QISHUI_AI_STUDIO_PAGE_UNAVAILABLE");
  await selectQishuiAiSongModel(page, request, guard);
  if (request.materials) await configureQishuiAiSongMaterials(page, request.materials, guard);
  const baseline = new Set((await readMessages(page)).map(message => message.id));
  const editor = await uniqueVisible(page, page.getByTestId("agent-composer-editor"),
    "QISHUI_AI_COMPOSER_UNAVAILABLE");
  await editor.fill(prompt);
  const send = await uniqueVisible(page, page.getByRole("button", { name: "发送", exact: true }),
    "QISHUI_AI_SEND_UNAVAILABLE");
  if (!await send.isEnabled()) throw Error("QISHUI_AI_SEND_UNAVAILABLE");
  guard();
  await dispatched();
  await send.click();
  return baseline;
}

export async function waitForQishuiAiSongPair(page: Page, baseline: ReadonlySet<string>, guard: Guard):
  Promise<[QishuiAiSongCandidate, QishuiAiSongCandidate]> {
  const deadline = Date.now() + generationTimeout;
  let refreshCount = 0;
  let refreshPending: { id: string; ordinal: number; existingReplies: ReadonlySet<string> } | undefined;
  const superseded = new Set<string>();
  const hasSongs = (message: Message) => !!(message.completed.length || message.pending || message.failedOrdinals.length);
  const advancedLyrics = new Set<string>();
  let lyricsMessageId: string | undefined;
  const confirmed = new Set<string>();
  while (Date.now() < deadline) {
    guard();
    const current = (await readMessages(page)).filter(message => message.id && !baseline.has(message.id));
    if (refreshPending) {
      const { id, ordinal, existingReplies } = refreshPending;
      const previousIndex = current.findIndex(message => message.id === id);
      // The site can keep the old failed card and start another batch in a new reply.
      const replacement = current.slice(previousIndex + 1).findLast(message =>
        hasSongs(message) && !existingReplies.has(message.id));
      const updated = current[previousIndex];
      if (replacement) superseded.add(id);
      if (replacement || updated && hasSongs(updated) && !updated.failedOrdinals.includes(ordinal)) {
        refreshPending = undefined;
      } else {
        await delay(Math.min(400, Math.max(0, deadline - Date.now())));
        continue;
      }
    }
    const songReply = current.findLast(message => hasSongs(message) && !superseded.has(message.id));
    for (const message of songReply ? [songReply] : current) {
      if (message.completed.length === 2 && message.pending === 0 && !message.failedOrdinals.length &&
        message.completed.every(card => card.title))
        return [0, 1].map(ordinal => ({ messageId: message.id, ordinal: ordinal as 0 | 1,
          title: message.completed[ordinal]!.title, ...(lyricsMessageId ? { lyricsMessageId } : {}) })) as
          [QishuiAiSongCandidate, QishuiAiSongCandidate];
      if (message.completed.length > 2 || message.completed.length + message.pending > 2)
        throw Error("QISHUI_AI_SONG_PAIR_AMBIGUOUS");
      if (message.pending > 0) break;
      if (message.failedOrdinals.length) {
        const ordinal = message.failedOrdinals[0]!;
        if (refreshCount >= 3) throw Error("QISHUI_AI_SONG_REFRESH_EXHAUSTED");
        const row = editorReplies(page).and(page.locator(`[data-agent-message-id="${message.id}"]`));
        const refresh = row.locator(songCards).nth(ordinal).locator('[class*="songFailedButton-"]')
          .filter({ visible: true });
        if (await refresh.count() !== 1) throw Error("QISHUI_AI_SONG_REFRESH_UNAVAILABLE");
        guard();
        const clickTimeout = Math.min(10_000, deadline - Date.now());
        if (clickTimeout <= 0) break;
        await traceBrowserOperation("click", "ai-retry-song-generation", "failed-song-retry-button", clickTimeout,
          () => refresh.click({ timeout: clickTimeout }));
        refreshCount++;
        refreshPending = { id: message.id, ordinal, existingReplies: new Set(current.map(reply => reply.id)) };
        break;
      }
      if (!message.lyrics && !confirmed.has(message.id)) {
        const confirmation = page.locator(`[data-agent-message-id="${message.id}"]`)
          .getByRole("button", { name: "生成歌曲", exact: true }).filter({ visible: true });
        if (await confirmation.count() === 1 && await confirmation.isEnabled()) {
          guard();
          await confirmation.click();
          confirmed.add(message.id);
          break;
        }
      }
      if (message.lyrics && !advancedLyrics.has(message.id)) {
        const row = page.locator(`[data-agent-message-id="${message.id}"]`);
        const card = row.locator(lyricsCards).filter({ visible: true });
        if (await card.count() !== 1) throw Error("QISHUI_AI_LYRICS_AMBIGUOUS");
        const more = await uniqueVisible(page, card.getByRole("button", { name: "更多操作", exact: true }),
          "QISHUI_AI_LYRICS_MENU_UNAVAILABLE");
        await more.click();
        const create = await uniqueVisible(page, page.getByText("去创作歌曲", { exact: true }),
          "QISHUI_AI_CREATE_FROM_LYRICS_UNAVAILABLE");
        guard();
        await create.click();
        advancedLyrics.add(message.id);
        lyricsMessageId = message.id;
        break;
      }
    }
    await delay(Math.min(400, Math.max(0, deadline - Date.now())));
  }
  throw Error("QISHUI_AI_SONG_PAIR_TIMEOUT");
}

export async function generateQishuiAiSongs(page: Page, input: AiInput, guard: Guard,
  dispatched: () => void | Promise<void>): Promise<[QishuiAiSongCandidate, QishuiAiSongCandidate]> {
  const baseline = await sendQishuiAiSongPrompt(page, input, guard, dispatched);
  return traceBrowserOperation("wait", "ai-wait-song-pair", "current-song-reply", generationTimeout,
    () => waitForQishuiAiSongPair(page, baseline, guard));
}

/** Seek the original reply inside the conversation, including history rendered upon scrolling. */
type SavedSongPair = readonly [first: string, second: string];
const matchesSavedSongPair = (reply: Message, titles: SavedSongPair) =>
  reply.completed.length === 2 && !reply.pending && !reply.failedOrdinals.length &&
  titles.every((title, index) => reply.completed[index]?.title === title);

async function locateQishuiAiSongCard(page: Page, candidate: QishuiAiSongCandidate, guard: Guard, pair?: SavedSongPair) {
  const active = page.locator(':not([aria-hidden="true"] *, [inert] *, [data-parked="true"] *, [data-testid="editor-floating-window"] *)');
  const list = page.getByTestId("agent-message-list").and(active).filter({ visible: true });
  const row = editorReplies(page).and(active)
    .and(page.locator(`[data-agent-message-id=${JSON.stringify(candidate.messageId)}]`));
  const missing = "QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE";
  const timeout = 30_000;
  return traceBrowserOperation("wait", "ai-find-generated-song", "original-conversation-song-card", timeout, async () => {
    let failure = missing;
    const deadline = Date.now() + timeout;
    do {
      guard();
      const lists = await list.count();
      if (lists <= 1) {
        const reply = lists === 1 ? row.and(list.locator(messageRows)) : row;
        if (await reply.count() === 1) {
          const cards = reply.locator('[class*="songCard-"][class*="songCompletedCard-"]:not([class*="projectExportCard-"])');
          if (await cards.count() === 2) {
            const song = cards.nth(candidate.ordinal);
            const [current] = await readSongReplies(reply);
            if (current?.completed[candidate.ordinal]?.title !== candidate.title || pair && !matchesSavedSongPair(current, pair))
              throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
            if (await song.isVisible()) {
              guard();
              await song.scrollIntoViewIfNeeded({ timeout: 5_000 });
              guard();
              return song;
            }
          }
          failure = "QISHUI_AI_CANDIDATE_PAIR_CHANGED";
        } else {
          failure = missing;
        }
        if (lists === 1) {
          await list.evaluateAll(nodes => {
            if (nodes.length !== 1) return;
            const [messages] = nodes;
            const panel = messages.closest('[class*="chatPanel-"], [data-parked]');
            for (let container: Element | null = messages; container; container = container.parentElement) {
              const scrollable = /^(?:auto|scroll|overlay)$/u.test(getComputedStyle(container).overflowY) &&
                container.clientHeight > 0 && container.scrollHeight > container.clientHeight;
              if (scrollable) {
                if (container.scrollTop > 0) container.scrollBy({ top: -container.clientHeight * .8, behavior: "instant" });
                break;
              }
              if (!panel || container === panel) break;
            }
          });
        }
      }
      await delay(400);
    } while (Date.now() < deadline);
    throw Error(failure);
  });
}

async function readCurrentSongDetailLyrics(page: Page, candidate: QishuiAiSongCandidate, guard: Guard) {
  const body = page.getByTestId("agent-song-workspace-body").filter({ visible: true });
  const title = body.locator('[class*="songTitle-"]').filter({ visible: true });
  const preview = body.locator('[class*="detailLyricsSection-"] [class*="lyricsPreview-"]');
  const timeout = 20_000;
  let lyrics = "";
  await traceBrowserOperation("wait", "ai-read-current-song-lyrics", "current-song-detail-lyrics", timeout,
    () => waitUntil(guard, async () => {
      if (await title.count() !== 1 || (await title.innerText()).trim() !== candidate.title ||
        await preview.count() !== 1) return false;
      lyrics = (await preview.innerText()).trim();
      return !!lyrics;
    }, timeout, "QISHUI_ARCHIVE_LYRICS_REQUIRED"));
  return lyrics;
}

/** Read the identifiable lyrics block on the older conversation layout. */
export async function readQishuiAiSongLyrics(page: Page, candidate: QishuiAiSongCandidate): Promise<string> {
  if (!candidate.lyricsMessageId) return "";
  const row = page.locator(`[data-agent-message-id="${candidate.lyricsMessageId}"][class*="assistantMessageRow-"]`);
  if (await row.count() !== 1) return "";
  const editors = row.locator(`${lyricsCards} .ql-editor`);
  if (await editors.count() !== 1) return "";
  return (await editors.innerText()).trim();
}

/** Open this batch's exact card, without hitting its play, favorite or more buttons. */
async function openQishuiAiSongDetail(page: Page, candidate: QishuiAiSongCandidate, guard: Guard,
  requireEditor = true, pair?: SavedSongPair) {
  const card = await locateQishuiAiSongCard(page, candidate, guard, pair);
  const title = card.locator(songCardTitle).filter({ visible: true });
  // Older layouts opened the editor through the card menu and had no detail panel.
  if (await title.count() === 0) return false;
  if (await title.count() !== 1 || (await title.innerText()).trim() !== candidate.title)
    throw Error("QISHUI_AI_CANDIDATE_TITLE_AMBIGUOUS");
  const collapse = page.getByRole("button", { name: "收起面板", exact: true }).filter({ visible: true });
  if (await collapse.count() === 1) {
    guard();
    await traceBrowserOperation("click", "ai-close-previous-song-detail", "song-detail-collapse", editorTimeout,
      () => collapse.click({ timeout: editorTimeout }));
  }
  guard();
  await traceBrowserOperation("click", "ai-open-current-song-detail", "current-song-card-title", editorTimeout,
    () => title.click({ timeout: editorTimeout }));
  const body = page.getByTestId("agent-song-workspace-body").filter({ visible: true });
  const footer = page.getByTestId("agent-song-workspace-footer").filter({ visible: true });
  let stable = 0;
  await traceBrowserOperation("wait", "ai-wait-current-song-detail", "song-detail-and-release", editorTimeout,
    () => waitUntil(guard, async () => {
      if (await body.count() !== 1 || await footer.count() !== 1) { stable = 0; return false; }
      const detailTitle = body.locator('[class*="songTitle-"]').filter({ visible: true });
      const release = footer.getByRole("button", { name: fullSongReleaseName }).filter({ visible: true });
      const editor = footer.getByRole("button", { name: "编辑器", exact: true }).filter({ visible: true });
      const ready = await detailTitle.count() === 1 && (await detailTitle.innerText()).trim() === candidate.title &&
        await release.count() === 1 && await release.isEnabled() &&
        (!requireEditor || await editor.count() === 1 && await editor.isEnabled());
      stable = ready ? stable + 1 : 0;
      return stable >= 2;
    }, editorTimeout, "QISHUI_AI_SONG_DETAIL_UNAVAILABLE"));
  return true;
}

export async function openQishuiAiReleaseEntry(page: Page, matches: (candidate: QishuiAiSongCandidate) => boolean,
  guard: Guard, { timeout = editorTimeout, savedPair }: { timeout?: number; savedPair?: SavedSongPair } = {}) {
  let selected: QishuiAiSongCandidate | undefined;
  let selectedByPair = false;
  let stable = 0;
  let otherCompletedReplySeen = false;
  await traceBrowserOperation("wait", "ai-locate-release-candidate", "saved-conversation-song", timeout, async () => {
    try {
      await waitUntil(guard, async () => {
        const completed = (await readMessages(page)).filter(reply => reply.id && reply.completed.length === 2 &&
          !reply.pending && !reply.failedOrdinals.length);
        const byId = completed.flatMap(reply => ([0, 1] as const).map(ordinal =>
          ({ messageId: reply.id, ordinal, title: reply.completed[ordinal].title })))
          .filter(candidate => candidate.title && matches(candidate));
        // A reopened conversation can hydrate the same reply under a different message ID.
        const usePair = byId.length === 0 && !!savedPair?.[0] && !!savedPair[1] && savedPair[0] !== savedPair[1];
        const matching = usePair ? completed.filter(reply => matchesSavedSongPair(reply, savedPair))
          .map(reply => ({ messageId: reply.id, ordinal: 0 as const, title: reply.completed[0].title })) : byId;
        if (matching.length !== 1) {
          otherCompletedReplySeen ||= completed.length > 0;
          stable = 0;
          selected = undefined;
          selectedByPair = false;
          return false;
        }
        const [candidate] = matching;
        stable = selected?.messageId === candidate.messageId && selected.ordinal === candidate.ordinal &&
          selected.title === candidate.title && selectedByPair === usePair ? stable + 1 : 1;
        selected = candidate;
        selectedByPair = usePair;
        return stable >= 2;
      }, timeout, "QISHUI_CANDIDATE_UNAVAILABLE");
    } catch (error) {
      if (otherCompletedReplySeen && error instanceof Error && error.message === "QISHUI_CANDIDATE_UNAVAILABLE")
        throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED", { cause: error });
      throw error;
    }
  });
  if (selectedByPair)
    await recordBrowserStep("wait", "ok", "ai-release-song-pair-reconciled", { target: "saved-conversation-ordered-pair" });
  if (!selected || !await openQishuiAiSongDetail(page, selected, guard, false, selectedByPair ? savedPair : undefined))
    throw Error("QISHUI_AI_SONG_DETAIL_UNAVAILABLE");
  return page.getByTestId("agent-song-workspace-footer").filter({ visible: true })
    .getByRole("button", { name: fullSongReleaseName }).filter({ visible: true });
}

export async function openQishuiAiSongEditor(page: Page, candidate: QishuiAiSongCandidate, guard: Guard,
  fromDetail = false) {
  if (fromDetail) {
    const title = page.getByTestId("agent-song-workspace-body").filter({ visible: true })
      .locator('[class*="songTitle-"]').filter({ visible: true });
    const verifyTarget = async () => {
      if (await title.count() !== 1 || (await title.innerText()).trim() !== candidate.title)
        throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
    };
    await verifyTarget();
    const footer = page.getByTestId("agent-song-workspace-footer").filter({ visible: true });
    const editor = await uniqueVisible(page, footer.getByRole("button", { name: "编辑器", exact: true }),
      "QISHUI_AI_DETAIL_EDITOR_UNAVAILABLE");
    await clickQishuiSongDetailAction(page, editor, guard, editorTimeout,
      "QISHUI_AI_DETAIL_EDITOR_UNAVAILABLE", "ai-open-current-song-editor", { verifyTarget });
  } else {
    const card = await locateQishuiAiSongCard(page, candidate, guard);
    const more = await uniqueVisible(page, card.getByRole("button", { name: "更多操作", exact: true }),
      "QISHUI_AI_CANDIDATE_MENU_UNAVAILABLE");
    guard();
    await more.click();
    const editorEntry = await uniqueVisible(page, page.getByRole("menuitem", { name: /编辑器/u }),
      "QISHUI_AI_EDITOR_ENTRY_UNAVAILABLE");
    guard();
    await editorEntry.click();
  }
  const editorReady = async () => {
    if (await qishuiEditorTrackVolumes(page).count() !== 1) return false;
    const headers = page.getByTestId("track-header").filter({ visible: true });
    if (!await headers.count()) return true;
    return await headers.getByText(candidate.title, { exact: true }).count() === 1;
  };
  await confirmQishuiEditorSwitch(page, guard, editorReady, editorTimeout,
    "QISHUI_AI_EDITOR_START_UNAVAILABLE");
  await waitUntil(guard, editorReady, editorTimeout, "QISHUI_AI_EDITOR_LOAD_TIMEOUT");
}

export async function confirmQishuiEditorSwitch(page: Page, guard: Guard, editorReady: () => Promise<boolean>,
  timeout: number, unavailable: string) {
  const title = "是否打开新的编辑器";
  const dialogs = page.getByRole("dialog");
  const dialog = page.getByRole("dialog", { name: title, exact: true })
    .or(dialogs.filter({ has: page.getByText(title, { exact: true }) })).filter({ visible: true });
  // Semi names the button "confirm" while its visible text remains "保存并打开".
  const save = dialog.getByRole("button").filter({ hasText: /^\s*保存并打开\s*$/u })
    .or(dialog.getByRole("button", { name: "保存并打开", exact: true })).filter({ visible: true });
  const legacySave = page.getByRole("button", { name: "保存并打开", exact: true })
    .and(page.locator(':not([role="dialog"] *, [role="alertdialog"] *)')).filter({ visible: true });
  let confirmed = false;
  await traceBrowserOperation("wait", "editor-wait-switch", "editor-switch-dialog-or-target-editor", timeout,
    () => waitUntil(guard, async () => {
      const dialogCount = await dialog.count();
      if (dialogCount > 1) throw Error("QISHUI_EDITOR_SWITCH_CONFIRMATION_AMBIGUOUS");
      const confirmation = dialogCount ? save : legacySave;
      const count = await confirmation.count();
      if (count > 1) throw Error("QISHUI_EDITOR_SWITCH_CONFIRMATION_AMBIGUOUS");
      if (count === 1 && !confirmed && await confirmation.isEnabled()) {
        guard();
        await traceBrowserOperation("click", "editor-save-and-open", "editor-switch-confirmation", timeout,
          () => confirmation.click({ timeout }));
        confirmed = true;
      }
      if (dialogCount || count) return false;
      return confirmed || await editorReady();
    }, timeout, unavailable));
}

export function qishuiEditorTrackVolumes(page: Page) {
  return page.getByTestId("track-volume-slider")
    .or(page.locator('div[aria-label="轨道音量"]')).filter({ visible: true });
}

export async function findQishuiSourceWaveform(page: Page, trackVolume: Locator) {
  if (await trackVolume.count() !== 1) return;
  const trackId = await trackVolume.evaluateAll(nodes => nodes.length === 1
    ? nodes[0].closest("[data-track-id]")?.getAttribute("data-track-id") : undefined);
  const timelines = page.locator('[data-tracks-container], #tracks-direct-container');
  const timeline = timelines.filter({ visible: true });
  const visibleCount = await timeline.count();
  const hasTimeline = visibleCount > 0 || await timelines.count() > 0;
  if (!trackId && !hasTimeline) {
    // Older editors expose just the waveform canvas and the volume control.
    const canvas = page.locator("canvas").filter({ visible: true });
    return await canvas.count() === 1 ? canvas : undefined;
  }
  if (!trackId || visibleCount > 1 || hasTimeline && visibleCount === 0) return;
  const editor = visibleCount ? timeline : page;
  const clips = editor.locator(`[data-track-id=${cssAttribute(trackId)}] [data-clip-id]:not([data-offscreen="true"])`)
    .filter({ visible: true });
  const clipId = await clips.evaluateAll(nodes => nodes.length === 1 && nodes[0].getAttribute("aria-busy") !== "true"
    ? nodes[0].getAttribute("data-clip-id") : undefined);
  if (!clipId) return;
  const waveform = clips.and(page.locator(`[data-clip-id=${cssAttribute(clipId)}]:not([aria-busy="true"])`))
    .locator('canvas[class*="waveformCanvas-"]').filter({ visible: true });
  return await waveform.count() ? waveform.first() : undefined;
}

export async function splitQishuiAiSongTwoTracks(page: Page, guard: Guard, timeout = splitTimeout) {
  const tracks = qishuiEditorTrackVolumes(page);
  let originalCount = 0;
  await traceBrowserOperation("wait", "editor-wait-source-track", "track-volume-slider", editorControlTimeout,
    () => waitUntil(guard, async () => {
      const count = await tracks.count();
      const ready = (count === 1 || count >= 3) && count === originalCount;
      originalCount = count;
      return ready;
    }, editorControlTimeout, "QISHUI_AI_SOURCE_TRACK_AMBIGUOUS"));
  if (originalCount >= 3) return;
  guard();
  await traceBrowserOperation("click", "editor-select-track", "track-volume-slider", editorTimeout,
    () => tracks.click({ timeout: editorTimeout }));
  let waveform: Locator | undefined;
  await traceBrowserOperation("wait", "editor-wait-source-waveform", "source-track-waveform", editorControlTimeout,
    () => waitUntil(guard, async () => !!(waveform = await findQishuiSourceWaveform(page, tracks)),
      editorControlTimeout, "QISHUI_AI_TRACK_CANVAS_AMBIGUOUS"));
  if (!waveform) throw Error("QISHUI_AI_TRACK_CANVAS_AMBIGUOUS");
  const target = waveform;
  guard();
  await traceBrowserOperation("click", "editor-open-track-menu", "track-waveform-canvas", editorTimeout,
    () => target.click({ button: "right", timeout: editorTimeout }));
  // Match the visible label whether the AI badge is separate or part of the same text.
  const menuTimeout = editorControlTimeout;
  const separation = page.getByText(/^音轨分离(?:\s*(?:✦\s*)?AI)?$/iu).filter({ visible: true });
  await traceBrowserOperation("wait", "editor-find-split-menu", "split-tracks-menu", menuTimeout,
    () => waitUntil(guard, async () => await separation.count() === 1, menuTimeout,
      "QISHUI_AI_SPLIT_MENU_UNAVAILABLE"));
  const twoTracks = page.getByText(/^2\s*轨(?:\s*[（(]\s*人声\s*[+＋]\s*伴奏\s*[）)])?$/u).filter({ visible: true });
  guard();
  await traceBrowserOperation("wait", "editor-open-split-options", "split-tracks-menu", menuTimeout,
    () => separation.hover({ timeout: menuTimeout }));
  // Give the hover submenu time to appear before trying the click-only menu.
  const hoverDeadline = Date.now() + 3_000;
  while (Date.now() < hoverDeadline && await twoTracks.count() === 0) {
    guard();
    await delay(300);
  }
  if (await twoTracks.count() === 0) {
    guard();
    await traceBrowserOperation("click", "editor-open-split-options-click", "split-tracks-menu", menuTimeout,
      () => separation.click({ timeout: menuTimeout }));
  }
  await traceBrowserOperation("wait", "editor-confirm-split-submenu", "two-track-option", menuTimeout,
    () => waitUntil(guard, async () => await twoTracks.count() === 1 && await twoTracks.isEnabled(), menuTimeout,
      "QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE"));
  guard();
  await traceBrowserOperation("click", "editor-choose-two-tracks", "two-track-option", editorTimeout,
    () => twoTracks.dispatchEvent("click", { bubbles: true, cancelable: true }, { timeout: editorTimeout }));
  await traceBrowserOperation("wait", "editor-two-tracks-accepted", "two-track-menu-dismissed", 5_000,
    () => waitUntil(guard, async () => await twoTracks.count() === 0 ||
      await tracks.count() >= originalCount + 2, 5_000, "QISHUI_AI_SPLIT_TWO_TRACKS_NOT_ACCEPTED"));
  await traceBrowserOperation("wait", "editor-split-settle", "two-track-submission", 2_000,
    () => delay(2_000));
  await traceBrowserOperation("wait", "editor-await-two-tracks", "three-track-volume-sliders", timeout,
    () => waitUntil(guard, async () => await tracks.count() >= originalCount + 2,
      timeout, "QISHUI_AI_SPLIT_TIMEOUT"));
}

export async function waitForQishuiEditorPublishButton(page: Page, guard: Guard, code: string) {
  // The split controls can appear before the generated audio finishes loading.
  await traceBrowserOperation("wait", "editor-wait-split-audio-load", "split-track-audio", postSplitLoadMs, async () => {
    const readyAt = performance.now() + postSplitLoadMs;
    let remaining = postSplitLoadMs;
    while (remaining > 0) {
      guard();
      await delay(Math.min(remaining, 400));
      remaining = readyAt - performance.now();
    }
    guard();
  });
  const exportButton = page.locator('button[data-audio-control-bar-button-type="export"]').filter({ visible: true });
  const legacy = page.getByRole("button", { name: "发布", exact: true }).filter({ visible: true });
  let readyButton: Locator | undefined;
  await traceBrowserOperation("wait", "editor-wait-publish-button", "export-button", editorTimeout,
    () => waitUntil(guard, async () => {
      const button = await exportButton.count() ? exportButton : legacy;
      if (await button.count() !== 1 || !await button.isEnabled()) {
        readyButton = undefined;
        return false;
      }
      const stable = readyButton === button;
      readyButton = button;
      return stable;
    }, editorTimeout, code));
  if (!readyButton) throw Error(code);
  return readyButton;
}

export type QishuiAiSongExportSettings = {
  title: string;
  exportMode: "mixing-mastering" | "ai-mastering";
  masteringStyle: "standard" | "powerful" | "warm";
  destination: "download" | "qishui";
};
export type QishuiAiSongExport = { file: string; lyrics: string; projectUrl?: never } |
  { projectUrl: string; file?: never; lyrics?: never };

export function qishuiEditorExportResult(page: Page) {
  return page.getByRole("dialog").filter({ has: page.getByTestId("agent-export-result-card") }).filter({ visible: true });
}

const qishuiEditorExportRetryLimit = 3;
const exportRetryButtonSettleMs = 800;
const exportRetryResponseTimeoutMs = 30_000;

function qishuiExportRetryButton(scope: Page | Locator) {
  return scope.locator("button").filter({ hasText: /^\s*重试导出\s*$/u })
    .or(scope.getByRole("button", { name: /^(?:重试导出|重试)$/u })).filter({ visible: true });
}

async function activateQishuiExportRetry(retry: Locator) {
  const received = await retry.evaluateAll(nodes => {
    const [button] = nodes;
    if (nodes.length !== 1 || !(button instanceof HTMLButtonElement) ||
      button.closest(':disabled, [aria-disabled="true"], [aria-hidden="true"], [inert]')) return false;
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
    const { x, y, width, height } = button.getBoundingClientRect();
    if (!width || !height || !button.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
      return false;
    // Activate the verified button itself. A repaint during pointer input can replace it before click is delivered.
    let clicked = false;
    const markClick = () => { clicked = true; };
    button.addEventListener("click", markClick, { capture: true, once: true });
    try { button.click(); } finally { button.removeEventListener("click", markClick, true); }
    return clicked;
  });
  if (!received) throw Error("QISHUI_EXPORT_RETRY_BUTTON_UNAVAILABLE");
}

function observeQishuiExportRetry(dialog: Locator, timeout: number) {
  return dialog.evaluateHandle(dialog => {
    const stageAttribute = "data-export-stage";
    const stage = dialog.querySelector('[data-export-stage="failure"]');
    if (!stage) return null;
    let changed = false;
    // One render can return to failure before the next Playwright poll.
    const track = (records: MutationRecord[]) => {
      changed ||= stage.getAttribute(stageAttribute) !== "failure" ||
        records.some(record => record.oldValue !== null && record.oldValue !== "failure");
    };
    const observer = new MutationObserver(track);
    observer.observe(stage, { attributeFilter: [stageAttribute], attributeOldValue: true });
    return {
      advanced() {
        track(observer.takeRecords());
        return changed || !stage.isConnected;
      },
      stop: () => observer.disconnect(),
    };
  }, undefined, { timeout });
}

type ExportRetryObservation = Awaited<ReturnType<typeof observeQishuiExportRetry>>;

async function stopQishuiExportRetryObserver(observation: ExportRetryObservation | undefined) {
  if (!observation) return;
  await observation.evaluate(state => state?.stop()).catch(() => undefined);
  await observation.dispose().catch(() => undefined);
}

export function qishuiEditorExportFailureDialog(page: Page) {
  const dialogs = page.getByRole("dialog").filter({ visible: true });
  const failureState = page.locator('[data-export-stage="failure"]').filter({ visible: true })
    .or(page.getByText(/^(?:导出失败(?:\s*[，,]\s*请重试[。.]?)?|导出过程已中断(?:[，,。].*)?)$/u).filter({ visible: true }));
  const exportWithRetry = dialogs.filter({ has: page.getByText("导出", { exact: true }).filter({ visible: true }) })
    .filter({ has: qishuiExportRetryButton(page) });
  return dialogs.filter({ has: failureState }).or(exportWithRetry);
}

export function qishuiEditorExportProgress(page: Page) {
  return page.getByRole("dialog").getByText(/^(?:正在)?为你导出中(?:$|[\s，,])/u).filter({ visible: true });
}

const exportFailureText = /导出失败\s*[，,]\s*请重试|导出过程已中断/u;

function qishuiNewExportFailureCards(page: Page, beforeExport?: ReadonlySet<string | null>) {
  const rows = editorReplies(page).filter({ visible: true });
  const priorRows = [...beforeExport ?? []].filter((id): id is string => !!id);
  return rows.locator('[class*="songFailedCard"]').filter({ visible: true, hasText: exportFailureText })
    .and(page.locator(priorRows.length
      ? `[class*="songFailedCard"]:not(${priorRows.map(id => `[data-agent-message-id=${cssAttribute(id)}] *`).join(", ")})`
      : '[class*="songFailedCard"]'));
}

export async function hasNewQishuiExportFailure(page: Page, beforeExport: ReadonlySet<string | null>) {
  return await qishuiNewExportFailureCards(page, beforeExport).count() > 0;
}

function cssAttribute(value: string) {
  return `"${value.replace(/[\\"\n\r\f]/gu, char => `\\${char.codePointAt(0)!.toString(16)} `)}"`;
}

export async function waitForQishuiEditorExportReady(page: Page, title: string, guard: Guard,
  options: { submittedAt?: number; beforeExport?: ReadonlySet<string | null>; onProgress?: () => void;
    timeoutMs?: number; retryResponseTimeoutMs?: number; onRetry?: (count: number) => void } = {}) {
  const dialog = qishuiEditorExportResult(page);
  const download = dialog.getByRole("button", { name: "下载作品", exact: true }).filter({ visible: true });
  const titleInResult = dialog.getByTestId("agent-export-result-card").getByText(title.trim(), { exact: true })
    .filter({ visible: true });
  const progress = qishuiEditorExportProgress(page);
  const failure = qishuiEditorExportFailureDialog(page);
  const timeoutMs = options.timeoutMs ?? qishuiExportResultTimeoutMs;
  const deadline = (options.submittedAt ?? Date.now()) + timeoutMs;
  let retryCount = 0;
  let beforeExport = options.beforeExport;
  let progressSeen = false;
  let retryPending: { failure: Locator; modal: boolean; responseBy: number; observation?: ExportRetryObservation } | undefined;
  let failureObservedAt: number | undefined;
  await traceBrowserOperation("wait", "editor-await-export-download", "download-work-in-export-dialog", timeoutMs, async () => {
    try {
      await waitUntil(guard, async () => {
        if (await dialog.count() === 1 && await titleInResult.count() === 1 &&
          await download.count() === 1 && await download.isEnabled()) return true;
        const modalFailure = await failure.count() > 0;
        const exporting = !modalFailure && await progress.count() > 0;
        if (retryPending && !exporting && await retryPending.failure.count() > 0) {
          const newReply = !retryPending.modal && !modalFailure && beforeExport &&
            await hasNewQishuiExportFailure(page, beforeExport);
          const advanced = modalFailure && await retryPending.observation?.evaluate(state => state?.advanced());
          if (!newReply && !advanced) {
            if (Date.now() >= retryPending.responseBy) throw Error("QISHUI_EXPORT_RETRY_UNCONFIRMED");
            return false;
          }
          if (advanced) await recordBrowserStep("wait", "ok", "editor-export-retry-stage-changed", {
            target: "export-failure-dialog" });
        }
        await stopQishuiExportRetryObserver(retryPending?.observation);
        retryPending = undefined;
        if (exporting) {
          failureObservedAt = undefined;
          if (!progressSeen) {
            progressSeen = true;
            await recordBrowserStep("wait", "ok", "editor-export-progress-observed", { target: "export-progress-dialog" });
            options.onProgress?.();
          }
          return false;
        }
        const failed = modalFailure ? failure : qishuiNewExportFailureCards(page, beforeExport);
        const count = await failed.count();
        if (!count) {
          failureObservedAt = undefined;
          return false;
        }
        failureObservedAt ??= Date.now();
        // Older layouts report the failure in chat before the retry modal mounts.
        // Click only a unique, enabled retry control on this export's failure.
        const retry = qishuiExportRetryButton(failed)
          .or(failed.locator('button[class*="songFailedButton-"]').filter({ hasText: exportFailureText }))
          .filter({ visible: true });
        if (count === 1 && await retry.count() === 1 && await retry.isEnabled()) {
          if (retryCount >= qishuiEditorExportRetryLimit) throw Error("QISHUI_EXPORT_RETRY_EXHAUSTED");
          if (retryCount === 0 && Date.now() - failureObservedAt < exportRetryButtonSettleMs) return false;
          const clickTimeout = Math.min(10_000, deadline - Date.now());
          if (clickTimeout <= 0) return false;
          const replyIds = await qishuiEditorReplyIds(page);
          const observation = modalFailure ? await observeQishuiExportRetry(failed, clickTimeout) : undefined;
          await recordBrowserStep("wait", "error", "editor-export-failure-observed", {
            target: modalFailure ? "export-failure-dialog" : "current-export-failure-card", code: "QISHUI_EXPORT_FAILED_CARD" });
          try {
            guard();
            await traceBrowserOperation("click", `editor-click-retry-export-${retryCount + 1}`, "retry-export-button",
              clickTimeout, () => activateQishuiExportRetry(retry));
          } catch (error) {
            await stopQishuiExportRetryObserver(observation);
            if (error instanceof Error && error.message === "QISHUI_EXPORT_RETRY_BUTTON_UNAVAILABLE" &&
              Date.now() - failureObservedAt < exportRetryResponseTimeoutMs) return false;
            throw error;
          }
          retryCount++;
          options.onRetry?.(retryCount);
          progressSeen = false;
          failureObservedAt = undefined;
          retryPending = { failure: failed, modal: modalFailure, observation,
            responseBy: Date.now() + (options.retryResponseTimeoutMs ?? exportRetryResponseTimeoutMs) };
          beforeExport = replyIds;
        } else if (Date.now() - failureObservedAt >= exportRetryResponseTimeoutMs) {
          throw Error("QISHUI_EXPORT_RETRY_BUTTON_UNAVAILABLE");
        }
        return false;
      }, Math.max(0, deadline - Date.now()), "QISHUI_EXPORT_RESULT_TIMEOUT");
    } catch (error) {
      if (error instanceof Error && error.message === "QISHUI_EXPORT_RESULT_TIMEOUT") {
        if (retryPending) throw Error("QISHUI_EXPORT_RETRY_UNCONFIRMED");
        if (failureObservedAt !== undefined) throw Error("QISHUI_EXPORT_RETRY_BUTTON_UNAVAILABLE");
      }
      throw error;
    } finally {
      await stopQishuiExportRetryObserver(retryPending?.observation);
    }
  });
  return { dialog, download };
}

const exportDownloadWaitMs = 15 * 60_000;
const downloadInterrupted = "QISHUI_EXPORT_DOWNLOAD_INTERRUPTED";
const downloadEmpty = "QISHUI_EXPORT_DOWNLOAD_EMPTY";

export async function saveQishuiEditorExportDownload(page: Page, title: string, guard: Guard,
  options: { click?: (button: Locator, timeout: number) => Promise<void>; onRetry?: (count: number) => void } = {}) {
  const deadline = Date.now() + exportDownloadWaitMs;
  const result = qishuiEditorExportResult(page);
  const song = page.getByTestId("agent-export-result-card").getByText(title.trim(), { exact: true }).filter({ visible: true });
  const scoped = result.filter({ has: song });
  const button = scoped.getByRole("button", { name: "下载作品", exact: true }).filter({ visible: true });
  for (let attempt = 1; ; attempt++) {
    guard();
    const clickTimeout = Math.min(25_000, deadline - Date.now());
    if (clickTimeout <= 0) throw Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT");
    await waitUntil(guard, async () => await result.count() === 1 && await scoped.count() === 1 &&
      await button.count() === 1 && await button.isEnabled(), clickTimeout, "QISHUI_EXPORT_DOWNLOAD_UNAVAILABLE");
    try {
      return await receiveQishuiExportDownload(page, deadline, guard, () => {
        const remaining = Math.min(clickTimeout, deadline - Date.now());
        if (remaining <= 0) throw Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT");
        return traceBrowserOperation("click", "editor-download-export", "download-exported-work", remaining,
          () => options.click ? options.click(button, remaining) : button.click({ timeout: remaining }));
      });
    } catch (error) {
      guard();
      if (!(error instanceof Error) || ![downloadInterrupted, downloadEmpty].includes(error.message)) throw error;
      if (attempt >= 3) throw Error("QISHUI_EXPORT_DOWNLOAD_RETRY_EXHAUSTED", { cause: error });
      options.onRetry?.(attempt);
    }
  }
}

async function receiveQishuiExportDownload(page: Page, deadline: number, guard: Guard, click: () => Promise<void>) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT");
  let active: Download | undefined;
  let temporary: string | undefined;
  let saved = false;
  const popups = new Set<Page>();
  let resolveDownload!: (download: Download) => void;
  let rejectDownload!: (error: unknown) => void;
  const started = new Promise<Download>((resolve, reject) => { resolveDownload = resolve; rejectDownload = reject; });
  const onDownload = (download: Download) => resolveDownload(download);
  const onPopup = (popup: Page) => {
    popups.add(popup);
    popup.on("download", onDownload);
  };
  const onClose = () => rejectDownload(Error("QISHUI_EXPORT_DOWNLOAD_PAGE_CLOSED"));
  page.on("download", onDownload);
  page.on("popup", onPopup);
  page.on("close", onClose);
  const receive = traceBrowserOperation("wait", "editor-save-export-download", "export-audio-file", remaining, async () => {
    active = await started;
    guard();
    const failure = await active.failure().catch(error => {
      guard();
      throw Error(page.isClosed() ? "QISHUI_EXPORT_DOWNLOAD_PAGE_CLOSED" : downloadInterrupted, { cause: error });
    });
    if (failure) throw Error(downloadInterrupted);
    guard();
    const extension = path.extname(active.suggestedFilename()).toLowerCase();
    temporary = path.join(os.tmpdir(), `rainfall-qishui-${randomUUID()}${extension || ".mp3"}`);
    let size: number;
    try {
      await active.saveAs(temporary);
      size = (await fs.stat(temporary)).size;
    } catch (error) {
      throw Error("QISHUI_EXPORT_DOWNLOAD_SAVE_FAILED", { cause: error });
    }
    if (size <= 0) throw Error(downloadEmpty);
    guard();
    return temporary;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT");
      rejectDownload(error);
      reject(error);
    }, remaining);
  });
  void Promise.resolve().then(() => { guard(); return click(); }).catch(error => {
    try {
      guard();
      rejectDownload(error instanceof Error && error.message.startsWith("QISHUI_EXPORT_DOWNLOAD_")
        ? error : Error("QISHUI_EXPORT_DOWNLOAD_CLICK_FAILED", { cause: error }));
    } catch (failure) { rejectDownload(failure); }
  });
  try {
    const file = await Promise.race([receive, timeout]);
    saved = true;
    return file;
  } finally {
    clearTimeout(timer);
    page.off("download", onDownload);
    page.off("popup", onPopup);
    page.off("close", onClose);
    for (const popup of popups) popup.off("download", onDownload);
    if (!saved) {
      if (active) void active.cancel().catch(() => undefined);
      const remove = async () => { if (temporary) await fs.rm(temporary, { force: true }).catch(() => undefined); };
      await remove();
      void receive.then(remove, remove);
    }
  }
}

function editorReplies(page: Page) {
  return page.locator(`${messageRows}:not([aria-hidden="true"] *, [inert] *, [data-parked="true"] *)`);
}

export async function qishuiEditorReplyIds(page: Page) {
  return new Set(await editorReplies(page).evaluateAll(rows => rows.map(row => row.getAttribute("data-agent-message-id"))));
}

export async function closeQishuiEditorExportResult(dialog: Locator, guard: Guard) {
  const close = dialog.getByRole("button", { name: "关闭导出弹窗", exact: true }).filter({ visible: true });
  await traceBrowserOperation("click", "editor-close-export-result", "close-export-dialog", 30_000, async () => {
    await waitUntil(guard, async () => await close.count() === 1 && await close.isEnabled(),
      30_000, "QISHUI_AI_EXPORT_CLOSE_UNVERIFIED");
    guard();
    await close.click({ timeout: 30_000 });
  });
  await waitUntil(guard, async () => await dialog.count() === 0, 30_000, "QISHUI_AI_EXPORT_CLOSE_UNVERIFIED");
}

/** Resume a finished editor project and use the export card's actual release action. */
export async function openQishuiProjectReleaseLink(page: Page, expectedTitle: string | undefined, guard: Guard,
  beforeRequest: (title: string) => Promise<void>) {
  const menuTimeout = 30_000;
  const rows = editorReplies(page).filter({ visible: true });
  const exportedCards = rows.locator('[class*="projectExportCard-"]').filter({ visible: true });
  const cards = expectedTitle ? exportedCards.and(page.getByLabel(expectedTitle, { exact: true })) : exportedCards;
  const more = cards.locator('button[aria-label="更多操作"], button[aria-label="更多"]').filter({ visible: true });
  const issue = page.getByText(/^(?:发行歌曲|发行全曲)$/u).filter({ visible: true });
  const menuUnavailable = "QISHUI_EDITOR_ISSUE_MENU_UNAVAILABLE";
  await traceBrowserOperation("wait", "editor-find-exported-work", "current-export-card", editorTimeout, async () => {
    const result = qishuiEditorExportResult(page);
    if (await result.count() === 1) await closeQishuiEditorExportResult(result, guard);
    let stable = 0;
    await waitUntil(guard, async () => {
      const count = await cards.count();
      if (count > 1) throw Error("QISHUI_EXPORT_CARD_AMBIGUOUS");
      const ready = count === 1 && await more.count() === 1;
      stable = ready ? stable + 1 : 0;
      return stable >= 2;
    }, editorTimeout, "QISHUI_EDITOR_ISSUE_CARD_UNAVAILABLE");
  });
  guard();
  const title = expectedTitle ?? (await cards.getAttribute("aria-label", { timeout: menuTimeout }))?.trim();
  if (!title) throw Error("QISHUI_RELEASE_SONG_MISMATCH");
  if (await issue.count()) throw Error("QISHUI_AI_RELEASE_ENTRY_UNAVAILABLE");
  await traceBrowserOperation("click", "editor-export-card-more", "current-export-card-menu", menuTimeout, async () => {
    // The real card has aria-disabled on the preview, while the menu button is interactive.
    await more.scrollIntoViewIfNeeded({ timeout: menuTimeout });
    const clickable = await more.evaluate(node => {
      const button = node as HTMLButtonElement;
      const rect = button.getBoundingClientRect();
      return !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
        button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }, undefined, { timeout: menuTimeout });
    if (!clickable) throw Error(menuUnavailable);
    guard();
    await more.click({ force: true, timeout: menuTimeout });
  });
  await traceBrowserOperation("wait", "editor-await-issue-menu", "issue-song-menu-item", menuTimeout,
    () => waitUntil(guard, async () => await issue.count() === 1 && await issue.isEnabled(),
      menuTimeout, "QISHUI_AI_RELEASE_ENTRY_UNAVAILABLE"));
  const beforeIssue = await qishuiEditorReplyIds(page);
  await beforeRequest(title);
  guard();
  await traceBrowserOperation("click", "editor-request-release-link", "issue-song-menu-item", menuTimeout,
    () => issue.click({ timeout: menuTimeout }));

  let ready: { id: string; url: string; href: string } | undefined;
  await traceBrowserOperation("wait", "editor-await-release-reply", "new-ai-release-link", editorTimeout,
    () => waitUntil(guard, async () => {
      const replies = await rows.evaluateAll(nodes => nodes.map(node => {
        const text = (node as HTMLElement).innerText;
        const busy = node.matches('[aria-busy="true"]') || !!node.querySelector('[aria-busy="true"]') ||
          /正在思考/u.test(text);
        const feedback = !!node.querySelector('[aria-label="点赞回复"]');
        const agentReply = !!node.querySelector('[class*="markdownContent-"]');
        return { id: node.getAttribute("data-agent-message-id"),
          done: !busy && (feedback || !agentReply && /已完成思考/u.test(text)),
        links: [...node.querySelectorAll<HTMLAnchorElement>("a[href]")]
          .filter(link => link.getClientRects().length > 0)
          .map(link => ({ url: link.href, href: link.getAttribute("href")! })) };
      }));
      const reply = replies.findLast(item => item.id && !beforeIssue.has(item.id));
      const links = (reply?.done ? reply.links : []).filter(link => {
        if (!QishuiAiPublishUrlSchema.safeParse(link.url).success) return false;
        const url = new URL(link.url);
        return /complete-publish-astra\/?$/u.test(url.pathname) ? !!url.searchParams.get("issuedId")?.trim() : !!url.search;
      });
      if (new Set(links.map(link => link.url)).size > 1) throw Error("QISHUI_AI_RELEASE_LINK_AMBIGUOUS");
      if (!reply?.id || !links[0]) { ready = undefined; return false; }
      const stable = ready?.id === reply.id && ready.url === links[0].url;
      ready = { id: reply.id, ...links[0] };
      return stable;
    }, editorTimeout, "QISHUI_AI_RELEASE_LINK_UNVERIFIED"));
  if (!ready) throw Error("QISHUI_AI_RELEASE_LINK_UNVERIFIED");
  const reply = rows.and(page.locator(`[data-agent-message-id=${cssAttribute(ready.id)}]`));
  const link = reply.locator(`a[href=${cssAttribute(ready.href)}]`).filter({ visible: true }).first();
  return { link, url: ready.url, title };
}

/** Return the browser navigation address verbatim after the export is ready. */
export async function readQishuiEditorProjectUrl(page: Page, guard: Guard) {
  const timeout = 20_000;
  const unavailable = "QISHUI_PROJECT_URL_UNVERIFIED";
  return traceBrowserOperation("wait", "editor-read-project-url", "browser-project-navigation-url", timeout, async () => {
    let projectUrl = "";
    await waitUntil(guard, async () => {
      const parsed = QishuiProjectUrlSchema.safeParse(page.url());
      if (!parsed.success) return false;
      projectUrl = parsed.data;
      return true;
    }, timeout, unavailable);
    return projectUrl;
  });
}

/** Export one identified agent song. The caller must persist `file` before deleting its temporary path. */
export async function exportQishuiAiSong(page: Page, candidate: QishuiAiSongCandidate,
  settings: QishuiAiSongExportSettings, guard: Guard): Promise<QishuiAiSongExport> {
  if (!settings.title.trim()) throw Error("QISHUI_AI_EXPORT_TITLE_REQUIRED");
  const fromDetail = settings.destination === "download" &&
    await openQishuiAiSongDetail(page, candidate, guard);
  let lyrics = "";
  if (settings.destination === "download") {
    lyrics = fromDetail ? await readCurrentSongDetailLyrics(page, candidate, guard)
      : await readQishuiAiSongLyrics(page, candidate);
  }
  await openQishuiAiSongEditor(page, candidate, guard, fromDetail);
  await splitQishuiAiSongTwoTracks(page, guard);
  const open = await waitForQishuiEditorPublishButton(page, guard, "QISHUI_AI_EXPORT_ENTRY_UNAVAILABLE");
  guard();
  await traceBrowserOperation("click", "export-opening-dialog", "export-button", 30_000,
    () => open.click({ timeout: 30_000 }));
  const exportDialog = await findQishuiExportDialog(page, guard);
  await configureQishuiExportDialog(exportDialog, settings, "ai", guard);
  const beforeExport = await qishuiEditorReplyIds(page);
  guard();
  const submittedAt = Date.now();
  await exportDialog.confirmExport.click({ timeout: exportFormTimeout });
  const { dialog: resultDialog } = await waitForQishuiEditorExportReady(page, settings.title, guard,
    { submittedAt, beforeExport });
  if (settings.destination === "qishui") {
    return { projectUrl: await readQishuiEditorProjectUrl(page, guard) };
  }
  const temporary = await saveQishuiEditorExportDownload(page, settings.title, guard);
  try {
    if (await resultDialog.count()) await closeQishuiEditorExportResult(resultDialog, guard);
    const collapse = page.getByRole("button", { name: "收起面板", exact: true }).filter({ visible: true });
    if (await collapse.count() === 1) {
      guard();
      await traceBrowserOperation("click", "ai-close-exported-song-workspace", "song-workspace-collapse", editorTimeout,
        () => collapse.click({ timeout: editorTimeout }));
    }
    return { file: temporary, lyrics };
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
