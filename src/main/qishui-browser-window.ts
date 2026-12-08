import type { Page } from "playwright-core";
import type { AutomationBrowserMode } from "../shared/automation-browser";

/** Keep the live release form available for the user's later contract and SMS steps. */
export async function setQishuiWindowMode(page: Page, mode: AutomationBrowserMode) {
  const session = await page.context().newCDPSession(page);
  try {
    const { windowId, bounds } = await session.send("Browser.getWindowForTarget");
    const minimize = mode === "background";
    if ((bounds.windowState === "minimized") === minimize) return;
    await session.send("Browser.setWindowBounds", { windowId, bounds: {
      windowState: minimize ? "minimized" : "normal",
    } });
  } finally {
    await session.detach().catch(() => undefined);
  }
}
