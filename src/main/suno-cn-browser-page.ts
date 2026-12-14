import { setTimeout as delay } from "node:timers/promises";
import type { Download, ElementHandle, Locator, Page } from "playwright-core";
import { platformPageUrls, sunoCnOrigin } from "../shared/platform-directory";
import { planPuleSunoRows, type PlanPuleSunoRows } from "../shared/plan-pule";
import { puleDownloadRetryLimit, textareaValue, type PuleVersion } from "../shared/pule-browser";
import type { PulePageHooks, PulePageInput } from "./pule-browser-page";
import { browserConnectionFailure, navigatePlatformPage } from "./browser-navigation";

// WAV preparation can remain pending on the provider after generation has completed.
// Keep it separate from generation time and allow callers to override it per execution.
const timeouts = { control: 15_000, generation: 20 * 60_000, lyricPreflight: 20_000, prepare: 15 * 60_000, download: 5 * 60_000, downloadStart: 30_000, menuOpen: 1000, poll: 750 };
const listSelector = ".create-list-panel";
const titleSelector = ".song-title";
const createdAtSelector = ".song-meta";
const itemSelector = ".create-list-scroll > .song-item";
const songsPanelXPath = '//span[normalize-space(.)="我的歌曲"]/../../..';
const songsRowsXPath = songsPanelXPath + '/div[2]/div[1]/div';
const moreSelector = '.icon-more, button[aria-label="更多操作"], button[data-testid="work-more-btn"], button.work-more-trigger-btn';
const moreTextSelector = 'xpath=.//span[normalize-space(.)="更多" and not(ancestor::*[contains(concat(" ", normalize-space(@class), " "), " song-title ")])]';
const renameMenuLabel = /^(?:修改歌名|修改歌曲名称)$/u;
const pendingSelector = /^\s*(?:进行中|排队中|生成中|正在生成)[.。…]*\s*$/u;
const createSelector = /^创作(?:\s*2\s*首)?(?:\s*[·｜|（(].*)?$/u;
const wavMenuLabel = /^\s*下载\s*WAV(?:\s*音频)?\s*$/iu;
const waveMenuUnavailable = "SUNO_CN_WAV_MENU_UNAVAILABLE";
const sunoVersions = ["A", "B"] as const;
const visible = (locator: Locator) => locator.filter({ visible: true });

async function scrollOpenSongMenu(menu: Locator) {
  return menu.evaluateAll(menus => {
    for (const menu of menus) {
      if (!(menu instanceof HTMLElement) || !menu.getClientRects().length) continue;
      const candidates = [menu, ...menu.querySelectorAll<HTMLElement>("*")];
      for (const element of candidates) {
        if (element.scrollHeight <= element.clientHeight + 1 || !element.getClientRects().length) continue;
        const previous = element.scrollTop;
        element.scrollTop = Math.min(element.scrollHeight, previous + Math.max(80, element.clientHeight * 0.8));
        if (element.scrollTop > previous) return true;
      }
    }
    return false;
  });
}

async function moreControl(row: ElementHandle) {
  return await row.$(moreSelector) ?? await row.$(moreTextSelector);
}

async function keepWorkspaceInView(model: Locator) {
  await model.evaluate(element => {
    const shell = element.closest(".create-pc-workspace")?.closest(".main-shell");
    if (!(shell instanceof HTMLElement) || getComputedStyle(shell).overflow !== "hidden") return;
    // Chromium scrolls hidden overflow during a click. Only the inner form and song list should scroll.
    shell.scrollTo({ top: 0, left: 0, behavior: "instant" });
    shell.style.minHeight = "0";
    shell.style.minWidth = "0";
    shell.style.overflow = "clip";
  });
}

async function readyPair(page: Page, rows: Locator, baseline: ElementHandle[], title?: string) {
  const candidates = await rows.elementHandles();
  const pair = candidates.slice(0, 2);
  let ready = false;
  try {
    if (pair.length !== 2) return;
    ready = await page.evaluate(({ pair, baseline, title, listSelector, itemSelector, titleSelector, createdAtSelector, songsRowsXPath }) => {
      const legacy = document.querySelector(listSelector)?.querySelectorAll(itemSelector);
      const found = document.evaluate(songsRowsXPath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      const current = legacy?.length ? [...legacy] : Array.from({ length: found.snapshotLength }, (_, index) => found.snapshotItem(index));
      return pair.every((row, index) => {
        if (!(row instanceof Element) || row !== current?.[index] || baseline.includes(row)) return false;
        const actualTitle = row.querySelector(titleSelector)?.textContent?.trim();
        const hasIdentity = !!row.getAttribute("data-id")?.trim() ||
          !!row.querySelector(createdAtSelector)?.textContent?.trim();
        return !!actualTitle && hasIdentity && (title === undefined || actualTitle === title);
      });
    }, { pair, baseline, title, listSelector, itemSelector, titleSelector, createdAtSelector, songsRowsXPath });
    if (ready) return pair;
  } finally {
    await Promise.all(candidates.slice(ready ? 2 : 0).map(row => row.dispose()));
  }
}

async function readProviderRows(page: Page, rows: ElementHandle[]) {
  return page.evaluate(({ rows, listSelector, itemSelector, titleSelector, createdAtSelector, songsRowsXPath }) => rows.map(node => {
    const legacy = [...document.querySelectorAll(`${listSelector} ${itemSelector}`)];
    const found = document.evaluate(songsRowsXPath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    const current = legacy.length ? legacy : Array.from({ length: found.snapshotLength }, (_, index) => found.snapshotItem(index));
    if (!(node instanceof Element) || !node.isConnected || !current.includes(node))
      return { title: "" };
    const providerId = node.getAttribute("data-id")?.trim();
    const title = node.querySelector(titleSelector)?.textContent?.trim() ?? "";
    const createdAt = node.querySelector(createdAtSelector)?.textContent?.trim();
    return { ...(providerId ? { providerId } : {}), title, ...(createdAt ? { createdAt } : {}) };
  }), { rows, listSelector, itemSelector, titleSelector, createdAtSelector, songsRowsXPath });
}

async function waitForResumeRow(rows: Locator, rowInfo: PlanPuleSunoRows[number], version: PuleVersion,
  timeout: number, poll: number, guard: () => Promise<void>) {
  const deadline = Date.now() + timeout;
  let previousSnapshot = "";
  let stablePolls = 0;
  let matches: number[] = [];
  do {
    await guard();
    const snapshot = await rows.evaluateAll((elements, selectors) => elements.map(element => ({
      providerId: element.getAttribute("data-id")?.trim() ?? "",
      title: element.querySelector(selectors.titleSelector)?.textContent?.trim() ?? "",
      createdAt: element.querySelector(selectors.createdAtSelector)?.textContent?.trim() ?? "",
      hasMore: !!element.querySelector(selectors.moreSelector) || [...element.querySelectorAll("span")]
        .some(span => span.textContent?.trim() === "更多" && !span.closest(selectors.titleSelector)),
    })), { titleSelector, createdAtSelector, moreSelector });
    const serialized = JSON.stringify(snapshot);
    stablePolls = serialized === previousSnapshot ? stablePolls + 1 : 1;
    previousSnapshot = serialized;
    matches = snapshot.flatMap((row, index) => {
      const matchesIdentity = rowInfo.providerId
        ? row.providerId === rowInfo.providerId
        : row.title === rowInfo.title && row.createdAt === rowInfo.createdAt;
      return matchesIdentity && row.hasMore ? [index] : [];
    });
    if (stablePolls >= 2 && matches.length === 1) return matches[0];
    if (stablePolls >= 2 && matches.length > 1)
      throw Error(`SUNO_CN_WAV_RECOVERY_MATCH_COUNT_${version}_${matches.length > 99 ? "99_PLUS" : matches.length}`);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(poll, remaining));
  } while (Date.now() < deadline);
  throw Error(`SUNO_CN_WAV_RECOVERY_MATCH_COUNT_${version}_${matches.length > 99 ? "99_PLUS" : matches.length}`);
}

async function setWeight(slider: Locator, weight: number | undefined, timeout: number) {
  if (weight === undefined) return;
  await slider.waitFor({ state: "visible", timeout });
  const read = () => slider.evaluate(element => Number(element.getAttribute("aria-valuenow") ?? (element as HTMLInputElement).value));
  const target = Math.round(weight);
  // The site sliders use 0–1 values with a step of 0.01.
  const current = Math.round(await read() * 100);
  if (!Number.isFinite(current) || current < 0 || current > 100) throw Error("SUNO_CN_WEIGHT_UNAVAILABLE");
  for (let remaining = Math.abs(target - current); remaining > 0; remaining--) {
    await slider.press(target > current ? "ArrowRight" : "ArrowLeft", { timeout });
  }
  if (Math.round(await read() * 100) !== target) throw Error("SUNO_CN_WEIGHT_UNAVAILABLE");
}

type SunoFormControlStep =
  | "MODEL_WAIT" | "LAYOUT" | "PROMO" | "SESSION" | "MODEL_SELECT"
  | "TEXT_MODE" | "INSPIRATION" | "INSTRUMENTAL_SWITCH" | "CUSTOM_MODE"
  | "CUSTOM_PARAMETERS" | "CUSTOM_VOICE" | "CUSTOM_TIMBRE" | "VALUE_READBACK"
  | "INSPIRATION_READBACK" | "INSTRUMENTAL_READBACK";

function controlFailure(step: SunoFormControlStep, error: unknown) {
  const errorName = error instanceof Error ? error.name : "";
  const causeClass = errorName === "TimeoutError" ? "TIMEOUT"
    : errorName === "TypeError" ? "TYPE_ERROR"
      : errorName === "AbortError" ? "ABORT"
        : errorName === "Error" ? "ERROR" : "OTHER";
  // Persist only a fixed step and a coarse exception class. Playwright messages
  // can contain page text, selector details, or other transient page contents.
  return Error(`SUNO_CN_CONTROL_${step}_${causeClass}`, {
    cause: { name: causeClass, timeout: causeClass === "TIMEOUT" },
  });
}

type SunoBrowserOptions = Partial<typeof timeouts> & {
  versions?: readonly PuleVersion[];
  prepareOnly?: boolean;
  resumeRows?: PlanPuleSunoRows;
};
type SunoDownloadState = {
  resumeRows?: PlanPuleSunoRows;
  pendingVersions: Set<PuleVersion>;
  retriesByVersion: Record<PuleVersion, number>;
  renamePending: boolean;
};
class ReopenSunoWavMenu extends Error {}

export async function runSunoCnBrowser(page: Page, input: PulePageInput, hooks: PulePageHooks,
  options: SunoBrowserOptions = {}) {
  const versions = sunoVersions.filter(version => !options.versions || options.versions.includes(version));
  const downloadState: SunoDownloadState = {
    resumeRows: options.resumeRows,
    pendingVersions: new Set(versions),
    retriesByVersion: { A: puleDownloadRetryLimit, B: puleDownloadRetryLimit },
    renamePending: !options.resumeRows,
  };
  for (let retries = 0; ; retries++) {
    try {
      await runSunoCnBrowserPass(page, input, hooks, options, downloadState, retries > 0);
      break;
    } catch (error) {
      if (!(error instanceof ReopenSunoWavMenu)) throw error;
      if (retries >= puleDownloadRetryLimit) throw error.cause;
    }
  }
  if (options.prepareOnly && !options.resumeRows) return;
  await hooks.step("cover");
  for (const version of versions) {
    const title = version === "A" ? input.title : input.alternateTitle ?? input.title;
    await hooks.generateCover(version, input.requestId + ":" + version, title);
  }
}

async function runSunoCnBrowserPass(page: Page, input: PulePageInput, hooks: PulePageHooks,
  options: SunoBrowserOptions, downloadState: SunoDownloadState, reopening: boolean) {
  const { resumeRows } = downloadState;
  const { control, generation, lyricPreflight, prepare, download, downloadStart, menuOpen, poll } = { ...timeouts, ...options };
  const entry = new URL(platformPageUrls.suno_cn);
  const create = new URL(entry.pathname, sunoCnOrigin);
  const params = new URLSearchParams(entry.hash.split("?")[1]);
  params.set("model", "suno");
  create.hash = "/create?" + params;
  const guard = async () => {
    await hooks.guard();
    if (new URL(page.url()).origin !== sunoCnOrigin) throw Error("SUNO_CN_PAGE_CHANGED");
  };
  let downloadAbort: AbortController | undefined;
  let downloadEvent: Promise<void> | undefined;
  let capturedDownload: Download | undefined;
  let downloadCaptureError: unknown;
  const beginDownloadCapture = () => {
    downloadAbort?.abort();
    capturedDownload = undefined;
    downloadCaptureError = undefined;
    const controller = new AbortController();
    downloadAbort = controller;
    downloadEvent = page.waitForEvent("download", { timeout: 0, signal: controller.signal }).then(file => {
      capturedDownload = file;
    }).catch(error => {
      if (!controller.signal.aborted) downloadCaptureError = error;
    });
  };
  const endDownloadCapture = () => {
    downloadAbort?.abort();
    downloadAbort = undefined;
    downloadEvent = undefined;
  };
  const waitForNativeDownload = async (timeout: number): Promise<Download | undefined> => {
    const deadline = performance.now() + timeout;
    const signal = downloadAbort?.signal;
    while (performance.now() < deadline) {
      if (signal?.aborted) return undefined;
      await guard();
      if (capturedDownload) return capturedDownload;
      if (downloadCaptureError) throw downloadCaptureError;
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      if (downloadEvent) await Promise.race([downloadEvent, delay(Math.min(poll, remaining))]);
      else await delay(Math.min(poll, remaining));
    }
    if (signal?.aborted) return undefined;
    if (downloadCaptureError) throw downloadCaptureError;
    return capturedDownload;
  };
  const click = async (locator: Locator) => {
    await guard();
    await visible(locator).click({ timeout: control });
  };
  const login = visible(page.getByRole("button", { name: "登录", exact: true }));
  const signedIn = async (restoring = false) => {
    if (restoring && await login.count()) {
      await login.first().waitFor({ state: "hidden", timeout: control }).catch(error => {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      });
      await guard();
    }
    if (await login.count()) throw Error("SUNO_CN_LOGIN_REQUIRED");
  };
  await hooks.guard();
  await hooks.step("opening");
  if (reopening) await guard();
  const response = reopening && page.url() === create.href ? null
    : await navigatePlatformPage(page, create.href, control, { platform: "SUNO_CN", origin: sunoCnOrigin, guard: hooks.guard });
  if (reopening && response === null) {
    // A same-document navigation on the creation SPA can leave the old menu mounted.
    await guard();
    await page.reload({ waitUntil: "domcontentloaded", timeout: control }).catch(async error => {
      await hooks.guard();
      const failure = browserConnectionFailure(error);
      if (failure) throw Error("SUNO_CN_BROWSER_" + failure.code);
      throw error;
    });
  }
  await guard();
  const model = page.locator(".create-model .current-model");
  await hooks.step("form");
  const form = page.locator(".c-suno");
  const listByClass = page.locator(listSelector);
  const anchoredList = page.locator(`xpath=${songsPanelXPath}`);
  const anchoredCount = await anchoredList.count();
  const useClassBasedList = await listByClass.locator(itemSelector).count() > 0 || anchoredCount === 0;
  if (!useClassBasedList && anchoredCount !== 1) throw Error("SUNO_CN_LIST_AMBIGUOUS");
  const list = useClassBasedList ? listByClass : anchoredList;
  const textMode = input.creationMode === "text";
  const usesLyricField = !textMode && !input.instrumental;
  const lyricField = visible(form.locator('[aria-labelledby="suno-custom-lyrics-heading"] textarea'));
  const verifyLyricField = async () => {
    if (usesLyricField && await lyricField.inputValue({ timeout: control }) !== textareaValue(input.lyrics))
      throw Error("SUNO_CN_CONTROL_CUSTOM_PARAMETERS_READBACK_MISMATCH");
  };
  let controlStep: SunoFormControlStep = "MODEL_WAIT";
  try {
    await visible(model).waitFor({ state: "visible", timeout: control });
    await guard();
    controlStep = "LAYOUT";
    await keepWorkspaceInView(model);
    controlStep = "PROMO";
    const promo = visible(page.getByRole("dialog", { name: "新人签到赠送", exact: true }));
    const dismiss = promo.getByRole("button", { name: "关闭此对话框", exact: true });
    if (await dismiss.count() === 1) await click(dismiss);
    controlStep = "SESSION";
    await signedIn(true);
    if (!resumeRows) {
      controlStep = "MODEL_SELECT";
      if (!(await model.innerText()).includes("苏诺模型")) {
        await click(model);
        await click(page.locator(".model-dropdown-list").getByText("苏诺模型", { exact: true }));
      }
      if (textMode) {
        controlStep = "TEXT_MODE";
        await click(form.getByText("文生音乐", { exact: true }));
        controlStep = "INSPIRATION";
        const inspiration = visible(form.locator(".song-desc-field textarea"));
        await inspiration.fill(input.inspiration ?? "", { timeout: control });
        controlStep = "INSTRUMENTAL_SWITCH";
        const pureMusic = form.locator('.pure-music input.el-switch__input[role="switch"]');
        await pureMusic.waitFor({ state: "attached", timeout: control });
        if ((await pureMusic.getAttribute("aria-checked")) !== String(input.instrumental))
          await click(form.locator(".pure-music .el-switch__core"));
        controlStep = "INSPIRATION_READBACK";
        if (await inspiration.inputValue() !== (input.inspiration ?? "").replace(/\r\n?/gu, "\n"))
          throw Error("SUNO_CN_CONTROL_INSPIRATION_READBACK_MISMATCH");
        controlStep = "INSTRUMENTAL_READBACK";
        if ((await pureMusic.getAttribute("aria-checked")) !== String(input.instrumental))
          throw Error("SUNO_CN_CONTROL_INSTRUMENTAL_READBACK_MISMATCH");
      } else {
        controlStep = "CUSTOM_MODE";
        await click(form.getByText("自定义模式", { exact: true }));
        controlStep = "INSTRUMENTAL_SWITCH";
        const title = visible(form.getByPlaceholder("请输入歌曲名称", { exact: true }));
        const style = visible(form.locator(".custom-style-area textarea"));
        const pureMusic = form.locator('.custom-vocal-row [role="switch"]');
        await pureMusic.waitFor({ state: "attached", timeout: control });
        if ((await pureMusic.getAttribute("aria-checked")) !== String(input.instrumental))
          await click(form.locator(".custom-vocal-row .el-switch__core"));
        if ((await pureMusic.getAttribute("aria-checked")) !== String(input.instrumental))
          throw Error("SUNO_CN_CONTROL_INSTRUMENTAL_READBACK_MISMATCH");
        controlStep = "CUSTOM_PARAMETERS";
        await title.fill(input.title, { timeout: control });
        await style.fill(input.style, { timeout: control });
        const voice = input.gender === "female" ? "女声" : input.gender === "male" ? "男声" : "随机";
        const voiceOption = form.locator(".custom-vocal-segment").getByRole("button", { name: voice, exact: true });
        if (usesLyricField) {
          controlStep = "CUSTOM_VOICE";
          await lyricField.fill(input.lyrics, { timeout: control });
          await click(voiceOption);
          await verifyLyricField();
        }
        if (input.timbre && !input.instrumental) {
          controlStep = "CUSTOM_TIMBRE";
          const advanced = form.locator('button[aria-controls="suno-custom-advanced-content"]');
          await advanced.waitFor({ state: "visible", timeout: control });
          if (await advanced.getAttribute("aria-expanded") !== "true") await click(advanced);
          const section = form.locator(".persona-select-section");
          await click(section.getByText("选择音色", { exact: true }));
          const dialog = visible(page.locator(".persona-list-content"));
          try {
            const names = visible(dialog.locator(".mine-list"));
            const sound = visible(names.getByText(input.timbre, { exact: true }));
            const next = visible(dialog.locator(".pagination-wrapper .btn-next"));
            await names.waitFor({ state: "visible", timeout: control });
            while (await sound.count() === 0 && await next.count() === 1 && await next.isEnabled()) {
              const previous = await names.innerText();
              await click(next);
              await page.waitForFunction(text => {
                const list = document.querySelector<HTMLElement>(".persona-list-content .mine-list");
                return !!list?.innerText && list.innerText !== text;
              }, previous, { timeout: control });
            }
            await click(sound);
          } catch (error) {
            await guard();
            throw Error("SUNO_CN_TIMBRE_UNAVAILABLE", { cause: error });
          }
          await dialog.waitFor({ state: "hidden", timeout: control });
          const weights = form.locator("#suno-custom-advanced-content");
          await setWeight(weights.locator(".audio-weight-section").getByRole("slider"), input.timbreWeight, control);
          await setWeight(weights.getByRole("slider", { name: "风格参考度", exact: true }), input.styleWeight, control);
        }
        controlStep = "VALUE_READBACK";
        if (await title.inputValue() !== input.title || await style.inputValue() !== input.style.replace(/\r\n?/gu, "\n") ||
            (!input.instrumental && !await voiceOption.evaluate(option => option.classList.contains("is-active")))) {
          throw Error("SUNO_CN_CONTROL_CUSTOM_PARAMETERS_READBACK_MISMATCH");
        }
      }
    }
  } catch (error) {
    await guard();
    if (error instanceof Error && error.message.startsWith("SUNO_CN_")) throw error;
    if (await visible(page.getByText(/请先登录|手机号登录|扫码登录/u)).count()) throw Error("SUNO_CN_LOGIN_REQUIRED");
    throw controlFailure(controlStep, error);
  }

  const rows = useClassBasedList ? list.locator(itemSelector) : page.locator(`xpath=${songsRowsXPath}`);
  const empty = list.getByText(/^\s*暂无作品[~～]?\s*$/u);
  const pending = visible(list.getByText(pendingSelector).and(list.locator(":not(.song-title)")));
  try {
    await visible(rows.first().locator(titleSelector).or(empty).or(pending)).first().waitFor({ state: "visible", timeout: control });
  } catch (error) {
    await guard();
    await signedIn();
    throw Error("SUNO_CN_LIST_UNAVAILABLE", { cause: error });
  }
  const titles = [input.title, input.alternateTitle ?? input.title];
  const pageTitles = [...titles];
  const ids = [input.requestId + ":A", input.requestId + ":B"];
  let baseline: ElementHandle[] = [];
  let pair: ElementHandle[] = [];
  let originalRows: Awaited<ReturnType<typeof readProviderRows>> = [];
  try {
    if (resumeRows) {
      await hooks.step("download");
      for (const [index, rowInfo] of resumeRows.entries()) {
        await guard();
        if (!rowInfo.providerId && !rowInfo.createdAt) throw Error("SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING");
        const rowIndex = await waitForResumeRow(rows, rowInfo, index === 0 ? "A" : "B", control, poll, guard);
        const row = rows.nth(rowIndex);
        await visible(row).waitFor({ state: "visible", timeout: control }).catch(() => {
          throw Error(`SUNO_CN_WAV_RECOVERY_ROW_NOT_VISIBLE_${index === 0 ? "A" : "B"}`);
        });
        const handle = await row.elementHandle();
        if (!handle) throw Error(`SUNO_CN_WAV_RECOVERY_ROW_DISAPPEARED_${index === 0 ? "A" : "B"}`);
        pair.push(handle);
        const [currentRow] = await readProviderRows(page, [handle]);
        const allowedTitles = new Set([rowInfo.title, titles[index], input.title]);
        const more = await moreControl(handle);
        const hasMore = !!more;
        await more?.dispose();
        const sameIdentity = rowInfo.providerId
          ? currentRow.providerId === rowInfo.providerId
          : currentRow.title === rowInfo.title && currentRow.createdAt === rowInfo.createdAt;
        if (!currentRow.title || !allowedTitles.has(currentRow.title) || !hasMore || !sameIdentity)
          throw Error(`SUNO_CN_WAV_RECOVERY_ROW_CHANGED_${index === 0 ? "A" : "B"}`);
        pageTitles[index] = currentRow.title;
      }
      // ID and title/time lookups can independently match the same provider row.
      const sameRow = await page.evaluate(([first, second]) => first === second, pair);
      await guard();
      if (sameRow) throw Error("SUNO_CN_WAV_RECOVERY_PAIR_CONFLICT");
      originalRows = await readProviderRows(page, pair);
    } else {
      await hooks.beforeGeneration?.();
      await guard();
      if (await pending.count()) throw Error("SUNO_CN_EXISTING_GENERATION");
      baseline = await rows.elementHandles();
      const previousTitle = await baseline[0]?.evaluate((row, selector) =>
        row instanceof Element ? row.querySelector(selector)?.textContent?.trim() : undefined, titleSelector);
      if (baseline.length && !previousTitle) throw Error("SUNO_CN_LIST_UNAVAILABLE");
      const submit = textMode
        ? visible(form.locator(".create-action .create-btn"))
        : visible(form.getByRole("button", { name: createSelector }).and(form.locator(".suno-custom-create-action")));
      await submit.click({ trial: true, timeout: control }).catch(async error => {
        await guard();
        await signedIn();
        throw Error("SUNO_CN_SUBMIT_UNAVAILABLE", { cause: error });
      });
      await guard();
      await signedIn();
      if (await pending.count()) throw Error("SUNO_CN_EXISTING_GENERATION");
      await verifyLyricField();
      await hooks.step("generation");
      await hooks.beforeCharge("generation");
      await click(submit).catch(async error => {
        await guard();
        throw Error("SUNO_CN_SUBMIT_UNCONFIRMED", { cause: error });
      });

      const preflightWarning = (title: string) => visible(page.getByRole("dialog", { name: title, exact: true }).or(
        page.locator(".el-message-box__title").and(page.getByText(title, { exact: true })),
      ));
      const vocalConflict = preflightWarning("人声设定冲突");
      const insufficientCredits = preflightWarning("积分不足");
      const optimizedLyrics = visible(page.locator(".lyrics-preflight-dialog"))
        .getByRole("button", { name: "提交校验后歌词", exact: true });
      const lyricPreflightDeadline = Date.now() + lyricPreflight;
      for (;;) {
        await guard();
        if (await vocalConflict.count()) throw Error("SUNO_CN_VOCAL_STYLE_CONFLICT");
        if (await insufficientCredits.count()) throw Error("SUNO_CN_INSUFFICIENT_CREDITS");
        const optimizedCount = await optimizedLyrics.count();
        if (optimizedCount === 1) {
          await click(optimizedLyrics).catch(async error => {
            await guard();
            if (await optimizedLyrics.count()) throw Error("SUNO_CN_LYRICS_CONFIRM_UNAVAILABLE", { cause: error });
          });
          break;
        }
        if (optimizedCount > 1) throw Error("SUNO_CN_LYRICS_CONFIRM_AMBIGUOUS");
        const remaining = lyricPreflightDeadline - Date.now();
        if (remaining <= 0) break;
        await delay(Math.min(poll, remaining));
      }

      const started = Date.now();
      const lyricChecks = [".lyrics-preflight-dialog", ".pronunciation-preview-dialog"]
        .map(selector => visible(page.locator(selector)).getByRole("button", { name: "提交原歌词", exact: true }));
      const approved = new Set<Locator>();
      while (Date.now() - started < generation) {
        await guard();
        if (await vocalConflict.count()) throw Error("SUNO_CN_VOCAL_STYLE_CONFLICT");
        if (await insufficientCredits.count()) throw Error("SUNO_CN_INSUFFICIENT_CREDITS");
        for (const original of lyricChecks) {
          if (!approved.has(original) && await visible(original).count() === 1) {
            approved.add(original);
            await click(original).catch(async error => {
              await guard();
              if (await visible(original).count()) throw Error("SUNO_CN_LYRICS_CONFIRM_UNAVAILABLE", { cause: error });
            });
          }
        }
        if (!await pending.count()) {
          pair = await readyPair(page, rows, baseline, textMode ? undefined : input.title) ?? [];
          if (pair.length) break;
        }
        await delay(poll);
      }
      if (!pair.length) throw Error("SUNO_CN_RESULT_UNCLEAR");
      if (!textMode && input.title === previousTitle) throw Error("SUNO_CN_FIRST_TITLE_UNCHANGED");
      originalRows = await readProviderRows(page, pair);
      if (originalRows.some(row => !row.title)) throw Error("SUNO_CN_RESULT_UNCLEAR");
      pageTitles.splice(0, pageTitles.length, ...originalRows.map(row => row.title));
      const initialRows = planPuleSunoRows.safeParse(originalRows);
      await hooks.identify(ids, initialRows.success ? initialRows.data : undefined);
      if (initialRows.success) downloadState.resumeRows = initialRows.data;
    }

    if (!pair.length) throw Error("SUNO_CN_RESULT_UNCLEAR");
    const checkpointOriginalRows = async () => {
      await guard();
      const rows = await readProviderRows(page, pair);
      for (const [index, row] of rows.entries()) {
        const original = originalRows[index];
        const unchanged = original.providerId ? row.providerId === original.providerId
          : !original.createdAt || row.createdAt === original.createdAt;
        if (row.title !== pageTitles[index] || !unchanged) throw Error("SUNO_CN_RESULT_UNCLEAR");
      }
      const verified = planPuleSunoRows.safeParse(rows);
      if (verified.success) {
        await guard();
        await hooks.identify(ids, verified.data);
        downloadState.resumeRows = verified.data;
      }
    };
    const assertSong = async (row: ElementHandle, expected: string) => {
      await guard();
      const [current] = await readProviderRows(page, [row]);
      const original = downloadState.resumeRows?.[pair.indexOf(row)] ?? originalRows[pair.indexOf(row)];
      const sameIdentity = !original || (original.providerId
        ? current.providerId === original.providerId
        : current.createdAt === original.createdAt);
      if (current.title !== expected || !sameIdentity) throw Error("SUNO_CN_RESULT_UNCLEAR");
    };
    const directMenus = visible(page.locator(".menu_popover--mega, .suno-work-menu"));
    const songMenus = directMenus.or(visible(page.locator(".menu_popover, [data-testid='more-menu-mega']")));
    const submenus = visible(page.locator(".menu_popover_sub"));
    const openMenus = songMenus.or(submenus);
      const moreMenuOpen = async (row: ElementHandle) => {
        const more = await moreControl(row);
        const expanded = more ? await more.evaluate(node =>
          node.closest("[aria-expanded]")?.getAttribute("aria-expanded") ?? null) : null;
        await more?.dispose();
        return expanded === null ? await openMenus.count() > 0 : expanded === "true";
      };
      const closeMoreMenu = async (row: ElementHandle, timeout = () => control) => {
        for (let attempt = 0; attempt < 2 && await moreMenuOpen(row); attempt++) {
          await page.keyboard.press("Escape");
          await guard();
        }
        if (!(await moreMenuOpen(row))) return true;
        const more = await moreControl(row);
        if (!more) return false;
        try { await more.click({ timeout: timeout() }); }
        catch { await guard(); return false; }
        finally { await more.dispose(); }
        return !(await moreMenuOpen(row));
      };
      const menuItem = async (row: ElementHandle, expected: string, heading: string,
        label: string | RegExp, failure: string, timeout = () => control) => {
        await assertSong(row, expected);
        const more = await moreControl(row);
        if (!more) throw Error(failure);
        let menu = songMenus;
        const resolveMenuAction = async () => {
          const item = visible(menu.getByRole("menuitem", { name: label, exact: true }));
          if (await item.count()) return item;
          if (label === wavMenuLabel) {
            const span = visible(menu.locator('xpath=.//span[text()="下载 WAV"]'));
            if (await span.count()) return span;
          }
          return visible(menu.getByText(label, { exact: true }));
        };
        try {
          if (!await moreMenuOpen(row)) await more.click({ timeout: timeout() });
          const popupId = await more.evaluate(node => node.closest("[aria-controls]")?.getAttribute("aria-controls"));
          const popup = popupId && /^[\w:-]+$/u.test(popupId) ? visible(page.locator(`[id="${popupId}"]`)) : undefined;
          await (popup?.or(songMenus) ?? songMenus).first().waitFor({ state: "visible", timeout: timeout() });
          if (popup && await popup.count()) menu = popup;
          else if (await directMenus.count()) menu = directMenus;

          // The site can serve a direct menu on the older song list layout.
          const headingText = visible(menu.getByText(heading, { exact: true }));
          const initialAction = await resolveMenuAction();
          const hasSubmenu = await menu.and(directMenus).count() === 0 &&
            await headingText.count() === 1 && await initialAction.count() === 0;
          if (hasSubmenu) {
            await headingText.hover({ timeout: timeout() });
            menu = menu.or(submenus);
          } else {
            await delay(menuOpen);
            if (!await moreMenuOpen(row)) {
              const expandedOther = visible(page.locator(moreSelector).and(page.locator('[aria-expanded="true"]')));
              const action = await resolveMenuAction();
              if (await expandedOther.count() || await action.count() !== 1) throw Error(failure);
            }
          }
        } catch (error) {
          await guard();
          throw Error(failure, { cause: error });
        } finally { await more.dispose(); }
        await assertSong(row, expected);
        try {
          let menuAction = await resolveMenuAction();
          const deadline = performance.now() + timeout();
          for (let scroll = 0; scroll < 12 && await menuAction.count() === 0 && performance.now() < deadline; scroll++) {
            await scrollOpenSongMenu(menu);
            await assertSong(row, expected);
            await delay(Math.min(poll, Math.max(1, Math.ceil(deadline - performance.now()))));
            menuAction = await resolveMenuAction();
          }
          if (await menuAction.count() !== 1) throw Error("SUNO_CN_MENU_ACTION_AMBIGUOUS_OR_MISSING");
          await menuAction.scrollIntoViewIfNeeded({ timeout: timeout() });
          await menuAction.click({ timeout: timeout() });
        } catch (error) {
          await guard();
          if (error instanceof Error && error.message === "SUNO_CN_RESULT_UNCLEAR") throw error;
          throw Error(failure, { cause: error });
        }
      };
      const renameThrough = async (throughIndex: number) => {
      if (!downloadState.renamePending) return;
      if (textMode) {
        await hooks.step("rename");
        const rename = visible(page.locator('[role="dialog"], .el-dialog').filter({
          has: page.getByText("修改歌曲名称", { exact: true }),
        }));
        for (const index of [0, 1].filter(index => index <= throughIndex)) {
          const currentTitle = pageTitles[index], targetTitle = titles[index];
          if (currentTitle === targetTitle) continue;
          await menuItem(pair[index], currentTitle, "编辑管理", renameMenuLabel, "SUNO_CN_RENAME_MENU_UNAVAILABLE");
          await rename.getByRole("textbox").fill(targetTitle, { timeout: control });
          await click(rename.getByRole("button", { name: /^(确定|确认)$/u }));
          await page.waitForFunction(({ row, title }) =>
            row instanceof Element && row.isConnected && row.querySelector(".song-title")?.textContent?.trim() === title,
            { row: pair[index], title: targetTitle }, { timeout: control }).catch(() => { throw Error("SUNO_CN_RENAME_UNCONFIRMED"); });
          pageTitles[index] = targetTitle;
          // One successful rename can distinguish previously identical title and timestamp pairs.
          await checkpointOriginalRows();
        }
      } else if (throughIndex >= 1 && titles[1] !== pageTitles[1]) {
        await hooks.step("rename");
        const rename = visible(page.locator('[role="dialog"], .el-dialog').filter({
          has: page.getByText("修改歌曲名称", { exact: true }),
        }));
        try {
          await menuItem(pair[1], pageTitles[1], "编辑管理", renameMenuLabel, "SUNO_CN_RENAME_MENU_UNAVAILABLE");
          await rename.getByRole("textbox").fill(titles[1], { timeout: control });
          await click(rename.getByRole("button", { name: /^(确定|确认)$/u }));
          await page.waitForFunction(({ row, title }) =>
            row instanceof Element && row.isConnected && row.querySelector(".song-title")?.textContent?.trim() === title,
            { row: pair[1], title: titles[1] }, { timeout: control }).catch(() => { throw Error("SUNO_CN_RENAME_UNCONFIRMED"); });
          pageTitles[1] = titles[1];
        } catch (error) {
          await guard();
          const actualTitle = await pair[1].evaluate((row, selector) =>
            row instanceof Element ? row.querySelector(selector)?.textContent?.trim() : undefined, titleSelector);
          const renameFailure = error instanceof Error &&
            ["SUNO_CN_RENAME_MENU_UNAVAILABLE", "SUNO_CN_RENAME_UNCONFIRMED"].includes(error.message);
          if (!renameFailure || actualTitle !== input.title || await rename.count()) throw error;
          if (!(await closeMoreMenu(pair[1], () => control))) throw error;
          pageTitles[1] = input.title;
        }
      }

        if (!textMode) await checkpointOriginalRows();
        if (throughIndex >= 1) downloadState.renamePending = false;
      };
      if (options.prepareOnly && !resumeRows) {
        await renameThrough(1);
        return;
      }

      const dialog = visible(page.locator('.download-dialog-body, [role="dialog"]:not(:has(.download-dialog-body)), .el-dialog:not(:has(.download-dialog-body))').filter({
        has: page.getByText("WAV 音频下载", { exact: true }),
      }));
      const wave = visible(dialog.getByRole("button", { name: /^下载\s*WAV$/iu }));
      const timeoutNotice = visible(page.getByText(/^\s*获取\s*WAV\s*文件超时[，,]\s*请稍后重试\s*[。！!]?\s*$/iu));
      const conversionFailure = visible(page.getByText(/^\s*创建\s*WAV\s*转换任务失败\s*[。！!]?\s*$/iu));
      const retryNotice = timeoutNotice.or(conversionFailure);

      for (const [index, version] of sunoVersions.entries()) {
        if (!downloadState.pendingVersions.has(version)) continue;
        await renameThrough(index);
        if (index === 0 && !downloadState.resumeRows) await renameThrough(1);
        await hooks.step("download");
        await hooks.audioProgress?.("preparing", version);
        const row = pair[index], title = pageTitles[index];
        const useRetry = () => {
          if (downloadState.retriesByVersion[version] <= 0) return false;
          downloadState.retriesByVersion[version]--;
          return true;
        };
        const refreshAfterPrepareTimeout = (): never => {
          const failure = Error("SUNO_CN_WAV_UNAVAILABLE");
          if (!useRetry() || !downloadState.resumeRows) throw failure;
          // The provider may leave the conversion modal pending indefinitely. Reload only
          // after the verified pair has been checkpointed so the same song can be found again.
          throw new ReopenSunoWavMenu(failure.message, { cause: failure });
        };
        // The current Suno page starts a browser download from the menu itself; the legacy page
        // opens a WAV dialog first. Capture before either action so both paths feed one validator.
        const prepareWave = async (initialDeadline: number): Promise<Download | undefined> => {
          let deadline = initialDeadline;
          const controlTime = () => Math.max(1, Math.min(control, Math.ceil(deadline - performance.now())));
          for (;;) {
            if (capturedDownload) return capturedDownload;
            await assertSong(row, title);
            const openDialogCount = await dialog.count();
            if (openDialogCount > 1) throw Error(`SUNO_CN_WAV_MULTIPLE_DIALOGS_${version}`);
            const dialogAlreadyOpen = openDialogCount === 1;
            const priorNotices = await retryNotice.elementHandles();
            try {
              if (!dialogAlreadyOpen) {
                try {
                  await menuItem(row, title, "下载导出", wavMenuLabel, waveMenuUnavailable, controlTime);
                } catch (error) {
                  if (!(error instanceof Error) || error.message !== waveMenuUnavailable) throw error;
                  if (capturedDownload) return capturedDownload;
                  if (await dialog.count()) continue;
                  await assertSong(row, title);
                  await signedIn();
                  const wavDialogOpened = await dialog.count();
                  if (capturedDownload) return capturedDownload;
                  if (wavDialogOpened) continue;
                  if (!useRetry()) throw error;
                  if (downloadState.resumeRows) throw new ReopenSunoWavMenu(waveMenuUnavailable, { cause: error });
                  if (performance.now() >= deadline) throw error;
                  // Keep the verified row handle when there is no identity to restore after a reload.
                  if (!(await closeMoreMenu(row, controlTime))) throw error;
                  await assertSong(row, title);
                  if (performance.now() >= deadline) throw error;
                  continue;
                }
                const signalTimeout = Math.max(1, Math.min(Math.max(control, downloadStart),
                  Math.ceil(deadline - performance.now())));
                const nativeStart = waitForNativeDownload(signalTimeout);
                const dialogStart = dialog.waitFor({ state: "visible", timeout: signalTimeout }).then(() => true)
                  .catch(error => {
                    if (error instanceof Error && error.name === "TimeoutError") return false;
                    throw error;
                  });
                const state = await Promise.race([
                  nativeStart.then(file => file ? { kind: "download" as const, file } : undefined),
                  dialogStart.then(visible => visible ? { kind: "dialog" as const } : undefined),
                ]);
                if (state?.kind === "download") return state.file;
                if (state?.kind !== "dialog") {
                  const [lateDownload, dialogVisible] = await Promise.all([nativeStart, dialogStart]);
                  if (lateDownload) return lateDownload;
                  if (dialogVisible) continue;
                  if (capturedDownload) return capturedDownload;
                  throw Error("SUNO_CN_DOWNLOAD_NOT_STARTED");
                }
              }
              while (performance.now() < deadline) {
                await guard();
                if (capturedDownload) return capturedDownload;
                if (await wave.count() === 1) return;
                if (!await dialog.count()) break;
                await delay(poll);
              }
              if (performance.now() >= deadline && await dialog.count()) {
                refreshAfterPrepareTimeout();
              }
              if (performance.now() >= deadline) {
                refreshAfterPrepareTimeout();
              }
              // Closing the preparation dialog can precede either the native download event or
              // the site's conversion notice. Give that same request time to settle before retrying.
              const handoffDeadline = Math.min(deadline, performance.now() + downloadStart);
              let retryable = false;
              while (performance.now() < handoffDeadline) {
                await guard();
                if (capturedDownload) return capturedDownload;
                if (downloadCaptureError) throw downloadCaptureError;
                if (await dialog.count()) break;
                retryable = await retryNotice.evaluateAll((notices, prior) =>
                  notices.some(notice => !prior.includes(notice)), priorNotices);
                if (retryable) break;
                await delay(Math.min(poll, Math.max(1, Math.ceil(handoffDeadline - performance.now()))));
              }
              if (capturedDownload) return capturedDownload;
              if (await dialog.count()) continue;
              if (!retryable) throw Error(`SUNO_CN_WAV_DOWNLOAD_HANDOFF_MISSING_${version}`);
              if (!useRetry()) throw Error(await conversionFailure.count()
                ? `SUNO_CN_WAV_CONVERSION_RETRIES_EXHAUSTED_${version}` : "SUNO_CN_WAV_UNAVAILABLE");
            } finally { await Promise.all(priorNotices.map(notice => notice.dispose())); }
          }
        };
        beginDownloadCapture();
        let preparedDownload: Download | undefined;
        for (;;) {
          try {
            preparedDownload = await prepareWave(performance.now() + prepare);
            break;
          } catch (error) {
            if (!(error instanceof Error) || error.message !== "SUNO_CN_DOWNLOAD_NOT_STARTED" || !useRetry()) throw error;
            await guard();
          }
        }
        const deadline = performance.now() + download;
        const receive = async (startWait: number) => {
          await assertSong(row, title);
          if (capturedDownload) return capturedDownload;
          const remaining = Math.ceil(deadline - performance.now());
          if (remaining <= 0) throw Error("SUNO_CN_DOWNLOAD_NOT_STARTED");
          const [file] = await Promise.all([
            waitForNativeDownload(Math.min(remaining, startWait)).then(downloaded => {
              if (!downloaded) throw Error("SUNO_CN_DOWNLOAD_NOT_STARTED");
              return downloaded;
            }),
            click(wave).catch(async error => {
              await guard();
              if (capturedDownload) return capturedDownload;
              throw Error("SUNO_CN_WAV_CONFIRM_UNAVAILABLE", { cause: error });
            }),
          ]);
          return file;
        };
        await hooks.audioProgress?.("downloading", version);
        const file = preparedDownload ?? await receive(downloadStart).catch(async error => {
          if (!(error instanceof Error) || error.message !== "SUNO_CN_DOWNLOAD_NOT_STARTED" ||
              performance.now() >= deadline || !useRetry()) throw error;
          await guard();
          if (!await dialog.count()) {
            preparedDownload = await prepareWave(performance.now() + prepare);
            if (preparedDownload) return preparedDownload;
          }
          return receive(download);
        });
        await hooks.step("receive");
        await hooks.saveWave(version, ids[index], file, titles[index]);
        downloadState.pendingVersions.delete(version);
        if (await dialog.count()) await dialog.waitFor({ state: "hidden", timeout: control }).catch(async error => {
            await guard();
            throw Error("SUNO_CN_WAV_DIALOG_STILL_OPEN", { cause: error });
          });
        endDownloadCapture();
      }
  } finally {
    endDownloadCapture();
    await Promise.all(pair.map(row => row.dispose()));
    await Promise.all(baseline.map(row => row.dispose()));
  }
}
