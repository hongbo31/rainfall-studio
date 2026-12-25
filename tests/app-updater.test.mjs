import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { canRelaunchUpdateInBackground, showDesktopWindowOnStartup, updateRelaunchArguments } from "../src/main/app-update-relaunch.ts";
import { consumeLegacyUpdate, recordLegacyUpdate } from "../src/main/legacy-update-relaunch.ts";

const project = path.resolve(import.meta.dirname, "..");
const source = buildSync({
  absWorkingDir: project, entryPoints: ["src/main/app-updater.ts"], write: false, bundle: true, platform: "node", format: "cjs",
}).outputFiles[0].text;
const load = compileFunction(source, ["module", "exports", "Date", "setTimeout", "clearTimeout"]);
const checkLimit = 60_000, downloadLimit = 60 * 60_000;

test("Squirrel lifecycle commands exit without loading the workbench", () => {
  const entry = buildSync({
    absWorkingDir: project, entryPoints: ["src/main/desktop-entry.ts"], write: false, platform: "node", format: "cjs",
  }).outputFiles[0].text;
  const start = compileFunction(entry, ["require"]);
  for (const squirrelHandled of [true, false]) {
    const modules = [];
    start(name => {
      modules.push(name);
      if (name === "./legacy-update-relaunch") return { recordLegacyUpdate() {} };
      return name === "electron-squirrel-startup" ? squirrelHandled : undefined;
    });
    assert.deepEqual(modules, squirrelHandled
      ? ["./legacy-update-relaunch", "electron-squirrel-startup"]
      : ["./legacy-update-relaunch", "electron-squirrel-startup", "./bootstrap"]);
  }
});

test("the first preview.48 update relaunch can stay hidden with either background preference", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-legacy-update-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldApp = path.join(root, "app-0.12.0-preview48", "RainfallStudio.exe");
  const newApp = path.join(root, "app-0.12.0-preview58", "RainfallStudio.exe");
  const workspace = path.join(root, "Existing music");
  for (const app of [oldApp, newApp]) fs.mkdirSync(path.dirname(app));
  const hook = ["--squirrel-updated", "0.12.0-preview58"];
  const args = ["--rainfall-data-root", workspace];
  recordLegacyUpdate(newApp, hook);
  assert.equal(consumeLegacyUpdate(newApp, args, workspace), false);
  fs.writeFileSync(oldApp, "");
  recordLegacyUpdate(newApp, ["--squirrel-install"]);
  assert.equal(consumeLegacyUpdate(newApp, args, workspace), false);
  for (const restart of [args, [...args, "--rainfall-background"]]) {
    recordLegacyUpdate(newApp, hook);
    assert.equal(consumeLegacyUpdate(newApp, restart, workspace), true);
    assert.equal(consumeLegacyUpdate(newApp, restart, workspace), false);
  }
  for (const open of [[], [...args, "--rainfall-browser"], ["--rainfall-data-root", path.join(root, "Different library")]]) {
    recordLegacyUpdate(newApp, hook);
    assert.equal(consumeLegacyUpdate(newApp, open, workspace), false);
    assert.equal(consumeLegacyUpdate(newApp, args, workspace), false);
  }
});

test("automatic install waits for a workbench running in the background", () => {
  const window = (visible, minimized = false) => ({ isVisible: () => visible, isMinimized: () => minimized });
  assert.equal(canRelaunchUpdateInBackground(window(true), true), false);
  assert.equal(canRelaunchUpdateInBackground(window(false), false), false);
  assert.equal(canRelaunchUpdateInBackground(window(false), true), true);
  assert.equal(canRelaunchUpdateInBackground(window(true, true), true), true);
});

test("the automatic update relaunch preserves the data root and suppresses the initial window", () => {
  const dataRoot = path.resolve("test workspace");
  const automatic = updateRelaunchArguments(dataRoot, true, false);
  assert.equal(automatic[0], "--rainfall-data-root");
  assert.equal(automatic[1], dataRoot);
  assert.equal(showDesktopWindowOnStartup(automatic, true), false);
  assert.equal(showDesktopWindowOnStartup(automatic, false), false);
  assert.equal(showDesktopWindowOnStartup(updateRelaunchArguments(dataRoot, false, false), true), true);
  assert.equal(showDesktopWindowOnStartup(updateRelaunchArguments(dataRoot, false, true), true), false);
});

function fixture(options = {}) {
  let now = 0;
  const timers = new Map();
  const advances = ms => {
    now += ms;
    for (const [handle, timer] of timers) {
      if (timer.at > now) continue;
      timers.delete(handle);
      timer.callback();
    }
  };
  const mod = { exports: {} };
  load(mod, mod.exports, { now: () => now }, (callback, delay) => {
    const handle = { unref() {} };
    timers.set(handle, { callback, at: now + delay });
    return handle;
  }, handle => timers.delete(handle));
  const squirrel = new EventEmitter(), checks = [], installs = [];
  let feed;
  squirrel.setFeedURL = configuration => { feed = configuration.url; };
  squirrel.checkForUpdates = () => {
    checks.push(feed);
    squirrel.emit("checking-for-update");
  };
  squirrel.quitAndInstall = () => { installs.push(true); };
  const updater = mod.exports.createAppUpdater({ updater: squirrel, currentVersion: "1.0.0",
    feedUrl: "https://updates.example.test/releases", squirrelInstalled: true, squirrelFirstRun: false, ...options });
  return { updater, squirrel, checks, installs, advances };
}

test("a check observation timeout keeps the original Squirrel operation in flight and accepts its late result", async () => {
  const { updater, squirrel, checks, installs, advances } = fixture();
  assert.equal(updater.check().state, "checking");
  advances(checkLimit);
  assert.deepEqual(updater.status(), { supported: true, state: "error", currentVersion: "1.0.0", failure: "check-timeout", pending: true });
  assert.equal(updater.check().failure, "check-timeout");
  assert.deepEqual(checks, ["https://updates.example.test/releases/"]);
  await assert.rejects(updater.install(), /APP_UPDATE_NOT_READY/u);
  assert.deepEqual(installs, []);

  squirrel.emit("update-available");
  assert.equal(updater.status().state, "downloading");
  assert.equal(updater.status().failure, undefined);
  squirrel.emit("update-downloaded", {}, undefined, "1.0.1");
  assert.deepEqual(updater.status(), { supported: true, state: "downloaded", currentVersion: "1.0.0", releaseName: "1.0.1" });
  assert.deepEqual(installs, []);
  await updater.install();
  assert.deepEqual(installs, [true]);
});

test("real full-package bytes report speed and time since the last new bytes", () => {
  let report, observation;
  const { updater, squirrel, advances } = fixture({
    watchFullDownload: (_url, signal, onProgress) => { observation = signal; report = onProgress; },
  });
  updater.check();
  squirrel.emit("update-available");
  report(0, 102_400);
  advances(2_000);
  report(20_480, 102_400);
  assert.deepEqual(updater.status().download, {
    kind: "full", receivedBytes: 20_480, totalBytes: 102_400, bytesPerSecond: 10_240, idleSeconds: 0,
  });
  advances(12_000);
  assert.equal(updater.status().download.bytesPerSecond, 0);
  assert.equal(updater.status().download.idleSeconds, 12);
  squirrel.emit("update-downloaded", {}, undefined, "1.0.1");
  assert.equal(observation.aborted, true);
  assert.equal(updater.status().download, undefined);
});

test("a stalled Squirrel download exposes a deadline and enables manual retry only after a terminal error", () => {
  const { updater, squirrel, checks, advances } = fixture();
  updater.check();
  advances(checkLimit - 1);
  squirrel.emit("update-available");
  advances(downloadLimit - 1);
  assert.equal(updater.status().state, "downloading");
  advances(1);
  assert.deepEqual(updater.status(), { supported: true, state: "error", currentVersion: "1.0.0", failure: "download-timeout", pending: true });
  assert.equal(updater.check().failure, "download-timeout");
  assert.equal(checks.length, 1);

  squirrel.emit("error", new Error("native process terminated after timeout"));
  assert.equal(updater.status().pending, undefined);
  assert.equal(updater.status().failure, "download-timeout");
  assert.equal(checks.length, 1);
  assert.equal(updater.check().state, "checking");
  assert.equal(checks.length, 2);
  squirrel.emit("update-not-available");
  assert.equal(updater.status().state, "up-to-date");
  assert.equal(updater.status().failure, undefined);
});

test("native error text is reduced to the check or download stage", () => {
  const { updater, squirrel, checks, advances } = fixture();
  const opaqueError = new Error("Command failed: 4294967295\nlocalized output and private paths: request denied, ENOTFOUND");
  updater.check();
  squirrel.emit("error", opaqueError);
  assert.deepEqual(updater.status(), { supported: true, state: "error", currentVersion: "1.0.0", failure: "check-failed" });
  updater.check();
  squirrel.emit("update-available");
  squirrel.emit("error", opaqueError);
  assert.deepEqual(updater.status(), { supported: true, state: "error", currentVersion: "1.0.0", failure: "download-failed" });
  advances(downloadLimit);
  assert.equal(updater.status().failure, "download-failed");
  assert.equal(checks.length, 2);
});

test("only an eligible installed client can request an update", () => {
  const portable = fixture({ squirrelInstalled: false });
  const noFeed = fixture({ feedUrl: "http://updates.example.test" });
  const fresh = fixture({ squirrelFirstRun: true });
  assert.equal(portable.updater.check().state, "unsupported");
  assert.equal(noFeed.updater.check().state, "not-configured");
  assert.equal(fresh.updater.check().state, "initializing");
  assert.equal(portable.checks.length + noFeed.checks.length + fresh.checks.length, 0);
  fresh.advances(10_000);
  assert.equal(fresh.updater.status().state, "idle");
  assert.equal(fresh.updater.check().state, "checking");
  assert.equal(fresh.checks.length, 1);
});

test("installed clients automatically check after startup and download in the background without restarting", () => {
  const { updater, squirrel, checks, installs, advances } = fixture({ squirrelFirstRun: true });
  updater.startAutomaticChecks();
  updater.startAutomaticChecks();
  assert.equal(updater.status().automatic, true);
  advances(14_999);
  assert.equal(checks.length, 0);
  advances(1);
  assert.equal(checks.length, 1);
  squirrel.emit("update-available");
  assert.equal(updater.status().state, "downloading");
  squirrel.emit("update-downloaded", {}, undefined, "1.0.1");
  assert.equal(updater.status().state, "downloaded");
  advances(12 * 60 * 60_000);
  assert.equal(checks.length, 1);
  assert.deepEqual(installs, []);
});

test("automatic checks share an in-flight or recent manual check and repeat after fifteen minutes", () => {
  const { updater, squirrel, checks, advances } = fixture();
  updater.startAutomaticChecks();
  advances(5_000);
  updater.check();
  advances(10_000);
  assert.equal(checks.length, 1);
  squirrel.emit("update-not-available");
  advances(15 * 60_000 - 10_001);
  assert.equal(checks.length, 1);
  advances(1);
  assert.equal(checks.length, 2);
  squirrel.emit("error", new Error("temporary proxy failure"));
  advances(15 * 60_000);
  assert.equal(checks.length, 3);
  updater.stopAutomaticChecks();
  squirrel.emit("update-not-available");
  advances(15 * 60_000);
  assert.equal(checks.length, 3);
});

test("automatic checks never start for developer builds or an unconfigured source", () => {
  for (const options of [{ squirrelInstalled: false }, { feedUrl: "" }]) {
    const { updater, advances, checks } = fixture(options);
    updater.startAutomaticChecks();
    advances(12 * 60 * 60_000);
    assert.equal(updater.status().automatic, undefined);
    assert.deepEqual(checks, []);
  }
});

function downloaded(context) {
  context.updater.startAutomaticChecks();
  context.updater.check();
  context.squirrel.emit("update-available");
  context.squirrel.emit("update-downloaded", {}, undefined, "1.0.1");
}

test("an unattended update waits for desktop safety and rechecks before it restarts", async () => {
  let idle = false;
  const attempts = [], restarts = [];
  const context = fixture({
    canInstallAutomatically: () => idle,
    prepareInstall: async (automatic, shouldContinue) => {
      attempts.push(automatic);
      return shouldContinue();
    },
    restartForUpdate: automatic => { restarts.push(automatic); },
  });
  downloaded(context);
  assert.equal(context.updater.status().autoInstall, "waiting");
  context.advances(15_000);
  assert.deepEqual(attempts, []);
  idle = true;
  context.advances(15_000);
  assert.equal(context.updater.status().autoInstall, "scheduled");
  idle = false;
  context.advances(10_000);
  assert.equal(context.updater.status().autoInstall, "waiting");
  assert.deepEqual(restarts, []);
  idle = true;
  context.advances(15_000);
  context.advances(10_000);
  await nextTurn();
  assert.deepEqual(restarts, [true]);
  assert.equal(context.updater.status().autoInstall, "installing");
  assert.equal(await context.updater.install(), false);
});

test("a denied Core reservation keeps the verified package and retries when idle", async () => {
  let coreIdle = false;
  const context = fixture({
    canInstallAutomatically: () => true,
    prepareInstall: async () => coreIdle,
  });
  downloaded(context);
  context.advances(10_000);
  await nextTurn();
  assert.equal(context.updater.status().autoInstall, "waiting");
  assert.deepEqual(context.installs, []);
  coreIdle = true;
  context.advances(15_000);
  context.advances(10_000);
  await nextTurn();
  assert.deepEqual(context.installs, [true]);
  assert.equal(context.checks.length, 1);
});

test("automatic install failure preserves the package for a manual retry", async () => {
  const attempts = [];
  const context = fixture({
    canInstallAutomatically: () => true,
    restartForUpdate: automatic => {
      attempts.push(automatic);
      if (automatic) throw Error("native relaunch error");
    },
  });
  downloaded(context);
  context.advances(10_000);
  await nextTurn();
  assert.equal(context.updater.status().state, "downloaded");
  assert.equal(context.updater.status().failure, "install-failed");
  assert.equal(context.updater.status().autoInstall, undefined);
  context.advances(60_000);
  assert.deepEqual(attempts, [true]);
  assert.equal(await context.updater.install(), true);
  assert.deepEqual(attempts, [true, false]);
});

test("quitting cancels a ready automatic restart while preserving normal next-launch application", () => {
  const context = fixture({ canInstallAutomatically: () => true });
  downloaded(context);
  assert.equal(context.updater.status().autoInstall, "scheduled");
  context.updater.stopAutomaticChecks();
  context.advances(60_000);
  assert.equal(context.updater.status().state, "downloaded");
  assert.equal(context.updater.status().autoInstall, undefined);
  assert.deepEqual(context.installs, []);
});

const stagedFeedUrl = "C:\\updates\\rainfall-delta-test";
const standardFeedUrl = "https://updates.example.test/releases/";

test("a delta transfer uses the download deadline before Squirrel starts", async () => {
  let report, finish;
  const { updater, checks, advances } = fixture({
    prepareDeltaFeed: (_feed, progress) => {
      report = progress;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  updater.check();
  await nextTurn();
  report(0, 100);
  advances(checkLimit + 1);
  report(25, 100);
  assert.equal(updater.status().state, "downloading");
  assert.equal(updater.status().download.receivedBytes, 25);
  assert.deepEqual(checks, []);
  finish(undefined);
  await nextTurn();
  assert.equal(updater.status().download, undefined);
  assert.deepEqual(checks, [standardFeedUrl]);
});

test("a verified delta is handed to Squirrel once and released after download", async () => {
  const prepareCalls = [];
  let disposals = 0;
  const { updater, squirrel, checks, installs } = fixture({
    prepareDeltaFeed: async feed => {
      prepareCalls.push(feed);
      return { url: stagedFeedUrl, dispose: async () => { disposals++; } };
    },
  });

  assert.equal(updater.check().state, "checking");
  updater.check();
  await nextTurn();
  assert.deepEqual(prepareCalls, [standardFeedUrl]);
  assert.deepEqual(checks, [stagedFeedUrl]);

  squirrel.emit("update-available");
  assert.equal(updater.status().state, "downloading");
  assert.equal(disposals, 0);
  squirrel.emit("update-downloaded", {}, undefined, "1.0.1");
  await nextTurn();
  assert.equal(updater.status().state, "downloaded");
  assert.equal(disposals, 1);
  assert.deepEqual(installs, []);
  await updater.install();
  assert.deepEqual(installs, [true]);
});

test("a terminal native delta failure releases the staged feed and retries the full feed once", async () => {
  let disposals = 0;
  const { updater, squirrel, checks } = fixture({
    prepareDeltaFeed: async () => ({
      url: stagedFeedUrl,
      dispose: async () => { disposals++; },
    }),
  });

  updater.check();
  await nextTurn();
  squirrel.emit("update-available");
  squirrel.emit("error", new Error("delta reconstruction failed"));
  assert.equal(updater.check().pending, true);
  await nextTurn();
  assert.deepEqual(checks, [stagedFeedUrl, standardFeedUrl]);
  assert.equal(disposals, 1);
  squirrel.emit("error", new Error("full feed unavailable"));
  await nextTurn();
  assert.equal(updater.status().failure, "check-failed");
  assert.equal(updater.status().pending, undefined);
  assert.equal(checks.length, 2);
});

test("an unavailable staged update falls back to the normal feed", async () => {
  let disposals = 0;
  const { updater, squirrel, checks } = fixture({
    prepareDeltaFeed: async () => ({
      url: stagedFeedUrl,
      dispose: async () => { disposals++; },
    }),
  });
  updater.check();
  await nextTurn();
  squirrel.emit("update-not-available");
  await nextTurn();
  assert.deepEqual(checks, [stagedFeedUrl, standardFeedUrl]);
  assert.equal(disposals, 1);
  squirrel.emit("update-not-available");
  assert.equal(updater.status().state, "up-to-date");
});

test("when delta preparation fails, the installed client checks the standard full feed", async () => {
  const { updater, checks } = fixture({ prepareDeltaFeed: async () => { throw new Error("index unavailable"); } });
  updater.check();
  assert.deepEqual(checks, []);
  await nextTurn();
  assert.deepEqual(checks, [standardFeedUrl]);
  assert.equal(updater.status().state, "checking");
});
