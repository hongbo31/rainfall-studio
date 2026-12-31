import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import type { Download, ElementHandle, Locator, Page, Request, Response } from "playwright-core";
import { platformPageUrls, sunoCnOrigin } from "../shared/platform-directory";
import { planPuleSunoRows, sunoCreationTime, type PlanPuleSunoRows } from "../shared/plan-pule";
import { puleDownloadRetryLimit, textareaValue, type PuleVersion } from "../shared/pule-browser";
import type { PulePageHooks, PulePageInput } from "./pule-browser-page";
import { browserConnectionFailure, navigatePlatformPage } from "./browser-navigation";
import { clickBrowserControl } from "./browser-control";
import type { SunoWavDiagnostic } from "../shared/automation-browser";
import { sizeOpenedBrowserPage } from "./browser-window";
import { traceBrowserOperation } from "./browser-step-log";
import { recoverPlatformLogin } from "./platform-login-recovery";

// WAV preparation can remain pending on the provider after generation has completed.
// Keep it separate from generation time and allow callers to override it per execution.
const timeouts = { control: 15_000, existingGeneration: 5 * 60_000, generation: 20 * 60_000, lyricPreflight: 20_000, prepare: 15 * 60_000, download: 5 * 60_000, downloadStart: 30_000, menuOpen: 1000, poll: 750 };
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
const wavMenuStableMs = 220;
const waveMenuUnavailable = "SUNO_CN_WAV_MENU_UNAVAILABLE";
const sunoVersions = ["A", "B"] as const;
const providerRetryDelays = [30_000, 60_000, 120_000] as const;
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

async function wavMenuActionReady(action: Locator, timeout: number) {
  return action.evaluate((node, label) => {
    if (!(node instanceof HTMLElement) || !new RegExp(label, "iu").test(node.innerText)) return false;
    const unavailable = ':disabled, [inert], [aria-disabled="true"], [aria-busy="true"], ' +
      '[data-disabled]:not([data-disabled="false"]), [data-loading="true"], [data-state="loading"]';
    if (node.closest(unavailable)) return false;
    const style = getComputedStyle(node);
    return node.getClientRects().length > 0 && style.visibility === "visible" && style.pointerEvents !== "none";
  }, wavMenuLabel.source, { timeout });
}

/** Observe requests during WAV preparation without recording request contents or changing routing. */
function observeSunoWavNetwork(page: Page, attempt: SunoWavAttempt) {
  const network = attempt.network ??= { requests: 0, failedRequests: 0, httpErrorResponses: 0 };
  const observed = new WeakMap<Request, number>();
  const onRequest = (request: Request) => {
    if (!["fetch", "xhr"].includes(request.resourceType())) return;
    const url = new URL(request.url());
    if (url.protocol !== "https:" || !(url.hostname === "suno.cn" || url.hostname.endsWith(".suno.cn"))) return;
    observed.set(request, performance.now());
    network.requests++;
  };
  const onResponse = (response: Response) => {
    const started = observed.get(response.request());
    if (started === undefined) return;
    network.slowestResponseMs = Math.max(network.slowestResponseMs ?? 0, Math.round(performance.now() - started));
    const status = response.status();
    if (status >= 400 && status <= 599) {
      network.httpErrorResponses++;
      network.lastHttpErrorStatus = status;
    }
  };
  const onFailed = (request: Request) => {
    if (!observed.has(request)) return;
    const error = /^net::(ERR_[A-Z0-9_]{1,64})$/u.exec(request.failure()?.errorText ?? "")?.[1];
    network.failedRequests++;
    if (error) network.lastBrowserError = error;
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  return () => {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
  };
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

async function readyPair(page: Page, rows: Locator, baseline: SunoProviderRow[], title: string | undefined,
  isStable: (snapshot: string) => boolean) {
  const candidates = await rows.elementHandles();
  const pair = candidates.slice(0, 2);
  let ready = false;
  try {
    const evidence = await readProviderRowEvidence(page, pair);
    const fresh = evidence.length === 2 && evidence.every(({ row, position }, index) =>
      position === index && !!row.title && (!!row.providerId || !!row.createdAt) &&
      (title === undefined || row.title === title) && !baseline.some(old =>
        old.providerId && row.providerId ? old.providerId === row.providerId :
          !!old.createdAt && old.createdAt === row.createdAt && old.title === row.title));
    ready = isStable(fresh ? JSON.stringify(evidence) : "") && fresh;
    if (ready) return { handles: pair, identities: evidence.map(({ row }) => row) };
  } finally {
    await Promise.all(candidates.slice(ready ? 2 : 0).map(row => row.dispose()));
  }
}

type SunoProviderRow = PlanPuleSunoRows[number];

async function readProviderRowEvidence(page: Page, handles?: ElementHandle[]) {
  const observed = await page.evaluate(({ handles, listSelector, itemSelector, titleSelector, createdAtSelector, moreSelector, songsRowsXPath }) => {
    const legacy = [...document.querySelectorAll(`${listSelector} ${itemSelector}`)];
    const found = document.evaluate(songsRowsXPath, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    const current = legacy.length ? legacy : Array.from({ length: found.snapshotLength }, (_, index) => found.snapshotItem(index));
    const rows = handles ?? current;
    return rows.map(node => {
      const position = current.indexOf(node);
      if (!(node instanceof Element) || !node.isConnected || position < 0)
        return { title: "", hasMore: false, position: -1 };
      const providerId = node.getAttribute("data-id")?.trim();
      const title = node.querySelector(titleSelector)?.textContent?.trim() ?? "";
      const meta = node.querySelector(createdAtSelector);
      const metaText = meta?.textContent?.trim();
      const timeTexts = [...(meta ?? node.querySelector(".song-content"))?.querySelectorAll("time, span, div") ?? []]
        .filter(element => !element.childElementCount && !element.closest(".song-title, .song-tags, [aria-hidden='true']"))
        .map(element => element.textContent?.trim() ?? "")
        .filter(value => value.length <= 100);
      const images = node.querySelectorAll("img");
      const image = images.length === 1 ? images[0] : undefined;
      const more = node.querySelector(moreSelector) ?? [...node.querySelectorAll("span")]
        .find(span => span.textContent?.trim() === "更多" && !span.closest(titleSelector));
      const hasMore = !!more && more.getClientRects().length > 0 && getComputedStyle(more).visibility === "visible" &&
        !more.closest(':disabled, [aria-disabled="true"], [inert]');
      return { providerId, title, metaText, timeTexts, coverUrl: image?.currentSrc || image?.src, hasMore, position };
    });
  }, { handles, listSelector, itemSelector, titleSelector, createdAtSelector, moreSelector, songsRowsXPath });
  return observed.map(({ providerId, title, metaText, timeTexts, coverUrl, hasMore, position }) => {
    const times = new Set(timeTexts?.map(sunoCreationTime).filter(Boolean));
    const createdAt = (metaText && sunoCreationTime(metaText)) || (times.size === 1 ? [...times][0] : metaText);
    const coverKey = createdAt && sunoCoverKey(coverUrl);
    const row: SunoProviderRow = { title, ...(providerId ? { providerId } : {}),
      ...(createdAt ? { createdAt } : {}), ...(coverKey ? { coverKey } : {}) };
    return { row, hasMore, position };
  });
}

function stableSunoSnapshot() {
  let previous = "";
  let reads = 0;
  return (snapshot: string) => {
    reads = !snapshot ? 0 : snapshot === previous ? reads + 1 : 1;
    previous = snapshot;
    return reads >= 3;
  };
}

async function readProviderRows(page: Page, handles: ElementHandle[]) {
  return (await readProviderRowEvidence(page, handles)).map(({ row }) => row);
}

function sunoCoverKey(src?: string) {
  if (!src) return;
  try {
    const url = new URL(src);
    if (url.protocol === "https:" && url.pathname !== "/" && !url.username && !url.password)
      return createHash("sha256").update(url.origin + url.pathname).digest("hex");
  } catch { /* A placeholder or missing image cannot identify a song. */ }
}

function matchesProviderRow(current: SunoProviderRow, saved: SunoProviderRow, allowedTitles: readonly string[]) {
  if (!allowedTitles.includes(current.title)) return false;
  if (saved.providerId) return current.providerId === saved.providerId;
  if (!saved.createdAt || current.createdAt !== (sunoCreationTime(saved.createdAt) ?? saved.createdAt)) return false;
  return saved.coverKey ? current.coverKey === saved.coverKey : current.title === saved.title;
}

async function waitForResumeRow(page: Page, rowInfo: PlanPuleSunoRows[number], version: PuleVersion,
  titles: readonly string[], timeout: number, poll: number, guard: () => Promise<void>, listLoading: () => Promise<boolean>) {
  const deadline = Date.now() + timeout;
  const isStable = stableSunoSnapshot();
  let matches: number[] = [];
  do {
    await guard();
    if (await listLoading()) {
      isStable("");
    } else {
      const snapshot = await readProviderRowEvidence(page);
      matches = snapshot.flatMap(({ row }, index) => matchesProviderRow(row, rowInfo, titles) ? [index] : []);
      if (isStable(JSON.stringify(snapshot))) {
        if (matches.length === 1 && snapshot[matches[0]].hasMore && !await listLoading()) return matches[0];
        if (matches.length > 1)
          throw Error(`SUNO_CN_WAV_RECOVERY_MATCH_COUNT_${version}_${matches.length > 99 ? "99_PLUS" : matches.length}`);
      }
    }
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

async function findInstrumentalSwitch(form: Locator, textMode: boolean) {
  const preferred = textMode
    ? form.locator('.pure-music [role="switch"], .pure-music input[type="checkbox"]')
    : form.locator('.custom-vocal-row [role="switch"], .custom-vocal-row input[type="checkbox"]');
  if (await preferred.count() === 1) return preferred.first();

  // The site has changed its switch markup before. Fall back to the control
  // associated with the visible “纯音乐” label instead of relying on its class.
  const controls = form.locator('[role="switch"], input[type="checkbox"]');
  const count = await controls.count();
  const matches: Array<{ index: number; visible: boolean }> = [];
  for (let index = 0; index < count; index++) {
    const candidate = controls.nth(index);
    const association = await candidate.evaluate(element => {
      const formRoot = element.closest(".c-suno");
      for (let ancestor = element.parentElement; ancestor && ancestor !== formRoot; ancestor = ancestor.parentElement) {
        const text = (ancestor as HTMLElement).innerText?.replace(/\s+/gu, " ").trim() ?? "";
        if (text.includes("纯音乐") && text.length <= 100) {
          const visual = element.matches("input")
            ? element.closest(".el-switch")?.querySelector(".el-switch__core") ?? element.parentElement
            : element;
          const style = visual instanceof HTMLElement ? getComputedStyle(visual) : undefined;
          return { associated: true, visible: !!visual?.getClientRects().length && style?.visibility !== "hidden" };
        }
      }
      return { associated: false, visible: false };
    });
    if (association.associated) matches.push({ index, visible: association.visible });
  }
  const visibleMatches = matches.filter(match => match.visible);
  const selected = visibleMatches.length === 1 ? visibleMatches : matches;
  if (selected.length === 1) return controls.nth(selected[0].index);
  if (selected.length > 1) throw Error("SUNO_CN_INSTRUMENTAL_SWITCH_AMBIGUOUS");
  return undefined;
}

async function instrumentalSwitchValue(control: Locator) {
  const ariaChecked = await control.getAttribute("aria-checked");
  if (ariaChecked === "true") return true;
  if (ariaChecked === "false") return false;
  return control.evaluate(element => element instanceof HTMLInputElement ? element.checked : undefined);
}

async function instrumentalSwitchClickTarget(control: Locator) {
  if (await control.isVisible()) return control;
  const root = control.locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " el-switch ")][1]');
  const core = visible(root.locator(".el-switch__core"));
  if (await core.count() === 1) return core;
  const label = visible(control.locator("xpath=ancestor::label[1]"));
  if (await label.count() === 1) return label;
  throw Error("SUNO_CN_INSTRUMENTAL_SWITCH_NOT_INTERACTIVE");
}

async function setInstrumentalSwitch(form: Locator, textMode: boolean, desired: boolean,
  timeout: number, guard: () => Promise<void>, click: (locator: Locator) => Promise<void>) {
  const deadline = Date.now() + Math.max(timeout, 30_000);
  let control: Locator | undefined;
  let current: boolean | undefined;
  while (Date.now() < deadline) {
    await guard();
    control = await findInstrumentalSwitch(form, textMode);
    if (control) {
      current = await instrumentalSwitchValue(control);
      if (current !== undefined) break;
    }
    await delay(Math.min(250, Math.max(1, deadline - Date.now())));
  }
  if (!control) throw Error("SUNO_CN_INSTRUMENTAL_SWITCH_NOT_FOUND");
  if (current === undefined) throw Error("SUNO_CN_INSTRUMENTAL_SWITCH_STATE_UNAVAILABLE");
  if (current !== desired) {
    const stateDeadline = Date.now() + Math.max(timeout, 30_000);
    let clickTimedOut = false;
    let retryAfter = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      await guard();
      control = await findInstrumentalSwitch(form, textMode);
      current = control ? await instrumentalSwitchValue(control) : undefined;
      if (current === desired) return;
      if (!control) throw Error("SUNO_CN_INSTRUMENTAL_SWITCH_NOT_FOUND");
      const target = await instrumentalSwitchClickTarget(control);
      try {
        await click(target);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        clickTimedOut = true;
        retryAfter = Date.now() + 1_500;
      }
      // A click can time out while the SPA is rendering the new control. Read
      // the live state before deciding whether to retry, so a late first click
      // can never be toggled back by the recovery click.
      while (Date.now() < stateDeadline) {
        await guard();
        control = await findInstrumentalSwitch(form, textMode);
        current = control ? await instrumentalSwitchValue(control) : undefined;
        if (current === desired) return;
        if (clickTimedOut && attempt === 0 && current !== undefined && Date.now() >= retryAfter) break;
        await delay(Math.min(200, Math.max(1, stateDeadline - Date.now())));
      }
      if (!clickTimedOut || attempt > 0 || Date.now() >= stateDeadline) break;
    }
    throw Error(clickTimedOut ? "SUNO_CN_INSTRUMENTAL_SWITCH_CLICK_TIMEOUT" : "SUNO_CN_INSTRUMENTAL_SWITCH_STATE_TIMEOUT");
  }
}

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
  downloadPinnedRowsIfNeeded?: boolean;
  resumeRows?: PlanPuleSunoRows;
  prepareRetryDelays?: readonly number[];
  frequencyCooldown?: number;
};
type SunoWavAttempt = Omit<SunoWavDiagnostic, "version" | "phase" | "elapsedMs"> & {
  startedAt: number;
  deadline: number;
};
type SunoDownloadState = {
  resumeRows?: PlanPuleSunoRows;
  pendingVersions: Set<PuleVersion>;
  attempts: Partial<Record<PuleVersion, SunoWavAttempt>>;
  menuRefreshes: number;
  pageVersion?: PuleVersion;
  renamePending?: boolean;
};
class ReopenSunoDownloadPage extends Error {}
class SwitchSunoDownloadTab extends Error {
  constructor(readonly retryVersion?: PuleVersion) { super(); }
}
class SunoFrequencyLimit extends Error {
  constructor() { super("SUNO_CN_FREQUENT_OPERATION"); }
}

const pagesWithRepeatedRequests = new WeakSet<Page>();
const downloadTabs = new WeakMap<Page, { active?: Page }>();
const failedDownloadPages = new WeakMap<Error, Page>();

export function sunoDiagnosticPage(owner: Page | undefined, error?: unknown) {
  const failed = error instanceof Error ? failedDownloadPages.get(error) : undefined;
  if (failed && !failed.isClosed()) return failed;
  const active = owner && downloadTabs.get(owner)?.active;
  return active && !active.isClosed() ? active : owner;
}

async function openSunoDownloadTab(owner: Page, source: Page, control: number, preservePrevious: boolean) {
  let tabs = downloadTabs.get(owner);
  if (!tabs) {
    const owned: { active?: Page } = {};
    downloadTabs.set(owner, owned);
    owner.once("close", () => { void owned.active?.close().catch(() => undefined); });
    tabs = owned;
  }
  // Opening through the owned page keeps the same profile and clones only its session storage.
  const [tab] = await Promise.all([
    source.waitForEvent("popup", { timeout: control }),
    source.evaluate(() => { window.open("about:blank", "_blank"); }),
  ]);
  if (owner.isClosed()) {
    await tab.close().catch(() => undefined);
    throw Error("WORKFLOW_MUSIC_WINDOW_CLOSED");
  }
  const previous = tabs.active;
  tabs.active = tab;
  await sizeOpenedBrowserPage(tab.context(), tab);
  await tab.evaluate(() => { window.opener = null; });
  if (previous && preservePrevious) owner.once("close", () => { void previous.close().catch(() => undefined); });
  else await previous?.close().catch(() => undefined);
  return tab;
}

class SunoWavFailure extends Error {
  readonly wav: SunoWavDiagnostic;

  constructor(code: string, version: PuleVersion, phase: SunoWavDiagnostic["phase"], attempt: SunoWavAttempt, cause?: unknown) {
    super(code, { cause });
    const { startedAt, deadline: _deadline, ...counts } = attempt;
    this.wav = { ...counts, ...(counts.network && { network: { ...counts.network } }), version, phase,
      elapsedMs: Math.round(performance.now() - startedAt) };
  }
}

// Watch for stacked and late 提示 overlays, including during generation and download waits.
async function watchSunoPrompts(page: Page) {
  const handle = await page.evaluateHandle(origin => {
    const dialog = '[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog,.el-dialog,.el-message-box,.modal,.dialog';
    const heading = 'h1,h2,h3,h4,[role="heading"],[class*="title" i],header,span,div';
    const close = 'button,[role="button"],[aria-label],.el-dialog__headerbtn,[class*="close" i],[class*="icon-x" i]';
    const visible = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
    const clicked = new Set<Element>();
    const scan = () => {
      if (location.origin !== origin || !document.body) return;
      for (const control of clicked) {
        if (!control.isConnected || !visible(control)) clicked.delete(control);
      }
      const panels = new Set<Element>();
      for (const panel of document.querySelectorAll(dialog)) {
        if (panel.getAttribute("aria-label")?.trim() === "提示") panels.add(panel);
      }
      for (const title of document.querySelectorAll(heading)) {
        if (title.childElementCount || title.textContent?.trim() !== "提示" || !visible(title)) continue;
        const panel = title.closest(dialog);
        if (panel) panels.add(panel);
        else {
          // Some versions render a plain header with its own X and no dialog role.
          const header = title.closest('header,[class*="header" i]');
          const overlay = title.parentElement?.closest('[class*="modal" i],[class*="popup" i],[class*="dialog" i]');
          const container = overlay ?? header;
          if (container && container !== document.body && container.querySelector(close)) panels.add(container);
        }
      }
      for (const panel of [...panels].reverse()) {
        if (!panel.isConnected || !visible(panel) ||
          panel.querySelector('input,textarea,select,[contenteditable=true],.download-dialog-body,.lyrics-preflight-dialog') ||
          /请勿频繁操作|内容可能涉及敏感主题|人声设定冲突|积分不足|获取\s*WAV\s*文件超时/u.test(panel.textContent ?? "")) continue;
        const candidates = new Set<Element>();
        for (const node of panel.querySelectorAll(close)) {
          const button = node.closest<HTMLElement>('button,[role="button"]') ?? node;
          const owner = button.closest(dialog);
          if (!panel.contains(button) || (owner && owner !== panel) ||
            !visible(button) || button.matches(':disabled,[aria-disabled=true]')) continue;
          const label = (button.getAttribute("aria-label") || button.getAttribute("title") || button.textContent || "").trim();
          const headerIcon = button.matches('button,[role="button"]') && button.closest('header,[class*="header" i]') &&
            !label && button.querySelector("svg");
          const icon = /^[×✕✖x]$/iu.test(button.textContent?.trim() || label) || (!button.textContent?.trim() &&
            (/^(?:关闭此对话框|关闭弹窗|关闭|close)$/iu.test(label) || node.matches('.el-dialog__headerbtn,[class*="close" i],[class*="icon-x" i]')));
          if (icon || headerIcon) candidates.add(button);
        }
        if (candidates.size !== 1) continue;
        const [button] = candidates;
        if (clicked.has(button)) continue;
        clicked.add(button);
        if (button instanceof HTMLElement) button.click();
        else button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }
    };
    // Audio progress and animated elements can update many times in the same frame.
    let pending = 0;
    const observer = new MutationObserver(() => {
      if (pending) return;
      pending = window.setTimeout(() => {
        pending = 0;
        scan();
      }, 0);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["hidden", "aria-hidden", "aria-label", "class", "style", "open"] });
    scan();
    return () => { observer.disconnect(); clearTimeout(pending); };
  }, sunoCnOrigin);
  return { async [Symbol.asyncDispose]() {
    await handle.evaluate(stop => stop()).catch(() => undefined);
    await handle.dispose().catch(() => undefined);
  } };
}

export async function runSunoCnBrowser(page: Page, input: PulePageInput, hooks: PulePageHooks,
  options: SunoBrowserOptions = {}) {
  const versions = sunoVersions.filter(version => !options.versions || options.versions.includes(version));
  const downloadState: SunoDownloadState = {
    resumeRows: options.resumeRows,
    pendingVersions: new Set(versions),
    attempts: {},
    menuRefreshes: 0,
    renamePending: !options.resumeRows,
  };
  let active = page;
  let reopening = false;
  let frequencyRefreshed = false;
  let providerTimeout: SunoWavFailure | undefined;
  const switchTab = async (retryVersion?: PuleVersion, preservePrevious = false) => {
    await hooks.guard();
    const control = options.control ?? timeouts.control;
    const attempt = retryVersion && downloadState.attempts[retryVersion];
    const budget = attempt ? Math.max(1, Math.min(control, Math.ceil(attempt.deadline - performance.now()))) : control;
    active = await openSunoDownloadTab(page, active, budget, preservePrevious);
    downloadState.pageVersion = retryVersion;
    reopening = false;
  };
  for (;;) {
    try {
      await runSunoCnBrowserPass(active, input, hooks, options, downloadState, reopening);
      break;
    } catch (error) {
      if (error instanceof SunoFrequencyLimit) {
        const cooldown = options.frequencyCooldown ?? 60_000;
        const version = downloadState.pageVersion;
        const attempt = version && downloadState.attempts[version];
        if (frequencyRefreshed || !downloadState.resumeRows || attempt && performance.now() + cooldown >= attempt.deadline) throw error;
        // Honor the provider's warning before making another request on the same account and original works.
        const deadline = performance.now() + cooldown;
        while (performance.now() < deadline) {
          await hooks.guard();
          if (active.isClosed() || new URL(active.url()).origin !== sunoCnOrigin) throw error;
          await delay(Math.min(options.poll ?? timeouts.poll, Math.max(1, Math.ceil(deadline - performance.now()))));
        }
        frequencyRefreshed = true;
        reopening = true;
      } else if (error instanceof ReopenSunoDownloadPage) reopening = true;
      else if (error instanceof SwitchSunoDownloadTab) await switchTab(error.retryVersion);
      else if (error instanceof SunoWavFailure && error.message === "SUNO_CN_WAV_PROVIDER_TIMEOUT_" + error.wav.version) {
        if (providerTimeout) throw Object.assign(Error("SUNO_CN_WAV_PROVIDER_TIMEOUT_AB", { cause: error }), { wav: error.wav });
        if (!downloadState.resumeRows || downloadState.pendingVersions.size < 2) throw error;
        // This version timed out on the provider. The other verified row can still have an available WAV.
        failedDownloadPages.set(error, active);
        providerTimeout = error;
        downloadState.pendingVersions.delete(error.wav.version);
        await switchTab(undefined, true);
      } else throw error;
    }
  }
  const tabs = downloadTabs.get(page);
  if (tabs?.active) {
    await tabs.active.close().catch(() => undefined);
    tabs.active = undefined;
  }
  if (providerTimeout) throw providerTimeout;
  if (options.prepareOnly) return;
  await hooks.step("cover");
  for (const version of versions) {
    const title = version === "A" ? input.title : input.alternateTitle ?? input.title;
    await hooks.generateCover(version, input.requestId + ":" + version, title);
  }
}

async function runSunoCnBrowserPass(page: Page, input: PulePageInput, hooks: PulePageHooks,
  options: SunoBrowserOptions, downloadState: SunoDownloadState, reopening: boolean) {
  const { resumeRows } = downloadState;
  const { control: configuredControl, existingGeneration, generation, lyricPreflight, prepare, download, downloadStart, menuOpen, poll } = { ...timeouts, ...options };
  const pendingWave = downloadState.pageVersion && downloadState.attempts[downloadState.pageVersion];
  const controlBudget = () => pendingWave
    ? Math.max(1, Math.min(configuredControl, Math.ceil(pendingWave.deadline - performance.now()))) : configuredControl;
  const control = controlBudget();
  const entry = new URL(platformPageUrls.suno_cn);
  const create = new URL(entry.pathname, sunoCnOrigin);
  const params = new URLSearchParams(entry.hash.split("?")[1]);
  params.set("model", "suno");
  create.hash = "/create?" + params;
  const guard = async () => {
    await hooks.guard();
    if (new URL(page.url()).origin !== sunoCnOrigin) throw Error("SUNO_CN_PAGE_CHANGED");
  };
  const frequencyNotice = visible(page.getByText(/^请勿频繁操作[。！!]?$/u));
  const checkFrequencyNotice = async () => {
    if (await frequencyNotice.count()) throw new SunoFrequencyLimit();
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
      await signedIn();
      if (capturedDownload) return capturedDownload;
      await checkFrequencyNotice();
      if (downloadCaptureError) throw downloadCaptureError;
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      if (downloadEvent) await Promise.race([downloadEvent, delay(Math.min(poll, remaining))]);
      else await delay(Math.min(poll, remaining));
    }
    if (signal?.aborted) return undefined;
    if (downloadCaptureError) throw downloadCaptureError;
    return capturedDownload;
  };
  const voucherDialog = visible(page.getByRole("dialog", { name: "限时权益优惠券", exact: true }));
  const giftTitle = visible(page.getByText(/^\s*(?:🎁\s*)?限时免费大礼包\s*$/u));
  // The gift overlay can be rendered without an accessible dialog container.
  const giftPanel = giftTitle.locator('xpath=ancestor::*[.//*[contains(normalize-space(.), "领取大礼包")]][1]')
    .filter({ has: page.getByRole("button", { name: /^(?:\s*0\s*元\s*)?领取大礼包\s*$/u }) });
  const registrationGift = visible(page.getByRole("dialog", { name: "新客注册礼", exact: true }))
    .and(page.locator('[aria-modal="true"]'))
    .filter({ has: page.getByRole("heading", { name: "新客注册礼", exact: true }) })
    .filter({ has: page.getByRole("button", { name: "登录领取", exact: true }) })
    .filter({ hasNot: page.locator('input, textarea, select, [contenteditable=true], [role=checkbox], [role=switch], [role=dialog]') });
  const dismissRegistrationGift = async () => {
    if (await registrationGift.count() !== 1) return;
    const close = visible(registrationGift.getByRole("button", { name: "关闭此对话框", exact: true }));
    if (await close.count() !== 1 || await registrationGift.getByRole("button").count() !== 2) return;
    await guard();
    await traceBrowserOperation("click", "dismiss-promotion", "registration-gift-close", controlBudget(),
      () => close.click({ timeout: controlBudget() }));
    await registrationGift.waitFor({ state: "hidden", timeout: controlBudget() });
    await guard();
  };
  const guardFormClick = async () => {
    await guard();
    await dismissRegistrationGift();
  };

  const dismissActivityVoucher = async () => {
    await dismissRegistrationGift();
    const panel = await voucherDialog.count() ? voucherDialog : giftPanel;
    if (!await panel.count()) return false;
    await guard();
    try {
      const namedClose = visible(panel.getByRole("button", { name: /^(?:关闭此对话框|关闭弹窗|关闭|close|[×✕])$/iu }));
      const close = await namedClose.count() ? namedClose
        : visible(panel.locator("button.el-dialog__headerbtn, button.dialog-close, button.close-btn"));
      await traceBrowserOperation("click", "dismiss-promotion", "promotion-close-button", controlBudget(),
        () => close.click({ timeout: controlBudget() }));
      await traceBrowserOperation("wait", "dismiss-promotion", "promotion-panel-hidden", controlBudget(),
        () => panel.waitFor({ state: "hidden", timeout: controlBudget() }));
    } catch (error) {
      await guard();
      if (await panel.count()) throw controlFailure("PROMO", error);
    }
    await guard();
    return true;
  };
  const click = async (locator: Locator, target = "suno-control") => {
    await guard();
    await dismissActivityVoucher();
    await traceBrowserOperation("click", target, target, control,
      () => clickBrowserControl(page, visible(locator), {
        timeout: control, guard: guardFormClick, searchWithin: page.locator("main:visible"),
      }));
  };
  const login = visible(page.getByRole("button", { name: "登录", exact: true }));
  const loginPrompt = visible(page.getByText("登录解锁更多玩法", { exact: true }));
  const signedIn = async (restoring = false) => {
    if (restoring && !await loginPrompt.count() && await login.count()) {
      await login.first().waitFor({ state: "hidden", timeout: controlBudget() }).catch(error => {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      });
      await guard();
    }
    if (await loginPrompt.count() || await login.count()) {
      await dismissRegistrationGift();
      if (!restoring && !downloadState.resumeRows) throw Error("SUNO_CN_LOGIN_REQUIRED");
      await recoverPlatformLogin(page, {
        code: "SUNO_CN_LOGIN_REQUIRED", guard: hooks.guard, returnUrl: create.href, loginUrl: create.href,
        waiting: () => hooks.step("login"),
        authenticated: async candidate => !await visible(candidate.getByRole("button", { name: "登录", exact: true })).count() &&
          !await visible(candidate.getByText("登录解锁更多玩法", { exact: true })).count() &&
          await visible(candidate.locator(".c-suno")).first().isVisible() &&
          await visible(candidate.locator(listSelector)).first().isVisible(),
      });
      if (!restoring) throw new ReopenSunoDownloadPage();
    }
  };
  await hooks.guard();
  await hooks.step("opening");
  if (reopening) await guard();
  const response = reopening && page.url() === create.href ? null
    : await navigatePlatformPage(page, create.href, control, { platform: "SUNO_CN", origin: sunoCnOrigin, guard: hooks.guard });
  if (reopening && response === null) {
    // A same-document navigation on the creation SPA can leave the old menu mounted.
    await guard();
    await page.reload({ waitUntil: "domcontentloaded", timeout: controlBudget() }).catch(async error => {
      await hooks.guard();
      const failure = browserConnectionFailure(error);
      if (failure) throw Error("SUNO_CN_BROWSER_" + failure.code);
      throw error;
    });
  }
  await guard();
  await using prompts = await watchSunoPrompts(page);
  const model = page.locator(".create-model .current-model");
  await hooks.step("form");
  const form = page.locator(".c-suno");
  const listByClass = page.locator(listSelector);
  const anchoredList = page.locator(`xpath=${songsPanelXPath}`);
  const textMode = input.creationMode === "text";
  const usesLyricField = !textMode && !input.instrumental;
  const lyricField = visible(form.locator('[aria-labelledby="suno-custom-lyrics-heading"] textarea'));
  const verifyLyricField = async () => {
    if (usesLyricField && await lyricField.inputValue({ timeout: control }) !== textareaValue(input.lyrics))
      throw Error("SUNO_CN_CONTROL_CUSTOM_PARAMETERS_READBACK_MISMATCH");
  };
  let controlStep: SunoFormControlStep = "MODEL_WAIT";
  try {
    await visible(model).waitFor({ state: "visible", timeout: controlBudget() });
    await guard();
    controlStep = "LAYOUT";
    await keepWorkspaceInView(model);
    controlStep = "PROMO";
    await dismissActivityVoucher();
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
        await setInstrumentalSwitch(form, true, input.instrumental, controlBudget(), guard, click);
        controlStep = "INSPIRATION_READBACK";
        if (await inspiration.inputValue() !== (input.inspiration ?? "").replace(/\r\n?/gu, "\n"))
          throw Error("SUNO_CN_CONTROL_INSPIRATION_READBACK_MISMATCH");
        controlStep = "INSTRUMENTAL_READBACK";
        await setInstrumentalSwitch(form, true, input.instrumental, controlBudget(), guard, click);
      } else {
        controlStep = "CUSTOM_MODE";
        await click(form.getByText("自定义模式", { exact: true }));
        controlStep = "INSTRUMENTAL_SWITCH";
        const title = visible(form.getByPlaceholder("请输入歌曲名称", { exact: true }));
        const style = visible(form.locator(".custom-style-area textarea"));
        await setInstrumentalSwitch(form, false, input.instrumental, controlBudget(), guard, click);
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
    await signedIn();
    if (await visible(page.getByText(/请先登录|手机号登录|扫码登录/u)).count()) throw Error("SUNO_CN_LOGIN_REQUIRED");
    throw controlFailure(controlStep, error);
  }

  await visible(listByClass.or(anchoredList)).first().waitFor({ state: "visible", timeout: controlBudget() }).catch(async error => {
    await guard();
    await signedIn();
    throw Error("SUNO_CN_LIST_UNAVAILABLE", { cause: error });
  });
  const anchoredCount = await visible(anchoredList).count();
  const useClassBasedList = await visible(listByClass.locator(itemSelector)).count() > 0 || anchoredCount === 0;
  if (!useClassBasedList && anchoredCount !== 1) throw Error("SUNO_CN_LIST_AMBIGUOUS");
  const list = visible(useClassBasedList ? listByClass : anchoredList);
  const rows = useClassBasedList ? list.locator(itemSelector) : page.locator(`xpath=${songsRowsXPath}`);
  const empty = list.getByText(/^\s*暂无作品[~～]?\s*$/u);
  const pending = visible(list.getByText(pendingSelector).and(list.locator(":not(.song-title, .song-title *)")));
  const loadingSelector = '[aria-busy="true"], [data-loading="true"], [data-state="loading"], .el-loading-mask, .el-skeleton, [role="progressbar"]';
  const loading = visible(list.filter({ has: page.locator(loadingSelector).filter({ visible: true }) })
    .or(list.and(page.locator(loadingSelector))));
  const listLoading = async () => await loading.count() > 0 || await page.evaluate(() => document.readyState !== "complete");
  const readSettledList = async () => {
    const deadline = Date.now() + controlBudget();
    const isStable = stableSunoSnapshot();
    do {
      await guard();
      const busy = await listLoading();
      const snapshot = busy ? [] : await readProviderRowEvidence(page);
      const populated = snapshot.length ? snapshot.every(({ row }) => !!row.title && !!(row.providerId || row.createdAt))
        : await visible(empty).count() === 1;
      if (isStable(!busy && populated ? JSON.stringify(snapshot) : "") && !await listLoading())
        return snapshot.map(({ row }) => row);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await delay(Math.min(poll, remaining));
    } while (Date.now() < deadline);
    await signedIn();
    throw Error("SUNO_CN_LIST_UNAVAILABLE");
  };
  try {
    await visible(rows.first().locator(titleSelector).or(empty).or(pending)).first().waitFor({ state: "visible", timeout: controlBudget() });
  } catch (error) {
    await guard();
    await signedIn();
    throw Error("SUNO_CN_LIST_UNAVAILABLE", { cause: error });
  }
  const titles = [input.title, input.alternateTitle ?? input.title];
  const pageTitles = [...titles];
  const ids = [input.requestId + ":A", input.requestId + ":B"];
  let baseline: SunoProviderRow[] = [];
  let pair: ElementHandle[] = [];
  let originalRows: Awaited<ReturnType<typeof readProviderRows>> = [];
  try {
    if (resumeRows) {
      await hooks.step("download");
      const guardResume = async () => {
        await guard();
        await signedIn();
      };
      for (const [index, rowInfo] of resumeRows.entries()) {
        await guardResume();
        if (!rowInfo.providerId && !rowInfo.createdAt) throw Error("SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING");
        const allowedTitles = [rowInfo.title, titles[index], input.title];
        const version = sunoVersions[index];
        const timeout = controlBudget();
        const rowIndex = await traceBrowserOperation("wait", `download-list-ready-${version}`, "my-songs-list", timeout,
          () => waitForResumeRow(page, rowInfo, version, allowedTitles, timeout, poll, guardResume, listLoading));
        await guardResume();
        const row = rows.nth(rowIndex);
        await visible(row).waitFor({ state: "visible", timeout: controlBudget() }).catch(() => {
          throw Error(`SUNO_CN_WAV_RECOVERY_ROW_NOT_VISIBLE_${index === 0 ? "A" : "B"}`);
        });
        const handle = await row.elementHandle();
        if (!handle) throw Error(`SUNO_CN_WAV_RECOVERY_ROW_DISAPPEARED_${index === 0 ? "A" : "B"}`);
        pair.push(handle);
        const [currentRow] = await readProviderRows(page, [handle]);
        const more = await moreControl(handle);
        const hasMore = !!more;
        await more?.dispose();
        if (!currentRow.title || !hasMore || !matchesProviderRow(currentRow,rowInfo,allowedTitles))
          throw Error(`SUNO_CN_WAV_RECOVERY_ROW_CHANGED_${index === 0 ? "A" : "B"}`);
        pageTitles[index] = currentRow.title;
      }
      // ID and title/time lookups can independently match the same provider row.
      const sameRow = await page.evaluate(([first, second]) => first === second, pair);
      await guardResume();
      if (sameRow) throw Error("SUNO_CN_WAV_RECOVERY_PAIR_CONFLICT");
      originalRows = await readProviderRows(page, pair);
    } else {
      await hooks.beforeGeneration?.();
      const submit = textMode
        ? visible(form.locator(".create-action .create-btn"))
        : visible(form.getByRole("button", { name: createSelector }).and(form.locator(".suno-custom-create-action")));
      let waitDeadline: number | undefined;
      let previousTitle: string | undefined;
      for (;;) {
        await guard();
        await dismissActivityVoucher();
        await signedIn();
        if (await pending.count()) {
          if (waitDeadline === undefined) {
            waitDeadline = performance.now() + existingGeneration;
            await hooks.step("waiting_existing_generation");
          }
          const remaining = waitDeadline - performance.now();
          if (remaining <= 0) throw Error("SUNO_CN_EXISTING_GENERATION");
          await delay(Math.min(poll, remaining));
          continue;
        }
        try {
          await traceBrowserOperation("wait", "generation-submit-ready", "generate-song-button", control,
            () => clickBrowserControl(page, submit, { trial: true, timeout: control, guard, searchWithin: form }));
        } catch (error) {
          await guard();
          await signedIn();
          if (await pending.count()) continue;
          throw Error("SUNO_CN_SUBMIT_UNAVAILABLE", { cause: error });
        }
        baseline = await traceBrowserOperation("wait", "generation-list-ready", "my-songs-list", control,
          readSettledList);
        previousTitle = baseline[0]?.title;
        await guard();
        await signedIn();
        if (!await pending.count()) break;
      }
      await hooks.step("generation");
      await guard();
      if (await pending.count()) throw Error("SUNO_CN_EXISTING_GENERATION");
      await verifyLyricField();
      await hooks.beforeCharge("generation");
      await click(submit, "generate-song-button").catch(async error => {
        await guard();
        throw Error("SUNO_CN_SUBMIT_UNCONFIRMED", { cause: error });
      });

    const preflightWarning = (title: string) => visible(page.getByRole("dialog", { name: title, exact: true }).or(
      page.locator(".el-message-box__title").and(page.getByText(title, { exact: true })),
    ));
    const sensitiveContentWarning = visible(page.locator('[role="dialog"]').filter({
      hasText: /内容可能涉及敏感主题[\s\S]*请调整表达后重试/u,
    }));
    const rejectSensitiveContent = async () => {
      await guard();
      if (!await sensitiveContentWarning.count()) return false;
      // Preserve the visible warning for the stage failure screenshot; the failed task page closes
      // before the next lyric and music attempt opens its own page.
      throw Error("SUNO_CN_CONTENT_REJECTED");
    };
    await rejectSensitiveContent();
    const vocalConflict = preflightWarning("人声设定冲突");
    const insufficientCredits = preflightWarning("积分不足");
    const optimizedLyrics = visible(page.locator(".lyrics-preflight-dialog"))
      .getByRole("button", { name: "提交校验后歌词", exact: true });
    const lyricPreflightDeadline = Date.now() + lyricPreflight;
    for (;;) {
      await guard();
      await rejectSensitiveContent();
      if (await vocalConflict.count()) throw Error("SUNO_CN_VOCAL_STYLE_CONFLICT");
      if (await insufficientCredits.count()) throw Error("SUNO_CN_INSUFFICIENT_CREDITS");
      await dismissActivityVoucher();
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
      const pairIsStable = stableSunoSnapshot();
      while (Date.now() - started < generation) {
        await guard();
        await rejectSensitiveContent();
        if (await vocalConflict.count()) throw Error("SUNO_CN_VOCAL_STYLE_CONFLICT");
        if (await insufficientCredits.count()) throw Error("SUNO_CN_INSUFFICIENT_CREDITS");
        await dismissActivityVoucher();
        for (const original of lyricChecks) {
          if (!approved.has(original) && await visible(original).count() === 1) {
            approved.add(original);
            await click(original).catch(async error => {
              await guard();
              if (await visible(original).count()) throw Error("SUNO_CN_LYRICS_CONFIRM_UNAVAILABLE", { cause: error });
            });
          }
        }
        if (!await pending.count() && !await listLoading()) {
          const current = await readyPair(page, rows, baseline, textMode ? undefined : input.title, pairIsStable);
          if (current) {
            if (!await listLoading()) {
              pair = current.handles;
              originalRows = current.identities;
              break;
            }
            await Promise.all(current.handles.map(row => row.dispose()));
            pairIsStable("");
          }
        } else pairIsStable("");
        await delay(poll);
      }
      if (!pair.length) throw Error("SUNO_CN_RESULT_UNCLEAR");
      if (!textMode && input.title === previousTitle) throw Error("SUNO_CN_FIRST_TITLE_UNCHANGED");
      if (originalRows.some(row => !row.title)) throw Error("SUNO_CN_RESULT_UNCLEAR");
      pageTitles.splice(0, pageTitles.length, ...originalRows.map(row => row.title));
      const withoutCover = originalRows.map(({coverKey: _coverKey, ...row}) => row);
      const basicRows = planPuleSunoRows.safeParse(withoutCover);
      const initialRows = basicRows.success ? basicRows : planPuleSunoRows.safeParse(originalRows);
      await hooks.identify(ids, initialRows.success ? initialRows.data : undefined);
      if (initialRows.success) downloadState.resumeRows = initialRows.data;
    }

    if (!pair.length) throw Error("SUNO_CN_RESULT_UNCLEAR");
    const checkpointOriginalRows = async () => {
      await guard();
      const rows = await readProviderRows(page, pair);
      for (const [index, row] of rows.entries()) {
        const original = downloadState.resumeRows?.[index] ?? originalRows[index];
        const unchanged = original.providerId ? row.providerId === original.providerId
          : (!original.createdAt || row.createdAt === (sunoCreationTime(original.createdAt) ?? original.createdAt)) && (!original.coverKey || row.coverKey === original.coverKey);
        if (row.title !== pageTitles[index] || !unchanged) throw Error("SUNO_CN_RESULT_UNCLEAR");
      }
      const verified = planPuleSunoRows.safeParse(rows.map(({coverKey, ...row}, index) =>
        downloadState.resumeRows?.[index].coverKey ? { ...row, coverKey } : row));
      if (verified.success) {
        await guard();
        await hooks.identify(ids, verified.data);
        downloadState.resumeRows = verified.data;
      }
    };
    const assertSong = async (row: ElementHandle, expected: string) => {
      await guard();
      const [current] = await readProviderRows(page, [row]);
      const index = pair.indexOf(row);
      const original = downloadState.resumeRows?.[index] ?? originalRows[index];
      const sameIdentity = !original || (original.providerId
        ? current.providerId === original.providerId
        : (!original.createdAt || current.createdAt === (sunoCreationTime(original.createdAt) ?? original.createdAt)) && (!original.coverKey || current.coverKey === original.coverKey));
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
        try { await traceBrowserOperation("click", "close-song-menu", "song-more-button", timeout(),
          () => clickBrowserControl(page, more, { timeout: timeout(), guard })); }
        catch { await guard(); return false; }
        finally { await more.dispose(); }
        return !(await moreMenuOpen(row));
      };
      const menuItem = async (row: ElementHandle, expected: string, heading: string,
        label: string | RegExp, failure: string, timeout = () => control,
        onWavMenuReady?: (elapsedMs: number) => void,
        onWavMenuStage?: (stage: NonNullable<SunoWavDiagnostic["menuStage"]>) => void) => {
        onWavMenuStage?.("identity-check");
        await dismissActivityVoucher();
        await assertSong(row, expected);
        await checkFrequencyNotice();
        const more = await moreControl(row);
        if (!more) throw Error(failure);
        onWavMenuStage?.("more-found");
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
          // The current UI toggles its menu. Re-clicking an already expanded
          // trigger closes it and leaves the WAV action unavailable.
          if (!await moreMenuOpen(row)) {
            await traceBrowserOperation("click", "open-song-menu", "song-more-button", timeout(),
              () => clickBrowserControl(page, more, { timeout: timeout(), guard }));
          }
          if (await dismissActivityVoucher() && !await moreMenuOpen(row)) {
            await assertSong(row, expected);
            await traceBrowserOperation("click", "open-song-menu", "song-more-button", timeout(),
              () => clickBrowserControl(page, more, { timeout: timeout(), guard }));
          }
          const popupId = await more.evaluate(node => node.closest("[aria-controls]")?.getAttribute("aria-controls"));
          const popup = popupId && /^[\w:-]+$/u.test(popupId) ? visible(page.locator(`[id="${popupId}"]`)) : undefined;
          await (popup?.or(songMenus) ?? songMenus).first().waitFor({ state: "visible", timeout: timeout() });
          onWavMenuStage?.("menu-opened");
          if (popup && await popup.count()) menu = popup;
          else if (await directMenus.count()) menu = directMenus;

          // The site can serve a direct menu on the older song list layout.
          const headingText = visible(menu.getByText(heading, { exact: true }));
          const initialAction = await resolveMenuAction();
          const hasSubmenu = await menu.and(directMenus).count() === 0 &&
            await headingText.count() === 1 && await initialAction.count() === 0;
          if (hasSubmenu) {
            onWavMenuStage?.("legacy-submenu");
            await headingText.hover({ timeout: timeout() });
            menu = menu.or(submenus);
          } else {
            await delay(menuOpen);
            if (!await moreMenuOpen(row)) {
              // The portal can appear before the expanded state is updated.
              const expandedOther = visible(page.locator(moreSelector).and(page.locator('[aria-expanded="true"]')));
              const action = await resolveMenuAction();
              if (await expandedOther.count() || await action.count() !== 1) {
                onWavMenuStage?.("open-check-failed");
                throw Error(failure);
              }
            }
          }
        } catch (error) {
          await guard();
          await checkFrequencyNotice();
          if (error instanceof Error && error.message === "SUNO_CN_RESULT_UNCLEAR") throw error;
          throw Error(failure, { cause: error });
        } finally { await more.dispose(); }
        await assertSong(row, expected);
        try {
          if (!onWavMenuReady) {
            let menuAction = await resolveMenuAction();
            for (let scroll = 0; scroll < 12 && await menuAction.count() === 0; scroll++) {
              if (!await scrollOpenSongMenu(menu)) break;
              await delay(Math.min(poll, timeout()));
              menuAction = await resolveMenuAction();
            }
            if (await menuAction.count() !== 1) throw Error("SUNO_CN_MENU_ACTION_AMBIGUOUS_OR_MISSING");
            await menuAction.scrollIntoViewIfNeeded({ timeout: timeout() });
            await traceBrowserOperation("click", "song-menu-action", failure, timeout(),
              () => menuAction.click({ timeout: timeout() }));
            return;
          }
          const started = performance.now(), deadline = started + timeout();
          const remaining = () => Math.max(1, Math.ceil(deadline - performance.now()));
          const observeAgain = () => delay(Math.min(100, poll, remaining()));
          let readySince: number | undefined;
          onWavMenuStage?.("action-search");
          while (performance.now() < deadline) {
            await assertSong(row, expected);
            await checkFrequencyNotice();
            if (await dismissActivityVoucher() && !await moreMenuOpen(row)) throw Error(failure);
            const menuAction = await resolveMenuAction();
            if (await menuAction.count() !== 1) {
              onWavMenuStage?.("action-missing");
              readySince = undefined;
              await scrollOpenSongMenu(menu);
              await observeAgain();
              continue;
            }
            onWavMenuStage?.("action-found");
            if (!await wavMenuActionReady(menuAction, remaining())) {
              readySince = undefined;
              await observeAgain();
              await guard();
              continue;
            }
            readySince ??= performance.now();
            if (performance.now() - readySince < wavMenuStableMs) {
              await observeAgain();
              await guard();
              continue;
            }
            await assertSong(row, expected);
            await signedIn();
            if (!await wavMenuActionReady(menuAction, remaining())) {
              readySince = undefined;
              continue;
            }
            onWavMenuStage?.("clicking-action");
            onWavMenuReady(Math.round(performance.now() - started));
            // The provider may replace menu nodes while the menu stays visible.
            // A live locator lets Playwright retry a detached node.
            await traceBrowserOperation("click", "download-wav-menu-action", "wav-menu-item", remaining(),
              () => menuAction.click({ timeout: remaining() }));
            onWavMenuStage?.("action-clicked");
            return;
          }
          throw Error(failure);
        } catch (error) {
          await guard();
          await checkFrequencyNotice();
          if (error instanceof Error && error.message === "SUNO_CN_RESULT_UNCLEAR") throw error;
          throw Error(failure, { cause: error });
        }
      };
      const renameThrough = async (throughIndex: number) => {
      const shouldRename = !resumeRows || downloadState.renamePending;
      if (!shouldRename) return;
      if (shouldRename && textMode) {
        downloadState.renamePending = true;
        await hooks.step("rename");
        const rename = visible(page.locator('[role="dialog"], .el-dialog').filter({
          has: page.getByText("修改歌曲名称", { exact: true }),
        }));
        for (const index of [0, 1].filter(index => index <= throughIndex)) {
          const currentTitle = pageTitles[index], targetTitle = titles[index];
          if (currentTitle === targetTitle) continue;
          try {
            await menuItem(pair[index], currentTitle, "编辑管理", renameMenuLabel, "SUNO_CN_RENAME_MENU_UNAVAILABLE");
          } catch (error) {
            if (!options.downloadPinnedRowsIfNeeded || downloadState.resumeRows || await rename.count() ||
                !(error instanceof Error) || error.message !== "SUNO_CN_RENAME_MENU_UNAVAILABLE" ||
                !await closeMoreMenu(pair[index])) throw error;
            break;
          }
          try {
            await checkFrequencyNotice();
            await rename.getByRole("textbox").fill(targetTitle, { timeout: control });
            await click(rename.getByRole("button", { name: /^(确定|确认)$/u }));
          } catch (error) {
            await guard();
            await checkFrequencyNotice();
            throw error;
          }
          await checkFrequencyNotice();
          await page.waitForFunction(({ row, title }) =>
            row instanceof Element && row.isConnected && row.querySelector(".song-title")?.textContent?.trim() === title,
            { row: pair[index], title: targetTitle }, { timeout: control }).catch(async () => {
              await guard();
              await checkFrequencyNotice();
              throw Error("SUNO_CN_RENAME_UNCONFIRMED");
            });
          pageTitles[index] = targetTitle;
          // One successful rename can distinguish previously identical title and timestamp pairs.
          await checkpointOriginalRows();
        }
      } else if (throughIndex >= 1 && titles[1] !== pageTitles[1]) {
        downloadState.renamePending = true;
        await hooks.step("rename");
        const rename = visible(page.locator('[role="dialog"], .el-dialog').filter({
          has: page.getByText("修改歌曲名称", { exact: true }),
        }));
        try {
          await menuItem(pair[1], pageTitles[1], "编辑管理", renameMenuLabel, "SUNO_CN_RENAME_MENU_UNAVAILABLE");
          await rename.getByRole("textbox").fill(titles[1], { timeout: control });
          await click(rename.getByRole("button", { name: /^(确定|确认)$/u }));
          await checkFrequencyNotice();
          await page.waitForFunction(({ row, title }) =>
            row instanceof Element && row.isConnected && row.querySelector(".song-title")?.textContent?.trim() === title,
            { row: pair[1], title: titles[1] }, { timeout: control }).catch(() => { throw Error("SUNO_CN_RENAME_UNCONFIRMED"); });
          pageTitles[1] = titles[1];
        } catch (error) {
          await guard();
          await checkFrequencyNotice();
          const actualTitle = await pair[1].evaluate((row, selector) =>
            row instanceof Element ? row.querySelector(selector)?.textContent?.trim() : undefined, titleSelector);
          const renameFailure = error instanceof Error &&
            ["SUNO_CN_RENAME_MENU_UNAVAILABLE", "SUNO_CN_RENAME_UNCONFIRMED"].includes(error.message);
          if (!renameFailure || actualTitle !== input.title || await rename.count()) throw error;
          if (!(await closeMoreMenu(pair[1], () => control))) throw error;
          pageTitles[1] = input.title;
        }
      }

      if (shouldRename) {
        if (!textMode) await checkpointOriginalRows();
        if (throughIndex >= 1) downloadState.renamePending = false;
      }
      };
      if (options.prepareOnly) await renameThrough(1);
      if (options.prepareOnly && (!options.downloadPinnedRowsIfNeeded || downloadState.resumeRows)) return;

      const dialog = visible(page.locator('.download-dialog-body, [role="dialog"]:not(:has(.download-dialog-body)), .el-dialog:not(:has(.download-dialog-body))').filter({
        has: page.getByText("WAV 音频下载", { exact: true }),
      }));
      const wave = visible(dialog.getByRole("button", { name: /^下载\s*WAV$/iu }));
      const timeoutNotice = visible(page.getByText(/^\s*获取\s*WAV\s*文件超时[，,]\s*请稍后重试\s*[。！!]?\s*$/iu));
      const conversionFailure = visible(page.getByText(/^\s*创建\s*WAV\s*转换任务失败\s*[。！!]?\s*$/iu));
      const retryNotice = timeoutNotice.or(conversionFailure);

      for (const [index, version] of sunoVersions.entries()) {
        if (!downloadState.pendingVersions.has(version)) continue;
        if (downloadState.pageVersion !== version && pagesWithRepeatedRequests.has(page)) {
          if (!downloadState.resumeRows) throw Error("SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING");
          // Native downloads have no song ID. A late event from a retried version must stay on its old tab.
          throw new SwitchSunoDownloadTab();
        }
        downloadState.pageVersion = version;
        await renameThrough(index);
        if (index === 0 && !downloadState.resumeRows) await renameThrough(1);
        await hooks.step("download");
        await hooks.audioProgress?.("preparing", version);
        const row = pair[index], title = pageTitles[index];
        const attempt = downloadState.attempts[version] ??= {
          startedAt: performance.now(),
          deadline: performance.now() + (prepare + Math.min(downloadStart, configuredControl)) * (puleDownloadRetryLimit + 1) + configuredControl * 2,
          prepareRequests: 0, menuRetries: 0, providerRetries: 0, providerRefreshes: 0, stalledRefreshes: 0, receiveRetries: 0,
        };
        let wavClickAt: number | undefined;
        const recordPreparationSignal = () => {
          if (wavClickAt !== undefined)
            attempt.firstPreparationSignalMs ??= Math.round(performance.now() - wavClickAt);
        };
        const failure = (code: string, phase: SunoWavDiagnostic["phase"], cause?: unknown) =>
          new SunoWavFailure(code, version, phase, attempt, cause);
        const timeLeft = (limit: number) => Math.max(1, Math.min(limit, Math.ceil(attempt.deadline - performance.now())));
        const stalled = () => failure("SUNO_CN_WAV_PREPARATION_STALLED_" + version, "prepare");
        const notStarted = () => failure("SUNO_CN_WAV_NOT_STARTED_" + version, "receive");
        const noticeFailure = () => failure((attempt.providerNotice === "timeout"
          ? "SUNO_CN_WAV_PROVIDER_TIMEOUT_" : "SUNO_CN_WAV_CONVERSION_RETRIES_EXHAUSTED_") + version, "prepare");
        const ready = async () => await wave.count() === 1 && await wave.isEnabled({ timeout: timeLeft(control) });
        const progress = () => dialog.locator('[role="progressbar"][aria-valuenow], progress[value]')
          .evaluateAll(nodes => nodes.map(node => Number(node.getAttribute("aria-valuenow") ?? node.getAttribute("value")))
            .filter(Number.isFinite).reduce((maximum, value) => Math.max(maximum, value), 0));
        const newProviderNotice = async (priorNotices: ElementHandle[]) => {
          const hasNewNotice = (locator: Locator) => locator.evaluateAll((notices, previous) =>
            notices.some(notice => !previous.includes(notice)), priorNotices);
          if (await hasNewNotice(timeoutNotice)) return "timeout" as const;
          if (await hasNewNotice(conversionFailure)) return "conversion-rejected" as const;
        };
        const waitForPreparation = async (priorNotices: ElementHandle[]) => {
          let open = false;
          let lastProgress = performance.now(), value = 0;
          let signalDeadline = lastProgress + Math.max(control, downloadStart);
          while (performance.now() < attempt.deadline) {
            await guard();
            await signedIn();
            if (capturedDownload) {
              recordPreparationSignal();
              return "download";
            }
            await checkFrequencyNotice();
            if (downloadCaptureError) throw downloadCaptureError;
            const dialogs = await dialog.count();
            if (dialogs > 1) throw failure("SUNO_CN_WAV_MULTIPLE_DIALOGS_" + version, "prepare");
            if (dialogs === 1) recordPreparationSignal();
            if (await ready()) return "ready";
            // Only an observable increase extends the current preparation window.
            if (dialogs === 1) {
              open = true;
              signalDeadline = performance.now() + downloadStart;
              const next = await progress();
              if (next > value) {
                value = next;
                lastProgress = performance.now();
              }
              if (performance.now() >= lastProgress + prepare) return "stalled";
            } else {
              const notice = await newProviderNotice(priorNotices);
              if (notice) {
                recordPreparationSignal();
                return notice;
              }
              if (performance.now() >= signalDeadline) return open ? "handoff-missing" : "not-started";
            }
            await delay(timeLeft(poll));
          }
          return "stalled";
        };
        const retryReceive = () => {
          if (attempt.receiveRetries >= puleDownloadRetryLimit || performance.now() >= attempt.deadline) return false;
          attempt.receiveRetries++;
          return true;
        };
        const waitAfterProviderNotice = async (notice: NonNullable<SunoWavDiagnostic["providerNotice"]>) => {
          attempt.providerNotice = notice;
          const backoff = (options.prepareRetryDelays ?? providerRetryDelays)[attempt.providerRetries];
          if (backoff === undefined || performance.now() + backoff >= attempt.deadline) throw noticeFailure();
          const late = await waitForNativeDownload(timeLeft(backoff));
          if (late) return late;
          if (await dialog.count()) return capturedDownload;
          if (capturedDownload) return capturedDownload;
          attempt.providerRetries++;
          if (notice === "timeout" && downloadState.resumeRows) {
            await assertSong(row, title);
            await signedIn();
            if (capturedDownload) return capturedDownload;
            if (await dialog.count()) return capturedDownload;
            if (performance.now() >= attempt.deadline) throw noticeFailure();
            // The old tab can retain a stale conversion poller or emit a late download.
            // Retry only this version on a fresh tab and keep its original time budget.
            attempt.providerRefreshes = (attempt.providerRefreshes ?? 0) + 1;
            throw new SwitchSunoDownloadTab(version);
          }
          return late;
        };
        const prepareDownload = async (): Promise<Download> => {
          for (;;) {
            if (capturedDownload) return capturedDownload;
            if (performance.now() >= attempt.deadline) throw stalled();
            await assertSong(row, title);
            await signedIn();
            const priorNotices = await retryNotice.elementHandles();
            try {
              if (!await dialog.count()) {
                try {
                  if (attempt.prepareRequests) pagesWithRepeatedRequests.add(page);
                  await menuItem(row, title, "下载导出", wavMenuLabel, waveMenuUnavailable, () => timeLeft(control), elapsed => {
                    attempt.menuReadyMs = elapsed;
                    attempt.firstPreparationSignalMs = undefined;
                    wavClickAt = performance.now();
                  }, stage => { attempt.menuStage = stage; });
                  attempt.prepareRequests++;
                } catch (error) {
                  if (!(error instanceof Error) || error.message !== waveMenuUnavailable) throw error;
                  if (capturedDownload) return capturedDownload;
                  await assertSong(row, title);
                  await signedIn();
                  if (capturedDownload) return capturedDownload;
                  if (await dialog.count()) continue;
                  const unavailable = failure(waveMenuUnavailable, "menu", error);
                  if (attempt.menuRetries >= puleDownloadRetryLimit || performance.now() >= attempt.deadline) throw unavailable;
                  attempt.menuRetries++;
                  if (downloadState.resumeRows) {
                    if (downloadState.menuRefreshes >= puleDownloadRetryLimit) throw unavailable;
                    downloadState.menuRefreshes++;
                    throw new ReopenSunoDownloadPage(waveMenuUnavailable, { cause: unavailable });
                  }
                  // Without a durable row identity, only retry the same still-connected row.
                  if (!(await closeMoreMenu(row, () => timeLeft(control)))) throw unavailable;
                  continue;
                }
              }
              const state = await waitForPreparation(priorNotices);
              if (capturedDownload) return capturedDownload;
              if (state === "timeout" || state === "conversion-rejected") {
                const late = await waitAfterProviderNotice(state);
                if (late) return late;
                continue;
              }
              if (state === "stalled") {
                if (!downloadState.resumeRows || attempt.stalledRefreshes >= puleDownloadRetryLimit || performance.now() >= attempt.deadline) throw stalled();
                const stoppedAt = await progress();
                const late = await waitForNativeDownload(timeLeft(Math.min(downloadStart, control)));
                if (late) return late;
                if (!await ready()) {
                  if (await progress() > stoppedAt) continue;
                  await assertSong(row, title);
                  await signedIn();
                  if (capturedDownload) return capturedDownload;
                  if (performance.now() >= attempt.deadline) throw stalled();
                  attempt.stalledRefreshes++;
                  throw new ReopenSunoDownloadPage("suno-wav-preparation-stalled", { cause: stalled() });
                }
              }
              if (state === "handoff-missing") throw failure("SUNO_CN_WAV_DOWNLOAD_HANDOFF_MISSING_" + version, "receive");
              if (state === "not-started") {
                if (!retryReceive()) throw notStarted();
                continue;
              }
              await assertSong(row, title);
              if (capturedDownload) return capturedDownload;
              try {
                await dismissActivityVoucher();
                await traceBrowserOperation("click", "confirm-wav-download", "wav-download-button", timeLeft(control),
                  () => wave.click({ timeout: timeLeft(control) }));
              } catch (error) {
                await guard();
                if (capturedDownload) return capturedDownload;
                await checkFrequencyNotice();
                throw failure("SUNO_CN_WAV_CONFIRM_UNAVAILABLE", "receive", error);
              }
              const file = await traceBrowserOperation("wait", "wait-wav-download", "browser-download-event",
                timeLeft(downloadStart), () => waitForNativeDownload(timeLeft(downloadStart)));
              if (file) return file;
              if (await dialog.count()) {
                // A confirmed request can still hand off asynchronously. Never click it twice.
                const late = await waitForNativeDownload(timeLeft(Math.max(1, download - downloadStart)));
                if (late) return late;
                throw notStarted();
              }
              const notice = await newProviderNotice(priorNotices);
              if (notice) {
                const late = await waitAfterProviderNotice(notice);
                if (late) return late;
                continue;
              }
              if (!retryReceive()) throw notStarted();
            } finally {
              await Promise.all(priorNotices.map(notice => notice.dispose()));
            }
          }
        };

        beginDownloadCapture();
        const stopNetworkObservation = observeSunoWavNetwork(page, attempt);
        const file = await prepareDownload().finally(stopNetworkObservation);
        await assertSong(row, title);
        await hooks.audioProgress?.("downloading", version);
        await hooks.step("receive");
        try {
          await hooks.saveWave(version, ids[index], file, titles[index]);
        } catch (error) {
          await guard();
          if (error instanceof Error && ["PULE_DOWNLOAD_TIMEOUT", "PULE_WAV_TRANSFER_FAILED"].includes(error.message))
            throw failure("SUNO_CN_WAV_TRANSFER_INCOMPLETE_" + version, "transfer", error);
          if (error instanceof Error && ["PULE_WAV_INVALID", "PULE_WAV_INCOMPLETE"].includes(error.message))
            throw failure("SUNO_CN_WAV_VALIDATION_FAILED_" + version, "transfer", error);
          if (error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message)) throw failure(error.message, "transfer", error);
          throw error;
        }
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
  }
}
