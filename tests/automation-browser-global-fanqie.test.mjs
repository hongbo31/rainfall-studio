import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: `
    export { FanqieAccountSessions } from "./src/main/fanqie/account-sessions";
    export { FanqieUploadBroker } from "./src/main/fanqie/upload-broker";
    export { fanqieHomeUrl, fanqieUploadFormUrl } from "./src/main/fanqie/directory-page";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), project,
);
const { FanqieAccountSessions, FanqieUploadBroker, fanqieHomeUrl, fanqieUploadFormUrl } = mod.exports;

function fakeContext() {
  const tabs = [];
  const closeListeners = [];
  const context = {
    closed: false,
    pages: () => tabs,
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    on(event, listener) { if (event === "close") closeListeners.push(listener); },
    async close() {
      this.closed = true;
      for (const page of tabs) await page.close();
      for (const listener of closeListeners) listener();
    },
    async newPage() {
      const page = {
        closed: false,
        currentUrl: fanqieHomeUrl,
        foregroundRequests: 0,
        url() { return this.currentUrl; },
        isClosed() { return this.closed; },
        async close() { this.closed = true; },
        async bringToFront() { this.foregroundRequests++; },
      };
      tabs.push(page);
      return page;
    },
  };
  return context;
}

async function fixture(t) {
  const buildRoot = path.join(path.dirname(project), path.basename(project) + "-build");
  await fs.mkdir(buildRoot, { recursive: true });
  const safeBuild = await fs.realpath(buildRoot);
  const root = await fs.mkdtemp(path.join(safeBuild, "fanqie-global-browser-"));
  const launches = [];
  const options = {
    root,
    available: () => true,
    generation: () => 1,
    pickBundle: async () => undefined,
    getBrowserMode: () => mode,
    launch: async (profile, headless = false) => {
      const context = fakeContext();
      await context.newPage();
      launches.push({ profile, headless, context });
      return context;
    },
  };
  let mode = "background";
  const accounts = new FanqieAccountSessions(options);
  const { catalog, upload } = accounts.get();
  t.after(async () => {
    await accounts.close();
    assert.equal(path.dirname(await fs.realpath(root)), safeBuild);
    assert.ok(path.basename(root).startsWith("fanqie-global-browser-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, catalog, upload, options, launches, setMode: value => { mode = value; } };
}

test("automatic artist work uses the background mode and keeps an existing task context", async t => {
  const { catalog, upload, launches } = await fixture(t);
  await upload.withArtistCreation(async scope => {
    assert.equal(launches[0].headless, true);
    assert.equal(scope.page.foregroundRequests, 0);
    await scope.close();
  });
  assert.equal(launches[0].context.closed, true);

  await catalog.ensureOpen();
  const task = launches[1].context;
  await upload.withArtistCreation(async scope => {
    assert.notEqual(scope.page, task.pages()[0]);
    await scope.close();
  });
  assert.deepEqual(launches.map(launch => launch.headless), [true, true]);
  assert.equal(task.pages()[0].closed, false);
});

test("visible contract scan reconnects a stale window once and preserves an active editor",async t=>{
  const { catalog, launches }=await fixture(t);
  await catalog.ensureOpen();
  await catalog.openContractWindow();
  assert.deepEqual(launches.map(row=>row.headless),[true,false]);
  const closed=launches[1].context;
  await closed.pages()[0].close();
  await catalog.openContractWindow();
  assert.equal(closed.closed,true);
  assert.deepEqual(launches.map(row=>row.headless),[true,false,false]);
  const current=launches[2].context.pages()[0];
  current.currentUrl="https://www.letsign.com/fixture";
  await catalog.openContractWindow();
  assert.equal(current.closed,false);
  assert.equal(launches.length,3);
});

test("manual open can replace a background context and automation preserves a visible upload editor", async t => {
  const { catalog, launches } = await fixture(t);
  await catalog.ensureOpen();
  await catalog.ui("open");
  assert.deepEqual(launches.map(launch => launch.headless), [true, false]);
  assert.equal(launches[0].context.closed, true);

  const visible = launches[1].context;
  visible.pages()[0].currentUrl = fanqieUploadFormUrl;
  await assert.rejects(catalog.ensureOpen(), /FANQIE_VISIBLE_EDITOR_OPEN/);
  assert.equal(visible.closed, false);

  visible.pages()[0].currentUrl = fanqieHomeUrl;
  await catalog.ensureOpen();
  assert.deepEqual(launches.map(launch => launch.headless), [true, false, true]);
});

test("account preflight starts without a manual window and reads using the selected mode", async t => {
  const { catalog, launches, setMode } = await fixture(t);
  const inspected = [];
  catalog.inspect = async context => { inspected.push(context); };

  await catalog.ui("read");
  assert.deepEqual(launches.map(launch => launch.headless), [true]);
  assert.deepEqual(inspected, [launches[0].context]);

  setMode("visible");
  await catalog.ui("read");
  assert.deepEqual(launches.map(launch => launch.headless), [true, false]);
  assert.equal(launches[0].context.closed, true);
  assert.equal(inspected[1], launches[1].context);
});

test("manual signing opens only the selected pending download batch", async t => {
  const { root, catalog, options, launches } = await fixture(t);
  const accountKey = "a".repeat(64);
  const state = path.join(root, "production", "fanqie");
  const title = "签约窗口测试";
  const workId = "1740388085749805";
  const row = { id: workId, title, stage: "contract_pending", officialStatus: "待授权",
    contract: { state: "awaiting_signature", id: "1740388085749806" } };
  const opened = [];
  catalog.inspect = async () => ({
    accountId: "10000",
    report: { accountKey },
    catalog: { rows: [row], total: 1, complete: true },
  });
  const upload = new FanqieUploadBroker({ ...options, session: catalog, stateDirectory: state,
    authorize: async (_root, _session, verifiedAccountKey, ids, _preference, guard, _state, _wholeBatch, params) => {
      await guard();
      opened.push({ verifiedAccountKey, ids, resume: params.resume });
      return [{ id: workId, title, status: "等待合同确认", phase: "awaiting_signature" }];
    },
  });
  await upload.ui("saveConfiguration", {
    version: 1, authors: { lyricist: "署名", composer: "署名", singer: "署名" },
    useWorkMaterials: true, publicationConsent: true,
    authorizationPreference: { mode: "exclusive", platforms: ["fanqie_music"], confirmContractManually: true },
  });
  const { configurationHash } = await upload.ui("configuration");
  const id = randomUUID();
  await fs.writeFile(path.join(state, "download-batch.json"), JSON.stringify({
    id, state: "awaiting_signature", accountKey, configurationHash, round: 1,
    items: [{ id: "track", title, state: "uploaded", officialStatus: "待授权", workId }],
    active: { number: 1, trackIds: ["track"], contractPrepared: true },
  }));

  await catalog.ensureOpen();
  const pending = await upload.ui("downloadStatus");
  assert.equal(pending.signingWindowRequired, true);
  await assert.rejects(upload.ui("openDownloadSigning", { batchId: randomUUID() }), /FANQIE_BATCH_SCOPE_CHANGED/);
  assert.deepEqual(launches.map(launch => launch.headless), [true]);
  assert.deepEqual(opened, []);

  const openedBatch = await upload.ui("openDownloadSigning", { batchId: id });
  assert.deepEqual(launches.map(launch => launch.headless), [true, false]);
  assert.deepEqual(opened, [{ verifiedAccountKey: accountKey, ids: [workId], resume: true }]);
  assert.equal(openedBatch.id, id);
  assert.equal(openedBatch.state, "awaiting_signature");
  assert.equal(openedBatch.signingWindowRequired, undefined);
});
