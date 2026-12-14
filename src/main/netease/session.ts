import { chromium, type BrowserContext, type Page } from "playwright-core";
import path from "node:path";
import fs from "node:fs";
import { windowsChromiumExecutable } from "../../shared/host-executable-paths";
import { browserMaximizeArgs } from "../browser-window";

export type NeteaseSessionState = {
  profileDir: string;
  opened: boolean;
  url: string;
  loggedIn: boolean;
  loginName: string;
};

const musicHome = "https://music.163.com/st/musician";
const uploadUrl = "https://music.163.com/st/musician/upload";

let context: BrowserContext | undefined;
let opening: Promise<BrowserContext> | undefined;

function browserExecutable() {
  return process.platform === "win32"
    ? windowsChromiumExecutable("chrome") ?? windowsChromiumExecutable("msedge")
    : undefined;
}

function profileDirectory(root: string) {
  // 放在固定位置，浏览器版与桌面版共用同一份登录态；数据根不可用时退回数据根目录。
  const local = process.env.LOCALAPPDATA;
  const base = local && path.isAbsolute(local) ? path.join(local, "RainfallStudio") : root;
  return path.join(base, "netease-profile-cr");
}

async function launchProfile(profileDir: string) {
  const options = {
    headless: false,
    viewport: null,
    acceptDownloads: true,
    locale: "zh-CN",
    args: browserMaximizeArgs,
  } as const;
  try {
    // 优先用 Rainfall 自带的 Chromium 内核：不与你本机 Edge 的登录会话冲突。
    return await chromium.launchPersistentContext(profileDir, { ...options });
  } catch (bundledError) {
    const executablePath = browserExecutable();
    if (!executablePath) throw bundledError;
    return await chromium.launchPersistentContext(profileDir, { ...options, executablePath });
  }
}

async function ensureContext(root: string) {
  if (context) return context;
  if (opening) return opening;
  opening = (async () => {
    const profileDir = profileDirectory(root);
    fs.mkdirSync(profileDir, { recursive: true });
    const launched = await launchProfile(profileDir);
    context = launched;
    launched.on("close", () => { if (context === launched) context = undefined; });
    return launched;
  })();
  try {
    return await opening;
  } finally {
    opening = undefined;
  }
}

async function firstPage(active: BrowserContext) {
  const pages = active.pages();
  return pages.length ? pages[pages.length - 1] : await active.newPage();
}

function isMusicHost(url: string) {
  try {
    return /(^|\.)music\.163\.com$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

async function readLoggedIn(active: BrowserContext) {
  try {
    const cookies = await active.cookies("https://music.163.com");
    return cookies.some(cookie => cookie.name === "MUSIC_U" && cookie.value.length > 0);
  } catch {
    return false;
  }
}

async function readLoginName(page: Page) {
  try {
    const text = await page.evaluate(() => {
      const node = document.querySelector("[class*=userName], [class*=username], .name, .nickname");
      return node?.textContent?.trim() ?? "";
    });
    return text.slice(0, 40);
  } catch {
    return "";
  }
}

export async function neteaseState(root: string): Promise<NeteaseSessionState> {
  const profileDir = profileDirectory(root);
  if (!context) return { profileDir, opened: false, url: "", loggedIn: false, loginName: "" };
  const pages = context.pages().filter(page => !page.isClosed());
  const page = pages.find(candidate => isMusicHost(candidate.url()));
  if (!page) return { profileDir, opened: true, url: "", loggedIn: await readLoggedIn(context), loginName: "" };
  const loggedIn = await readLoggedIn(context);
  return { profileDir, opened: true, url: page.url(), loggedIn, loginName: loggedIn ? await readLoginName(page) : "" };
}

export async function openNeteaseWindow(root: string) {
  const active = await ensureContext(root);
  const page = await firstPage(active);
  if (!isMusicHost(page.url())) {
    await page.goto(musicHome, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
  }
  await page.bringToFront().catch(() => undefined);
  return neteaseState(root);
}

export async function openNeteaseUploadPage(root: string) {
  const active = await ensureContext(root);
  const page = await firstPage(active);
  await page.goto(uploadUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
  await page.bringToFront().catch(() => undefined);
  return neteaseState(root);
}

export async function closeNeteaseWindow() {
  const active = context;
  context = undefined;
  await active?.close().catch(() => undefined);
}

export async function neteasePage(root: string) {
  const active = await ensureContext(root);
  return firstPage(active);
}
