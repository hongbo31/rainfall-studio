import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";

type Guard = () => void;
const detailActionControl = 'button, a[href], [role="button"], [role="link"]';
export const qishuiFullSongReleaseName = /^(?:发行|发布)全曲(?:\s+chevron_right)?$/u;
const releaseEntryReadyTimeout = 60_000;
const releaseEntryStableMs = 2_000;
export const qishuiDetailRetryDelayMs = 5_000;

export async function retryQishuiDetailAction<T>(guard: Guard, target: string, retryable: readonly string[],
  action: (retry: number) => Promise<T>): Promise<T> {
  for (let retry = 0; ; retry++) {
    guard();
    if (retry) {
      await traceBrowserOperation("wait", `song-detail-action-retry-${retry}`, target, qishuiDetailRetryDelayMs, async () => {
        const readyAt = performance.now() + qishuiDetailRetryDelayMs;
        while (performance.now() < readyAt) {
          guard();
          await delay(Math.min(400, Math.max(1, readyAt - performance.now())));
        }
        guard();
      });
    }
    try {
      return await action(retry);
    } catch (error) {
      guard();
      if (retry === 3 || !(error instanceof Error) || !retryable.includes(error.message)) throw error;
    }
  }
}

export async function waitForQishuiReleaseAction(action: Locator, guard: () => void | Promise<void>, target: string,
  timeout = releaseEntryReadyTimeout) {
  let readySince: number | undefined;
  const isReady = async () => {
    const ready = await action.evaluateAll(nodes => {
      if (nodes.length !== 1 || document.readyState !== "complete") return false;
      const [element] = nodes;
      const blocked = ':disabled, [aria-disabled="true"], [aria-busy="true"], [inert], [aria-hidden="true"], [data-ready="false"]';
      const visible = (node: Element) => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        node.getClientRects().length > 0;
      if (element.closest(blocked) || !visible(element)) return false;
      const scope = element.closest('[data-testid="agent-right-workspace"], [class*="detailPanel-"], [role="menu"], .semi-dropdown-menu') ??
        element.closest('[data-testid="agent-song-workspace-footer"]')?.parentElement ??
        element.closest('main, [role="main"]') ?? document.body;
      const loading = '[aria-busy="true"], .semi-spin-spinning, .douyin-music-spin-spinning, .semi-skeleton-active, [data-testid$="-loading"]';
      return ![...scope.querySelectorAll(loading)].some(visible);
    });
    if (!ready) {
      readySince = undefined;
      return false;
    }
    readySince ??= performance.now();
    return performance.now() - readySince >= releaseEntryStableMs;
  };
  await traceBrowserOperation("wait", "release-wait-action-ready", target, timeout, async () => {
    const deadline = performance.now() + timeout;
    do {
      await guard();
      if (await isReady()) {
        await guard();
        return;
      }
      await delay(400);
    } while (performance.now() < deadline);
    throw Error("QISHUI_RELEASE_ENTRY_LOADING_TIMEOUT");
  });
  return isReady;
}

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

type PointerPoint = { x: number; y: number };

function inspectDetailAction(button: Locator, requirePointer: boolean, activateCovered = false, fixedPoint?: PointerPoint) {
  return button.evaluateAll((nodes, { activateCovered, requirePointer, fixedPoint, control }) => {
    const [element] = nodes;
    if (nodes.length > 1) return { state: "AMBIGUOUS" } as const;
    if (!element) return { state: "NOT_FOUND" } as const;
    if (!(element instanceof HTMLElement) || !element.matches(control)) return { state: "UNRECOGNIZED" } as const;
    if ((requirePointer && window !== window.top) ||
      element.closest(':disabled, [aria-disabled="true"], [aria-busy="true"], [inert], [aria-hidden="true"], [data-ready="false"]') ||
      !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return { state: "NOT_READY" } as const;
    if (!fixedPoint) element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const { x, y, width, height } = element.getBoundingClientRect();
    if (width <= 0 || height <= 0) return { state: "NOT_READY" } as const;
    const ratios = [.5, .25, .75, .15, .85];
    const points = fixedPoint ? [fixedPoint] : ratios.flatMap(horizontal => [.5, .25, .75].map(vertical =>
      ({ x: x + width * horizontal, y: y + height * vertical })));
    const hitAt = (point: PointerPoint) => document.elementFromPoint(point.x, point.y);
    const point = points.find(position => {
      const hit = hitAt(position);
      return !!hit && element.contains(hit) && hit.closest(control) === element;
    });
    const pointer = point && { state: "POINTER" as const, point, position: { x: point.x - x, y: point.y - y } };
    if (pointer && !requirePointer) return pointer;
    const hasModal = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], .semi-modal-mask')]
      .some(dialog => !dialog.closest('[aria-hidden="true"], [inert]') &&
        dialog.checkVisibility({ visibilityProperty: true }) && dialog.getClientRects().length > 0);
    if (hasModal) return { state: "MODAL_BLOCKED" } as const;
    if (pointer) return pointer;
    if (!points.some(position => !!hitAt(position))) return { state: "POINTER_BLOCKED" } as const;
    if (activateCovered) {
      element.click();
      return { state: "ACTIVATED" } as const;
    }
    return { state: "COVERED_BLOCKED" } as const;
  }, { activateCovered, requirePointer, fixedPoint, control: detailActionControl });
}

export async function verifiedQishuiActionPoint(page: Page, button: Locator, stillCurrent: () => Promise<boolean | undefined>) {
  const action = await inspectDetailAction(button, true);
  if (action.state !== "POINTER") return;
  const { point } = action;
  await page.mouse.move(point.x, point.y);
  if (await stillCurrent() && await qishuiActionPointHits(button, point)) return point;
}

export const qishuiActionPointHits = async (button: Locator, point: PointerPoint) =>
  (await inspectDetailAction(button, true, false, point)).state === "POINTER";

export async function clickQishuiSongDetailAction(page: Page, button: Locator, guard: Guard, timeout: number,
  unavailable: string, target: string,
  { dismissSurvey, verifyTarget, isReady, beforeReleaseClick, verifiedPointer = Boolean(beforeReleaseClick) }: {
    dismissSurvey?: () => Promise<void>; verifyTarget?: () => Promise<void>; isReady?: () => Promise<boolean>;
    beforeReleaseClick?: () => Promise<void>; verifiedPointer?: boolean;
  } = {}) {
  await traceBrowserOperation("click", target, target, timeout, async () => {
    const deadline = performance.now() + timeout;
    let blockedSince: number | undefined;
    let reason = "QISHUI_SONG_DETAIL_ACTION_NOT_FOUND";
    do {
      guard();
      try {
        await dismissBookmarkReminder(page, guard);
        const count = await button.count();
        if (count === 1 && await button.isVisible() && await button.isEnabled() && (!isReady || await isReady())) {
          await dismissSurvey?.();
          await verifyTarget?.();
          guard();
          const action = await inspectDetailAction(button, verifiedPointer,
            !verifiedPointer && blockedSince !== undefined && performance.now() - blockedSince >= 800);
          if (action.state === "ACTIVATED") return;
          if (action.state === "POINTER") {
            await verifyTarget?.();
            if (isReady && !await isReady()) {
              await delay(200);
              continue;
            }
            guard();
            reason = "QISHUI_SONG_DETAIL_ACTION_POINTER_BLOCKED";
            if (verifiedPointer) {
              const { x, y } = action.point;
              const pointStillHits = async () => {
                await verifyTarget?.();
                if (isReady && !await isReady()) return false;
                const verified = await inspectDetailAction(button, true, false, action.point);
                reason = `QISHUI_SONG_DETAIL_ACTION_${verified.state}`;
                return verified.state === "POINTER";
              };
              await page.mouse.move(x, y);
              if (!await pointStillHits()) {
                await delay(200);
                continue;
              }
              guard();
              await beforeReleaseClick?.();
              // Re-check after the checkpoint without a Locator click re-scrolling or adding a border offset.
              if (!await pointStillHits()) {
                await delay(200);
                continue;
              }
              guard();
              try {
                await page.mouse.click(x, y);
              } catch (error) {
                throw Error(beforeReleaseClick ? "QISHUI_RELEASE_CLICK_UNCONFIRMED" : "QISHUI_EDITOR_OPEN_UNCONFIRMED", { cause: error });
              }
              return;
            }
            await button.click({ position: action.position, timeout: 800, noWaitAfter: true });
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
