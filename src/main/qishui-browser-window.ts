import type { Page } from "playwright-core";
import type { AutomationBrowserMode } from "../shared/automation-browser";
import { setBrowserWindowState } from "./browser-window";

/** Keep the live release form available for the user's later contract and SMS steps. */
export function setQishuiWindowMode(page: Page, mode: AutomationBrowserMode) {
  return setBrowserWindowState(page, mode === "background" ? "minimized" : "maximized");
}
