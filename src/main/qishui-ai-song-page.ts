import { setTimeout as delay } from "node:timers/promises";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomInt, randomUUID } from "node:crypto";
import type { Download, ElementHandle, Frame, Locator, Page, Request, Response } from "playwright-core";
import type { QishuiAiSongInput, QishuiStudioInput } from "../shared/qishui";
import { QishuiAiConversationUrlSchema, QishuiAiPublishUrlSchema, QishuiProjectUrlSchema, qishuiExportResultTimeoutMs, qishuiProjectIdFromUrl,
  qishuiAiVideoModels, qishuiModels, qishuiOrigin } from "../shared/qishui";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";
import { clickQishuiSongDetailAction, qishuiActionPointHits, qishuiFullSongReleaseName, qishuiSongDetailEditor, verifiedQishuiActionPoint,
  qishuiDetailRetryDelayMs, retryQishuiDetailAction, waitForQishuiReleaseAction } from "./qishui-song-detail-action";
import { waitForQishuiLoginRecovery } from "./qishui-session";
import { navigatePlatformPage } from "./browser-navigation";
import { qishuiGenerationFailureNotices } from "./qishui-generation-notices";
import { configureQishuiExportDialog, findQishuiExportDialog,
  qishuiExportDialogTimeout as exportFormTimeout } from "./qishui-editor-export-dialog";

export type QishuiAiSongCandidate = { messageId: string; ordinal: 0 | 1; title: string; duration?: string; lyricsMessageId?: string };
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
  aliases: string[];
  text: string;
  parameters: boolean;
  replyBusy: boolean;
  hasDraftLyrics: boolean;
  lyrics: boolean;
  completed: { title: string; duration?: string }[];
  pending: number;
  failedOrdinals: number[];
};

const messageRows = "[data-agent-message-id][class*='assistantMessageRow-']";
const songCards = "[class*='songCard-']:not([class*='projectExportCard-'])";
const songCardTitle = "[class*='assetTitle-']";
const lyricsCards = "[class*='lyricsCard-']";
const aiReplyStreaming = '[aria-busy="true"], [data-streaming="true"], [data-testid="agent-reply-loading"], .semi-spin-spinning';
const aiReplyStableMs = 1_200;
const generationTimeout = 10 * 60_000;
const aiPromptReceiptTimeout = 25_000;
const songRetryControlTimeout = 10_000;
const editorTimeout = 5 * 60_000;
const editorControlTimeout = 30_000;
const songDetailTimeout = 60_000;
const splitTimeout = 10 * 60_000;
const splitReadyStableMs = 1_200;
const splitRetryLimit = 3;
const splitRetryResponseMs = 10_000;
export const qishuiCandidateEditorLoadTimeout = 90_000;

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
  return replies.evaluateAll((nodes, { songSelector, titleSelector, lyricsSelector, streaming }) => nodes.map(node => {
    const cards = [...node.querySelectorAll(songSelector)];
    const durationLabel = (card: Element) => card.querySelector('[class*="duration-" i], [data-testid="song-duration"]')?.textContent?.trim();
    const lyricContent = `${lyricsSelector} .ql-editor, ${lyricsSelector} [class*="lyricsBody-"], .ql-editor[aria-label="编辑歌词"]`;
    const hasWords = (element: Element) => Boolean(element.textContent?.replace(/\[[^\]]*\]/gu, "").trim());
    const isFailed = (card: Element) => card.classList.toString().includes("songFailedCard-");
    const isReady = (card: Element) => {
      if (isFailed(card) || !card.classList.toString().includes("songCompletedCard-") || card.getAttribute("aria-busy") === "true") return false;
      const duration = card.getAttribute("data-duration");
      return !(duration?.trim() && Number(duration) === 0) && !/^(?:0+:)?0+:0+$/u.test(durationLabel(card) ?? "");
    };
    return {
      id: node.getAttribute("data-agent-message-id") ?? "",
      aliases: (node.getAttribute("data-agent-message-ids") ?? "").split(",").map(id => id.trim()).filter(Boolean),
      text: [...node.querySelectorAll('[class*="textContent-"] [class*="markdownContent-"]')]
        .filter(block => !block.closest('[class*="reasoning"], [class*="lyricsCard-"], [class*="songCard-"]'))
        .map(block => block.textContent?.trim() ?? "").join("\n"),
      parameters: [...node.querySelectorAll("div,span,p,h2,h3,h4,strong")].some(block => block.textContent?.trim() === "歌曲参数"),
      replyBusy: node.matches(streaming) || [...node.querySelectorAll(streaming)].some(element =>
        !element.closest(songSelector) && element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) ||
        [...node.querySelectorAll('[class*="reasoningToggleText-"]')].some(element =>
          /^(?:正在思考|思考中|正在回复|正在生成回复)/u.test(element.textContent?.trim() ?? "") &&
          element.checkVisibility({ visibilityProperty: true, opacityProperty: true })),
      hasDraftLyrics: [...node.querySelectorAll(`${lyricContent}, [class*="lyrics" i]`)].some(block =>
        block.matches(lyricContent) ? hasWords(block) : /\[(?:verse|chorus|主歌|副歌)[^\]]*\]\s*[^\s[]/iu.test(block.textContent ?? "")),
      lyrics: [...node.querySelectorAll(`${lyricsSelector} .ql-editor, ${lyricsSelector} [class*="lyricsBody-"]`)].some(hasWords),
      completed: cards.filter(isReady)
        .map(card => ({ title: (card.querySelectorAll(titleSelector).length === 1 ? card.querySelector(titleSelector)?.textContent?.trim() : "") ||
          card.getAttribute("aria-label")?.trim() || "", duration: durationLabel(card) })),
      pending: cards.filter(card => !isReady(card) && !isFailed(card)).length,
      failedOrdinals: cards.flatMap((card, index) => isFailed(card) ? [index] : []),
    };
  }), { songSelector: songCards, titleSelector: songCardTitle, lyricsSelector: lyricsCards, streaming: aiReplyStreaming });
}

const readMessages = (page: Page) => readSongReplies(editorReplies(page));
const replyKeys = ({ id, aliases }: Message) => [id, ...aliases];
const aiStudioRoute = (url: URL) => url.origin === qishuiOrigin && !url.username && !url.password &&
  (/^\/studio(?:\/agent)?\/?$/u.test(url.pathname) || QishuiAiConversationUrlSchema.safeParse(url.href).success);
const aiSongLoginExpired = "QISHUI_AI_CONVERSATION_LOGIN_EXPIRED";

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

const modelWaitMs = 5_000;
const modelControlError = "QISHUI_AI_MODEL_CONTROL_UNAVAILABLE";
const modelPanelError = "QISHUI_AI_MODEL_PANEL_UNAVAILABLE";
const modelAutoError = "QISHUI_AI_MODEL_AUTO_CONTROL_UNAVAILABLE";
const modelCategoryError = "QISHUI_AI_MODEL_CATEGORY_UNAVAILABLE";
const modelChoiceError = "QISHUI_AI_MODEL_UNAVAILABLE";
const modelStateError = "QISHUI_AI_MODEL_SELECTION_UNVERIFIED";
const recoverableModelErrors = new Set([modelControlError, modelPanelError, modelAutoError,
  modelCategoryError, modelChoiceError, modelStateError]);

async function clickModelControl(control: Locator, guard: Guard, code: string) {
  await waitUntil(guard, async () => await control.count() === 1 && await control.isEnabled(), modelWaitMs, code);
  guard();
  await control.click({ timeout: modelWaitMs }).catch(error => {
    guard();
    if (error instanceof Error && error.name === "TimeoutError") throw Error(code, { cause: error });
    throw error;
  });
}

async function openAiModelPanel(page: Page, trigger: Locator, guard: Guard) {
  await waitUntil(guard, async () => await trigger.count() === 1, modelWaitMs, modelControlError);
  const heading = page.getByText("模型选择", { exact: true });
  const findPanel = async () => {
    const controlledId = await trigger.evaluate(button => button.closest("[aria-controls]")?.getAttribute("aria-controls"),
      undefined, { timeout: modelWaitMs });
    if (controlledId && /^[\w:.-]+$/u.test(controlledId)) {
      const controlled = page.locator(`[id="${controlledId}"]`).filter({ has: heading, visible: true });
      if (await controlled.count() === 1) return controlled;
    }
    const dialog = page.getByRole("dialog").filter({ has: heading, visible: true });
    if (await dialog.count() === 1) return dialog;
    const popup = heading.filter({ visible: true }).locator(
      'xpath=ancestor::*[not(self::body or self::html) and .//*[@role="switch" or @aria-checked or self::input[@type="checkbox"]]][1]',
    ).filter({ visible: true });
    if (await popup.count() === 1) return popup;
  };
  let panel = await findPanel();
  if (panel) return panel;
  const expanded = await trigger.evaluate(button =>
    button.getAttribute("aria-expanded") === "true" || button.closest("[aria-controls]")?.getAttribute("aria-expanded") === "true",
  undefined, { timeout: modelWaitMs });
  if (!expanded) await clickModelControl(trigger, guard, modelControlError);
  await waitUntil(guard, async () => Boolean(panel = await findPanel()), modelWaitMs, modelPanelError);
  return panel!;
}

// In the compact composer music is a read-only summary. Only the video row opens a menu.
async function fixedMusicActions(panel: Locator) {
  const actions = panel.locator('[data-model-actions="true"]:visible');
  if (await actions.count() !== 1) return;
  if (await actions.locator('[role="switch"], [aria-checked], input[type="checkbox"], [role="tab"]').count()) return;
  const music = actions.locator(":scope > div:visible").filter({ has: panel.page().getByText("音乐", { exact: true }) });
  if (await music.count() !== 1) return;
  const labels = await music.locator(":scope > span:visible").allTextContents();
  const values = labels.map(text => text.trim()).filter(Boolean);
  if (values.length === 2 && values[0] === "音乐" && values[1] === "自动") return actions;
}

async function selectVideoMenuModel(page: Page, actions: Locator, name: string, guard: Guard) {
  const video = actions.locator('button[aria-haspopup="menu"]:visible')
    .filter({ has: page.getByText("视频", { exact: true }) });
  if (await video.count() !== 1) throw Error(modelCategoryError);
  const matches = async () => await video.getByText(name, { exact: true }).filter({ visible: true }).count() === 1;
  if (await matches()) return;
  if (await video.getAttribute("aria-expanded") !== "true") await clickModelControl(video, guard, modelCategoryError);
  const menu = page.getByRole("menu").filter({ visible: true });
  await waitUntil(guard, async () => await menu.count() === 1, modelWaitMs, modelCategoryError);
  await clickModelControl(menu.getByText(name, { exact: true }).filter({ visible: true }), guard, modelChoiceError);
  await waitUntil(guard, async () => !await menu.count() && await matches(), modelWaitMs, modelStateError);
}

async function setAiModelAuto(page: Page, trigger: Locator, guard: Guard, enabled: boolean, panel: Locator) {
  const auto = async (panel: Locator) => {
    const named = panel.getByRole("switch", { name: "自动", exact: true })
      .or(panel.getByRole("checkbox", { name: "自动", exact: true })).filter({ visible: true });
    if (await named.count()) return named;
    const switches = panel.getByRole("switch").filter({ visible: true });
    if (await switches.count()) return switches;
    return panel.getByText("自动", { exact: true }).locator("..").locator('button[aria-checked], input[type="checkbox"]')
      .filter({ visible: true });
  };
  const read = async () => {
    const control = await auto(panel);
    if (await control.count() !== 1) return;
    return control.evaluate(node => node instanceof HTMLInputElement ? node.checked :
      node.getAttribute("aria-checked") === "true" ? true : node.getAttribute("aria-checked") === "false" ? false : undefined,
    undefined, { timeout: modelWaitMs });
  };
  let state: boolean | undefined;
  await waitUntil(guard, async () => (state = await read()) !== undefined, modelWaitMs, modelAutoError);
  if (state !== enabled) {
    await clickModelControl(await auto(panel), guard, modelAutoError);
    await waitUntil(guard, async () => {
      if (!await panel.count()) panel = await openAiModelPanel(page, trigger, guard);
      return await read() === enabled;
    }, modelWaitMs, modelAutoError);
  }
  return panel;
}

const selectedModelState = '[aria-selected="true"], [aria-checked="true"], [aria-pressed="true"], ' +
  '[data-selected="true"], [data-state="checked"], [data-state="selected"]';

async function isSelectedAiModel(option: Locator) {
  if (await option.count() !== 1) return false;
  return option.evaluate((label, { selected, knownNames }) => {
    const row = label.closest('button, [role="option"], [role="radio"], [role="menuitemradio"], ' +
      '[class*="modelItem-"], [class*="modelOption-"]');
    const marker = '[aria-label="tick"], [aria-label="check"], [data-testid="selected-model-check"], [class*="selectedIcon-"], [class*="checkIcon-"]';
    const selectedRow = (row: Element) => row.matches(selected) ||
      Array.from(row.classList).some(name => /^(?:selected|is-selected|modelItemSelected|modelOptionSelected)(?:-|$)/u.test(name)) ||
      Array.from(row.querySelectorAll(marker)).some(icon => icon.checkVisibility());
    if (label.matches(selected)) return true;
    if (row) return selectedRow(row);
    // Custom rows may omit ARIA roles. Never read a neighboring option's checkmark.
    for (let parent = label.parentElement, depth = 0; parent && depth < 3; parent = parent.parentElement, depth++) {
      const otherOption = Array.from(parent.querySelectorAll("span,div,p")).some(node =>
        !node.contains(label) && knownNames.includes(node.textContent?.trim() ?? ""));
      if (otherOption) break;
      if (selectedRow(parent)) return true;
    }
    return false;
  }, { selected: selectedModelState, knownNames: [...qishuiModels, ...qishuiAiVideoModels, "Seedance 2.5"] }, { timeout: modelWaitMs });
}

export async function selectQishuiAiSongModel(page: Page, request: QishuiAiSongRequest, check: Guard) {
  const guard = () => {
    check();
    if (page.isClosed() || !aiStudioRoute(new URL(page.url()))) throw Error("QISHUI_AI_STUDIO_PAGE_UNAVAILABLE");
  };
  guard();
  const toolbar = page.locator('[data-composer-left-actions="true"]').filter({ visible: true });
  const scope = await toolbar.count() ? toolbar : page;
  const trigger = scope.getByRole("button", { name: /^(?:选择模型|模型选择)$/u }).filter({ visible: true });
  // Older composer layouts have no model controls and use the site's default.
  if (request.modelCategory === "auto" && scope === page && !await trigger.count()) return "auto";
  const closePanel = async (panel: Locator) => {
    if (!await panel.count()) return;
    await clickModelControl(trigger, guard, modelControlError);
    await waitUntil(guard, async () => !await panel.count(), modelWaitMs, modelPanelError);
  };

  const modelName = request.model === "modelName-aATc2D" ? "Seedance 2.5" : request.model?.trim();
  if (request.modelCategory !== "auto" && !modelName) throw Error("QISHUI_AI_MODEL_REQUIRED");
  const finishFallback = async (panel: Locator, target: string) => {
    await closePanel(panel);
    await recordBrowserStep("wait", "ok", "ai-model-fallback-to-auto", { target });
    return "fallback" as const;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const opened = await openAiModelPanel(page, trigger, guard);
      const actions = await fixedMusicActions(opened);
      if (actions) {
        if (request.modelCategory === "music") return await finishFallback(opened, "music-auto-summary");
        if (request.modelCategory === "video" && modelName) {
          await selectVideoMenuModel(page, actions, modelName, guard);
          await closePanel(opened);
          return "selected";
        }
        await closePanel(opened);
        return "auto";
      }
      const panel = await setAiModelAuto(page, trigger, guard, request.modelCategory === "auto", opened);
      if (request.modelCategory !== "auto" && modelName) {
        const categoryName = request.modelCategory === "music" ? "音乐" : "视频";
        const tab = panel.getByRole("tab", { name: categoryName, exact: true }).filter({ visible: true });
        const category = await tab.count() ? tab : panel.getByText(categoryName, { exact: true }).filter({ visible: true });
        if (await category.count() !== 1 || await category.getAttribute("aria-selected") !== "true") {
          await clickModelControl(category, guard, modelCategoryError);
          await waitUntil(guard, async () => await category.count() === 1 &&
            await category.getAttribute("aria-selected") !== "false", modelWaitMs, modelCategoryError);
        }
        const option = panel.getByText(modelName, { exact: true }).filter({ visible: true });
        if (!await isSelectedAiModel(option)) {
          await clickModelControl(option, guard, modelChoiceError);
          await waitUntil(guard, async () => !await panel.count() || await isSelectedAiModel(option), modelWaitMs, modelStateError);
        }
        const reopened = await openAiModelPanel(page, trigger, guard);
        await waitUntil(guard, () => isSelectedAiModel(reopened.getByText(modelName, { exact: true }).filter({ visible: true })),
          modelWaitMs, modelStateError);
        await closePanel(reopened);
        return "selected";
      }
      await closePanel(panel);
      return "auto";
    } catch (error) {
      guard();
      const code = error instanceof Error ? (error.name === "TimeoutError" ? modelStateError : error.message) : "";
      if (!recoverableModelErrors.has(code)) throw error;
      if (attempt === 1 && request.modelCategory !== "music") throw Error(code, { cause: error });
      await recordBrowserStep("wait", "error", "ai-verify-model-selection", { code });
    }
  }
  const panel = await openAiModelPanel(page, trigger, guard);
  if (await fixedMusicActions(panel)) return finishFallback(panel, "music-auto-summary");
  return finishFallback(await setAiModelAuto(page, trigger, guard, true, panel), "model-auto-switch");
}

function aiSongInstrumental(input: AiInput) {
  return "songType" in input && input.songType === "instrumental";
}

const aiComposer = (page: Page) => page.getByTestId("agent-composer-editor");
const composerTextKey = (text: string) => text.replace(/\s+/gu, " ").trim();
const aiConversationId = (url: URL) => url.searchParams.get("session_id") ||
  /^\/studio\/agent\/([^/]+)\/?$/u.exec(url.pathname)?.[1] || null;

async function sendAiComposerText(page: Page, text: string, guard: Guard, dispatched?: Guard | (() => Promise<void>)) {
  const loginError = dispatched ? "QISHUI_STUDIO_LOGIN_REQUIRED" : aiSongLoginExpired;
  await waitForQishuiLoginRecovery(page, guard, loginError);
  const editor = await uniqueVisible(page, aiComposer(page), "QISHUI_AI_COMPOSER_UNAVAILABLE");
  const startingUrl = page.url();
  guard();
  const expected = composerTextKey(text);
  const readDraft = async () => await editor.count() === 1 && composerTextKey(await editor.innerText({ timeout: 1_000 })) === expected;
  await traceBrowserOperation("fill", "ai-fill-composer", "current-ai-composer", 10_000, async () => {
    await editor.fill(text, { timeout: 10_000 });
    await waitUntil(guard, readDraft, 2_000, "QISHUI_AI_DRAFT_UNVERIFIED");
  });
  const send = await uniqueVisible(page, page.getByRole("button", { name: "发送", exact: true }), "QISHUI_AI_SEND_UNAVAILABLE");
  await waitUntil(guard, () => send.isEnabled(), 10_000, "QISHUI_AI_SEND_UNAVAILABLE");
  await waitForQishuiLoginRecovery(page, guard, loginError);
  await traceBrowserOperation("wait", "ai-wait-send-button", "current-send-button", 10_000, async () => {
    try { await send.click({ trial: true, timeout: 10_000 }); }
    catch (error) {
      guard();
      if (error instanceof Error && error.name === "TimeoutError") throw Error("QISHUI_AI_SEND_UNAVAILABLE", { cause: error });
      throw error;
    }
    if (!await readDraft()) throw Error("QISHUI_AI_DRAFT_UNVERIFIED");
  });
  await dispatched?.();
  guard();
  if (page.url() !== startingUrl || !await readDraft()) throw Error("QISHUI_AI_DRAFT_UNVERIFIED");
  await traceBrowserOperation("click", "ai-send-prompt", "current-send-button", 10_000, async () => {
    try { await send.click({ timeout: 10_000 }); }
    catch (error) {
      guard();
      if (error instanceof Error && error.name === "TimeoutError") throw Error("QISHUI_AI_SEND_RECEIPT_UNKNOWN", { cause: error });
      throw error;
    }
  });
}

export async function sendQishuiAiSongPrompt(page: Page, input: AiInput, guard: Guard,
  dispatched: () => void | Promise<void>, onModelFallback?: () => void) {
  const request = aiRequest(input);
  const inspiration = request.inspiration.trim();
  if (!inspiration || inspiration.length > 50_000) throw Error("QISHUI_AI_INSPIRATION_INVALID");
  const instruction = aiSongInstrumental(input) ? "请创作纯音乐，不添加人声或歌词。"
    : "请按下方的主题和风格创作一首带歌词的原创歌曲。已有完整歌词就沿用，没有歌词请先生成完整歌词，再用这版歌词和风格进入歌曲生成。提供的素材可用作创作参考，无需另查榜单或输出分析报告。";
  const prompt = `${instruction}\n\n${inspiration}`.slice(0, 50_000).replace(/[\uD800-\uDBFF]$/u, "");
  await waitForQishuiLoginRecovery(page, guard, "QISHUI_STUDIO_LOGIN_REQUIRED");
  if (!aiStudioRoute(new URL(page.url())))
    throw Error("QISHUI_AI_STUDIO_PAGE_UNAVAILABLE");
  if (await selectQishuiAiSongModel(page, request, guard) === "fallback") onModelFallback?.();
  if (request.materials) await configureQishuiAiSongMaterials(page, request.materials, guard);
  const baseline = new Set((await readMessages(page)).flatMap(replyKeys));
  await sendAiComposerText(page, prompt, guard, dispatched);
  return baseline;
}

const lyricAction = /^(?:生成歌词|开始写词|开始写歌词|写歌词|先写歌词)$/u;
const buildSongAction = /^(?:去\s*)?创作歌曲$/u;
const generateSongAction = /^(?:生成歌曲|开始生成歌曲|确认生成歌曲)$/u;
const replyActionBlockedTimeout = 25_000;
const actionControl = 'button, a[href], [role="button"], [role="link"], [role="menuitem"]';
const aiAction = (scope: Locator, name: RegExp) => scope.getByRole("button", { name })
  .or(scope.locator(actionControl).filter({ hasText: name })).filter({ visible: true });
const aiMessageLocator = (page: Page, id: string) => editorReplies(page)
  .and(page.locator(`[data-agent-message-id=${JSON.stringify(id)}]`));

async function activeAiAction(locator: Locator) {
  return await locator.count() === 1 && await locator.isEnabled() ? locator : undefined;
}

function aiReplyStopButton(page: Page) {
  return page.getByRole("button", { name: /^(?:停止|停止生成(?:回复|歌曲|音乐)?|停止回答|停止回复)$/u }).filter({ visible: true });
}

async function aiReplyInProgress(page: Page, target = editorReplies(page).filter({ visible: true }).last()) {
  if (await aiReplyStopButton(page).count()) return true;
  return target.evaluateAll((nodes, selectors) => nodes.some(node => {
    const reply = node.closest('[data-agent-message-id]');
    return reply?.matches(selectors) || (reply && [...reply.querySelectorAll(selectors)].some(element =>
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true })));
  }), aiReplyStreaming);
}

function aiReplySnapshot(reply: Message) {
  return JSON.stringify([reply.text, reply.parameters, reply.lyrics, reply.hasDraftLyrics, reply.completed,
    reply.pending, reply.failedOrdinals]);
}

async function canClickAiReplyAction(control: Locator, guard: Guard) {
  try {
    await control.click({ trial: true, timeout: 800 });
    guard();
    return true;
  } catch (error) {
    guard();
    if (error instanceof Error && error.name === "TimeoutError") return false;
    throw error;
  }
}

async function parametersMatchReply(workspace: Locator, row: Locator, replyIds: readonly string[]) {
  if (await workspace.count() !== 1 || await row.count() !== 1) return false;
  const sourceId = await workspace.getAttribute("data-agent-message-id", { timeout: 800 });
  if (sourceId) return replyIds.includes(sourceId);
  const normalize = (value: string) => value.replace(/\s+/gu, "").normalize("NFC");
  const values = await workspace.evaluateAll(nodes => [...(nodes[0]?.querySelectorAll('textarea, [contenteditable="true"]') ?? [])]
    .map(node => node instanceof HTMLTextAreaElement ? node.value : node.textContent ?? ""));
  const card = normalize((await row.allTextContents())[0] ?? "");
  const longValues = values.map(normalize).filter(value => value.length >= 30);
  return longValues.length > 0 && longValues.every(value => card.includes(value));
}

// The chat card and the lyrics editor render the same draft with different line wrappers.
// Compare text only, without changing the editor or writing any lyrics to the step log.
async function lyricsPanelMatchesCard(panel: Locator, card: Locator, replyIds: readonly string[]) {
  return card.or(panel).evaluateAll((nodes, { titleSelector, cardSelector, ids }) => {
    if (nodes.length !== 2) return false;
    const source = nodes.find(node => node.matches(cardSelector));
    const target = nodes.find(node => !node.matches(cardSelector));
    if (!source || !target) return false;
    const sourceId = target.getAttribute("data-agent-message-id");
    if (sourceId && !ids.includes(sourceId)) return false;
    const visibleText = (root: Element, selector: string) => [...root.querySelectorAll(selector)]
      .filter(node => !node.closest('[aria-hidden="true"], [inert], [hidden]') && node.checkVisibility({ visibilityProperty: true }))
      .map(node => (node.textContent ?? "").replace(/\s+/gu, "").normalize("NFC"));
    const titles = visibleText(source, titleSelector);
    const panelTitles = visibleText(target, titleSelector);
    if (titles.length > 1 || panelTitles.length > 1) return false;
    if (titles[0] && panelTitles[0] && titles[0] !== panelTitles[0]) return false;
    if (target.querySelector('.ql-editor, [class*="editorSection-"]')) {
      const original = visibleText(source, ".ql-editor");
      const edited = visibleText(target, ".ql-editor");
      return original.length === 1 && edited.length === 1 && !!edited[0] && original[0] === edited[0];
    }
    // Older panels display the title and button without a second editor.
    return !!titles[0] && titles[0] === panelTitles[0];
  }, { titleSelector: `${songCardTitle}, [class*="lyricsTitle-"]`, cardSelector: lyricsCards, ids: replyIds });
}

type AiLyricsEntry = { control: Locator; verifyPanel?: () => Promise<boolean> };

async function openAiLyricsForSong(page: Page, row: Locator, replyIds: readonly string[], guard: Guard,
  stillCurrent: () => Promise<boolean | undefined>, menuOpened?: () => void): Promise<AiLyricsEntry | "waiting" | undefined> {
  const card = row.locator(lyricsCards).filter({ visible: true });
  if (await card.count() > 1) throw Error("QISHUI_AI_LYRICS_AMBIGUOUS");
  if (await card.count() === 0) return;
  const panel = page.locator(':is([data-testid="agent-right-workspace"], aside[class*="rightWorkspace-"]):not([aria-hidden="true"], [inert], [aria-hidden="true"] *, [inert] *)')
    .filter({ visible: true });
  const actions = aiAction(panel, buildSongAction);
  const footer = actions.and(panel.locator('[class*="generateAction-"] button, [class*="footer-"] button[class*="generateButton-"]'));
  if (await actions.count()) {
    const control = await activeAiAction(await footer.count() ? footer : actions);
    const verifyPanel = () => lyricsPanelMatchesCard(panel, card, replyIds);
    if (control && await verifyPanel()) return { control, verifyPanel };
    return "waiting";
  }
  const inline = await activeAiAction(aiAction(row, buildSongAction));
  if (inline) return { control: inline };
  if (await panel.locator('[class*="editorSection-"], [class*="generateAction-"]').filter({ visible: true }).count()) return "waiting";
  if (!menuOpened) return;
  const more = await activeAiAction(aiAction(card, /^更多操作$/u));
  if (!more) return;
  // Take only the entry revealed by this card's menu.
  const entry = page.getByText(buildSongAction).filter({ visible: true }).filter({ hasNot: page.locator(actionControl) });
  if (await entry.count() !== 0) return;
  guard();
  if (!await canClickAiReplyAction(more, guard) || !await stillCurrent()) return;
  try {
    await more.click({ timeout: 5_000 });
  } catch (error) {
    guard();
    if (error instanceof Error && error.name === "TimeoutError") return;
    throw error;
  }
  menuOpened();
  try {
    await waitUntil(guard, async () => await entry.count() === 1, 3_000, "QISHUI_AI_CREATE_FROM_LYRICS_UNAVAILABLE");
    return { control: entry };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "QISHUI_AI_CREATE_FROM_LYRICS_UNAVAILABLE") throw error;
    await page.keyboard.press("Escape");
  }
}

function aiSongStarted(text: string) {
  return /已(?:经)?(?:提交|开始|开到)生成(?!\s*(?:一版|新的)?歌词)|正在(?:为你)?(?:生成|制作)(?:歌曲|这首歌|两首歌|纯音乐)|歌曲生成中/u.test(text) ||
    /(?:^|[。！\n])\s*(?:好的[，,]\s*)?(?:这就|现在就|马上)[^。！？?\n]{0,32}(?:生成|制作)(?:歌曲|这首歌|两首歌)?(?:[。！!\n]|$)/u.test(text);
}
const aiSongNeedsSubmittedConfirmation = /(?:尚未|还没|还未|未能|还没有)(?:开始|提交)?(?:生成|生歌)[^。！？?\n]{0,35}(?:确认|选择|提供)|(?:开始生成前|生成前|提交前)(?:还|仍)?(?:需要|要|请)[^。！？?\n]{0,24}(?:确认|选择|提供)/u;
const aiSongGenerationLimited = /(?:今天|今日|当日|每日|本日).{0,16}(?:生成上限|次数已用完|额度不足)|(?:积分|额度|创作次数)(?:已用尽|已用完|不足)/u;
const unsupportedSongDescription = /描述暂不支持生成|(?:风格|创作)描述[^。！？，,\n]{0,12}不支持生成/u;
const rejectedSongReply = /(?:本次|本轮)(?:的)?(?:歌曲生成失败|生成歌曲失败)|(?:本次|本轮)(?:请求|任务)被拒绝生成/u;
const requestAiLyrics = "请你按刚才的主题和风格先写一版完整的原创歌词，细节由你决定。无需另查榜单或输出报告。写好后请用这版歌词继续制作歌曲。";
function aiSongReply(text: string, instrumental: boolean, lyricsReady: boolean) {
  const invites = /要不要|是否|你(?:想|希望|可以|要)|告诉我|确认|请选择|请提供|缺少|没有歌词|还没歌词|无法|不能|需要|不妨|可(?:以)?直接/u;
  const songQuestion = /歌词|写词|编曲|歌曲|歌名|风格|纯音乐/u.test(text) &&
    /(?:[？?]|(?:合适|可以|可行|行|好)吗[。！]?)\s*$/u.test(text);
  if (!invites.test(text) && !songQuestion) return;
  if (instrumental) return "确认制作纯音乐。请沿用刚才的风格，不添加歌词或人声，继续生成纯音乐。";
  if (!lyricsReady) return requestAiLyrics;
  return "确认沿用现在这版完整歌词和原风格，不改词，请继续生成歌曲。需要确认时请给我歌曲参数和生成按钮。";
}

export async function waitForQishuiAiSongPair(page: Page, baseline: ReadonlySet<string>, check: Guard,
  { instrumental = false, suppliedLyrics = false, onConversation, existingNotices, submission }: {
    instrumental?: boolean; suppliedLyrics?: boolean; onConversation?: (url: string) => void;
    existingNotices?: readonly ElementHandle<Node>[];
    submission?: { startingSession: string | null; onAccepted?: () => void };
  } = {}):
  Promise<[QishuiAiSongCandidate, QishuiAiSongCandidate]> {
  const startedAt = Date.now();
  let deadline = startedAt + generationTimeout;
  let awaitingReceipt = Boolean(submission);
  let sessionId: string | null = null;
  let savedConversation = false;
  const guard = () => {
    check();
    if (page.isClosed()) throw Error("QISHUI_AI_CONVERSATION_PAGE_CLOSED");
    const url = new URL(page.url());
    const current = aiConversationId(url);
    if (!aiStudioRoute(url) || sessionId && sessionId !== current) throw Error("QISHUI_AI_CONVERSATION_CHANGED");
    if (awaitingReceipt) return;
    if (!savedConversation && current && url.searchParams.get("locate_type") !== "music_project" &&
        QishuiAiConversationUrlSchema.safeParse(url.href).success) {
      onConversation?.(url.href);
      savedConversation = true;
    }
    sessionId ??= current;
  };
  const visibleComposer = aiComposer(page).filter({ visible: true });
  let refreshCount = 0;
  let refreshPending: { ids: readonly string[]; ordinal: number; existingReplies: ReadonlySet<string> } | undefined;
  let refreshWaiting: { ids: readonly string[]; ordinal: number; since: number } | undefined;
  const superseded = new Set<string>();
  const hasSongs = (message: Message) => !!(message.completed.length || message.pending || message.failedOrdinals.length);
  const handled = new Set<string>();
  const checkedMenus = new Set<string>();
  let openedBuild: (AiLyricsEntry & { replyId: string }) | undefined;
  let lyricsMessageId: string | undefined;
  let generationButtonReplies: ReadonlySet<string> | undefined;
  let generationAcknowledged = false;
  let textReplies = 0;
  let observedReply: { id: string; snapshot: string; since: number } | undefined;
  let waitingForAction = false;
  let actionBlockedSince: number | undefined;
  const busy = aiReplyStopButton(page);
  const failureNotices = qishuiGenerationFailureNotices(page);
  let oldNotices = existingNotices?.length ? existingNotices : undefined;
  const readNotices = () => failureNotices.evaluateAll((nodes, oldNodes) => nodes.filter(node => !oldNodes?.includes(node))
    .map(node => node.textContent ?? ""), oldNotices);
  const currentReplies = async () => (await readMessages(page)).filter(message => message.id && !baseline.has(message.id) &&
    !message.aliases.some(id => baseline.has(id)));
  while (Date.now() < deadline) {
    await waitForQishuiLoginRecovery(page, check, aiSongLoginExpired);
    guard();
    const current = await currentReplies();
    const latest = current.at(-1);
    const snapshot = latest && aiReplySnapshot(latest);
    const replying = !!latest?.replyBusy || await busy.count() > 0;
    if (replying || !latest || snapshot === undefined) {
      observedReply = undefined;
    } else if (observedReply?.id !== latest.id || observedReply.snapshot !== snapshot) {
      observedReply = { id: latest.id, snapshot, since: Date.now() };
      waitingForAction = false;
      actionBlockedSince = undefined;
    }
    const settled = observedReply && Date.now() - observedReply.since >= aiReplyStableMs;
    const newNotices = await readNotices().catch(error => {
      // A full document navigation discards the old notifications and their handles.
      if (!oldNotices || !(error instanceof Error) ||
          !/execution context was destroyed|cannot find context with specified id|JSHandles can be evaluated only in the context/iu.test(error.message))
        throw error;
      guard();
      oldNotices = undefined;
      return readNotices();
    });
    if (awaitingReceipt) {
      const url = new URL(page.url());
      const observedSession = aiConversationId(url);
      const openedNewConversation = observedSession && observedSession !== submission?.startingSession &&
        url.searchParams.get("locate_type") !== "music_project" && QishuiAiConversationUrlSchema.safeParse(url.href).success;
      const drafts = openedNewConversation ? await visibleComposer.allTextContents() : undefined;
      const composerCleared = drafts?.length === 1 && !composerTextKey(drafts[0] ?? "");
      if (current.length || openedNewConversation && composerCleared) {
        awaitingReceipt = false;
        guard();
        deadline = Date.now() + generationTimeout;
        await recordBrowserStep("wait", "ok", "ai-confirm-send-receipt", {
          target: current.length ? "new-assistant-reply" : "new-conversation-and-cleared-composer", elapsedMs: Date.now() - startedAt });
        submission?.onAccepted?.();
      } else if (!newNotices.length && Date.now() - startedAt >= aiPromptReceiptTimeout) {
        const currentDrafts = drafts ?? await visibleComposer.allTextContents();
        const code = currentDrafts.length === 1 && composerTextKey(currentDrafts[0] ?? "")
          ? "QISHUI_AI_SEND_DRAFT_RETAINED" : "QISHUI_AI_SEND_RECEIPT_UNKNOWN";
        await recordBrowserStep("wait", "error", "ai-confirm-send-receipt", {
          target: "new-conversation-or-reply", timeoutMs: aiPromptReceiptTimeout, elapsedMs: Date.now() - startedAt, code });
        throw Error(code);
      }
    }
    const currentText = !replying ? latest?.text ?? "" : "";
    const rejectedDescription = [currentText, ...newNotices].some(text => unsupportedSongDescription.test(text));
    const rejected = newNotices.length > 0 || rejectedSongReply.test(currentText);
    const quotaReached = aiSongGenerationLimited.test(currentText);
    generationAcknowledged ||= current.some(message => !message.replyBusy && (message !== latest || !replying) && aiSongStarted(message.text));
    const songMayExist = generationAcknowledged || current.some(message => message.completed.length || message.pending);
    const quotaReason = generationButtonReplies || songMayExist || refreshPending
      ? "QISHUI_AI_CONVERSATION_QUOTA_AFTER_SUBMISSION" : "QISHUI_AI_CONVERSATION_QUOTA_REACHED";
    const rejectionReason = songMayExist ? "QISHUI_AI_SONG_REJECTION_AFTER_SUBMISSION" : rejectedDescription
      ? "QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED" : "QISHUI_GENERATION_REJECTED";
    const lyrics = current.findLast(message => message.lyrics);
    if (lyrics && !instrumental) lyricsMessageId = lyrics.id;
    if (refreshPending) {
      const { ids, ordinal, existingReplies } = refreshPending;
      const previousIndex = current.findIndex(message => replyKeys(message).some(id => ids.includes(id)));
      // The site can keep the old failed card and start another batch in a new reply.
      const replacement = current.slice(previousIndex + 1).findLast(message =>
        hasSongs(message) && !replyKeys(message).some(id => existingReplies.has(id)));
      const updated = current[previousIndex];
      if (replacement) ids.forEach(id => superseded.add(id));
      if (replacement || updated && hasSongs(updated) && !updated.failedOrdinals.includes(ordinal)) {
        refreshPending = undefined;
      } else {
        if (quotaReached) throw Error(quotaReason);
        if (rejectedDescription) throw Error(rejectionReason);
        await delay(Math.min(400, Math.max(0, deadline - Date.now())));
        continue;
      }
    }
    const songReply = current.findLast(message => hasSongs(message) && !replyKeys(message).some(id => superseded.has(id)));
    if (songReply) {
      const message = songReply;
      if (!replying && !message.replyBusy && message.completed.length === 2 && message.pending === 0 && !message.failedOrdinals.length &&
        message.completed.every(card => card.title)) {
        guard();
        return [0, 1].map(ordinal => ({ ...aiSongCandidate(message, ordinal as 0 | 1),
          ...(lyricsMessageId ? { lyricsMessageId } : {}) })) as [QishuiAiSongCandidate, QishuiAiSongCandidate];
      }
      if (quotaReached) throw Error(quotaReason);
      if (rejectedDescription) throw Error(rejectionReason);
      if (!replying && !message.replyBusy && message.completed.length + message.pending + message.failedOrdinals.length > 2)
        throw Error("QISHUI_AI_SONG_PAIR_AMBIGUOUS");
      if (!replying && !message.replyBusy && !message.pending && message.failedOrdinals.length) {
        const ordinal = message.failedOrdinals[0]!;
        if (refreshCount >= 3) throw Error("QISHUI_AI_SONG_REFRESH_EXHAUSTED");
        const ids = replyKeys(message);
        const row = aiMessageLocator(page, message.id);
        const refresh = row.locator(songCards).nth(ordinal).and(row.locator("[class*='songFailedCard-']"))
          .locator('[class*="songFailedButton-"]')
          .filter({ visible: true });
        if (await refresh.count() === 1 && await refresh.isEnabled()) {
          guard();
          const clickTimeout = Math.min(songRetryControlTimeout, deadline - Date.now());
          if (clickTimeout <= 0) break;
          refreshCount++;
          refreshPending = { ids, ordinal, existingReplies: new Set(current.flatMap(replyKeys)) };
          refreshWaiting = undefined;
          await traceBrowserOperation("click", "ai-retry-song-generation", "failed-song-retry-button", clickTimeout,
            () => refresh.click({ timeout: clickTimeout }).catch(async error => {
              await waitForQishuiLoginRecovery(page, check, aiSongLoginExpired);
              guard();
              if (error instanceof Error && error.name === "TimeoutError")
                throw Error("QISHUI_AI_SONG_REFRESH_UNCONFIRMED", { cause: error });
              throw error;
            }));
        } else {
          if (refreshWaiting?.ordinal !== ordinal || !ids.some(id => refreshWaiting?.ids.includes(id)))
            refreshWaiting = { ids, ordinal, since: Date.now() };
          if (Date.now() - refreshWaiting.since >= songRetryControlTimeout)
            throw Error("QISHUI_AI_SONG_REFRESH_UNAVAILABLE");
        }
      } else refreshWaiting = undefined;
    } else {
      refreshWaiting = undefined;
      if (quotaReached) throw Error(quotaReason);
      if (rejectedDescription || rejected) throw Error(rejectionReason);
      const awaitingAdditionalConfirmation = generationButtonReplies && latest &&
        ![latest.id, ...latest.aliases].some(id => generationButtonReplies?.has(id)) &&
        aiSongNeedsSubmittedConfirmation.test(latest.text);
      if (!generationAcknowledged && latest && settled && (!generationButtonReplies || awaitingAdditionalConfirmation)) {
        const row = aiMessageLocator(page, latest.id);
        const replyIds = [latest.id, ...latest.aliases];
        const saw = (action: string) => replyIds.some(id => handled.has(`${id}:${action}`));
        const mark = (action: string) => replyIds.forEach(id => handled.add(`${id}:${action}`));
        const stillCurrent = async () => {
          guard();
          const replies = await currentReplies();
          const last = replies.at(-1);
          return last && [last.id, ...last.aliases].some(id => replyIds.includes(id)) &&
            !last.replyBusy && aiReplySnapshot(last) === snapshot &&
            !replies.some(reply => hasSongs(reply) || !reply.replyBusy && aiSongStarted(reply.text)) && !await busy.count();
        };
        const lyricsReady = suppliedLyrics || Boolean(lyrics) || current.some(message => message.hasDraftLyrics) ||
          /\[(?:verse|chorus|主歌|副歌)[^\]]*\]\s*[^\s[]/iu.test(latest.text);

        const inlineGenerate = aiAction(row, generateSongAction);
        const workspace = page.getByTestId("agent-right-workspace").filter({ visible: true });
        const parameters = workspace.filter({ has: page.getByText("歌曲参数", { exact: true }) });
        const sideGenerate = aiAction(parameters, generateSongAction);
        const confirmingParameters = latest.parameters || /歌曲参数|确认卡|确认(?:歌曲|生歌|参数)/u.test(latest.text);
        const mayGenerate = !generationButtonReplies && (instrumental ? !latest.lyrics && !latest.hasDraftLyrics : lyricsReady);
        const inline = mayGenerate ? await activeAiAction(inlineGenerate) : undefined;
        let side = mayGenerate && confirmingParameters ? await activeAiAction(sideGenerate) : undefined;
        if (side && !inline) {
          const sourceId = await parameters.getAttribute("data-agent-message-id", { timeout: 800 });
          if ((sourceId && !replyIds.includes(sourceId)) ||
            (await inlineGenerate.count() && !await parametersMatchReply(parameters, row, replyIds))) side = undefined;
        }
        const generate = inline ?? side;
        const lyricButton = !generationButtonReplies && !instrumental && !lyricsReady && !saw("lyrics") ?
          await activeAiAction(aiAction(row, lyricAction)) : undefined;
        const canBuild = !generationButtonReplies && !instrumental && latest.lyrics && !saw("build");
        let build = canBuild && openedBuild?.replyId === latest.id && await openedBuild.control.count() === 1
          ? openedBuild : undefined;
        let waitingForEditor = false;
        if (canBuild && !generate && !build && !await inlineGenerate.count()) {
          const menuOpened = replyIds.some(id => checkedMenus.has(id)) ? undefined : () => replyIds.forEach(id => checkedMenus.add(id));
          const entry = await openAiLyricsForSong(page, row, replyIds, guard, stillCurrent, menuOpened);
          if (entry === "waiting") waitingForEditor = true;
          else if (entry) {
            build = { replyId: latest.id, ...entry };
            openedBuild = build;
          }
        }
        let control = lyricButton ?? generate ?? build?.control;
        if (control && await stillCurrent()) {
          const action = lyricButton ? "lyrics" : generate ? "generate" : "build";
          let target = "current-" + action + "-button";
          let clickable = await canClickAiReplyAction(control, guard);
          // The lyrics workspace footer can cover the center of its own action. Keep the same
          // control and require a real hit, never dispatch to a hidden menu or through a modal.
          const verifyPoint = action === "generate" || action === "build" &&
            await control.and(workspace.locator("button[class*='generateButton-']")).count() === 1;
          let point = !clickable && verifyPoint ? await verifiedQishuiActionPoint(page, control, stillCurrent) : undefined;
          if (!clickable && !point && control === inline && side && await parametersMatchReply(parameters, row, replyIds)) {
            control = side;
            target = "current-parameters-panel-generate-button";
            clickable = await canClickAiReplyAction(control, guard);
            if (!clickable) point = await verifiedQishuiActionPoint(page, control, stillCurrent);
          }
          if ((!clickable && !point) || !await stillCurrent() || (build?.verifyPanel && !await build.verifyPanel()) ||
            (point && !await qishuiActionPointHits(control, point)) ||
            (control === side && await inlineGenerate.count() > 0 && !await parametersMatchReply(parameters, row, replyIds))) {
            waitingForAction = true;
            actionBlockedSince ??= Date.now();
            if (Date.now() - actionBlockedSince >= replyActionBlockedTimeout) {
              await recordBrowserStep("wait", "error", "ai-reply-action-blocked", { target, code: "QISHUI_AI_REPLY_ACTION_UNAVAILABLE" });
              throw Error("QISHUI_AI_REPLY_ACTION_UNAVAILABLE");
            }
            await delay(Math.min(400, Math.max(0, deadline - Date.now())));
            continue;
          }
          waitingForAction = false;
          actionBlockedSince = undefined;
          mark(action);
          openedBuild = undefined;
          if (action === "generate") generationButtonReplies = new Set(current.flatMap(reply => [reply.id, ...reply.aliases]));
          guard();
          const activeControl = control;
          await traceBrowserOperation("click", `ai-conversation-${action}`, point ? `${target}-verified-pointer` : target, 5_000,
            () => (point ? page.mouse.click(point.x, point.y) : activeControl.click({ timeout: 5_000 })).catch(error => {
              guard();
              if (point || error instanceof Error && error.name === "TimeoutError")
                throw Error("QISHUI_AI_REPLY_ACTION_UNCONFIRMED", { cause: error });
              throw error;
            }));
        } else if (!control && !waitingForEditor && !saw("reply") && !saw("build") && !saw("lyrics") &&
            (!mayGenerate || !await inlineGenerate.count() && (!confirmingParameters || !await sideGenerate.count()))) {
          const reply = !instrumental && !lyricsReady && confirmingParameters ? requestAiLyrics :
            aiSongReply(latest.text, instrumental, lyricsReady);
          if (reply && await stillCurrent()) {
            if (textReplies >= 4) throw Error("QISHUI_AI_CONVERSATION_CONFIRMATION_EXHAUSTED");
            mark("reply");
            textReplies++;
            await traceBrowserOperation("click", "ai-respond-in-conversation", "current-ai-composer", 10_000,
              () => sendAiComposerText(page, reply, guard));
          }
        }
        if (waitingForEditor || (!control && confirmingParameters && mayGenerate && (await inlineGenerate.count() || await sideGenerate.count()))) {
          waitingForAction = true;
          actionBlockedSince ??= Date.now();
          if (Date.now() - actionBlockedSince >= replyActionBlockedTimeout) throw Error("QISHUI_AI_REPLY_ACTION_UNAVAILABLE");
        }
      }
    }
    await delay(Math.min(400, Math.max(0, deadline - Date.now())));
  }
  throw Error(waitingForAction ? "QISHUI_AI_REPLY_ACTION_UNAVAILABLE" : "QISHUI_AI_SONG_PAIR_TIMEOUT");
}

export async function generateQishuiAiSongs(page: Page, input: AiInput, guard: Guard,
  dispatched: () => void | Promise<void>, onConversation?: (url: string) => void,
  onModelFallback?: () => void, onAccepted?: () => void): Promise<[QishuiAiSongCandidate, QishuiAiSongCandidate]> {
  const startingSession = aiConversationId(new URL(page.url()));
  const existingNotices = await qishuiGenerationFailureNotices(page).elementHandles();
  try {
    const baseline = await sendQishuiAiSongPrompt(page, input, guard, dispatched, onModelFallback);
    const suppliedLyrics = /(?:【歌词】|^\s*歌词\s*[：:]|^\s*\[(?:verse|chorus|主歌|副歌)[^\]]*\])[\t ]*\r?\n\s*\S/imu
      .test(aiRequest(input).inspiration);
    return await traceBrowserOperation("wait", "ai-wait-song-pair", "current-song-reply", generationTimeout,
      () => waitForQishuiAiSongPair(page, baseline, guard, {
        instrumental: aiSongInstrumental(input), suppliedLyrics, onConversation, existingNotices,
        submission: { startingSession, onAccepted },
      }));
  } finally {
    await Promise.allSettled(existingNotices.map(notice => notice.dispose()));
  }
}

/** Seek the original reply inside the conversation, including history rendered upon scrolling. */
type SavedSongPair = readonly [first: string, second: string];
const songTitleKey = (title: string | undefined) => title?.normalize("NFC").replace(/\s+/gu, " ").trim();
export const sameQishuiAiSongTitle = (left: string | undefined, right: string) => songTitleKey(left) === songTitleKey(right);
const durationKey = (duration: string | undefined) => duration && /^(?:\d+:)?\d+:\d{2}$/u.test(duration)
  ? duration.replace(/^0+(?=\d)/u, "") : undefined;

function aiSongCandidate(reply: Message, ordinal: 0 | 1): QishuiAiSongCandidate {
  const { title, duration } = reply.completed[ordinal];
  const other = reply.completed[1 - ordinal];
  const selectedDuration = durationKey(duration);
  const otherDuration = durationKey(other.duration);
  const distinctDuration = sameQishuiAiSongTitle(other.title, title) && selectedDuration && otherDuration && selectedDuration !== otherDuration;
  return { messageId: reply.id, ordinal, title, ...(distinctDuration ? { duration } : {}) };
}
const matchesSavedSongPair = (reply: Message, titles: SavedSongPair) =>
  reply.completed.length === 2 && !reply.pending && !reply.failedOrdinals.length &&
  titles.every((title, index) => sameQishuiAiSongTitle(reply.completed[index]?.title, title));

function savedAiSongOrdinal(reply: Message, durations: readonly [string, string]): 0 | 1 | undefined {
  const [first, second] = reply.completed.map(card => durationKey(card.duration));
  const [savedFirst, savedSecond] = durations.map(durationKey);
  if (!first || !second || first === second) return;
  if (first === savedFirst && second === savedSecond) return 0;
  if (first === savedSecond && second === savedFirst) return 1;
}

function aiSongHistory(page: Page) {
  const active = page.locator(':not([aria-hidden="true"] *, [inert] *, [data-parked="true"] *, [data-testid="editor-floating-window"] *)');
  const list = page.getByTestId("agent-message-list").and(active).filter({ visible: true });
  const replies = editorReplies(page).and(active).filter({ visible: true });
  return { list, replies, scoped: replies.and(list.locator(messageRows)) };
}

async function scrollAiSongHistory(list: Locator, direction: "bottom" | "history") {
  return list.evaluateAll((nodes, direction) => {
    if (nodes.length !== 1) return false;
    const [messages] = nodes;
    const panel = messages.closest('[class*="chatPanel-"], [data-parked]');
    for (let container: Element | null = messages; container; container = container.parentElement) {
      const scrollable = /^(?:auto|scroll|overlay)$/u.test(getComputedStyle(container).overflowY) &&
        container.clientHeight > 0 && container.scrollHeight > container.clientHeight;
      if (scrollable) {
        const before = container.scrollTop;
        const top = direction === "bottom" ? container.scrollHeight : Math.max(0, before - container.clientHeight * .8);
        container.scrollTo({ top, behavior: "instant" });
        return container.scrollTop !== before;
      }
      if (!panel || container === panel) break;
    }
    return false;
  }, direction);
}

function aiSongHistoryNavigation(list: Locator, guard: Guard) {
  const chat = list.locator('xpath=ancestor-or-self::*[contains(@class,"chatPanel-")][1]');
  const latest = chat.getByRole("button", { name: "回到底部", exact: true }).filter({ visible: true });
  let bottomChecked = false;
  let requestedLatest = false;
  let historyExhausted = false;
  let missingSince: number | undefined;
  return async (originalMissing: boolean) => {
    // In a virtual conversation, the current reply may only mount after the site's own jump.
    if (originalMissing && !requestedLatest && await latest.count() === 1 && await latest.isEnabled()) {
      guard();
      requestedLatest = true;
      try {
        await traceBrowserOperation("click", "ai-return-to-conversation-bottom", "current-chat-latest-reply", 1500,
          () => latest.click({ timeout: 1500 }));
        bottomChecked = true;
        historyExhausted = false;
        missingSince = Date.now();
        return true;
      } catch (error) {
        guard();
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
    }
    if (!bottomChecked) {
      bottomChecked = true;
      if (await scrollAiSongHistory(list, "bottom")) return true;
    }
    if (!originalMissing) {
      missingSince = undefined;
      return false;
    }
    missingSince ??= Date.now();
    if (!historyExhausted && Date.now() - missingSince >= 1200)
      historyExhausted = !await scrollAiSongHistory(list, "history");
    return false;
  };
}

async function locateQishuiAiSongCard(page: Page, candidate: QishuiAiSongCandidate, guard: Guard, pair?: SavedSongPair) {
  const { list, replies, scoped } = aiSongHistory(page);
  const navigate = aiSongHistoryNavigation(list, guard);
  const id = (messageId: string) => page.locator(`[data-agent-message-id=${JSON.stringify(messageId)}]`);
  const missing = "QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE";
  const timeout = 30_000;
  return traceBrowserOperation("wait", "ai-find-generated-song", "original-conversation-song-card", timeout, async () => {
    let failure = missing;
    const deadline = Date.now() + timeout;
    do {
      guard();
      const lists = await list.count();
      if (lists <= 1) {
        const visibleReplies = lists === 1 ? scoped : replies;
        let reply = visibleReplies.and(id(candidate.messageId));
        let count = await reply.count();
        if (count === 0) {
          const aliases = await visibleReplies.evaluateAll((rows, messageId) => rows.flatMap(row => {
            const aliases = row.getAttribute("data-agent-message-ids")?.split(",").map(alias => alias.trim());
            const rowId = row.getAttribute("data-agent-message-id");
            return rowId && aliases?.includes(messageId) ? [rowId] : [];
          }), candidate.messageId);
          count = aliases.length;
          if (count === 1) {
            reply = visibleReplies.and(id(aliases[0]));
            count = await reply.count();
          }
        }
        if (lists === 1 && count === 0 && await navigate(true)) {
          await delay(400);
          continue;
        }
        if (count === 1) {
          const cards = reply.locator(songCards + "[class*='songCompletedCard-']");
          if (await cards.count() === 2) {
            const song = cards.nth(candidate.ordinal);
            if (await song.isVisible()) {
              guard();
              const [current] = await readSongReplies(reply);
              if (!current || current.replyBusy || current.pending || current.completed.length < 2) {
                await delay(400);
                continue;
              }
              if (!replyKeys(current).includes(candidate.messageId) || current.failedOrdinals.length ||
                  !sameQishuiAiSongTitle(current.completed[candidate.ordinal]?.title, candidate.title) ||
                  candidate.duration && durationKey(candidate.duration) !== durationKey(current.completed[candidate.ordinal]?.duration) ||
                  pair && !matchesSavedSongPair(current, pair)) throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
              return song;
            }
          }
          failure = "QISHUI_AI_CANDIDATE_PAIR_CHANGED";
        } else {
          failure = missing;
        }
      }
      await delay(400);
    } while (Date.now() < deadline);
    throw Error(failure);
  });
}

async function readCurrentSongDetailLyrics(page: Page, candidate: QishuiAiSongCandidate, guard: Guard) {
  const body = page.getByTestId("agent-song-workspace-body").filter({ visible: true });
  const preview = body.locator('[class*="detailLyricsSection-"] [class*="lyricsPreview-"]');
  const timeout = 20_000;
  let lyrics = "";
  await traceBrowserOperation("wait", "ai-read-current-song-lyrics", "current-song-detail-lyrics", timeout,
    () => waitUntil(guard, async () => {
      if (!await matchesAiSongDetail(page, candidate) ||
        await preview.count() !== 1) return false;
      lyrics = (await preview.innerText()).trim();
      return !!lyrics;
    }, timeout, "QISHUI_ARCHIVE_LYRICS_REQUIRED"));
  return lyrics;
}

async function matchesAiSongDetail(page: Page, candidate: QishuiAiSongCandidate) {
  const body = page.getByTestId("agent-song-workspace-body").filter({ visible: true });
  const title = body.locator('[class*="songTitle-"]').filter({ visible: true });
  if (await title.count() !== 1 || !sameQishuiAiSongTitle(await title.innerText(), candidate.title)) return false;
  if (!candidate.duration) return true;
  const source = body.locator('[class*="sourceMeta-"]').filter({ visible: true });
  if (await source.count() !== 1) return false;
  const duration = /^\s*((?:\d+:)?\d+:\d{2})(?=\s|·|$)/u.exec(await source.innerText())?.[1];
  return durationKey(duration) === durationKey(candidate.duration);
}

async function verifyAiSongDetail(page: Page, candidate: QishuiAiSongCandidate) {
  if (!await matchesAiSongDetail(page, candidate)) throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
}

function matchesAiSongDetailCover(page: Page, cover: string) {
  return page.getByTestId("agent-song-workspace-body").filter({ visible: true })
    .locator('[class*="summary-"] img').filter({ visible: true })
    .evaluateAll((nodes, expected) => nodes.length === 1 && (nodes[0] as HTMLImageElement).src === expected, cover);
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
  requireEditor = true, pair?: SavedSongPair, timeout = songDetailTimeout) {
  let card = await locateQishuiAiSongCard(page, candidate, guard, pair);
  // Older layouts opened the editor through the card menu and had no detail panel.
  if (await card.locator(songCardTitle).filter({ visible: true }).count() === 0) return false;
  const body = page.getByTestId("agent-song-workspace-body").filter({ visible: true });
  const footer = page.getByTestId("agent-song-workspace-footer").filter({ visible: true });
  const cover = !requireEditor && await card.evaluateAll((nodes, rowSelector) => {
    if (nodes.length !== 1) return;
    const selector = 'img[class*="songCover-"]';
    const selected = nodes[0].querySelector<HTMLImageElement>(selector)?.src;
    const covers = nodes[0].closest(rowSelector)?.querySelectorAll<HTMLImageElement>(selector);
    if (selected && /^https?:/u.test(selected) && covers?.length === 2 && [...covers].every(image => !!image.src) &&
        [...covers].filter(image => image.src === selected).length === 1) return selected;
  }, messageRows);
  const reuseDetail = cover && await matchesAiSongDetail(page, candidate) &&
    await matchesAiSongDetailCover(page, cover);
  if (reuseDetail) {
    await recordBrowserStep("wait", "ok", "ai-reuse-current-song-detail", { target: "verified-song-detail" });
  } else {
    const collapse = page.getByRole("button", { name: "收起面板", exact: true }).filter({ visible: true });
    if (await collapse.count() === 1) {
      guard();
      await traceBrowserOperation("click", "ai-close-previous-song-detail", "song-detail-collapse", timeout,
        () => collapse.click({ timeout }));
      card = await locateQishuiAiSongCard(page, candidate, guard, pair);
    }
    const title = card.locator(songCardTitle).filter({ visible: true });
    if (await title.count() !== 1 || !sameQishuiAiSongTitle(await title.innerText(), candidate.title))
      throw Error("QISHUI_AI_CANDIDATE_TITLE_AMBIGUOUS");
    guard();
    await traceBrowserOperation("click", "ai-open-current-song-detail", "current-song-card-title", timeout,
      () => title.click({ timeout }));
  }
  let stable = 0;
  await traceBrowserOperation("wait", "ai-wait-current-song-detail", "current-song-detail", timeout,
    async () => {
      const detailUnavailable = "QISHUI_AI_SONG_DETAIL_UNAVAILABLE";
      let failure = detailUnavailable;
      try {
        await waitUntil(guard, async () => {
          const available = await body.count() === 1 && await footer.count() === 1;
          const detailMatches = available && await matchesAiSongDetail(page, candidate);
          failure = available ? "QISHUI_AI_SONG_DETAIL_MISMATCH" : detailUnavailable;
          stable = detailMatches ? stable + 1 : 0;
          return stable >= 2;
        }, timeout, detailUnavailable);
      } catch (error) {
        if (error instanceof Error && error.message === detailUnavailable) throw Error(failure, { cause: error });
        throw error;
      }
    });
  return reuseDetail ? cover : true;
}

function resolveAiReleaseCards(replies: Message[], savedOriginal: Message[],
  matches: (candidate: QishuiAiSongCandidate) => boolean, savedPair?: SavedSongPair, savedDurations?: readonly [string, string]) {
  const completed = replies.filter(reply => reply.id && reply.completed.length === 2 && !reply.pending && !reply.failedOrdinals.length);
  if (savedPair && savedOriginal.length) {
    const [reply] = savedOriginal;
    if (savedOriginal.length !== 1 || !completed.includes(reply)) return [];
    const pair = [reply.completed[0].title, reply.completed[1].title] as const;
    if (!pair[0] || !pair[1]) return [];
    let ordinal: 0 | 1;
    if (savedDurations) {
      const identified = savedAiSongOrdinal(reply, savedDurations);
      if (identified === undefined) return [];
      ordinal = identified;
    } else if (matchesSavedSongPair(reply, savedPair)) ordinal = 0;
    else {
      if (sameQishuiAiSongTitle(pair[0], pair[1]) || sameQishuiAiSongTitle(savedPair[0], savedPair[1])) return [];
      // In the verified reply, either unchanged title can identify A even after a rename or reorder.
      if (sameQishuiAiSongTitle(pair[0], savedPair[0]) || sameQishuiAiSongTitle(pair[1], savedPair[1])) ordinal = 0;
      else if (sameQishuiAiSongTitle(pair[1], savedPair[0]) || sameQishuiAiSongTitle(pair[0], savedPair[1])) ordinal = 1;
      else return [];
    }
    return [{ candidate: { ...aiSongCandidate(reply, ordinal), ...(savedDurations ? { duration: savedDurations[0] } : {}) }, pair, byPair: false }];
  }
  if (savedPair && savedPair[0] && savedPair[1]) {
    const sameName = sameQishuiAiSongTitle(savedPair[0], savedPair[1]);
    const pairs = completed.filter(reply => matchesSavedSongPair(reply, savedPair));
    if (!sameName) return pairs.map(reply => ({ candidate: aiSongCandidate(reply, 0), pair: savedPair, byPair: true }));
    if (savedDurations) return pairs.flatMap(reply => {
      const ordinal = savedAiSongOrdinal(reply, savedDurations);
      return ordinal === undefined ? [] : [{ candidate: aiSongCandidate(reply, ordinal), pair: savedPair, byPair: true }];
    });
    // Legacy checkpoints only identify A by order. Require one song batch in the original conversation.
    const songReplies = replies.filter(reply => reply.completed.length || reply.pending || reply.failedOrdinals.length);
    if (pairs.length !== 1 || songReplies.length !== 1) return [];
    const first = aiSongCandidate(pairs[0], 0);
    return first.duration ? [{ candidate: first, pair: savedPair, byPair: true }] : [];
  }
  return completed.flatMap(reply => ([0, 1] as const).flatMap(ordinal => {
    const title = reply.completed[ordinal].title;
    return title && replyKeys(reply).some(messageId => matches({ messageId, ordinal, title }))
      ? [{ candidate: aiSongCandidate(reply, ordinal), pair: undefined, byPair: false }] : [];
  }));
}

export async function openQishuiAiReleaseEntry(page: Page, matches: (candidate: QishuiAiSongCandidate) => boolean,
  guard: Guard, { timeout = editorControlTimeout, detailTimeout = songDetailTimeout, savedPair, savedDurations, onCandidateLocated }:
    { timeout?: number; detailTimeout?: number; savedPair?: SavedSongPair; savedDurations?: readonly [string, string]; onCandidateLocated?: () => void } = {}) {
  let selected: ReturnType<typeof resolveAiReleaseCards>[number] | undefined;
  let alternate: QishuiAiSongCandidate | undefined;
  let stable = 0;
  let otherCompletedReplySeen = false;
  const { list, replies, scoped } = aiSongHistory(page);
  const navigate = aiSongHistoryNavigation(list, guard);
  await traceBrowserOperation("wait", "ai-locate-release-candidate", "saved-conversation-song", timeout, async () => {
    try {
      await waitUntil(guard, async () => {
        const lists = await list.count();
        const current = lists > 1 ? [] : await readSongReplies(lists === 1 ? scoped : replies);
        const original = savedPair ? current.filter(reply => replyKeys(reply).some(messageId =>
          matches({ messageId, ordinal: 0, title: savedPair[0] }))) : [];
        const matching = resolveAiReleaseCards(current, original, matches, savedPair, savedDurations);
        if (lists === 1 && await navigate(!matching.length && !original.length && !current.at(-1)?.pending)) return false;
        if (matching.length !== 1) {
          otherCompletedReplySeen ||= current.some(reply => reply.completed.length === 2 && !reply.pending && !reply.failedOrdinals.length);
          stable = 0;
          selected = undefined;
          return false;
        }
        const [selection] = matching;
        const { candidate } = selection;
        stable = selected?.candidate.messageId === candidate.messageId && selected.candidate.ordinal === candidate.ordinal &&
          selected.candidate.title === candidate.title && selected.candidate.duration === candidate.duration && selected.byPair === selection.byPair &&
          selected.pair?.[0] === selection.pair?.[0] && selected.pair?.[1] === selection.pair?.[1] ? stable + 1 : 1;
        selected = selection;
        const reply = current.find(item => item.id === candidate.messageId);
        alternate = undefined;
        if (reply && savedPair && reply.completed.length === 2 && !reply.pending && !reply.failedOrdinals.length) {
          const sibling = aiSongCandidate(reply, candidate.ordinal === 0 ? 1 : 0);
          if (sameQishuiAiSongTitle(sibling.title, savedPair[1]) &&
              (!sameQishuiAiSongTitle(candidate.title, sibling.title) || candidate.duration && sibling.duration &&
                durationKey(candidate.duration) !== durationKey(sibling.duration)))
            alternate = sibling;
        }
        return stable >= 2;
      }, timeout, "QISHUI_CANDIDATE_UNAVAILABLE");
    } catch (error) {
      if (otherCompletedReplySeen && error instanceof Error && error.message === "QISHUI_CANDIDATE_UNAVAILABLE")
        throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED", { cause: error });
      throw error;
    }
  });
  if (selected?.byPair)
    await recordBrowserStep("wait", "ok", "ai-release-song-pair-reconciled", { target: "saved-conversation-song-pair" });
  onCandidateLocated?.();
  const opened = selected && await openQishuiAiSongDetail(page, selected.candidate, guard, false, selected.pair, detailTimeout);
  if (!selected || !opened)
    throw Error("QISHUI_AI_SONG_DETAIL_UNAVAILABLE");
  const { candidate } = selected;
  if (savedPair && !sameQishuiAiSongTitle(candidate.title, savedPair[0]))
    await recordBrowserStep("wait", "ok", "ai-release-song-title-updated", { target: "original-conversation-song-card" });
  return {
    button: aiAction(page.getByTestId("agent-song-workspace-footer").filter({ visible: true }), qishuiFullSongReleaseName),
    title: candidate.title,
    alternate,
    verifyTarget: async () => {
      await verifyAiSongDetail(page, candidate);
      if (typeof opened === "string" && !await matchesAiSongDetailCover(page, opened))
        throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
    },
  };
}

export async function openQishuiAiSongEditor(page: Page, candidate: QishuiAiSongCandidate, guard: Guard,
  fromDetail = false, actionTimeout = songDetailTimeout, emptyEditorGraceMs = 12_000) {
  const volumes = qishuiEditorTrackVolumes(page);
  const trackIds = () => volumes.evaluateAll(nodes => nodes.flatMap(node => {
    const id = node.closest("[data-track-id]")?.getAttribute("data-track-id");
    return id ? [id] : [];
  }));
  const previousIds = await trackIds();
  if (fromDetail) {
    const verifyTarget = () => verifyAiSongDetail(page, candidate);
    await verifyTarget();
    const footer = page.getByTestId("agent-song-workspace-footer").filter({ visible: true });
    const editor = qishuiSongDetailEditor(footer);
    const unavailable = "QISHUI_AI_DETAIL_EDITOR_UNAVAILABLE";
    await retryQishuiDetailAction(guard, "ai-open-current-song-editor", [unavailable], retry =>
      clickQishuiSongDetailAction(page, editor, guard, retry ? qishuiDetailRetryDelayMs : actionTimeout,
        unavailable, "ai-open-current-song-editor", { verifyTarget, verifiedPointer: true }));
  } else {
    const card = await locateQishuiAiSongCard(page, candidate, guard);
    const more = await uniqueVisible(page, card.getByRole("button", { name: "更多操作", exact: true }),
      "QISHUI_AI_CANDIDATE_MENU_UNAVAILABLE");
    guard();
    await more.click();
    const unavailable = "QISHUI_AI_EDITOR_ENTRY_UNAVAILABLE";
    const editorEntry = page.getByRole("menuitem", { name: /编辑器/u }).filter({ visible: true });
    await retryQishuiDetailAction(guard, "ai-open-editor-menu-item", [unavailable], async retry => {
      const timeout = retry ? qishuiDetailRetryDelayMs : editorControlTimeout;
      await waitUntil(guard, async () => {
        const count = await editorEntry.count();
        if (count > 1) throw Error(unavailable);
        return count === 1;
      }, timeout, unavailable);
      guard();
      try {
        await editorEntry.click({ timeout, noWaitAfter: true });
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") throw Error(unavailable, { cause: error });
        throw error;
      }
    });
  }
  const editorReady = async () => {
    if (await volumes.count() !== 1 && !await hasQishuiSplitResults(page, volumes)) return false;
    if (previousIds.length && (await trackIds()).some(id => previousIds.includes(id))) return false;
    const headers = page.getByTestId("track-header").filter({ visible: true });
    if (!await headers.count()) return true;
    return await headers.getByText(candidate.title, { exact: true }).count() === 1;
  };
  await confirmQishuiEditorSwitch(page, guard, editorReady, qishuiCandidateEditorLoadTimeout,
    "QISHUI_AI_EDITOR_LOAD_TIMEOUT", emptyEditorGraceMs);
}

export function qishuiEmptyEditorHint(page: Page) {
  return page.getByText(/^(?:将|把)音频(?:片段)?\s*[/／或和]\s*文件\s*(?:直接)?拖拽到此处$/u).filter({ visible: true });
}

export async function confirmQishuiEditorSwitch(page: Page, guard: Guard, editorReady: () => Promise<boolean>,
  timeout: number, unavailable: string, emptyEditorGraceMs = 12_000,
  entry?: { opened: () => Promise<boolean>; projectLimitReached: () => Promise<boolean>; timeout: number }) {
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
  let switchSeen = false;
  let entered = false;
  const entryDeadline = performance.now() + (entry?.timeout ?? timeout);
  let emptySince: number | undefined;
  const emptyHint = qishuiEmptyEditorHint(page);
  await observeQishuiTrackRequests(page, "editor-open", () => traceBrowserOperation("wait", "editor-wait-switch", "editor-switch-dialog-or-target-editor", timeout,
    () => waitUntil(guard, async () => {
      if (entry && await entry.projectLimitReached()) throw Error("QISHUI_EDITOR_PROJECT_LIMIT");
      const dialogCount = await dialog.count();
      if (dialogCount > 1) throw Error("QISHUI_EDITOR_SWITCH_CONFIRMATION_AMBIGUOUS");
      const confirmation = dialogCount ? save : legacySave;
      const count = await confirmation.count();
      if (count > 1) throw Error("QISHUI_EDITOR_SWITCH_CONFIRMATION_AMBIGUOUS");
      if (entry && !switchSeen && (dialogCount || count)) {
        switchSeen = true;
        await recordBrowserStep("wait", "ok", "editor-switch-dialog-seen", { target: "editor-switch-confirmation" });
      }
      if (count === 1 && !confirmed && await confirmation.isEnabled()) {
        guard();
        await traceBrowserOperation("click", "editor-save-and-open", "editor-switch-confirmation", timeout,
          async () => {
            const control = await confirmation.elementHandle({ timeout: 2_000 });
            try {
              await clickVerifiedQishuiEditorControl(control, guard, 3_000, "QISHUI_EDITOR_SWITCH_CONFIRMATION_UNAVAILABLE");
            } finally { await control.dispose(); }
          });
        confirmed = true;
      }
      if (dialogCount || count) {
        emptySince = undefined;
        return false;
      }
      const ready = await editorReady();
      const emptyEditorVisible = !ready && await emptyHint.count() === 1;
      if (entry && !entered) {
        entered = ready || await entry.opened();
        if (entered) await recordBrowserStep("wait", "ok", "editor-opened", { target: "editor-workspace" });
        else if (!switchSeen && performance.now() >= entryDeadline) throw Error("QISHUI_EDITOR_OPEN_UNCONFIRMED");
      }
      if (ready) return true;
      if (emptyEditorVisible && (!entry || entered) && !await qishuiEditorTrackVolumes(page).count() &&
          !await aiReplyInProgress(page)) {
        emptySince ??= performance.now();
        if (performance.now() - emptySince >= emptyEditorGraceMs) throw Error("QISHUI_EDITOR_SOURCE_EMPTY");
      } else emptySince = undefined;
      return false;
    }, timeout, unavailable).catch(error => {
      if (entry && !entered && error instanceof Error && error.message === unavailable)
        throw Error("QISHUI_EDITOR_OPEN_UNCONFIRMED", { cause: error });
      throw error;
    })));
}

async function clickVerifiedQishuiEditorControl(control: ElementHandle, guard: Guard, timeout: number, unavailable: string) {
  try {
    await control.click({ trial: true, timeout: Math.min(800, timeout) });
  } catch (error) {
    guard();
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    const clicked = await control.evaluate(element => {
      if (!(element instanceof HTMLElement) || !element.isConnected ||
          !element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !element.getClientRects().length ||
          element.closest(':disabled, [aria-disabled="true"], [aria-busy="true"], [inert], [aria-hidden="true"]')) return false;
      const blockingDialog = [...document.querySelectorAll('dialog:modal, [aria-modal="true"], [role="alertdialog"]')]
        .some(dialog => !dialog.contains(element) && dialog.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
          dialog.getClientRects().length > 0);
      if (blockingDialog) return false;
      element.click();
      return true;
    });
    if (!clicked) throw Error(unavailable);
    await recordBrowserStep("click", "ok", "editor-covered-control-click", { target: unavailable });
    return;
  }
  guard();
  await control.click({ timeout, noWaitAfter: true });
}

async function observeQishuiTrackRequests(page: Page, step: string, work: () => Promise<void>) {
  const evidence = new Set<string>();
  const relevant = (request: Request) => request.resourceType() === "media" ||
    ["fetch", "xhr"].includes(request.resourceType()) && new URL(request.url()).origin === qishuiOrigin;
  const failed = (request: Request) => {
    const code = /^net::(ERR_[A-Z0-9_]+)$/u.exec(request.failure()?.errorText ?? "")?.[1];
    if (code && code !== "ERR_ABORTED" && relevant(request) && evidence.size < 5) evidence.add(`QISHUI_EDITOR_NETWORK_${code}`);
  };
  const response = (reply: Response) => {
    const status = reply.status();
    if ((status === 429 || status >= 500) && relevant(reply.request()) && evidence.size < 5) evidence.add(`QISHUI_EDITOR_HTTP_${status}`);
  };
  page.on("requestfailed", failed);
  page.on("response", response);
  try {
    await work();
  } catch (error) {
    for (const code of evidence) await recordBrowserStep("wait", "error", "editor-network-evidence", { target: step, code });
    throw error;
  } finally {
    page.off("requestfailed", failed);
    page.off("response", response);
  }
}

export function qishuiEditorTrackVolumes(page: Page) {
  return page.getByTestId("track-volume-slider")
    .or(page.locator('div[aria-label="轨道音量"], [role="slider"][aria-label="轨道音量"]')).filter({ visible: true });
}

async function locateQishuiSourceClip(page: Page, trackVolume: Locator): Promise<{ legacy?: true; clip?: Locator; ambiguous?: true } | undefined> {
  if (await trackVolume.count() !== 1) return;
  const trackId = await trackVolume.evaluateAll(nodes => nodes.length === 1
    ? nodes[0].closest("[data-track-id]")?.getAttribute("data-track-id") : undefined);
  const timelines = page.locator('[data-tracks-container], #tracks-direct-container');
  const timeline = timelines.filter({ visible: true });
  const visibleCount = await timeline.count();
  const hasTimeline = visibleCount > 0 || await timelines.count() > 0;
  if (!trackId && !hasTimeline) return { legacy: true };
  if (visibleCount > 1) return { ambiguous: true };
  if (!trackId || hasTimeline && visibleCount === 0) return;
  const editor = visibleCount ? timeline : page;
  const clips = editor.locator(`[data-track-id=${cssAttribute(trackId)}] [data-clip-id]:not([data-offscreen="true"])`)
    .filter({ visible: true });
  if (await clips.count() > 1) return { ambiguous: true };
  const clipId = await clips.evaluateAll(nodes => nodes.length === 1 ? nodes[0].getAttribute("data-clip-id") : undefined);
  if (!clipId) return;
  return { clip: clips.and(page.locator(`[data-clip-id=${cssAttribute(clipId)}]`)) };
}

export async function findQishuiSourceWaveform(page: Page, trackVolume: Locator) {
  const source = await locateQishuiSourceClip(page, trackVolume);
  if (source?.legacy) {
    const canvas = page.locator("canvas").filter({ visible: true });
    return await canvas.count() === 1 ? canvas : undefined;
  }
  const clip = source?.clip;
  if (!clip || await clip.count() !== 1 || await clip.getAttribute("aria-busy") === "true") return;
  const known = clip.locator('canvas[class*="waveformCanvas-"], canvas[data-testid*="waveform" i]').filter({ visible: true });
  if (await known.count()) return known.first();
  const canvas = clip.locator("canvas").filter({ visible: true });
  return await canvas.count() === 1 ? canvas : undefined;
}

const splitPreSubmitErrors = new Set([
  "QISHUI_AI_SOURCE_TRACK_UNAVAILABLE", "QISHUI_AI_TRACK_CANVAS_UNAVAILABLE", "QISHUI_AI_SPLIT_MENU_UNAVAILABLE",
  "QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE", "QISHUI_CLASSIC_SPLIT_EDITOR_UNAVAILABLE",
]);
export function canRecoverQishuiSplitBeforeSubmit(error: unknown) {
  return error instanceof Error && splitPreSubmitErrors.has(error.message);
}

const splitRetryName = /^(?:重试|重试分轨|重试音轨分离)$/u;
const splitPendingName = /^(?:(?:正在)?音轨分离中|正在分离音轨|(?:音轨)?分轨中|正在生成(?:人声|伴奏))(?:[.…]+)?$/u;
const splitProgressPattern = /分轨中|音轨分离中|正在(?:音轨分离|分离音轨|分轨|生成人声|生成伴奏)|预计需要\s*\d+\s*分钟/u;
const hasQishuiSplitResults = async (page: Page, tracks: Locator) => {
  const count = await tracks.count();
  if (count === 3) return true;
  if (count !== 2) return false;
  const headers = page.getByTestId("track-header").filter({ visible: true });
  return await headers.getByText(/^人声(?:音轨)?(?:\s*[-－:：]\s*.+)?$/u).count() === 1 &&
    await headers.getByText(/^伴奏(?:音轨)?(?:\s*[-－:：]\s*.+)?$/u).count() === 1;
};

function qishuiVisibleSplitProgress(page: Page) {
  // A historical estimate in the conversation can outlive both finished waveforms.
  return page.getByText(splitProgressPattern).and(page.locator(':not([data-agent-message-id] *, [data-testid="agent-message-list"] *)'))
    .filter({ visible: true });
}

function currentSplitReplies(page: Page, previous?: ReadonlySet<string | null>) {
  const rows = newEditorReplies(page, previous);
  const task = page.getByTestId("separation-task-card").or(page.locator('[class*="separationCard-"]'));
  return rows.filter({ has: task }).or(rows.filter({ hasText: /分(?:离|成)(?:两|2)轨|两轨分离|音轨分离/u }));
}

async function qishuiSplitAudioContentReady(tracks: Locator) {
  return tracks.evaluateAll(sliders => {
    if (sliders.length !== 2 && sliders.length !== 3) return false;
    const visible = (node: Element) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
    const ids = sliders.map(slider => slider.closest("[data-track-id]")?.getAttribute("data-track-id"));
    const timelines = [...document.querySelectorAll("[data-tracks-container], #tracks-direct-container")].filter(visible);
    if (timelines.length > 1) return false;
    const timeline = timelines[0] ?? document;
    const lanes = [...timeline.querySelectorAll("[data-track-lane], [data-track-id]")].filter(visible);
    const rows = ids.some(Boolean)
      ? ids.map(id => lanes.filter(lane => id && lane.getAttribute("data-track-id") === id &&
          !sliders.some(slider => lane.contains(slider))))
      : lanes.filter(lane => lane.hasAttribute("data-track-lane")).map(lane => [lane]);
    if (rows.length !== sliders.length || rows.some(row => row.length !== 1) ||
        new Set(rows.map(row => row[0])).size !== rows.length) return false;

    // The editor mounts a blank, full-sized canvas even while aria-busy is false.
    // Sample a small copy locally. A flat centre line or solid placeholder has no varying peaks.
    const sample = document.createElement("canvas");
    sample.width = 192;
    sample.height = 48;
    const ctx = sample.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    const drawn = (canvas: HTMLCanvasElement) => {
      if (!canvas.width || !canvas.height || !visible(canvas)) return false;
      try {
        ctx.clearRect(0, 0, sample.width, sample.height);
        ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
        const { data, width, height } = ctx.getImageData(0, 0, sample.width, sample.height);
        let peaks = 0;
        let shortest = height;
        let tallest = 0;
        for (let x = 0; x < width; x++) {
          const base = x * 4;
          let ink = 0;
          for (let y = 1; y < height; y++) {
            const offset = base + y * width * 4;
            if (Math.abs(data[offset + 3] - data[base + 3]) > 4 ||
                (data[offset + 3] > 4 && (Math.abs(data[offset] - data[base]) > 8 ||
                  Math.abs(data[offset + 1] - data[base + 1]) > 8 || Math.abs(data[offset + 2] - data[base + 2]) > 8))) ink++;
          }
          if (ink >= 3) peaks++;
          shortest = Math.min(shortest, ink);
          tallest = Math.max(tallest, ink);
        }
        return peaks >= 3 && tallest - shortest >= 2;
      } catch {
        return false;
      }
    };
    return rows.every(([lane]) => {
      if (lane.closest('[aria-busy="true"], [data-offscreen="true"]')) return false;
      const clips = [...lane.querySelectorAll("[data-clip-id]")].filter(clip =>
        !clip.closest('[data-offscreen="true"]') && visible(clip));
      if (lane.querySelector("[data-clip-id]") && !clips.length) return false;
      return (clips.length ? clips : [lane]).every(clip => {
        if (clip.closest('[aria-busy="true"]') ||
            [...clip.querySelectorAll('[aria-busy="true"], [role="progressbar"], [class*="skeleton" i], [class*="loading" i]')].some(visible))
          return false;
        const waves = clip.querySelectorAll<HTMLCanvasElement>('canvas[class*="waveform" i], canvas[data-testid*="waveform" i]');
        return [...waves].some(canvas => !canvas.closest('[data-offscreen="true"]') && drawn(canvas));
      });
    });
  });
}

async function qishuiSplitTracksLoaded(page: Page, tracks: Locator) {
  if (!await hasQishuiSplitResults(page, tracks)) return false;
  if (await qishuiVisibleSplitProgress(page).count() > 0) return false;
  const latest = currentSplitReplies(page).last();
  if (await latest.count() && await aiReplyInProgress(page, latest)) return false;
  return qishuiSplitAudioContentReady(tracks);
}

// An editor redraw can clear the audio after the export form has already opened.
export async function ensureQishuiSplitAudioReady(page: Page, guard: Guard) {
  const tracks = qishuiEditorTrackVolumes(page);
  guard();
  if (await qishuiSplitTracksLoaded(page, tracks)) return;
  await waitForQishuiSplitTracks(page, tracks, undefined, guard, editorTimeout);
}

async function qishuiSourceSplitRetry(source: Locator) {
  const buttons = source.getByRole("button", { name: splitRetryName }).filter({ visible: true });
  return await buttons.count() ? buttons : source.getByText(splitRetryName).filter({ visible: true });
}

async function waitForQishuiSplitTracks(page: Page, tracks: Locator, source: Locator | undefined, guard: Guard, timeout: number) {
  const deadline = Date.now() + timeout;
  let retries = 0;
  let readySince: number | undefined;
  const splitReady = () => qishuiSplitTracksLoaded(page, tracks);
  await traceBrowserOperation("wait", "editor-await-two-tracks", "loaded-vocal-accompaniment-tracks", timeout,
    () => waitUntil(guard, async () => {
      if (await splitReady()) {
        readySince ??= performance.now();
        return performance.now() - readySince >= splitReadyStableMs;
      }
      readySince = undefined;
      if (!source || await tracks.count() !== 1 || await source.count() !== 1 || await visibleQishuiSplitModal(page)) return false;
      const retry = await qishuiSourceSplitRetry(source);
      if (await retry.count() !== 1 || !await retry.isEnabled() || await aiReplyInProgress(page)) return false;
      if (retries >= splitRetryLimit) throw Error("QISHUI_AI_SPLIT_RETRY_EXHAUSTED");
      const remaining = Math.min(splitRetryResponseMs, deadline - Date.now());
      if (remaining <= 0) return false;
      const clicked = await retry.elementHandle({ timeout: remaining });
      try {
        guard();
        await traceBrowserOperation("click", `editor-retry-split-${++retries}`, "current-source-clip-retry", remaining,
          () => clickVerifiedQishuiEditorControl(clicked, guard, remaining, "QISHUI_AI_SPLIT_RETRY_UNAVAILABLE")).catch(error => {
          guard();
          throw Error("QISHUI_AI_SPLIT_RETRY_UNAVAILABLE", { cause: error });
        });
        const receiptTimeout = Math.max(1, Math.min(splitRetryResponseMs, deadline - Date.now()));
        await traceBrowserOperation("wait", "editor-confirm-split-retry", "current-source-clip-retry-acknowledgement", receiptTimeout,
          () => waitUntil(guard, async () => await splitReady() || !await clicked.isVisible() ||
            !await clicked.isEnabled() || !await retry.count(), receiptTimeout, "QISHUI_AI_SPLIT_RETRY_UNCONFIRMED"));
      } finally {
        await clicked.dispose().catch(() => undefined);
      }
      return false;
    }, timeout, "QISHUI_AI_SPLIT_RESULT_UNCONFIRMED"));
}

const qishuiSplitMenuPattern = /^(?:音轨分离|音轨拆分|分离音轨)(?:\s*(?:✦\s*)?AI)?$/iu;
const qishuiTwoTrackAccessiblePattern = /^(?:两轨|2\s*轨|双轨)\s+人声\s*[+＋、]\s*伴奏$/u;
const qishuiTwoTrackTextPattern =
  /^(?:两轨|2\s*轨|双轨)(?:\s*[（(]?\s*人声\s*[+＋、]\s*伴奏\s*[）)]?)?$/u;

// The conversation keeps an “音轨分离” badge after each split. The editor also
// keeps a hidden copy of its submenu mounted while a different popup is open.
function qishuiSplitMenuControls(page: Page) {
  const active = page.locator(':not([data-testid="agent-message-list"] *, [data-agent-message-id] *, ' +
    '[class*="separationTag-"], [aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *)');
  const visible = (locator: Locator) => locator.and(active).filter({ visible: true });
  const entry = visible(page.locator('[class*="trackSeparation-"]'));
  const item = visible(page.getByRole("menuitem", { name: qishuiSplitMenuPattern }));
  const legacy = visible(page.getByText(qishuiSplitMenuPattern));
  const option = visible(page.getByRole("menuitem", { name: qishuiTwoTrackAccessiblePattern })
    .or(page.getByRole("button", { name: qishuiTwoTrackAccessiblePattern })));
  const legacyOption = visible(page.getByText(qishuiTwoTrackTextPattern));
  return {
    parent: async () => await entry.count() ? entry : await item.count() ? item : legacy,
    twoTracks: async () => await option.count() ? option : legacyOption,
  };
}

async function splitQishuiAiSongWithLocalRetries(page: Page, guard: Guard) {
  let lastError: unknown;
  const clipPointRatios = [0.38, 0.62] as const;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await splitQishuiAiSongTwoTracks(page, guard, undefined, {
        clipPointRatio: clipPointRatios[attempt] ?? 0.5,
      });
      return;
    } catch (error) {
      lastError = error;
      guard();
      if (attempt === 1 || !canRecoverQishuiSplitBeforeSubmit(error)) throw error;
      // The context/submenu can stay open across React redraws. Reset only local UI state;
      // do not navigate back to the conversation and lose the already-open editor.
      await page.keyboard.press("Escape").catch(() => undefined);
      await delay(800);
    }
  }
  throw lastError;
}

export function splitQishuiAiSongTwoTracks(page: Page, guard: Guard, timeout = splitTimeout,
  options: { clipPointRatio?: number } = {}) {
  const projectUrl = page.url();
  const projectId = qishuiProjectIdFromUrl(projectUrl);
  return observeQishuiTrackRequests(page, "editor-split", async () => {
    try {
      await splitQishuiSourceTrack(page, guard, timeout, options.clipPointRatio);
    } catch (error) {
      guard();
      if (!projectId || qishuiProjectIdFromUrl(page.url()) !== projectId || !(error instanceof Error) ||
          !["QISHUI_AI_SPLIT_RESULT_UNCONFIRMED", "QISHUI_AI_SPLIT_RETRY_UNCONFIRMED"].includes(error.message)) throw error;
      // The provider may finish after the browser stops updating. Reopen the original project to inspect it, without submitting again.
      const reconciliationTimeout = 45_000;
      await traceBrowserOperation("wait", "editor-reconcile-split-result", "original-music-project", reconciliationTimeout, async () => {
        await navigatePlatformPage(page, projectUrl, editorControlTimeout, { platform: "ACCOUNT", origin: qishuiOrigin, guard });
        const tracks = qishuiEditorTrackVolumes(page);
        let readySince: number | undefined;
        await waitUntil(guard, async () => {
          if (qishuiProjectIdFromUrl(page.url()) !== projectId) return false;
          if (await qishuiSplitTracksLoaded(page, tracks)) {
            readySince ??= performance.now();
            return performance.now() - readySince >= splitReadyStableMs;
          }
          readySince = undefined;
          return false;
        }, reconciliationTimeout, error.message);
      }).catch(() => {
        guard();
        throw error;
      });
    }
  });
}

async function splitQishuiSourceTrack(page: Page, guard: Guard, timeout: number, clipPointRatio = 0.5) {
  const tracks = qishuiEditorTrackVolumes(page);
  let originalCount = 0;
  await traceBrowserOperation("wait", "editor-wait-source-track", "track-volume-slider", editorControlTimeout,
    () => waitUntil(guard, async () => {
      const count = await tracks.count();
      const ready = (count === 1 || await hasQishuiSplitResults(page, tracks)) && count === originalCount;
      originalCount = count;
      return ready;
    }, editorControlTimeout, "QISHUI_AI_SOURCE_TRACK_AMBIGUOUS").catch(async error => {
      guard();
      if (error instanceof Error && error.message === "QISHUI_AI_SOURCE_TRACK_AMBIGUOUS" && !await tracks.count())
        throw Error("QISHUI_AI_SOURCE_TRACK_UNAVAILABLE", { cause: error });
      throw error;
    }));
  if (await hasQishuiSplitResults(page, tracks)) {
    // Always pass the loading/stability gate; headers and sliders can mount before audio.
    await waitForQishuiSplitTracks(page, tracks, undefined, guard, timeout);
    return;
  }
  const sourceAlreadyWorking = async () => {
    const source = (await locateQishuiSourceClip(page, tracks))?.clip;
    if (!source || await source.count() !== 1) return;
    if (await (await qishuiSourceSplitRetry(source)).count() === 1 ||
        await source.getByText(splitPendingName).filter({ visible: true }).count()) return source;
  };
  let activeSource = await sourceAlreadyWorking();
  if (activeSource) return waitForQishuiSplitTracks(page, tracks, activeSource, guard, timeout);
  guard();
  await traceBrowserOperation("click", "editor-select-track", "track-volume-slider", editorTimeout,
    () => tracks.click({ timeout: 1_500 }).catch(error => {
      guard();
      // Some editors render the volume slider under the track header. The verified waveform can still be opened directly.
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    }));
  let waveform: Locator | undefined;
  await traceBrowserOperation("wait", "editor-wait-source-waveform", "source-track-waveform", editorControlTimeout,
    () => waitUntil(guard, async () => {
      activeSource = await sourceAlreadyWorking();
      return !!activeSource || !!(waveform = await findQishuiSourceWaveform(page, tracks));
    },
      editorControlTimeout, "QISHUI_AI_TRACK_CANVAS_UNAVAILABLE").catch(async error => {
      guard();
      if (error instanceof Error && error.message === "QISHUI_AI_TRACK_CANVAS_UNAVAILABLE") {
        const located = await locateQishuiSourceClip(page, tracks);
        if (located?.ambiguous || located?.legacy && await page.locator("canvas").filter({ visible: true }).count() > 1)
          throw Error("QISHUI_AI_TRACK_CANVAS_AMBIGUOUS", { cause: error });
      }
      throw error;
    }));
  if (activeSource) return waitForQishuiSplitTracks(page, tracks, activeSource, guard, timeout);
  if (!waveform) throw Error("QISHUI_AI_TRACK_CANVAS_UNAVAILABLE");
  const target = waveform;
  const source = (await locateQishuiSourceClip(page, tracks))?.clip;
  const horizontalRatio = Number.isFinite(clipPointRatio)
    ? Math.min(0.85, Math.max(0.15, clipPointRatio)) : 0.5;
  const pointInClip = (box: { width: number; height: number }) => ({
    x: Math.min(Math.max(4, box.width - 4), Math.max(4, box.width * horizontalRatio)),
    y: Math.min(Math.max(4, box.height - 4), Math.max(4, box.height / 2)),
  });
  const initialBox = await target.boundingBox({ timeout: 1_500 }).catch(() => undefined);
  const rightClickPosition = initialBox && initialBox.width >= 8 && initialBox.height >= 8
    ? pointInClip(initialBox) : undefined;
  const menu = qishuiSplitMenuControls(page);
  guard();
  await traceBrowserOperation("click", "editor-open-track-menu", "track-waveform-canvas", editorTimeout,
    () => target.click({ button: "right", position: rightClickPosition, timeout: 3_000 }).catch(error => {
      guard();
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    }));
  const hasEntry = async () => await (await menu.parent()).count() > 0;
  await waitUntil(guard, hasEntry, 1_200, "QISHUI_AI_SPLIT_MENU_UNAVAILABLE").catch(async error => {
    guard();
    if (!(error instanceof Error) || error.message !== "QISHUI_AI_SPLIT_MENU_UNAVAILABLE") throw error;
    const rect = await target.boundingBox({ timeout: 1_500 });
    if (!rect || await target.count() !== 1 || await visibleQishuiSplitModal(page)) return;
    const point = rightClickPosition ?? pointInClip(rect);
    await traceBrowserOperation("click", "editor-open-track-menu-fallback", "track-waveform-canvas", 1_500,
      () => target.dispatchEvent("contextmenu", { button: 2, bubbles: true, cancelable: true,
        clientX: rect.x + point.x, clientY: rect.y + point.y }, { timeout: 1_500 }));
  });
  const menuTimeout = editorControlTimeout;
  await traceBrowserOperation("wait", "editor-find-split-menu", "split-tracks-menu", menuTimeout,
    () => waitUntil(guard, hasEntry, menuTimeout, "QISHUI_AI_SPLIT_MENU_UNAVAILABLE"));
  const splitParent = await menu.parent();
  guard();
  await traceBrowserOperation("wait", "editor-open-split-options", "split-tracks-menu", menuTimeout,
    () => splitParent.hover({ timeout: 2_000 }).catch(error => {
      guard();
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    }));
  // Give the hover submenu time to appear before trying the click-only menu.
  const hasOption = async () => await (await menu.twoTracks()).count() > 0;
  await waitUntil(guard, hasOption, 3_000, "QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE").catch(async error => {
    guard();
    if (!(error instanceof Error) || error.message !== "QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE") throw error;
    await traceBrowserOperation("click", "editor-open-split-options-click", "split-tracks-menu", menuTimeout,
      async () => {
        const entry = await menu.parent();
        if (await visibleQishuiSplitModal(page) || await entry.count() !== 1 || !await entry.isEnabled())
          throw Error("QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE");
        await entry.dispatchEvent("click", { bubbles: true, cancelable: true }, { timeout: 2_000 });
      });
  });
  await traceBrowserOperation("wait", "editor-confirm-split-submenu", "two-track-option", menuTimeout,
    () => waitUntil(guard, async () => {
      const twoTracks = await menu.twoTracks();
      return await twoTracks.count() === 1 && await twoTracks.isEnabled();
    }, menuTimeout,
      "QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE"));
  const twoTracks = await menu.twoTracks();
  guard();
  if (await visibleQishuiSplitModal(page) || await tracks.count() !== 1 || !await target.count() ||
      await twoTracks.count() !== 1 || !await twoTracks.isEnabled()) throw Error("QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE");
  const previousReplies = await qishuiEditorReplyIds(page);
  const splitReplies = currentSplitReplies(page, previousReplies);
  const receiptTimeout = Math.min(timeout, 60_000);
  guard();
  await traceBrowserOperation("click", "editor-choose-two-tracks", "two-track-option", editorTimeout,
    () => twoTracks.dispatchEvent("click", { bubbles: true, cancelable: true }, { timeout: editorTimeout }));
  await traceBrowserOperation("wait", "editor-two-tracks-accepted", "two-track-submission", receiptTimeout,
    () => waitUntil(guard, async () => await twoTracks.count() === 0 ||
      await hasQishuiSplitResults(page, tracks) || await source?.getAttribute("aria-busy") === "true" ||
      !!await sourceAlreadyWorking() || await splitReplies.count() > 0,
      receiptTimeout, "QISHUI_AI_SPLIT_TWO_TRACKS_NOT_ACCEPTED"));
  await traceBrowserOperation("wait", "editor-split-settle", "two-track-submission", 2_000,
    () => delay(2_000));
  await waitForQishuiSplitTracks(page, tracks, source, guard, timeout);
}

function visibleQishuiSplitModal(page: Page) {
  return page.locator('dialog:modal, [aria-modal="true"], [role="alertdialog"], .semi-modal-mask').filter({ visible: true }).count();
}

export async function waitForQishuiEditorPublishButton(page: Page, guard: Guard, code: string) {
  const tracks = qishuiEditorTrackVolumes(page);
  const exportButton = page.locator('button[data-audio-control-bar-button-type="export"]').filter({ visible: true });
  const legacy = page.getByRole("button", { name: "发布", exact: true }).filter({ visible: true });
  let readyButton: Locator | undefined;
  let readySince = 0;
  await traceBrowserOperation("wait", "editor-wait-publish-button", "loaded-tracks-and-export-button", editorTimeout,
    () => waitUntil(guard, async () => {
      const button = await exportButton.count() ? exportButton : legacy;
      const tracksLoaded = await qishuiSplitTracksLoaded(page, tracks).catch(() => false);
      if (!tracksLoaded || await button.count() !== 1 || !await button.isEnabled()) {
        readyButton = undefined;
        return false;
      }
      if (readyButton !== button) readySince = performance.now();
      readyButton = button;
      return performance.now() - readySince >= splitReadyStableMs;
    }, editorTimeout, code));
  if (!readyButton) throw Error(code);
  return readyButton;
}

export type QishuiAiSongExportSettings = {
  title: string;
  exportMode: "mixing-mastering" | "ai-mastering";
  masteringStyle: "standard" | "powerful" | "warm";
  destination: "download" | "qishui";
  conversationUrl?: string;
  originalTitles?: SavedSongPair;
  originalDurations?: readonly [string, string];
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
    const stage = dialog.matches('[data-export-stage="failure"]') ? dialog :
      dialog.querySelector('[data-export-stage="failure"]');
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
  return dialogs.and(page.locator('[data-export-stage="failure"]')).or(dialogs.filter({ has: failureState })).or(exportWithRetry);
}

export function qishuiEditorExportProgress(page: Page) {
  return page.getByRole("dialog").getByText(/^(?:正在)?为你导出中(?:$|[\s，,。.…])/u)
    .or(page.locator('[role="dialog"] [data-export-stage="progress"], [role="dialog"][data-export-stage="progress"]'))
    .filter({ visible: true });
}

const exportFailureText = /导出失败\s*[，,]\s*请重试|导出过程已中断/u;

function newEditorReplies(page: Page, previous?: ReadonlySet<string | null>) {
  const rows = editorReplies(page).filter({ visible: true });
  const prior = [...previous ?? []].filter((id): id is string => !!id);
  if (!prior.length) return rows;
  return rows.and(page.locator(`:not(${prior.map(id => `[data-agent-message-id=${cssAttribute(id)}]`).join(", ")})`));
}

function qishuiNewExportFailureCards(page: Page, beforeExport?: ReadonlySet<string | null>) {
  return newEditorReplies(page, beforeExport).locator('[class*="songFailedCard"]')
    .filter({ visible: true, hasText: exportFailureText });
}

export async function hasNewQishuiExportFailure(page: Page, beforeExport: ReadonlySet<string | null>) {
  return await qishuiNewExportFailureCards(page, beforeExport).count() > 0;
}

function cssAttribute(value: string) {
  return `"${value.replace(/[\\"\n\r\f]/gu, char => `\\${char.codePointAt(0)!.toString(16)} `)}"`;
}

function selectedProjectTabs(page: Page) {
  return page.locator('[data-testid="studio-workspace-tabs"] [data-tab-key^="project:"]' +
    ':is([aria-selected="true"], [class*="tabActive-"])').filter({ visible: true });
}

export async function currentQishuiExportProject(page: Page) {
  const fromUrl = qishuiProjectIdFromUrl(page.url());
  const keys = await selectedProjectTabs(page).evaluateAll(tabs => tabs.map(tab => tab.getAttribute("data-tab-key")));
  if (!keys.length) return fromUrl;
  if (keys.length !== 1) throw Error("QISHUI_EXPORT_RECOVERY_UNVERIFIED");
  const match = /^project:([^:]+):([^:]+)$/u.exec(keys[0] ?? "");
  if (!match) return;
  const [, session, id] = match;
  const urlSession = new URL(page.url()).searchParams.get("session_id");
  if ((urlSession && session !== urlSession) || (fromUrl && id !== fromUrl)) throw Error("QISHUI_EXPORT_RECOVERY_UNVERIFIED");
  return id;
}

type ExportWaitOptions = {
  submittedAt?: number;
  beforeExport?: ReadonlySet<string | null>;
  onProgress?: () => void | Promise<void>;
  timeoutMs?: number;
  retryResponseTimeoutMs?: number;
  onRetry?: (count: number) => void;
  recovery?: {
    projectId: string | undefined;
    settings: Pick<QishuiAiSongExportSettings, "title" | "exportMode" | "masteringStyle">;
    mode: "ai" | "classic";
  };
};

async function reopenFailedExport(page: Page, guard: Guard, recovery: NonNullable<ExportWaitOptions["recovery"]>) {
  const { projectId, settings, mode } = recovery;
  const failure = qishuiEditorExportFailureDialog(page);
  const namedClose = failure.getByRole("button", { name: "关闭导出弹窗", exact: true }).filter({ visible: true });
  const close = await namedClose.count() ? namedClose :
    failure.locator('[class*="dialogHeader"] button[class*="closeButton-"]').filter({ visible: true });
  const tracks = qishuiEditorTrackVolumes(page);
  const verify = async () => {
    guard();
    if (!projectId || await currentQishuiExportProject(page) !== projectId ||
        await qishuiEditorExportResult(page).count() || await qishuiEditorExportProgress(page).count() ||
        !await qishuiSplitTracksLoaded(page, tracks)) throw Error("QISHUI_EXPORT_RECOVERY_UNVERIFIED");
  };
  if (await failure.count() !== 1 || await close.count() !== 1 || !await close.isEnabled() ||
      await qishuiExportRetryButton(failure).count() > 1) return;
  await verify();
  if (await failure.count() !== 1) return;
  guard();
  await traceBrowserOperation("click", "editor-close-failed-export", "close-export-dialog", 10_000,
    () => close.click({ timeout: 10_000 }));
  await waitUntil(guard, async () => await failure.count() === 0, 10_000, "QISHUI_EXPORT_RECOVERY_UNVERIFIED");
  const open = await waitForQishuiEditorPublishButton(page, guard, "QISHUI_EXPORT_BUTTON_UNAVAILABLE");
  await verify();
  await open.click({ timeout: 10_000 });
  const form = await findQishuiExportDialog(page, guard);
  await configureQishuiExportDialog(form, settings, mode, guard);
  const beforeExport = await qishuiEditorReplyIds(page);
  await verify();
  if (await failure.count()) throw Error("QISHUI_EXPORT_RECOVERY_UNVERIFIED");
  guard();
  const submittedAt = Date.now();
  await traceBrowserOperation("click", "editor-resubmit-export", "confirm-export-button", exportFormTimeout,
    () => form.confirmExport.click({ timeout: exportFormTimeout }));
  return { submittedAt, beforeExport };
}

export async function waitForQishuiEditorExportReady(page: Page, title: string, guard: Guard,
  options: ExportWaitOptions = {}) {
  try {
    return await waitForExportAttempt(page, title, guard, options, qishuiEditorExportRetryLimit);
  } catch (error) {
    guard();
    if (!options.recovery?.projectId || options.recovery.settings.title !== title || !(error instanceof Error) ||
        !["QISHUI_EXPORT_RETRY_EXHAUSTED", "QISHUI_EXPORT_RETRY_BUTTON_UNAVAILABLE"].includes(error.message)) throw error;
    const next = await reopenFailedExport(page, guard, options.recovery);
    if (!next) throw error;
    // The fresh submission gets no further clicks, even if it also fails immediately.
    return waitForExportAttempt(page, title, guard, { ...options, ...next }, 0);
  }
}

async function waitForExportAttempt(page: Page, title: string, guard: Guard, options: ExportWaitOptions, retryLimit: number) {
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
        if (options.recovery?.projectId && await currentQishuiExportProject(page) !== options.recovery.projectId)
          throw Error("QISHUI_EXPORT_RECOVERY_UNVERIFIED");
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
            await options.onProgress?.();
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
          if (!modalFailure && await aiReplyInProgress(page, failed)) return false;
          if (retryCount >= retryLimit) throw Error("QISHUI_EXPORT_RETRY_EXHAUSTED");
          if (options.recovery && !await qishuiSplitTracksLoaded(page, qishuiEditorTrackVolumes(page))) return false;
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
const downloadSourceUnverified = "QISHUI_EXPORT_DOWNLOAD_SOURCE_UNVERIFIED";

export async function saveQishuiEditorExportDownload(page: Page, title: string, guard: Guard,
  options: { click?: (button: Locator, timeout: number, arm: Guard) => Promise<void>; onRetry?: (count: number) => void;
    transferGuard?: Guard } = {}) {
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
      return await receiveQishuiExportDownload(page, deadline, guard, options.transferGuard ?? guard, arm => {
        const remaining = Math.min(clickTimeout, deadline - Date.now());
        if (remaining <= 0) throw Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT");
        return traceBrowserOperation("click", "editor-download-export", "download-exported-work", remaining, () => {
          if (options.click) return options.click(button, remaining, arm);
          arm();
          return button.click({ timeout: remaining });
        });
      });
    } catch (error) {
      if (!(error instanceof Error) || ![downloadInterrupted, downloadEmpty].includes(error.message)) throw error;
      guard();
      if (attempt >= 3) throw Error("QISHUI_EXPORT_DOWNLOAD_RETRY_EXHAUSTED", { cause: error });
      options.onRetry?.(attempt);
    }
  }
}

async function receiveQishuiExportDownload(page: Page, deadline: number, guard: Guard, transferGuard: Guard,
  click: (arm: Guard) => Promise<void>) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT");
  let active: Download | undefined;
  let temporary: string | undefined;
  let saved = false;
  let clickAt = 0;
  let navigationTimer: ReturnType<typeof setTimeout> | undefined;
  const editorUrl = page.url();
  const navigations = new Set<Request>();
  const navigationUrls = new Set<string>();
  const popups = new Set<Page>();
  let resolveDownload!: (download: Download) => void;
  let rejectDownload!: (error: unknown) => void;
  const started = new Promise<Download>((resolve, reject) => { resolveDownload = resolve; rejectDownload = reject; });
  const onRequest = (request: Request) => {
    if (!clickAt || active || !request.isNavigationRequest()) return;
    const previous = request.redirectedFrom();
    if (previous) {
      if (!navigations.has(previous)) return;
    } else {
      if (navigations.size || page.url() !== editorUrl || Date.now() - clickAt > 30_000) return;
      try { if (request.frame() !== page.mainFrame()) return; }
      catch { return; } // A frame-less request cannot establish download ownership.
    }
    navigations.add(request);
    navigationUrls.add(request.url());
  };
  const onDownload = (download: Download) => {
    if (!clickAt || active) return;
    const owner = download.page();
    if (owner === page ? (!navigationTimer && page.url() === editorUrl) || navigationUrls.has(download.url()) : popups.has(owner)) {
      active = download;
      clearTimeout(navigationTimer);
      resolveDownload(download);
    }
  };
  const onPopup = (popup: Page) => {
    if (!clickAt || active || navigationTimer || page.url() !== editorUrl || Date.now() - clickAt > 30_000) return;
    popups.add(popup);
    popup.on("download", onDownload);
  };
  const onNavigation = (frame: Frame) => {
    if (!clickAt || active || navigationTimer || frame !== page.mainFrame() || frame.url() === editorUrl) return;
    navigationTimer = setTimeout(() => rejectDownload(Error(downloadSourceUnverified)), 8_000);
  };
  const onClose = () => rejectDownload(Error("QISHUI_EXPORT_DOWNLOAD_PAGE_CLOSED"));
  page.on("download", onDownload);
  page.on("request", onRequest);
  page.on("framenavigated", onNavigation);
  page.on("popup", onPopup);
  page.on("close", onClose);
  const receive = traceBrowserOperation("wait", "editor-save-export-download", "export-audio-file", remaining, async () => {
    const download = await started;
    transferGuard();
    const failure = await download.failure().catch(error => {
      transferGuard();
      throw Error(page.isClosed() ? "QISHUI_EXPORT_DOWNLOAD_PAGE_CLOSED" : downloadInterrupted, { cause: error });
    });
    if (failure) throw Error(downloadInterrupted);
    transferGuard();
    const extension = path.extname(download.suggestedFilename()).toLowerCase();
    temporary = path.join(os.tmpdir(), `rainfall-qishui-${randomUUID()}${extension || ".mp3"}`);
    let size: number;
    try {
      await download.saveAs(temporary);
      size = (await fs.stat(temporary)).size;
    } catch (error) {
      throw Error("QISHUI_EXPORT_DOWNLOAD_SAVE_FAILED", { cause: error });
    }
    if (size <= 0) throw Error(downloadEmpty);
    transferGuard();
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
  void Promise.resolve().then(() => click(() => { guard(); clickAt = Date.now(); })).catch(error => {
    if (active || navigationTimer) return;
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
    clearTimeout(navigationTimer);
    page.off("download", onDownload);
    page.off("request", onRequest);
    page.off("framenavigated", onNavigation);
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
  const issue = page.getByText(/^(?:发行歌曲|(?:发行|发布)全曲)$/u).filter({ visible: true });
  const menuUnavailable = "QISHUI_EDITOR_ISSUE_MENU_UNAVAILABLE";
  await traceBrowserOperation("wait", "editor-find-exported-work", "current-export-card", editorTimeout, async () => {
    const result = qishuiEditorExportResult(page);
    if (await result.count() === 1) await closeQishuiEditorExportResult(result, guard);
    let stable = 0;
    await waitUntil(guard, async () => {
      const count = await cards.count();
      if (count > 1) throw Error("QISHUI_EXPORT_CARD_AMBIGUOUS");
      const ready = count === 1 && await more.count() === 1 && !await aiReplyInProgress(page, cards);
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
  await waitForQishuiReleaseAction(issue, guard, "issue-song-menu-item-ready");
  const beforeIssue = await qishuiEditorReplyIds(page);
  await beforeRequest(title);
  guard();
  await traceBrowserOperation("click", "editor-request-release-link", "issue-song-menu-item", menuTimeout,
    () => issue.click({ timeout: menuTimeout }));

  let ready: { id: string; url: string; href: string } | undefined;
  await traceBrowserOperation("wait", "editor-await-release-reply", "new-ai-release-link", editorTimeout,
    () => waitUntil(guard, async () => {
      if (await aiReplyStopButton(page).count()) { ready = undefined; return false; }
      const replies = await rows.evaluateAll((nodes, streaming) => nodes.map(node => {
        const text = (node as HTMLElement).innerText;
        const busy = node.matches(streaming) || [...node.querySelectorAll(streaming)].some(element =>
          element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) ||
          /正在思考/u.test(text);
        const feedback = !!node.querySelector('[aria-label="点赞回复"]');
        const agentReply = !!node.querySelector('[class*="markdownContent-"]');
        return { id: node.getAttribute("data-agent-message-id"),
          done: !busy && (feedback || !agentReply && /已完成思考/u.test(text)),
        links: [...node.querySelectorAll<HTMLAnchorElement>("a[href]")]
          .filter(link => link.getClientRects().length > 0)
          .map(link => ({ url: link.href, href: link.getAttribute("href")! })) };
      }), aiReplyStreaming);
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

function qishuiAiExportConversation(value: string) {
  const parsed = QishuiAiConversationUrlSchema.safeParse(value);
  if (!parsed.success) return;
  const url = new URL(parsed.data);
  const projectOverlay = url.searchParams.get("locate_type") === "music_project";
  if (projectOverlay) {
    url.searchParams.delete("locate_type");
    url.searchParams.delete("locate_payload");
  }
  return { url, projectOverlay };
}

async function qishuiAiEmbeddedProjectOpen(page: Page) {
  return await selectedProjectTabs(page).count() > 0;
}

// A live assistant reply can be assigned a different server id after reopening the project.
// Rebind only inside the saved session. Never persist the new DOM id over the generation receipt.
async function resolveDownloadReply(page: Page, saved: QishuiAiSongCandidate, settings: QishuiAiSongExportSettings, guard: Guard) {
  const pair = settings.originalTitles;
  const session = settings.conversationUrl && aiConversationId(new URL(settings.conversationUrl));
  if (!pair || !session || !/^local-assistant-message-\d+$/u.test(saved.messageId)) return saved;
  const { list, replies, scoped } = aiSongHistory(page);
  const navigate = aiSongHistoryNavigation(list, guard);
  const changed = "QISHUI_AI_CANDIDATE_IDENTITY_CHANGED";
  if (!sameQishuiAiSongTitle(pair[saved.ordinal], saved.title)) throw Error(changed);
  const sameName = sameQishuiAiSongTitle(pair[0], pair[1]);
  const durations = settings.originalDurations;
  let resolved: QishuiAiSongCandidate | undefined;
  let stableSince = 0;
  let conflictSince: number | undefined;
  await waitUntil(guard, async () => {
    const previousConflict = conflictSince;
    conflictSince = undefined;
    const current = qishuiAiExportConversation(page.url());
    const activeSession = current && aiConversationId(current.url);
    if (activeSession && activeSession !== session) throw Error(changed);
    const lists = await list.count();
    if (!activeSession || lists > 1) {
      resolved = undefined;
      return false;
    }
    const rows = await readSongReplies(lists === 1 ? scoped : replies);
    const original = rows.filter(row => replyKeys(row).includes(saved.messageId) &&
      (row.completed.length || row.pending || row.failedOrdinals.length));
    // On reload the local id can belong to a project or split receipt. Only trust a complete song pair.
    const pairs = original.length ? original : rows.filter(row => row.id && matchesSavedSongPair(row, pair));
    const [reply] = pairs;
    if (!reply || (!original.length && lists !== 1)) {
      resolved = undefined;
      if (lists === 1) await navigate(true);
      return false;
    }
    if (reply.replyBusy || reply.pending || reply.completed.length < 2 || await aiReplyStopButton(page).count() ||
        (durations && reply.completed.some(card => !durationKey(card.duration))) ||
        (!original.length && reply.id.startsWith("local-"))) {
      resolved = undefined;
      return false;
    }
    // Two versions may have the same title. Identify A by both durations, then select the requested version.
    const first = durations && savedAiSongOrdinal(reply, durations);
    if (pairs.length !== 1 || !matchesSavedSongPair(reply, pair) ||
        (sameName && first === undefined && (!original.length || saved.duration))) {
      conflictSince = previousConflict ?? performance.now();
      if (performance.now() - conflictSince >= 6_000) throw Error(changed);
      resolved = undefined;
      return false;
    }
    const ordinal = first === 1 ? (saved.ordinal === 0 ? 1 : 0) : saved.ordinal;
    if (resolved?.messageId !== reply.id || resolved.ordinal !== ordinal) {
      resolved = { ...saved, messageId: reply.id, ordinal };
      stableSince = performance.now();
    }
    return performance.now() - stableSince >= aiReplyStableMs;
  }, qishuiCandidateEditorLoadTimeout, "QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE");
  if (!resolved) throw Error(changed);
  if (resolved.messageId !== saved.messageId)
    await recordBrowserStep("wait", "ok", "ai-download-song-pair-reconciled", { target: "original-conversation-song-card" });
  return resolved;
}

/** Export one identified agent song. The caller must persist `file` before deleting its temporary path. */
export async function exportQishuiAiSong(page: Page, candidate: QishuiAiSongCandidate,
  settings: QishuiAiSongExportSettings, guard: Guard, beforeExportSubmit?: () => Promise<void>): Promise<QishuiAiSongExport> {
  if (!settings.title.trim()) throw Error("QISHUI_AI_EXPORT_TITLE_REQUIRED");
  const currentChat = qishuiAiExportConversation(page.url());
  const requestedChat = settings.conversationUrl ? qishuiAiExportConversation(settings.conversationUrl) : undefined;
  if (settings.conversationUrl && !requestedChat) throw Error("QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
  const embeddedProject = requestedChat ? await qishuiAiEmbeddedProjectOpen(page).catch(() => false) : false;
  let originalChat = currentChat?.url ?? requestedChat?.url;
  if (requestedChat && (!currentChat || currentChat.projectOverlay || embeddedProject ||
      currentChat.url.href !== requestedChat.url.href)) {
    guard();
    await traceBrowserOperation("wait", "ai-return-to-generated-songs", "previous-song-conversation", editorControlTimeout,
      async () => {
        try {
          await navigatePlatformPage(page, requestedChat.url.href, editorControlTimeout,
            { platform: "ACCOUNT", origin: qishuiOrigin, guard, waitUntil: "domcontentloaded" });
        } catch (error) {
          if (error instanceof Error && /^[A-Z][A-Z0-9_]{1,80}$/u.test(error.message)) throw error;
          throw Error("QISHUI_AI_RETURN_TO_SONG_LIST_FAILED", { cause: error });
        }
      });
    originalChat = requestedChat.url;
  }
  const savedCandidate = candidate;
  const openDownloadDetail = async () => {
    if (settings.destination !== "download") return false;
    candidate = await resolveDownloadReply(page, savedCandidate, settings, guard);
    return openQishuiAiSongDetail(page, candidate, guard, true, settings.originalTitles);
  };
  let fromDetail = await openDownloadDetail();
  let lyrics = "";
  if (settings.destination === "download") {
    lyrics = fromDetail ? await readCurrentSongDetailLyrics(page, candidate, guard)
      : await readQishuiAiSongLyrics(page, candidate);
  }
  // Split-menu/canvas failures are retried without leaving the live editor. Reopening the
  // conversation can unmount an unsaved AI clip and then fail while locating the old card.
  const recoverable = ["QISHUI_EDITOR_SOURCE_EMPTY", "QISHUI_AI_EDITOR_LOAD_TIMEOUT", "QISHUI_AI_DETAIL_EDITOR_UNAVAILABLE",
    "QISHUI_AI_EDITOR_ENTRY_UNAVAILABLE"];
  await retryQishuiDetailAction(guard, "ai-restore-original-song-editor", originalChat ? recoverable : [], async retry => {
    if (retry && originalChat) {
      await navigatePlatformPage(page, originalChat.href, editorControlTimeout,
        { platform: "ACCOUNT", origin: qishuiOrigin, guard, waitUntil: "domcontentloaded" });
      fromDetail = await openDownloadDetail();
    }
    await openQishuiAiSongEditor(page, candidate, guard, Boolean(fromDetail), songDetailTimeout, 12_000 + retry * 8_000);
    await splitQishuiAiSongWithLocalRetries(page, guard);
  });
  const open = await waitForQishuiEditorPublishButton(page, guard, "QISHUI_AI_EXPORT_ENTRY_UNAVAILABLE");
  guard();
  await traceBrowserOperation("click", "export-opening-dialog", "export-button", 30_000,
    () => open.click({ timeout: 30_000 }));
  const exportDialog = await findQishuiExportDialog(page, guard);
  await configureQishuiExportDialog(exportDialog, settings, "ai", guard);
  await ensureQishuiSplitAudioReady(page, guard);
  const beforeExport = await qishuiEditorReplyIds(page);
  guard();
  const projectId = await currentQishuiExportProject(page);
  guard();
  await beforeExportSubmit?.();
  guard();
  const submittedAt = Date.now();
  await exportDialog.confirmExport.click({ timeout: exportFormTimeout });
  const { dialog: resultDialog } = await waitForQishuiEditorExportReady(page, settings.title, guard,
    { submittedAt, beforeExport, recovery: { projectId, settings, mode: "ai" } });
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
