import assert from "node:assert/strict";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = buildSync({
  stdin: {
    contents: `export { PlatformBrowserSessions } from './src/main/browser-accounts';
      export { fanqieBrowserFailureCode } from './src/main/fanqie/browser-errors';
      export { fanqieCatalogError } from './src/main/fanqie/catalog-session';
      export { planExecutionMessage } from './src/renderer/plan-execution-labels';
      export { receivePuleWave } from './src/main/pule-wav-transfer';
      export { platformAccountLoginUrl } from './src/shared/platform-directory';`,
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), import.meta.dirname,
);
const { PlatformBrowserSessions, fanqieBrowserFailureCode, fanqieCatalogError, planExecutionMessage,
  receivePuleWave, platformAccountLoginUrl } = compiled.exports;
const account = { id: "89cef175-b098-4dca-a6cf-a08a64e2e640", provider: "netease" };
const officialUrl = platformAccountLoginUrl(account.provider);

function navigationFailure(code) {
  return Error(`page.goto: net::${code} at ${officialUrl}`);
}

function loginFixture(errors, afterFailure = () => {}) {
  let current = "about:blank";
  const calls = [];
  const page = {
    url: () => current,
    isClosed: () => false,
    async goto(url, options) {
      calls.push({ url, options });
      const error = errors.shift();
      if (error) {
        current = afterFailure() ?? "chrome-error://chromewebdata/";
        throw error;
      }
      current = url;
      return null;
    },
    async bringToFront() {},
  };
  const context = { pages: () => [page], on: () => {} };
  const sessions = new PlatformBrowserSessions(os.tmpdir(), async () => context);
  return { calls, open: (url = officialUrl, guard = () => {}) => sessions.open(account, url, guard) };
}

test("a confirmed DNS failure retries only the configured login URL on the same page", async () => {
  const fixture = loginFixture([navigationFailure("ERR_NAME_NOT_RESOLVED")]);
  await fixture.open();
  assert.deepEqual(fixture.calls.map(call => call.url), [officialUrl, officialUrl]);
  assert.equal(fixture.calls[0].options.timeout, 20_000);
  assert.ok(fixture.calls[1].options.timeout > 0 && fixture.calls[1].options.timeout < 20_000);
});

test("repeated proxy failures return a bounded diagnostic without a third navigation", async () => {
  const fixture = loginFixture([navigationFailure("ERR_PROXY_CONNECTION_FAILED"), navigationFailure("ERR_TUNNEL_CONNECTION_FAILED")]);
  await assert.rejects(fixture.open(), { message: "ACCOUNT_BROWSER_PROXY_FAILED" });
  assert.equal(fixture.calls.length, 2);
});

test("a failed certificate is reported without navigating again", async () => {
  const fixture = loginFixture([navigationFailure("ERR_CERT_DATE_INVALID")]);
  await assert.rejects(fixture.open(), { message: "ACCOUNT_BROWSER_CERTIFICATE_FAILED" });
  assert.equal(fixture.calls.length, 1);
});

test("a changed workspace prevents a navigation retry", async () => {
  let changed = false;
  const fixture = loginFixture([navigationFailure("ERR_DNS_TIMED_OUT")], () => { changed = true; });
  await assert.rejects(fixture.open(officialUrl, () => {
    if (changed) throw Error("WORKSPACE_CHANGED");
  }), { message: "WORKSPACE_CHANGED" });
  assert.equal(fixture.calls.length, 1);
});

test("a navigation that left the original page cannot be retried", async () => {
  const fixture = loginFixture([navigationFailure("ERR_NAME_NOT_RESOLVED")], () => "https://example.test/login");
  await assert.rejects(fixture.open(), { message: "ACCOUNT_BROWSER_DNS_FAILED" });
  assert.equal(fixture.calls.length, 1);
});

test("only a configured login URL is eligible for a retry", async () => {
  const fixture = loginFixture([navigationFailure("ERR_NAME_NOT_RESOLVED")]);
  await assert.rejects(fixture.open(new URL("/other", officialUrl).href), { message: "ACCOUNT_BROWSER_DNS_FAILED" });
  assert.equal(fixture.calls.length, 1);
});

test("Fanqie recognizes Chromium DNS timeouts through its existing public code", () => {
  const error = Error("FANQIE_WINDOW_FAILED", { cause: navigationFailure("ERR_DNS_TIMED_OUT") });
  assert.equal(fanqieBrowserFailureCode(error), "FANQIE_BROWSER_DNS_FAILED");
});

test("account IPC and music plan details display actionable network messages", () => {
  const accountError = fanqieCatalogError(Error("ACCOUNT_BROWSER_DNS_FAILED"));
  assert.equal(accountError.code, "ACCOUNT_BROWSER_DNS_FAILED");
  assert.match(accountError.message, /DNS/);
  assert.match(planExecutionMessage("PULE_BROWSER_DNS_FAILED"), /谱乐.*DNS/);
  assert.match(planExecutionMessage("SUNO_CN_BROWSER_PROXY_FAILED"), /苏诺.*代理/);
});

test("Fanqie keeps the avatar provider's network error instead of labeling it a catalog read", () => {
  for (const code of ["HTTP_ADDRESS_REJECTED", "HTTP_DNS_FAILED", "HTTP_TLS_FAILED", "HTTP_CONNECT_TIMEOUT"]) {
    const result = fanqieCatalogError(Error(code));
    assert.equal(result.code, code);
    assert.match(result.message, /图像服务/);
  }
});

test("proxy configuration failures preserve the browser context for manual recovery", async () => {
  const fixture = loginFixture([navigationFailure("ERR_PROXY_AUTH_UNSUPPORTED")]);
  await assert.rejects(fixture.open(), { message: "ACCOUNT_BROWSER_PROXY_FAILED" });
  assert.equal(fixture.calls.length, 1);
});

test("a real headless page recovers from a DNS failure using only the same intercepted GET", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const navigations = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (!request.isNavigationRequest() || request.url() !== officialUrl || request.method() !== "GET") return route.abort();
    navigations.push(request.frame());
    if (navigations.length === 1) return route.abort("namenotresolved");
    return route.fulfill({ contentType: "text/html", body: "<title>offline login</title>" });
  });
  const sessions = new PlatformBrowserSessions(os.tmpdir(), async () => context);
  await sessions.open(account, officialUrl, () => {});
  assert.equal(navigations.length, 2);
  assert.equal(navigations[0], navigations[1]);
  assert.equal(context.pages().length, 1);
  assert.equal(await context.pages()[0].title(), "offline login");
});

test("Pule preserves DNS failure only for the WAV GET bound to the original song", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = new URL(platformAccountLoginUrl("yourmusic")).origin;
  const requestPath = "/api/music/v2/wav/make";
  const songId = "song-paper-receipt";
  const wav = "https://oss.yourmusic.fun/fixture-original.wav";
  const calls = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (request.url() === origin + "/") return route.fulfill({ contentType: "text/html", body: "<title>offline WAV</title>" });
    if (request.url() === origin + requestPath && request.method() === "POST") {
      calls.push([request.method(), request.postDataJSON().songId]);
      return route.fulfill({ json: { code: 200, data: wav } });
    }
    if (request.method() === "GET" && request.url().endsWith(".wav")) {
      calls.push([request.method(), request.url()]);
      return route.abort("namenotresolved");
    }
    return route.abort();
  });
  await page.goto(origin);
  for (const [requestedWave, reason] of [[wav, "PULE_WAV_DNS_FAILED"], [wav + "/other.wav", "PULE_DOWNLOAD_TIMEOUT"]]) {
    calls.length = 0;
    await assert.rejects(receivePuleWave(page, {
      songId, deadline: performance.now() + 500, poll: 25,
      guard: () => {}, receiving: () => {}, save: async () => assert.fail("a failed DNS request has no WAV"),
      click: async () => page.evaluate(async ({ requestPath, requestedWave, songId }) => {
        const response = await fetch(requestPath, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ songId }),
        });
        await response.json();
        await fetch(requestedWave).catch(() => undefined);
      }, { requestPath, requestedWave, songId }),
    }), { message: reason });
    assert.deepEqual(calls, [["POST", songId], ["GET", requestedWave]]);
  }
});
