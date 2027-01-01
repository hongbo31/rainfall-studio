import type { ElementHandle, Locator, Page } from "playwright-core";
import { platformPageUrls } from "../../shared/platform-directory";
import { neteaseLoginUrl } from "../../shared/netease-login";
import { inspectNeteaseSession } from "./session";
import { clickBrowserControl } from "../browser-control";
import { recoverPlatformLogin } from "../platform-login-recovery";

export type TianyinWriter = { name: string; style: string; code?: string };

const tianyinHome = platformPageUrls.netease_tianyin;
const tianyinWriterUrl = tianyinHome + "/ai-lyric";

const writerItemSelector = '[data-log*="btn_web_aisong_lyric_writer_item"]';
const lyricNavSelector = '[data-log*="btn_web_aisong_nav_lyric"]';
const lyricInputSelector = 'textarea[data-log*="btn_web_aisong_lyrics_input_focus"], textarea.ai-lyric-input';

function unavailableNotice(page: Page) {
  return page.getByText(/^网络开小差了[，,]\s*请稍后重试[。！!]?$/u).filter({ visible: true }).first();
}

async function assertTianyinAvailable(page: Page) {
  if (await unavailableNotice(page).isVisible()) throw Error("TIANYIN_SITE_UNAVAILABLE");
}

function clickTianyin(page: Page, locator: Locator | ElementHandle, timeout: number, code?: string,
  guard?: () => void | Promise<void>) {
  return clickBrowserControl(page, locator, {
    timeout, code, searchWithin: page.locator("main:visible"),
    guard: async () => {
      await guard?.();
      await assertTianyinAvailable(page);
      if (await loginVisible(page)) throw Error("TIANYIN_LOGIN_REQUIRED");
    },
  });
}

export type TianyinState = {
  opened: boolean;
  url: string;
  needsLogin: boolean;
  writers: TianyinWriter[];
  checkedAt: string;
  probe?: { text: string; frames: string[] };
};

function isLoginPage(url: string) {
  return /\/login/i.test(url);
}

async function loginVisible(page: Page) {
  if (isLoginPage(page.url())) return true;
  try {
    const flagged = await page.evaluate(() => {
      const text = document.body?.innerText ?? "";
      if (/用户未登录|请先登录|登录后使用/.test(text)) return true;
      return Array.from(document.querySelectorAll("iframe")).some(frame =>
        /login/i.test(frame.getAttribute("src") ?? ""));
    });
    return flagged;
  } catch {
    return false;
  }
}

async function gotoHome(page: Page) {
  const response = await page.goto(tianyinHome, { waitUntil: "domcontentloaded", timeout: 45_000 });
  if (response && response.status() >= 500) throw Error("TIANYIN_SITE_UNAVAILABLE");
  await assertTianyinAvailable(page);
}

function isWriterPage(url: URL) {
  const writerPage = new URL(tianyinWriterUrl);
  return url.origin === writerPage.origin && url.pathname.replace(/\/$/u, "") === writerPage.pathname;
}

function lyricComposer(page: Page) {
  return page.locator(lyricInputSelector).filter({ visible: true }).first();
}

export async function enterTianyinWriterPage(page: Page) {
  await gotoHome(page);
  if (await loginVisible(page)) return;
  if (!isWriterPage(new URL(page.url()))) {
    const nav = page.locator(lyricNavSelector).or(page.getByText("AI作词", { exact: true })).filter({ visible: true }).first();
    await nav.or(unavailableNotice(page)).first().waitFor({ state: "visible", timeout: 15_000 });
    await assertTianyinAvailable(page);
    await clickTianyin(page, nav, 15_000);
    const inlineLogin = page.getByText("请先登录", { exact: true }).filter({ visible: true });
    await Promise.any([
      page.waitForURL(url => isWriterPage(url) || isLoginPage(url.href),
        { waitUntil: "domcontentloaded", timeout: 20_000 }),
      inlineLogin.or(unavailableNotice(page)).first().waitFor({ state: "visible", timeout: 20_000 }),
    ]);
    await assertTianyinAvailable(page);
  }
  if (await loginVisible(page)) return;
  await lyricComposer(page).or(unavailableNotice(page)).first().waitFor({ state: "visible", timeout: 20_000 });
  await assertTianyinAvailable(page);
}

/** 「AI作词」旁边的作词人按钮（下拉容器前面的那个 button）。 */
function writerPill(scope: Page | Locator): Locator {
  return scope.locator('[data-log*="lyricist_select"]')
    .or(scope.locator("button:has(img), [role=button]:has(img)").filter({ hasText: /^[^\n]{1,12}$/ }))
    .filter({ visible: true }).first();
}

async function openWriterPanel(page: Page) {
  const items = page.locator(writerItemSelector);
  if (await items.count() > 0 && await items.first().isVisible().catch(() => false)) return items;
  await clickTianyin(page, writerPill(page), 8000, "TIANYIN_WRITER_MISSING");
  await page.waitForTimeout(900);
  return page.locator(writerItemSelector);
}

export async function readTianyinWriters(page: Page): Promise<TianyinWriter[]> {
  const items = await openWriterPanel(page);
  const count = await items.count();
  const writers: TianyinWriter[] = [];
  for (let index = 0; index < count; index += 1) {
    const item = items.nth(index);
    const parsed = await item.evaluate((node: HTMLElement) => {
      const spans = Array.from(node.querySelectorAll("span"))
        .map(span => (span.innerText || "").trim())
        .filter(Boolean);
      const img = node.querySelector("img");
      const name = spans[0] || img?.getAttribute("alt") || "";
      const style = spans.slice(1).join(" ");
      let code = "";
      const raw = node.getAttribute("data-log") ?? "";
      const match = raw.match(/"s_cid"\s*:\s*"([^"]+)"/);
      if (match) code = match[1];
      return { name, style, code };
    });
    if (parsed.name && parsed.name.length <= 20) writers.push(parsed);
  }
  const deduped = writers.filter((writer, index) =>
    writers.findIndex(other => other.name === writer.name) === index);
  await page.keyboard.press("Escape").catch(() => undefined);
  return deduped;
}

export async function tianyinStatus(page?: Page): Promise<TianyinState> {
  if (!page || page.isClosed()) return { opened: false, url: "", needsLogin: false, writers: [], checkedAt: new Date().toISOString() };
  const url = page.url();
  const probe = await page.evaluate(() => {
    const text = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    const frames = Array.from(document.querySelectorAll("iframe")).map(frame => frame.getAttribute("src") ?? "");
    return { text, frames };
  }).catch(() => ({ text: "", frames: [] as string[] }));
  if (!url.startsWith(tianyinHome)) {
    return { opened: false, url, needsLogin: false, writers: [], checkedAt: new Date().toISOString(), probe };
  }
  const needsLogin = await loginVisible(page);
  return {
    opened: true, url, needsLogin,
    writers: [], checkedAt: new Date().toISOString(), probe,
  };
}

export async function openTianyin(page: Page) {
  if (!(await inspectNeteaseSession(page.context())).loggedIn) {
    await page.goto(neteaseLoginUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.bringToFront().catch(() => undefined);
    return { url: page.url(), needsLogin: true };
  }
  await gotoHome(page);
  await page.bringToFront().catch(() => undefined);
  return { url: page.url(), needsLogin: await loginVisible(page) };
}

export async function listTianyinWriters(page: Page) {
  await enterTianyinWriterPage(page);
  if (await loginVisible(page)) return { needsLogin: true, url: page.url(), writers: [] as TianyinWriter[] };
  const writers = await readTianyinWriters(page);
  return { needsLogin: false, url: page.url(), writers };
}

function tianyinRetryButtons(page: Page) {
  return page.locator('xpath=//span[text()="重试"]');
}

function readTianyinResult(page: Page, prompt: string) {
  return tianyinRetryButtons(page).evaluateAll((buttons, prompt) => {
    const visible = (node: HTMLElement) => node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === "visible";
    const stamp = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}:\d{2}$/u;
    const resultCards = Array.from(document.querySelectorAll<HTMLElement>("time, span, div, p")).flatMap(node => {
      if (node.children.length) return [];
      const at = node.textContent?.trim() ?? "";
      if (!stamp.test(at) || !visible(node)) return [];
      let card = node.parentElement;
      for (let depth = 0; card && depth < 4; depth++, card = card.parentElement) {
        const title = Array.from(card.querySelectorAll<HTMLElement>("span, div, p, strong"))
          .filter(element => !element.children.length && visible(element) &&
            !!(element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING))
          .map(element => element.textContent?.trim() ?? "")
          .find(text => !!text && !stamp.test(text) && text.length <= 200);
        if (title) return [{ title, at, container: card, depth }];
      }
      return [];
    });
    // The submitted document appears as a user message before its answer card.
    const compact = (text: string | null) => text?.replace(/\s+/gu, "") ?? "";
    const expected = compact(prompt);
    const echoes: HTMLElement[] = [];
    for (const element of document.querySelectorAll<HTMLElement>("div, p, span, blockquote")) {
      if (!expected || compact(element.textContent) !== expected || !visible(element) ||
          element.closest("[contenteditable]") || element.querySelector("textarea") ||
          resultCards.some(card => card.container.contains(element) || element.contains(card.container))) continue;
      if (echoes.at(-1)?.contains(element)) echoes.pop();
      echoes.push(element);
    }
    // A failed response from an earlier prompt can still have a visible retry action.
    const lastEcho = echoes.at(-1);
    const retryIndex = lastEcho ? buttons.findLastIndex(button =>
      !!(lastEcho.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      !button.closest('nav, aside, [contenteditable], [aria-disabled="true"], :disabled') &&
      visible(button as HTMLElement)) : -1;
    const cards = resultCards.map(({ title, at, depth, container }) => ({
      title, at, depth, precedingPrompts: echoes.filter(echo =>
        !!(echo.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING)).length,
    }));
    const copyButtons = Array.from(document.querySelectorAll<HTMLElement>("button, [role=button], span"))
      .filter(node => node.innerText.trim() === "复制" && visible(node));
    let panel: { titles: string[]; lyrics: string } | undefined;
    for (const button of copyButtons) {
      let pane = button.parentElement;
      for (let depth = 0; pane && pane !== document.body && depth < 7; depth++, pane = pane.parentElement) {
        const scope = pane;
        if (resultCards.some(card => scope.contains(card.container))) break;
        if (!pane.innerText.includes("去作歌") || pane.querySelectorAll("textarea").length > 1) continue;
        const editors = Array.from(pane.querySelectorAll<HTMLElement>(
          'textarea, [contenteditable]:not([contenteditable=false]), pre, [class*="lyric-content" i], [class*="lyricContent" i]'));
        const candidates = editors.filter(visible).map(node =>
          (node instanceof HTMLTextAreaElement ? node.value : node.innerText).trim())
          .filter(text => text.length >= 8 && !text.includes("去作歌"));
        const lyrics = candidates.sort((a, b) => b.length - a.length)[0] ?? "";
        const outsideControls = (node: HTMLElement) => visible(node) && !node.closest("button, [role=button]") &&
          !node.contains(button) && !editors.some(editor => editor.contains(node));
        const lines = Array.from(pane.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,span,div,p"))
          .filter(node => outsideControls(node) && !node.innerText.includes("\n") &&
            (node.matches("h1,h2,h3,h4,h5") || !!(node.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)))
          .map(node => node.innerText.trim()).filter(Boolean);
        const titles = Array.from(pane.querySelectorAll<HTMLInputElement>("input")).filter(outsideControls)
          .map(input => input.value.trim()).filter(Boolean);
        const panelTitles = [...titles, ...lines];
        panel = { titles: panelTitles, lyrics };
        if (lyrics && cards.some(card => panelTitles.includes(card.title))) return { cards, echoCount: echoes.length, panel, retryIndex };
      }
    }
    return { cards, echoCount: echoes.length, panel, retryIndex };
  }, prompt);
}

function tianyinCardTime(stamp: string) {
  // Tianyin displays result timestamps in China Standard Time, without a timezone suffix.
  const [year, month, day, hour, minute, second] = stamp.split(/[-/:\s]+/u).map(Number);
  return Date.UTC(year, month - 1, day, hour - 8, minute, second);
}

export async function writeTianyinLyrics(page: Page, input: { writer: string; prompt: string }, beforeSubmit?: () => Promise<void>,
  guard: () => void | Promise<void> = () => undefined) {
  const recoverLogin = (returnUrl: string) => recoverPlatformLogin(page, {
    code: "TIANYIN_LOGIN_REQUIRED", guard, returnUrl,
    authenticated: async candidate => !await loginVisible(candidate) &&
      (await candidate.getByPlaceholder(/^说说你的想法或故事/u).filter({ visible: true }).first().isVisible() ||
       await lyricComposer(candidate).isVisible()),
  });
  await gotoHome(page);
  if (await loginVisible(page)) await recoverLogin(tianyinHome);

  const box = page.getByPlaceholder(/^说说你的想法或故事/u).filter({ visible: true }).first();
  const fillPrompt = async () => {
    await box.or(unavailableNotice(page)).first().waitFor({ state: "visible", timeout: 20_000 });
    await assertTianyinAvailable(page);
    await box.fill(input.prompt, { timeout: 20_000 });
  };
  try {
    await fillPrompt();
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    if (!await loginVisible(page)) {
      if (await box.count() === 0) throw Error("TIANYIN_PROMPT_BOX_MISSING", { cause: error });
      throw error;
    }
    await recoverLogin(tianyinHome);
    await fillPrompt();
  }

  const composer = box.locator('xpath=ancestor::*[.//*[self::button or @role="button"][normalize-space(.)="生成"]][1]');
  const generate = composer.getByRole("button", { name: "生成", exact: true }).filter({ visible: true });
  if (await generate.count() === 0) throw Error("TIANYIN_GENERATE_BUTTON_MISSING");

  const writerName = page.getByText(input.writer, { exact: true });
  const writerMenu = page.getByText("选择词人", { exact: true }).filter({ visible: true })
    .locator("xpath=ancestor::*").filter({ has: writerName }).last();
  const writerOption = page.locator(writerItemSelector).filter({ has: writerName })
    .or(writerMenu.getByText(input.writer, { exact: true })).filter({ visible: true }).first();
  await clickTianyin(page, writerPill(composer), 8000, "TIANYIN_WRITER_MISSING");
  await clickTianyin(page, writerOption, 8000, "TIANYIN_WRITER_MISSING");

  const before = await readTianyinResult(page, input.prompt);
  const cardKey = (card: { title: string; at: string }) => JSON.stringify([card.title, card.at]);
  const previousCards = new Set(before.cards.map(cardKey));
  await beforeSubmit?.();
  await guard();
  const submittedAt = Math.floor(Date.now() / 1000) * 1000;
  await clickTianyin(page, generate, 8000, "TIANYIN_GENERATE_BUTTON_MISSING");
  try {
    await page.waitForURL(url => isWriterPage(url) || isLoginPage(url.href), { waitUntil: "load", timeout: 45_000 });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    if (!await loginVisible(page)) throw Error("TIANYIN_RESULT_TIMEOUT", { cause: error });
  }

  const deadline = Date.now() + 240_000;
  let currentCard = "";
  let clickCount = 0;
  let nextClickAt = 0;
  let previousLyrics = "";
  let oldPanel = before.panel;
  let retryCount = 0;
  let clickedRetry: ElementHandle | undefined;
  while (Date.now() < deadline) {
    await guard();
    // After dispatch, recover only the writer's result page and keep the original correlation.
    if (await loginVisible(page)) await recoverLogin(tianyinWriterUrl);
    const { cards, echoCount, panel, retryIndex } = await readTianyinResult(page, input.prompt);
    const latest = cards.findLast(card => card.precedingPrompts === echoCount &&
      echoCount > before.echoCount && tianyinCardTime(card.at) >= submittedAt && !previousCards.has(cardKey(card)));
    // A click may leave the old failure on screen during the next render.
    if (clickedRetry && (latest || retryIndex < 0 || !await clickedRetry.isVisible())) {
      await clickedRetry.dispose();
      clickedRetry = undefined;
    }
    if (!latest && echoCount > before.echoCount && retryIndex >= 0 && !clickedRetry) {
      if (retryCount >= 3) throw Error("TIANYIN_RETRY_EXHAUSTED");
      const retry = await tianyinRetryButtons(page).nth(retryIndex).elementHandle({ timeout: 1000 });
      try {
        await clickTianyin(page, retry, Math.min(8000, Math.max(1, deadline - Date.now())), "TIANYIN_BROWSER_ACTION_FAILED", guard);
      } catch (error) {
        await retry.dispose();
        throw error;
      }
      retryCount++;
      clickedRetry = retry;
    }
    if (!latest && panel?.lyrics) oldPanel = panel;
    const key = latest ? cardKey(latest) : "";
    if (key !== currentCard) {
      currentCard = key;
      clickCount = 0;
      nextClickAt = 0;
      previousLyrics = "";
    }

    const matchingPanel = latest && panel?.titles.includes(latest.title) ? panel : undefined;
    if (latest && matchingPanel?.lyrics && matchingPanel.lyrics !== oldPanel?.lyrics) {
      if (matchingPanel.lyrics === previousLyrics) return { title: latest.title, lyrics: matchingPanel.lyrics, writer: input.writer };
      previousLyrics = matchingPanel.lyrics;
    } else {
      previousLyrics = "";
      const sameTitleAsOld = latest && oldPanel?.titles.includes(latest.title);
      if (latest && (!matchingPanel || sameTitleAsOld && matchingPanel.lyrics === oldPanel?.lyrics) &&
          Date.now() >= nextClickAt) {
        let card = page.getByText(latest.at, { exact: true }).filter({ visible: true });
        for (let level = 0; level <= latest.depth; level++) card = card.locator("xpath=..");
        card = card.filter({ has: page.getByText(latest.title, { exact: true }) });
        if (await card.count() === 1) {
          const title = card.getByText(latest.title, { exact: true }).filter({ visible: true });
          const target = clickCount % 2 === 1 && await title.count() === 1 ? title : card;
          await target.click({ timeout: Math.min(3000, Math.max(1, deadline - Date.now())) }).catch((error: unknown) => {
            if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
          });
          clickCount++;
          nextClickAt = Date.now() + 3500;
        }
      }
    }
    await page.waitForTimeout(1250);
  }
  throw Error("TIANYIN_RESULT_TIMEOUT");
}
