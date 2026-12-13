import type { Page } from "playwright-core";
import type { AutomationBrowserMode } from "../shared/automation-browser";
import { setBrowserWindowState } from "./browser-window";

const studioPages = new WeakSet<Page>();

export function markQishuiStudioPage(page: Page) {
  if (studioPages.has(page)) return;
  studioPages.add(page);
  page.on("popup", markQishuiStudioPage);
}

export function isQishuiStudioPage(page: Page) {
  return studioPages.has(page);
}

/** Keep the live release form available for the user's later contract and SMS steps. */
export function setQishuiWindowMode(page: Page, mode: AutomationBrowserMode) {
  return setBrowserWindowState(page, mode === "background" ? "minimized" : "maximized");
}
