import type { Page, Route } from "playwright-core";
import { puleOrigin } from "../shared/pule-browser";

type Guard = () => void | Promise<void>;

const staticAsset = /^https:\/\/static\.yourmusic\.fun\/_next\/static\/(?:css\/[a-f0-9]{8,}\.css|chunks\/(?:[\w-]+\/)*[\w-]+-[a-f0-9]{8,}\.js)$/u;
const isPuleEntry = (url: URL) => url.origin === puleOrigin && /^\/(?:(?:home|create)\/?)?$/u.test(url.pathname);
const stylesUnavailable = "PULE_PAGE_STYLES_UNAVAILABLE";
const pageUnavailable = "PULE_CREATE_PAGE_UNAVAILABLE";

function puleEntryState({ assetPattern, wait }: { assetPattern: string; wait: boolean }) {
  const asset = new RegExp(assetPattern, "u");
  const styles = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')]
    .filter(link => asset.test(link.href));
  // Chromium can leave an empty CSSStyleSheet on a failed cross-origin link.
  const oversizedHomeIcon = [...document.querySelectorAll('a[href="/home"] svg.w-4, a[href="/home"] svg.w-5')]
    .some(icon => icon.getBoundingClientRect().width > 96);
  const missingStyles = styles.some(link => !link.sheet || link.sheet.disabled) || styles.length > 0 && oversizedHomeIcon;
  if (missingStyles) return wait ? false : "missing-styles";

  const area = document.querySelector("#creation-area");
  const visible = (element: Element | undefined | null) => {
    if (!element || element.getAttribute("aria-hidden") === "true") return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  };
  const customModeVisible = [...document.querySelectorAll('[role="tab"]')].some(element =>
    element.textContent?.trim() === "自定义模式" && visible(element));
  const loginVisible = [...document.querySelectorAll('aside button[aria-haspopup="dialog"]')]
    .some(element => /^登录\s*[·•]\s*更多$/u.test(element.getAttribute("aria-label") ?? "") && visible(element));
  // The creation area may stay hidden until the user or task selects custom mode.
  const ready = document.readyState !== "loading" && (/^\/create\/?$/u.test(location.pathname)
    ? customModeVisible || loginVisible || visible(area)
    : [...document.querySelectorAll('a[href="/create"]')].some(visible));
  return ready ? "ready" : wait ? false : "loading";
}

/** Restore official assets on the login and creation pages without changing the account profile. */
export async function repairPuleEntryDisplay(page: Page, guard: Guard = () => undefined) {
  const current = new URL(page.url());
  if (!isPuleEntry(current)) return;

  const ready = async () => {
    const result = await page.waitForFunction(
      puleEntryState, { assetPattern: staticAsset.source, wait: true }, { timeout: 12_000 },
    ).catch(error => {
      if (error instanceof Error && error.name === "TimeoutError") return undefined;
      throw error;
    });
    await result?.dispose();
    return !!result;
  };

  await guard();
  if (await ready()) return;
  await guard();
  const recoveryUrl = new URL(page.url());
  const redirectedHome = current.pathname === "/" && /^\/home\/?$/u.test(recoveryUrl.pathname);
  if (!isPuleEntry(recoveryUrl) || recoveryUrl.href !== current.href && !redirectedHome) return;

  const session = await page.context().newCDPSession(page);
  const useOfficialOrigin = async (route: Route) => {
    const request = route.request();
    if (request.method() !== "GET" || !isPuleEntry(new URL(page.url())) ||
        !["stylesheet", "script"].includes(request.resourceType())) return route.fallback();
    const asset = new URL(request.url());
    const location = new URL(asset.pathname, puleOrigin).href;
    await route.fallback({ url: location });
  };
  let routed = false;
  try {
    await session.send("Network.enable");
    await session.send("Network.setCacheDisabled", { cacheDisabled: true });
    await session.send("Network.setBypassServiceWorker", { bypass: true });
    await page.route(staticAsset, useOfficialOrigin);
    routed = true;
    await guard();
    if (page.url() !== recoveryUrl.href) return;
    await page.reload({ waitUntil: "commit", timeout: 12_000 }).catch(error => {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    });
    await guard();
    if (!isPuleEntry(new URL(page.url())) || await ready()) return;
    const state = await page.evaluate(puleEntryState, { assetPattern: staticAsset.source, wait: false });
    throw Error(state === "missing-styles" ? stylesUnavailable : pageUnavailable);
  } catch (error) {
    await guard();
    if (error instanceof Error && [stylesUnavailable, pageUnavailable].includes(error.message)) throw error;
    throw Error(pageUnavailable, { cause: error });
  } finally {
    if (routed) await page.unroute(staticAsset, useOfficialOrigin).catch(() => undefined);
    await session.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => undefined);
    await session.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => undefined);
    await session.detach().catch(() => undefined);
  }
}
