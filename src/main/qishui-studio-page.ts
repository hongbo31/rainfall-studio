import { randomInt } from "node:crypto";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Download, Locator, Page } from "playwright-core";
import { qishuiInstrumentalStyleSuffix, qishuiOrigin, qishuiPromptLimit, qishuiRegions,
  qishuiGenerationRetryableRejection, qishuiReleaseRetryableCutoff, type QishuiStudioInput, type QishuiStudioSettings } from "../shared/qishui";
import { navigatePlatformPage } from "./browser-navigation";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";
import { getQishuiEditorReleaseUrl, qishuiEditorExportProgress, qishuiEditorExportResult, qishuiEditorReplyIds,
  splitQishuiAiSongTwoTracks, waitForQishuiEditorExportReady } from "./qishui-ai-song-page";
import { isQishuiLoginPage } from "./qishui-session";

type Guard = () => void;
type ReleaseProgress = (step: "opening-release-settings" | "waiting-release-data" | "filling-release" | "waiting-authorization") => void;
type PointerPoint = { x: number; y: number };
const readyTimeout = 25_000;
const exportDialogTimeout = 90_000;
const exportDownloadTimeout = 15 * 60_000;
const releasePageTimeout = 90_000;
const releaseDataTimeout = 10 * 60_000;
const authorizationDialogTimeout = 90_000;
const cards = "[data-library-material-id]";
const modeControl = (page: Page) => page.getByTestId("create-mode-buttons").filter({ visible: true });
const authorizationDialog = (page: Page) => page.getByRole("dialog", { name: "歌曲授权确认", exact: true })
  .or(page.locator('[role="dialog"]').filter({ has: page.locator("h5").filter({ hasText: /^歌曲授权确认$/u }) }));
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
  return traceBrowserOperation("wait", code, code, timeout, async () => {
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
  });
}

function clickAndWaitForDownload(page: Page, locator: Locator, guard: Guard, clickTimeout: number,
  downloadTimeout: number): Promise<Download> {
  const context = page.context();
  return new Promise((resolve, reject) => {
    const observed = new Set<Page>();
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      context.off("page", observe);
      for (const target of observed) target.off("download", onDownload);
    };
    const finish = (error?: unknown, download?: Download) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else if (download) resolve(download);
      else reject(Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT"));
    };
    const onDownload = (download: Download) => {
      try { guard(); finish(undefined, download); }
      catch (error) { finish(error); }
    };
    const observe = (target: Page) => {
      if (observed.has(target) || target.isClosed()) return;
      observed.add(target);
      target.on("download", onDownload);
    };
    const timer = setTimeout(() => {
      try { guard(); finish(Error("QISHUI_EXPORT_DOWNLOAD_TIMEOUT")); }
      catch (error) { finish(error); }
    }, downloadTimeout);
    for (const target of context.pages()) observe(target);
    context.on("page", observe);
    try { guard(); }
    catch (error) { finish(error); return; }
    void (async () => {
      const pointAt = async () => waitFor<PointerPoint>(guard, async () => {
        if (await locator.count() !== 1) return;
        return locator.evaluate(button => {
          if (!(button instanceof HTMLButtonElement) || button.disabled ||
            button.getAttribute("aria-disabled") === "true" || button.closest("[inert]")) return;
          button.scrollIntoView({ block: "center", inline: "center" });
          const bounds = button.getBoundingClientRect();
          if (bounds.width <= 0 || bounds.height <= 0) return;
          const candidates = [
            { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 },
            { x: bounds.left + bounds.width * .25, y: bounds.top + bounds.height / 2 },
            { x: bounds.left + bounds.width * .75, y: bounds.top + bounds.height / 2 },
          ];
          return candidates.find(point => {
            const hit = document.elementFromPoint(point.x, point.y);
            return !!hit && (hit === button || button.contains(hit));
          });
        });
      }, clickTimeout, "QISHUI_EXPORT_DOWNLOAD_BUTTON_BLOCKED");
      let point = await pointAt();
      await hoverAt(locator, point, guard, "QISHUI_EXPORT_DOWNLOAD_BUTTON_BLOCKED");
      // Hover can move the action row; recompute the actual hit point before clicking.
      point = await pointAt();
      guard();
      await clickAt(locator, point, guard, "QISHUI_EXPORT_DOWNLOAD_BUTTON_BLOCKED");
    })().catch(error => {
      try { guard(); finish(error instanceof Error && error.message.startsWith("QISHUI_EXPORT_DOWNLOAD_BUTTON_")
        ? error : Error("QISHUI_EXPORT_DOWNLOAD_CLICK_FAILED", { cause: error })); }
      catch (guardError) { finish(guardError); }
    });
  });
}

async function ready(locator: Locator, guard: Guard, code = "QISHUI_STUDIO_CONTROL_CHANGED", timeout = readyTimeout) {
  return waitFor(guard, async () => {
    if (await locator.count() > 1) throw Error(code);
    if (await locator.isVisible() && await locator.isEnabled()) return locator;
  }, timeout, code);
}

async function click(locator: Locator, guard: Guard, code?: string, waitTimeout = readyTimeout, target = code ?? "qishui-control") {
  await traceBrowserOperation("click", target, target, waitTimeout + readyTimeout, async () => {
  await (await ready(locator, guard, code, waitTimeout)).click({ timeout: readyTimeout }).catch(error => {
    guard();
    if (code && error instanceof Error && error.name === "TimeoutError") throw Error(code, { cause: error });
    throw error;
  });
  guard();
  });
}

export async function deleteQishuiUntitledProjects(page: Page, check: Guard) {
  const assetsUrl = qishuiOrigin + "/studio/assets";
  const error = "QISHUI_PROJECT_CLEANUP_UNVERIFIED";
  const guard = () => {
    check();
    if (!qishuiPage(page) || !/^\/studio\/assets\/?$/u.test(new URL(page.url()).pathname)) throw Error(error);
  };
  check();
  const response = await navigatePlatformPage(page, assetsUrl, readyTimeout,
    { platform: "ACCOUNT", origin: qishuiOrigin, guard: check });
  guard();
  if (!response?.ok() || await isQishuiLoginPage(page)) throw Error(error);

  const exactSpan = (label: RegExp) => page.locator("span").filter({ hasText: label }).filter({ visible: true });
  await click(exactSpan(/^工程文件$/u), guard, error);
  await page.waitForLoadState("networkidle", { timeout: readyTimeout });

  const projects = page.locator('article[aria-label="新项目"]').filter({ visible: true });
  const more = 'xpath=./div[3]//div[@aria-label="更多操作"]';
  const loading = page.locator('[aria-busy="true"], [role="progressbar"], .semi-spin-spinning, .semi-skeleton-active')
    .filter({ visible: true });
  let previousCount: number | undefined;
  let stableSince = 0;
  const count = await waitFor(guard, async () => {
    if (await loading.count()) {
      previousCount = undefined;
      return;
    }
    const current = await projects.locator(more).count();
    if (current > 0 && await projects.count() !== current) {
      previousCount = undefined;
      return;
    }
    if (current !== previousCount) {
      previousCount = current;
      stableSince = performance.now();
    }
    if (performance.now() - stableSince >= 500) return current;
  }, readyTimeout, error);
  if (count === 0) return;

  const remove = exactSpan(/^删除$/u);
  const confirm = page.getByRole("button", { name: "确定", exact: true })
    .filter({ has: exactSpan(/^确定$/u), visible: true });
  for (let remaining = count; remaining > 0; remaining--) {
    guard();
    if (await projects.count() !== remaining || await remove.count() || await confirm.count()) throw Error(error);
    await click(projects.first().locator(more).filter({ visible: true }), guard, error);
    await click(remove, guard, error);
    await click(confirm, guard, error);
    await waitFor(guard, async () => {
      if (await projects.count() === remaining - 1 && !await confirm.count() && !await remove.count()) return true;
    }, readyTimeout, error);
  }
}

async function clickAt(locator: Locator, point: PointerPoint, guard: Guard, code: string, target = code) {
  const bounds = await locator.boundingBox();
  if (!bounds || point.x < bounds.x || point.y < bounds.y || point.x >= bounds.x + bounds.width ||
    point.y >= bounds.y + bounds.height) throw Error(code);
  await traceBrowserOperation("click", code, target, readyTimeout, () => locator.click({
    force: true, position: { x: point.x - bounds.x, y: point.y - bounds.y }, timeout: readyTimeout }))
    .catch(error => {
      guard();
      if (error instanceof Error && error.name === "TimeoutError") throw Error(code, { cause: error });
      throw error;
    });
  guard();
}

async function hoverAt(locator: Locator, point: PointerPoint, guard: Guard, code: string) {
  const bounds = await locator.boundingBox();
  if (!bounds || point.x < bounds.x || point.y < bounds.y || point.x >= bounds.x + bounds.width ||
    point.y >= bounds.y + bounds.height) throw Error(code);
  await locator.hover({ force: true, position: { x: point.x - bounds.x, y: point.y - bounds.y }, timeout: readyTimeout })
    .catch(error => {
      guard();
      if (error instanceof Error && error.name === "TimeoutError") throw Error(code, { cause: error });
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
    const titleHints = [input.titleA, input.titleB].filter((title): title is string => !!title?.trim());
    const prompt = [titleHints.length ? `歌名参考：${titleHints.join("、")}` : "", input.inspiration]
      .filter(Boolean).join("\n\n").replace(/\r\n?/gu, "\n");
    if (prompt.length > qishuiPromptLimit) throw Error("QISHUI_STYLE_TOO_LONG");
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
    const titleHints = [input.titleA, input.titleB].filter((title): title is string => !!title?.trim());
    const styleWithTitles = [titleHints.length ? `歌名参考：${titleHints.join("、")}` : "", input.style]
      .filter(Boolean).join("\n\n");
    const styleText = (pure && !explicitInstrumental ? styleWithTitles + qishuiInstrumentalStyleSuffix : styleWithTitles)
      .replace(/\r\n?/gu, "\n");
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

function generationFailureNotices(page: Page) {
  return page.locator(".semi-notification-notice-error").filter({ visible: true })
    .filter({ has: page.locator(".semi-notification-notice-title").getByText("歌曲生成失败", { exact: true }) });
}

async function dismissGenerationFailureNotices(page: Page, guard: Guard) {
  const notices = generationFailureNotices(page);
  for (let closed = 0; closed < 12; closed++) {
    guard();
    if (!await notices.count()) return;
    const close = notices.first().locator("button.semi-notification-notice-icon-close").filter({ visible: true });
    if (await close.count() !== 1 || !await close.isEnabled()) throw Error("QISHUI_GENERATION_NOTICE_DISMISS_FAILED");
    try {
      await close.click({ timeout: 2_000 });
    } catch (error) {
      guard();
      if (!await notices.count()) return;
      throw Error("QISHUI_GENERATION_NOTICE_DISMISS_FAILED", { cause: error });
    }
  }
  if (await notices.count()) throw Error("QISHUI_GENERATION_NOTICE_DISMISS_FAILED");
}

const batchId = (id: string) => /^([0-9]+)_[0-9]+$/u.exec(id)?.[1];
const batchSequence = (id: string) => {
  if (!/^\d+$/u.test(id)) return undefined;
  const value = Number(id);
  return Number.isSafeInteger(value) ? value : undefined;
};
const pendingCard = (row: { ready: boolean; duration: number }) => !row.ready && row.duration === 0;
const existingGenerationTimeoutMs = 15 * 60_000;
const generationStartTimeoutMs = 30_000;
const candidateIdentityTimeoutMs = 90_000;

export async function findAlternateQishuiCandidate(page: Page, candidate: { id: string; title: string }, guard: Guard) {
  const group = batchId(candidate.id);
  if (!group) return;
  const rows = (await readCards(page)).filter(row => row.visible && batchId(row.id) === group &&
    row.id !== candidate.id && row.ready && row.duration > 0 && row.title && row.title !== "未命名歌曲");
  guard();
  return rows.length === 1 ? { id: rows[0]!.id, title: rows[0]!.title } : undefined;
}

export async function generateQishuiCandidate(page: Page, guard: Guard, dispatched: () => void | Promise<void>, allCandidates = false,
  markDispatched: () => void = () => {}, onQueueWait: (waiting: boolean) => void | Promise<void> = () => {}) {
  const submit = page.getByTestId("create-song-button");
  const library = page.getByRole("button", { name: "来自PC", exact: true }).filter({ visible: true });
  const emptyLibrary = page.getByText("期待你的作品", { exact: true }).filter({ visible: true });
  const progress = page.getByText(/^\s*\d+\s*\/\s*2\s*首歌曲生成中/u).filter({ visible: true });
  const dailyLimit = page.getByText(/今日生成次数已达上限\s*[，,]\s*明日0点左右重置/u).filter({ visible: true });
  const checkDailyLimit = async () => {
    if (await dailyLimit.count()) throw Error("QISHUI_GENERATION_DAILY_LIMIT");
  };
  let generationDispatchedAt = 0;
  await waitFor(guard, async () => {
    await checkDailyLimit();
    if (await library.count() === 1 || await emptyLibrary.count() === 1 && !await page.locator(cards).filter({ visible: true }).count())
      return true;
  }, readyTimeout, "QISHUI_GENERATE_UNAVAILABLE");
  const baselineCardIds = new Set<string>();
  const queueBusy = async () => {
    const rows = await readCards(page);
    for (const row of rows) if (row.id) baselineCardIds.add(row.id);
    return rows.some(row => row.visible && pendingCard(row)) || await progress.count() > 0;
  };
  let queueDeadline: number | undefined;
  const waitForExistingGeneration = async (confirmedBusy: boolean) => {
    if (!confirmedBusy && !await queueBusy()) return;
    queueDeadline ??= Date.now() + existingGenerationTimeoutMs;
    await onQueueWait(true);
    let idleSamples = 0;
    await waitFor(guard, async () => {
      await checkDailyLimit();
      idleSamples = await queueBusy() ? 0 : idleSamples + 1;
      if (idleSamples >= 2) return true;
    }, Math.max(0, queueDeadline - Date.now()), "QISHUI_GENERATION_EXISTING_TIMEOUT");
    await onQueueWait(false);
  };
  const pendingCandidateIds: string[] = [];
  let lastButtonFailure: "not-ready" | "obscured" = "obscured";
  let hoveredPoint: PointerPoint | undefined;
  let previousBounds: { x: number; y: number; width: number; height: number } | undefined;
  let stableBoundsSamples = 0;
  let previousVisualState: string | undefined;
  let stableVisualSamples = 0;
  const submitWhenReady = () => waitFor(guard, async () => {
    await checkDailyLimit();
    if (await queueBusy()) return false;
    if (await submit.count() !== 1 || !await submit.isVisible()) {
      lastButtonFailure = "not-ready";
      return;
    }
    await submit.scrollIntoViewIfNeeded({ timeout: readyTimeout });
    guard();
    await dismissBlockingRecommendationSurvey(page, submit);
    const check = await findGenerateButtonPoints(submit, hoveredPoint);
    if (check.state === "not-ready") {
      lastButtonFailure = "not-ready";
      previousVisualState = undefined;
      stableVisualSamples = 0;
      return;
    }
    if (check.points.length === 0) {
      lastButtonFailure = "obscured";
      hoveredPoint = undefined;
      previousBounds = check.bounds;
      stableBoundsSamples = 0;
      previousVisualState = undefined;
      stableVisualSamples = 0;
      return;
    }
    const point = (hoveredPoint && check.points.find(candidate =>
      Math.abs(candidate.x - hoveredPoint!.x) < 0.75 && Math.abs(candidate.y - hoveredPoint!.y) < 0.75))
      ?? check.points[0];
    if (!hoveredPoint || Math.abs(point.x - hoveredPoint.x) >= 0.75 || Math.abs(point.y - hoveredPoint.y) >= 0.75) {
      await hoverAt(submit, point, guard, "QISHUI_GENERATE_BUTTON_OBSCURED");
      guard();
      hoveredPoint = point;
      previousBounds = check.bounds;
      stableBoundsSamples = 0;
      previousVisualState = check.visualState;
      stableVisualSamples = 0;
      return;
    }
    if (!sameGenerateButtonBounds(previousBounds, check.bounds)) {
      previousBounds = check.bounds;
      stableBoundsSamples = 0;
      previousVisualState = check.visualState;
      stableVisualSamples = 0;
      return;
    }
    stableBoundsSamples++;
    if (previousVisualState !== check.visualState) {
      previousVisualState = check.visualState;
      stableVisualSamples = 0;
    } else stableVisualSamples++;
    // Wait for the enabled button's visual highlight to settle, not only its
    // geometry. Polling spans several frames so CSS transitions cannot be
    // mistaken for a fully ready generation control.
    if (stableBoundsSamples < 3 || stableVisualSamples < 3) return;
    // Recheck the exact screen point after the hover has settled. Clicking that
    // same point avoids Playwright's second actionability trial, which used to
    // move/re-evaluate the pointer after the page's hover animation began.
    const finalCheck = await findGenerateButtonPoints(submit, point);
    if (finalCheck.points.length === 0 || finalCheck.visualState !== check.visualState ||
      !sameGenerateButtonBounds(check.bounds, finalCheck.bounds)) {
      lastButtonFailure = finalCheck.state === "not-ready" ? "not-ready" : "obscured";
      hoveredPoint = undefined;
      previousBounds = finalCheck.bounds;
      stableBoundsSamples = 0;
      previousVisualState = undefined;
      stableVisualSamples = 0;
      return;
    }
    if (await queueBusy()) return false;
    guard();
    await dispatched();
    if (await queueBusy()) return false;
    const dispatchCheck = await findGenerateButtonPoints(submit, point);
    if (dispatchCheck.points.length === 0 || dispatchCheck.visualState !== finalCheck.visualState ||
      !sameGenerateButtonBounds(finalCheck.bounds, dispatchCheck.bounds)) {
      lastButtonFailure = dispatchCheck.state === "not-ready" ? "not-ready" : "obscured";
      hoveredPoint = undefined;
      previousBounds = dispatchCheck.bounds;
      stableBoundsSamples = 0;
      previousVisualState = undefined;
      stableVisualSamples = 0;
      return;
    }
    guard();
    // Persist the attempt before the final hit-test, but do not call it sent
    // until every no-click check has passed and the actual click is next.
    markDispatched();
    // Dispatch the trusted click through the page target. This keeps the
    // automation independent of other top-level desktop windows (for example
    // Sandboxie compatibility prompts) covering the visible browser window.
    // The DOM hit-test above still rejects overlays inside the website itself.
    await traceBrowserOperation("click", "generate-song", "generate-song-button", readyTimeout,
      () => submit.click({ force: true, timeout: readyTimeout }));
    generationDispatchedAt = Date.now();
    return true;
  }, readyTimeout, "QISHUI_GENERATE_BUTTON_OBSCURED").catch(error => {
    if (!(error instanceof Error) || error.message !== "QISHUI_GENERATE_BUTTON_OBSCURED") throw error;
    if (lastButtonFailure === "not-ready") throw Error("QISHUI_GENERATE_UNAVAILABLE");
    throw error;
  });
  let confirmedBusy = false;
  for (;;) {
    guard();
    await waitForExistingGeneration(confirmedBusy);
    // Any failure toast from the earlier batch belongs to the pre-submit baseline.
    await dismissGenerationFailureNotices(page, guard);
    hoveredPoint = undefined;
    if (await submitWhenReady()) break;
    confirmedBusy = true;
  }
  // Older rows can mount lazily after submission. Keep the newest numeric
  // prefix observed before the click, including work from the prior queue.
  const baseline = new Set([...baselineCardIds].map(batchId).filter((id): id is string => !!id));
  const baselineSequences = [...baseline].map(batchSequence).filter((value): value is number => value !== undefined);
  const newestBaselineSequence = baselineSequences.length ? Math.max(...baselineSequences) : undefined;
  let pairIds: string[] | undefined;
  let generationStartConfirmed = false;
  let candidateIdentityMissingSince: number | undefined;
  const pair = await waitFor(guard, async () => {
    await checkDailyLimit();
    // The site reports rejected prompts in a transient toast. Detect it during
    // candidate polling so a definitive rejection does not sit for 15 minutes
    // and get mislabeled as an unknown timeout.
    if (await generationFailureNotices(page).count()) {
      try {
        await dismissGenerationFailureNotices(page, guard);
      } catch (error) {
        guard();
        throw Error(qishuiGenerationRetryableRejection, { cause: error });
      }
      throw Error(qishuiGenerationRetryableRejection);
    }
    const rows = (await readCards(page)).filter(row => row.visible);
    const progressVisible = await progress.count() > 0;
    if (progressVisible) {
      candidateIdentityMissingSince = undefined;
    }
    const waitForCandidateIdentity = () => {
      if (progressVisible || !generationStartConfirmed) return;
      candidateIdentityMissingSince ??= Date.now();
      if (Date.now() - candidateIdentityMissingSince >= candidateIdentityTimeoutMs)
        throw Error("QISHUI_GENERATION_CANDIDATES_UNCONFIRMED");
    };
    // A generation starts with exactly two fresh in-progress cards. Capture
    // those identities while they are pending, then wait for both same cards
    // to become playable. This excludes completed history that lazy-loads into
    // the library after the click and avoids matching by generated titles.
    for (const row of rows) {
      if (!baselineCardIds.has(row.id) && pendingCard(row) && !pendingCandidateIds.includes(row.id))
        pendingCandidateIds.push(row.id);
    }
    if (progressVisible || pendingCandidateIds.length > 0) generationStartConfirmed = true;
    if (!generationStartConfirmed) {
      if (Date.now() - generationDispatchedAt >= generationStartTimeoutMs)
        throw Error("QISHUI_GENERATION_START_UNCONFIRMED");
      return;
    }
    if (pendingCandidateIds.length > 2) throw Error("QISHUI_GENERATION_AMBIGUOUS");
    if (pendingCandidateIds.length === 2) {
      const ids = [...pendingCandidateIds].sort();
      const pendingPair = ids.map(id => rows.find(row => row.id === id));
      if (pendingPair.some(row => !row || !row.ready || row.duration <= 0 || !row.title || row.title === "未命名歌曲")) {
        waitForCandidateIdentity();
        return;
      }
      const candidates = pendingPair as typeof rows;
      if (pairIds && ids.some((id, index) => id !== pairIds?.[index])) throw Error("QISHUI_GENERATION_AMBIGUOUS");
      pairIds = ids;
      return candidates;
    }
    // The first list refresh can reveal older batches lazily. Exclude unseen
    // historical prefixes, then follow the newest remaining generation batch.
    // Candidate titles are platform output and are not expected to equal plan
    // title hints, so they must never be used as a submission identity check.
    const newBatches = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = batchId(row.id);
      if (!group || baseline.has(group)) continue;
      const sequence = batchSequence(group);
      if (newestBaselineSequence !== undefined && sequence !== undefined && sequence <= newestBaselineSequence) continue;
      const batch = newBatches.get(group) ?? [];
      if (!batch.some(candidate => candidate.id === row.id)) batch.push(row);
      newBatches.set(group, batch);
    }
    if (!newBatches.size) {
      waitForCandidateIdentity();
      return;
    }
    const newestBatch = [...newBatches.entries()].sort((left, right) =>
      (batchSequence(right[0]) ?? -1) - (batchSequence(left[0]) ?? -1))[0]![1];
    if (newestBatch.length > 2) throw Error("QISHUI_GENERATION_AMBIGUOUS");
    // Wait for this generation's two candidates, rather than requiring every
    // historical batch revealed by the refresh to be complete as well.
    if (newestBatch.length !== 2 || newestBatch.some(row =>
      !row.ready || row.duration <= 0 || !row.title || row.title === "未命名歌曲")) {
      waitForCandidateIdentity();
      return;
    }
    const candidates = newestBatch;
    const ids = [...new Set(candidates.map(row => row.id))].sort();
    if (pairIds && ids.some((id, index) => id !== pairIds?.[index])) throw Error("QISHUI_GENERATION_AMBIGUOUS");
    pairIds = ids;
    return candidates;
  }, 15 * 60_000, "QISHUI_GENERATION_TIMEOUT");
  return allCandidates ? pair : pair[randomInt(pair.length)];
}

const exportModeValues = { "mixing-mastering": "MixingAIMastering", "ai-mastering": "AIMastering" } as const;
const masteringStyleLabels = { standard: "标准风格", powerful: "强劲风格", warm: "温暖风格" } as const;
const selectedExportChoice = (choice: Locator) => choice.evaluate(node => node.getAttribute("aria-pressed") === "true" ||
  node.getAttribute("aria-checked") === "true" || /(?:^|\s)(?:selected|active|checked)(?:[-_\s]|$)/iu.test(node.getAttribute("class") ?? ""));

export async function waitForQishuiExportDialogReady(dialog: Locator, guard: Guard) {
  const confirmExport = dialog.locator('button[aria-label="确认导出"]')
    .or(dialog.getByRole("button", { name: "确认导出", exact: true }))
    .or(dialog.getByRole("button", { name: "导出", exact: true })).filter({ visible: true });
  const title = dialog.getByRole("heading", { name: "导出", exact: true })
    .or(dialog.locator('[class*="exportTitle"]').getByText("导出", { exact: true })).filter({ visible: true });
  const songName = dialog.locator('[class*="songNameSection"] input[type="text"]').filter({ visible: true });
  const mixing = dialog.locator(`button[value="${exportModeValues["mixing-mastering"]}"]`).filter({ visible: true });
  const mastering = dialog.locator(`button[value="${exportModeValues["ai-mastering"]}"]`).filter({ visible: true });
  let readyChecks = 0;
  let missingControl = "dialog-not-ready";
  try {
  await waitFor(guard, async () => {
    if (await dialog.count() > 1 || await confirmExport.count() > 1) throw Error("QISHUI_EXPORT_DIALOG_AMBIGUOUS");
    for (const [key, control] of [
      ["dialog", dialog], ["title", title], ["song-name", songName], ["mixing-mode", mixing],
      ["mastering-mode", mastering], ["confirm-export", confirmExport],
    ] as const) {
      if (await control.count() !== 1) {
        missingControl = key;
        readyChecks = 0;
        return;
      }
    }
    const currentLayout = await dialog.locator('[data-export-stage="settings"]').count() === 1 ||
      (await confirmExport.getAttribute("aria-label")) !== "确认导出" &&
      (await confirmExport.innerText().catch(() => "")).trim() === "导出";
    if (currentLayout) {
      for (const [key, control] of [
        ["start-time", dialog.getByText("开始时间", { exact: true })],
        ["end-time", dialog.getByText("结束时间", { exact: true })],
        ["mode-label", dialog.getByText("选择模式", { exact: true })],
        ["merge-mode", dialog.getByText("轨道合并", { exact: true })],
        ["trim-silence", dialog.getByText("去除首尾无声片段", { exact: true })],
        ["trim-checkbox", dialog.getByRole("checkbox")],
      ] as const) {
        if (await control.count() !== 1) {
          missingControl = key;
          readyChecks = 0;
          return;
        }
      }
      if (await dialog.locator('input:not([type="checkbox"])').filter({ visible: true }).count() < 3) {
        missingControl = "time-inputs";
        readyChecks = 0;
        return;
      }
    }
    if (!await songName.isEnabled()) missingControl = "song-name-disabled";
    else if (!await mixing.isEnabled()) missingControl = "mixing-mode-disabled";
    else if (!await mastering.isEnabled()) missingControl = "mastering-mode-disabled";
    else if (await confirmExport.getAttribute("aria-busy") === "true") missingControl = "confirm-export-busy";
    else missingControl = "ready-stabilizing";
    readyChecks = missingControl === "ready-stabilizing" ? readyChecks + 1 : 0;
    return readyChecks >= 3 ? true : undefined;
  }, exportDialogTimeout, "QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE");
  } catch (error) {
    if (error instanceof Error && error.message === "QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE")
      await recordBrowserStep("wait", "error", "export-dialog-blocked-control", {
        target: missingControl, code: error.message, timeoutMs: exportDialogTimeout });
    throw error;
  }
  return confirmExport;
}

export async function findQishuiExportDialog(page: Page, guard: Guard) {
  const dialogs = page.locator('[role="dialog"][aria-modal="true"]').filter({ visible: true });
  await waitFor(guard, async () => await dialogs.count() > 0 ? true : undefined,
    exportDialogTimeout, "QISHUI_EXPORT_DIALOG_OPEN_TIMEOUT");
  if (await dialogs.count() !== 1) throw Error("QISHUI_EXPORT_DIALOG_AMBIGUOUS");
  const confirmExport = await waitForQishuiExportDialogReady(dialogs, guard);
  return { dialog: dialogs, confirmExport };
}

export async function clickQishuiExportWithReceipt(page: Page, dialog: Locator, confirmExport: Locator,
  guard: Guard, hasReceipt: () => Promise<boolean>, observationMs = 10_000) {
  let mutatingRequests = 0;
  const onRequest = (request: import("playwright-core").Request) => {
    try {
      if (new URL(request.url()).origin === qishuiOrigin && /^(POST|PUT|PATCH)$/u.test(request.method()) &&
        mutatingRequests++ === 0)
        void recordBrowserStep("wait", "ok", "export-submit-request-observed", { target: "same-origin-write" });
    } catch { /* Ignore opaque requests. */ }
  };
  const hasSubmissionEvidence = async () => {
    if (mutatingRequests > 0 || await hasReceipt() || await dialog.count() === 0) return true;
    const count = await confirmExport.count();
    return count === 0 || count === 1 && await confirmExport.getAttribute("aria-busy") === "true";
  };
  page.on("request", onRequest);
  try {
    await traceBrowserOperation("click", "export-confirming", "confirm-export-button", exportDialogTimeout,
      () => confirmExport.click({ timeout: exportDialogTimeout }));
    const submittedAt = Date.now();
    const deadline = submittedAt + observationMs;
    while (Date.now() < deadline) {
      guard();
      if (await hasSubmissionEvidence()) return submittedAt;
      await delay(400);
    }
    guard();
    if (!await hasSubmissionEvidence() && await dialog.count() === 1 && await confirmExport.count() === 1 &&
      await confirmExport.isEnabled() && !await hasSubmissionEvidence()) {
      await recordBrowserStep("wait", "ok", "export-click-unacknowledged", {
        target: "no-mutating-request-or-page-change", elapsedMs: observationMs });
      await traceBrowserOperation("click", "export-confirming-retry", "confirm-export-button", exportDialogTimeout,
        () => confirmExport.click({ timeout: exportDialogTimeout }));
      const retryDeadline = Date.now() + observationMs;
      while (Date.now() < retryDeadline) {
        guard();
        if (await hasSubmissionEvidence()) return submittedAt;
        await delay(400);
      }
      if (!await hasSubmissionEvidence()) throw Error("QISHUI_EXPORT_CLICK_NOT_ACCEPTED");
    }
    return submittedAt;
  } finally {
    page.off("request", onRequest);
  }
}

export async function splitQishuiClassicTwoTracks(guard: Guard, split: () => Promise<void>,
  restoreEditor: () => Promise<void>, reportStep?: (step: string) => void) {
  for (let retry = 0; retry <= 3; retry++) {
    guard();
    reportStep?.(retry === 0 ? "editor-splitting-tracks" : `editor-splitting-retry-${retry}`);
    try {
      await split();
      return;
    } catch (error) {
      guard();
      if (!(error instanceof Error) || error.message !== "QISHUI_AI_SPLIT_TIMEOUT") throw error;
      if (retry === 3) throw Error("QISHUI_CLASSIC_SPLIT_TIMEOUT");
      reportStep?.(`editor-split-refresh-${retry + 1}`);
      await restoreEditor();
    }
  }
}

export async function exportQishuiCandidate(page: Page, candidate: { id: string; title: string }, title: string,
  input: QishuiStudioInput, guard: Guard, reportStep?: (step: string) => void):
  Promise<{ file: string; lyrics: string; releaseUrl?: never } | { releaseUrl: string; file?: never }> {
  const row = page.locator('[data-library-material-id="' + candidate.id + '"]').filter({ visible: true });
  const point = await waitFor(guard, async () => {
    if (await row.count() !== 1) return;
    const target = await findCandidatePoint(row, candidate.title);
    return target ? target : undefined;
  }, 5 * 60_000, "QISHUI_EXPORT_CANDIDATE_TIMEOUT");
  guard();
  await clickAt(row, point, guard, "QISHUI_EXPORT_CANDIDATE_TIMEOUT", "candidate-card");
  const details = candidateDetails(page, candidate.title);
  const release = candidateReleaseButton(details);
  await waitForReleaseButton(page, release, guard, "QISHUI_RELEASE_ENTRY_UNAVAILABLE", 5 * 60_000);
  let lyrics = input.lyrics.trim();
  if (input.publication.platform !== "qishui" && !lyrics && input.songType !== "instrumental") {
    const tabs = page.locator('[class*="tabsContainer"] [class*="tabItem"]').filter({ visible: true });
    const lyricsTab = tabs.filter({ hasText: /^歌词$/u });
    await waitFor(guard, async () => await lyricsTab.count() === 1 ? true : undefined,
      5 * 60_000, "QISHUI_EXPORT_LYRICS_UNAVAILABLE");
    await lyricsTab.click({ timeout: readyTimeout });
    const panel = page.locator('[class*="tabContent"]').filter({ visible: true });
    const entry = panel.getByText(candidate.title, { exact: true }).filter({ visible: true });
    await waitFor(guard, async () => await entry.count() === 1 ? true : undefined,
      5 * 60_000, "QISHUI_EXPORT_LYRICS_UNAVAILABLE");
    await entry.click({ timeout: readyTimeout });
    lyrics = await waitFor(guard, async () => {
      const content = (await panel.innerText().catch(() => "")).trim();
      const cleaned = content.split(/\r?\n/u).map(line => line.trim()).filter(line => line && line !== candidate.title && line !== "歌词").join("\r\n");
      return cleaned.length >= 10 ? cleaned : undefined;
    }, readyTimeout, "QISHUI_EXPORT_LYRICS_UNAVAILABLE");
  }
  const rename = page.locator('[title="双击重命名"]').filter({ visible: true });
  if (!await rename.count()) {
    const editor = details.getByRole("button", { name: /^编辑器/u }).filter({ visible: true });
    await click(editor, guard, "QISHUI_EXPORT_EDITOR_ENTRY_TIMEOUT", 5 * 60_000, "editor-button");
  }
  await waitFor(guard, async () => await rename.count() === 1 ? true : undefined, 5 * 60_000, "QISHUI_EXPORT_EDITOR_TIMEOUT");
  await rename.dblclick({ timeout: readyTimeout });
  const renameInput = page.locator('[data-testid="track-header"] input').filter({ visible: true });
  await waitFor(guard, async () => await renameInput.count() === 1 ? true : undefined, readyTimeout, "QISHUI_EXPORT_RENAME_UNAVAILABLE");
  await renameInput.fill(title, { timeout: readyTimeout });
  await renameInput.press("Enter", { timeout: readyTimeout });
  await waitFor(guard, async () => (await rename.textContent())?.trim() === title ? true : undefined,
    readyTimeout, "QISHUI_EXPORT_RENAME_UNVERIFIED");
  const sliders = page.getByTestId("track-volume-slider")
    .or(page.locator('div[aria-label="轨道音量"]')).filter({ visible: true });
  const waitForEditorTracks = () => waitFor(guard, async () => {
    const count = await sliders.count();
    if (count >= 3) return true;
    return count === 1 && await page.locator("canvas").filter({ visible: true }).count() === 1
      ? true : undefined;
  }, 5 * 60_000, "QISHUI_CLASSIC_SPLIT_EDITOR_UNAVAILABLE");
  await waitForEditorTracks();
  const restoreEditor = async () => {
    guard();
    await traceBrowserOperation("wait", "editor-split-refresh", "same-editor-page-reload", readyTimeout,
      () => page.reload({ waitUntil: "domcontentloaded", timeout: readyTimeout }));
    const editorDeadline = Date.now() + 90_000;
    while (Date.now() < editorDeadline && await sliders.count() === 0) {
      guard();
      await delay(400);
    }
    if (await sliders.count() === 0) {
      const sameCandidate = page.locator(`[data-library-material-id="${candidate.id}"]`).filter({ visible: true });
      const samePoint = await waitFor(guard, async () => {
        if (await sameCandidate.count() !== 1) return;
        return await findCandidatePoint(sameCandidate, candidate.title);
      }, 5 * 60_000, "QISHUI_CLASSIC_SPLIT_CANDIDATE_UNAVAILABLE");
      await clickAt(sameCandidate, samePoint, guard, "QISHUI_CLASSIC_SPLIT_CANDIDATE_UNAVAILABLE", "same-candidate-card");
      const sameEditor = candidateDetails(page, candidate.title).getByRole("button", { name: /^编辑器/u })
        .filter({ visible: true });
      await click(sameEditor, guard, "QISHUI_CLASSIC_SPLIT_EDITOR_UNAVAILABLE", 5 * 60_000, "same-candidate-editor");
      const saveOpen = page.getByRole("button", { name: "保存并打开", exact: true }).filter({ visible: true });
      if (await saveOpen.count() === 1) await saveOpen.click({ timeout: readyTimeout });
    }
    await waitForEditorTracks();
  };
  await splitQishuiClassicTwoTracks(guard,
    () => traceBrowserOperation("wait", "editor-splitting-tracks", "two-track-separation", 10 * 60_000 + 2_000,
      () => splitQishuiAiSongTwoTracks(page, guard)), restoreEditor, reportStep);
  let retries = 0;
  while (true) {
  try {
  let exportButton = page.locator('button[data-audio-control-bar-button-type="export"]').filter({ visible: true });
  if (!await exportButton.count()) exportButton = page.getByRole("button", { name: "发布", exact: true }).filter({ visible: true });
  await waitFor(guard, async () => await exportButton.count() === 1 ? true : undefined, readyTimeout, "QISHUI_EXPORT_BUTTON_UNAVAILABLE");
  reportStep?.("export-opening-dialog");
  await traceBrowserOperation("click", "export-opening-dialog", "export-button", readyTimeout,
    () => exportButton.click({ timeout: readyTimeout }));
  // The editor's modal class and aria-labelledby change between site builds.
  // Identify the only visible modal by its export controls instead.
  const { dialog, confirmExport } = await findQishuiExportDialog(page, guard);
  const name = dialog.locator('[class*="songNameSection"] input[type="text"]').filter({ visible: true });
  reportStep?.("export-filling-settings");
  const ensureSongName = async () => {
    await waitFor(guard, async () => await name.count() === 1 && await name.isEnabled() ? true : undefined,
      exportDialogTimeout, "QISHUI_EXPORT_SONG_NAME_FIELD_UNAVAILABLE");
    if (await name.inputValue() !== title) {
      await traceBrowserOperation("click", "export-song-name", "export-song-name-input", exportDialogTimeout,
        () => name.fill(title, { timeout: exportDialogTimeout }));
    }
    let readbacks = 0;
    await waitFor(guard, async () => {
      readbacks = await name.count() === 1 && await name.inputValue() === title ? readbacks + 1 : 0;
      return readbacks >= 2 ? true : undefined;
    }, exportDialogTimeout, "QISHUI_EXPORT_SONG_NAME_UNVERIFIED");
  };
  await ensureSongName();
  const mode = dialog.locator(`button[value="${exportModeValues[input.exportMode]}"]`).filter({ visible: true });
  await waitFor(guard, async () => await mode.count() === 1 && await mode.isEnabled() ? true : undefined,
    exportDialogTimeout, "QISHUI_EXPORT_MODE_UNAVAILABLE");
  await traceBrowserOperation("click", "export-mode", "export-mode-option", exportDialogTimeout,
    () => mode.click({ timeout: exportDialogTimeout }));
  let modeReadbacks = 0;
  await waitFor(guard, async () => {
    modeReadbacks = await selectedExportChoice(mode) ? modeReadbacks + 1 : 0;
    return modeReadbacks >= 2 ? true : undefined;
  },
    exportDialogTimeout, "QISHUI_EXPORT_MODE_UNVERIFIED");
  await ensureSongName();
  const masteringSection = dialog.locator('[class*="masteringStyleSection"]').filter({ visible: true });
  await waitFor(guard, async () => await masteringSection.count() === 1 ? true : undefined,
    exportDialogTimeout, "QISHUI_EXPORT_STYLE_SECTION_UNAVAILABLE");
  const masteringGroup = masteringSection.getByRole("radiogroup", { name: "母带风格选择", exact: true }).filter({ visible: true });
  await waitFor(guard, async () => await masteringGroup.count() === 1 ? true : undefined,
    exportDialogTimeout, "QISHUI_EXPORT_STYLE_GROUP_UNAVAILABLE");
  const mastering = masteringGroup.getByRole("radio", { name: masteringStyleLabels[input.masteringStyle], exact: true })
    .filter({ visible: true });
  await waitFor(guard, async () => await mastering.count() === 1 ? true : undefined,
    exportDialogTimeout, "QISHUI_EXPORT_STYLE_OPTION_UNAVAILABLE");
  await traceBrowserOperation("click", "mastering-style", "mastering-style-option", exportDialogTimeout,
    () => mastering.click({ timeout: exportDialogTimeout }));
  let styleReadbacks = 0;
  await waitFor(guard, async () => {
    styleReadbacks = await selectedExportChoice(mastering) ? styleReadbacks + 1 : 0;
    return styleReadbacks >= 2 ? true : undefined;
  },
    exportDialogTimeout, "QISHUI_EXPORT_STYLE_SELECTION_UNVERIFIED");
  await ensureSongName();
  await waitFor(guard, async () => await name.count() === 1 && await name.inputValue() === title &&
    await selectedExportChoice(mode) && await selectedExportChoice(mastering) ? true : undefined,
    exportDialogTimeout, "QISHUI_EXPORT_SETTINGS_UNVERIFIED");
  let confirmReadbacks = 0;
  await waitFor(guard, async () => {
    confirmReadbacks = await confirmExport.count() === 1 && await confirmExport.isEnabled() &&
      await confirmExport.getAttribute("aria-busy") !== "true" ? confirmReadbacks + 1 : 0;
    return confirmReadbacks >= 2 ? true : undefined;
  },
    exportDialogTimeout, "QISHUI_EXPORT_CONFIRM_BUTTON_UNAVAILABLE");
  reportStep?.("export-confirming");
  const beforeExport = await qishuiEditorReplyIds(page);
  const progress = qishuiEditorExportProgress(page);
  const result = qishuiEditorExportResult(page);
  const submittedAt = await clickQishuiExportWithReceipt(page, dialog, confirmExport, guard,
    async () => await progress.count() > 0 || await result.count() > 0);
  reportStep?.("export-waiting-result");
  const { dialog: resultDialog, download } = await waitForQishuiEditorExportReady(page, title, guard,
    { submittedAt, beforeExport, onProgress: () => reportStep?.("export-in-progress") });
  if (input.publication.platform === "qishui") {
    reportStep?.("export-requesting-release-link");
    return { releaseUrl: await getQishuiEditorReleaseUrl(page, resultDialog, title.trim(), beforeExport, guard) };
  }
  let transfer: Download;
  try {
    reportStep?.("export-downloading");
    transfer = await clickAndWaitForDownload(page, download, guard, readyTimeout, exportDownloadTimeout);
  } catch (error) {
    guard();
    throw error;
  }
  guard();
  const temporary = path.join(os.tmpdir(), `rainfall-qishui-${randomUUID()}.${path.extname(transfer.suggestedFilename()).replace(/^\./u, "") || "mp3"}`);
  try {
    await transfer.saveAs(temporary);
    guard();
    return { file: temporary, lyrics };
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  } catch (error) {
    guard();
    const code = error instanceof Error ? error.message : "";
    if (code !== "QISHUI_EXPORT_FAILED_CARD" || retries >= 3) throw error;
    const openDialog = page.locator('[role="dialog"][aria-modal="true"]').filter({ visible: true });
    if (await openDialog.count() > 0) throw error;
    retries++;
    reportStep?.(`export-retrying-${retries}`);
  }
  }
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
    if (nodes.length !== 1) return { state: "not-ready" as const, points: [] as PointerPoint[], bounds: undefined,
      visualState: undefined };
    const button = nodes[0];
    if (button.closest(':disabled, [aria-disabled="true"], [inert]') || button.getAttribute("data-ready") === "false")
      return { state: "not-ready" as const, points: [] as PointerPoint[], bounds: undefined, visualState: undefined };
    const { left, top, width, height } = button.getBoundingClientRect();
    const bounds = { x: left, y: top, width, height };
    if (width <= 0 || height <= 0 || left >= innerWidth || top >= innerHeight || left + width <= 0 || top + height <= 0)
      return { state: "not-ready" as const, points: [] as PointerPoint[], bounds, visualState: undefined };
    const style = getComputedStyle(button);
    const enabledStyle = [...button.classList].some(name => /^createBtnEnabled(?:-|$)/u.test(name));
    const paintedBackground = style.backgroundImage !== "none" ||
      style.backgroundColor !== "transparent" && style.backgroundColor !== "rgba(0, 0, 0, 0)";
    if (!enabledStyle || !paintedBackground || Number(style.opacity) < 0.98)
      return { state: "not-ready" as const, points: [] as PointerPoint[], bounds, visualState: undefined };
    const visualState = JSON.stringify({ backgroundColor: style.backgroundColor, backgroundImage: style.backgroundImage,
      backgroundPosition: style.backgroundPosition, backgroundSize: style.backgroundSize, color: style.color,
      borderColor: style.borderColor, opacity: style.opacity, boxShadow: style.boxShadow, filter: style.filter });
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
    return { state: points.length ? "ready" as const : "obscured" as const, points, bounds, visualState };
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

function waitForReleaseButton(page: Page, button: Locator, guard: Guard, code: string, timeout = readyTimeout) {
  return waitFor(guard, async () => {
    await dismissBookmarkReminder(page, guard);
    await dismissReleaseNotice(page, guard);
    if (await button.count() > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
    await dismissBlockingRecommendationSurvey(page, button);
    const point = await releaseButtonPoint(button);
    if (!point) return;
    await hoverAt(button, point, guard, code);
    return releaseButtonPoint(button, point);
  }, timeout, code);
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
        await hoverAt(control, point, guard, unavailable);
        guard();
        if (await range.count() || !await releaseButtonPoint(control, point)) return;
        await clickAt(control, point, guard, unavailable);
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

function candidateDetails(page: Page, title: string) {
  return page.locator('[class*="detailPanel-"]').filter({ visible: true })
    .filter({ has: page.getByText("歌曲详情", { exact: true }) })
    .filter({ has: page.locator('[class*="infoTitle-"]').filter({ visible: true })
      .and(page.getByText(title, { exact: true })) });
}

function candidateReleaseButton(details: Locator) {
  const name = /^(?:发行|发布)全曲$/u;
  return details.getByRole("button", { name }).or(details.getByRole("link", { name })).filter({ visible: true });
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
    await hoverAt(row, position, guard, unavailable);
    // Recheck after hover, which may reveal play or overflow controls.
    return findCandidatePoint(row, candidate.title, position);
  }, readyTimeout, unavailable);
  guard();
  await clickAt(row, point, guard, unavailable);
  guard();
  const release = candidateReleaseButton(candidateDetails(page, candidate.title));
  const releasePoint = await waitForReleaseButton(page, release, guard, "QISHUI_RELEASE_ENTRY_UNAVAILABLE");
  const popups = new Set<Page>();
  const collectPopup = (popup: Page) => { popups.add(popup); };
  page.on("popup", collectPopup);
  try {
    guard();
    await clickAt(release, releasePoint, guard, "QISHUI_RELEASE_ENTRY_UNAVAILABLE", "release-song-button");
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

const releaseCutoffMessage = "音频结尾有明显截断感，请调整淡出效果后重新上传";
const releaseCutoffWindowMs = 5_000;

async function readPublishValidation(page: Page) {
  const visible = async (text: string) => await page.getByText(text, { exact: true }).filter({ visible: true }).count() > 0;
  return {
    cutoff: await visible(releaseCutoffMessage),
    lyricist: await visible("请选择作词"),
    composer: await visible("请选择作曲"),
  };
}

async function selectSelfAsAuthor(page: Page, label: "我是词作者" | "我是曲作者", guard: Guard) {
  const checkbox = page.getByRole("checkbox", { name: label, exact: true }).filter({ visible: true });
  if (await checkbox.count() !== 1) throw Error("QISHUI_RELEASE_AUTHOR_CONTROL_UNAVAILABLE");
  const checked = async () => await checkbox.getAttribute("aria-checked") === "true";
  if (!await checked()) {
    await click(checkbox, guard, "QISHUI_RELEASE_AUTHOR_CONTROL_UNAVAILABLE", readyTimeout,
      label === "我是词作者" ? "self-lyricist-checkbox" : "self-composer-checkbox");
    await waitFor(guard, async () => await checked() ? true : undefined,
      readyTimeout, "QISHUI_RELEASE_AUTHOR_SELECTION_FAILED");
  }
}

async function submitReleaseAndReadAuthorization(page: Page, title: string, publish: Locator, guard: Guard,
  progress: ReleaseProgress | undefined, retryCanvasOnCutoff: boolean) {
  for (let authorRetry = 0; authorRetry <= 1; authorRetry++) {
    const current = await readPublishValidation(page);
    if (current.cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
    if (current.lyricist) await selectSelfAsAuthor(page, "我是词作者", guard);
    if (current.composer) await selectSelfAsAuthor(page, "我是曲作者", guard);

    const point = await waitForReleaseButton(page, publish, guard, "QISHUI_RELEASE_PUBLISH_UNAVAILABLE");
    await assertTitle(page, title);
    guard();
    if (!await releaseButtonPoint(publish, point)) throw Error("QISHUI_RELEASE_PUBLISH_UNAVAILABLE");
    await clickAt(publish, point, guard, "QISHUI_RELEASE_PUBLISH_UNAVAILABLE", "publish-song-button");
    const clickedAt = performance.now();
    const authorizationDeadline = clickedAt + authorizationDialogTimeout;
    progress?.("waiting-authorization");
    await delay(3_000);
    guard();
    if (retryCanvasOnCutoff) {
      const cutoff = page.getByText(releaseCutoffMessage, { exact: true })
        .and(page.locator("div")).filter({ visible: true }).first();
      const remaining = Math.max(1, Math.ceil(clickedAt + releaseCutoffWindowMs - performance.now()));
      const appeared = await cutoff.waitFor({ state: "visible", timeout: remaining }).then(() => true).catch(error => {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        return false;
      });
      guard();
      if (appeared) throw Error(qishuiReleaseRetryableCutoff);
    }
    const result = await waitFor(guard, async () => {
      const terms = await readTerms(page);
      if (terms) return { kind: "authorization" as const, terms };
      const validation = await readPublishValidation(page);
      if (validation.cutoff || validation.lyricist || validation.composer)
        return { kind: "validation" as const, validation };
    }, Math.max(0, authorizationDeadline - performance.now()), "QISHUI_AUTHORIZATION_DIALOG_TIMEOUT");
    if (result.kind === "authorization") return result.terms;
    if (result.validation.cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
    if (authorRetry >= 1) throw Error("QISHUI_RELEASE_AUTHOR_SELECTION_FAILED");
    if (result.validation.lyricist) await selectSelfAsAuthor(page, "我是词作者", guard);
    if (result.validation.composer) await selectSelfAsAuthor(page, "我是曲作者", guard);
  }
  throw Error("QISHUI_AUTHORIZATION_DIALOG_TIMEOUT");
}

async function readTerms(page: Page) {
  const dialog = authorizationDialog(page).filter({ visible: true });
  if (await dialog.count() !== 1) return;
  const heading = dialog.locator("h5").filter({ hasText: /^歌曲授权确认$/u, visible: true });
  if (await heading.count() !== 1) return;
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
  check: Guard, progress?: ReleaseProgress, retryCanvasOnCutoff = false) {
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
  if ((await readPublishValidation(page)).cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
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
  await assertReleaseOptions(page, settings);
  await assertTitle(page, title);
  await assertPrefilledSongValid(page);
  const timeoutReason = "QISHUI_AUTHORIZATION_DIALOG_TIMEOUT";
  try {
    return await submitReleaseAndReadAuthorization(page, title, publish, guard, progress, retryCanvasOnCutoff);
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
