import { chromium, type BrowserContext } from "playwright-core";
import type { PlatformAccount } from "../shared/platform-accounts";
import type { AutomationBrowserMode } from "../shared/automation-browser";
import { windowsChromiumExecutable } from "../shared/host-executable-paths";
import { fanqieChromeLaunchOptions } from "./fanqie/chrome-executable";
import { browserMaximizeArgs, browserViewport, observeVisibleBrowserWindows } from "./browser-window";

export type AutomationStorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;
export type AutomationTaskProvider = PlatformAccount["provider"] | "migu";
export type AutomationBrowserWindow = { context: BrowserContext; close: () => Promise<void> };

function installedBrowser() {
  const executablePath = process.platform === "win32"
    ? windowsChromiumExecutable("chrome") ?? windowsChromiumExecutable("msedge")
    : undefined;
  return executablePath ? { executablePath } : fanqieChromeLaunchOptions();
}

export function automationBrowserLaunchOptions(mode: AutomationBrowserMode) {
  const headless = mode === "background";
  return {
    ...installedBrowser(), headless, chromiumSandbox: true, timeout: 30_000,
    ...(headless ? {} : { args: browserMaximizeArgs }),
  };
}

/** One launch policy for every isolated browser automation window. */
export async function launchAutomationBrowser(provider: AutomationTaskProvider,
  storageState: AutomationStorageState | undefined, mode: AutomationBrowserMode): Promise<AutomationBrowserWindow> {
  const headless = mode === "background";
  const browser = await chromium.launch(automationBrowserLaunchOptions(mode));
  try {
    const context = await browser.newContext({ storageState, acceptDownloads: true, viewport: browserViewport(headless),
      ...(provider === "yourmusic" || provider === "netease_tianyin" ? { locale: "zh-CN" } : {}) });
    if (!headless) await observeVisibleBrowserWindows(context);
    return { context, close: () => browser.close() };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}
