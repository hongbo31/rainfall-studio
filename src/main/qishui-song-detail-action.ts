import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";

type Guard = () => void;
const detailActionControl = 'button, a[href], [role="button"], [role="link"]';

export function qishuiSongDetailEditor(details: Locator) {
  const name = /^(?:打开\s*)?编辑器/u;
  return details.getByRole("button", { name }).or(details.getByRole("link", { name }))
    .or(details.locator(detailActionControl).filter({ hasText: /^\s*(?:打开\s*)?编辑器\s*[›»→>]?\s*$/u }))
    .filter({ visible: true });
}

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
    let reason = "QISHUI_SONG_DETAIL_ACTION_NOT_FOUND";
    do {
      guard();
      try {
        await dismissBookmarkReminder(page, guard);
        const count = await button.count();
        if (count === 1 && await button.isVisible() && await button.isEnabled()) {
          await dismissSurvey?.();
          await verifyTarget?.();
          guard();
          const action = await button.evaluateAll((nodes, { activateCovered, control }) => {
            const [element] = nodes;
            if (nodes.length > 1) return { state: "AMBIGUOUS" } as const;
            if (!element) return { state: "NOT_FOUND" } as const;
            if (!(element instanceof HTMLElement) || !element.matches(control)) return { state: "UNRECOGNIZED" } as const;
            if (element.closest(':disabled, [aria-disabled="true"], [inert], [aria-hidden="true"]') ||
              element.getAttribute("data-ready") === "false") return { state: "NOT_READY" } as const;
            element.scrollIntoView({ block: "nearest", inline: "nearest" });
            const { x, y, width, height } = element.getBoundingClientRect();
            if (width <= 0 || height <= 0) return { state: "NOT_READY" } as const;
            const points = [.5, .25, .75].flatMap(horizontal => [.5, .25, .75].map(vertical =>
              ({ x: width * horizontal, y: height * vertical })));
            const hitAt = (point: { x: number; y: number }) => document.elementFromPoint(x + point.x, y + point.y);
            const point = points.find(position => element.contains(hitAt(position)));
            if (point) return { state: "POINTER", point } as const;
            // A floating panel can cover the entire button. Never activate through a modal.
            const hasModal = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], .semi-modal-mask')]
              .some(dialog => dialog.checkVisibility({ visibilityProperty: true }) && dialog.getClientRects().length > 0);
            if (hasModal) return { state: "MODAL_BLOCKED" } as const;
            if (!points.some(position => !!hitAt(position))) return { state: "POINTER_BLOCKED" } as const;
            if (activateCovered) {
              element.click();
              return { state: "ACTIVATED" } as const;
            }
            return { state: "COVERED_BLOCKED" } as const;
          }, { activateCovered: blockedSince !== undefined && performance.now() - blockedSince >= 800, control: detailActionControl });
          if (action.state === "ACTIVATED") return;
          if (action.state === "POINTER") {
            await verifyTarget?.();
            guard();
            reason = "QISHUI_SONG_DETAIL_ACTION_POINTER_BLOCKED";
            await button.click({ position: action.point, timeout: 800, noWaitAfter: true });
            return;
          }
          reason = `QISHUI_SONG_DETAIL_ACTION_${action.state}`;
          blockedSince = action.state === "COVERED_BLOCKED" ? blockedSince ?? performance.now() : undefined;
        } else {
          blockedSince = undefined;
          reason = count > 1 ? "QISHUI_SONG_DETAIL_ACTION_AMBIGUOUS" :
            count === 0 ? "QISHUI_SONG_DETAIL_ACTION_NOT_FOUND" : "QISHUI_SONG_DETAIL_ACTION_NOT_READY";
        }
      } catch (error) {
        guard();
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
      await delay(200);
    } while (performance.now() < deadline);
    await recordBrowserStep("wait", "error", "song-detail-action-diagnostic", { target, code: reason });
    throw Error(unavailable);
  });
}
