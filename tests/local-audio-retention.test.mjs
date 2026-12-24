import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: { contents: 'export { cleanupLocalSongAudioInSlices } from "./src/core/local-audio-retention"; export { Repository } from "./src/core/database";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname", "__filename"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(), path.resolve("package.json"),
);
const { cleanupLocalSongAudioInSlices, Repository } = mod.exports;
const now = Date.parse("2026-12-18T02:00:00Z");
const day = 86_400_000;
const pending = "local-audio-retention:pending:";
const checkpoint = async step => step();
const cleanup = studio => cleanupLocalSongAudioInSlices(studio, checkpoint, () => true, now);

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-audio-retention-"));
  const repo = new Repository(path.join(root, "library.sqlite"));
  t.after(() => {
    repo.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const studio = { root, repo, db: repo.db, mode: "production", now: () => new Date(now),
    all: table => repo.all(table), save: (table, row) => repo.save(table, row) };

  function recording(id, age, modifiedAge = age) {
    const contents = Buffer.from("recording-" + id);
    const sha256 = createHash("sha256").update(contents).digest("hex");
    const file = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + ".wav");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    const modifiedAt = new Date(now - modifiedAge * day);
    fs.utimesSync(file, modifiedAt, modifiedAt);
    const asset = { id, kind: "audio", ext: "wav", bytes: contents.length, sha256,
      createdAt: new Date(now - age * day).toISOString() };
    repo.save("assets", asset);
    return { ...asset, file };
  }
  function work(id, parts, overrides) {
    const assets = Object.fromEntries(parts.map((part, index) => [index ? "audio_B" : "audio_A", part.id]));
    const song = { id, title: id, lyrics: "保留歌词", alternateTitle: "保留第二首歌名",
      source: "external", provider: "suno_cn", revision: 1, assets: { ...assets, cover: "cover" },
      assetHistory: [...parts.map(p => p.id), "cover"], providerSongIds: parts.map(p => p.id + "-remote"),
      audioVersions: parts.map(p => ({ assetId: p.id, providerSongId: p.id + "-remote" })), ...overrides };
    repo.save("works", song);
    return song;
  }
  return { root, repo, studio, recording, work };
}

test("A/B recordings expire together; work information, cover, archive and playback counts are preserved consistently", async t => {
  const { root, repo, studio, recording, work } = fixture(t);
  const old = [recording("one-A", 8), recording("one-B", 9)];
  work("expired", old);
  work("protected-by-age", [recording("two-A", 10), recording("two-B", 7)]);
  work("recently-copied", [recording("three", 10, 1)]);
  work("manual-import", [recording("four", 12)], { source: "manual" });
  const archive = path.join(root, "exported.wav");
  fs.copyFileSync(old[0].file, archive);
  repo.save("settings", { id: "download-archive:work:expired", value: { files: [archive] } });
  fs.writeFileSync(path.join(root, "untracked.wav"), "keep");
  assert.equal(repo.workSummary().audioA, 4);
  assert.deepEqual(await cleanup(studio), {
    works: 1, files: 2, bytes: old.reduce((total, part) => total + part.bytes, 0), failures: 0,
  });
  assert.ok(old.every(part => !fs.existsSync(part.file) && !repo.maybe("assets", part.id)));
  const saved = repo.get("works", "expired");
  assert.deepEqual(saved.assets, { cover: "cover" });
  assert.deepEqual(saved.assetHistory, ["cover"]);
  assert.deepEqual(saved.providerSongIds, ["one-A-remote", "one-B-remote"]);
  assert.equal(saved.lyrics, "保留歌词");
  assert.equal(saved.alternateTitle, "保留第二首歌名");
  assert.equal(saved.localAudioExpiredAt, new Date(now).toISOString());
  assert.equal(repo.workSummary().total, 4);
  assert.equal(repo.workSummary().audioA, 3);
  assert.ok(fs.existsSync(archive));
  assert.ok(fs.existsSync(path.join(root, "untracked.wav")));
  assert.deepEqual(await cleanup(studio), { works: 0, files: 0, bytes: 0, failures: 0 });
});

test("retention skips shared audio, active plans, items awaiting reconciliation and files outside managed storage", async t => {
  const { root, repo, studio, recording, work } = fixture(t);
  const [shared, active, uncertain, linked, unknown] =
    ["shared", "active", "uncertain", "linked", "unknown"].map(id => recording(id, 9));
  work("managed-shared", [shared]);
  work("manual-shared", [shared], { source: "manual" });
  work("active-plan", [active]);
  work("awaiting-reconciliation", [uncertain]);
  work("linked-path", [linked]);
  work("unknown-origin", [unknown], { providerSongIds: [] });
  repo.save("settings", { id: "plan-center:run:active", value: { id: "active", state: "running" } });
  repo.save("settings", { id: "plan-center:item:active", value: { workId: "active-plan", runId: "active", state: "waiting_workflow" } });
  repo.save("settings", { id: "plan-center:item:uncertain", value: { workId: "awaiting-reconciliation", state: "unknown" } });
  const outside = path.join(root, "elsewhere");
  fs.renameSync(path.dirname(linked.file), outside);
  fs.symlinkSync(outside, path.dirname(linked.file), "junction");
  const report = await cleanup(studio);
  assert.equal(report.files, 0);
  assert.equal(repo.workSummary().audioA, 6);
  assert.ok(fs.existsSync(path.join(outside, path.basename(linked.file))));
});

test("completed songs expire within blocked plans while incomplete, unreconciled, and publishing songs stay", async t => {
  const { repo, studio, recording, work } = fixture(t);
  const completed = [recording("completed-A", 8), recording("completed-B", 8)];
  work("completed-song", completed);
  work("unfinished-song", [recording("unfinished", 8)]);
  work("published-unknown", [recording("published-unknown", 8)]);
  work("generation-unknown", [recording("generation-unknown", 8)]);
  repo.save("settings", { id: "plan-center:run:batch", value: { id: "batch", state: "blocked" } });
  for (const [id, state, runId] of [
    ["completed-song", "completed", "batch"],
    ["unfinished-song", "blocked", "batch"],
    ["published-unknown", "completed", "batch"],
    ["generation-unknown", "unknown", "finished-run"],
  ]) {
    repo.save("settings", { id: "plan-center:item:" + id, value: { id, state, runId, workId: id } });
  }
  repo.save("settings", { id: "plan-center:publish:uncertain", value: { itemId: "published-unknown", state: "unknown" } });
  const report = await cleanup(studio);
  assert.equal(report.works, 1);
  assert.equal(report.files, 2);
  assert.ok(completed.every(asset => !fs.existsSync(asset.file)));
  assert.ok(!repo.get("works", "completed-song").assets.audio_A);
  for (const id of ["unfinished-song", "published-unknown", "generation-unknown"])
    assert.ok(repo.get("works", id).assets.audio_A);
});

test("retries a locked file without deleting a newer replacement and bypasses simulation", async t => {
  const { repo, studio, recording, work } = fixture(t);
  const old = recording("locked", 8);
  work("old-work", [old]);
  assert.equal((await cleanup({ ...studio, mode: "simulation" })).files, 0);
  assert.ok(fs.existsSync(old.file));
  const remove = fs.unlinkSync;
  try {
    fs.unlinkSync = file => {
      if (file === old.file) throw Object.assign(Error("busy"), { code: "EBUSY" });
      return remove(file);
    };
    assert.equal((await cleanup(studio)).failures, 1);
    assert.ok(repo.maybe("settings", pending + old.id));
    assert.ok(fs.existsSync(old.file));
  } finally { fs.unlinkSync = remove; }
  const restored = recording("locked", 0);
  work("restored-work", [restored]);
  assert.equal((await cleanup(studio)).files, 0);
  assert.ok(fs.existsSync(old.file));
  assert.equal(repo.maybe("settings", pending + old.id), undefined);
});

test("cleanup yields between slices and refreshes ownership and protection from both SQLite connections", async t => {
  const { root, repo, studio, recording, work } = fixture(t);
  const old = Array.from({ length: 3 }, (_, i) => recording("sliced-" + i, 9));
  for (let i = 0; i < old.length; i++) work("owner-" + i, [old[i]]);
  const secondConnection = new Repository(path.join(root, "library.sqlite"));
  const unlink = fs.unlinkSync;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let interleaved = false;
  fs.unlinkSync = file => {
    if (file === old[0].file) Atomics.wait(pause, 0, 0, 35);
    return unlink(file);
  };
  try {
    const checkpoint = async step => {
      if (!interleaved && !fs.existsSync(old[0].file)) {
        interleaved = true;
        work("new-owner", [old[1]], { source: "manual" });
        secondConnection.save("settings", { id: "plan-center:item:new-reconciliation",
          value: { workId: "owner-2", state: "unknown" } });
      }
      return step();
    };
    const report = await cleanupLocalSongAudioInSlices(studio, checkpoint, () => true, now);
    assert.ok(interleaved);
    assert.equal(report.files, 1);
    assert.equal(report.failures, 0);
    for (const i of [1, 2]) {
      assert.ok(fs.existsSync(old[i].file));
      assert.equal(repo.get("works", "owner-" + i).assets.audio_A, old[i].id);
    }
  } finally {
    fs.unlinkSync = unlink;
    secondConnection.close();
  }
});

test("cleanup rechecks ownership after an external write during file verification", async t => {
  const { root, repo, studio, recording, work } = fixture(t);
  const old = recording("sliced-race", 9);
  const original = work("sliced-race-owner", [old]);
  const external = new Repository(path.join(root, "library.sqlite"));
  const lstat = fs.lstatSync;
  let ownershipChanged = false;
  fs.lstatSync = (file, ...options) => {
    if (file === old.file && !ownershipChanged) {
      ownershipChanged = true;
      external.save("works", { ...original, id: "sliced-race-shared", source: "manual" });
    }
    return lstat(file, ...options);
  };
  try {
    const report = await cleanup(studio);
    assert.ok(ownershipChanged);
    assert.equal(report.files, 0);
    assert.equal(report.failures, 0);
    assert.ok(fs.existsSync(old.file));
    assert.equal(repo.get("works", original.id).assets.audio_A, old.id);
  } finally {
    fs.lstatSync = lstat;
    external.close();
  }
});

test("cleanup checkpoints stop when the workspace scope changes", async t => {
  const { repo, studio, recording, work } = fixture(t);
  const old = recording("deferred", 9);
  work("deferred-owner", [old]);
  let checks = 0;
  const report = await cleanupLocalSongAudioInSlices(studio, checkpoint, () => ++checks === 1, now);
  assert.equal(report.deferred, true);
  assert.equal(report.files, 0);
  assert.ok(fs.existsSync(old.file));
  assert.equal(repo.get("works", "deferred-owner").assets.audio_A, old.id);
});
