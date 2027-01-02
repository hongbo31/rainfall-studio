import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import type { NeteaseCredits, NeteaseTemplate } from "../../shared/netease-album";
import { navigatePlatformPage } from "../browser-navigation";
import { AlbumControls, neteaseSongUpload, normalize, officialStudio, visible } from "./album-controls";
import { selectedAlbum, selectNeteaseAlbum } from "./album-selection";
import { polishNeteaseNote, uploadNeteaseSongs, verifyNeteaseSongs, type NeteaseTrack } from "./album-songs";

const submitted = /^(?:作品提交成功|歌曲提交成功|作品已提交成功)$/u;
const authorizationTitle = /^(?:版权授权类型|授权协议)$/u;
const failed = "网易云：官网页面已变化或操作超时，请核对当前步骤。";
// Each batch gets a dedicated tab. Never attribute a different tab's old success page to it.
const pendingReceipts = new WeakMap<Page, { authorization: string; musician: string }>();

function batchRoute(page: Page) {
  if (!officialStudio(page)) return false;
  const url = new URL(page.url());
  const entry = new URL(neteaseSongUpload);
  const albumPath = entry.pathname.slice(0, entry.pathname.lastIndexOf("/") + 1);
  return url.pathname.startsWith(albumPath) && !url.searchParams.has("rejectSongId") && !url.searchParams.has("commitId");
}

async function studioName(page: Page) {
  const profile = page.locator(".musician-topbar-profile:visible .username:visible");
  const names = (await profile.allTextContents()).map(normalize);
  if (names.length > 1) throw Error("当前登录身份不唯一，请核对网易音乐人窗口。");
  return names[0] ?? "";
}

function pageError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/^[\p{Script=Han}][\p{Script=Han}a-zA-Z0-9，。、：！…（）「」&/ ]{1,98}$/u.test(message)) return Error("网易云：" + message);
  return Error(failed);
}

async function verifyBatch(ui: AlbumControls, body: Locator, tracks: NeteaseTrack[], mismatch: string) {
  const cells = body.locator("tr:visible td:first-child");
  const remaining = new Set(tracks.map(track => normalize(track.title)));
  const table = body.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," ant-table-wrapper ")][1]');
  const pagination = (await table.count() ? table : ui.main).locator(".ant-pagination:visible");
  const nextPage = pagination.locator(".ant-pagination-next:visible:not(.ant-pagination-disabled):not([aria-disabled=true])");
  await ui.wait(async () => !!await cells.count(), mismatch);
  while (remaining.size) {
    await ui.idle();
    const titles = (await cells.allTextContents()).map(normalize);
    if (!titles.length || titles.some(title => !remaining.delete(title))) throw Error(mismatch);
    if (!remaining.size) break;
    if (await nextPage.count() !== 1) throw Error(mismatch);
    await ui.click(nextPage, "未能读取下一页歌曲。");
    await ui.wait(async () => {
      const first = (await cells.allTextContents())[0];
      return !!first && normalize(first) !== titles[0];
    }, mismatch);
  }
  if (await nextPage.count()) throw Error(mismatch);
}

async function reviewEarnings(ui: AlbumControls, tracks: NeteaseTrack[]) {
  const body = ui.main.locator(".ant-table-tbody:visible");
  const earnings = visible(ui.main.getByText(/^(?:收益设置|您上传的歌曲可获得收益)$/u));
  // The already-enrolled appreciation-only screen has no track table or switches.
  const notice = ui.main.locator("h3:visible").filter({ hasText: /^您上传的歌曲可获得收益$/u })
    .locator("xpath=following-sibling::div[1]").filter({ has:ui.page.getByText("加入音乐人赞赏计划", { exact:true }) })
    .filter({ hasText:/你已加入音乐人赞赏计划，发布的歌曲默认开启赞赏入口/u });
  const noticeOnly = async () => await notice.count() === 1 &&
    !await ui.main.locator('table, .ant-table, form:visible, input:visible, [role=switch]:visible, [role=checkbox]:visible, .ant-checkbox:visible, .ant-radio:visible, .ant-alert-error:visible').count() &&
    !!await visible(ui.main.getByText("上一步", { exact:true })).count();
  await ui.wait(async () => !!await earnings.count() && (!!await body.count() || await noticeOnly()),
    "收益设置加载失败，请检查官网当前表单提示。", 60_000);
  await ui.idle();
  if (await body.count()) await verifyBatch(ui, body, tracks, "收益设置中的歌曲与当前批次不一致，请核对。");
  else if (!await noticeOnly()) throw Error("收益页出现新选项，请核对。");
  // Keep the official revenue settings intact. Never opt the user into extra distribution or agreements.
  const next = ui.main.getByRole("button", { name:"下一步", exact:true });
  await ui.ready(next, "未确认收益页的下一步入口。");
  ui.guard();
  await next.press("Enter", { timeout:5000 });
}

function authorizationCard(main: Locator, name: string) {
  return main.locator('[class*="cardWrapper--"]:visible, [role=radio]:visible')
    .filter({ has: main.page().getByText(name, { exact: true }) });
}

async function chosen(card: Locator) {
  if (await card.count() !== 1) return false;
  return card.evaluate(node => node.getAttribute("aria-checked") === "true" ||
    Array.from(node.classList).some(value => /^checked(?:--|$)/u.test(value)) ||
    !!node.querySelector('input[type=radio]:checked'));
}

async function selectAuthorization(ui: AlbumControls, template: NeteaseTemplate, tracks: NeteaseTrack[]) {
  const { main } = ui;
  const card = authorizationCard(main, template.authorization);
  await ui.ready(visible(main.getByText("版权授权类型", { exact: true })), "官网未显示版权授权类型，请核对作品是否符合授权条件。", 45_000);
  await ui.idle();
  await ui.ready(card, "官网没有与风格模板一致的授权类型，请核对作品和账号资格。");
  if (!await chosen(card)) await ui.click(card.getByText(template.authorization, { exact: true }), "未能选择对应的版权授权类型。");
  await ui.wait(async () => await chosen(card) &&
    !!await visible(main.getByText("授权协议", { exact: true })).count() &&
    !!await main.locator('input[type=checkbox].ant-checkbox-input').count(), "未能确认授权选项或官网协议加载状态。");
  await ui.idle();
  // Check after React has rebuilt the agreements for the new selection. Never click any agreement.
  await delay(500);
  ui.guard();
  if (!await chosen(card)) throw Error("官网授权类型发生变化，请在窗口中核对。");
  const songs = main.locator(".ant-table-tbody:visible").filter({ has: ui.page.locator('[class*="songName--"]') });
  if (await songs.count()) await verifyBatch(ui, songs, tracks, "授权页的歌曲与当前批次不一致，请人工核对。");
  const agreements = main.locator(".mc-protocol-checkbox-group:visible,.ant-checkbox-group:visible:not(.mc-protocol-checkbox-group *)");
  await ui.ready(agreements.first(), "官网尚未展示待阅读的授权协议。");
  // Bring only the first agreement into view. Reading, opting in and signing belong to the account owner.
  ui.guard();
  await agreements.first().scrollIntoViewIfNeeded({ timeout: 5000 });
  const boxes = agreements.locator('input[type=checkbox]');
  await ui.wait(async () => !!await boxes.count() && await chosen(card), "请在官网核对授权卡片和对应的协议。");
  return boxes.count();
}

export async function prepareNeteaseAlbum(page: Page, template: NeteaseTemplate, tracks: NeteaseTrack[],
  cover: () => Promise<string>, progress: (message: string) => void, guard: () => void,
  beforeUpload?: () => Promise<void>, credits?: NeteaseCredits, captureIdle?: () => Promise<void>): Promise<void> {
  pendingReceipts.delete(page);
  const names = new Set(tracks.map(track => normalize(track.title)));
  if (!tracks.length || tracks.length > 50 || names.has("") || names.size !== tracks.length)
    throw Error("网易云：每批需要 1 到 50 首名称唯一的歌曲。");
  if (template.ai === "是" && (!template.aiTool || template.aiTool === "其他" && !template.otherAiTool?.trim()))
    throw Error("网易云：请在风格模板中补全 AI 工具。");
  if (template.language !== "纯音乐" && tracks.some(track => !track.lyrics.trim()))
    throw Error("网易云：请为每首非纯音乐作品提供同名歌词文件。");
  const ui = new AlbumControls(page, guard);
  try {
    guard();
    progress("打开网易音乐人普通专辑上传页");
    const response = await navigatePlatformPage(page, neteaseSongUpload, 45_000, {
      platform: "ACCOUNT", origin: new URL(neteaseSongUpload).origin, guard,
    });
    if (response && !response.ok()) throw Error("普通专辑上传页加载失败。");
    await ui.idle();
    const target = new URL(page.url());
    if (target.pathname !== new URL(neteaseSongUpload).pathname || !batchRoute(page))
      throw Error("页面已转入其他作品或历史草稿，请在官网核对。");
    await ui.ready(visible(ui.main.getByText(/^(?:点击或将歌曲文件拖到此处上传|点击或将歌曲文件拖到此处上传歌曲)$/u)),
      "请核对网易音乐人后台权限、登录状态和上传入口。", 45_000);
    const musician = await studioName(page);
    const checkMusician = async () => {
      ui.guard();
      if (!batchRoute(page)) throw Error("官网窗口已离开本批普通专辑，请在官网核对。");
      if (musician && musician !== await studioName(page)) throw Error("音乐人身份发生变化，请核对登录账号。");
    };
    progress("核对普通专辑");
    await selectNeteaseAlbum(ui, template, cover);
    progress("上传歌曲并等待官网处理");
    const repair = await uploadNeteaseSongs(ui, template, tracks, progress, async () => {
      await checkMusician();
      await beforeUpload?.();
      await checkMusician();
    }, credits, checkMusician, captureIdle);
    await polishNeteaseNote(ui, template, tracks, progress);
    await ui.idle();
    await verifyNeteaseSongs(ui, template, tracks, progress, repair);
    if (!await selectedAlbum(ui, template.album)) throw Error("上传过程中专辑已变化，请在官网核对。");
    await checkMusician();
    const next = visible(ui.main.getByRole("button", { name: "下一步", exact: true }));
    await ui.click(next, "歌曲信息尚未就绪，请核对官网必填项。");
    progress("核对收益设置和本批歌曲");
    await reviewEarnings(ui, tracks);
    progress("核对版权授权类型，等待本人阅读并确认官网协议");
    const count = await selectAuthorization(ui, template, tracks);
    await checkMusician();
    if (await visible(ui.main.getByText(submitted)).count()) throw Error("签约前已存在成功提示，请核对当前作品。");
    pendingReceipts.set(page, { authorization:template.authorization, musician });
    progress(`请本人在官网逐份核对 ${count} 项协议并完成签约`);
  } catch (error) {
    guard();
    throw pageError(error);
  }
}

export async function neteaseSubmitted(page: Page): Promise<boolean> {
  const batch = pendingReceipts.get(page);
  if (!batch || !batchRoute(page)) return false;
  const { main } = new AlbumControls(page, () => undefined);
  const success = visible(main.getByText(submitted));
  return await success.count() === 1 &&
    !await success.locator('xpath=ancestor-or-self::form | ancestor-or-self::table | ancestor-or-self::a | ancestor-or-self::button').count() &&
    !await main.locator('form:visible, input[type=file][accept*="audio"][multiple], .ant-spin-spinning:visible, [aria-busy=true]:visible').count() &&
    !await visible(main.getByText(authorizationTitle)).count() &&
    !await smsField(main).count() && await success.count() === 1 &&
    (!batch.musician || batch.musician === await studioName(page)) && batchRoute(page);
}

function smsField(main: Locator) {
  return main.locator('input.mcc-captcha-input-input:visible, input[placeholder="请输入验证码"]:visible');
}

export async function neteaseCodeReady(page: Page, authorization: string): Promise<boolean> {
  const batch = pendingReceipts.get(page);
  if (!authorization || !batch || batch.authorization !== authorization || !batchRoute(page)) return false;
  if (batch.musician && batch.musician !== await studioName(page)) return false;
  const { main } = new AlbumControls(page, () => undefined);
  if (!await visible(main.getByText("授权协议", { exact: true })).count()) return false;
  if (!await chosen(authorizationCard(main, authorization))) return false;
  const boxes = main.locator('.ant-checkbox-group:visible input[type=checkbox], [class*=protocol]:visible input[type=checkbox]');
  if (!await boxes.count() || !await boxes.evaluateAll(nodes => nodes.every(el =>
    el instanceof HTMLInputElement && el.checked && !el.disabled))) return false;
  const field = smsField(main);
  return await field.count() === 1 && await field.isEditable({ timeout: 1500 }) && !await field.inputValue({ timeout: 1500 })
    && batchRoute(page);
}

export async function fillNeteaseCode(page: Page, code: string, authorization: string) {
  if (!/^\d{4,8}$/u.test(code) || !await neteaseCodeReady(page, authorization).catch(() => false))
    throw Error("网易云：请先在官网人工确认所有协议，核对短信验证码输入框和授权类型。");
  const { main, guard } = new AlbumControls(page, () => undefined);
  try {
    // Pin the checked document. A locator alone could resolve again on a new page after navigation.
    const field = await smsField(main).elementHandle({ timeout: 1500 });
    try {
      if (!await neteaseCodeReady(page, authorization)) throw Error();
      guard();
      await field.fill(code, { timeout: 2500 });
      if (await field.inputValue({ timeout: 1500 }) !== code) throw Error();
    } finally {
      await field.dispose();
    }
  } catch { throw Error("网易云：请到官网核对短信验证码输入状态。"); }
}
