import { setTimeout as delay } from "node:timers/promises";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import type { Download, Locator, Page } from "playwright-core";
import type { QishuiAiSongInput, QishuiStudioInput } from "../shared/qishui";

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
const lyricsCards = "[class*='lyricsCard-']";
const generationTimeout = 20 * 60_000;
const editorTimeout = 5 * 60_000;
const splitTimeout = 10 * 60_000;

async function waitUntil(guard: Guard, check: () => Promise<boolean>, timeout: number, error: string) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    guard();
    if (await check()) return;
    await delay(400);
  }
  throw Error(error);
}

async function readMessages(page: Page): Promise<Message[]> {
  return page.locator(messageRows).evaluateAll(nodes => nodes.map(node => {
    const cards = [...node.querySelectorAll("[class*='songCard-']")];
    return {
      id: node.getAttribute("data-agent-message-id") ?? "",
      lyrics: !!node.querySelector("[class*='lyricsCard-']"),
      completed: cards.filter(card => card.className.includes("songCompletedCard-"))
        .map(card => ({ title: (card.getAttribute("aria-label") ?? "").trim() })),
      pending: cards.filter(card => !card.className.includes("songCompletedCard-") &&
        !card.className.includes("songFailedCard-")).length,
      failedOrdinals: cards.flatMap((card, index) => card.className.includes("songFailedCard-") ? [index] : []),
    };
  }));
}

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
  const prompt = request.inspiration.trim();
  if (!prompt || prompt.length > 50_000) throw Error("QISHUI_AI_INSPIRATION_INVALID");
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
  const refreshCounts = new Map<string, number>();
  const refreshPending = new Map<string, number>();
  const advancedLyrics = new Set<string>();
  let lyricsMessageId: string | undefined;
  const confirmed = new Set<string>();
  while (Date.now() < deadline) {
    guard();
    const current = (await readMessages(page)).filter(message => message.id && !baseline.has(message.id));
    for (const message of current) {
      if (message.completed.length === 2 && message.pending === 0 && !message.failedOrdinals.length &&
        message.completed.every(card => card.title))
        return [0, 1].map(ordinal => ({ messageId: message.id, ordinal: ordinal as 0 | 1,
          title: message.completed[ordinal]!.title, ...(lyricsMessageId ? { lyricsMessageId } : {}) })) as
          [QishuiAiSongCandidate, QishuiAiSongCandidate];
      if (message.completed.length > 2 || message.completed.length + message.pending > 2)
        throw Error("QISHUI_AI_SONG_PAIR_AMBIGUOUS");
      if (message.failedOrdinals.length) {
        const ordinal = message.failedOrdinals[0]!;
        const key = `${message.id}:${ordinal}`;
        const requestedAt = refreshPending.get(key);
        if (requestedAt) {
          if (Date.now() - requestedAt > 20_000) throw Error("QISHUI_AI_SONG_REFRESH_UNCONFIRMED");
          continue;
        }
        const count = refreshCounts.get(key) ?? 0;
        if (count >= 3) throw Error("QISHUI_AI_SONG_REFRESH_EXHAUSTED");
        const row = page.locator(`[data-agent-message-id="${message.id}"]`);
        const refresh = row.locator(songCards).nth(ordinal).locator('[class*="songFailedButton-"]')
          .filter({ visible: true });
        if (await refresh.count() !== 1) throw Error("QISHUI_AI_SONG_REFRESH_UNAVAILABLE");
        guard();
        await refresh.click();
        refreshCounts.set(key, count + 1);
        refreshPending.set(key, Date.now());
        break;
      }
      for (const key of refreshPending.keys()) {
        if (key.startsWith(`${message.id}:`)) refreshPending.delete(key);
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
    await delay(400);
  }
  throw Error("QISHUI_AI_SONG_PAIR_TIMEOUT");
}

export async function generateQishuiAiSongs(page: Page, input: AiInput, guard: Guard,
  dispatched: () => void | Promise<void>): Promise<[QishuiAiSongCandidate, QishuiAiSongCandidate]> {
  const baseline = await sendQishuiAiSongPrompt(page, input, guard, dispatched);
  return waitForQishuiAiSongPair(page, baseline, guard);
}

/** The message id and ordinal are the identity; titles alone can collide with earlier work. */
export async function locateQishuiAiSongCard(page: Page, candidate: QishuiAiSongCandidate) {
  const exactRow = page.locator(`[data-agent-message-id="${candidate.messageId}"][class*="assistantMessageRow-"]`);
  if (await exactRow.count() !== 1) throw Error("QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE");
  const cards = exactRow.locator('[class*="songCard-"][class*="songCompletedCard-"]:not([class*="projectExportCard-"])');
  if (await cards.count() !== 2) throw Error("QISHUI_AI_CANDIDATE_PAIR_CHANGED");
  const card = cards.nth(candidate.ordinal);
  if ((await card.getAttribute("aria-label"))?.trim() !== candidate.title)
    throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
  return card;
}

/** Returns an empty string when this conversation has no identifiable lyrics card. */
export async function readQishuiAiSongLyrics(page: Page, candidate: QishuiAiSongCandidate): Promise<string> {
  if (!candidate.lyricsMessageId) return "";
  const row = page.locator(`[data-agent-message-id="${candidate.lyricsMessageId}"][class*="assistantMessageRow-"]`);
  if (await row.count() !== 1) return "";
  const editors = row.locator(`${lyricsCards} .ql-editor`);
  if (await editors.count() !== 1) return "";
  return (await editors.innerText()).trim();
}

export async function openQishuiAiSongEditor(page: Page, candidate: QishuiAiSongCandidate, guard: Guard) {
  const card = await locateQishuiAiSongCard(page, candidate);
  const more = await uniqueVisible(page, card.getByRole("button", { name: "更多操作", exact: true }),
    "QISHUI_AI_CANDIDATE_MENU_UNAVAILABLE");
  guard();
  await more.click();
  const editorEntry = await uniqueVisible(page, page.getByRole("menuitem", { name: /编辑器/u }),
    "QISHUI_AI_EDITOR_ENTRY_UNAVAILABLE");
  guard();
  await editorEntry.click();
  const saveOpen = page.getByRole("button", { name: "保存并打开", exact: true }).filter({ visible: true });
  if (await saveOpen.count() === 1) {
    guard();
    await saveOpen.click();
  }
  await waitUntil(guard, async () => {
    if (await page.getByTestId("track-volume-slider").count() !== 1) return false;
    const headers = page.getByTestId("track-header");
    if (!await headers.count()) return true;
    return await headers.getByText(candidate.title, { exact: true }).count() === 1;
  },
    editorTimeout, "QISHUI_AI_EDITOR_LOAD_TIMEOUT");
}

export async function splitQishuiAiSongTwoTracks(page: Page, guard: Guard) {
  const tracks = page.getByTestId("track-volume-slider");
  const originalCount = await tracks.count();
  if (originalCount !== 1) throw Error("QISHUI_AI_SOURCE_TRACK_AMBIGUOUS");
  const canvas = await uniqueVisible(page, page.locator("canvas"), "QISHUI_AI_TRACK_CANVAS_AMBIGUOUS");
  guard();
  await canvas.click({ button: "right" });
  const separation = await uniqueVisible(page, page.getByRole("menuitem", { name: "音轨分离", exact: true }),
    "QISHUI_AI_SPLIT_MENU_UNAVAILABLE");
  await separation.hover();
  const twoTracks = await uniqueVisible(page, page.getByRole("menuitem", { name: /^2轨/u }),
    "QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE");
  guard();
  await twoTracks.click();
  await waitUntil(guard, async () => await tracks.count() >= originalCount + 2,
    splitTimeout, "QISHUI_AI_SPLIT_TIMEOUT");
}

export type QishuiAiSongExportSettings = {
  title: string;
  exportMode: "mixing-mastering" | "ai-mastering";
  masteringStyle: "standard" | "powerful" | "warm";
  destination: "download" | "qishui";
};
export type QishuiAiSongExport = { file: string; releaseUrl?: never; releasePage?: never } |
  { releaseUrl: string; releasePage: Page; file?: never };
const exportModes = { "mixing-mastering": "MixingAIMastering", "ai-mastering": "AIMastering" } as const;
const masteringLabels = { standard: "标准风格", powerful: "强劲风格", warm: "温暖风格" } as const;

/** Export one identified agent song. The caller must persist `file` before deleting its temporary path. */
export async function exportQishuiAiSong(page: Page, candidate: QishuiAiSongCandidate,
  settings: QishuiAiSongExportSettings, guard: Guard): Promise<QishuiAiSongExport> {
  if (!settings.title.trim()) throw Error("QISHUI_AI_EXPORT_TITLE_REQUIRED");
  await openQishuiAiSongEditor(page, candidate, guard);
  await splitQishuiAiSongTwoTracks(page, guard);
  let open = page.locator('button[data-audio-control-bar-button-type="export"]').filter({ visible: true });
  if (await open.count() !== 1) open = page.getByRole("button", { name: "发布", exact: true }).filter({ visible: true });
  await waitUntil(guard, async () => await open.count() === 1 && await open.isEnabled(),
    editorTimeout, "QISHUI_AI_EXPORT_ENTRY_UNAVAILABLE");
  guard();
  await open.click();
  const dialog = page.locator('[role="dialog"][aria-modal="true"][class*="exportModal"]').filter({ visible: true });
  await waitUntil(guard, async () => await dialog.count() === 1, 30_000, "QISHUI_AI_EXPORT_DIALOG_UNAVAILABLE");
  const confirm = dialog.locator('button[aria-label="确认导出"]')
    .or(dialog.getByRole("button", { name: "确认导出", exact: true }))
    .or(dialog.getByRole("button", { name: "导出", exact: true })).filter({ visible: true });
  let confirmReadyChecks = 0;
  await waitUntil(guard, async () => {
    const count = await confirm.count();
    if (count > 1) throw Error("QISHUI_AI_EXPORT_CONFIRM_UNAVAILABLE");
    confirmReadyChecks = count === 1 && await confirm.getAttribute("aria-busy") !== "true"
      ? confirmReadyChecks + 1 : 0;
    return confirmReadyChecks >= 2;
  }, 30_000, "QISHUI_AI_EXPORT_CONFIRM_UNAVAILABLE");
  const name = await uniqueVisible(page, dialog.locator('[class*="songNameSection"] input[type="text"]'),
    "QISHUI_AI_EXPORT_NAME_UNAVAILABLE");
  await name.fill(settings.title);
  const mode = await uniqueVisible(page, dialog.locator(`button[value="${exportModes[settings.exportMode]}"]`),
    "QISHUI_AI_EXPORT_MODE_UNAVAILABLE");
  await mode.click();
  const mastering = await uniqueVisible(page, dialog.getByRole("radio", {
    name: masteringLabels[settings.masteringStyle], exact: true }), "QISHUI_AI_EXPORT_STYLE_UNAVAILABLE");
  await mastering.click();
  if (await confirm.count() !== 1 || !await confirm.isEnabled()) throw Error("QISHUI_AI_EXPORT_CONFIRM_UNAVAILABLE");
  guard();
  await confirm.click();
  const success = page.getByTestId("agent-export-result-card").filter({ visible: true });
  await waitUntil(guard, async () => {
    if (await page.getByText("导出失败", { exact: true }).filter({ visible: true }).count())
      throw Error("QISHUI_AI_EXPORT_FAILED");
    if (await success.count() !== 1) return false;
    const title = await success.locator('[class*="songTitle-"]').textContent();
    if (title?.trim() !== settings.title.trim()) throw Error("QISHUI_AI_EXPORT_RESULT_MISMATCH");
    return true;
  }, 15 * 60_000, "QISHUI_AI_EXPORT_TIMEOUT");
  const resultDialog = page.getByRole("dialog").filter({ has: success }).filter({ visible: true });
  if (await resultDialog.count() !== 1) throw Error("QISHUI_AI_EXPORT_RESULT_DIALOG_UNAVAILABLE");
  if (settings.destination === "qishui") {
    const publish = await uniqueVisible(page, resultDialog.getByRole("button", { name: "发布作品", exact: true }),
      "QISHUI_AI_RELEASE_ENTRY_UNAVAILABLE");
    const popups = new Set<Page>();
    const collect = (popup: Page) => popups.add(popup);
    page.on("popup", collect);
    try {
      guard();
      await publish.click();
      let releasePage: Page | undefined;
      await waitUntil(guard, async () => {
        const matches = [page, ...popups].filter(target => {
          const url = new URL(target.url());
          return url.origin === "https://music.douyin.com" &&
            /^\/console\/complete-publish(?:-astra)?\/?$/u.test(url.pathname);
        });
        if (matches.length > 1) throw Error("QISHUI_AI_RELEASE_LINK_AMBIGUOUS");
        releasePage = matches[0];
        return !!releasePage;
      }, 60_000, "QISHUI_AI_RELEASE_LINK_UNVERIFIED");
      await waitUntil(guard, async () => {
        const inputs = releasePage!.locator('[data-step-panel="songs"] [data-song] [data-field^="songs."][data-field$=".title"] input')
          .or(releasePage!.getByRole("textbox", { name: "歌曲标题*", exact: true }));
        const values = await inputs.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).value.trim()));
        if (values.length > 1) throw Error("QISHUI_AI_RELEASE_TITLE_AMBIGUOUS");
        if (values.length === 1 && values[0] && values[0] !== settings.title.trim())
          throw Error("QISHUI_AI_RELEASE_TITLE_MISMATCH");
        return values.length === 1 && values[0] === settings.title.trim();
      }, 10 * 60_000, "QISHUI_AI_RELEASE_TITLE_UNVERIFIED");
      return { releaseUrl: releasePage!.url(), releasePage: releasePage! };
    } finally {
      page.off("popup", collect);
    }
  }
  const download = await uniqueVisible(page, resultDialog.getByRole("button", { name: "下载作品", exact: true }),
    "QISHUI_AI_EXPORT_DOWNLOAD_UNAVAILABLE");
  guard();
  const transfer: Download = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), download.click()])
    .then(([download]) => download);
  const extension = path.extname(transfer.suggestedFilename()).toLowerCase();
  const temporary = path.join(os.tmpdir(), `rainfall-qishui-ai-${randomUUID()}${extension || ".mp3"}`);
  try {
    await transfer.saveAs(temporary);
    const stat = await fs.stat(temporary);
    if (stat.size <= 0) throw Error("QISHUI_AI_EXPORT_EMPTY_DOWNLOAD");
    const close = resultDialog.getByRole("button", { name: "关闭导出弹窗", exact: true }).filter({ visible: true });
    if (await close.count() !== 1) throw Error("QISHUI_AI_EXPORT_CLOSE_UNVERIFIED");
    guard();
    await close.click();
    await waitUntil(guard, async () => await resultDialog.count() === 0, 30_000,
      "QISHUI_AI_EXPORT_CLOSE_UNVERIFIED");
    return { file: temporary };
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
