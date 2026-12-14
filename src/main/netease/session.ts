import type { BrowserContext, Page } from "playwright-core";

export type NeteaseSessionState = {
  opened: boolean;
  url: string;
  loggedIn: boolean;
  loginName: string;
};

export const neteaseUploadUrl = "https://music.163.com/st/musician/upload";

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
