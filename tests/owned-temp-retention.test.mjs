import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";

const code = buildSync({
  stdin: { contents: "export * from './src/shared/owned-temp'; export * from './src/main/owned-temp-retention'; export * from './src/main/offline-account-cache-retention';", resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
}).outputFiles[0].text;
const { createOwnedTemporaryDirectory, ownershipMarker, sweepOwnedTemporaryDirectories, sweepOfflineAccountBrowserCaches } =
  await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
const week = 7 * 24 * 60 * 60 * 1000;
const now = Date.parse("2026-12-15T08:00:00.000Z");
const deadPid = 0x7fffffff;

async function fixture(t) {
  const build = path.resolve("..", "rainfall-studio-build");
  await fs.mkdir(build, { recursive: true });
  const root = await fs.mkdtemp(path.join(build, "owned-temp-retention-"));
  t.after(async () => {
    const absolute = path.resolve(root);
    assert.equal(path.dirname(absolute), build);
    assert.match(path.basename(absolute), /^owned-temp-retention-[a-zA-Z0-9]{6}$/u);
    await fs.rm(absolute, { recursive: true, force: true });
  });
  return root;
}

async function createFixture(root, kind, age, pid = deadPid) {
  const scope = kind === "managed-import" ? "staging" : "runtime";
  const dir = await createOwnedTemporaryDirectory(path.join(root, scope), kind);
  const marker = path.join(dir.directory, ownershipMarker);
  const data = JSON.parse(await fs.readFile(marker, "utf8"));
  const at = now - age;
  await fs.writeFile(marker, JSON.stringify({ ...data, createdAt: at, ownerPid: pid }));
  await fs.utimes(marker, new Date(at), new Date(at));
  const file = path.join(dir.directory, scope === "staging" ? "asset" : "RainfallStudioClient-0.12.0-preview34-delta.nupkg");
  await fs.writeFile(file, "example");
  await fs.utimes(file, new Date(at), new Date(at));
  return { ...dir, file, marker };
}

const exists = file => fs.lstat(file).then(() => true, () => false);

test("owned staging expires at exactly seven days and dry run leaves every file intact", async t => {
  const root = await fixture(t);
  const before = await createFixture(root, "managed-import", week - 1000);
  const at = await createFixture(root, "managed-import", week);
  const after = await createFixture(root, "app-update-delta", week + 1000);
  const dryRun = await sweepOwnedTemporaryDirectories(root, { now, dryRun: true });
  assert.equal(dryRun.eligible, 2);
  assert.equal(dryRun.removed, 0);
  assert.equal(dryRun.bytesEligible, 14);
  assert.equal(await exists(at.file), true);
  const deletion = await sweepOwnedTemporaryDirectories(root, { now });
  assert.equal(deletion.removed, 2);
  assert.equal(deletion.bytesRemoved, 14);
  assert.equal(deletion.errors, 0);
  assert.equal(await exists(at.directory), false);
  assert.equal(await exists(after.directory), false);
  assert.equal(await exists(before.file), true);
  assert.equal((await sweepOwnedTemporaryDirectories(root, { now })).removed, 0);
});

test("keeps active owners, recent payload writes, protected roots and unknown files", async t => {
  const root = await fixture(t);
  const active = await createFixture(root, "app-update-delta", week + 1000, process.pid);
  const fresh = await createFixture(root, "managed-import", week + 1000);
  await fs.utimes(fresh.file, new Date(now), new Date(now));
  const protectedEntry = await createFixture(root, "managed-import", week + 1000);
  const moved = await createFixture(root, "managed-import", week + 1000);
  const movedPath = path.join(path.dirname(moved.directory), "managed-import-abcd01");
  await fs.rename(moved.directory, movedPath);
  const unknown = await createFixture(root, "managed-import", week + 1000);
  const userFile = path.join(unknown.directory, "user-song.wav");
  await fs.writeFile(userFile, "retain");

  const report = await sweepOwnedTemporaryDirectories(root, { now, protectedRoots: [protectedEntry.file] });
  assert.deepEqual(report.skipped, { ownerActive: 1, withinRetention: 1, protected: 1, unverified: 2 });
  assert.equal(report.removed, 0);
  assert.equal(await exists(active.file), true);
  assert.equal(await exists(fresh.file), true);
  assert.equal(await exists(userFile), true);
  assert.equal(await exists(path.join(movedPath, "asset")), true);
  assert.equal(await exists(protectedEntry.file), true);
});

test("skips linked roots, directories and payloads without touching external data", async t => {
  const root = await fixture(t);
  const external = await fixture(t);
  const current = await createFixture(root, "managed-import", week + 1000);
  const source = path.join(external, "file");
  const linked = path.join(root, "staging", "managed-import-abcdef");
  await fs.writeFile(source, "retain");
  await fs.unlink(current.file);
  try {
    await fs.link(source, current.file);
    await fs.symlink(external, linked, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error.code === "EPERM") {
      t.skip("symbolic link creation blocked");
      return;
    }
    throw error;
  }
  const rootLink = path.join(external, "linked");
  await fs.symlink(root, rootLink, process.platform === "win32" ? "junction" : "dir");
  assert.equal((await sweepOwnedTemporaryDirectories(rootLink, { now })).skipped.invalidRoot, 1);
  const report = await sweepOwnedTemporaryDirectories(root, { now });
  assert.equal(report.skipped.unverified, 2);
  assert.equal(report.removed, 0);
  assert.equal(await fs.readFile(source, "utf8"), "retain");
  assert.equal(await exists(current.file), true);
});

test("retries after a live sweep lock ends and reclaims a valid dead lock", async t => {
  const root = await fixture(t);
  const at = await createFixture(root, "managed-import", week);
  const lock = path.join(root, ".rainfall-owned-temp-sweep.lock");
  await fs.writeFile(lock, String(process.pid));
  const blocked = await sweepOwnedTemporaryDirectories(root, { now });
  assert.equal(blocked.skipped.sweepBusy, 1);
  assert.equal(await exists(at.file), true);
  await fs.writeFile(lock, String(deadPid));
  assert.equal((await sweepOwnedTemporaryDirectories(root, { now })).removed, 1);
  assert.equal(await exists(lock), false);
});

test("producer immediately disposes a registered staging directory it still owns", async t => {
  const root = await fixture(t);
  const temp = await createOwnedTemporaryDirectory(path.join(root, "staging"), "managed-import");
  await fs.writeFile(path.join(temp.directory, "asset"), "data");
  assert.equal(await exists(path.join(temp.directory, ownershipMarker)), true);
  await temp.dispose();
  await temp.dispose();
  assert.equal(await exists(temp.directory), false);
});

test("offline browser cache retention removes only whole expired cache units for idle accounts", async t => {
  const root = await fixture(t);
  const accounts = path.join(root, "browser-sessions", "accounts");
  const profile = path.join(accounts, "00000000-0000-4000-8000-000000000001");
  const active = path.join(accounts, "00000000-0000-4000-8000-000000000002");
  const old = new Date(now - week);
  async function cache(parent, name, renewed = false) {
    const directory = path.join(parent, "Default", name);
    const data = path.join(directory, "index");
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(data, "cache");
    await fs.utimes(data, renewed ? new Date(now) : old, renewed ? new Date(now) : old);
    await fs.utimes(directory, old, old);
    return directory;
  }
  const cacheDir = await cache(profile, "Cache");
  const codeDir = await cache(profile, "Code Cache", true);
  const gpuDir = await cache(active, "GPUCache");
  const database = path.join(profile, "Default", "Cookies");
  await fs.writeFile(database, "login-state");
  await fs.utimes(database, old, old);
  const options = { now, confirmProfileIdle: async account => account !== active };
  const dryRun = await sweepOfflineAccountBrowserCaches(root, { ...options, dryRun: true });
  assert.equal(dryRun.bytesEligible, 5);
  assert.equal(await exists(cacheDir), true);
  const report = await sweepOfflineAccountBrowserCaches(root, options);
  assert.equal(report.removed, 1);
  assert.equal(report.bytesRemoved, 5);
  assert.equal(report.errors, 0);
  assert.equal(await exists(cacheDir), false);
  assert.equal(await exists(codeDir), true);
  assert.equal(await exists(gpuDir), true);
  assert.equal(await fs.readFile(database, "utf8"), "login-state");
});

test("offline scan rechecks the account process condition before deleting", async t => {
  const root = await fixture(t);
  const directory = path.join(root, "browser-sessions", "accounts", "00000000-0000-4000-8000-000000000003", "GPUCache");
  await fs.mkdir(directory, { recursive: true });
  const old = new Date(now - week);
  await fs.utimes(directory, old, old);
  let checks = 0;
  const report = await sweepOfflineAccountBrowserCaches(root, { now, confirmProfileIdle: () => ++checks === 1 });
  assert.equal(report.eligible, 1);
  assert.equal(report.removed, 0);
  assert.equal(await exists(directory), true);
});

test("an Squirrel feed contains only the updater payload while the outer envelope owns cleanup", async t => {
  const root = await fixture(t);
  const owner = await createFixture(root, "app-update-delta", week);
  const feed = path.join(owner.directory, "feed");
  await fs.mkdir(feed);
  await fs.rename(owner.file, path.join(feed, path.basename(owner.file)));
  assert.deepEqual(await fs.readdir(feed), [path.basename(owner.file)]);
  assert.equal((await sweepOwnedTemporaryDirectories(root, { now })).removed, 1);
  assert.equal(await exists(owner.directory), false);
});
