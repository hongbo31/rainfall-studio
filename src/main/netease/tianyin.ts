import type { Locator, Page } from "playwright-core";
import { neteasePage } from "./session";

export type TianyinWriter = { name: string; style: string; code?: string };

const tianyinHome = "https://music.163.com/st/tianyin";

const writerItemSelector = '[data-log*="btn_web_aisong_lyric_writer_item"]';
const writerPanelSelector = '[data-log*="mod_web_aisong_lyric_writer_item"]';
const generateSelector = '[data-log*="btn_web_aisong_lyric_entry"]';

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
  if (!page.url().startsWith(tianyinHome)) {
    await page.goto(tianyinHome, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(3000);
  }
}

/** 首页 → AI作词 面板（左侧导航点「首页」，再点创作框里的「AI作词」）。 */
export async function enterTianyinWriterPage(page: Page) {
  await gotoHome(page);
  await page.getByText("首页", { exact: true }).first().click({ timeout: 6000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
  const composer = page.locator("textarea").first();
  await composer.waitFor({ state: "visible", timeout: 20_000 }).catch(() => undefined);
}

/** 「AI作词」旁边的作词人按钮（下拉容器前面的那个 button）。 */
function writerPill(page: Page): Locator {
  return page.locator("button:has(img)").filter({ hasText: /^[^\n]{1,12}$/ }).first();
}

async function openWriterPanel(page: Page) {
  const items = page.locator(writerItemSelector);
  if (await items.count() > 0 && await items.first().isVisible().catch(() => false)) return items;
  await writerPill(page).click({ timeout: 8000 });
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

export async function tianyinStatus(root: string): Promise<TianyinState> {
  const page = await neteasePage(root);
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

export async function openTianyin(root: string) {
  const page = await neteasePage(root);
  await gotoHome(page);
  await page.bringToFront().catch(() => undefined);
  return { url: page.url(), needsLogin: isLoginPage(page.url()) };
}

export async function listTianyinWriters(root: string) {
  const page = await neteasePage(root);
  await enterTianyinWriterPage(page);
  if (await loginVisible(page)) return { needsLogin: true, url: page.url(), writers: [] as TianyinWriter[] };
  const writers = await readTianyinWriters(page);
  return { needsLogin: false, url: page.url(), writers };
}

export async function writeTianyinLyrics(root: string, input: { writer: string; prompt: string }) {
  const page = await neteasePage(root);
  await enterTianyinWriterPage(page);
  if (isLoginPage(page.url())) throw Error("TIANYIN_LOGIN_REQUIRED");

  const items = await openWriterPanel(page);
  const count = await items.count();
  let target: Locator | null = null;
  for (let index = 0; index < count; index += 1) {
    const item = items.nth(index);
    const name = await item.evaluate((node: HTMLElement) =>
      ((node.querySelector("span")?.innerText) || node.querySelector("img")?.getAttribute("alt") || "").trim());
    if (name === input.writer) { target = item; break; }
  }
  if (!target) throw Error("TIANYIN_WRITER_MISSING");
  await target.click({ timeout: 8000 });
  await page.waitForTimeout(800);

  const box = page.locator("textarea").first();
  if (await box.count() === 0) throw Error("TIANYIN_PROMPT_BOX_MISSING");
  await box.click();
  await box.fill(input.prompt);
  await page.waitForTimeout(600);

  const generate = page.locator(generateSelector).first();
  if (await generate.count() === 0) throw Error("TIANYIN_GENERATE_BUTTON_MISSING");
  await generate.click({ timeout: 8000 });

  const copyButton = page.getByText("复制", { exact: false }).first();
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (await copyButton.count() > 0) break;
    await page.waitForTimeout(2500);
  }
  if (await copyButton.count() === 0) throw Error("TIANYIN_RESULT_TIMEOUT");

  await copyButton.click({ timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
  const { clipboard } = await import("electron");
  const readClipboard = clipboard.readText as () => string | Promise<string>;
  const rawClipboard = await Promise.resolve(readClipboard.call(clipboard));
  const fromClipboard = (rawClipboard ?? "").trim();

  const lyrics = fromClipboard || await page.evaluate(() => {
    const blocks = Array.from(document.querySelectorAll<HTMLElement>(
      '[class*="lyric" i], [class*="result" i], pre'));
    const texts = blocks.map(block => (block.innerText || "").trim()).filter(text => text.length > 20);
    texts.sort((a, b) => b.length - a.length);
    return texts[0] ?? "";
  });
  return { lyrics, writer: input.writer };
}