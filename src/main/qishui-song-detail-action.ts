import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { traceBrowserOperation } from "./browser-step-log";

type Guard = () => void;

export async function dismissBookmarkReminder(page: Page, guard: Guard) {
  const reminder = page.locator(".floating-feedback").filter({ visible: true }).filter({
    has: page.getByText(/^收藏汽水音乐[，,]\s*随时回来创作吧[～~]?$/u),
  });
  if (await reminder.count() !== 1) return;
  const confirm = reminder.getByRole("button", { name: "我知道了", exact: true }).filter({ visible: true });
  const close = reminder.locator('.floating-feedback-close-button[aria-label="关闭"]').filter({ visible: true });
  const button = await confirm.count() === 1 && await confirm.isEnabled() ? confirm : close;
  if (await button.count() !== 1 || !await button.isEnabled()) return;
  guard();
  await button.click({ timeout: 2500 });
  await reminder.waitFor({ state: "hidden", timeout: 2500 });
  guard();
}

export async function clickQishuiSongDetailAction(page: Page, button: Locator, guard: Guard, timeout: number,
  unavailable: string, target: string,
  { dismissSurvey, verifyTarget }: { dismissSurvey?: () => Promise<void>; verifyTarget?: () => Promise<void> } = {}) {
  await traceBrowserOperation("click", target, target, timeout, async () => {
    const deadline = performance.now() + timeout;
    let blockedSince: number | undefined;
    do {
      guard();
      if (await button.count() > 1) throw Error(unavailable);
      try {
        await dismissBookmarkReminder(page, guard);
        if (await button.isVisible() && await button.isEnabled()) {
          await dismissSurvey?.();
          await verifyTarget?.();
          guard();
          const action = await button.evaluateAll((nodes, activateCovered) => {
            const [element] = nodes;
            if (nodes.length !== 1 || !(element instanceof HTMLElement) ||
              !element.matches("button, a[href]") ||
              element.closest(':disabled, [aria-disabled="true"], [inert], [aria-hidden="true"]') ||
              element.getAttribute("data-ready") === "false") return;
            element.scrollIntoView({ block: "nearest", inline: "nearest" });
            const { x, y, width, height } = element.getBoundingClientRect();
            if (width <= 0 || height <= 0) return;
            const points = [.5, .25, .75].flatMap(horizontal => [.5, .25, .75].map(vertical =>
              ({ x: width * horizontal, y: height * vertical })));
            const hitAt = (point: { x: number; y: number }) => document.elementFromPoint(x + point.x, y + point.y);
            const point = points.find(position => element.contains(hitAt(position)));
            if (point) return { point };
            // A floating panel can cover the entire button. Never activate through a modal.
            const hasModal = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], .semi-modal-mask')]
              .some(dialog => dialog.checkVisibility({ visibilityProperty: true }) && dialog.getClientRects().length > 0);
            if (hasModal || !points.some(position => !!hitAt(position))) return;
            if (activateCovered) {
              element.click();
              return { activated: true };
            }
            return { blocked: true };
          }, blockedSince !== undefined && performance.now() - blockedSince >= 800);
          if (action?.activated) return;
          if (action?.point) {
            await verifyTarget?.();
            guard();
            await button.click({ position: action.point, timeout: 800, noWaitAfter: true });
            return;
          }
          blockedSince = action?.blocked ? blockedSince ?? performance.now() : undefined;
        } else {
          blockedSince = undefined;
        }
      } catch (error) {
        guard();
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
      await delay(200);
    } while (performance.now() < deadline);
    throw Error(unavailable);
  });
}
