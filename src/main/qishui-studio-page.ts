import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { qishuiInstrumentalStyleSuffix, qishuiOrigin, qishuiPromptLimit, qishuiRegions,
  type QishuiStudioInput, type QishuiStudioSettings } from "../shared/qishui";
import { isQishuiLoginPage } from "./qishui-session";

type Guard = () => void;
type ReleaseProgress = (step: "opening-release-settings" | "waiting-release-data" | "filling-release" | "waiting-authorization") => void;
type PointerPoint = { x: number; y: number };
const readyTimeout = 25_000;
const releasePageTimeout = 90_000;
const releaseDataTimeout = 5 * 60_000;
const authorizationDialogTimeout = 90_000;
const cards = "[data-library-material-id]";
const modeControl = (page: Page) => page.getByTestId("create-mode-buttons").filter({ visible: true });
const authorizationDialog = (page: Page) => page.getByRole("dialog", { name: "歌曲授权确认", exact: true });
const releaseSettingsPanel = (page: Page) => page.locator('[data-step-panel="authInfo"]');
const releaseSettingsNav = (page: Page) => page.locator('[data-step-nav] button[data-nav-step="authInfo"]')
  .filter({ visible: true });
const regionControl = (page: Page) => (astraReleaseRoute(page) ? releaseSettingsPanel(page) : page).locator(".semi-form-field")
  .filter({ has: page.locator('label[for="authRegionType"]') }).getByRole("combobox").filter({ visible: true });
const homeLinks = (page: Page) => page.locator('[data-release-slot="homeLinks"]').filter({ visible: true });
const noLink = (page: Page) => homeLinks(page).getByRole("radio", { name: "不关联", exact: true });
const regionLabel = (region: QishuiStudioSettings["region"]) => region === "china"
  ? /^中国[（(]\s*含港澳台\s*[）)]$/u : qishuiRegions[region];
const qishuiPage = (page: Page) => !page.isClosed() && new URL(page.url()).origin === qishuiOrigin;
const studioRoute = (page: Page) => qishuiPage(page) &&
  /^\/studio(?:\/|$)/u.test(new URL(page.url()).pathname);
const qishuiLoginRoute = (page: Page) => qishuiPage(page) &&
  /^\/(?:login|signin|sign-in)(?:\/|$)/iu.test(new URL(page.url()).pathname);
const completePublishRoute = (page: Page) => qishuiPage(page) &&
  /^\/console\/complete-publish(?:-astra)?\/?$/u.test(new URL(page.url()).pathname);
const astraReleaseRoute = (page: Page) => qishuiPage(page) &&
  /^\/console\/complete-publish-astra\/?$/u.test(new URL(page.url()).pathname);

async function waitFor<T>(guard: Guard, read: () => Promise<T | undefined>, timeout: number, code: string): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    guard();
    const value = await read();
    if (value !== undefined) {
      guard();
      return value;
    }
    await delay(400);
  } while (Date.now() < deadline);
  throw Error(code);
}

async function ready(locator: Locator, guard: Guard, code = "QISHUI_STUDIO_CONTROL_CHANGED", timeout = readyTimeout) {
  return waitFor(guard, async () => {
    if (await locator.count() > 1) throw Error(code);
    if (await locator.isVisible() && await locator.isEnabled()) return locator;
  }, timeout, code);
}

async function click(locator: Locator, guard: Guard, code?: string) {
  await (await ready(locator, guard, code)).click({ timeout: readyTimeout }).catch(error => {
    guard();
    if (code && error instanceof Error && error.name === "TimeoutError") throw Error(code, { cause: error });
    throw error;
  });
  guard();
}

async function fillCreationField(locator: Locator, text: string, guard: Guard, code: string) {
  await (await ready(locator, guard, code)).fill(text, { timeout: readyTimeout }).catch(error => {
    guard();
    if (error instanceof Error && error.name === "TimeoutError") throw Error(code, { cause: error });
    throw error;
  });
}

async function dismissBookmarkReminder(page: Page, guard: Guard) {
  const reminder = page.locator(".floating-feedback").filter({ visible: true }).filter({
    has: page.locator(".floating-feedback-title")
      .getByText(/^收藏汽水音乐[，,]\s*随时回来创作吧[～~]?$/u),
  });
  if (await reminder.count() !== 1) return;
  const confirm = reminder.getByRole("button", { name: "我知道了", exact: true }).filter({ visible: true });
  const close = reminder.locator('.floating-feedback-close-button[aria-label="关闭"]').filter({ visible: true });
  const button = await confirm.count() === 1 ? confirm : close;
  if (await button.count() !== 1 || !await button.isEnabled()) return;
  guard();
  await button.click({ timeout: 2500 });
  await reminder.waitFor({ state: "hidden", timeout: 2500 });
  guard();
}

async function dismissReleaseNotice(page: Page, guard: Guard) {
  if (!completePublishRoute(page)) return;
  const notice = page.locator('.douyin-music-modal-content[role="dialog"][aria-modal="true"]')
    .filter({ visible: true })
    .filter({ has: page.getByRole("heading", { name: /^数据中心上新啦[！!]?$/u }) });
  if (await notice.count() !== 1) return;

  const close = notice.getByRole("button", { name: "close", exact: true }).filter({ visible: true });
  const dismiss = await close.count() === 1 && await close.isEnabled() ? close
    : notice.getByRole("button", { name: "知道了", exact: true }).filter({ visible: true });
  if (await dismiss.count() !== 1 || !await dismiss.isEnabled()) return;
  guard();
  await dismiss.click({ timeout: 2500 });
  await notice.waitFor({ state: "hidden", timeout: 2500 });
  guard();
}

async function waitForPointer(page: Page, locator: Locator, guard: Guard, code: string) {
  await waitFor(guard, async () => {
    await dismissBookmarkReminder(page, guard);
    await dismissReleaseNotice(page, guard);
    try {
      await locator.click({ trial: true, timeout: 800 });
      return true;
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    }
  }, readyTimeout, code);
}

async function setSwitch(control: Locator, checked: boolean, guard: Guard, code: string, target = control) {
  const readChecked = async () => {
    const count = await control.count();
    if (count > 1) throw Error(code);
    if (count === 1 && await control.isEnabled({ timeout: readyTimeout }))
      return control.isChecked({ timeout: readyTimeout });
  };
  if (await waitFor(guard, readChecked, readyTimeout, code) === checked) return;
  await click(target, guard, code);
  await waitFor(guard, async () => await readChecked() === checked ? true : undefined, readyTimeout, code);
}

async function selectQishuiModel(page: Page, model: NonNullable<QishuiStudioInput["model"]>, guard: Guard) {
  const unavailable = "QISHUI_STUDIO_MODEL_UNAVAILABLE";
  const select = page.getByTestId("model-select").filter({ visible: true });
  await ready(select, guard, unavailable);
  const selectedText = select.locator(".semi-select-selection-text");
  const hasSelection = async () => {
    if (await select.getAttribute("aria-expanded") === "true") return;
    const label = await selectedText.count() === 1 ? selectedText : select;
    return (await label.innerText()).trim() === model ? true : undefined;
  };
  if (await hasSelection()) return;
  if (await select.getAttribute("aria-expanded") !== "true") await click(select, guard, unavailable);

  const auto = page.getByRole("switch", { name: "自动选择模型", exact: true }).filter({ visible: true });
  const menu = await waitFor(guard, async () => {
    const id = await select.getAttribute("aria-controls");
    if (id && /^[\w.:-]+$/u.test(id)) {
      const list = page.getByRole("listbox").and(page.locator(`[id="${id}"]`)).filter({ visible: true });
      if (await list.isVisible()) return { list };
    }
    if (await auto.isVisible()) return { list: undefined };
  }, readyTimeout, unavailable);
  const exactName = page.getByText(model, { exact: true });
  if (menu.list) {
    const option = menu.list.getByRole("option", { name: model, exact: true })
      .or(menu.list.getByRole("option").filter({ has: exactName }));
    await click(option, guard, unavailable);
  } else {
    await setSwitch(auto, false, guard, unavailable);
    if (!await auto.isVisible()) await click(select, guard, unavailable);
    const option = page.getByTestId(/^model-option-/u).filter({ visible: true }).filter({ has: exactName });
    await click(option, guard, unavailable);
  }
  await waitFor(guard, hasSelection, readyTimeout, unavailable);
}

export async function prepareQishuiCreation(page: Page, input: QishuiStudioInput, settings: QishuiStudioSettings, check: Guard) {
  const guard = () => {
    check();
    if (qishuiLoginRoute(page)) throw Error("QISHUI_STUDIO_LOGIN_REQUIRED");
    if (!studioRoute(page)) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
  };
  try {
    await configureQishuiCreation(page, input, settings, guard);
  } catch (error) {
    guard();
    // The official page can replace the initial document before its controls finish loading.
    if (!(error instanceof Error) || !/execution context was destroyed|cannot find context with specified id|frame was detached/iu.test(error.message))
      throw error;
    await configureQishuiCreation(page, input, settings, guard);
  }
  return guard;
}

async function configureQishuiCreation(page: Page, input: QishuiStudioInput, settings: QishuiStudioSettings, guard: Guard) {
  const classic = page.getByRole("button", { name: "经典创作模式", exact: true }).filter({ visible: true });
  let openedClassic = false;
  const readinessTimeout = "QISHUI_STUDIO_CREATION_READY_TIMEOUT";
  try {
    await waitFor(guard, async () => {
      if (await isQishuiLoginPage(page)) throw Error("QISHUI_STUDIO_LOGIN_REQUIRED");
      const controls = modeControl(page);
      const controlCount = await controls.count();
      if (controlCount > 1) throw Error("QISHUI_STUDIO_CREATION_PANEL_AMBIGUOUS");
      if (controlCount === 1) return true;

      const entryCount = await classic.count();
      if (entryCount > 1) throw Error("QISHUI_STUDIO_CREATION_ENTRY_AMBIGUOUS");
      if (!openedClassic && entryCount === 1 && await classic.getAttribute("aria-current") !== "page") {
        await dismissBookmarkReminder(page, guard);
        await click(classic, guard, "QISHUI_STUDIO_CREATION_ENTRY_CLICK_FAILED");
        openedClassic = true;
      }
    }, readyTimeout, readinessTimeout);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== readinessTimeout) throw error;
    guard();
    if (await isQishuiLoginPage(page)) throw Error("QISHUI_STUDIO_LOGIN_REQUIRED");
    const [controlCount, entryCount, loading] = await Promise.all([
      modeControl(page).count(),
      classic.count(),
      page.evaluate(() => document.readyState !== "complete").catch(() => true)
        .then(async documentLoading => documentLoading || await page.locator(
          '[aria-busy="true"], [role="progressbar"], .semi-spin, [data-testid*="loading"]',
        ).filter({ visible: true }).count() > 0),
    ]);
    if (controlCount > 1) throw Error("QISHUI_STUDIO_CREATION_PANEL_AMBIGUOUS");
    if (entryCount > 1) throw Error("QISHUI_STUDIO_CREATION_ENTRY_AMBIGUOUS");
    if (loading) throw Error("QISHUI_STUDIO_PAGE_LOADING_TIMEOUT");
    if (openedClassic || entryCount === 1) throw Error("QISHUI_STUDIO_CREATION_PANEL_TIMEOUT");
    throw Error("QISHUI_STUDIO_CREATION_ENTRY_MISSING");
  }
  await dismissBookmarkReminder(page, guard);
  const modeUnavailable = "QISHUI_STUDIO_MODE_UNAVAILABLE";
  const inspiration = page.locator('textarea[placeholder^="输入你的灵感"], textarea[class*="inspiration-textarea-"]')
    .filter({ visible: true });
  const style = page.getByTestId("style-prompt-textarea").filter({ visible: true });
  const simple = input.creationMode === "inspiration";
  const [selectedForm, otherForm] = simple ? [inspiration, style] : [style, inspiration];
  const button = modeControl(page).getByTestId(simple ? "inspiration-mode-button" : "advanced-mode-button")
    .filter({ visible: true });
  const active = modeControl(page).getByRole("button").and(page.locator(
    '[aria-selected="true"], [aria-pressed="true"], [class*="aiMusicCreationModeButtonsActive-"]',
  ));
  const modeState = async () => {
    const count = await active.count();
    if (count === 1) return await active.and(button).count() === 1 ? "selected" : "other";
    if (count) return;
    const fields = await selectedForm.count(), otherFields = await otherForm.count();
    if (fields && !otherFields) return "selected";
    if (otherFields && !fields) return "other";
  };
  const modeReady = async () => await modeState() === "selected" && await selectedForm.count() > 0;
  let clicks = 0, retryAt = 0;
  await waitFor(guard, async () => {
    const state = await modeState();
    if (state === "selected" && await selectedForm.count() > 0) return true;
    // An active mode can appear before its editor mounts. Only click when the other mode is active.
    if (state === "other" && clicks < 2 && Date.now() >= retryAt && await button.count() === 1 && await button.isEnabled()) {
      await click(button, guard, modeUnavailable);
      clicks++;
      retryAt = Date.now() + 1500;
    }
  }, readyTimeout, modeUnavailable);
  const pure = settings.songType === "instrumental";
  const pureToggle = page.getByTestId("pure-music-switch-toggle").filter({ visible: true });
  const pureState = pureToggle.getByRole("switch", { includeHidden: true });
  const pureMusicUnavailable = "QISHUI_STUDIO_PURE_MUSIC_UNVERIFIED";
  const setPureMusic = async () => {
    await ready(pureToggle, guard, pureMusicUnavailable);
    const semiSwitch = pureToggle.and(page.locator(".semi-switch"));
    await setSwitch(pureState, pure, guard, pureMusicUnavailable, await semiSwitch.count() === 1 ? semiSwitch : pureState);
  };

  // Configure the switch before filling the editor, which may be remounted by mode changes.
  if (simple) await setPureMusic();

  if (input.model) {
    await selectQishuiModel(page, input.model, guard);
    await waitFor(guard, async () => await modeReady() ? true : undefined, readyTimeout, modeUnavailable);
  }

  if (simple) {
    if (input.model) await waitFor(guard, async () => {
      if (await pureState.count() === 1 && await pureState.isChecked({ timeout: readyTimeout }) === pure) return true;
    }, readyTimeout, pureMusicUnavailable);
    const code = "QISHUI_STUDIO_INSPIRATION_UNVERIFIED";
    const prompt = input.inspiration.replace(/\r\n?/gu, "\n");
    await fillCreationField(inspiration, prompt, guard, code);
    await waitFor(guard, async () => await inspiration.inputValue({ timeout: readyTimeout }) === prompt ? true : undefined,
      readyTimeout, code);
  } else {
    const explicitInstrumental = await pureToggle.isVisible();
    if (explicitInstrumental) await setPureMusic();
    const lyrics = page.getByTestId("lyric-editor").locator('[contenteditable="true"]').filter({ visible: true });
    const lyricCode = "QISHUI_STUDIO_LYRICS_UNVERIFIED";
    if (!pure) {
      await fillCreationField(lyrics, input.lyrics.replace(/\r\n?/gu, "\n"), guard, lyricCode);
      const normalized = (text: string) => text.replace(/\s+/gu, " ").trim();
      await waitFor(guard, async () => normalized(await lyrics.innerText({ timeout: readyTimeout })) === normalized(input.lyrics)
        ? true : undefined, readyTimeout, lyricCode);
    } else if (await lyrics.count()) {
      await fillCreationField(lyrics, "", guard, lyricCode);
    }
    const styleText = (pure && !explicitInstrumental ? input.style + qishuiInstrumentalStyleSuffix : input.style).replace(/\r\n?/gu, "\n");
    if (styleText.length > qishuiPromptLimit) throw Error("QISHUI_STYLE_TOO_LONG");
    const styleCode = "QISHUI_STUDIO_STYLE_UNVERIFIED";
    await fillCreationField(style, styleText, guard, styleCode);
    await waitFor(guard, async () => await style.inputValue({ timeout: readyTimeout }) === styleText ? true : undefined,
      readyTimeout, styleCode);
    if (!pure) {
      const gender = page.locator('[class*="genderSection-"]')
        .filter({ has: page.getByText("人声性别", { exact: true }) });
      const voice = gender.locator('[class*="genderOption-"], [role="radio"]')
        .filter({ hasText: settings.voice === "male" ? /^男声$/u : /^女声$/u, visible: true });
      const code = "QISHUI_STUDIO_VOICE_UNVERIFIED";
      await ready(voice, guard, code);
      const selected = () => voice.evaluate(node => node.getAttribute("aria-checked") === "true" ||
        (node.getAttribute("class") ?? "").split(/\s+/u).some(name => /^(?:genderOption)?(?:selected|active|checked)(?:[-_]|$)/iu.test(name)));
      if (!await selected()) await click(voice, guard, code);
      await waitFor(guard, async () => await selected() ? true : undefined, readyTimeout, code);
    }
  }
}

async function readCards(page: Page) {
  return page.locator(cards).evaluateAll(nodes =>
    nodes.map(node => ({
      id: node.getAttribute("data-library-material-id") ?? "",
      title: node.getAttribute("data-title")?.trim() ?? "",
      duration: Number(node.getAttribute("data-duration") ?? NaN),
      ready: !!node.getAttribute("data-vid"),
      visible: node.getClientRects().length > 0,
    })));
}

const batchId = (id: string) => /^([0-9]+)_[0-9]+$/u.exec(id)?.[1];
const pendingCard = (row: { ready: boolean; duration: number }) => !row.ready && row.duration === 0;

export async function generateQishuiCandidate(page: Page, guard: Guard, dispatched: () => void | Promise<void>) {
  const submit = await ready(page.getByTestId("create-song-button"), guard, "QISHUI_GENERATE_UNAVAILABLE");
  const library = page.getByRole("button", { name: "来自PC", exact: true }).filter({ visible: true });
  const emptyLibrary = page.getByText("期待你的作品", { exact: true }).filter({ visible: true });
  await waitFor(guard, async () => {
    if (await page.getByText(/今日生成次数已达上限\s*[，,]\s*明日0点左右重置/u).filter({ visible: true }).count())
      throw Error("QISHUI_GENERATION_DAILY_LIMIT");
    if (await library.count() === 1 || await emptyLibrary.count() === 1 && !await page.locator(cards).filter({ visible: true }).count())
      return true;
  }, readyTimeout, "QISHUI_GENERATE_UNAVAILABLE");
  const existing = await readCards(page);
  if (existing.some(row => row.visible && pendingCard(row)) ||
    await page.getByText(/^\d+\/2首歌曲生成中/u).filter({ visible: true }).count())
    throw Error("QISHUI_GENERATION_ALREADY_RUNNING");
  const baseline = new Set(existing.map(row => batchId(row.id)));
  let lastButtonFailure: "not-ready" | "obscured" = "obscured";
  let hoveredPoint: PointerPoint | undefined;
  let previousBounds: { x: number; y: number; width: number; height: number } | undefined;
  let stableBoundsSamples = 0;
  await waitFor(guard, async () => {
    if (await page.getByText(/今日生成次数已达上限\s*[，,]\s*明日0点左右重置/u).filter({ visible: true }).count())
      throw Error("QISHUI_GENERATION_DAILY_LIMIT");
    await submit.scrollIntoViewIfNeeded({ timeout: readyTimeout });
    guard();
    await dismissBlockingRecommendationSurvey(page, submit);
    const check = await findGenerateButtonPoints(submit, hoveredPoint);
    if (check.state === "not-ready") {
      lastButtonFailure = "not-ready";
      return;
    }
    if (check.points.length === 0) {
      lastButtonFailure = "obscured";
      hoveredPoint = undefined;
      previousBounds = check.bounds;
      stableBoundsSamples = 0;
      return;
    }
    const point = (hoveredPoint && check.points.find(candidate =>
      Math.abs(candidate.x - hoveredPoint!.x) < 0.75 && Math.abs(candidate.y - hoveredPoint!.y) < 0.75))
      ?? check.points[0];
    if (!hoveredPoint || Math.abs(point.x - hoveredPoint.x) >= 0.75 || Math.abs(point.y - hoveredPoint.y) >= 0.75) {
      await page.mouse.move(point.x, point.y);
      guard();
      hoveredPoint = point;
      previousBounds = check.bounds;
      stableBoundsSamples = 0;
      return;
    }
    if (!sameGenerateButtonBounds(previousBounds, check.bounds)) {
      previousBounds = check.bounds;
      stableBoundsSamples = 0;
      return;
    }
    stableBoundsSamples++;
    // Keep one hit-tested point under the pointer while hover styles settle.
    if (stableBoundsSamples < 2) return;
    // Recheck the exact screen point after the hover has settled. Clicking that
    // same point avoids Playwright's second actionability trial, which used to
    // move/re-evaluate the pointer after the page's hover animation began.
    const finalCheck = await findGenerateButtonPoints(submit, point);
    if (finalCheck.points.length === 0 || !sameGenerateButtonBounds(check.bounds, finalCheck.bounds)) {
      lastButtonFailure = finalCheck.state === "not-ready" ? "not-ready" : "obscured";
      hoveredPoint = undefined;
      previousBounds = finalCheck.bounds;
      stableBoundsSamples = 0;
      return;
    }
    guard();
    await dispatched();
    guard();
    const dispatchCheck = await findGenerateButtonPoints(submit, point);
    if (dispatchCheck.points.length === 0 || !sameGenerateButtonBounds(finalCheck.bounds, dispatchCheck.bounds)) {
      lastButtonFailure = dispatchCheck.state === "not-ready" ? "not-ready" : "obscured";
      hoveredPoint = undefined;
      previousBounds = dispatchCheck.bounds;
      stableBoundsSamples = 0;
      return;
    }
    guard();
    await page.mouse.click(point.x, point.y);
    return true;
  }, readyTimeout, "QISHUI_GENERATE_BUTTON_OBSCURED").catch(error => {
    if (!(error instanceof Error) || error.message !== "QISHUI_GENERATE_BUTTON_OBSCURED") throw error;
    if (lastButtonFailure === "not-ready") throw Error("QISHUI_GENERATE_UNAVAILABLE");
    throw error;
  });
  let generationBatch: string | undefined;
  let pairIds: string[] | undefined;
  const pair = await waitFor(guard, async () => {
    const dailyLimit = page.getByText(/今日生成次数已达上限\s*[，,]\s*明日0点左右重置/u).filter({ visible: true });
    if (await dailyLimit.count()) throw Error("QISHUI_GENERATION_DAILY_LIMIT");
    const rows = (await readCards(page)).filter(row => row.visible);
    // A list refresh can reveal completed works absent from the original DOM.
    // Establish ownership from a new pending batch, not from those newly visible rows.
    for (const row of rows.filter(pendingCard)) {
      const group = batchId(row.id);
      if (!group || baseline.has(group)) continue;
      if (generationBatch && group !== generationBatch) throw Error("QISHUI_GENERATION_AMBIGUOUS");
      generationBatch = group;
    }
    if (!generationBatch) return;
    const candidates = rows.filter(row => batchId(row.id) === generationBatch);
    const ids = [...new Set(candidates.map(row => row.id))].sort();
    if (ids.length > 2) throw Error("QISHUI_GENERATION_AMBIGUOUS");
    if (ids.length !== 2 || candidates.length !== 2) return;
    if (pairIds && ids.some((id, index) => id !== pairIds?.[index])) throw Error("QISHUI_GENERATION_AMBIGUOUS");
    pairIds = ids;
    if (candidates.every(row => row.ready && row.duration > 0 && row.title && row.title !== "未命名歌曲")) return candidates;
  }, 15 * 60_000, "QISHUI_GENERATION_TIMEOUT");
  return pair[randomInt(pair.length)];
}

function releaseButtonPoint(locator: Locator, hoveredPoint?: PointerPoint) {
  return locator.evaluateAll((nodes, hoveredPoint) => {
    if (nodes.length !== 1) return;
    const button = nodes[0];
    if (button.closest(':disabled, [aria-disabled="true"], [inert]') || button.getAttribute("data-ready") === "false") return;
    const hitsButton = ({ x, y }: PointerPoint) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !button.contains(hit)) return false;
      const control = hit.closest('button, a, input, [role="button"], [role="link"]');
      return !control || control === button || !button.contains(control);
    };
    if (hoveredPoint) return hitsButton(hoveredPoint) ? hoveredPoint : undefined;
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
    const { left, top, width, height } = button.getBoundingClientRect();
    return [.5, .25, .75].map(ratio => ({ x: left + width * ratio, y: top + height / 2 })).find(hitsButton);
  }, hoveredPoint);
}

function findGenerateButtonPoints(locator: Locator, preferredPoint?: PointerPoint) {
  return locator.evaluateAll((nodes, preferredPoint) => {
    if (nodes.length !== 1) return { state: "not-ready" as const, points: [] as PointerPoint[], bounds: undefined };
    const button = nodes[0];
    if (button.closest(':disabled, [aria-disabled="true"], [inert]') || button.getAttribute("data-ready") === "false")
      return { state: "not-ready" as const, points: [] as PointerPoint[], bounds: undefined };
    const { left, top, width, height } = button.getBoundingClientRect();
    const bounds = { x: left, y: top, width, height };
    if (width <= 0 || height <= 0 || left >= innerWidth || top >= innerHeight || left + width <= 0 || top + height <= 0)
      return { state: "not-ready" as const, points: [] as PointerPoint[], bounds };
    const ratios: Array<[number, number]> = [
      [.5, .5], [.35, .5], [.65, .5], [.15, .5], [.85, .5], [.5, .25], [.5, .75],
      [.35, .25], [.65, .25], [.15, .25], [.85, .25], [.35, .75], [.65, .75], [.15, .75], [.85, .75],
    ];
    const hitsButton = ({ x, y }: PointerPoint) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !button.contains(hit)) return false;
      const control = hit.closest('button, a, input, [role="button"], [role="link"]');
      return !control || control === button || !button.contains(control);
    };
    const points = preferredPoint && hitsButton(preferredPoint) ? [preferredPoint] :
      ratios.map(([x, y]) => ({ x: left + width * x, y: top + height * y })).filter(hitsButton);
    return { state: points.length ? "ready" as const : "obscured" as const, points, bounds };
  }, preferredPoint);
}

function sameGenerateButtonBounds(first: { x: number; y: number; width: number; height: number } | undefined,
  second: { x: number; y: number; width: number; height: number } | undefined) {
  return !!first && !!second && Math.abs(first.x - second.x) < 0.75 && Math.abs(first.y - second.y) < 0.75 &&
    Math.abs(first.width - second.width) < 0.75 && Math.abs(first.height - second.height) < 0.75;
}

async function dismissBlockingRecommendationSurvey(page: Page, button: Locator) {
  const prompt = page.getByText(/你愿意向音乐创作者及爱好者推荐我们的AI工具吗/u).filter({ visible: true });
  if (await prompt.count() !== 1) return;
  const survey = page.locator(".athena-survey-widget").filter({ has: prompt });
  if (await survey.count() !== 1 || !await survey.isVisible()) return;
  const bounds = await button.boundingBox();
  if (!bounds) return;
  const blocksButton = await survey.evaluate((widget, bounds) => {
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    const hit = document.elementFromPoint(x, y);
    const rect = widget.getBoundingClientRect();
    return !!hit && widget.contains(hit) && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }, bounds);
  if (!blocksButton) return;

  const close = survey.locator(".athena-widget-close-icon").filter({ visible: true });
  if (await close.count() !== 1) return;
  const closeBounds = await close.boundingBox();
  const surveyBounds = await survey.boundingBox();
  if (!closeBounds || !surveyBounds || closeBounds.width <= 0 || closeBounds.height <= 0 ||
    closeBounds.y > surveyBounds.y + surveyBounds.height * .3 ||
    closeBounds.x + closeBounds.width < surveyBounds.x + surveyBounds.width * .7) return;
  await close.click({ timeout: 2500 });
  await survey.waitFor({ state: "hidden", timeout: 5000 });
}

function waitForReleaseButton(page: Page, button: Locator, guard: Guard, code: string) {
  return waitFor(guard, async () => {
    await dismissBookmarkReminder(page, guard);
    await dismissReleaseNotice(page, guard);
    if (await button.count() > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
    await dismissBlockingRecommendationSurvey(page, button);
    const point = await releaseButtonPoint(button);
    if (!point) return;
    await page.mouse.move(point.x, point.y);
    return releaseButtonPoint(button, point);
  }, readyTimeout, code);
}

async function openReleaseSettings(page: Page, range: Locator, guard: Guard) {
  const unavailable = "QISHUI_RELEASE_SETTINGS_UNAVAILABLE";
  const nav = releaseSettingsNav(page);
  const panel = releaseSettingsPanel(page);
  const collapsedToggle = panel.locator('button[data-section-toggle="authInfo"]').filter({ visible: true });
  const clips = panel.locator("[data-clips-slot]");
  let clicked = false;
  try {
    await waitFor(guard, async () => {
      await dismissBookmarkReminder(page, guard);
      await dismissReleaseNotice(page, guard);
      const count = await range.count();
      if (count > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
      if (count === 1) return true;
      if (clicked) return;
      const controls = [nav];
      // Only toggle the section when the site exposes a collapsed state.
      if (await collapsedToggle.count() === 1) {
        const expanded = await collapsedToggle.getAttribute("aria-expanded");
        if (expanded === "false" || expanded === null && await clips.count() === 1 && !await clips.isVisible())
          controls.push(collapsedToggle);
      }
      for (const control of controls) {
        if (await control.count() !== 1) continue;
        await dismissBlockingRecommendationSurvey(page, control);
        const point = await releaseButtonPoint(control);
        if (!point) continue;
        await page.mouse.move(point.x, point.y);
        guard();
        if (await range.count() || !await releaseButtonPoint(control, point)) return;
        await page.mouse.click(point.x, point.y);
        clicked = true;
        break;
      }
    }, releasePageTimeout, unavailable);
  } catch (error) {
    if (clicked && error instanceof Error && error.message === unavailable)
      throw Error("QISHUI_RELEASE_SETTINGS_PANEL_UNVERIFIED");
    throw error;
  }
}

function findCandidatePoint(row: Locator, title: string, hoveredPoint?: PointerPoint) {
  return row.evaluateAll((nodes, { title, hoveredPoint, cards }) => {
    // Pending and completed rows can briefly coexist as the library refreshes.
    if (nodes.length !== 1) return;
    const card = nodes[0];
    if (card.getAttribute("data-title")?.trim() !== title || !card.getAttribute("data-vid") ||
      !(Number(card.getAttribute("data-duration")) > 0) || card.closest('[disabled], [aria-disabled="true"], [inert]')) return;
    const safe = ({ x, y }: PointerPoint) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit.closest(cards) !== card) return false;
      const action = hit.closest('button, a, input, [role="button"], [role="link"], [data-dropdown-trigger-id], ' +
        '[class*="coverWrapper-"], [class*="buttonsWrapper-"]');
      return !action || action === card || !card.contains(action);
    };
    if (hoveredPoint) return safe(hoveredPoint) ? hoveredPoint : undefined;

    card.scrollIntoView({ block: "nearest", inline: "nearest" });
    const point = (area: Element, xRatio: number, yRatio: number) => {
      const bounds = area.getBoundingClientRect();
      return { x: bounds.left + bounds.width * xRatio, y: bounds.top + bounds.height * yRatio };
    };
    const titleRow = card.querySelector('[class*="titleRow-"]');
    const text = card.querySelector('[class*="textWrapper-"]');
    const positions = [
      ...(titleRow ? [point(titleRow, .5, .5), point(titleRow, .2, .5)] : []),
      ...(text ? [point(text, .2, .8)] : []),
      point(card, .5, .5), point(card, .3, .5), point(card, .6, .7),
    ];
    return positions.find(safe);
  }, { title, hoveredPoint, cards });
}

export async function openQishuiCandidateRelease(page: Page, candidate: { id: string; title: string },
  guard: Guard, check: Guard, trackPage: (page: Page) => void) {
  const unavailable = "QISHUI_CANDIDATE_UNAVAILABLE";
  if (!batchId(candidate.id)) throw Error(unavailable);
  const row = page.locator('[data-library-material-id="' + candidate.id + '"]').filter({ visible: true });
  const point = await waitFor(guard, async () => {
    await dismissBookmarkReminder(page, guard);
    const position = await findCandidatePoint(row, candidate.title);
    if (!position) return;
    await page.mouse.move(position.x, position.y);
    // Recheck after hover, which may reveal play or overflow controls.
    return findCandidatePoint(row, candidate.title, position);
  }, readyTimeout, unavailable);
  guard();
  await page.mouse.click(point.x, point.y);
  guard();
  const details = page.locator('[class*="detailPanel-"]').filter({ visible: true })
    .filter({ has: page.getByText("歌曲详情", { exact: true }) })
    .filter({ has: page.locator('[class*="infoTitle-"]').filter({ visible: true })
      .and(page.getByText(candidate.title, { exact: true })) });
  const release = details.getByRole("button", { name: "发行全曲", exact: true })
    .or(details.getByRole("link", { name: "发行全曲", exact: true }))
    .filter({ visible: true });
  const releasePoint = await waitForReleaseButton(page, release, guard, "QISHUI_RELEASE_ENTRY_UNAVAILABLE");
  const popups = new Set<Page>();
  const collectPopup = (popup: Page) => { popups.add(popup); };
  page.on("popup", collectPopup);
  try {
    guard();
    await page.mouse.click(releasePoint.x, releasePoint.y);
    const targetPage = await waitFor(check, async () => {
      const targets: Page[] = [];
      for (const target of [page, ...popups]) {
        if (completePublishRoute(target) && await releaseHasTitle(target, candidate.title)) targets.push(target);
      }
      if (targets.length > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
      return targets[0];
    }, releasePageTimeout, "QISHUI_RELEASE_PAGE_UNVERIFIED");
    if (targetPage !== page) trackPage(targetPage);
    await dismissReleaseNotice(targetPage, check);
    return targetPage;
  } catch (error) {
    if (error instanceof Error && error.message === "QISHUI_RELEASE_PAGE_UNVERIFIED") {
      const pending = [...popups].filter(completePublishRoute);
      if (pending.length === 1) trackPage(pending[0]);
    }
    throw error;
  } finally {
    page.off("popup", collectPopup);
  }
}

async function releaseHasTitle(page: Page, title: string) {
  const songsPanel = page.locator('[data-step-panel="songs"]');
  if (await songsPanel.count()) {
    // The official release page keeps the prefilled song fields mounted in the collapsed upload section.
    const titles = await songsPanel.locator('[data-song] [data-field^="songs."][data-field$=".title"] input')
      .evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).value.trim()));
    return titles.length === 1 && titles[0] === title;
  }
  const titleInputs = page.locator('input[maxlength="200"]:visible')
    .or(page.getByRole("textbox", { name: "歌曲标题*", exact: true })).filter({ visible: true });
  const values = await titleInputs.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).value.trim()));
  return values.filter(value => value === title).length === 1;
}

async function assertTitle(page: Page, title: string) {
  if (!await releaseHasTitle(page, title)) throw Error("QISHUI_RELEASE_SONG_MISMATCH");
}

async function assertPrefilledSongValid(page: Page) {
  if (!astraReleaseRoute(page) ||
    !await page.locator('[data-step-nav] button[data-nav-step="songs"][data-status="error"]').count()) return;
  // The site marks the upload step as invalid even when the audio alert is empty
  // and its prefilled fields are in a collapsed section.
  const audioAlert = page.locator(
    '[data-step-panel="songs"] [data-song] [data-field^="songs."][data-field$=".audios"] [role="alert"]',
  );
  if (await audioAlert.count()) throw Error("QISHUI_RELEASE_PREFILLED_AUDIO_INVALID");
  throw Error("QISHUI_RELEASE_PREFILLED_SONG_INVALID");
}

async function readTerms(page: Page) {
  const dialog = authorizationDialog(page).filter({ visible: true });
  if (await dialog.count() !== 1) return;
  const link = dialog.getByText("《汽水音乐合作平台授权协议》", { exact: true }).filter({ visible: true });
  if (await link.count() !== 1) return;
  const terms = await dialog.locator("#douyin-music-modal-body").filter({ visible: true })
    .evaluateAll(nodes => nodes.length === 1 ? (nodes[0] as HTMLElement).innerText.trim() : undefined);
  if (terms && terms.length <= 20_000) return terms;
}

async function assertReleaseOptions(page: Page, settings: QishuiStudioSettings) {
  const label = regionLabel(settings.region);
  const range = regionControl(page);
  const current = await range.innerText({ timeout: 2500 });
  if (typeof label === "string" ? current.trim() !== label : !label.test(current.trim()))
    throw Error("QISHUI_REGION_UNVERIFIED");
  const link = noLink(page);
  if (await homeLinks(page).getByRole("radio").count()) {
    if (await link.count() !== 1 || !await link.isChecked()) throw Error("QISHUI_HOME_LINK_UNVERIFIED");
  } else if (settings.region === "global") throw Error("QISHUI_HOME_LINK_UNVERIFIED");
}

async function waitForReleaseData(page: Page, title: string, guard: Guard, publish?: Locator) {
  const clips = page.locator('[data-settings-card="clips"] [data-clips-slot]');
  const astra = astraReleaseRoute(page);
  if (!astra && !await clips.count()) return;
  const songTitle = page.getByText(title, { exact: true });
  const fullAudio = page.locator('[data-step-panel="songs"] [data-audio-row="full"]').filter({ has: songTitle });
  const matchingClip = clips.locator('[data-audio-row="clips"] [data-variant="filled"]')
    .filter({ has: songTitle, visible: true });
  // The prefilled full track can stay collapsed. Both cards replace their
  // progress indicator with the play icon when the media is ready.
  const playIcon = ".CB0O9 > svg.yT8Of";
  const audioSections = fullAudio.or(clips);
  const audioLoading = audioSections.locator('.CB0O9 > .D91e_, .if_yu, [aria-busy="true"], [role="progressbar"]')
    .or(audioSections.and(page.locator('[aria-busy="true"]')));
  const loading = page.locator('.douyin-music-spin:not(.douyin-music-spin-hidden), ' +
    '[data-step-panel="authInfo"][aria-busy="true"], [data-settings-card="clips"][aria-busy="true"], [data-clips-slot][aria-busy="true"]')
    .filter({ visible: true });
  await waitFor(guard, async () => {
    await dismissReleaseNotice(page, guard);
    if (await loading.count() || !await matchingClip.count()) return;
    if (astra && (await fullAudio.locator(playIcon).count() !== 1 || !await matchingClip.locator(playIcon).count() ||
      await audioLoading.count())) return;
    if (!publish) return true;
    if (await publish.count() !== 1) return;
    const readyState = await publish.getAttribute("data-ready");
    if ((astra || readyState !== null) && readyState !== "true") return;
    if (await publish.isEnabled()) return true;
  }, releaseDataTimeout, "QISHUI_RELEASE_DATA_TIMEOUT");
}

export async function prepareQishuiAuthorization(page: Page, title: string, settings: QishuiStudioSettings,
  check: Guard, progress?: ReleaseProgress) {
  const guard = () => {
    check();
    if (!completePublishRoute(page)) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
  };
  await dismissReleaseNotice(page, guard);
  await waitFor(guard, async () => {
    if (await releaseHasTitle(page, title)) return true;
  }, readyTimeout, "QISHUI_RELEASE_SONG_MISMATCH");
  const range = regionControl(page);
  if (astraReleaseRoute(page)) {
    progress?.("opening-release-settings");
    await openReleaseSettings(page, range, guard);
  }
  const publish = page.getByRole("button", { name: "发布歌曲", exact: true }).filter({ visible: true });
  progress?.("waiting-release-data");
  await waitForReleaseData(page, title, guard);
  await assertTitle(page, title);
  await assertPrefilledSongValid(page);
  await ready(range, guard, "QISHUI_RELEASE_PAGE_UNVERIFIED");
  progress?.("filling-release");
  await dismissBookmarkReminder(page, guard);
  const label = regionLabel(settings.region);
  const current = (await range.innerText({ timeout: 2500 })).trim();
  if (typeof label === "string" ? current !== label : !label.test(current)) {
    await waitForPointer(page, range, guard, "QISHUI_REGION_UNVERIFIED");
    await click(range, guard);
    const candidates = page.getByRole("listbox").filter({ visible: true })
      .getByText(label, { exact: true });
    await waitForPointer(page, candidates, guard, "QISHUI_REGION_UNVERIFIED");
    await click(candidates, guard);
  }
  const links = homeLinks(page);
  if (settings.region === "global" || await links.getByRole("radio").count()) {
    const radio = await ready(noLink(page), guard, "QISHUI_HOME_LINK_UNVERIFIED");
    if (!await radio.isChecked()) {
      const option = links.getByText("不关联", { exact: true });
      await waitForPointer(page, option, guard, "QISHUI_HOME_LINK_UNVERIFIED");
      await click(option, guard);
    }
  }

  await waitForReleaseData(page, title, guard, publish);
  const publishPoint = await waitForReleaseButton(page, publish, guard, "QISHUI_RELEASE_PUBLISH_UNAVAILABLE");
  await assertReleaseOptions(page, settings);
  await assertTitle(page, title);
  await assertPrefilledSongValid(page);
  guard();
  if (!await releaseButtonPoint(publish, publishPoint)) throw Error("QISHUI_RELEASE_PUBLISH_UNAVAILABLE");
  await page.mouse.click(publishPoint.x, publishPoint.y);
  progress?.("waiting-authorization");
  const timeoutReason = "QISHUI_AUTHORIZATION_DIALOG_TIMEOUT";
  try {
    return await waitFor(guard, () => readTerms(page), authorizationDialogTimeout, timeoutReason);
  } catch (error) {
    if (error instanceof Error && error.message === timeoutReason) {
      guard();
      const terms = await readTerms(page);
      if (terms) return terms;
      // A pending publish can temporarily mark the audio invalid while the
      // site prepares authorization. Diagnose the final state on timeout.
      if (!await authorizationDialog(page).isVisible()) await assertPrefilledSongValid(page);
    }
    throw error;
  }
}

export async function authorizeQishuiRelease(page: Page, title: string, terms: string, settings: QishuiStudioSettings,
  check: Guard, dispatched: () => void | Promise<void>) {
  const guard = () => {
    check();
    if (!qishuiPage(page)) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
  };
  const dialog = authorizationDialog(page);
  const verify = async () => {
    guard();
    await assertTitle(page, title);
    await assertReleaseOptions(page, settings);
    if (await readTerms(page) !== terms)
      throw Error("QISHUI_AUTHORIZATION_CHANGED");
  };
  await verify();
  const consentLabel = /我已阅读并理解/u;
  const consent = dialog.getByRole("checkbox", { name: consentLabel });
  await ready(consent, guard, "QISHUI_AUTHORIZATION_UNVERIFIED");
  if (!await consent.isChecked()) {
    const box = dialog.locator(".douyin-music-checkbox")
      .filter({ has: page.getByRole("checkbox", { name: consentLabel }) })
      .locator(".douyin-music-checkbox-inner-display").filter({ visible: true });
    const control = await box.count() ? box : dialog.getByText(consentLabel).filter({ visible: true });
    await click(control, guard, "QISHUI_AUTHORIZATION_UNVERIFIED");
    await waitFor(guard, async () => await consent.isChecked() ? true : undefined,
      readyTimeout, "QISHUI_AUTHORIZATION_UNVERIFIED");
  }
  const accept = await ready(dialog.getByRole("button", { name: "同意授权", exact: true }), guard);
  await verify();
  await dispatched();
  await verify();
  await accept.click({ timeout: readyTimeout });
  await waitFor(() => {
    check();
    if (!qishuiPage(page)) throw Error("QISHUI_RELEASE_RECEIPT_UNKNOWN");
  }, async () => {
    const receipt = page.getByText(/^已完成作品上传[，,]\s*审核中(?:[.…。]+)?$/u).filter({ visible: true });
    if (await receipt.count() === 1 && !await dialog.isVisible()) return true;
  }, 90_000, "QISHUI_RELEASE_RECEIPT_UNKNOWN");
}
