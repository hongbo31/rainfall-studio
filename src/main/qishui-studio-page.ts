import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { qishuiInstrumentalStyleSuffix, qishuiOrigin, qishuiPromptLimit, qishuiRegions,
  type QishuiStudioInput, type QishuiStudioSettings } from "../shared/qishui";

type Guard = () => void;
type ReleaseProgress = (step: "filling-release" | "waiting-authorization") => void;
const readyTimeout = 25_000;
const releaseDataTimeout = 5 * 60_000;
const authorizationDialogTimeout = 90_000;
const cards = "[data-library-material-id]";
const modeControl = (page: Page) => page.getByTestId("create-mode-buttons");
const authorizationDialog = (page: Page) => page.getByRole("dialog", { name: "歌曲授权确认", exact: true });
const releaseSettingsNav = (page: Page) => page.locator('[data-step-nav] button[data-nav-step="authInfo"]')
  .filter({ hasText: /^\s*发布设置\s*$/u, visible: true });
const regionControl = (page: Page) => page.locator(".semi-form-field")
  .filter({ has: page.locator('label[for="authRegionType"]') }).getByRole("combobox").filter({ visible: true });
const homeLinks = (page: Page) => page.locator('[data-release-slot="homeLinks"]').filter({ visible: true });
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

async function ready(locator: Locator, guard: Guard, code = "QISHUI_STUDIO_CONTROL_CHANGED") {
  return waitFor(guard, async () => {
    if (await locator.count() > 1) throw Error(code);
    if (await locator.isVisible() && await locator.isEnabled()) return locator;
  }, readyTimeout, code);
}

async function click(locator: Locator, guard: Guard, code?: string) {
  await (await ready(locator, guard, code)).click({ timeout: readyTimeout });
  guard();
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

async function setSwitch(control: Locator, checked: boolean, guard: Guard) {
  await ready(control, guard);
  if (await control.isChecked() !== checked) await click(control, guard);
  if (await control.isChecked() !== checked) throw Error("QISHUI_STUDIO_CONTROL_CHANGED");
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
    await setSwitch(auto, false, guard);
    if (!await auto.isVisible()) await click(select, guard, unavailable);
    const option = page.getByTestId(/^model-option-/u).filter({ visible: true }).filter({ has: exactName });
    await click(option, guard, unavailable);
  }
  await waitFor(guard, hasSelection, readyTimeout, unavailable);
}

export async function prepareQishuiCreation(page: Page, input: QishuiStudioInput, settings: QishuiStudioSettings, check: Guard) {
  const guard = () => {
    check();
    if (!studioRoute(page)) throw Error("QISHUI_STUDIO_PAGE_CHANGED");
  };
  const classic = page.getByText("经典创作模式", { exact: true }).filter({ visible: true });
  const login = page.getByText(/^(登录\/注册|登录后创作)$/u).filter({ visible: true });
  const direct = await waitFor(guard, async () => {
    if (await login.count()) throw Error("QISHUI_STUDIO_LOGIN_REQUIRED");
    if (await modeControl(page).isVisible()) return true;
    if (await classic.count() === 1) return false;
  }, readyTimeout, "QISHUI_STUDIO_LOGIN_OR_PAGE_REQUIRED");
  await dismissBookmarkReminder(page, guard);
  if (!direct) await click(classic, guard);
  await ready(modeControl(page), guard);
  await click(page.getByTestId(input.creationMode === "inspiration" ? "inspiration-mode-button" : "advanced-mode-button"), guard);
  const pure = settings.songType === "instrumental";
  const pureSwitch = page.getByTestId("pure-music-switch-toggle").getByRole("switch");
  if (input.creationMode === "inspiration") {
    const inspiration = page.getByPlaceholder(/^输入你的灵感/u);
    await (await ready(inspiration, guard)).fill(input.inspiration);
    await setSwitch(pureSwitch, pure, guard);
  }

  if (input.model) await selectQishuiModel(page, input.model, guard);

  if (input.creationMode === "professional") {
    const style = page.getByTestId("style-prompt-textarea");
    await ready(style, guard);
    const explicitInstrumental = await pureSwitch.isVisible();
    if (explicitInstrumental) await setSwitch(pureSwitch, pure, guard);
    const lyrics = page.getByTestId("lyric-editor").locator('[contenteditable="true"]').filter({ visible: true });
    if (!pure) {
      await (await ready(lyrics, guard)).fill(input.lyrics);
    } else if (await lyrics.count()) {
      await (await ready(lyrics, guard)).fill("");
    }
    const styleText = pure && !explicitInstrumental ? input.style + qishuiInstrumentalStyleSuffix : input.style;
    if (styleText.length > qishuiPromptLimit) throw Error("QISHUI_STYLE_TOO_LONG");
    await (await ready(style, guard)).fill(styleText);
    if (await style.inputValue() !== styleText) throw Error("QISHUI_STUDIO_CONTROL_CHANGED");
    if (!pure) {
      const gender = page.locator('[class*="genderSection-"]')
        .filter({ has: page.getByText("人声性别", { exact: true }) });
      const voice = gender.locator('[class*="genderOption-"], [role="radio"]')
        .filter({ hasText: settings.voice === "male" ? /^男声$/u : /^女声$/u });
      await ready(voice, guard);
      const selected = () => voice.evaluate(node => node.getAttribute("aria-checked") === "true" ||
        (node.getAttribute("class") ?? "").split(/\s+/u).some(name => /^(?:genderOption)?(?:selected|active|checked)(?:[-_]|$)/iu.test(name)));
      if (!await selected()) await click(voice, guard);
      // Some versions render gender as a clickable div with no ARIA state.
      if (await voice.getAttribute("aria-checked") === "false") throw Error("QISHUI_STUDIO_CONTROL_CHANGED");
    }
  }
  return guard;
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
  await ready(page.getByRole("button", { name: "来自PC", exact: true }), guard);
  await waitForPointer(page, submit, guard, "QISHUI_GENERATE_UNAVAILABLE");
  const existing = await readCards(page);
  if (existing.some(row => row.visible && pendingCard(row)) ||
    await page.getByText(/^\d+\/2首歌曲生成中/u).filter({ visible: true }).count())
    throw Error("QISHUI_GENERATION_ALREADY_RUNNING");
  const baseline = new Set(existing.map(row => batchId(row.id)));
  guard();
  await dispatched();
  guard();
  await submit.click({ timeout: readyTimeout });
  let generationBatch: string | undefined;
  let pairIds: string[] | undefined;
  const pair = await waitFor(guard, async () => {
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

export async function openQishuiCandidateRelease(page: Page, candidate: { id: string; title: string },
  guard: Guard, check: Guard, trackPage: (page: Page) => void) {
  const row = page.locator('[data-library-material-id="' + candidate.id + '"]').filter({ visible: true });
  await ready(row, guard, "QISHUI_CANDIDATE_UNAVAILABLE");
  await waitForPointer(page, row, guard, "QISHUI_CANDIDATE_UNAVAILABLE");
  if ((await row.getAttribute("data-title"))?.trim() !== candidate.title) throw Error("QISHUI_CANDIDATE_UNAVAILABLE");
  await click(row, guard, "QISHUI_CANDIDATE_UNAVAILABLE");
  const details = page.locator('[class*="detailPanel-"]').filter({ visible: true })
    .filter({ has: page.getByText("歌曲详情", { exact: true }) })
    .filter({ has: page.locator('[class*="infoTitle-"]').filter({ visible: true })
      .and(page.getByText(candidate.title, { exact: true })) });
  const release = details.getByRole("button", { name: "发行全曲", exact: true })
    .or(details.getByRole("link", { name: "发行全曲", exact: true }))
    .filter({ visible: true });
  await waitFor(guard, async () => {
    if (await release.count() > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
    if (await release.isVisible() && await release.isEnabled()) return true;
  }, readyTimeout, "QISHUI_RELEASE_PAGE_UNVERIFIED");
  await waitForPointer(page, release, guard, "QISHUI_RELEASE_PAGE_UNVERIFIED");
  const popups = new Set<Page>();
  const collectPopup = (popup: Page) => { popups.add(popup); };
  page.on("popup", collectPopup);
  try {
    guard();
    await release.click({ timeout: readyTimeout });
    const targetPage = await waitFor(check, async () => {
      const targets: Page[] = [];
      for (const target of [page, ...popups]) {
        if (!qishuiPage(target)) continue;
        await dismissReleaseNotice(target, check);
        const entry = astraReleaseRoute(target) ? releaseSettingsNav(target) : regionControl(target);
        if (await entry.count() === 1 && await releaseHasTitle(target, candidate.title)) targets.push(target);
      }
      if (targets.length > 1) throw Error("QISHUI_RELEASE_PAGE_AMBIGUOUS");
      return targets[0];
    }, readyTimeout, "QISHUI_RELEASE_PAGE_UNVERIFIED");
    if (targetPage !== page) trackPage(targetPage);
    return targetPage;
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
    if (!qishuiPage(page)) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
  };
  await dismissReleaseNotice(page, guard);
  await waitFor(guard, async () => {
    if (await releaseHasTitle(page, title)) return true;
  }, readyTimeout, "QISHUI_RELEASE_SONG_MISMATCH");
  if (astraReleaseRoute(page)) {
    const settingsNav = releaseSettingsNav(page);
    await ready(settingsNav, guard, "QISHUI_RELEASE_SETTINGS_UNAVAILABLE");
    await waitForPointer(page, settingsNav, guard, "QISHUI_RELEASE_SETTINGS_UNAVAILABLE");
    await click(settingsNav, guard, "QISHUI_RELEASE_SETTINGS_UNAVAILABLE");
  }
  const range = regionControl(page);
  const publish = page.getByRole("button", { name: "发布歌曲", exact: true }).filter({ visible: true });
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
  await waitForPointer(page, publish, guard, "QISHUI_RELEASE_PAGE_UNVERIFIED");
  await assertReleaseOptions(page, settings);
  await assertTitle(page, title);
  await assertPrefilledSongValid(page);
  await click(publish, guard);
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
