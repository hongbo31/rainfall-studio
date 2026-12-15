import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const project = path.dirname(import.meta.dirname);
const { outputFiles } = buildSync({
  stdin: { resolveDir: project, contents: `
    export { PlatformBrowserSessions, accountBrowserDirectory } from "./src/main/browser-accounts";
    export { platformAccountLoginUrl } from "./src/shared/platform-directory";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { PlatformBrowserSessions, accountBrowserDirectory, platformAccountLoginUrl } = module.exports;

class FixturePage extends EventEmitter {
  address = "about:blank";
  closed = false;
  foreground = false;

  constructor(headless) {
    super();
    this.headless = headless;
  }

  url() { return this.address; }
  isClosed() { return this.closed; }
  async goto(address) { this.address = address; }
  async evaluate() { return []; }
  async bringToFront() { this.foreground = true; }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
}

class FixtureContext extends EventEmitter {
  closed = false;

  constructor(headless) {
    super();
    this.headless = headless;
    this.tabs = [new FixturePage(headless)];
  }

  pages() { return this.tabs.filter(page => !page.closed); }
  async newPage() {
    const page = new FixturePage(this.headless);
    this.tabs.push(page);
    return page;
  }
  async storageState() { return { cookies: [], origins: [] }; }
  async cookies() { return (await this.storageState()).cookies; }
  waitForEvent(event, { predicate }) {
    return new Promise(resolve => {
      const listener = page => {
        if (!predicate(page)) return;
        this.off(event, listener);
        resolve(page);
      };
      this.on(event, listener);
    });
  }
  async newCDPSession() {
    return {
      send: async (command, { url }) => {
        assert.equal(command, "Target.createTarget");
        const page = await this.newPage();
        await page.goto(url);
        this.emit("page", page);
      },
      async detach() {},
    };
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await Promise.all(this.tabs.map(page => page.close()));
    this.emit("close");
  }
}

async function fixture(t) {
  const build = path.join(path.dirname(project), path.basename(project) + "-build");
  await fs.mkdir(build, { recursive: true });
  const safeBuild = await fs.realpath(build);
  const root = await fs.mkdtemp(path.join(safeBuild, "global-browser-mode-"));
  const launches = [];
  const signal = new AbortController().signal;
  let mode = "background";
  const launch = (kind, provider, headless, profile) => {
    const context = new FixtureContext(headless === true);
    launches.push({ kind, provider, context, profile });
    return context;
  };
  const sessions = new PlatformBrowserSessions(root,
    async (profile, provider, headless) => launch("profile", provider, headless, profile),
    async (provider, _state, headless) => {
      const context = launch("isolated", provider, headless);
      return { context, close: () => context.close() };
    }, () => mode);
  t.after(async () => {
    await sessions.close();
    assert.equal(path.dirname(await fs.realpath(root)), safeBuild);
    assert.ok(path.basename(root).startsWith("global-browser-mode-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, launches, signal, sessions, setMode: value => { mode = value; } };
}

const account = provider => ({ id: randomUUID(), name: "隔离测试", provider, dailyLimit: 1 });
const scheduled = row => ({ runId: randomUUID(), accountId: row.id, provider: row.provider });

test("Tianyin reads the saved mode on each open and reuses the same account profile", async t => {
  const { root, launches, sessions, setMode } = await fixture(t);
  const tianyin = account("netease_tianyin");
  const first = await sessions.withTianyinPage(tianyin, () => {}, async page => page);
  assert.equal(first.headless, true);
  assert.equal(first.foreground, false);
  assert.equal(await sessions.readTianyinPage(tianyin.id), first);
  assert.equal(await sessions.withTianyinPage(tianyin, () => {}, async page => page), first);

  setMode("visible");
  const visible = await sessions.withTianyinPage(tianyin, () => {}, async page => page);
  assert.equal(first.closed, true);
  assert.equal(visible.headless, false);
  assert.equal(visible.foreground, true);

  setMode("background");
  await sessions.withTianyinPage(tianyin, () => {}, async page => {
    assert.equal(page.headless, true);
    assert.equal(page.foreground, false);
  }, { closeAfterSuccess: true });
  assert.equal(visible.closed, true);
  assert.equal(await sessions.readTianyinPage(tianyin.id), undefined);
  assert.deepEqual(launches.map(({ kind, provider }) => [kind, provider]),
    Array.from({ length: 3 }, () => ["profile", "netease_tianyin"]));
  assert.ok(launches.every(({ profile }) => profile === accountBrowserDirectory(root, tianyin.id)));
});

test("Tianyin keeps its explicit account login usable in background mode", async t => {
  const { launches, sessions } = await fixture(t);
  const tianyin = account("netease_tianyin");
  const background = await sessions.withTianyinPage(tianyin, () => {}, async page => page);
  const login = await sessions.withTianyinPage(tianyin, () => {}, async page => page, { windowMode: "visible" });
  assert.equal(background.closed, true);
  assert.equal(login.headless, false);
  assert.equal(login.foreground, true);
  const next = await sessions.withTianyinPage(tianyin, () => {}, async page => page);
  assert.equal(next.headless, true);
  assert.equal(launches.length, 3);
});

test("background Tianyin keeps a legacy NetEase publishing window open", async t => {
  const { launches, sessions } = await fixture(t);
  const legacy = account("netease");
  await sessions.open(legacy, platformAccountLoginUrl(legacy.provider), () => {});
  const existing = launches[0].context;
  await assert.rejects(sessions.withTianyinPage(legacy, () => {}, async page => {
    assert.equal(page.headless, true);
    throw Error("TIANYIN_LOGIN_REQUIRED");
  }), { message: "TIANYIN_LOGIN_REQUIRED" });
  assert.equal(launches[1].kind, "isolated");
  assert.equal(launches[1].context.closed, true);
  assert.equal(existing.closed, false);
});

test("one saved mode controls music, receipt recovery and Migu browser windows", async t => {
  const { root, launches, signal, sessions, setMode } = await fixture(t);
  const chosen = [];
  const visit = name => async page => chosen.push([name, page.headless]);
  const historyAccount = account("yourmusic");
  await fs.mkdir(accountBrowserDirectory(root, historyAccount.id), { recursive: true });

  for (const mode of ["background", "visible"]) {
    setMode(mode);
    await sessions.withPulePage(account("yourmusic").id, signal, visit("Pule direct"));
    const pule = scheduled(account("yourmusic"));
    await sessions.withTaskMusicPage(pule, signal, visit("Pule scheduled"));
    await sessions.closeTaskWindow(pule.runId);
    await sessions.withPuleHistoryPage(historyAccount.id, signal, visit("Pule receipt"));
    await sessions.withSunoCnPage(account("suno_cn").id, signal, visit("Suno direct"));
    const suno = scheduled(account("suno_cn"));
    await sessions.withTaskMusicPage(suno, signal, visit("Suno scheduled"));
    await sessions.closeTaskWindow(suno.runId);
    await sessions.withMiguPage(account("migu").id, signal, visit("Migu direct"));
    await sessions.withMiguPage(account("migu").id, signal, visit("Migu scheduled"));
  }

  const paths = ["Pule direct", "Pule scheduled", "Pule receipt", "Suno direct", "Suno scheduled", "Migu direct", "Migu scheduled"];
  assert.deepEqual(chosen, [true, false].flatMap(headless => paths.map(route => [route, headless])));
  const receiptLaunches = launches.filter(entry => entry.provider === "yourmusic" && entry.kind === "isolated");
  assert.deepEqual(receiptLaunches.map(({ context }) => context.headless), [true, true, false, false]);
  assert.ok(receiptLaunches.every(({ context }) => context.closed));
});

test("the explicit Suno login stays visible and a new execution detects its mode conflict", async t => {
  const { launches, signal, sessions } = await fixture(t);
  const suno = account("suno_cn");
  await sessions.open(suno, platformAccountLoginUrl(suno.provider), () => {});
  const login = launches[0].context;
  assert.equal(login.headless, false);
  assert.equal(login.pages()[0].foreground, true);

  await assert.rejects(sessions.withSunoCnPage(suno.id, signal, async () => {}), { message: "SUNO_CN_BROWSER_MODE_CONFLICT" });
  await assert.rejects(sessions.withTaskMusicPage(scheduled(suno), signal, async () => {}), { message: "SUNO_CN_BROWSER_MODE_CONFLICT" });
  assert.deepEqual(launches.map(({ context }) => context), [login]);
  assert.equal(login.closed, false);

  await sessions.closeAccount(suno.id);
  await sessions.withSunoCnPage(suno.id, signal, async page => assert.equal(page.headless, true));
  assert.equal(launches[1].context.closed, true);
});

test("Suno keeps the mode of an existing execution and releases its profile for the next one", async t => {
  const { launches, signal, sessions, setMode } = await fixture(t);
  const suno = account("suno_cn");
  const owning = scheduled(suno);
  setMode("visible");
  const first = await sessions.withTaskMusicPage(owning, signal, async page => page);
  setMode("background");
  await sessions.withTaskMusicPage(owning, signal, async page => assert.equal(page, first));
  await assert.rejects(sessions.withTaskMusicPage(scheduled(suno), signal, async () => {}), { message: "SUNO_CN_BROWSER_MODE_CONFLICT" });
  assert.equal(first.closed, false);

  await sessions.closeTaskWindow(owning.runId);
  assert.equal(launches[0].context.closed, true);
  const next = scheduled(suno);
  await sessions.withTaskMusicPage(next, signal, async page => assert.equal(page.headless, true));
  await sessions.closeTaskWindow(next.runId);
  assert.equal(launches[1].context.closed, true);
});

test("closing a visible Suno execution preserves its dedicated account window if the user opened it", async t => {
  const { launches, signal, sessions, setMode } = await fixture(t);
  const suno = account("suno_cn");
  const run = scheduled(suno);
  setMode("visible");
  const page = await sessions.withTaskMusicPage(run, signal, async tab => tab);
  const loginUrl = platformAccountLoginUrl(suno.provider);
  await sessions.open(suno, loginUrl, () => {});
  const profile = launches[0].context;
  const login = profile.pages().find(tab => tab.url() === loginUrl);
  assert.notEqual(login, undefined);
  assert.notEqual(login, page);

  await sessions.closeTaskWindow(run.runId);
  assert.equal(page.closed, true);
  assert.equal(login.closed, false);
  assert.equal(profile.closed, false);
});
