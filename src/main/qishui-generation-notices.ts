import type { Page } from "playwright-core";

export function qishuiGenerationFailureNotices(page: Page) {
  return page.locator(".semi-notification-notice-error").filter({ visible: true })
    .filter({ has: page.locator(".semi-notification-notice-title").getByText("歌曲生成失败", { exact: true }) });
}
