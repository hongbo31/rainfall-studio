import { basename, extname } from "node:path";
import type { Locator, Page } from "playwright-core";
import { miguBatchLimit, miguErrors, miguOrigin, miguPortalUrl } from "../../shared/migu";
import type { MiguPasswordLogin } from "../../shared/migu-login";
import { readMiguMaskedAccount, resolveMiguPasswordLogin, verifyMiguAuthenticated } from "./password-login";
import { browserConnectionFailure, navigatePlatformPage } from "../browser-navigation";
import { traceBrowserOperation } from "../browser-step-log";
import { hasPlatformLoginRecovery, recoverPlatformLogin } from "../platform-login-recovery";
import {
  clickMigu, exactText, miguControl, miguDialogTimeout, miguDraftArea, miguDraftRow, MiguPortalError, miguName, miguPage, miguPortalLoginMarker, miguText,
  miguPageLoading, miguPortalCreatorId, waitMiguDialogClosed, waitMiguDialogReady,
  openMiguDrafts, pollMigu, scanMiguDrafts, selectMiguDrafts, showMiguDraftPage, verifyMiguMaterialTargets, verifyMiguSelection, waitMigu, waitMiguPortalReady, type MiguPortalPage,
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
  verifyLogin?: (marker: string, recheck: () => Promise<void>, maskedAccount?: string, creatorId?: string) => void | Promise<void>;
  beforeFileUpload?: (paths: readonly string[]) => void | Promise<void>;
  onAudioHandoff?: () => void;
};

const audioTimeout = 5 * 60_000;
const materialTimeout = 2 * 60_000;
const audioRetryRoundLimit = 3;
const audioRetrySettleDelay = 1_000;
const uploadFailed = /(?:失败|请求异常|未找到对应音频)/u;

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
    await traceBrowserOperation("fill", "migu-upload-files", "file-upload-input", 10_000,
      () => target.setInputFiles(paths, { timeout: 10_000 }));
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
  audioDialog?: Locator,
) {
  const names = new Set(files.map(path => miguName(basename(path))));
  let audioRetryRounds = 0;
  let previousRound: { names: Set<string>; checkAfter: number } | undefined;
  let sawBatch = false;
  await waitMigu(portal, "咪咕未确认本批" + label + "上传结果", async () => {
    const results = await table.evaluateAll((rows, { index, audio }) => rows.map(row => {
      const cells = (row as HTMLTableRowElement).cells;
      const retryControls = audio && cells[2] ? [...cells[2].querySelectorAll("span")].filter(span =>
        span.textContent?.trim() === "重新上传" && span.checkVisibility({ checkVisibilityCSS: true })) : [];
      return { filename: cells[0]?.textContent ?? "", status: cells[index]?.textContent ?? "", retryCount: retryControls.length };
    }), { index: resultColumn, audio: Boolean(audioDialog) });
    const named = results.map(row => ({ ...row, name: miguName(row.filename), status: miguText(row.status) }));
    const current = named.filter(row => names.has(row.name));
    if (named.length === names.size && current.length === names.size && new Set(current.map(row => row.name)).size === names.size) {
      sawBatch = true;
      if (current.every(row => ready.test(row.status))) return true;
    }
    // The audio dialog can remove successful rows and close before rendering a final status.
    // The caller must still verify every new draft before proceeding.
    if (audioDialog && sawBatch && await audioDialog.count() === 0) return true;

    const failureMessage = "咪咕" + label + "上传或匹配失败，请在官网核对";
    if (!audioDialog) {
      if (current.some(row => uploadFailed.test(row.status))) throw new MiguPortalError(failureMessage);
      return;
    }

    const settled = (row: typeof current[number]) => ready.test(row.status) || uploadFailed.test(row.status) || row.retryCount > 0;
    const lastRound = previousRound;
    if (lastRound) {
      if (performance.now() < lastRound.checkAfter ||
        current.some(row => lastRound.names.has(row.name) && !settled(row))) return;
      previousRound = undefined;
    }

    const retryRows = current.filter(row => !ready.test(row.status) && row.retryCount === 1 &&
      current.filter(other => other.name === row.name).length === 1);
    if (retryRows.length && audioRetryRounds < audioRetryRoundLimit) {
      await portal.verifyAccount();
      audioRetryRounds++;
      // Freeze this round's rows before the first click. Later failures can join the next round.
      for (const { filename } of retryRows) {
        const retry = table.filter({ has: portal.page.locator("td:first-child").filter({ hasText: exactText(filename.trim()) }) })
          .locator("td:nth-child(3) span:visible").filter({ hasText: exactText("重新上传") });
        if (await retry.count() !== 1) continue;
        try {
          // The delay below observes the retry outcome; the control needs the normal click budget.
          await clickMigu(portal, retry, "咪咕音频上传窗口无法点击「重新上传」");
        } catch (error) {
          portal.guard();
          if (!(error instanceof MiguPortalError)) throw error;
        }
      }
      previousRound = { names: new Set(retryRows.map(row => row.name)), checkAfter: performance.now() + audioRetrySettleDelay };
      return;
    }
    if (current.every(settled) && current.some(row => row.retryCount > 0 || uploadFailed.test(row.status))) {
      if (audioRetryRounds === audioRetryRoundLimit) {
        throw new MiguPortalError(`咪咕音频上传整批已重试 ${audioRetryRoundLimit} 轮，仍有文件未成功，请在官网核对`);
      }
      throw new MiguPortalError(failureMessage);
    }
  }, timeout);
}

async function openMiguAudioUpload(portal: MiguPortalPage) {
  const { page } = portal;
  const uploadPage = page.locator("section.publish-audio-home:visible");
  const pageTab = page.locator(".publish-video-home:visible .publish-switch button.switch-tab:visible")
    .filter({ hasText: exactText("发布音频") });
  const publish = page.locator(".video-menu .head-btn[role=button]:visible").filter({ hasText: exactText("发布作品") });
  await waitMiguDialogReady(portal, "咪咕发布页未加载出音频入口", async () =>
    !!(await uploadPage.count() || await pageTab.count() || await publish.count()));
  if (await uploadPage.count() === 0) {
    if (await pageTab.count()) {
      await clickMigu(portal, pageTab, "无法点击咪咕页面内的「发布音频」标签", miguDialogTimeout);
    } else {
      const trigger = await miguControl(portal, publish, "无法定位咪咕侧栏的「发布作品」按钮", miguDialogTimeout);
      const popupId = await trigger.getAttribute("aria-controls", { timeout: 2_000 });
      if (popupId && !/^[\w:.-]+$/u.test(popupId)) throw new MiguPortalError("无法核对咪咕「发布作品」菜单");
      const menus = page.locator(".el-dropdown-menu:visible");
      const menu = popupId ? menus.and(page.locator(`[id="${popupId}"]`)) : menus;
      const menuItem = menu.locator(".el-dropdown-menu__item:visible").filter({ hasText: exactText("发布音频") });
      if (!popupId || await menu.count() === 0) {
        await clickMigu(portal, trigger, "无法展开咪咕侧栏的「发布作品」菜单", miguDialogTimeout);
      }
      const entry = await waitMigu(portal, "咪咕「发布作品」菜单未显示「发布音频」", async () => {
        if (await miguPageLoading(portal)) return;
        if (await uploadPage.count()) return null;
        if (await pageTab.count()) return pageTab;
        if (await menuItem.count()) return menuItem;
      }, miguDialogTimeout);
      if (entry) await clickMigu(portal, entry, "无法点击确定的咪咕「发布音频」入口", miguDialogTimeout);
    }
  }
  await waitMiguDialogReady(portal, "咪咕未切换到「发布音频」页面", async () => await uploadPage.count() === 1);
  const card = uploadPage.locator(".batch-upload-card").filter({
    has: page.locator(".batch-upload-trigger:visible").filter({ hasText: /^\s*批量上传(?:\s|支持|单次|$)/u }),
  });
  await miguControl(portal, card, "咪咕「发布音频」页面未显示批量上传，请核对账号权限", miguDialogTimeout);
  const input = card.locator("input[type=file][multiple]:enabled:is([accept*='.wav' i],[accept*='.mp3' i],[accept*='.flac' i],[accept*='.ape' i])");
  await miguControl(portal, input, "咪咕批量上传控件未就绪或只接受视频格式", miguDialogTimeout);
  return { card, input };
}

async function uploadMiguAudio(
  portal: MiguPortalPage, files: string[], beforeUpload: () => Promise<void>, onHandoff: () => void,
) {
  const { page } = portal;
  const { card, input } = await openMiguAudioUpload(portal);
  await beforeUpload();
  await setMiguFiles(portal, input, files, "咪咕批量音频上传控件不可用", onHandoff);
  const title = page.locator(".dialog-title").filter({ hasText: /我上传的/u });
  const dialog = page.locator(".batch-audio-upload-dialog:visible").filter({ has: title }).or(
    card.locator(".el-dialog:visible").filter({ has: title })
      .filter({ has: page.locator(".upload-summary") }),
  );
  await waitFileResults(portal, dialog.locator("table.el-table__body tbody tr"), files, 1,
    /^(?:上传成功|上传完成|已上传|成功|完成)(?:[\s·,，]*100%)?$/u, "音频", audioTimeout, dialog);
  if (await dialog.count() === 1) {
    const collapse = dialog.locator("button.collapse-button:visible");
    const close = await collapse.count() ? collapse : dialog.getByRole("button", { name: "Close", exact: true });
    await waitMiguDialogReady(portal, "咪咕音频上传结果窗口尚未就绪", async () => await dialog.count() === 0 || await close.count() === 1);
    if (await dialog.count()) await clickMigu(portal, close, "无法收起咪咕音频上传结果", miguDialogTimeout);
  }
  await waitMiguDialogClosed(portal, dialog, "咪咕音频上传结果窗口尚未关闭");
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
  await clickMigu(portal, menu.locator(".el-dropdown-menu__item:visible").filter({ hasText: exactText(action) }), "找不到咪咕「" + action + "」", miguDialogTimeout);
  const picker = page.locator(".material-upload-dialog:visible").filter({
    has: page.locator(".material-dialog-title").filter({ hasText: exactText(action) }),
  });
  await waitMiguDialogReady(portal, "咪咕「" + action + "」窗口尚未就绪", async () => await picker.count() === 1);
  await verifyBatch();
  await setMiguFiles(portal, area.locator(":scope > input.hidden-input[type=file][multiple]:enabled"), files, "咪咕" + label + "文件控件不可用");
  const results = page.getByRole("dialog", { name: "批量歌词/封面上传", exact: true }).and(page.locator(".material-progress-dialog"));
  await waitFileResults(portal, results.locator("table.el-table__body tbody tr"), files, 2,
    /^(?:成功|匹配成功)$/u, label, materialTimeout);
  const close = results.getByRole("button", { name: "Close", exact: true }).or(results.getByRole("button", { name: "关闭", exact: true }));
  await waitMiguDialogReady(portal, "咪咕" + label + "上传结果窗口尚未就绪", async () => await picker.count() === 0 && await close.count() === 1);
  await clickMigu(portal, close, "无法关闭咪咕" + label + "上传结果", miguDialogTimeout);
  await waitMiguDialogClosed(portal, results, "咪咕" + label + "上传结果窗口尚未关闭");
}

export async function runMiguPortal(page: Page, input: MiguPortalInput): Promise<MiguPortalResult> {
  const reportFailure = async (error: Error) => {
    if (input.signal?.aborted) return;
    try { await input.onFailure?.(page, error); }
    catch { /* Diagnostics must preserve the portal outcome. */ }
  };
  try {
    return await runMiguPortalSteps(page, input, reportFailure);
  } catch (error) {
    if (input.signal?.aborted) throw new DOMException("咪咕发布已停止", "AbortError");
    const failure = error instanceof MiguPortalError || error instanceof Error && Object.hasOwn(miguErrors, error.message)
      ? error : new MiguPortalError("咪咕页面操作中断，请在官网核对当前批次");
    await reportFailure(failure);
    throw failure;
  }
}

async function runMiguPortalSteps(page: Page, input: MiguPortalInput, reportFailure: (error: Error) => Promise<void>): Promise<MiguPortalResult> {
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
  const recoverLogin = async () => {
    await recoverPlatformLogin(page, {
      code: "MIGU_LOGIN_REQUIRED", guard: () => signal?.throwIfAborted(), returnUrl: miguPortalUrl,
      waiting: () => stage("waiting-login"), authenticated: inspectMiguPortalLogin,
    });
    const state = await waitMiguPortalReady(page, signal);
    if (state.state !== "authenticated") throw Error("MIGU_LOGIN_REQUIRED");
    return state.marker;
  };
  if (input.passwordLogin) {
    try {
      const result = await resolveMiguPasswordLogin(page, input.passwordLogin, signal, stage);
      login = result.marker;
      checkAuthorization = result.check;
    } catch (error) {
      if (!hasPlatformLoginRecovery(page) || !(error instanceof Error) ||
          !["MIGU_LOGIN_CHALLENGE_REQUIRED", "MIGU_LOGIN_REJECTED", "MIGU_LOGIN_CREDENTIALS_UNAVAILABLE",
            "MIGU_LOGIN_CREDENTIALS_REQUIRED"].includes(error.message)) throw error;
      login = await recoverLogin();
    }
  } else {
    const state = await waitMiguPortalReady(page, signal);
    await stage("checking-login", state.state === "authenticated" ? "already-authenticated" : "login-required");
    if (state.state === "login" && hasPlatformLoginRecovery(page)) {
      login = await recoverLogin();
    } else if (state.state !== "authenticated") {
      throw new MiguPortalError("咪咕平台账号" + input.accountName + "未登录，请先在账号管理登录缓存登录状态");
    } else login = state.marker;
  }
  let initialCreatorId = await miguPortalCreatorId(page);
  // The authenticated header can precede the creator sidebar. Refresh only
  // before opening the upload form, never after handing over any materials.
  if (input.passwordLogin && !initialCreatorId) {
    initialCreatorId = await pollMigu(signal, 1500, () => miguPortalCreatorId(page));
    if (!initialCreatorId) {
      await checkAuthorization?.();
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      await verifyMiguAuthenticated(page, login, signal);
      initialCreatorId = await pollMigu(signal, 3000, () => miguPortalCreatorId(page));
      if (!initialCreatorId) throw Error("MIGU_IDENTITY_UNVERIFIED");
    }
  }
  const verifyPasswordSession = input.passwordLogin ? async () => {
    await checkAuthorization?.();
    await verifyMiguAuthenticated(page, login, signal);
  } : undefined;
  const portal = miguPage(page, login, signal, input.beforeFileUpload, verifyPasswordSession, initialCreatorId);
  const maskedAccount = input.verifyLogin && input.passwordLogin ? await readMiguMaskedAccount(page) : undefined;
  await input.verifyLogin?.(input.passwordLogin && initialCreatorId ? "creator:" + initialCreatorId : login,
    portal.verifyAccount, maskedAccount, initialCreatorId);
  await portal.verifyAccount();

  await stage("opening-audio-upload");
  if (verifyPasswordSession) await portal.verifyAccount();
  await openMiguAudioUpload(portal);
  await stage("checking-duplicate-titles");
  await openMiguDrafts(portal);
  const existing = await scanMiguDrafts(portal, targetNames);
  if (existing.matches.length) throw new MiguPortalError("咪咕已有同名音频草稿，请在官网核对后再发布");

  await uploadMiguAudio(portal, songs.map(song => song.audioPath), () => stage("uploading-audio"), () => {
    // Credential changes affect future logins after the first file leaves the local batch.
    checkAuthorization = undefined;
    input.onAudioHandoff?.();
  });
  await stage("checking-uploaded-audio");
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
        await clickMigu(portal, template.submit, "咪咕未确认提交操作，请在官网核对", miguDialogTimeout);
      } catch (error) {
        if (signal?.aborted || page.isClosed() || await template.submit.count() !== 0) throw error;
      }
      await stage("reconciling");
      result = await waitMiguOutcomes(portal, songs.map(song => ({ title: song.title, fileName: basename(song.audioPath) })), observation, template.dialog);
    } finally {
      await stopMiguConfirmation(observation);
    }
    const reason = result.warning?.startsWith("咪咕要求确认发布协议") ? "MIGU_AGREEMENT_REQUIRED"
      : result.publishedTitles.length + result.failedTitles.length < songs.length ? "MIGU_OUTCOME_UNKNOWN"
      : result.failedTitles.length ? result.publishedTitles.length ? "MIGU_BATCH_PARTIAL_FAILED" : "MIGU_BATCH_REJECTED"
      : undefined;
    if (reason) await reportFailure(Error(reason));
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
