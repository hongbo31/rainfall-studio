import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ElementHandle, FileChooser, Locator, Page } from "playwright-core";
import { QishuiAiPublishUrlSchema, qishuiCreateUrl, qishuiInstrumentalStyleSuffix, qishuiOrigin, qishuiProjectIdFromUrl, qishuiPromptLimit, qishuiRegions,
  qishuiGenerationRetryableRejection, qishuiGenerationRetryableTimeout, qishuiReleaseDataTimeoutMs, qishuiReleaseRetryableCutoff,
  qishuiReleaseWorkInfoFailed, type QishuiStudioInput, type QishuiStudioSettings } from "../shared/qishui";
import { navigatePlatformPage } from "./browser-navigation";
import { clickBrowserControl } from "./browser-control";
import { openRelatedBrowserWindow } from "./background-page";
import { markQishuiStudioPage } from "./qishui-browser-window";
import { qishuiGenerationFailureNotices } from "./qishui-generation-notices";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";
import { clickQishuiSongDetailAction, dismissBookmarkReminder, qishuiFullSongReleaseName, qishuiSongDetailEditor,
  qishuiDetailRetryDelayMs, retryQishuiDetailAction, waitForQishuiReleaseAction } from "./qishui-song-detail-action";
import { canRecoverQishuiSplitBeforeSubmit, confirmQishuiEditorSwitch, findQishuiSourceWaveform, hasNewQishuiExportFailure, qishuiCandidateEditorLoadTimeout,
  readQishuiEditorProjectUrl, currentQishuiExportProject, ensureQishuiSplitAudioReady, qishuiEditorExportFailureDialog, qishuiEditorExportProgress,
  qishuiEditorExportResult, qishuiEditorReplyIds, qishuiEmptyEditorHint,
  qishuiEditorTrackVolumes, sameQishuiAiSongTitle, saveQishuiEditorExportDownload, splitQishuiAiSongTwoTracks, waitForQishuiEditorExportReady,
  waitForQishuiEditorPublishButton } from "./qishui-ai-song-page";
import { isQishuiLoginPage, waitForQishuiLoginRecovery } from "./qishui-session";
import { configureQishuiExportDialog, findQishuiExportDialog,
  qishuiExportDialogTimeout as exportDialogTimeout } from "./qishui-editor-export-dialog";
export { findQishuiExportDialog, waitForQishuiExportDialogReady } from "./qishui-editor-export-dialog";

type Guard = () => void;
type CreationGuard = Guard & { verifyForm?: () => Promise<void> };
type ReleaseProgress = (step: "opening-release-settings" | "waiting-release-data" | "filling-release" | "filling-release-lyrics" | "generating-release-cover" | "waiting-release-cover" | "waiting-authorization") => void;
type PointerPoint = { x: number; y: number };
const readyTimeout = 25_000;
const releasePageTimeout = 90_000;
const releaseCoverRetryLimit = 3;
const releaseClipRetryLimit = 3;
type ReleaseClipRetries = { count: number };
const authorizationDialogTimeout = 90_000;
const cards = "[data-library-material-id]";
const modeControl = (page: Page) => page.getByTestId("create-mode-buttons").filter({ visible: true });
const authorizationDialog = (page: Page) => page.getByRole("dialog", { name: "歌曲授权确认", exact: true })
  .or(page.locator('[role="dialog"]').filter({ has: page.locator("h5").filter({ hasText: /^歌曲授权确认$/u }) }));
const inlinePublishButton = (page: Page) => releaseTextAction(page, "确认授权并发布").and(page.locator('button, [role="button"]'));
const releaseAgreementName = "《汽水音乐合作平台授权协议》";
const releaseSettingsPanel = (page: Page) => page.locator('[data-step-panel="authInfo"]');
const releaseSettingsNav = (page: Page) => page.locator('[data-step-nav] button[data-nav-step="authInfo"]')
  .filter({ visible: true });
const releaseSettingsScope = (page: Page) => astraReleaseRoute(page) ? releaseSettingsPanel(page) : page;
const releaseField = (page: Page) => releaseSettingsScope(page).locator(".semi-form-field, .douyin-music-form-field");
const releaseRegionName = /^发行范围\s*[*＊]?$/u;
const releaseHomeLinksName = /^关联其他平台音乐人主页\s*[*＊]?$/u;
const regionControl = (page: Page) => releaseField(page)
  .filter({ has: page.locator('label[for="authRegionType"]').or(page.getByText(releaseRegionName, { exact: true })) })
  .getByRole("combobox").or(releaseSettingsScope(page).getByRole("combobox", { name: releaseRegionName }))
  .filter({ visible: true });
const homeLinks = (page: Page) => releaseSettingsScope(page).locator('[data-release-slot="homeLinks"]')
  .or(releaseSettingsScope(page).getByRole("radiogroup", { name: releaseHomeLinksName }))
  .or(releaseField(page).filter({ has: page.getByText(releaseHomeLinksName, { exact: true }) }))
  .filter({ visible: true });
const noLink = (page: Page) => homeLinks(page).getByRole("radio", { name: "不关联", exact: true });
const regionLabel = (region: QishuiStudioSettings["region"]) => region === "china"
  ? /^中国[（(]\s*含港澳台\s*[）)]$/u : qishuiRegions[region];
const qishuiPage = (page: Page) => !page.isClosed() && new URL(page.url()).origin === qishuiOrigin;
const studioRoute = (page: Page) => qishuiPage(page) &&
  /^\/studio(?:\/|$)/u.test(new URL(page.url()).pathname);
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

async function clickExportDownload(locator: Locator, guard: Guard, timeout: number, arm: Guard) {
  const blocked = "QISHUI_EXPORT_DOWNLOAD_BUTTON_BLOCKED";
  const pointAt = () => waitFor(guard, async () => await releaseButtonPoint(locator), timeout, blocked);
  const point = await pointAt();
  await hoverAt(locator, point, guard, blocked);
  // Hover can move the action row, so recompute the hit point.
  await clickAt(locator, await pointAt(), guard, blocked, "download-exported-work", arm);
}

async function ready(locator: Locator, guard: Guard, code = "QISHUI_STUDIO_CONTROL_CHANGED", timeout = readyTimeout) {
  return waitFor(guard, async () => {
    if (await locator.count() > 1) throw Error(code);
    if (await locator.isVisible() && await locator.isEnabled()) return locator;
  }, timeout, code);
}

async function click(locator: Locator, guard: Guard, code?: string, waitTimeout = readyTimeout, target = code ?? "qishui-control",
  beforeClick: () => void | Promise<void> = guard) {
  const page = locator.page();
  await traceBrowserOperation("click", target, target, waitTimeout, () => clickBrowserControl(page, locator, {
    timeout: waitTimeout, guard: beforeClick, code: code ?? "QISHUI_STUDIO_CONTROL_CHANGED",
    searchWithin: page.locator("main:visible"),
  }));
  guard();
}

export async function deleteQishuiUnlinkedProjects(page: Page, check: Guard, protectedProjectIds: ReadonlySet<string>,
  refreshLinkedIds?: () => Promise<string[]>) {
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
  await page.waitForLoadState("load", { timeout: readyTimeout });
  guard();

  const exactSpan = (label: RegExp) => page.locator("span").filter({ hasText: label }).filter({ visible: true });
  const projectsTab = page.getByRole("tab", { name: "工程文件", exact: true })
    .or(page.getByRole("button", { name: "工程文件", exact: true })).filter({ visible: true });
  const projectsTabText = page.locator('xpath=//div[text()="工程文件"] | //span[text()="工程文件"]').filter({ visible: true });
  const productsTab = page.locator('[class*="tabNavigation-"] button').filter({ visible: true, hasText: /^生成产物$/u });
  const unavailable = "QISHUI_PROJECT_TAB_UNAVAILABLE";
  let openedProducts = false;
  const tab = await waitFor(guard, async () => {
    const tabs = await projectsTab.count();
    if (tabs === 1) return projectsTab;
    if (tabs > 1) return;
    const labels = await projectsTabText.count();
    if (labels === 1) return projectsTabText;
    // Some accounts put the project tab under generated assets. Let the secondary tabs redraw.
    if (!openedProducts && labels === 0 && await productsTab.count() === 1 &&
        !await productsTab.and(page.locator('[class*="tabButtonActive-"]')).count()) {
      await click(productsTab, guard, unavailable, readyTimeout, "generated-assets-tab");
      openedProducts = true;
    }
  }, readyTimeout, unavailable);
  await click(tab, guard, unavailable, readyTimeout, "project-files-tab");

  // Song titles are editable and can be shared by multiple IDs. Only linked IDs protect a project.
  const protectedIds = new Set(protectedProjectIds);
  const more = 'div[aria-label="更多操作"]';
  const list = page.locator('[role="list"][aria-label="工程文件列表"]:visible');
  const scrollRoot = page.locator("[data-assets-page-v2-scroll-root]:visible").filter({ has: list });
  const projects = page.locator("article[aria-label]").filter({ visible: true, has: page.locator(more) });
  const panels = page.getByRole("tabpanel").filter({ visible: true });
  const loading = '[aria-busy="true"], .semi-spin-spinning, .semi-skeleton-active';
  const waitingSince = performance.now();
  let previousCount: string | undefined;
  let stableSince = 0;
  const count = await waitFor(guard, async () => {
    if (performance.now() - waitingSince < 4_000) return;
    const current = await projects.locator(more).count();
    const panelBusy = await panels.and(page.locator('[aria-busy="true"]')).count() > 0 ||
      await panels.locator(loading).filter({ visible: true }).count() > 0;
    const projectBusy = await projects.evaluateAll((rows, selectors) =>
      rows.some(row => !!row.closest(selectors)), loading);
    if (panelBusy || projectBusy || await list.locator(loading).filter({ visible: true }).count() ||
        await projects.count() !== current) {
      previousCount = undefined;
      return;
    }
    // The official list appends 30 assets per page. A page of protected rows is not the end.
    const loaded = await list.locator('[role="listitem"][data-asset-id]').count();
    const fingerprint = current + ":" + loaded;
    if (fingerprint !== previousCount) {
      previousCount = fingerprint;
      if (await scrollRoot.count() === 1) {
        await scrollRoot.evaluate(root => { root.scrollTop = root.scrollHeight; });
      }
      stableSince = performance.now();
    }
    if (performance.now() - stableSince >= (loaded ? 1_600 : 1_000)) return current;
  }, 60_000, "QISHUI_PROJECT_LIST_UNAVAILABLE");
  await recordBrowserStep("wait", "ok", "project-files-count", { target: `project-count:${count}` });
  if (count === 0) return;

  const deleteAction = exactSpan(/^删除$/u);
  const scopedDelete = deleteAction.and(page.locator('[role="menu"] span, .semi-dropdown-menu span'));
  const deleteDialog = page.locator('[role="dialog"], [role="alertdialog"], .semi-modal-content, [aria-modal="true"]')
    .filter({ has: page.getByText(/^确定删除工程文件[？?]$/u) }).filter({ visible: true });
  const matchesDeleteTarget = async (name: string) => {
    const target = deleteDialog.locator('[class*="deleteConfirmTarget-"]:visible');
    const count = await target.count();
    if (count) return count === 1 && (await target.textContent())?.trim() === name;
    // Older dialogs render the prompt as plain text. Song names can contain regular expression syntax.
    const prompt = "确认删除" + name + "吗";
    return await deleteDialog.getByText(prompt + "？", { exact: true })
      .or(deleteDialog.getByText(prompt + "?", { exact: true })).filter({ visible: true }).count() === 1;
  };
  // The current modal uses aria-label="confirm" with "删除" as its visible text.
  const dialogDelete = deleteDialog.getByRole("button").filter({ has: deleteAction }).filter({ visible: true });
  const confirm = page.getByRole("button", { name: "确定", exact: true })
    .or(page.locator('xpath=//button[span[text()="确定"]]')).filter({ visible: true });
  const dialogConfirm = deleteDialog.getByRole("button").and(confirm);
  const scopedConfirm = confirm.and(page.locator('[role="dialog"] button, [role="alertdialog"] button, ' +
    '.semi-modal-content button, .semi-popconfirm button, [aria-modal="true"] button'));
  const removeProject = async (project: Locator, name: string, legacy: boolean, verify: () => Promise<void>) => {
    guard();
    await verify();
    if (await deleteDialog.count() || await scopedConfirm.count()) throw Error(error);
    const unrelatedDelete = await deleteAction.count();
    if (await scopedDelete.count()) throw Error("QISHUI_PROJECT_DELETE_MENU_UNAVAILABLE");
    const trigger = project.locator(more).filter({ visible: true });
    await project.hover({ timeout: readyTimeout });
    await click(trigger, guard, "QISHUI_PROJECT_MORE_UNAVAILABLE", readyTimeout, "project-more");
    const remove = await waitFor(guard, async () => {
      if (await scopedDelete.count() === 1) return scopedDelete;
      if (legacy && unrelatedDelete === 0 && await deleteAction.count() === 1) return deleteAction;
    }, readyTimeout, "QISHUI_PROJECT_DELETE_MENU_UNAVAILABLE");
    await verify();
    await click(remove, guard, "QISHUI_PROJECT_DELETE_MENU_UNAVAILABLE", readyTimeout, "delete-project-menu-item");
    const confirmation = await waitFor(guard, async () => {
      const dialogs = await deleteDialog.count();
      if (dialogs > 0) {
        if (dialogs !== 1 || !await matchesDeleteTarget(name)) throw Error(error);
        const deleteButtons = await dialogDelete.count();
        if (deleteButtons === 1) return dialogDelete;
        if (deleteButtons === 0 && await dialogConfirm.count() === 1) return dialogConfirm;
        return;
      }
      // Older projects used a generic confirmation inside the project dialog.
      if (legacy) {
        const oldConfirm = scopedConfirm.and(page.getByRole("dialog")
          .filter({ has: page.getByText(/^确定删除工程吗[？?]$/u) }).getByRole("button"))
          .or(scopedConfirm.and(page.locator(".semi-popconfirm button[aria-label=确认删除]")));
        if (await oldConfirm.count() === 1) return oldConfirm;
      }
    }, readyTimeout, "QISHUI_PROJECT_DELETE_CONFIRM_UNAVAILABLE");
    // A link may have been saved while earlier pages were being processed.
    if (refreshLinkedIds) {
      for (const linked of await refreshLinkedIds()) protectedIds.add(linked);
    }
    await click(confirmation, guard, "QISHUI_PROJECT_DELETE_CONFIRM_UNAVAILABLE", readyTimeout, "confirm-project-delete", async () => {
      guard();
      await verify();
      if ((!legacy || await deleteDialog.count()) && !await matchesDeleteTarget(name)) throw Error(error);
      guard();
    });
    let removalChecks = 0;
    await waitFor(guard, async () => {
      removalChecks = await project.count() === 0 && !await deleteDialog.count() && !await confirmation.count() ? removalChecks + 1 : 0;
      if (removalChecks >= 2) return true;
    }, readyTimeout, "QISHUI_PROJECT_DELETE_RECEIPT_UNKNOWN");
  };
  // Official project IDs exceed Number.MAX_SAFE_INTEGER. Compare the original strings only.
  const readCards = (locator: Locator) => locator.evaluateAll(rows => rows.map(row => {
    const item = row.closest("[data-asset-id]");
    return {
      name: row.getAttribute("aria-label") ?? "",
      title: row.querySelector('[class*="cardTitle-"]')?.textContent?.trim(),
      assetId: item?.getAttribute("data-asset-id"),
      isProject: !item || (item.matches('[role="list"][aria-label="工程文件列表"] > [role="listitem"]') &&
        row.querySelector('[class*="fileTag-"]')?.textContent?.trim() === "工程文件"),
      dataId: row.getAttribute("data-project-id"),
      links: [...row.querySelectorAll("a[href]")].map(anchor => anchor.getAttribute("href") ?? ""),
    };
  }));
  const modern = await list.count() > 0;
  const identify = (row: Awaited<ReturnType<typeof readCards>>[number]) => {
    if (!row.name.trim() || !row.isProject || (row.title !== undefined && row.title !== row.name)) return;
    if (modern && !row.assetId) return;
    if (row.assetId != null && (!/^\d+$/u.test(row.assetId) || !row.title)) return;
    const ids = new Set([row.assetId, row.dataId?.trim(), ...row.links.map(qishuiProjectIdFromUrl)].filter(Boolean));
    if (ids.size === 1) return [...ids][0];
  };
  const attribute = (value: string) => `"${value.replace(/[\\"\n\r\f]/gu, ch => `\\${ch.codePointAt(0)!.toString(16)} `)}"`;
  const rows = await readCards(modern ? list.locator("article").and(projects) : projects);
  const seen = new Set<string>();
  let skipped = false;
  for (const row of rows) {
    guard();
    const id = identify(row);
    if (!id || seen.has(id)) { skipped = true; continue; }
    seen.add(id);
    if (protectedIds.has(id)) continue;
    const link = row.links.find(href => qishuiProjectIdFromUrl(href) === id);
    const project = row.assetId
      ? page.locator(`[data-asset-id=${attribute(id)}] > article`)
      : row.dataId ? projects.and(page.locator(`[data-project-id=${attribute(row.dataId)}]`))
      : projects.filter({ has: page.locator(`a[href=${attribute(link!)}]`) });
    await removeProject(project, row.name, !row.assetId, async () => {
      const current = await readCards(project);
      if (current.length !== 1 || current[0].name !== row.name || identify(current[0]) !== id ||
          protectedIds.has(id)) throw Error(error);
    });
  }
  if (skipped) throw Error(error);
}

async function clickAt(locator: Locator, point: PointerPoint, guard: Guard, code: string, target = code, beforeClick?: Guard) {
  const bounds = await locator.boundingBox();
  if (!bounds || point.x < bounds.x || point.y < bounds.y || point.x >= bounds.x + bounds.width ||
    point.y >= bounds.y + bounds.height) throw Error(code);
  await traceBrowserOperation("click", code, target, readyTimeout, () => {
    beforeClick?.();
    return locator.click({
      force: true, position: { x: point.x - bounds.x, y: point.y - bounds.y }, timeout: readyTimeout });
  })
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

type CreationField = { locator: Locator; text: string; code: string; lyrics?: true; optional?: true };

async function stableCreationRead(guard: Guard, check: () => Promise<boolean>, code: string) {
  let consecutive = 0;
  await waitFor(guard, async () => {
    consecutive = await check() ? consecutive + 1 : 0;
    if (consecutive >= 3) return true;
  }, readyTimeout, code);
}

async function creationFieldMatches(field: CreationField) {
  const { locator, text, lyrics, optional, code } = field;
  const count = await locator.count();
  if (count > 1) throw Error(code);
  if (!count) return optional === true;
  const normalized = (value: string) => value.replace(/\s+/gu, " ").trim();
  if (!optional && !await locator.isEditable()) return false;
  try {
    return lyrics ? normalized(await locator.innerText({ timeout: 2_000 })) === normalized(text)
      : await locator.inputValue({ timeout: 2_000 }) === text;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return false;
    throw error;
  }
}

async function fillCreationField(field: CreationField, guard: Guard) {
  const { locator, text, code } = field;
  let fills = 0;
  let retryAfter = 0;
  await stableCreationRead(guard, async () => {
    if (await creationFieldMatches(field)) return true;
    if (fills < 2 && performance.now() >= retryAfter && await locator.count() === 1 && await locator.isEditable()) {
      guard();
      await locator.fill(text, { timeout: 2_000 }).catch(error => {
        guard();
        if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      });
      fills++;
      retryAfter = performance.now() + 1_200;
    }
    return false;
  }, code);
}

async function creationPrompt(field: Locator, input: QishuiStudioInput, text: string, limit: number, suffix = "") {
  const maxLength = Number(await field.getAttribute("maxlength", { timeout: readyTimeout }));
  const budget = Number.isSafeInteger(maxLength) && maxLength > 0 ? Math.min(maxLength, limit) : limit;
  const hints = [input.titleA, input.titleB].filter((title): title is string => !!title?.trim());
  const prefix = hints.length ? `歌名参考：${hints.join("、")}\n\n` : "";
  const normalize = (value: string) => value.replace(/\r\n?/gu, "\n");
  const normalized = normalize(prefix);
  const header = normalized.length + suffix.length < budget ? normalized : "";
  const content = normalize(text).slice(0, Math.max(0, budget - header.length - suffix.length)).replace(/[\uD800-\uDBFF]$/u, "");
  if (!content.trim() || header.length + content.length + suffix.length > budget) throw Error("QISHUI_STYLE_TOO_LONG");
  return header + content + suffix;
}

const releaseWorkInfoFailure = (page: Page) => page.getByText("作品信息获取失败", { exact: true })
  .and(page.locator("span")).filter({ visible: true });

async function checkReleaseWorkInfo(page: Page, guard: Guard) {
  if (!await releaseWorkInfoFailure(page).count()) return;
  guard();
  throw Error(qishuiReleaseWorkInfoFailed);
}

async function dismissReleaseNotice(page: Page, guard: Guard) {
  if (!completePublishRoute(page)) return;
  await checkReleaseWorkInfo(page, guard);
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
    const count = await locator.count();
    if (count > 1) throw Error(code);
    if (count === 0) return;
    try {
      await clickBrowserControl(page, locator, { timeout: 800, guard, trial: true, code });
      return true;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== code) throw error;
    }
  }, readyTimeout, code);
}

async function setSwitch(control: Locator, checked: boolean, guard: Guard, code: string,
  activate = () => click(control, guard, code)) {
  const readChecked = async () => {
    const count = await control.count();
    if (count > 1) throw Error(code);
    if (count === 1 && await control.isEnabled({ timeout: readyTimeout }))
      return control.isChecked({ timeout: readyTimeout });
  };
  if (await waitFor(guard, readChecked, readyTimeout, code) === checked) return;
  await activate();
  await waitFor(guard, async () => await readChecked() === checked ? true : undefined, readyTimeout, code);
}

async function selectQishuiModel(page: Page, model: NonNullable<QishuiStudioInput["model"]>, guard: Guard) {
  const unavailable = "QISHUI_STUDIO_MODEL_UNAVAILABLE";
  const select = page.getByTestId("model-select").filter({ visible: true });
  await ready(select, guard, unavailable);
  const selectedText = select.locator(".semi-select-selection-text");
  const hasSelection = async () => {
    if (await select.count() !== 1) return;
    if (await select.getAttribute("aria-expanded") === "true") return;
    const label = await selectedText.count() === 1 ? selectedText : select;
    return (await label.innerText()).trim() === model ? true : undefined;
  };
  if (await hasSelection()) return hasSelection;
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
  return hasSelection;
}

export async function prepareQishuiCreation(page: Page, input: QishuiStudioInput, settings: QishuiStudioSettings, check: Guard) {
  await waitForQishuiLoginRecovery(page, check, "QISHUI_STUDIO_LOGIN_REQUIRED");
  const guard = () => {
    check();
    if (!studioRoute(page)) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
  };
  let verifyForm: () => Promise<void>;
  try {
    verifyForm = await configureQishuiCreation(page, input, settings, guard);
  } catch (error) {
    guard();
    // The official page can replace the initial document before its controls finish loading.
    if (!(error instanceof Error) || !/execution context was destroyed|cannot find context with specified id|frame was detached/iu.test(error.message))
      throw error;
    verifyForm = await configureQishuiCreation(page, input, settings, guard);
  }
  return Object.assign(guard, { verifyForm });
}

async function configureQishuiCreation(page: Page, input: QishuiStudioInput, settings: QishuiStudioSettings, guard: Guard) {
  const classic = page.getByRole("button", { name: "经典创作模式", exact: true }).filter({ visible: true });
  let openedClassic = false;
  const readinessTimeout = "QISHUI_STUDIO_CREATION_READY_TIMEOUT";
  try {
    await waitFor(guard, async () => {
      await waitForQishuiLoginRecovery(page, guard, "QISHUI_STUDIO_LOGIN_REQUIRED");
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
  await stableCreationRead(guard, modeReady, modeUnavailable);
  const pure = settings.songType === "instrumental";
  const pureToggle = page.getByTestId("pure-music-switch-toggle").filter({ visible: true });
  const pureKnob = pureToggle.locator('.semi-switch-knob, :scope > div[aria-hidden="true"]').filter({ visible: true });
  const track = page.locator(".semi-switch").filter({ visible: true });
  const pureTrack = pureToggle.and(track).or(pureToggle.locator(track));
  const switchRole = page.getByRole("switch", { includeHidden: true });
  const pureState = pureToggle.and(switchRole).or(pureToggle.locator(switchRole));
  const pureMusicUnavailable = "QISHUI_STUDIO_PURE_MUSIC_UNVERIFIED";
  const pureMatches = async () => await pureState.count() === 1 && await pureState.isChecked({ timeout: 2_000 }) === pure;
  const controls = [{ code: modeUnavailable, matches: modeReady }];
  const fields: CreationField[] = [];
  const activatePureMusic = async () => {
    const pointerUnavailable = "QISHUI_PURE_MUSIC_POINTER_UNAVAILABLE";
    const targets = [
      ["pure-music-knob", pureKnob],
      ["pure-music-track", pureTrack],
      ["pure-music-switch", pureState.filter({ visible: true })],
    ] as const;
    await waitFor(guard, async () => {
      if (await pureToggle.count() !== 1 || await pureState.count() !== 1 || !await pureState.isEnabled()) return;
      for (const [target, locator] of targets) {
        if (await pureMatches()) return true;
        if (await locator.count() !== 1) continue;
        try {
          // A decorative knob may not receive pointer events. Try only parts of the same switch.
          await clickBrowserControl(page, locator, { timeout: 1_500, guard, code: pointerUnavailable });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== pointerUnavailable) throw error;
          continue;
        }
        await recordBrowserStep("click", "ok", "pure-music-switch", { target });
        return true;
      }
    }, readyTimeout, pureMusicUnavailable);
  };
  const setPureMusic = async () => {
    await ready(pureToggle, guard, pureMusicUnavailable);
    await setSwitch(pureState, pure, guard, pureMusicUnavailable, activatePureMusic);
    await stableCreationRead(guard, pureMatches, pureMusicUnavailable);
  };

  // Configure the switch before filling the editor, which may be remounted by mode changes.
  if (simple) {
    await setPureMusic();
    controls.push({ code: pureMusicUnavailable, matches: pureMatches });
  }

  if (input.model) {
    const selectedModel = await selectQishuiModel(page, input.model, guard);
    const matches = async () => !!await selectedModel();
    await stableCreationRead(guard, matches, "QISHUI_STUDIO_MODEL_UNAVAILABLE");
    controls.push({ code: "QISHUI_STUDIO_MODEL_UNAVAILABLE", matches });
    if (simple && !await pureMatches()) await setPureMusic();
  }

  if (simple) {
    const code = "QISHUI_STUDIO_INSPIRATION_UNVERIFIED";
    await ready(inspiration, guard, code);
    fields.push({ locator: inspiration, text: await creationPrompt(inspiration, input, input.inspiration, 500), code });
  } else {
    const explicitInstrumental = await pureToggle.isVisible();
    if (explicitInstrumental) {
      await setPureMusic();
      controls.push({ code: pureMusicUnavailable, matches: pureMatches });
    }
    const lyrics = page.getByTestId("lyric-editor").locator('[contenteditable="true"]').filter({ visible: true });
    const lyricCode = "QISHUI_STUDIO_LYRICS_UNVERIFIED";
    if (!pure) {
      fields.push({ locator: lyrics, text: input.lyrics.replace(/\r\n?/gu, "\n"), code: lyricCode, lyrics: true });
    } else {
      fields.push({ locator: lyrics, text: "", code: lyricCode, lyrics: true, optional: true });
    }
    const styleCode = "QISHUI_STUDIO_STYLE_UNVERIFIED";
    await ready(style, guard, styleCode);
    const suffix = pure && !explicitInstrumental ? qishuiInstrumentalStyleSuffix : "";
    fields.push({ locator: style, text: await creationPrompt(style, input, input.style, qishuiPromptLimit, suffix), code: styleCode });
    if (!pure) {
      const gender = page.locator('[class*="genderSection-"]')
        .filter({ has: page.getByText("人声性别", { exact: true }) });
      const voice = gender.locator('[class*="genderOption-"], [role="radio"]')
        .filter({ hasText: settings.voice === "male" ? /^男声$/u : /^女声$/u, visible: true });
      const code = "QISHUI_STUDIO_VOICE_UNVERIFIED";
      await ready(voice, guard, code);
      const selected = async () => await voice.count() === 1 && await voice.evaluate(node => node.getAttribute("aria-checked") === "true" ||
        (node.getAttribute("class") ?? "").split(/\s+/u).some(name => /^(?:genderOption)?(?:selected|active|checked)(?:[-_]|$)/iu.test(name)));
      if (!await selected()) await click(voice, guard, code);
      await stableCreationRead(guard, selected, code);
      controls.push({ code, matches: selected });
    }
  }
  for (const field of fields) await fillCreationField(field, guard);
  const verificationCode = "QISHUI_STUDIO_CREATION_FORM_UNVERIFIED";
  const verifyForm = async () => {
    let blockingCode = verificationCode;
    const restored = new Set<CreationField>();
    try {
      await stableCreationRead(guard, async () => {
        for (const control of controls) {
          if (await control.matches()) continue;
          blockingCode = control.code;
          return false;
        }
        for (const field of fields) {
          if (await creationFieldMatches(field)) continue;
          blockingCode = field.code;
          if (!restored.has(field)) {
            restored.add(field);
            await fillCreationField(field, guard);
          }
          return false;
        }
        return true;
      }, verificationCode);
    } catch (error) {
      if (error instanceof Error && error.message === verificationCode) throw Error(blockingCode, { cause: error });
      throw error;
    }
  };
  await verifyForm();
  return verifyForm;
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

async function dismissGenerationFailureNotices(page: Page, guard: Guard) {
  const notices = qishuiGenerationFailureNotices(page);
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

export async function restoreQishuiClassicPair(page: Page, source: { candidateId: string; title: string; alternateTitle: string },
  guard: Guard, timeout = readyTimeout) {
  const group = batchId(source.candidateId);
  const issue = "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED";
  if (!group || !source.title.trim() || !source.alternateTitle.trim()) throw Error(issue);
  await waitForQishuiLoginRecovery(page, guard, "QISHUI_STUDIO_LOGIN_REQUIRED");
  // Old classic checkpoints contain A's material ID and both original library titles.
  // Never fall back to the newest rows, plan names, or the Generate action.
  return waitFor(guard, async () => {
    if (!studioRoute(page)) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
    const rows = (await readCards(page)).filter(row => row.visible && batchId(row.id) === group);
    if (rows.length > 2) throw Error(issue);
    if (rows.length !== 2 || rows.some(row => !row.ready || !(row.duration > 0) || !row.title || row.title === "未命名歌曲")) return;
    const first = rows.find(row => row.id === source.candidateId);
    const second = rows.find(row => row.id !== source.candidateId);
    if (!first || !second || !sameQishuiAiSongTitle(first.title, source.title) ||
        !sameQishuiAiSongTitle(second.title, source.alternateTitle)) throw Error(issue);
    return [first, second];
  }, timeout, issue);
}

export async function generateQishuiCandidate(page: Page, guard: CreationGuard, dispatched: () => void | Promise<void>, allCandidates = false,
  markDispatched: () => void = () => {}, onQueueWait: (waiting: boolean) => void | Promise<void> = () => {},
  inLibraryOrder = false, onPairBound: () => void = () => {},
  options: { refreshAfterTimeout?: () => Promise<void>; timeoutMs?: number } = {}) {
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
    if (!finalCheck.points.some(hit => hit.x === point.x && hit.y === point.y) || finalCheck.visualState !== check.visualState ||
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
    await guard.verifyForm?.();
    await dispatched();
    if (await queueBusy()) return false;
    const dispatchCheck = await findGenerateButtonPoints(submit, point);
    if (!dispatchCheck.points.some(hit => hit.x === point.x && hit.y === point.y) || dispatchCheck.visualState !== finalCheck.visualState ||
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
    await clickAt(submit, point, guard, "generate-song", "generate-song-button");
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
  let pairBound = false;
  let generationStartConfirmed = false;
  let candidateIdentityMissingSince: number | undefined;
  let rechecking = false;
  const readPair = async () => {
    await checkDailyLimit();
    // The site reports rejected prompts in a transient toast. Detect it during
    // candidate polling so a definitive rejection does not sit for 15 minutes
    // and get mislabeled as an unknown timeout.
    if (await qishuiGenerationFailureNotices(page).count()) {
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
      if (rechecking || progressVisible || !generationStartConfirmed) return;
      candidateIdentityMissingSince ??= Date.now();
      if (Date.now() - candidateIdentityMissingSince >= candidateIdentityTimeoutMs)
        throw Error("QISHUI_GENERATION_CANDIDATES_UNCONFIRMED");
    };
    // A generation starts with exactly two fresh in-progress cards. Capture
    // those identities while they are pending, then wait for both same cards
    // to become playable. This excludes completed history that lazy-loads into
    // the library after the click and avoids matching by generated titles.
    if (!pairBound && !rechecking) {
      for (const row of rows) {
        if (!baselineCardIds.has(row.id) && pendingCard(row) && !pendingCandidateIds.includes(row.id))
          pendingCandidateIds.push(row.id);
      }
      const group = batchId(pendingCandidateIds[0] ?? "");
      const otherGroup = batchId(pendingCandidateIds[1] ?? "");
      const sequence = group ? batchSequence(group) : undefined;
      if (group && otherGroup && group !== otherGroup) throw Error("QISHUI_GENERATION_AMBIGUOUS");
      if (pendingCandidateIds.length === 2 && group && group === otherGroup && !baseline.has(group) &&
          (newestBaselineSequence === undefined || sequence !== undefined && sequence > newestBaselineSequence)) {
        pairBound = true;
        await recordBrowserStep("wait", "ok", "classic-generation-pair-bound", { target: "two-pending-candidates" });
        onPairBound();
      }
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
      return inLibraryOrder ? rows.filter(row => ids.includes(row.id)) : candidates;
    }
    // The first list refresh can reveal older batches lazily. Exclude unseen
    // historical prefixes, then follow the newest remaining generation batch.
    // Candidate titles are platform output and are not expected to equal plan
    // title hints, so they must never be used as a submission identity check.
    const observedGroup = batchId(pendingCandidateIds[0] ?? "");
    if (rechecking && !observedGroup) return;
    const newBatches = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = batchId(row.id);
      if (!group || baseline.has(group)) continue;
      if (rechecking && group !== observedGroup) continue;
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
    return candidates;
  };
  const pair = await waitFor(guard, readPair, options.timeoutMs ?? 15 * 60_000, "QISHUI_GENERATION_TIMEOUT").catch(async error => {
    if (!(error instanceof Error) || error.message !== "QISHUI_GENERATION_TIMEOUT" || !options.refreshAfterTimeout) throw error;
    await options.refreshAfterTimeout();
    rechecking = true;
    // The original candidate identities still apply after refreshing. Do not bind a newly observed batch here.
    return waitFor(guard, readPair, 10_000, qishuiGenerationRetryableTimeout);
  });
  return allCandidates ? pair : pair[randomInt(pair.length)];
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
      const timedOut = error instanceof Error && error.message === "QISHUI_AI_SPLIT_TIMEOUT";
      if (!timedOut && !canRecoverQishuiSplitBeforeSubmit(error)) throw error;
      if (retry === 3) {
        if (timedOut) throw Error("QISHUI_CLASSIC_SPLIT_TIMEOUT", { cause: error });
        throw error;
      }
      reportStep?.(`editor-split-refresh-${retry + 1}`);
      await restoreEditor();
    }
  }
}

async function selectQishuiClassicEditorCandidate(page: Page, candidate: { id: string; title: string }, guard: Guard) {
  const code = "QISHUI_EXPORT_CANDIDATE_TIMEOUT";
  const row = page.locator('[data-library-material-id="' + candidate.id + '"]').filter({ visible: true });
  const point = await waitFor(guard, async () => {
    if (await row.count() !== 1) return;
    return findCandidatePoint(row, candidate.title);
  }, qishuiCandidateEditorLoadTimeout, code);
  await clickAt(row, point, guard, code, "candidate-card");
  await waitFor(guard, async () => await candidateDetails(page, candidate.title).count() === 1 ? true : undefined,
    qishuiCandidateEditorLoadTimeout, code);
}

// The editor replaces the double-click target with a read-only name overlay after Enter.
// The ellipsis in that overlay can hide the part that distinguishes two variants.
const classicTitleOverlay = '[class*="trackNameDisabledOverlay"]';
const classicTitleSelector = '[title="双击重命名"]:not(:has(' + classicTitleOverlay + ')), ' + classicTitleOverlay;
const classicTitleEditor = (header: Locator) => header.locator(
  'input:enabled:not([readonly]):is(:not([type]), [type="text"])').filter({ visible: true });

async function classicTrackNames(controls: Locator) {
  return controls.evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent?.trim() ?? "",
    tooltip: node.getAttribute("title") ?? "",
    overlay: node.classList && Array.from(node.classList).some(token => token.includes("trackNameDisabledOverlay")),
    stored: node.closest('[class*="trackNameInputWrapper"]')?.querySelector<HTMLInputElement>(
      'input:disabled, input[readonly]')?.value,
  })));
}

type ClassicTrackName = Awaited<ReturnType<typeof classicTrackNames>>[number];

function fullTrackTitle(name: ClassicTrackName) {
  if (!name.overlay || !/(?:…|\.{3})$/u.test(name.text)) return name.text;
  const prefix = name.text.replace(/(?:…|\.{3})$/u, "").trimEnd();
  if (!prefix) return;
  return [name.stored, name.tooltip].find(value => value?.startsWith(prefix) && value !== name.text);
}

async function classicSourceRename(page: Page, candidateTitle: string, outputTitle: string) {
  const controls = page.getByTestId("track-header").locator(classicTitleSelector).filter({ visible: true });
  const matches = (await classicTrackNames(controls)).flatMap((entry, index) => {
    const name = fullTrackTitle(entry);
    return name && (sameQishuiAiSongTitle(name, candidateTitle) || sameQishuiAiSongTitle(name, outputTitle)) ? [index] : [];
  });
  if (matches.length === 1) return controls.nth(matches[0]!);
}

export async function renameQishuiClassicSource(page: Page, candidateTitle: string, title: string, guard: Guard,
  timeout = readyTimeout) {
  const unverified = "QISHUI_EXPORT_RENAME_UNVERIFIED";
  guard();
  const rename = await classicSourceRename(page, candidateTitle, title);
  if (!rename || await rename.count() !== 1) throw Error(unverified);
  const trackId = await rename.evaluate(node => {
    const id = node.closest("[data-track-id]")?.getAttribute("data-track-id");
    return id ? CSS.escape(id) : undefined;
  });
  const headers = page.getByTestId("track-header").filter({ visible: true });
  const header = trackId ? headers.and(page.locator(`[data-track-id=${trackId}], [data-track-id=${trackId}] *`)) : headers;
  const edit = classicTitleEditor(header);
  const names = header.locator(classicTitleSelector).filter({ visible: true });
  if (await header.count() !== 1 || await names.count() !== 1 || await edit.count()) throw Error(unverified);
  const [initial, ...extra] = await classicTrackNames(names);
  if (!initial || extra.length) throw Error(unverified);
  const original = fullTrackTitle(initial);
  if (sameQishuiAiSongTitle(original, title)) return;
  if (!sameQishuiAiSongTitle(original, candidateTitle)) throw Error(unverified);
  guard();
  await names.dblclick({ timeout });
  await waitFor(guard, async () => await edit.count() === 1 ? true : undefined, timeout, "QISHUI_EXPORT_RENAME_UNAVAILABLE");
  await edit.fill(title, { timeout });
  if (!sameQishuiAiSongTitle(await edit.inputValue({ timeout }), title)) throw Error(unverified);
  guard();
  await edit.press("Enter", { timeout });
  const started = Date.now();
  let blurred = false;
  await waitFor(guard, async () => {
    if (await header.count() !== 1) return;
    if (await edit.count()) {
      // Some builds commit on blur. Never treat our own editable value as a receipt.
      if (!blurred && Date.now() - started >= 700 && await edit.count() === 1 &&
          sameQishuiAiSongTitle(await edit.inputValue({ timeout }), title)) {
        blurred = true;
        await edit.blur({ timeout });
      }
      return;
    }
    const [name, ...others] = await classicTrackNames(names);
    if (!name || others.length) return;
    const exact = (value: string | undefined) => sameQishuiAiSongTitle(value, title);
    const full = fullTrackTitle(name);
    if (full) return exact(full) ? true : undefined;
    const prefix = name.text.replace(/(?:…|\.{3})$/u, "").trimEnd();
    if (!prefix || !title.startsWith(prefix)) return;
    // Reopen only the same, uniquely identified track. Read the full saved value without filling or submitting again.
    if (Date.now() - started < 800) return;
    guard();
    await names.dblclick({ timeout });
    await waitFor(guard, async () => await edit.count() === 1 ? true : undefined, timeout, unverified);
    const saved = await edit.inputValue({ timeout });
    guard();
    await edit.press("Escape", { timeout });
    if (!exact(saved)) throw Error(unverified);
    await waitFor(guard, async () => await edit.count() === 0 && await names.count() === 1 ? true : undefined,
      timeout, unverified);
    const [settled, ...duplicates] = await classicTrackNames(names);
    if (!settled || duplicates.length) throw Error(unverified);
    const confirmed = fullTrackTitle(settled);
    if (confirmed ? !exact(confirmed) : settled.text !== name.text) throw Error(unverified);
    return true;
  }, timeout, unverified);
}

type ClassicEditorWaits = { entryTimeout?: number; trackTimeout?: number; emptyGraceMs?: number };
const editorProjectLimitText = /(?:工程(?:文件)?|项目)\s*(?:的)?\s*(?:数量|总数)?\s*(?:过多|太多|已满|达到上限|已达(?:到)?上限|(?:已)?超过上限)/u;

export async function openQishuiClassicCandidateEditor(page: Page, candidate: { id: string; title: string },
  guard: Guard, waits?: ClassicEditorWaits) {
  if (!batchId(candidate.id)) throw Error("QISHUI_EXPORT_CANDIDATE_TIMEOUT");
  await selectQishuiClassicEditorCandidate(page, candidate, guard);
  await confirmClassicCandidateEditor(page, candidate.title, candidate.title, guard, waits);
}

async function confirmClassicCandidateEditor(page: Page, candidateTitle: string, outputTitle: string, guard: Guard, {
  entryTimeout = qishuiCandidateEditorLoadTimeout, trackTimeout = qishuiCandidateEditorLoadTimeout, emptyGraceMs = 12_000,
}: ClassicEditorWaits = {}) {
  const details = candidateDetails(page, candidateTitle);
  const editor = qishuiSongDetailEditor(details);
  const entryUnavailable = "QISHUI_EXPORT_EDITOR_ENTRY_TIMEOUT";
  const trackUnavailable = "QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT";
  const sliders = qishuiEditorTrackVolumes(page);
  const tracks = page.locator('[data-tracks-container], #tracks-direct-container').filter({ visible: true });
  const surface = tracks.or(page.locator('[data-testid="track-header"], [data-audio-control-bar-button-type="export"]')
    .filter({ visible: true })).or(qishuiEmptyEditorHint(page));
  const previousProject = qishuiProjectIdFromUrl(page.url());
  const trackIds = (volumes: Locator) => volumes.evaluateAll(nodes => nodes.map(node =>
    node.closest("[data-track-id]")?.getAttribute("data-track-id") ?? null));
  const previousIds = await trackIds(sliders);
  const previous = (await sliders.first().elementHandles())[0];
  const previousSurface = await surface.elementHandles();
  const projectLimitNotices = page.locator('[role="alert"], [role="alertdialog"], [role="dialog"], .semi-toast, .semi-notification-notice')
    .filter({ hasText: editorProjectLimitText, visible: true });
  const previousNotices = await projectLimitNotices.elementHandles();
  let editorState = "editor-tracks-missing";
  try {
    await retryQishuiDetailAction(guard, "editor-button", [entryUnavailable], attempt =>
      clickQishuiSongDetailAction(page, editor, guard, attempt ? qishuiDetailRetryDelayMs : readyTimeout,
        entryUnavailable, "editor-button", {
          verifiedPointer: true, dismissSurvey: () => dismissBlockingRecommendationSurvey(page, editor),
        }));
    await confirmQishuiEditorSwitch(page, guard, async () => {
      const count = await sliders.count();
      editorState = count ? "editor-source-title-unverified" : "editor-tracks-missing";
      if (count !== 1 && count !== 3) return false;
      const rename = await classicSourceRename(page, candidateTitle, outputTitle);
      if (!rename || await rename.count() !== 1) return false;
      const header = rename.locator('xpath=ancestor::*[@data-testid="track-header"][1]');
      const scopedVolume = sliders.and(header.locator("*"));
      const volume = count === 1 && !await scopedVolume.count() ? sliders : scopedVolume;
      const [sourceId] = await trackIds(volume);
      editorState = "editor-source-unchanged";
      if (sourceId ? previousIds.includes(sourceId) :
        await sliders.evaluateAll((nodes, prior) => nodes.some(node => node === prior), previous)) return false;
      editorState = "editor-source-waveform-unverified";
      return Boolean(await findQishuiSourceWaveform(page, volume));
    }, trackTimeout, trackUnavailable, emptyGraceMs, {
      timeout: entryTimeout,
      projectLimitReached: () => projectLimitNotices.evaluateAll((nodes, prior) => nodes.some(node => !prior.includes(node)), previousNotices),
      opened: async () => {
        const project = qishuiProjectIdFromUrl(page.url());
        return Boolean(project && project !== previousProject) ||
          await surface.evaluateAll((nodes, original) => nodes.some(node => !original.includes(node)), previousSurface);
      },
    });
    await recordBrowserStep("wait", "ok", "editor-source-ready", { target: "editor-original-track" });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "QISHUI_EDITOR_OPEN_UNCONFIRMED")
        await recordBrowserStep("wait", "error", "editor-entry-state", { target: "editor-open-not-observed", code: error.message });
      if (error.message === "QISHUI_EDITOR_PROJECT_LIMIT")
        await recordBrowserStep("wait", "error", "editor-entry-state", { target: "editor-project-limit-notice", code: error.message });
      if (error.message === trackUnavailable || error.message === "QISHUI_EDITOR_SOURCE_EMPTY")
        await recordBrowserStep("wait", "error", "editor-source-state", { target: editorState, code: error.message });
    }
    throw error;
  } finally {
    await previous?.dispose();
    await Promise.all([...previousSurface, ...previousNotices].map(node => node.dispose()));
  }
}
export async function exportQishuiCandidate(page: Page, candidate: { id: string; title: string }, title: string,
  input: QishuiStudioInput, guard: Guard, reportStep?: (step: string) => void | Promise<void>, transferGuard?: Guard):
  Promise<{ file: string; lyrics: string; projectUrl?: never } | { projectUrl: string; file?: never }> {
  await selectQishuiClassicEditorCandidate(page, candidate, guard);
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
  const returnToCandidate = async () => {
    await traceBrowserOperation("wait", "editor-restore-candidate", "original-classic-song-card", readyTimeout,
      () => navigatePlatformPage(page, qishuiCreateUrl, readyTimeout,
        { platform: "ACCOUNT", origin: qishuiOrigin, guard, waitUntil: "domcontentloaded" }));
    await selectQishuiClassicEditorCandidate(page, candidate, guard);
  };
  const renameSource = () => renameQishuiClassicSource(page, candidate.title, title, guard);
  const loadEditor = () => retryQishuiDetailAction(guard, "restore-original-classic-editor",
    ["QISHUI_EDITOR_OPEN_UNCONFIRMED", "QISHUI_EDITOR_SOURCE_EMPTY", "QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT"], async retry => {
      if (retry) {
        reportStep?.(`editor-reopening-${retry}`);
        await returnToCandidate();
      }
      await confirmClassicCandidateEditor(page, candidate.title, title, guard, { emptyGraceMs: 12_000 + retry * 8_000 });
    });

  await loadEditor();
  await renameSource();
  await splitQishuiClassicTwoTracks(guard,
    () => traceBrowserOperation("wait", "editor-splitting-tracks", "two-track-separation", 10 * 60_000 + 2_000,
      () => splitQishuiAiSongTwoTracks(page, guard)), async () => {
        await returnToCandidate();
        await loadEditor();
        await renameSource();
      }, reportStep);
  const exportButton = await waitForQishuiEditorPublishButton(page, guard, "QISHUI_EXPORT_BUTTON_UNAVAILABLE");
  guard();
  reportStep?.("export-opening-dialog");
  await traceBrowserOperation("click", "export-opening-dialog", "export-button", readyTimeout,
    () => exportButton.click({ timeout: readyTimeout }));
  // The editor's modal class and aria-labelledby change between site builds.
  // Identify the only visible modal by its export controls instead.
  const exportDialog = await findQishuiExportDialog(page, guard);
  reportStep?.("export-filling-settings");
  await configureQishuiExportDialog(exportDialog, { title, exportMode: input.exportMode,
    masteringStyle: input.masteringStyle }, "classic", guard);
  await ensureQishuiSplitAudioReady(page, guard);
  const { dialog, confirmExport } = exportDialog;
  reportStep?.("export-confirming");
  const beforeExport = await qishuiEditorReplyIds(page);
  const progress = qishuiEditorExportProgress(page);
  const result = qishuiEditorExportResult(page);
  const failure = qishuiEditorExportFailureDialog(page);
  const projectId = await currentQishuiExportProject(page);
  const submittedAt = await clickQishuiExportWithReceipt(page, dialog, confirmExport, guard,
    async () => await progress.count() > 0 || await result.count() > 0 || await failure.count() > 0 ||
      await hasNewQishuiExportFailure(page, beforeExport));
  reportStep?.("export-waiting-result");
  await waitForQishuiEditorExportReady(page, title, guard,
    { submittedAt, beforeExport, recovery: { projectId, mode: "classic",
        settings: { title, exportMode: input.exportMode, masteringStyle: input.masteringStyle } },
      onRetry: count => reportStep?.(`export-retrying-${count}`),
      onProgress: () => reportStep?.("export-in-progress") });
  if (input.publication.platform === "qishui") {
    reportStep?.("export-reading-project-link");
    return { projectUrl: await readQishuiEditorProjectUrl(page, guard) };
  }
  reportStep?.("export-downloading");
  const file = await saveQishuiEditorExportDownload(page, title, guard, {
    click: (button, timeout, arm) => clickExportDownload(button, guard, timeout, arm),
    onRetry: count => reportStep?.(`export-download-retrying-${count}`),
    transferGuard,
  });
  return { file, lyrics };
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
    return [...button.getClientRects()].flatMap(({ left, top, width, height }) =>
      [.5, .25, .75].map(ratio => ({ x: left + width * ratio, y: top + height / 2 }))).find(hitsButton);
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

function waitForReleaseButton(page: Page, button: Locator, guard: Guard, code: string, timeout = readyTimeout,
  afterHover?: () => Promise<void>) {
  return waitFor(guard, async () => {
    await dismissBookmarkReminder(page, guard);
    await dismissReleaseNotice(page, guard);
    if (await button.count() > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
    await dismissBlockingRecommendationSurvey(page, button);
    const point = await releaseButtonPoint(button);
    if (!point) return;
    await hoverAt(button, point, guard, code);
    await afterHover?.();
    return releaseButtonPoint(button, point);
  }, timeout, code);
}

async function scrollToReleaseInfo(page: Page, guard: Guard) {
  const heading = releaseSettingsScope(page).getByText("发行信息", { exact: true }).filter({ visible: true });
  const count = await heading.count();
  if (count > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
  if (count === 0) return false;
  guard();
  // The form below the heading can be mounted by an intersection observer
  // inside the release panel's own scroller.
  return heading.evaluateAll(nodes => {
    if (nodes.length !== 1) return false;
    nodes[0].scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    return true;
  });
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
      if (await scrollToReleaseInfo(page, guard)) return;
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
  const name = qishuiFullSongReleaseName;
  return details.getByRole("button", { name }).or(details.getByRole("link", { name })).filter({ visible: true });
}

export async function openQishuiCandidateRelease(page: Page, candidate: { id: string; title: string },
  guard: Guard, check: Guard, trackPage: (page: Page) => void, beforeClick?: () => Promise<void>) {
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
  return openQishuiReleaseFromButton(page, release, candidate.title, guard, check, trackPage, undefined, { beforeClick });
}

export async function openQishuiReleaseFromButton(page: Page, release: Locator, title: string,
  guard: Guard, check: Guard, trackPage: (page: Page) => void, expectedUrl?: string,
  { verifyAiDetail, beforeClick, entryTimeout }: {
    verifyAiDetail?: () => Promise<void>; beforeClick?: () => Promise<void>; entryTimeout?: number;
  } = {}) {
  const expected = expectedUrl ? new URL(QishuiAiPublishUrlSchema.parse(expectedUrl)) : undefined;
  const issuedId = expected?.searchParams.get("issuedId");
  const unavailable = expected ? "QISHUI_AI_RELEASE_LINK_BLOCKED" : "QISHUI_RELEASE_ENTRY_UNAVAILABLE";
  let releasePoint: PointerPoint | undefined;
  if (expected) {
    try {
      releasePoint = await waitForReleaseButton(page, release, guard, unavailable, 5_000);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== unavailable) throw error;
      guard();
    }
  }
  const popups = new Set<Page>();
  const collectPopup = (popup: Page) => { popups.add(popup); };
  page.on("popup", collectPopup);
  try {
    guard();
    if (!expected) {
      const verifyTarget = verifyAiDetail ?? (async () => {
        const aiActions = page.getByTestId("agent-song-workspace-footer").locator("button, a");
        if (!await release.and(aiActions).count()) return;
        const detailTitle = page.getByTestId("agent-song-workspace-body").filter({ visible: true })
          .locator('[class*="songTitle-"]').filter({ visible: true });
        if (await detailTitle.count() !== 1 || !sameQishuiAiSongTitle(await detailTitle.innerText(), title))
          throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
      });
      let releaseCheckpointSaved = false;
      try {
        await retryQishuiDetailAction(guard, "release-song-button", [unavailable, "QISHUI_RELEASE_ENTRY_LOADING_TIMEOUT"],
          async retry => {
            const isReady = await waitForQishuiReleaseAction(release, guard, "full-song-release-ready",
              retry ? qishuiDetailRetryDelayMs : entryTimeout);
            await verifyTarget();
            await clickQishuiSongDetailAction(page, release, guard, retry ? qishuiDetailRetryDelayMs : entryTimeout ?? readyTimeout,
              unavailable, "release-song-button", {
                isReady,
                dismissSurvey: () => dismissBlockingRecommendationSurvey(page, release),
                verifyTarget,
                beforeReleaseClick: async () => {
                  if (releaseCheckpointSaved) return;
                  await beforeClick?.();
                  releaseCheckpointSaved = true;
                },
              });
          });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "QISHUI_RELEASE_CLICK_UNCONFIRMED") throw error;
        check();
      }
    } else if (releasePoint) {
      try {
        await clickAt(release, releasePoint, check, unavailable, "ai-release-link");
      } catch (error) {
        if (popups.size || !(error instanceof Error) || error.message !== unavailable) throw error;
        guard();
        releasePoint = undefined;
      }
    }
    if (!releasePoint && expected) {
      // The verified markdown link can be covered by the editor's floating panel.
      await traceBrowserOperation("wait", "release-open-verified-ai-link", "ai-release-link", releasePageTimeout,
        async () => {
          guard();
          const target = await openRelatedBrowserWindow(page);
          markQishuiStudioPage(target);
          try {
            await navigatePlatformPage(target, expected.href, releasePageTimeout,
              { platform: "ACCOUNT", origin: qishuiOrigin, guard });
            popups.add(target);
          } catch (error) {
            await target.close().catch(() => undefined);
            throw error;
          }
        });
    }
    const targetPage = await waitFor(check, async () => {
      const targets: Page[] = [];
      for (const target of [page, ...popups]) {
        if (!completePublishRoute(target)) continue;
        const current = new URL(target.url());
        const matches = !expected || (issuedId
          ? current.pathname.replace(/\/$/u, "") === expected.pathname.replace(/\/$/u, "") &&
            current.searchParams.get("issuedId") === issuedId
          : current.href === expected.href);
        if (!matches) continue;
        await checkReleaseWorkInfo(target, () => {
          check();
          trackPage(target);
        });
        if (await releaseHasTitle(target, title)) targets.push(target);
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

async function assertPrefilledSongValid(page: Page, songType: QishuiStudioSettings["songType"], allowMaterialRepair = false) {
  if (!astraReleaseRoute(page) ||
    !await page.locator('[data-step-nav] button[data-nav-step="songs"][data-status="error"]').count()) return;
  // The site marks the upload step as invalid even when the audio alert is empty
  // and its prefilled fields are in a collapsed section.
  const audioAlert = page.locator(
    '[data-step-panel="songs"] [data-song] [data-field^="songs."][data-field$=".audios"] [role="alert"]',
  );
  if (await audioAlert.count()) throw Error("QISHUI_RELEASE_PREFILLED_AUDIO_INVALID");
  if (allowMaterialRepair && await releaseMaterialIssue(page, await releaseSkipsLyrics(page, songType))) return;
  throw Error("QISHUI_RELEASE_PREFILLED_SONG_INVALID");
}

const missingReleaseLyrics = "您上传的音频非纯音乐，请填写歌词";
const releaseLyricsAlert = (page: Page) => page.getByText(missingReleaseLyrics, { exact: true }).filter({ visible: true });
const coverField = (page: Page) => page.locator('[data-field="album.cover"]').filter({ visible: true });
const songLyricsInput = (page: Page) => page.locator('[data-field^="songs."][data-field$=".lyricText"] textarea');
const releaseLyricsField = (page: Page) => songLyricsInput(page)
  .or(page.locator('xpath=//div[text()="歌词"]/..//textarea')).filter({ visible: true });
const missingCoverAlert = (page: Page) => coverField(page).getByText("请上传专辑封面", { exact: true }).filter({ visible: true });

async function releaseSkipsLyrics(page: Page, songType: QishuiStudioSettings["songType"]) {
  if (songType === "instrumental") return true;
  // The release form may be collapsed, but its placeholder still describes the detected audio type.
  const input = songLyricsInput(page);
  return input.evaluateAll(fields => fields.length === 1 &&
    /音频识别为纯音乐[，,]\s*可不(?:上传|填写)歌词/u.test(fields[0].getAttribute("placeholder") ?? ""));
}

type ReleaseMaterialIssue = "lyrics-and-cover" | "lyrics" | "cover";
async function releaseMaterialIssue(page: Page, skipLyrics: boolean): Promise<ReleaseMaterialIssue | undefined> {
  const inline = await inlinePublishButton(page).count() === 1;
  const missingLyrics = !skipLyrics && (await releaseLyricsAlert(page).count() === 1 || inline && await releaseLyricsField(page).evaluateAll(fields => {
    if (fields.length !== 1) return false;
    const field = fields[0] as HTMLTextAreaElement;
    const required = field.required || field.getAttribute("aria-required") === "true" || field.closest("[data-field]")
      ?.querySelector('[class*="fieldLabel"]')?.textContent?.replace(/\s+/gu, "") === "歌词*";
    return Boolean(required && !field.disabled && !field.readOnly && !field.value.trim());
  }));
  const cover = coverField(page);
  const missingCover = await missingCoverAlert(page).count() === 1 || inline &&
    await cover.locator('[data-cover-upload-box]').getByRole("img", { name: "image", exact: true }).filter({ visible: true }).count() === 1 ||
    !inline && missingLyrics && await smartCoverEntry(page).count() === 1;
  if (missingLyrics) return missingCover ? "lyrics-and-cover" : "lyrics";
  if (missingCover) return "cover";
}

function smartCoverEntry(page: Page) {
  const field = coverField(page);
  return field.locator('xpath=.//span[normalize-space(text())="智能生成封面"]')
    .or(field.getByRole("button", { name: "智能生成封面", exact: true })).filter({ visible: true });
}

function releaseTextAction(root: Page | Locator, text: string, prefix = false) {
  const match = prefix ? `starts-with(normalize-space(text()), "${text}")` : `normalize-space(text())="${text}"`;
  const labels = root.locator(`xpath=.//span[${match}]`).filter({ visible: true });
  // Use the visible label even when the button has a different accessible name.
  // Resolve to its control so the disabled state on the enclosing button is respected.
  const controls = labels.locator('xpath=ancestor-or-self::*[self::button or @role="button"][1] | ' +
    'self::span[not(ancestor-or-self::*[self::button or @role="button"])]');
  return controls.or(root.getByRole("button", prefix ? { name: new RegExp(`^${text}`, "u") } : { name: text, exact: true }))
    .filter({ visible: true });
}

const smartCoverNotice = (page: Page) => releaseTextAction(page, "我已知晓");

const smartCoverPrompt = (page: Page) =>
  page.locator('xpath=//h5[contains(normalize-space(.),"描述封面内容")]/' +
    'ancestor::*[not(self::body or self::html) and .//textarea][1]//textarea').filter({ visible: true });

async function clickSmartCoverEntry(page: Page, guard: Guard) {
  const entry = smartCoverEntry(page);
  const unavailable = "QISHUI_RELEASE_COVER_ENTRY_UNAVAILABLE";
  guard();
  await traceBrowserOperation("fill", "release-lyrics-blur", "release-lyrics-textarea", undefined,
    () => releaseLyricsField(page).evaluateAll(nodes => {
      const field = nodes.find(node => node === document.activeElement);
      if (field instanceof HTMLTextAreaElement) field.blur();
    }));
  await waitFor(guard, async () => await entry.count() === 1 && await entry.isEnabled() ? true : undefined,
    readyTimeout, unavailable);
  guard();
  if (await smartCoverNotice(page).count() || await smartCoverPrompt(page).count()) return;
  // A pointer sequence can land on the surrounding file uploader after the lyrics field reflows.
  await traceBrowserOperation("click", "release-ai-cover-direct-click", "smart-cover-text-span", readyTimeout,
    () => entry.dispatchEvent("click", { bubbles: true, cancelable: true, composed: true }, { timeout: readyTimeout }))
    .catch(error => {
      guard();
      if (error instanceof Error && error.name === "TimeoutError") throw Error(unavailable, { cause: error });
      throw error;
    });
}

async function fillReleaseMaterial(field: Locator, value: string, guard: Guard, code: string, target: string) {
  await ready(field, guard, code);
  guard();
  await traceBrowserOperation("fill", target, target, readyTimeout, () => field.fill(value, { timeout: readyTimeout }));
  await waitFor(guard, async () => {
    if (await field.count() === 1 && await field.inputValue() === value) return true;
  }, readyTimeout, code);
}

async function repairQishuiReleaseMaterials(page: Page, title: string, issue: ReleaseMaterialIssue, lyrics: string | undefined,
  guard: Guard, progress?: ReleaseProgress) {
  const lyricBox = releaseLyricsField(page);
  let text = lyrics?.replace(/\r\n?/gu, "\n") ?? "";
  if (issue !== "cover") {
    if (!text.trim()) throw Error("QISHUI_RELEASE_LYRICS_REQUIRED");
    const lyricUnavailable = "QISHUI_RELEASE_LYRICS_FIELD_UNAVAILABLE";
    progress?.("filling-release-lyrics");
    await ready(lyricBox, guard, lyricUnavailable);
    const lyricLimit = Number(await lyricBox.getAttribute("maxlength")) || 10_000;
    if (text.length > lyricLimit) throw Error("QISHUI_RELEASE_LYRICS_TOO_LONG");
    await fillReleaseMaterial(lyricBox, text, guard, lyricUnavailable, "release-lyrics-textarea");
    if (issue === "lyrics") {
      guard();
      await lyricBox.blur({ timeout: readyTimeout });
      return;
    }
  } else {
    const existing = await lyricBox.count() === 1 ? await lyricBox.inputValue({ timeout: 2_500 }) : "";
    if (existing.trim()) text = existing;
    if (!text.trim()) text = title;
  }

  const field = coverField(page);
  const oldPreviews = await field.locator("img").evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).currentSrc));
  const coverEditor = smartCoverPrompt(page);
  const notice = smartCoverNotice(page);
  const generate = releaseTextAction(page, "一键生成封面", true);
  const use = releaseTextAction(page, "使用封面", true);
  const generating = page.getByText(/^封面生成中/u).filter({ visible: true });

  progress?.("generating-release-cover");
  let pickerOpened = false;
  const observePicker = (_picker: FileChooser) => { pickerOpened = true; };
  page.on("filechooser", observePicker);
  let next: "notice" | "prompt";
  try {
    if (!await notice.count() && !await coverEditor.count()) await clickSmartCoverEntry(page, guard);
    next = await waitFor(guard, async () => {
      if (await notice.count() === 1) return "notice" as const;
      if (await coverEditor.count() === 1 && await coverEditor.isEnabled()) return "prompt" as const;
      if (pickerOpened) throw Error("QISHUI_RELEASE_COVER_FILE_PICKER_OPENED");
    }, readyTimeout, "QISHUI_RELEASE_COVER_PROMPT_UNAVAILABLE");
  } finally {
    page.off("filechooser", observePicker);
  }
  if (next === "notice") {
    await click(notice, guard, "QISHUI_RELEASE_COVER_NOTICE_UNAVAILABLE", readyTimeout, "release-ai-cover-notice");
    await waitFor(guard, async () => !await notice.count() ? true : undefined,
      readyTimeout, "QISHUI_RELEASE_COVER_NOTICE_UNAVAILABLE");
  }
  await ready(coverEditor, guard, "QISHUI_RELEASE_COVER_PROMPT_UNAVAILABLE");
  const coverLimit = Number(await coverEditor.getAttribute("maxlength")) || 50;
  const description = text.slice(0, coverLimit).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
  await fillReleaseMaterial(coverEditor, description, guard, "QISHUI_RELEASE_COVER_PROMPT_UNAVAILABLE", "release-ai-cover-prompt");
  await click(generate, guard, "QISHUI_RELEASE_COVER_GENERATE_UNAVAILABLE", readyTimeout, "release-ai-cover-generate");
  await traceBrowserOperation("wait", "release-ai-cover-result", "use-cover", 5 * 60_000, () =>
    waitFor(guard, async () => {
      if (!await generating.count() && await use.count() === 1 && await use.isEnabled()) return true;
    }, 5 * 60_000, "QISHUI_RELEASE_COVER_RESULT_TIMEOUT"));
  await click(use, guard, "QISHUI_RELEASE_COVER_RESULT_TIMEOUT", readyTimeout, "release-ai-cover-use");

  progress?.("waiting-release-cover");
  await waitForReleaseCoverUpload(page, guard, oldPreviews);
}

async function waitForReleaseCoverUpload(page: Page, guard: Guard, oldPreviews: string[]) {
  const field = coverField(page);
  const coverEditor = smartCoverPrompt(page);
  const confirm = releaseTextAction(page, "确定使用", true);
  const retry = field.locator('xpath=.//div[normalize-space(text())="重试"]').filter({ visible: true });
  const loading = field.locator('[aria-busy="true"], [role="progressbar"], .douyin-music-spin:not(.douyin-music-spin-hidden)')
    .or(field.and(page.locator('[aria-busy="true"]'))).filter({ visible: true });
  const coverError = missingCoverAlert(page);
  let confirmed = false;
  let uploadedChecks = 0;
  let previousRetry: ElementHandle | undefined;
  let retryCount = 0;
  const clearPreviousRetry = async () => {
    await previousRetry?.dispose().catch(() => undefined);
    previousRetry = undefined;
  };
  try {
    while (true) {
      const status = await waitFor(guard, async () => {
        const confirmationCount = await confirm.count();
        if (!confirmed && confirmationCount === 1 && await confirm.isEnabled()) {
          await click(confirm, guard, "QISHUI_RELEASE_COVER_CONFIRM_UNAVAILABLE", readyTimeout, "release-ai-cover-confirm");
          confirmed = true;
          return;
        }
        const uploading = await loading.count() > 0;
        const retryCountOnPage = await retry.count();
        const retryEnabled = retryCountOnPage === 1 && await retry.isEnabled();
        // Wait for a change in the upload state or a new failure control before clicking again.
        if (previousRetry && (uploading || !retryCountOnPage || retryCountOnPage === 1 && !retryEnabled))
          await clearPreviousRetry();
        const dialogOpen = confirmationCount > 0 || await coverEditor.count() > 0;
        if (uploading || dialogOpen || retryCountOnPage) {
          uploadedChecks = 0;
          if (uploading || dialogOpen || !retryEnabled) return;
          if (previousRetry && await retry.evaluateAll((nodes, previous) => nodes.some(node => node === previous), previousRetry)) return;
          return "retry" as const;
        }
        const preview = await field.locator("img").filter({ visible: true }).evaluateAll((nodes, baseline) =>
          nodes.some(node => {
            const image = node as HTMLImageElement;
            return image.complete && image.naturalWidth >= 72 && image.naturalHeight >= 72 && !baseline.includes(image.currentSrc);
          }), oldPreviews);
        uploadedChecks = preview && !await coverError.count() ? uploadedChecks + 1 : 0;
        if (uploadedChecks >= 2) return "uploaded" as const;
      }, releasePageTimeout, "QISHUI_RELEASE_COVER_UPLOAD_UNVERIFIED");
      if (status === "uploaded") return;
      if (retryCount >= releaseCoverRetryLimit) throw Error("QISHUI_RELEASE_COVER_UPLOAD_RETRY_EXHAUSTED");
      await clearPreviousRetry();
      const retryError = "QISHUI_RELEASE_COVER_UPLOAD_RETRY_UNAVAILABLE";
      const control = await (await ready(retry, guard, retryError)).elementHandle({ timeout: readyTimeout });
      previousRetry = control;
      guard();
      await traceBrowserOperation("click", `release-cover-upload-retry-${++retryCount}`, "album-cover-retry", readyTimeout,
        () => control.click({ timeout: readyTimeout }).catch(error => {
          guard();
          throw Error(retryError, { cause: error });
        }));
    }
  } finally {
    await clearPreviousRetry();
  }
}

const releaseCutoffMessage = "音频结尾有明显截断感，请调整淡出效果后重新上传";
const visibleReleaseCutoff = (page: Page) => page.getByText(releaseCutoffMessage, { exact: true })
  .and(page.locator("div")).filter({ visible: true });
const releaseAudioUploadNotice = (page: Page) =>
  page.getByText(/(?:高光片段|音频片段|完整版(?:本)?音频)[：:\s]*(?:尚未上传完成|未上传完成)/u)
    .filter({ visible: true });

async function readPublishValidation(page: Page, songType: QishuiStudioSettings["songType"]) {
  const visible = async (text: string) => await page.getByText(text, { exact: true }).filter({ visible: true }).count() > 0;
  const skipLyrics = await releaseSkipsLyrics(page, songType);
  return {
    cutoff: await visible(releaseCutoffMessage),
    performer: await visible("请选择表演者"),
    lyricist: !skipLyrics && await visible("请选择作词"),
    composer: await visible("请选择作曲"),
    materials: await releaseMaterialIssue(page, skipLyrics),
  };
}

async function selectSelfAsAuthor(page: Page, label: "我是表演者" | "我是词作者" | "我是曲作者", guard: Guard) {
  const checkbox = page.getByRole("checkbox", { name: label, exact: true }).filter({ visible: true });
  if (await checkbox.count() !== 1) throw Error("QISHUI_RELEASE_AUTHOR_CONTROL_UNAVAILABLE");
  const checked = async () => await checkbox.getAttribute("aria-checked") === "true";
  if (!await checked()) {
    await click(checkbox, guard, "QISHUI_RELEASE_AUTHOR_CONTROL_UNAVAILABLE", readyTimeout,
      label === "我是表演者" ? "self-performer-checkbox" : label === "我是词作者" ? "self-lyricist-checkbox" : "self-composer-checkbox");
    await waitFor(guard, async () => await checked() ? true : undefined,
      readyTimeout, "QISHUI_RELEASE_AUTHOR_SELECTION_FAILED");
  }
}

async function openIncompleteInlineSongForm(page: Page, guard: Guard) {
  if (await inlinePublishButton(page).count() !== 1) return;
  const step = page.locator('[data-step-nav] button[data-nav-step="songs"]:is([data-status="incomplete"], [data-status="error"])');
  if (!await step.count()) return;
  const section = page.locator('[data-step-panel="songs"]');
  const fields = section.locator('[data-field$=".title"] input, [data-field$=".lyricText"] textarea, [data-field="album.cover"]')
    .filter({ visible: true });
  if (await fields.count()) return;
  const toggle = section.locator('button[data-section-toggle="songs"]').filter({ visible: true });
  const code = "QISHUI_RELEASE_SONG_FORM_UNAVAILABLE";
  await click(await toggle.count() ? toggle : step.filter({ visible: true }), guard, code, readyTimeout, "release-expand-upload-song");
  await waitFor(guard, async () => await fields.count() ? true : undefined, readyTimeout, code);
}

async function submitReleaseAndReadAuthorization(page: Page, title: string, publish: Locator, guard: Guard,
  progress: ReleaseProgress | undefined, retryCanvasOnCutoff: boolean, clipRetries: ReleaseClipRetries,
  songType: QishuiStudioSettings["songType"], releaseLyrics?: string, coverRepaired = false) {
  let authorsRetried = false;
  let lyricsRepaired = false;
  let publishClicked = false;
  const planCutoff = retryCanvasOnCutoff ? visibleReleaseCutoff(page) : undefined;
  const checkPlanCutoff = async () => {
    if (await planCutoff?.count()) {
      guard();
      throw Error(publishClicked ? qishuiReleaseRetryableCutoff : "QISHUI_RELEASE_AUDIO_CUTOFF");
    }
  };
  const repairMaterials = async (issue: ReleaseMaterialIssue) => {
    const needsLyrics = issue !== "cover";
    const needsCover = issue !== "lyrics";
    if (needsLyrics && lyricsRepaired || needsCover && coverRepaired) throw Error("QISHUI_RELEASE_MATERIALS_UNVERIFIED");
    if (needsLyrics) lyricsRepaired = true;
    if (needsCover) coverRepaired = true;
    try {
      await repairQishuiReleaseMaterials(page, title, issue, releaseLyrics, guard, progress);
      const inline = await inlinePublishButton(page).count() === 1;
      if (inline && astraReleaseRoute(page)) await openReleaseSettings(page, regionControl(page), guard);
      await waitForReleaseData(page, title, guard, clipRetries, inline ? undefined : publish);
      await assertTitle(page, title);
    } finally {
      await checkPlanCutoff();
    }
  };
  while (true) {
    await checkPlanCutoff();
    await openIncompleteInlineSongForm(page, guard);
    const current = await readPublishValidation(page, songType);
    if (current.cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
    if (current.materials) {
      await repairMaterials(current.materials);
      continue;
    }
    if (current.performer) await selectSelfAsAuthor(page, "我是表演者", guard);
    if (current.lyricist) await selectSelfAsAuthor(page, "我是词作者", guard);
    if (current.composer) await selectSelfAsAuthor(page, "我是曲作者", guard);

    if (await inlinePublishButton(page).count()) {
      const authorization = await waitFor(guard, () => readInlineAuthorization(page), readyTimeout, "QISHUI_AUTHORIZATION_UNVERIFIED");
      await assertTitle(page, title);
      await assertPrefilledSongValid(page, songType);
      if (astraReleaseRoute(page)) await openReleaseSettings(page, regionControl(page), guard);
      progress?.("waiting-authorization");
      return authorization.terms;
    }

    const audio = releaseAudioReadiness(page, title);
    const waitForAudio = async () => {
      if (await audio.pending()) {
        await assertTitle(page, title);
        await waitForReleaseData(page, title, guard, clipRetries, publish);
      }
    };
    await waitForAudio();
    const point = await waitForReleaseButton(page, publish, guard, "QISHUI_RELEASE_PUBLISH_UNAVAILABLE", readyTimeout, waitForAudio);
    await assertTitle(page, title);
    guard();
    await checkPlanCutoff();
    await checkReleaseWorkInfo(page, guard);
    if (!await releaseButtonPoint(publish, point)) throw Error("QISHUI_RELEASE_PUBLISH_UNAVAILABLE");
    if (await audio.pending()) throw Error("QISHUI_RELEASE_AUDIO_NOT_READY");
    await clickAt(publish, point, guard, "QISHUI_RELEASE_PUBLISH_UNAVAILABLE", "publish-song-button");
    publishClicked = true;
    const clickedAt = performance.now();
    progress?.("waiting-authorization");
    const result = await waitFor(guard, async () => {
      await checkReleaseWorkInfo(page, guard);
      await checkPlanCutoff();
      if (await releaseAudioUploadNotice(page).count()) throw Error("QISHUI_RELEASE_AUDIO_NOT_READY");
      if (performance.now() - clickedAt < 3_000) return;
      const terms = (await readInlineAuthorization(page))?.terms ?? await readTerms(page);
      if (terms) return { kind: "authorization" as const, terms };
      const validation = await readPublishValidation(page, songType);
      if (validation.cutoff) await checkPlanCutoff();
      if (validation.cutoff || validation.performer || validation.lyricist || validation.composer || validation.materials)
        return { kind: "validation" as const, validation };
    }, authorizationDialogTimeout, "QISHUI_AUTHORIZATION_DIALOG_TIMEOUT");
    if (result.kind === "authorization") return result.terms;
    if (result.validation.cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
    if (result.validation.materials) {
      await repairMaterials(result.validation.materials);
      continue;
    }
    if (authorsRetried) throw Error("QISHUI_RELEASE_AUTHOR_SELECTION_FAILED");
    authorsRetried = true;
    if (result.validation.performer) await selectSelfAsAuthor(page, "我是表演者", guard);
    if (result.validation.lyricist) await selectSelfAsAuthor(page, "我是词作者", guard);
    if (result.validation.composer) await selectSelfAsAuthor(page, "我是曲作者", guard);
  }
}

async function readInlineAuthorization(page: Page) {
  const accept = inlinePublishButton(page);
  const count = await accept.count();
  if (count > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
  if (count !== 1) return;
  const consentLabel = "我已阅读并同意";
  let footer = accept;
  for (let level = 0; level < 4; level++) {
    footer = footer.locator("..");
    if (await footer.evaluateAll(nodes => nodes.some(node => node.matches("body, html")))) return;
    const consent = footer.getByRole("checkbox", { name: consentLabel, exact: true }).filter({ visible: true });
    const agreement = footer.getByText(releaseAgreementName, { exact: true }).filter({ visible: true });
    if (await consent.count() > 1 || await agreement.count() > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
    if (await consent.count() !== 1 || await agreement.count() !== 1) continue;
    const control = footer.locator(".douyin-music-checkbox").filter({
      has: page.getByRole("checkbox", { name: consentLabel, exact: true }),
    }).locator(".douyin-music-checkbox-inner-display").filter({ visible: true });
    return { accept, consent, control, terms: `请在官网窗口查看${releaseAgreementName}全文。` };
  }
}

async function readTerms(page: Page) {
  const dialog = authorizationDialog(page).filter({ visible: true });
  if (await dialog.count() !== 1) return;
  const heading = dialog.locator("h5").filter({ hasText: /^歌曲授权确认$/u, visible: true });
  if (await heading.count() !== 1) return;
  const link = dialog.getByText(releaseAgreementName, { exact: true }).filter({ visible: true });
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

export function releaseAudioReadiness(page: Page, title: string) {
  const clips = page.locator('[data-settings-card="clips"] [data-clips-slot]');
  const astra = astraReleaseRoute(page);
  const songTitle = page.getByText(title, { exact: true });
  const fullRows = page.locator('[data-step-panel="songs"] [data-audio-row="full"]');
  const fullAudio = fullRows.filter({ has: songTitle });
  const filledClips = clips.locator('[data-audio-row="clips"] [data-variant="filled"]').filter({ visible: true });
  const matchingClip = filledClips.filter({ has: songTitle });
  // The prefilled track can stay collapsed. Match component names and roles independently of CSS build hashes.
  const playControl = ':is([class*="playIconArea-"], .CB0O9) > :is(svg[class*="playStatusIcon-"], svg.yT8Of), ' +
    'button[aria-label="播放"], [role="button"][aria-label="播放"]';
  const fullWithEditControl = fullAudio.filter({ has: page.getByText("完整版", { exact: true }) })
    .filter({ has: page.getByRole("img", { name: "scissors_stroked", exact: true, includeHidden: true }) });
  // The clip already has its title and variant label while its audio is still uploading.
  const playableClips = filledClips.filter({ has: page.locator(playControl) });
  const audioSections = fullRows.or(clips);
  const busy = '[aria-busy="true"], [data-loading="true"], [data-uploading="true"], [role="progressbar"], ' +
    '[data-upload-status="uploading"], [data-upload-status="processing"]';
  const audioLoading = audioSections.locator(':is([class*="playIconArea-"], .CB0O9) > .D91e_, .if_yu, ' +
    '[class*="spinGrey-"], [class*="progressBar-"], [class*="uploadProgress-"], ' + busy)
    .or(audioSections.and(page.locator(busy))).or(
    audioSections.getByText(/^(?:正在)?(?:上传|生成|处理|剪辑)中(?:[.…]+)?$|^正在(?:上传|生成|处理|剪辑)(?:[.…]+)?$/u),
  ).or(
    fullRows.getByText(/^完整版(?:本)?音频检测中(?:[，,]\s*请稍后)?(?:[.…。]+)?$/u),
  );
  const clipFailure = clips.getByText("上传高光片段失败", { exact: true }).filter({ visible: true });
  const uploadPending = releaseAudioUploadNotice(page);
  const loading = page.locator('.douyin-music-spin:not(.douyin-music-spin-hidden), ' +
    '[data-step-panel="authInfo"][aria-busy="true"], [data-settings-card="clips"][aria-busy="true"], [data-clips-slot][aria-busy="true"]')
    .filter({ visible: true });
  const supported = async () => astra || await clips.count() > 0 || await fullRows.count() > 0;
  return { astra, matchingClip, clipFailure, supported, async pending() {
    if (!await supported()) return;
    if (await loading.count() || await audioLoading.count() || await uploadPending.count()) return "release-audio-loading";
    if (astra || await fullRows.count()) {
      if (await fullAudio.count() !== 1 ||
        !await fullAudio.locator(playControl).count() && !await fullWithEditControl.count()) return "release-full-audio-unverified";
    }
    if (astra || await clips.count()) {
      if (await clipFailure.count() || !await matchingClip.count() ||
        await playableClips.count() !== await filledClips.count()) return "release-clip-unverified";
    }
  } };
}

async function waitForReleaseData(page: Page, title: string, guard: Guard, clipRetries?: ReleaseClipRetries, publish?: Locator) {
  const audio = releaseAudioReadiness(page, title);
  if (!await audio.supported()) return;
  // The failure label sits directly below the failed card in the clip wrapper.
  const failedClip = audio.matchingClip.and(audio.clipFailure.locator('xpath=../..').locator('[data-variant="filled"]'));
  const retry = failedClip.getByRole("button").filter({ has: page.getByRole("img", { name: "refresh", exact: true }), visible: true });
  let previousRetry: ElementHandle | undefined;
  let readinessChecks = 0;
  let pendingReason = "release-audio-loading";
  try {
    await waitFor(guard, async () => {
      await waitForQishuiLoginRecovery(page, guard, "QISHUI_STUDIO_LOGIN_REQUIRED");
      await checkReleaseWorkInfo(page, guard);
      await dismissReleaseNotice(page, guard);
      const retryCount = await retry.count();
      const retryEnabled = retryCount === 1 && await retry.isEnabled();
      if (previousRetry && !retryEnabled) {
        await previousRetry.dispose().catch(() => undefined);
        previousRetry = undefined;
      }
      if (clipRetries && await failedClip.count()) {
        readinessChecks = 0;
        pendingReason = "release-clip-unverified";
        const retryError = "QISHUI_RELEASE_CLIP_RETRY_UNAVAILABLE";
        if (retryCount > 1) throw Error(retryError);
        if (!retryEnabled) return;
        if (previousRetry && await retry.evaluateAll((nodes, previous) => nodes.some(node => node === previous), previousRetry)) return;
        if (clipRetries.count >= releaseClipRetryLimit) throw Error("QISHUI_RELEASE_CLIP_RETRY_EXHAUSTED");
        await assertTitle(page, title);
        const control = await retry.elementHandle({ timeout: readyTimeout });
        await previousRetry?.dispose().catch(() => undefined);
        previousRetry = control;
        guard();
        await traceBrowserOperation("click", `release-clip-retry-${++clipRetries.count}`, "highlight-clip-retry", readyTimeout,
          () => control.click({ timeout: readyTimeout }).catch(error => {
            guard();
            throw Error(retryError, { cause: error });
          }));
        return;
      }
      const incomplete = await audio.pending();
      if (incomplete) {
        pendingReason = incomplete;
        readinessChecks = 0;
        return;
      }
      if (++readinessChecks < 2) return;
      if (!publish) return true;
      pendingReason = "release-publish-button-not-ready";
      if (await publish.count() !== 1) return;
      const readyState = await publish.getAttribute("data-ready");
      if ((audio.astra || readyState !== null) && readyState !== "true") return;
      if (await publish.isEnabled()) return true;
    }, qishuiReleaseDataTimeoutMs, "QISHUI_RELEASE_DATA_TIMEOUT");
  } catch (error) {
    if (error instanceof Error && error.message === "QISHUI_RELEASE_DATA_TIMEOUT") {
      await recordBrowserStep("wait", "error", "release-data-state", { target: pendingReason, code: error.message });
    }
    throw error;
  } finally {
    await previousRetry?.dispose().catch(() => undefined);
  }
}

export async function prepareQishuiAuthorization(page: Page, title: string, settings: QishuiStudioSettings,
  check: Guard, progress?: ReleaseProgress, retryCanvasOnCutoff = false, releaseLyrics?: string) {
  await waitForQishuiLoginRecovery(page, check, "QISHUI_STUDIO_LOGIN_REQUIRED");
  const guard = () => {
    check();
    if (!completePublishRoute(page)) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
  };
  await dismissReleaseNotice(page, guard);
  await waitFor(guard, async () => {
    await checkReleaseWorkInfo(page, guard);
    if (await releaseHasTitle(page, title)) return true;
  }, readyTimeout, "QISHUI_RELEASE_SONG_MISMATCH");
  const coverStarted = await smartCoverNotice(page).count() === 1 || await smartCoverPrompt(page).count() === 1;
  if (coverStarted) await repairQishuiReleaseMaterials(page, title, "cover", releaseLyrics, guard, progress);
  const range = regionControl(page);
  if (astraReleaseRoute(page)) {
    progress?.("opening-release-settings");
    await openReleaseSettings(page, range, guard);
  }
  const publish = releaseTextAction(page, "发布歌曲");
  const clipRetries: ReleaseClipRetries = { count: 0 };
  progress?.("waiting-release-data");
  await waitForReleaseData(page, title, guard, clipRetries);
  await assertTitle(page, title);
  const { songType } = settings;
  if ((await readPublishValidation(page, songType)).cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
  if (await page.locator('[data-nav-step="songs"][data-status="error"]').count()) await openIncompleteInlineSongForm(page, guard);
  await assertPrefilledSongValid(page, songType, true);
  if (astraReleaseRoute(page)) await openReleaseSettings(page, range, guard);
  await waitFor(guard, async () => {
    const count = await range.count();
    if (count > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
    if (count === 1 && await range.isEnabled()) return true;
    await scrollToReleaseInfo(page, guard);
  }, readyTimeout, "QISHUI_RELEASE_PAGE_UNVERIFIED");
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

  const inline = await waitFor(guard, async () => {
    await checkReleaseWorkInfo(page, guard);
    if (await inlinePublishButton(page).count()) return true;
    if (await publish.count()) return false;
  }, readyTimeout, "QISHUI_RELEASE_PUBLISH_UNAVAILABLE");
  const repairNeeded = !inline && await releaseMaterialIssue(page, await releaseSkipsLyrics(page, songType));
  await waitForReleaseData(page, title, guard, clipRetries, inline || repairNeeded ? undefined : publish);
  await assertReleaseOptions(page, settings);
  await assertTitle(page, title);
  await assertPrefilledSongValid(page, songType, true);
  const timeoutReason = "QISHUI_AUTHORIZATION_DIALOG_TIMEOUT";
  try {
    return await submitReleaseAndReadAuthorization(page, title, publish, guard, progress, retryCanvasOnCutoff, clipRetries,
      songType, releaseLyrics, coverStarted);
  } catch (error) {
    if (error instanceof Error && error.message === timeoutReason) {
      guard();
      const terms = (await readInlineAuthorization(page))?.terms ?? await readTerms(page);
      if (terms) return terms;
      // A pending publish can temporarily mark the audio invalid while the
      // site prepares authorization. Diagnose the final state on timeout.
      if (!await authorizationDialog(page).isVisible()) await assertPrefilledSongValid(page, songType);
    }
    throw error;
  }
}

async function hasReleaseReviewReceipt(page: Page) {
  const classic = page.getByText(/^已完成作品上传[，,]\s*审核中(?:[.…。]+)?$/u).filter({ visible: true });
  if (await classic.count() === 1) return true;

  // The form stays mounted behind the result panel. Match adjacent lines of
  // the same result, never combine a success toast with another song's status.
  return page.locator("section:visible h2:visible + p:visible").evaluateAll(lines => {
    const compact = (node: HTMLElement) => node.innerText.replace(/\s+/gu, "");
    const matches = lines.filter(line => {
      const heading = line.previousElementSibling;
      if (!(heading instanceof HTMLElement) || !(line instanceof HTMLElement)) return false;
      const panel = line.closest("section");
      if (!panel?.querySelector("button") || panel.querySelectorAll("h2").length !== 1) return false;
      const title = compact(heading);
      const status = compact(line);
      return /^(?:已完成作品上传|作品上传成功|作品提交成功|发布成功)[，,。！!]?$/u.test(title) &&
        /^(?:(?:你的|您的)?作品)?(?:已进入审核|(?:正在)?审核中|已提交审核)(?:[，,。！!….].*)?$/u.test(status) &&
        !/失败|未通过|未提交|取消|驳回|重新提交|示例|例如/u.test(status);
    });
    return matches.length === 1;
  });
}

export async function authorizeQishuiRelease(page: Page, title: string, terms: string, settings: QishuiStudioSettings,
  check: Guard, dispatched: () => void | Promise<void>) {
  await waitForQishuiLoginRecovery(page, check, "QISHUI_STUDIO_LOGIN_REQUIRED");
  const guard = () => {
    check();
    if (!completePublishRoute(page)) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
  };
  guard();
  const dialog = authorizationDialog(page);
  const inline = await readInlineAuthorization(page);
  await assertTitle(page, title);
  if (inline && astraReleaseRoute(page)) await openReleaseSettings(page, regionControl(page), guard);
  const audio = releaseAudioReadiness(page, title);
  const waitForAudio = async () => {
    if (await audio.pending()) {
      await assertTitle(page, title);
      await waitForReleaseData(page, title, guard);
    }
  };
  const verify = async () => {
    await waitForQishuiLoginRecovery(page, check, "QISHUI_STUDIO_LOGIN_REQUIRED");
    guard();
    await assertTitle(page, title);
    await assertReleaseOptions(page, settings);
    if (inline) {
      await checkReleaseWorkInfo(page, guard);
      await assertPrefilledSongValid(page, settings.songType);
      const validation = await readPublishValidation(page, settings.songType);
      if (validation.cutoff) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
      if (validation.materials) throw Error("QISHUI_RELEASE_MATERIALS_UNVERIFIED");
      if (validation.performer || validation.lyricist || validation.composer) throw Error("QISHUI_RELEASE_AUTHOR_SELECTION_FAILED");
    }
    const currentTerms = inline ? (await readInlineAuthorization(page))?.terms : await readTerms(page);
    if (currentTerms !== terms)
      throw Error("QISHUI_AUTHORIZATION_CHANGED");
  };
  await waitForAudio();
  await verify();
  const consentLabel = /我已阅读并理解/u;
  const consent = inline?.consent ?? dialog.getByRole("checkbox", { name: consentLabel });
  await ready(consent, guard, "QISHUI_AUTHORIZATION_UNVERIFIED");
  if (!await consent.isChecked()) {
    const box = inline?.control ?? dialog.locator(".douyin-music-checkbox")
      .filter({ has: page.getByRole("checkbox", { name: consentLabel }) })
      .locator(".douyin-music-checkbox-inner-display").filter({ visible: true });
    const control = await box.count() ? box : inline ? consent : dialog.getByText(consentLabel).filter({ visible: true });
    await click(control, guard, "QISHUI_AUTHORIZATION_UNVERIFIED", readyTimeout, "authorize-consent-checkbox");
    await waitFor(guard, async () => await consent.isChecked() ? true : undefined,
      readyTimeout, "QISHUI_AUTHORIZATION_UNVERIFIED");
  }
  const accept = await ready(inline?.accept ?? releaseTextAction(dialog, "同意授权"), guard, "QISHUI_AUTHORIZATION_UNVERIFIED");
  const verifyChecked = async () => {
    await verify();
    if (await visibleReleaseCutoff(page).count()) throw Error("QISHUI_RELEASE_AUDIO_CUTOFF");
    if (!await consent.isChecked() || !await accept.isEnabled()) throw Error("QISHUI_AUTHORIZATION_UNVERIFIED");
    guard();
  };
  await waitForAudio();
  if (inline) await waitForPointer(page, accept, guard, "QISHUI_AUTHORIZATION_UNVERIFIED");
  await verifyChecked();
  if (await hasReleaseReviewReceipt(page)) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
  await dispatched();
  await waitForAudio();
  await verifyChecked();
  if (await audio.pending()) throw Error("QISHUI_RELEASE_AUDIO_NOT_READY");
  await traceBrowserOperation("click", "authorize-submit", "authorize-submit-button", readyTimeout,
    () => clickBrowserControl(page, accept, { timeout: readyTimeout, guard: verifyChecked,
      code: "QISHUI_AUTHORIZATION_UNVERIFIED" }));
  await waitFor(() => {
    check();
    if (!qishuiPage(page)) throw Error("QISHUI_RELEASE_RECEIPT_UNKNOWN");
  }, async () => {
    await waitForQishuiLoginRecovery(page, check, "QISHUI_RELEASE_REVIEW_LOGIN_REQUIRED");
    if (!qishuiPage(page)) throw Error("QISHUI_RELEASE_RECEIPT_UNKNOWN");
    if (completePublishRoute(page) && await visibleReleaseCutoff(page).count()) {
      if (await hasReleaseReviewReceipt(page)) throw Error("QISHUI_RELEASE_RECEIPT_UNKNOWN");
      guard();
      throw Error("QISHUI_RELEASE_SUBMITTED_AUDIO_CUTOFF");
    }
    if (await releaseAudioUploadNotice(page).count()) throw Error("QISHUI_RELEASE_AUDIO_NOT_READY");
    const failureText = /^(?:发布失败|作品发布失败|提交失败|作品提交失败)(?:[，,。！!：:].*)?$/u;
    const errorNotice = page.getByRole("alert").or(page.getByRole("status")).or(page.locator(".douyin-music-toast"))
      .getByText(failureText).or(page.locator("section h2").filter({ hasText: failureText })).filter({ visible: true });
    if (await releaseWorkInfoFailure(page).count() || await errorNotice.count())
      throw Error("QISHUI_RELEASE_REVIEW_PAGE_ERROR");
    if (!await dialog.isVisible() && await hasReleaseReviewReceipt(page) && qishuiPage(page)) return true;
  }, 90_000, "QISHUI_RELEASE_RECEIPT_UNKNOWN");
}
