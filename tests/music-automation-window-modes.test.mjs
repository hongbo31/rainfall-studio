import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: { resolveDir: import.meta.dirname, contents: `
    export { PlatformBrowserSessions } from '../src/main/browser-accounts';
    export { listAutomationFailures } from '../src/main/automation-diagnostics';
    export { createPlanPuleRunner } from '../src/main/plan-pule';
    export { createPuleBrowserJobs } from '../src/main/pule-browser';
  ` },
  write: false, bundle: true, platform: "node", format: "cjs", packages: "external",
});
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { PlatformBrowserSessions, listAutomationFailures, createPlanPuleRunner, createPuleBrowserJobs } = module.exports;

class FixturePage extends EventEmitter {
  address = "about:blank";
  closed = false;
  broughtToFront = false;
  url() { return this.address; }
  isClosed() { return this.closed; }
  async evaluate() { return false; }
  async screenshot() {
    assert.equal(this.closed, false);
    return Buffer.from("fixture screenshot");
  }
  async bringToFront() { this.broughtToFront = true; }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
}

class FixtureContext extends EventEmitter {
  tabs = [new FixturePage()];
  closed = false;
  pages() { return this.tabs.filter(page => !page.closed); }
  async newPage() {
    const page = new FixturePage();
    this.tabs.push(page);
    return page;
  }
  async close() {
    this.closed = true;
    await Promise.all(this.tabs.map(page => page.close()));
    this.emit("close");
  }
}

const signal = new AbortController().signal;
const origin = { yourmusic: "https://app.yourmusic.fun/create", suno_cn: "https://www.suno.cn/home/" };

async function tempRoot(t) {
  const project = path.dirname(import.meta.dirname);
  const builds = path.join(path.dirname(project), path.basename(project) + "-build");
  await fs.mkdir(builds, { recursive: true });
  const root = await fs.mkdtemp(path.join(builds, "music-failure-evidence-"));
  t.after(async () => {
    assert.equal(path.dirname(root), builds);
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

test("manual song automation uses the shared mode and captures failure before closing the page", async t => {
  const launches = [];
  let mode = "background";
  const sessions = new PlatformBrowserSessions(import.meta.dirname, async (_profile, provider, headless = false) => {
    launches.push([provider, headless]);
    return new FixtureContext();
  }, undefined, () => mode);
  t.after(() => sessions.close());
  const error = Error("PULE_CONTROL_UNAVAILABLE");
  let captured;
  await assert.rejects(sessions.withPulePage(randomUUID(), signal, async page => {
    assert.equal(page.broughtToFront, false);
    throw error;
  }, { async onFailure(page, failure) {
    assert.equal(failure, error);
    assert.equal(page.closed, false);
    captured = page;
  } }), error);
  assert.equal(captured?.closed, true);
  mode = "visible";
  await sessions.withSunoCnPage(randomUUID(), signal, async page => assert.equal(page.broughtToFront, true));
  assert.deepEqual(launches, [["yourmusic", true], ["suno_cn", false]]);
});

test("background Suno tasks share the account profile and close it after the last execution", async t => {
  const launches = [];
  const contexts = [];
  const sessions = new PlatformBrowserSessions(import.meta.dirname, async (_profile, provider, headless = false) => {
    launches.push([provider, headless]);
    const context = new FixtureContext();
    contexts.push(context);
    return context;
  }, async (provider, _state, headless = false) => {
    launches.push([provider, headless]);
    const context = new FixtureContext();
    return { context, close: () => context.close() };
  }, () => "background");
  t.after(() => sessions.close());
  const accountId = randomUUID();
  const scopes = [0, 1].map(() => ({ runId: randomUUID(), accountId, provider: "suno_cn" }));
  const first = await sessions.withTaskMusicPage(scopes[0], signal, async page => page);
  const second = await sessions.withTaskMusicPage(scopes[1], signal, async page => page);
  assert.notEqual(first, second);
  await sessions.closeTaskWindow(scopes[0].runId);
  assert.equal(first.closed, true);
  assert.equal(second.closed, false);
  assert.equal(contexts[0].closed, false);
  await sessions.closeTaskWindow(scopes[1].runId);
  assert.equal(second.closed, true);
  assert.equal(contexts[0].closed, true);
  const failedScope = { ...scopes[0], runId: randomUUID() };
  await assert.rejects(sessions.withTaskMusicPage(failedScope, signal, async () => {
    throw Error("SUNO_CN_WAV_PREPARE_FAILED");
  }, { retainOnError: true }), /SUNO_CN_WAV_PREPARE_FAILED/u);
  assert.equal(contexts[1].closed, true);
  const pule = { runId: randomUUID(), accountId: randomUUID(), provider: "yourmusic" };
  await sessions.withTaskMusicPage(pule, signal, async () => {});
  assert.deepEqual(launches, [["suno_cn", true], ["suno_cn", true], ["yourmusic", true]]);
});

test("selecting background preserves an already-open Suno window and reports the mode conflict", async t => {
  const contexts = [];
  let mode;
  const sessions = new PlatformBrowserSessions(import.meta.dirname, async () => {
    const context = new FixtureContext();
    contexts.push(context);
    return context;
  }, undefined, () => mode);
  t.after(() => sessions.close());
  const accountId = randomUUID();
  await assert.rejects(sessions.withSunoCnPage(accountId, signal, async () => {
    throw Error("SUNO_CN_WAV_PREPARE_FAILED");
  }, { retainOnError: true }), /SUNO_CN_WAV_PREPARE_FAILED/u);
  mode = "background";
  await assert.rejects(sessions.withSunoCnPage(accountId, signal, async () => assert.fail("mode must take effect")),
    /SUNO_CN_BROWSER_MODE_CONFLICT/u);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].closed, false);
  await sessions.closeAccount(accountId);
  await sessions.withSunoCnPage(accountId, signal, async page => assert.equal(page.broughtToFront, false));
  assert.equal(contexts.length, 2);
  assert.equal(contexts[1].closed, true);
});

test("a scheduled browser launch failure reports the error with no page", async t => {
  const sessions = new PlatformBrowserSessions(import.meta.dirname, async () => { throw Error("failed to launch"); });
  t.after(() => sessions.close());
  const scope = { runId: randomUUID(), accountId: randomUUID(), provider: "suno_cn" };
  const failures = [];
  await assert.rejects(sessions.withTaskMusicPage(scope, signal, async () => assert.fail("browser did not launch"), {
    async onFailure(page, error) { failures.push([page, error.message]); },
  }), /WORKFLOW_MUSIC_WINDOW_UNAVAILABLE/u);
  assert.deepEqual(failures, [[undefined, "WORKFLOW_MUSIC_WINDOW_UNAVAILABLE"]]);
});

test("manual generation links failure evidence from both providers to its saved job", async t => {
  const root = await tempRoot(t);
  const sessions = new PlatformBrowserSessions(root, async () => new FixtureContext(), undefined, () => "background");
  t.after(() => sessions.close());
  for (const provider of ["yourmusic", "suno_cn"]) {
    const requestId = randomUUID();
    const method = provider === "suno_cn" ? "withSunoCnPage" : "withPulePage";
    const jobs = createPuleBrowserJobs({
      root, provider: provider === "suno_cn" ? provider : undefined, captureWorkspace: () => () => {},
      scope: async () => ({
        archiveRoot: root, archiveFolderNames: { A: "A", B: "B" }, songType: "instrumental",
        coverProfile: { profileId: randomUUID() }, singers: { A: "Test A", B: "Test B" },
      }),
      credentials: { apiCredentialStatus: async () => ({ configured: true }) },
      withPage: sessions[method].bind(sessions),
      run: async (page, _input, hooks) => {
        page.address = origin[provider];
        await hooks.step("form");
        throw Error("PULE_CONTROL_UNAVAILABLE");
      },
    });
    t.after(() => jobs.close());
    await jobs.start({
      requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom", title: "测试歌曲",
      style: "纯音乐", lyrics: "", instrumental: true,
    });
    const deadline = Date.now() + 2_000;
    let [job] = jobs.history();
    while (job.status === "running" && Date.now() < deadline) {
      await delay(10);
      [job] = jobs.history();
    }
    const entry = (await listAutomationFailures(root)).find(row => row.runId === requestId);
    assert.equal(job.status, "failed");
    assert.equal(job.code, "PULE_CONTROL_UNAVAILABLE");
    assert.deepEqual([entry?.platform, entry?.step, entry?.hasScreenshot], [provider, "form", true]);
    assert.equal(job.failureScreenshot?.screenshotId, entry.id);
  }
});

test("a scheduled song generation control failure is captured with the original run and phase", async t => {
  const root = await tempRoot(t);
  const sessions = new PlatformBrowserSessions(root, async () => new FixtureContext(), async () => {
    const context = new FixtureContext();
    return { context, close: () => context.close() };
  }, () => "background");
  t.after(() => sessions.close());
  for (const provider of ["yourmusic", "suno_cn"]) {
    const scope = { runId: randomUUID(), itemId: "item", stage: "music_submit" };
    const task = { ...scope, attemptId: "attempt", browser: { provider, accountId: randomUUID(), artistId: randomUUID() },
      custom: { title: "测试歌曲", style: "纯音乐", lyrics: "", instrumental: true, duration: 60 } };
    const records = [];
    const operations = [];
    const failForm = async (page, _input, hooks) => {
      page.address = origin[provider];
      await hooks.step("form");
      throw Error("PULE_CONTROL_UNAVAILABLE");
    };
    const runner = createPlanPuleRunner({
      available: () => true, generation: () => 0,
      async rpc(method, input) {
        const operation = method.split(".").at(-1);
        operations.push(operation);
        if (operation === "list") return { ok: true, value: [scope] };
        if (operation === "claim") return { ok: true, value: task };
        if (operation === "record") records.push(input);
        return { ok: true };
      },
      browser: {
        stagingDirectory: path.join(root, "staging"), diagnosticsRoot: root, run: failForm, runSuno: failForm,
        withTaskPage: sessions.withTaskMusicPage.bind(sessions), closeTaskWindow: sessions.closeTaskWindow.bind(sessions),
      },
    });
    await runner.pump();
    const entry = (await listAutomationFailures(root)).find(row => row.runId === scope.runId);
    assert.equal(records[0].status, "failed");
    assert.equal(records[0].reason, "PULE_CONTROL_UNAVAILABLE");
    assert.equal(operations.includes("authorizeBrowserSubmission"), false);
    assert.deepEqual([entry?.platform, entry?.step, entry?.code, entry?.hasScreenshot],
      [provider, "form", "PULE_CONTROL_UNAVAILABLE", true]);
  }
});
