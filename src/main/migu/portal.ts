import { basename, extname } from "node:path";
import type { Locator, Page } from "playwright-core";
import { miguBatchLimit, miguErrors, miguOrigin, miguPortalUrl } from "../../shared/migu";
import type { MiguPasswordLogin } from "../../shared/migu-login";
import { readMiguMaskedAccount, resolveMiguPasswordLogin, verifyMiguCreator } from "./password-login";
import { browserConnectionFailure, navigatePlatformPage } from "../browser-navigation";
import {
  clickMigu, exactText, miguControl, miguDraftArea, miguDraftRow, MiguPortalError, miguName, miguPage, miguPortalLoginMarker, miguText,
  openMiguDrafts, pollMigu, scanMiguDrafts, selectMiguDrafts, showMiguDraftPage, verifyMiguMaterialTargets, verifyMiguSelection, waitMigu, type MiguPortalPage,
} from "./portal-page";
import {
  closeMiguResult, deleteMiguFailure, observeMiguConfirmation, stopMiguConfirmation, waitMiguOutcomes,
  type MiguDraftHandle, type MiguPortalResult,
} from "./portal-outcome";
import { miguAgreementRequired, selectMiguTemplate, type MiguPortalTemplate } from "./portal-template";

export { MiguPortalError, miguPortalLoginMarker, miguPortalUrl };
export type { MiguPortalResult };

type MiguPortalSong = { title: string; audioPath: string; lyricsPath: string | null; coverPath: string };
type MiguPortalInput = {
  accountName: string;
  template: MiguPortalTemplate;
  songs: readonly MiguPortalSong[];
  signal?: AbortSignal;
  onStep?: (step: string, detail?: string) => void | Promise<void>;
  onFailure?: (page: Page, error: Error) => void | Promise<void>;
  passwordLogin?: MiguPasswordLogin;
  verifyLogin?: (marker: string, recheck: () => Promise<void>, maskedAccount?: string) => void | Promise<void>;
  beforeFileUpload?: (paths: readonly string[]) => void | Promise<void>;
  onAudioHandoff?: () => void;
};

const audioTimeout = 5 * 60_000;
const materialTimeout = 2 * 60_000;

export async function inspectMiguPortalLogin(page: Page) {
  return !!await miguPortalLoginMarker(page).catch(() => undefined);
}

function validateMiguUpload(songs: readonly MiguPortalSong[]) {
  if (!songs.length || songs.length > miguBatchLimit) throw new MiguPortalError("咪咕每批需要 1 至 10 首音频");
  const names = new Set<string>();
  for (const song of songs) {
    const name = miguName(song.title);
    if (!name || names.has(name)) throw new MiguPortalError("咪咕本批包含空歌名或同名歌曲");
    names.add(name);
    for (const file of [song.audioPath, song.lyricsPath, song.coverPath]) {
      if (file !== null && miguName(basename(file, extname(file))) !== name) {
        throw new MiguPortalError("咪咕歌词和封面需要与音频使用相同的主文件名");
      }
    }
  }
  return names;
}

async function setMiguFiles(
  portal: MiguPortalPage, input: Locator, paths: string[], message: string, onHandoff?: () => void,
) {
  const target = await miguControl(portal, input, message);
  const accept = new Set((await target.getAttribute("accept", { timeout: 2_000 }))?.toLowerCase().split(",").map(ext => ext.trim()));
  if (!paths.every(path => accept.has(extname(path).toLowerCase()))) throw new MiguPortalError(message);
  await portal.verifyFiles(paths);
  portal.guard();
  onHandoff?.();
  try {
    await target.setInputFiles(paths, { timeout: 10_000 });
  } catch {
    portal.guard();
    throw new MiguPortalError(message);
  }
  portal.guard();
}

async function waitFileResults(
  portal: MiguPortalPage,
  table: Locator,
  files: string[],
  resultColumn: number,
  ready: RegExp,
  label: string,
  timeout: number,
) {
  const names = new Set(files.map(path => miguName(basename(path))));
  await waitMigu(portal, "咪咕未确认本批" + label + "上传结果", async () => {
    const results = await table.evaluateAll((rows, index) => rows.map(row => {
      const cells = (row as HTMLTableRowElement).cells;
      return [cells[0]?.textContent ?? "", cells[index]?.textContent ?? ""];
    }), resultColumn);
    const named = results.map(([name, status]) => [miguName(name), miguText(status)] as const);
    if (named.some(([name, status]) => names.has(name) && /(?:失败|未找到对应音频)/u.test(status))) {
      throw new MiguPortalError("咪咕" + label + "上传或匹配失败，请在官网核对");
    }
    if (named.length === names.size && new Set(named.map(([name]) => name)).size === names.size
      && named.every(([name, status]) => names.has(name) && ready.test(status))) return true;
  }, timeout);
}

async function uploadMiguAudio(
  portal: MiguPortalPage, files: string[], beforeUpload: () => Promise<void>, onHandoff: () => void,
) {
  const { page } = portal;
  const publish = page.locator(".video-menu .head-btn[role=button]:visible").filter({ hasText: exactText("发布作品") });
  await clickMigu(portal, publish, "找不到咪咕「发布作品」");
  await clickMigu(portal, page.locator(".el-dropdown-menu__item:visible").filter({ hasText: exactText("发布音频") }), "找不到咪咕「发布音频」");
  const card = page.locator("section.publish-audio-home:visible .batch-upload-card.batch-audio-upload").filter({
    has: page.locator(".batch-upload-trigger:visible").filter({ hasText: /^\s*批量上传(?:\s|支持|单次|$)/u }),
  });
  await miguControl(portal, card, "找不到咪咕「批量上传」音频区域");
  const input = card.locator("input[type=file][multiple]:enabled");
  await miguControl(portal, input, "找不到咪咕批量音频文件控件");
  await beforeUpload();
  await setMiguFiles(portal, input, files, "咪咕批量音频上传控件不可用", onHandoff);
  const title = page.locator(".dialog-title").filter({ hasText: /我上传的/u });
  const dialog = page.locator(".batch-audio-upload-dialog:visible").filter({ has: title }).or(
    card.locator(".el-dialog:visible").filter({ has: title })
      .filter({ has: page.locator(".upload-summary") }),
  );
  await waitFileResults(portal, dialog.locator("table.el-table__body tbody tr"), files, 1,
    /^(?:上传成功|上传完成|已上传|成功|完成)(?:[\s·,，]*100%)?$/u, "音频", audioTimeout);
  if (await dialog.count() === 1) {
    const collapse = dialog.locator("button.collapse-button:visible");
    const close = await collapse.count() ? collapse : dialog.getByRole("button", { name: "Close", exact: true });
    await clickMigu(portal, close, "无法收起咪咕音频上传结果");
    await waitMigu(portal, "无法收起咪咕音频上传结果", async () => await dialog.count() === 0 ? true : undefined);
  }
}

async function uploadMiguMaterial(portal: MiguPortalPage, label: "歌词" | "封面", files: string[], verifyBatch: () => Promise<void>) {
  if (!files.length) return;
  const { page } = portal;
  const area = miguDraftArea(page);
  const action = "批量上传" + label;
  // The site's document icon contributes a glyph to the accessible name.
  const trigger = await miguControl(portal, area.locator(".toolbar-actions button.audio-upload-button:visible")
    .filter({ hasText: /^\s*批量上传歌词\s*[/／]\s*封面\s*$/u }), "找不到咪咕「批量上传歌词/封面」按钮");
  const popupId = await trigger.getAttribute("aria-controls", { timeout: 2_000 });
  if (popupId && !/^[\w:.-]+$/u.test(popupId)) throw new MiguPortalError("无法核对咪咕「批量上传歌词/封面」菜单");
  const menus = page.locator(".el-dropdown-menu:visible");
  const menu = popupId ? menus.and(page.locator(`[id="${popupId}"]`)) : menus;
  if (!popupId || await menu.count() === 0) {
    await clickMigu(portal, trigger, "无法打开咪咕「批量上传歌词/封面」菜单");
  }
  await clickMigu(portal, menu.locator(".el-dropdown-menu__item:visible").filter({ hasText: exactText(action) }), "找不到咪咕「" + action + "」");
  await miguControl(portal, page.locator(".material-upload-dialog:visible").filter({
    has: page.locator(".material-dialog-title").filter({ hasText: exactText(action) }),
  }), "咪咕未打开「" + action + "」");
  await verifyBatch();
  await setMiguFiles(portal, area.locator(":scope > input.hidden-input[type=file][multiple]:enabled"), files, "咪咕" + label + "文件控件不可用");
  const results = page.getByRole("dialog", { name: "批量歌词/封面上传", exact: true }).and(page.locator(".material-progress-dialog"));
  await waitFileResults(portal, results.locator("table.el-table__body tbody tr"), files, 2,
    /^(?:成功|匹配成功)$/u, label, materialTimeout);
  await clickMigu(portal, results.getByRole("button", { name: "Close", exact: true }).or(results.getByRole("button", { name: "关闭", exact: true })),
    "无法关闭咪咕" + label + "上传结果");
  await waitMigu(portal, "无法关闭咪咕" + label + "上传结果", async () => await results.count() === 0 ? true : undefined);
}

export async function runMiguPortal(page: Page, input: MiguPortalInput): Promise<MiguPortalResult> {
  try {
    return await runMiguPortalSteps(page, input);
  } catch (error) {
    if (input.signal?.aborted) throw new DOMException("咪咕发布已停止", "AbortError");
    const failure = error instanceof MiguPortalError ? error
      : error instanceof Error && Object.hasOwn(miguErrors, error.message) ? Error(error.message)
      : new MiguPortalError("咪咕页面操作中断，请在官网核对当前批次");
    try { await input.onFailure?.(page, failure); }
    catch { /* Diagnostics must preserve the portal outcome. */ }
    throw failure;
  }
}

async function runMiguPortalSteps(page: Page, input: MiguPortalInput): Promise<MiguPortalResult> {
  const { signal, songs } = input;
  const targetNames = validateMiguUpload(songs);
  const stage = async (step: string, detail?: string) => {
    signal?.throwIfAborted();
    await input.onStep?.(step, detail);
    signal?.throwIfAborted();
  };

  await stage("checking-login");
  try {
    await navigatePlatformPage(page, miguPortalUrl, 20_000, { platform: "ACCOUNT", origin: miguOrigin, guard: () => signal?.throwIfAborted() });
  } catch (error) {
    if (input.passwordLogin) throw Error("MIGU_LOGIN_UNVERIFIED");
    const failure = browserConnectionFailure(error)?.code ??
      (error instanceof Error ? /^ACCOUNT_BROWSER_(DNS_FAILED|PROXY_FAILED|CERTIFICATE_FAILED)$/u.exec(error.message)?.[1] : undefined);
    const detail = failure === "DNS_FAILED" ? "，请检查 DNS" : failure === "PROXY_FAILED" ? "，请检查代理" : failure === "CERTIFICATE_FAILED" ? "，请检查证书" : "";
    throw new MiguPortalError("无法打开咪咕创作者平台" + detail);
  }
  let login: string;
  let checkAuthorization: (() => Promise<void>) | undefined;
  if (input.passwordLogin) {
    const result = await resolveMiguPasswordLogin(page, input.passwordLogin, signal, stage);
    login = result.marker;
    checkAuthorization = result.check;
  } else {
    const readLogin = () => miguPortalLoginMarker(page).catch(() => undefined);
    // The header can appear before the account identifiers in the sidebar.
    const marker = await pollMigu(signal, 10_000, async () => {
      const value = await readLogin();
      return value?.startsWith("creator:") ? value : undefined;
    }) ?? await readLogin();
    if (marker === undefined) throw new MiguPortalError("咪咕平台账号" + input.accountName + "未登录，请先在账号管理登录缓存登录状态");
    login = marker;
  }
  const strictLoginCheck = input.passwordLogin ? async () => {
    await checkAuthorization?.();
    await verifyMiguCreator(page, login, signal);
  } : undefined;
  const portal = miguPage(page, login, signal, input.beforeFileUpload, strictLoginCheck);
  const maskedAccount = input.verifyLogin && input.passwordLogin ? await readMiguMaskedAccount(page) : undefined;
  await input.verifyLogin?.(login, portal.verifyAccount, maskedAccount);
  await portal.verifyAccount();

  await stage("opening-audio-upload");
  if (strictLoginCheck) await portal.verifyAccount();
  await openMiguDrafts(portal);
  const existing = await scanMiguDrafts(portal, targetNames);
  if (existing.matches.length) throw new MiguPortalError("咪咕已有同名音频草稿，请在官网核对后再发布");

  await uploadMiguAudio(portal, songs.map(song => song.audioPath), () => stage("uploading-audio"), () => {
    // Credential changes affect future logins after the first file leaves the local batch.
    checkAuthorization = undefined;
    input.onAudioHandoff?.();
  });
  await openMiguDrafts(portal);
  const uploaded = await scanMiguDrafts(portal, targetNames);
  const byTitle = new Map(uploaded.matches.map(row => [miguName(row.name), row]));
  if (uploaded.matches.length !== targetNames.size || byTitle.size !== targetNames.size) {
    throw new MiguPortalError("咪咕未能在音频列表逐首确认本批上传，请在官网核对");
  }
  const pages = new Set(uploaded.matches.map(row => row.pageNumber));
  if (pages.size !== 1) throw new MiguPortalError("咪咕本批音频跨页，无法安全核对发布勾选");
  await showMiguDraftPage(portal, uploaded.view.pageNumber, uploaded.matches[0].pageNumber);
  const names = songs.map(song => byTitle.get(miguName(song.title))!.name);
  const verifyBatch = () => verifyMiguMaterialTargets(portal, names, uploaded.view.total);

  const lyrics = songs.flatMap(song => song.lyricsPath === null ? [] : [song.lyricsPath]);
  if (lyrics.length) {
    await stage("uploading-lyrics");
    await uploadMiguMaterial(portal, "歌词", lyrics, verifyBatch);
  }
  await stage("uploading-cover");
  await uploadMiguMaterial(portal, "封面", songs.map(song => song.coverPath), verifyBatch);

  await stage("selecting-template");
  await portal.verifyAccount();
  await verifyBatch();
  await selectMiguDrafts(portal, names);
  await clickMigu(portal, miguDraftArea(page).locator(".footer-selection .audio-publish-btn:visible").filter({ hasText: exactText("去发布") }),
    "找不到咪咕「去发布」");
  const template = await selectMiguTemplate(portal, input.template);
  await template.verify();
  await verifyMiguSelection(portal, names);

  const anchors = new Map<string, MiguDraftHandle>();
  try {
    for (const name of names) {
      const row = await miguControl(portal, miguDraftRow(page, name), "咪咕本批音频未能逐首定位");
      anchors.set(name, await row.elementHandle({ timeout: 2_000 }));
    }
    await stage("submitting");
    await portal.verifyAccount();
    await verifyMiguSelection(portal, names);
    await template.verify();
    const observation = await observeMiguConfirmation(template.submit);
    let result: MiguPortalResult;
    try {
      try {
        await clickMigu(portal, template.submit, "咪咕未确认提交操作，请在官网核对");
      } catch (error) {
        if (signal?.aborted || page.isClosed() || await template.submit.count() !== 0) throw error;
      }
      await stage("reconciling");
      result = await waitMiguOutcomes(portal, songs.map(song => ({ title: song.title, fileName: basename(song.audioPath) })), observation);
    } finally {
      await stopMiguConfirmation(observation);
    }
    if (!result.failedTitles.length) return result;

    try {
      await stage("cleaning-failed");
      if (await miguAgreementRequired(portal)) return missingMiguCleanup(result);
      await closeMiguResult(portal);
      let cleaned = true;
      for (const title of result.failedTitles) {
        const name = byTitle.get(miguName(title))!.name;
        const anchor = anchors.get(name);
        if (!anchor || !await deleteMiguFailure(portal, name, anchor).catch(() => false)) cleaned = false;
      }
      if (!cleaned) return missingMiguCleanup(result);
    } catch {
      return missingMiguCleanup(result);
    }
    return result;
  } finally {
    await Promise.allSettled([...anchors.values()].map(anchor => anchor.dispose()));
  }
}

function missingMiguCleanup(result: MiguPortalResult) {
  const warning = "咪咕发布失败的草稿仍需在官网核对";
  return { ...result, warning: result.warning ? result.warning + "。" + warning : warning };
}
