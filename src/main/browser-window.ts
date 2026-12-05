import type { BrowserContext, Page } from "playwright-core";

export const browserMaximizeArgs = ["--start-maximized"];
export const browserViewport = (headless: boolean) => headless ? { width: 1920, height: 1080 } : null;

export async function setBrowserWindowState(page: Page, state: "maximized" | "minimized", preserveMinimized = false) {
  const session = await page.context().newCDPSession(page);
  try {
    const { windowId, bounds } = await session.send("Browser.getWindowForTarget");
    const current = bounds.windowState;
    if (current === state || preserveMinimized && current === "minimized") return;
    const setState = (windowState: typeof current) => session.send("Browser.setWindowBounds", { windowId, bounds: { windowState } });
    if (current === "minimized" || current === "fullscreen" || state === "minimized" && current === "maximized")
      await setState("normal");
    await setState(state);
  } finally {
    await session.detach().catch(() => undefined);
  }
}

const observedContexts = new WeakSet<BrowserContext>();
const sizingPages = new WeakMap<Page, Promise<void>>();

export function sizeOpenedBrowserPage(context: BrowserContext, page: Page) {
  if (!observedContexts.has(context)) return;
  const previous = sizingPages.get(page);
  if (previous) return previous;
  const sizing = setBrowserWindowState(page, "maximized", true).catch(() => undefined);
  sizingPages.set(page, sizing);
  return sizing;
}

export async function observeVisibleBrowserWindows(context: BrowserContext) {
  observedContexts.add(context);
  context.on("page", page => { void sizeOpenedBrowserPage(context, page); });
  await Promise.all(context.pages().map(page => sizeOpenedBrowserPage(context, page)));
}

export async function showBrowserPage(page: Page) {
  // Some Chromium hosts have no window manager. Keep the page usable in that case.
  await setBrowserWindowState(page, "maximized").catch(() => undefined);
  await page.bringToFront();
}
