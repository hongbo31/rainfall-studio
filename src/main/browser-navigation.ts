import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright-core";

/** Playwright emits this when a tab or browser closes while an operation is pending. */
export function isBrowserPageClosed(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /(?:target page, context or browser|page|context|browser)\s+(?:has been\s+|was\s+)?closed/i.test(message)
    || /target closed/i.test(message);
}

const dnsErrors = new Set([
  "ERR_NAME_NOT_RESOLVED", "ERR_NAME_RESOLUTION_FAILED", "ERR_DNS_TIMED_OUT", "ERR_DNS_SERVER_FAILED",
]);
const transientProxyErrors = new Set([
  "ERR_PROXY_CONNECTION_FAILED", "ERR_TUNNEL_CONNECTION_FAILED", "ERR_SOCKS_CONNECTION_FAILED",
  "ERR_SOCKS_CONNECTION_HOST_UNREACHABLE",
]);
const proxyConfigurationErrors = new Set([
  "ERR_MANDATORY_PROXY_CONFIGURATION_FAILED", "ERR_NO_SUPPORTED_PROXIES", "ERR_PROXY_AUTH_UNSUPPORTED",
]);

export function chromiumNetError(error: unknown) {
  if (!(error instanceof Error)) return;
  const message = error.cause instanceof Error ? `${error.message}\n${error.cause.message}` : error.message;
  return /\bnet::(ERR_[A-Z0-9_]+)\b/u.exec(message)?.[1];
}

export function browserConnectionFailure(error: unknown) {
  const code = chromiumNetError(error);
  if (!code) return;
  if (dnsErrors.has(code)) return { code: "DNS_FAILED", retry: true } as const;
  if (transientProxyErrors.has(code)) return { code: "PROXY_FAILED", retry: true } as const;
  if (proxyConfigurationErrors.has(code)) return { code: "PROXY_FAILED", retry: false } as const;
  if (code.startsWith("ERR_CERT_") || code === "ERR_SSL_PROTOCOL_ERROR" || code === "ERR_PROXY_CERTIFICATE_INVALID")
    return { code: "CERTIFICATE_FAILED", retry: false } as const;
}

type NavigationPage = Pick<Page, "goto" | "url">;
type NavigationScope = {
  platform: "ACCOUNT" | "PULE" | "SUNO_CN" | "FANQIE";
  origin?: string;
  waitUntil?: "commit" | "domcontentloaded";
  guard: () => void | Promise<void>;
};

/** Retry only a GET to a known entry page, inside its existing browser session. */
export async function navigatePlatformPage(page: NavigationPage, url: string, timeout: number, scope: NavigationScope) {
  const target = new URL(url);
  const official = target.protocol === "https:" && target.origin === scope.origin && !target.username && !target.password;
  const entryPage = page.url();
  const deadline = performance.now() + timeout;
  const navigate = (budget: number) => page.goto(url, { waitUntil: scope.waitUntil ?? "domcontentloaded", timeout: budget });
  const hasSamePage = () => {
    const current = page.url();
    return current === entryPage || /^chrome-error:\/\/chromewebdata\/?$/u.test(current);
  };
  try {
    return await navigate(timeout);
  } catch (error) {
    const failure = browserConnectionFailure(error);
    if (!failure) throw error;
    const classified = Error(`${scope.platform}_BROWSER_${failure.code}`);
    const retryDelay = 200;
    if (!official || !failure.retry || !hasSamePage() || deadline - performance.now() <= retryDelay) throw classified;
    await scope.guard();
    await delay(retryDelay);
    await scope.guard();
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0 || !hasSamePage()) throw classified;
    return navigate(remaining).catch(retryError => {
      const finalFailure = browserConnectionFailure(retryError);
      throw finalFailure ? Error(`${scope.platform}_BROWSER_${finalFailure.code}`) : retryError;
    });
  }
}
