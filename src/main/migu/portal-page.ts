import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { miguOrigin, miguPortalUrl } from "../../shared/migu";
import { awaitBeforeAbort } from "../../core/workflow/await-before-abort";
import { navigatePlatformPage } from "../browser-navigation";
import { clickBrowserControl } from "../browser-control";
import { traceBrowserOperation } from "../browser-step-log";

export const miguPageLoadingSelector = ".el-loading-mask, .video-header[aria-busy=true]";
const miguLoginButtonSelector = ".video-header .video-right-btn";
const miguLoginFrameSelector = "iframe.migu-auth-dialog__iframe";
const miguAccountButtonSelector = ".video-header .video-right-login-list .video-login-head [role=button]";
const stepTimeout = 10_000;
export const miguDialogTimeout = 45_000;
const audioTabTimeout = 15_000;
const audioTab = /^\s*音频\s*[（(]\s*(\d+)\s*[）)]\s*$/u;
const videoTab = /^视频\s*[（(]\s*\d+\s*[）)]$/u;

export class MiguPortalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MiguPortalError";
  }
}

export function miguText(value: string | null | undefined) {
  return value?.replace(/\s+/gu, " ").trim() ?? "";
}

export function miguName(value: string) {
  return value.trim().replace(/[A-Z]/gu, letter => letter.toLowerCase());
}

export function exactText(value: string) {
  return new RegExp("^\\s*" + value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&") + "\\s*$", "u");
}

export type MiguPortalLoginState =
  | { state: "loading" }
  | { state: "login"; openButton: boolean }
  | { state: "authenticated"; marker: string };

export async function miguPortalLoginState(page: Page): Promise<MiguPortalLoginState | undefined> {
  if (page.isClosed() || !URL.canParse(page.url()) || new URL(page.url()).origin !== miguOrigin) return;
  return page.locator(".video-header").evaluateAll((headers, options): MiguPortalLoginState | undefined => {
    if (window !== window.top || window.location.origin !== options.origin || headers.length !== 1) return;
    const shown = (element: Element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    if (document.readyState !== "complete" ||
      [...document.querySelectorAll(options.loadingSelector)].some(shown) || headers[0].getAttribute("aria-busy") === "true") {
      return { state: "loading" };
    }
    const header = headers[0];
    const loginButtons = [...header.querySelectorAll<HTMLElement>(options.loginButtonSelector)]
      .filter(element => shown(element) && /^登录\s*[/／]\s*注册$/u.test(element.textContent?.trim() ?? ""));
    const loginFrames = [...document.querySelectorAll(options.loginFrameSelector)].filter(shown);
    const accounts = [...header.querySelectorAll<HTMLElement>(options.accountButtonSelector)].filter(shown);
    if (loginButtons.length > 1 || loginFrames.length > 1 || accounts.length > 1) return;
    if (loginButtons.length || loginFrames.length) return { state: "login", openButton: loginButtons.length === 1 && loginFrames.length === 0 };
    const account = accounts[0];
    if (!account) return;
    const label = account.textContent?.trim();
    if (!label) return;
    return { state: "authenticated", marker: "account:" + label };
  }, { origin: miguOrigin, loadingSelector: miguPageLoadingSelector,
    loginButtonSelector: miguLoginButtonSelector, loginFrameSelector: miguLoginFrameSelector,
    accountButtonSelector: miguAccountButtonSelector });
}

export async function waitMiguPortalReady(page: Page, signal?: AbortSignal, timeout = 20_000) {
  const deadline = performance.now() + timeout;
  try {
    const waitForLoad = () => page.waitForLoadState("load", { timeout });
    await (signal ? awaitBeforeAbort(signal, waitForLoad) : waitForLoad());
  } catch {
    signal?.throwIfAborted();
  }
  const remaining = Math.max(1, deadline - performance.now());
  const state = await pollMigu(signal, remaining, async () => {
    const current = await miguPortalLoginState(page);
    return current && current.state !== "loading" ? current : undefined;
  });
  if (!state) throw Error("MIGU_IDENTITY_LOADING_TIMEOUT");
  return state;
}

export async function miguPortalLoginMarker(page: Page) {
  const state = await miguPortalLoginState(page);
  return state?.state === "authenticated" ? state.marker : undefined;
}

export async function miguPortalCreatorId(page: Page) {
  try {
    const state = await miguPortalLoginState(page);
    if (state?.state !== "authenticated") return;
    return await page.locator(".video-menu .menu-head .head-number2").evaluateAll(fields => {
      const visible = fields.filter(field => field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
      if (visible.length !== 1) return;
      return /^达人\s*ID\s*[：:]\s*([1-9]\d{0,31})$/u.exec(visible[0].textContent?.trim() ?? "")?.[1];
    });
  } catch {
    return;
  }
}

export type MiguPortalPage = {
  page: Page;
  readonly loginMarker: string;
  signal?: AbortSignal;
  guard(): void;
  verifyAccount(): Promise<void>;
  verifyFiles(paths: readonly string[]): Promise<void>;
};

export function miguPage(
  page: Page,
  loginMarker: string,
  signal?: AbortSignal,
  beforeFileUpload?: (paths: readonly string[]) => void | Promise<void>,
  strictLoginCheck?: () => Promise<void>,
  initialCreatorId?: string,
): MiguPortalPage {
  const guard = () => {
    signal?.throwIfAborted();
    if (page.isClosed() || new URL(page.url()).origin !== miguOrigin) throw new MiguPortalError("咪咕创作者页面已关闭或离开");
  };
  const verifySession = strictLoginCheck ?? (async () => {
    const identity = await pollMigu(signal, stepTimeout, async () => {
      guard();
      const state = await miguPortalLoginState(page);
      if (state?.state === "loading") return;
      return { marker: state?.state === "authenticated" ? state.marker : undefined };
    });
    guard();
    if (!identity) throw Error("MIGU_IDENTITY_LOADING_TIMEOUT");
    if (identity.marker !== loginMarker) throw new MiguPortalError("咪咕登录状态已变化，请在账号管理核对");
  });
  const verifyAccount = async () => {
    await verifySession();
    if (!initialCreatorId) return;
    const creatorId = await miguPortalCreatorId(page);
    guard();
    // Some upload views hide the creator sidebar. Verify the ID whenever it is displayed.
    if (creatorId && creatorId !== initialCreatorId) throw Error("MIGU_IDENTITY_UNVERIFIED");
  };
  return { page, loginMarker, signal, guard, verifyAccount, async verifyFiles(paths) {
    await verifyAccount();
    await beforeFileUpload?.(paths);
    if (strictLoginCheck || initialCreatorId) await verifyAccount();
    guard();
  } };
}

export async function pollMigu<T>(
  signal: AbortSignal | undefined,
  timeout: number,
  read: () => Promise<T | undefined>,
) {
  const deadline = performance.now() + timeout;
  do {
    signal?.throwIfAborted();
    const value = await read();
    if (value !== undefined) return value;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return;
    await delay(Math.min(100, remaining), undefined, { signal });
  } while (performance.now() < deadline);
}

export async function waitMigu<T>(
  portal: MiguPortalPage,
  message: string,
  read: () => Promise<T | undefined>,
  timeout = stepTimeout,
) {
  return traceBrowserOperation("wait", "migu-control-ready", miguLogTarget(message), timeout, async () => {
    const result = await pollMigu(portal.signal, timeout, async () => {
      portal.guard();
      return read();
    });
    if (result === undefined) throw new MiguPortalError(message);
    return result;
  });
}

function miguLogTarget(message: string) {
  if (/发布音频/u.test(message)) return "publish-audio-entry";
  if (/发布作品/u.test(message)) return "publish-work-menu";
  if (/批量上传歌词|批量上传封面|批量上传歌词\/封面/u.test(message)) return "batch-material-upload";
  if (/音频上传|批量音频|本批音频/u.test(message)) return "batch-audio-upload";
  if (/歌词/u.test(message)) return "lyrics-control";
  if (/封面/u.test(message)) return "cover-control";
  if (/艺人/u.test(message)) return "artist-control";
  if (/确认|提交/u.test(message)) return "submit-confirmation";
  if (/关闭|收起/u.test(message)) return "close-control";
  return "migu-page-control";
}

export async function miguControl(portal: MiguPortalPage, locator: Locator, message: string, timeout = stepTimeout) {
  return waitMigu(portal, message, async () => {
    const count = await locator.count();
    if (count > 1) throw new MiguPortalError(message);
    if (count === 1) return locator;
  }, timeout);
}

export async function clickMigu(portal: MiguPortalPage, locator: Locator, message: string, timeout = stepTimeout) {
  portal.guard();
  const target = miguLogTarget(message);
  const deadline = performance.now() + timeout;
  try {
    const control = {
      guard: () => portal.guard(),
      searchWithin: portal.page.locator("section.publish-audio-home:visible, section.audio-batch-manage:visible"),
    };
    await traceBrowserOperation("wait", "migu-control-ready", target, timeout, async () => {
      const count = await locator.count();
      if (count > 1) throw new MiguPortalError(message);
      if (!count) await clickBrowserControl(portal.page, locator, { ...control, timeout, trial: true });
    });
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new MiguPortalError(message);
    await traceBrowserOperation("click", "migu-click", target, remaining,
      () => clickBrowserControl(portal.page, locator, { ...control, timeout: remaining }));
  } catch {
    portal.guard();
    throw new MiguPortalError(message);
  }
  portal.guard();
}

export async function miguPageLoading(portal: MiguPortalPage) {
  return await portal.page.locator(`:is(${miguPageLoadingSelector}):visible`).count() > 0;
}

export function waitMiguDialogReady(portal: MiguPortalPage, message: string, ready: () => Promise<boolean>) {
  return waitMigu(portal, message, async () => !await miguPageLoading(portal) && await ready() ? true : undefined, miguDialogTimeout);
}

export function waitMiguDialogClosed(portal: MiguPortalPage, dialog: Locator, message: string) {
  return waitMiguDialogReady(portal, message, async () => await dialog.count() === 0);
}

export function miguDraftArea(page: Page) {
  return page.locator("section.audio-batch-manage:visible");
}

export function miguDraftRow(page: Page, name: string) {
  return miguDraftArea(page).locator(".audio-list > .audio-row:visible").filter({
    has: page.locator(".audio-name span").filter({ hasText: exactText(name) }),
  });
}

export async function openMiguDrafts(portal: MiguPortalPage) {
  const { page } = portal;
  const menu = page.locator(".video-menu");
  const uploads = menu.locator("li.el-menu-item:visible").filter({ hasText: exactText("我上传的") });
  const works = menu.locator(".el-submenu__title:visible").filter({ hasText: exactText("作品管理") });
  const visibleEntry = async () => {
    if (await uploads.count()) return uploads;
    if (await works.count()) return works;
  };

  if (!await visibleEntry() && await page.locator("section.publish-audio-home:visible").count()) {
    await portal.verifyAccount();
    const timeout = 20_000;
    try {
      const response = page.url() === miguPortalUrl ? null : await navigatePlatformPage(page, miguPortalUrl, timeout, {
        platform: "ACCOUNT", origin: miguOrigin, guard: () => portal.signal?.throwIfAborted(),
      });
      portal.guard();
      // A hash-only navigation can leave the uninitialized sidebar mounted.
      if (!response && page.url() === miguPortalUrl) await page.reload({ waitUntil: "domcontentloaded", timeout });
    } catch {
      portal.signal?.throwIfAborted();
      throw new MiguPortalError("无法返回咪咕创作者首页核对音频草稿");
    }
    const loading = page.locator(`:is(${miguPageLoadingSelector}):visible`);
    await waitMigu(portal, "咪咕创作者首页已打开，未能核对原登录账号", async () => {
      if (await loading.count()) return;
      const marker = await miguPortalLoginMarker(page);
      if (marker === portal.loginMarker) return true;
      // The logged-in account label may render after the upload sidebar.
      if (marker) await portal.verifyAccount();
    });
  }

  const entry = await waitMigu(portal, "咪咕创作者侧栏未显示「作品管理」或「我上传的」", visibleEntry);
  await portal.verifyAccount();
  if (entry === works && !await uploads.count()) {
    await clickMigu(portal, works, "无法展开咪咕「作品管理」");
  }
  await clickMigu(portal, uploads, "找不到咪咕「我上传的」");
  const uploadsView = page.locator(".main-wrapper:visible").filter({
    has: page.getByRole("heading", { name: "我上传的", exact: true }),
  });
  await miguControl(portal, uploadsView, "咪咕未打开「我上传的」");
  const tabs = uploadsView.locator(".content-tabs:visible button:visible");
  const audio = tabs.filter({ hasText: audioTab });
  const audioAvailable = await pollMigu(portal.signal, audioTabTimeout, async () => {
    portal.guard();
    const count = await audio.count();
    if (count > 1) throw Error("MIGU_AUDIO_TAB_UNVERIFIED");
    if (count === 1) return true;
  });
  await portal.verifyAccount();
  if (!audioAvailable) {
    const visibleTabs = await tabs.allTextContents();
    if (visibleTabs.length === 1 && videoTab.test(miguText(visibleTabs[0]))) throw Error("MIGU_AUDIO_TAB_UNAVAILABLE");
    throw Error("MIGU_AUDIO_TAB_UNVERIFIED");
  }
  if (await audio.and(page.locator("button.active")).count() === 0) {
    await clickMigu(portal, audio, "无法打开咪咕「音频」列表，请在官网核对");
    await portal.verifyAccount();
  }
}

type DraftView = {
  pageNumber: number;
  total: number;
  hasNext: boolean;
  rows: { name: string; selected: boolean }[];
  selectedCount: number | null;
};

export async function readMiguDrafts(portal: MiguPortalPage): Promise<DraftView | undefined> {
  portal.guard();
  return miguDraftArea(portal.page).evaluateAll((areas, { audioLabel, loadingSelector }) => {
    if (areas.length !== 1) return;
    const area = areas[0];
    const active = area.closest(".main-wrapper")?.querySelector(".content-tabs button.active");
    const match = new RegExp(audioLabel, "u").exec(active?.textContent?.trim() ?? "");
    if (!match) return;
    if (Array.from(area.ownerDocument.querySelectorAll(loadingSelector)).some(element =>
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return;

    const pagination = area.querySelector(".el-pagination");
    const total = Number(match[1]);
    const pageNumber = Number(pagination?.querySelector(".el-pager .number.active")?.textContent?.trim() ?? (total === 0 ? 1 : NaN));
    const paginatedTotal = /^共\s*(\d+)\s*条$/u.exec(pagination?.querySelector(".el-pagination__total")?.textContent?.trim() ?? "");
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || (total > 0 && (!paginatedTotal || Number(paginatedTotal[1]) !== total))) return;
    const next = pagination?.querySelector<HTMLButtonElement>("button.btn-next");
    if (total > 0 && !next) return;

    const rows = [];
    for (const row of Array.from(area.querySelectorAll(".audio-list > .audio-row"))) {
      const name = row.querySelector(".audio-name span")?.textContent?.trim();
      const checkbox = row.querySelector<HTMLInputElement>("label.row-checkbox input[type=checkbox]");
      if (!name || !checkbox) return;
      rows.push({ name, selected: checkbox.checked || !!checkbox.closest("label.is-checked") });
    }
    if (rows.length > total || (total > 0 && rows.length === 0)) return;
    const footer = area.querySelector(".footer-selection");
    const selected = /^共\s*选择了\s*(\d+)\s*条$/u.exec(footer?.querySelector(".selected-count")?.textContent?.trim() ?? "");
    const noSelection = !!footer && !footer.querySelector(".selection-cancel") && rows.every(row => !row.selected);
    return { pageNumber, total, hasNext: !!next && !next.disabled, rows, selectedCount: selected ? Number(selected[1]) : noSelection ? 0 : null };
  }, { audioLabel: audioTab.source, loadingSelector: miguPageLoadingSelector });
}

async function stableMiguDrafts(portal: MiguPortalPage, pageNumber: number | undefined, timeout: number) {
  let previous: string | undefined;
  return waitMigu(portal, "咪咕音频分页未稳定，请在官网核对草稿", async () => {
    const view = await readMiguDrafts(portal);
    if (!view || (pageNumber !== undefined && view.pageNumber !== pageNumber)) {
      previous = undefined;
      return;
    }
    const signature = JSON.stringify(view);
    if (signature === previous) return view;
    previous = signature;
  }, timeout);
}

export async function scanMiguDrafts(portal: MiguPortalPage, targetNames: ReadonlySet<string>) {
  const deadline = performance.now() + 25_000;
  const timeout = () => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new MiguPortalError("咪咕音频分页未能完整核对，请在官网检查同名草稿");
    return Math.min(stepTimeout, remaining);
  };
  let view = await stableMiguDrafts(portal, undefined, timeout());
  while (view.pageNumber > 1) {
    view = await changePage(portal, view.pageNumber - 1, "prev", timeout());
  }

  const matches: { pageNumber: number; name: string }[] = [];
  const total = view.total;
  let seen = 0;
  for (;;) {
    if (view.total !== total) throw new MiguPortalError("咪咕音频数量发生变化，请在官网核对草稿");
    for (const row of view.rows) {
      if (targetNames.has(miguName(row.name))) matches.push({ pageNumber: view.pageNumber, name: row.name });
    }
    seen += view.rows.length;
    if (!view.hasNext) break;
    if (seen >= total) throw new MiguPortalError("咪咕音频分页数量无法核对");
    view = await changePage(portal, view.pageNumber + 1, "next", timeout());
  }
  if (seen !== total) throw new MiguPortalError("咪咕音频分页数量无法核对");
  return { view, matches };
}

async function changePage(portal: MiguPortalPage, pageNumber: number, direction: "prev" | "next", timeout: number) {
  await clickMigu(portal, miguDraftArea(portal.page).locator("button.btn-" + direction + ":enabled:visible"), "无法切换咪咕音频分页");
  return stableMiguDrafts(portal, pageNumber, timeout);
}

export async function showMiguDraftPage(portal: MiguPortalPage, currentPage: number, targetPage: number) {
  const deadline = performance.now() + 25_000;
  while (currentPage > targetPage) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new MiguPortalError("咪咕未能返回本批音频所在页");
    currentPage = (await changePage(portal, currentPage - 1, "prev", Math.min(stepTimeout, remaining))).pageNumber;
  }
}

export async function selectMiguDrafts(portal: MiguPortalPage, names: string[]) {
  const { page } = portal;
  const area = miguDraftArea(page);
  const batch = new Set(names);
  let view = await stableMiguDrafts(portal, undefined, stepTimeout);
  if (!names.every(name => view.rows.filter(row => row.name === name).length === 1))
    throw new MiguPortalError("咪咕本批音频未能逐首定位");
  if (view.selectedCount !== null && view.selectedCount > 0) {
    await clickMigu(portal, area.locator(".footer-selection .selection-cancel:visible").filter({ hasText: exactText("取消") }), "咪咕未清除既有勾选");
    view = await stableMiguDrafts(portal, view.pageNumber, stepTimeout);
    if (view.selectedCount !== 0 || view.rows.some(row => row.selected)) throw new MiguPortalError("咪咕未清除既有勾选");
  }
  if (view.rows.some(row => row.selected)) throw new MiguPortalError("咪咕已有无法核对的勾选");
  const footer = area.locator(".footer-selection label.el-checkbox:visible").filter({ hasText: exactText("全选") });
  if (view.total === names.length && view.rows.length === names.length && await footer.count() === 1) {
    await clickMigu(portal, footer, "咪咕未能勾选本批音频");
  } else {
    for (const row of view.rows.filter(row => batch.has(row.name))) {
      await clickMigu(portal, miguDraftRow(page, row.name).locator("label.row-checkbox:visible"), "咪咕未能勾选本批音频");
    }
  }
  await verifyMiguSelection(portal, names);
}

export async function verifyMiguSelection(portal: MiguPortalPage, names: string[]) {
  const view = await readMiguDrafts(portal);
  const selected = view?.rows.filter(row => row.selected).map(row => row.name);
  if (view?.selectedCount !== names.length || selected?.length !== names.length || !names.every(name => selected.includes(name))
    || !names.every(name => view.rows.filter(row => row.name === name).length === 1)) {
    throw new MiguPortalError("咪咕勾选范围与本批音频不一致");
  }
}

export async function verifyMiguMaterialTargets(portal: MiguPortalPage, names: readonly string[], total: number) {
  const view = await readMiguDrafts(portal);
  if (!view || view.total !== total || !names.every(name => view.rows.filter(row => miguName(row.name) === miguName(name)).length === 1)) {
    throw new MiguPortalError("咪咕音频列表发生变化，请在官网核对本批材料");
  }
}
