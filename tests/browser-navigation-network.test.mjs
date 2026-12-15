import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";
import { headlessChromiumOptions, launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = buildSync({
  stdin: {
    contents: `export { PlatformBrowserSessions, accountBrowserDirectory } from './src/main/browser-accounts';
      export { neteaseUploadUrl } from './src/main/netease/session';
      export { listTianyinWriters, writeTianyinLyrics } from './src/main/netease/tianyin';
      export { fanqieBrowserFailureCode } from './src/main/fanqie/browser-errors';
      export { splitFanqieAccountInput } from './src/main/fanqie/account-sessions';
      export { fanqieCatalogError } from './src/main/fanqie/catalog-session';
      export { planExecutionMessage } from './src/renderer/plan-execution-labels';
      export { receivePuleWave } from './src/main/pule-wav-transfer';
      export { accountProviders } from './src/shared/platform-accounts';
      export { platformAccountLoginUrl } from './src/shared/platform-directory';`,
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), import.meta.dirname,
);
const { PlatformBrowserSessions, accountBrowserDirectory, fanqieBrowserFailureCode, fanqieCatalogError, planExecutionMessage,
  receivePuleWave, platformAccountLoginUrl, neteaseUploadUrl, accountProviders, splitFanqieAccountInput, listTianyinWriters, writeTianyinLyrics } = compiled.exports;
const account = { id: "89cef175-b098-4dca-a6cf-a08a64e2e640", provider: "netease" };
const officialUrl = platformAccountLoginUrl(account.provider);

test("Netease publishing and Tianyin keep separate browser profiles, even on the same origin", async t => {
  const project = path.resolve(import.meta.dirname, "..");
  const buildRoot = path.join(path.dirname(project), path.basename(project) + "-build");
  await mkdir(buildRoot, { recursive: true });
  const root = await mkdtemp(path.join(buildRoot, "netease-isolation-"));
  const first = account;
  const second = { ...account, id: randomUUID() };
  const tianyin = { id: randomUUID(), provider: "netease_tianyin" };
  const tianyinUrl = platformAccountLoginUrl(tianyin.provider);
  assert.equal(new URL(tianyinUrl).pathname, "/st/tianyin");
  const byProfile = new Map();
  const sessions = new PlatformBrowserSessions(root, async (profile, provider) => {
    assert.equal(provider, profile === accountBrowserDirectory(root, tianyin.id) ? "netease_tianyin" : "netease");
    const context = await chromium.launchPersistentContext(profile, { ...headlessChromiumOptions(chromium), serviceWorkers: "block" });
    byProfile.set(profile, context);
    try {
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        return url.origin === new URL(officialUrl).origin
          ? route.fulfill({ contentType: "text/html", body: '<p class="nickname">测试音乐人</p>' })
          : route.abort();
      });
      return context;
    } catch (error) {
      await context.close();
      throw error;
    }
  });
  t.after(async () => {
    await sessions.close();
    assert.equal(path.dirname(root), buildRoot);
    await rm(root, { recursive: true, force: true });
  });
  const guard = () => {};
  const profile = row => accountBrowserDirectory(root, row.id);
  const context = row => byProfile.get(profile(row));
  const setLogin = async (row, token) => {
    await context(row).addCookies([{ url: new URL(officialUrl).origin + "/", name: "MUSIC_U", value: token,
      expires: Math.floor(Date.now() / 1000) + 86_400 }]);
    await context(row).pages()[0].evaluate(value => localStorage.setItem("account", value), token);
  };

  await sessions.open(first, officialUrl, guard);
  await setLogin(first, "fixture-first");
  assert.equal((await sessions.neteaseStatus(first.id)).loginState, "valid");
  assert.equal((await sessions.neteaseStatus(second.id)).opened, false);
  assert.equal((await sessions.open(second, officialUrl, guard)).loginState, "unknown");
  assert.equal(await context(second).pages()[0].evaluate(() => localStorage.getItem("account")), null);
  await setLogin(second, "fixture-second");
  const upload = await sessions.open(second, neteaseUploadUrl, guard);
  assert.equal(upload.url, neteaseUploadUrl);
  assert.equal(await context(second).pages().find(page => page.url() === neteaseUploadUrl)
    .evaluate(() => localStorage.getItem("account")), "fixture-second");
  assert.ok(context(first).pages().every(page => page.url() !== neteaseUploadUrl));
  assert.equal(await sessions.readTianyinPage(first.id), undefined);
  await sessions.withTianyinPage(tianyin, guard, async page => {
    assert.equal(page.context(), context(tianyin));
    await page.goto(tianyinUrl);
    assert.equal((await sessions.neteaseStatus(tianyin.id)).loginState, "unknown");
    assert.equal(await page.evaluate(() => localStorage.getItem("account")), null);
    assert.ok(context(first).pages().every(tab => tab.url() !== tianyinUrl));
    await setLogin(tianyin, "fixture-tianyin");
    await assert.rejects(sessions.withTianyinPage(tianyin, guard, async () => assert.fail("reused a busy tab")), /TIANYIN_ACCOUNT_BUSY/);
  });
  // A saved legacy job can still reopen the exact publishing account it was originally bound to.
  await sessions.withTianyinPage(first, guard, async page => {
    await page.goto(tianyinUrl);
    assert.equal(await page.evaluate(() => localStorage.getItem("account")), "fixture-first");
  }, { closeAfterSuccess: true });
  assert.equal(await sessions.readTianyinPage(first.id), undefined);
  assert.equal((await sessions.neteaseStatus(first.id)).loginState, "valid");
  assert.equal((await sessions.readTianyinPage(tianyin.id))?.url(), tianyinUrl);
  assert.equal((await sessions.neteaseStatus(tianyin.id)).loginState, "valid");
  await sessions.closeAccount(first.id);
  assert.equal((await sessions.neteaseStatus(first.id)).opened, false);
  assert.equal((await sessions.neteaseStatus(second.id)).loginState, "valid");
  assert.equal((await sessions.open(first, officialUrl, guard)).loginState, "valid");
  assert.equal(await context(first).pages()[0].evaluate(() => localStorage.getItem("account")), "fixture-first");
  await assert.rejects(sessions.withTianyinPage(tianyin, guard, async () => {
    throw Error("TIANYIN_RESULT_TIMEOUT");
  }, { closeAfterSuccess: true }), /TIANYIN_RESULT_TIMEOUT/);
  assert.equal((await sessions.readTianyinPage(tianyin.id))?.url(), tianyinUrl);
  assert.equal(await sessions.withTianyinPage(tianyin, guard, async () => "已读取", { closeAfterSuccess: true }), "已读取");
  assert.equal((await sessions.neteaseStatus(tianyin.id)).opened, false);
  assert.equal(await sessions.readTianyinPage(tianyin.id), undefined);
  await sessions.withTianyinPage(tianyin, guard, async page => {
    await page.goto(tianyinUrl);
    assert.equal(await page.evaluate(() => localStorage.getItem("account")), "fixture-tianyin");
  });
  assert.equal(byProfile.size, 3);
});

test("Tianyin submits from home and reads the fresh reply even when the old panel stays open", { timeout: 25_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const home = "https://music.163.com/st/tianyin";
  const url = home + "/ai-lyric";
  const opened = [];
  await page.route("**/*", route => {
    const address = route.request().url();
    if (address !== home && address !== url) return route.abort();
    opened.push(address);
    if (address === home) return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<a data-log="btn_web_aisong_nav_lyric" href="/st/tianyin/ai-lyric">AI作词</a>
      <main>
        <textarea placeholder="说说你的想法或故事，一起来创作吧"></textarea>
        <footer><button>AI作词</button><button id="writer"><img alt="">余声</button>
        <button id="send" disabled>生成</button></footer>
      </main>
      <aside hidden><div>选择词人</div><div><span id="option">云疏月</span><span>国风词人</span></div></aside>
      <script>
        const box = document.querySelector('textarea');
        const writer = document.getElementById('writer');
        const menu = document.querySelector('aside');
        const send = document.getElementById('send');
        writer.onclick = () => { if (box.value) menu.hidden = false; };
        document.getElementById('option').onclick = () => {
          writer.lastChild.textContent = '云疏月';
          menu.hidden = true;
          send.disabled = false;
        };
        send.onclick = () => {
          sessionStorage.setItem('submission', JSON.stringify({ prompt: box.value, writer: writer.textContent }));
          location.href = '/st/tianyin/ai-lyric';
        };
      </script>`,
    });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<div data-log="btn_web_aisong_lyric_writer_item" role="button"><span>云疏月</span></div>
      <textarea class="ai-lyric-input"></textarea>
      <div id="cards"><div><p>归途与初雪</p></div><div id="old"><span>眉间落雪</span><span>2020/01/01 11:15:29</span></div></div>
      <section><header><h2>眉间落雪</h2><button>复制</button><button>去作歌</button></header>
      <div contenteditable="true">这是上一次生成的歌词内容</div></section>
      <script>
        document.getElementById('old').onclick = () => { document.body.dataset.oldClicked = 'true'; };
        const submission = JSON.parse(sessionStorage.getItem('submission'));
        if (submission) {
          setTimeout(() => {
            const history = document.getElementById('cards');
            const prompt = document.createElement('div');
            prompt.innerHTML = '<p><span></span></p>';
            prompt.querySelector('span').textContent = submission.prompt;
            history.append(prompt);
            const stamp = new Intl.DateTimeFormat('sv-SE', {
              timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
            }).format(new Date()).replaceAll('-', '/');
            history.insertAdjacentHTML('beforeend', '<div id="answer"><span id="answer-title">山月不知</span><span>' + stamp + '</span></div>');
            document.getElementById('answer').onclick = event => {
              document.body.dataset.cardClicks = String(Number(document.body.dataset.cardClicks || 0) + 1);
              if (event.target.id !== 'answer-title') return;
              document.querySelector('h2').textContent = '山月不知';
              setTimeout(() => {
                document.querySelector('[contenteditable]').innerText = '[Verse1]\\n石阶覆上薄薄的新霜';
              }, 1600);
            };
          }, 2800);
        }
      </script>`,
    });
  });
  const writers = await listTianyinWriters(page);
  assert.equal(writers.writers[0]?.name, "云疏月");
  const output = await writeTianyinLyrics(page, { writer: "云疏月", prompt: "归途与初雪" });
  assert.deepEqual(opened, [home, url, home, url]);
  assert.equal(page.url(), url);
  assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem("submission"))),
    { prompt: "归途与初雪", writer: "云疏月" });
  assert.deepEqual(output, { title: "山月不知", lyrics: "[Verse1]\n石阶覆上薄薄的新霜", writer: "云疏月" });
  assert.deepEqual(await page.evaluate(() => ({ clicks: document.body.dataset.cardClicks, old: document.body.dataset.oldClicked })),
    { clicks: "2", old: undefined });
});

test("all managed platforms allocate an independent browser profile per account", async () => {
  const profiles = [];
  const sessions = new PlatformBrowserSessions(os.tmpdir(), async (profile, provider) => {
    profiles.push({ profile, provider });
    return { on() {}, async close() {} };
  });
  try {
    const accounts = accountProviders.flatMap(provider => [randomUUID(), randomUUID()].map(id => ({ id, provider })));
    const contexts = await Promise.all(accounts.map(({ id, provider }) => sessions.openContext(id, provider)));
    assert.equal(new Set(contexts).size, accounts.length);
    assert.equal(new Set(profiles.map(({ profile }) => profile)).size, accounts.length);
    for (const [index, { id, provider }] of accounts.entries()) {
      assert.deepEqual(profiles[index], { profile: accountBrowserDirectory(os.tmpdir(), id), provider });
      assert.equal(await sessions.openContext(id, provider), contexts[index]);
    }
    assert.equal(profiles.length, accounts.length);
  } finally {
    await sessions.close();
  }
});

test("QQ Music and Kugou accounts keep separate storage even on the same official origin", async t => {
  const project = path.resolve(import.meta.dirname, "..");
  const buildRoot = path.join(path.dirname(project), path.basename(project) + "-build");
  await mkdir(buildRoot, { recursive: true });
  const root = await mkdtemp(path.join(buildRoot, "tme-domain-isolation-"));
  const qq = { id: randomUUID(), provider: "qqmusic" };
  const kugou = { id: randomUUID(), provider: "kugou" };
  const url = platformAccountLoginUrl(qq.provider);
  assert.equal(url, platformAccountLoginUrl(kugou.provider));
  const pages = new Map();
  const sessions = new PlatformBrowserSessions(root, async (profile, provider) => {
    const context = await chromium.launchPersistentContext(profile, { ...headlessChromiumOptions(chromium), serviceWorkers: "block" });
    await context.route("**/*", route => route.request().url() === url
      ? route.fulfill({ contentType: "text/html", body: "<p>平台登录测试</p>" }) : route.abort());
    pages.set(provider, context.pages()[0]);
    return context;
  });
  t.after(async () => {
    await sessions.close();
    assert.equal(path.dirname(root), buildRoot);
    await rm(root, { recursive: true, force: true });
  });
  await sessions.open(qq, url, () => {});
  await pages.get(qq.provider).evaluate(() => {
    localStorage.setItem("activeAccount", "qq-fixture");
    document.cookie = "session=qq-fixture; Path=/";
  });
  await sessions.open(kugou, url, () => {});
  assert.deepEqual(await pages.get(kugou.provider).evaluate(() => [localStorage.getItem("activeAccount"), document.cookie]), [null, ""]);
  await pages.get(kugou.provider).evaluate(() => { document.cookie = "session=kugou-fixture; Path=/"; });
  assert.equal(await pages.get(qq.provider).evaluate(() => document.cookie), "session=qq-fixture");
});

test("Fanqie browser actions require an explicit account ID", () => {
  assert.throws(() => splitFanqieAccountInput({}), /FANQIE_DOWNLOAD_ACCOUNT_REQUIRED/);
  assert.throws(() => splitFanqieAccountInput({ accountId: "wrong-account" }));
  const accountId = randomUUID();
  assert.deepEqual(splitFanqieAccountInput({ accountId, batchId: "fixture-batch" }), {
    accountId, actionInput: { batchId: "fixture-batch" },
  });
});

test("Migu launches the selected account profile in the configured mode", async () => {
  const accountIds = ["89cef175-b098-4dca-a6cf-a08a64e2e640", "789ef25b-84e2-4b73-bb6e-eae5e718ce82"];
  const calls = [];
  let mode = "visible";
  const sessions = new PlatformBrowserSessions(os.tmpdir(), async (profile, provider, headless = false) => {
    calls.push([profile, provider, headless]);
    const page = { url: () => "about:blank", async bringToFront() { calls.push("foreground"); } };
    return { pages: () => [page], on() {}, async close() { calls.push("closed"); } };
  }, undefined, () => mode);
  for (const [index, accountId] of accountIds.entries()) {
    mode = index === 0 ? "visible" : "background";
    await sessions.withMiguPage(accountId, new AbortController().signal, async () => { calls.push("running"); });
  }
  assert.deepEqual(calls, [
    [accountBrowserDirectory(os.tmpdir(), accountIds[0]), "migu", false], "foreground", "running", "closed",
    [accountBrowserDirectory(os.tmpdir(), accountIds[1]), "migu", true], "running", "closed",
  ]);
});

test("Migu background publication keeps the open account window untouched and transfers only Migu login state", async () => {
  const migu = { ...account, provider: "migu" };
  const origin = "https://poke.migu.cn";
  const calls = [];
  let current = "about:blank";
  const loginPage = {
    url: () => current,
    isClosed: () => false,
    async goto(url) { current = url; },
    async bringToFront() { calls.push("login foreground"); },
    async evaluate(callback, value) {
      if (value === origin) return [["miguSession", "fixture"]];
    },
  };
  const cookies = [{ domain: ".migu.cn", name: "miguLogin" }, { domain: "not-migu.cn", name: "unrelated" }];
  const origins = [{ origin, localStorage: [{ name: "miguLogin", value: "fixture" }] }, { origin: "https://not-migu.cn", localStorage: [] }];
  const canonical = {
    pages: () => [loginPage], on() {},
    async storageState(options) { assert.equal(options.indexedDB, true); return { cookies, origins }; },
    async newPage() { assert.fail("background publication opened a visible tab"); },
    async close() { assert.fail("background publication closed the login browser"); },
  };
  const taskPage = {
    async addInitScript(_script, data) { assert.deepEqual(data, { origin, values: [["miguSession", "fixture"]] }); },
    async bringToFront() { assert.fail("background publication focused a page"); },
  };
  const sessions = new PlatformBrowserSessions(os.tmpdir(), async () => { calls.push("open profile"); return canonical; },
    async (provider, state, headless) => {
      assert.equal(provider, "migu");
      assert.equal(headless, true);
      assert.deepEqual(state, { cookies: cookies.slice(0, 1), origins: origins.slice(0, 1) });
      calls.push("open task browser");
      return { context: { async newPage() { return taskPage; } }, async close() { calls.push("close task browser"); } };
    }, () => "background");
  await sessions.open(migu, platformAccountLoginUrl("migu"), () => undefined);
  await sessions.withMiguPage(migu.id, new AbortController().signal, async page => assert.equal(page, taskPage));
  assert.deepEqual(calls, ["open profile", "login foreground", "open task browser", "close task browser"]);
  assert.equal(sessions.status(migu.id).opened, true);
});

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
