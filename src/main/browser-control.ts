import { setTimeout as delay } from "node:timers/promises";
import type { ElementHandle, Locator, Page } from "playwright-core";

type Guard = () => void | Promise<void>;
type Point = { x: number; y: number };
type Control = Locator | ElementHandle;

/** Advance only the identified list, menu, or form, including its nearest scroll parent. */
export async function scrollBrowserSearch(scope: Locator) {
  return scope.evaluateAll(nodes => {
    if (nodes.length !== 1 || !(nodes[0] instanceof HTMLElement)) return false;
    const root = nodes[0];
    if (!root.getClientRects().length) return false;
    const scroller = document.scrollingElement;
    for (let current: HTMLElement | null = root; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (current !== scroller && !/^(?:auto|scroll|overlay)$/u.test(style.overflowY)) continue;
      if (current.scrollHeight <= current.clientHeight + 1) continue;
      const bounds = root.getBoundingClientRect();
      const bottom = current === scroller ? innerHeight : current.getBoundingClientRect().bottom;
      const available = current === root ? current.scrollHeight : Math.max(0, bounds.bottom - bottom);
      const step = Math.min(available, current.clientHeight * 0.75);
      if (step < 1) return false;
      const previous = current.scrollTop;
      current.scrollTo({ top: previous + step, behavior: "instant" });
      return current.scrollTop > previous;
    }
    return false;
  });
}

function clickPoint(element: Element, previous?: Point): Point | undefined {
  if (window !== window.top || !element.isConnected || element.closest(
    ':disabled, [inert], [aria-disabled="true"], [aria-busy="true"], [data-ready="false"], ' +
    '[data-disabled]:not([data-disabled="false"]), [data-loading="true"]',
  )) return;
  const style = getComputedStyle(element);
  if (style.visibility !== "visible" || style.pointerEvents === "none") return;
  const modal = [...document.querySelectorAll(':modal, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility === "visible").at(-1);
  if (modal && !modal.contains(element)) return;
  const hits = (point: Point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    if (!hit || !element.contains(hit)) return false;
    const inner = hit.closest('button, a, input, select, textarea, [role="button"], [role="link"], [role="menuitem"]');
    return !inner || inner === element || !element.contains(inner) ||
      element instanceof HTMLLabelElement && element.control === inner;
  };
  if (previous) return hits(previous) ? previous : undefined;
  for (const rect of element.getClientRects()) {
    for (const y of [0.5, 0.25, 0.75, 0.1, 0.9]) {
      for (const x of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        const point = { x: rect.x + rect.width * x, y: rect.y + rect.height * y };
        if (hits(point)) return point;
      }
    }
  }
}

/** Only retry discovery, scrolling, and hit-testing. Dispatch a trusted click at most once. */
export async function clickBrowserControl(page: Page, control: Control, options: {
  timeout: number; guard: Guard; searchWithin?: Locator; code?: string; trial?: boolean;
}) {
  const { guard, searchWithin, code = "BROWSER_CONTROL_UNAVAILABLE" } = options;
  const deadline = performance.now() + options.timeout;
  const remaining = () => Math.max(1, deadline - performance.now());
  let scrollAttempts = 0;
  do {
    await guard();
    const locator = "count" in control ? control : undefined;
    const count = locator ? await locator.count() : 1;
    if (count > 1) throw Error(code);
    if (count === 0) {
      if (searchWithin && scrollAttempts < 24) {
        await guard();
        if (await scrollBrowserSearch(searchWithin)) scrollAttempts++;
      }
    } else {
      const handle = locator ? await locator.elementHandle({ timeout: Math.min(200, remaining()) }).catch(error => {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }) : control as ElementHandle;
      if (handle) try {
        const frame = await handle.ownerFrame();
        if (frame && frame !== page.mainFrame()) {
          await guard();
          await handle.click({ timeout: remaining(), trial: options.trial });
          return;
        }
        let point = await handle.evaluate(clickPoint, undefined);
        if (!point) {
          await guard();
          await handle.evaluate(element => {
            if (element instanceof Element)
              element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
          });
          point = await handle.evaluate(clickPoint, undefined);
        }
        if (point) {
          await page.mouse.move(point.x, point.y);
          await guard();
          const sameControl = !locator || await locator.evaluateAll((nodes, original) =>
            nodes.length === 1 && nodes[0] === original, handle);
          if (sameControl && await handle.evaluate(clickPoint, point) && performance.now() < deadline) {
            if (!options.trial) await page.mouse.click(point.x, point.y);
            return;
          }
        }
      } finally {
        if (locator) await handle.dispose().catch(() => undefined);
      }
    }
    if (performance.now() < deadline) await delay(Math.min(150, remaining()));
  } while (performance.now() < deadline);
  await guard();
  throw Error(code);
}
