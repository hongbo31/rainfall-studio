import type { BrowserContext, Page } from "playwright-core";
import { platformPageUrls } from "../../shared/platform-directory";
import { navigatePlatformPage } from "../browser-navigation";

export type NeteaseSessionState = {
  opened: boolean;
  url: string;
  loggedIn: boolean;
  loginName: string;
};

export const neteaseUploadUrl = "https://music.163.com/st/musician/upload";

export async function openNeteaseUploadPage(page: Page, reuse: boolean, guard: () => void) {
  const scope = { platform: "ACCOUNT", origin: new URL(neteaseUploadUrl).origin, guard } as const;
  const response = reuse ? null : await navigatePlatformPage(page, neteaseUploadUrl, 20_000, scope);
  const missing = response?.status() === 404 || response?.status() === 410 ||
    await page.getByText("很抱歉，你要查找的网页找不到", { exact: true }).first().isVisible();
  if (!missing) {
    if (response && !response.ok()) throw Error("NETEASE_ACTION_UNAVAILABLE");
    return false;
  }
  guard();
  const fallback = await navigatePlatformPage(page, platformPageUrls.netease, 20_000, scope);
  if (fallback && !fallback.ok()) throw Error("NETEASE_ACTION_UNAVAILABLE");
  return true;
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

export async function inspectNeteaseSession(context?: BrowserContext): Promise<NeteaseSessionState> {
  if (!context) return { opened: false, url: "", loggedIn: false, loginName: "" };
  const pages = context.pages().filter(page => !page.isClosed());
  const page = pages.findLast(candidate => isMusicHost(candidate.url()));
  const loggedIn = await readLoggedIn(context);
  return {
    opened: pages.length > 0,
    url: page?.url() ?? "",
    loggedIn,
    loginName: page && loggedIn ? await readLoginName(page) : "",
  };
}
