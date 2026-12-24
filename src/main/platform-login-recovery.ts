import type { BrowserContext, Page } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

type LoginRequest = {
  code: string;
  authenticated: (page: Page) => Promise<boolean>;
  guard: () => void | Promise<void>;
  returnUrl?: string;
  loginUrl?: string;
  waiting?: () => void | Promise<void>;
};
type Recovery = (request: LoginRequest) => Promise<void>;
type Storage = { local: [string, string][]; session: [string, string][] };
type LoginState = Storage & { cookies: Awaited<ReturnType<BrowserContext["cookies"]>> };
const recoveries = new WeakMap<Page, Recovery>();

export function registerPlatformLoginRecovery(page: Page, recover: Recovery) {
  recoveries.set(page, recover);
}

export async function recoverPlatformLogin(page: Page, request: LoginRequest) {
  const recover = recoveries.get(page);
  if (!recover) throw Error(request.code);
  await recover(request);
}

export function hasPlatformLoginRecovery(page: Page) { return recoveries.has(page); }

export async function waitForVerifiedPlatformLogin(page: Page, origin: string, request: LoginRequest,
  timeout = 2 * 60_000, pollMs = 500) {
  const deadline = performance.now() + timeout;
  let verified = false;
  do {
    await request.guard();
    if (page.isClosed()) break;
    const sameOrigin = page.url().startsWith(origin + "/");
    if (sameOrigin && await request.authenticated(page).catch(() => false)) {
      if (verified && page.url().startsWith(origin + "/")) {
        await request.guard();
        return;
      }
      verified = true;
    } else verified = false;
    await delay(pollMs);
  } while (performance.now() < deadline);
  await request.guard();
  throw Error(request.code);
}

const readState = (page: Page, origin: string) => page.evaluate(expected => {
  if (window !== window.top || location.origin !== expected) return null;
  return { local: Object.entries(localStorage), session: Object.entries(sessionStorage) };
}, origin);

export async function readPlatformLogin(page: Page, origin: string): Promise<LoginState> {
  const values = await readState(page, origin);
  if (!values) throw Error("ACCOUNT_LOGIN_ORIGIN_CHANGED");
  const host = new URL(origin).hostname;
  const cookies = (await page.context().cookies()).filter(cookie => {
    const domain = cookie.domain.replace(/^\./u, "");
    return domain === host || cookie.domain.startsWith(".") && host.endsWith("." + domain);
  });
  if (!page.url().startsWith(origin + "/")) throw Error("ACCOUNT_LOGIN_ORIGIN_CHANGED");
  return { ...values, cookies };
}

export async function restorePlatformLogin(page: Page, origin: string, state: LoginState,
  guard: LoginRequest["guard"], returnUrl?: string) {
  // A temporary origin-bound document updates site storage without resetting other origins or IndexedDB.
  const context = page.context();
  const bridge = await context.newPage();
  try {
    const url = origin + "/.rainfall-session/" + randomUUID();
    await bridge.route(url, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await bridge.goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 });
    await guard();
    await context.addCookies(state.cookies);
    await bridge.evaluate(({ origin, local }) => {
      if (location.origin !== origin) throw Error("ACCOUNT_LOGIN_ORIGIN_CHANGED");
      for (const [key, value] of local) localStorage.setItem(key, value);
    }, { origin, local: state.local });
  } finally {
    await bridge.close().catch(() => undefined);
  }
  await guard();
  if (page.url().startsWith(origin + "/")) {
    await page.evaluate(({ origin, session }) => {
      if (location.origin !== origin) throw Error("ACCOUNT_LOGIN_ORIGIN_CHANGED");
      for (const [key, value] of session) sessionStorage.setItem(key, value);
    }, { origin, session: state.session });
  }
  if (returnUrl && new URL(returnUrl).origin === origin && !page.isClosed()) {
    // Use an origin-bound navigation in this tab before the provider reads sessionStorage.
    if (!page.url().startsWith(origin + "/") && state.session.length) {
      const route = origin + "/.rainfall-session/" + randomUUID();
      const fill = async () => {
        await page.route(route, intercepted => intercepted.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
        await page.goto(route, { waitUntil: "domcontentloaded", timeout: 10_000 });
        await page.evaluate(({ origin, session }) => {
          if (location.origin !== origin) throw Error("ACCOUNT_LOGIN_ORIGIN_CHANGED");
          for (const [key, value] of session) sessionStorage.setItem(key, value);
        }, { origin, session: state.session });
      };
      try { await fill(); } finally { await page.unroute(route).catch(() => undefined); }
    }
    await guard();
    await page.goto(returnUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
  }
}
