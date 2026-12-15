import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildSync } from "esbuild";

const code = buildSync({
  stdin: { contents: "export { sweepArchivedSunoWaves } from './src/main/suno-staging-retention';", resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
}).outputFiles[0].text;
const { sweepArchivedSunoWaves } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

const now = Date.parse("2026-12-15T08:00:00.000Z");
const old = new Date(now - 7 * 24 * 60 * 60 * 1000);
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const runId = id(1);
const itemId = runId + ":item:1";
const request = id(2);
const workId = id(3);
const assetId = id(4);
const externalId = request + ":A";

async function setup(t, updates = {}) {
  const build = path.resolve("..", "rainfall-studio-build");
  await fs.mkdir(build, { recursive: true });
  const root = await fs.mkdtemp(path.join(build, "suno-staging-retention-"));
  t.after(async () => {
    const absolute = path.resolve(root);
    assert.equal(path.dirname(absolute), build);
    assert.match(path.basename(absolute), /^suno-staging-retention-[a-zA-Z0-9]{6}$/u);
    await fs.rm(absolute, { recursive: true, force: true });
  });
  const data = Buffer.from("recorded");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const archived = { version: "A", assetId, sha256, externalId };
  const staged = path.join(root, "staging", "suno-cn", request, "A.wav");
  const final = path.join(root, "media", "sha256", sha256.slice(0, 2), sha256 + ".wav");
  const dbFile = path.join(root, "production", "library.sqlite");
  for (const file of [staged, final, dbFile]) await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(staged, data);
  await fs.utimes(staged, old, old);
  await fs.writeFile(final, updates.corrupt ? Buffer.from("damaged!") : data);
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE settings (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE works (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE assets (id TEXT PRIMARY KEY, data TEXT NOT NULL);");
  const put = (table, key, record) => db.prepare("INSERT INTO " + table + " (id,data) VALUES (?,?)").run(key, JSON.stringify(record));
  put("settings", "plan-center:stage:" + runId + ":" + itemId + ":music_submit:1", {
    value: { runId, itemId, stage: "music_submit", state: "succeeded", updatedAt: old.toISOString(),
      result: { trackingId: "suno-cn:" + request, songIds: [externalId, request + ":B"], sunoWavs: { requestId: request, sha256: [sha256, null] } } },
  });
  put("settings", "plan-center:stage:" + runId + ":" + itemId + ":music_assets:1", {
    value: { runId, itemId, stage: "music_assets", evidenceId: workId, updatedAt: old.toISOString(), state: "succeeded",
      result: { workId, versions: [archived] } },
  });
  if (updates.pending) put("settings", "plan-center:stage:" + runId + ":" + itemId + ":music_assets:2", {
    value: { stage: "music_assets", state: "unknown" },
  });
  put("settings", "plan-center:item:" + itemId, {
    value: { runId, state: updates.state ?? "completed", workId, updatedAt: old.toISOString(), versions: [archived] },
  });
  put("works", workId, { provider: "suno_cn", assets: { audio_A: assetId }, providerSongIds: [externalId] });
  put("assets", assetId, { bytes: data.length, kind: "audio", ext: "wav", sha256 });
  db.close();
  return { root, staged, final, data };
}

test("Suno reclaims only its seven-day old staged WAV after verifying the completed receipt and archived bytes", async t => {
  const { root, staged, final, data } = await setup(t);
  const result = await sweepArchivedSunoWaves(root, { now });
  assert.equal(result.eligible, 1);
  assert.equal(result.removed, 0);
  assert.deepEqual(await fs.readFile(staged), data);
  const apply = await sweepArchivedSunoWaves(root, { now, dryRun: false });
  assert.equal(apply.errors, 0);
  assert.equal(apply.removed, 1);
  assert.equal(apply.bytesRemoved, data.length);
  assert.deepEqual(await fs.readFile(final), data);
  await assert.rejects(fs.readFile(staged), { code: "ENOENT" });
});

test("Suno keeps staged WAVs if a later attempt is unresolved, the item is active or the archive hash changed", async t => {
  for (const change of [{ pending: true }, { state: "waiting" }, { corrupt: true }]) {
    const { root, staged, final, data } = await setup(t, change);
    const report = await sweepArchivedSunoWaves(root, { now, dryRun: false });
    assert.equal(report.removed, 0);
    assert.deepEqual(await fs.readFile(staged), data);
    assert.equal((await fs.stat(final)).size, data.length);
  }
});
