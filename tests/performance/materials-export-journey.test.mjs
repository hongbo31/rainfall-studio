import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import test from "node:test";
import { ZipArchive } from "archiver";
import { recordMaterialsExportTelemetry, verifyMaterialsArchive } from "../../scripts/performance/materials-export-journey.mjs";

const digest = data => createHash("sha256").update(data).digest("hex");

async function archiveFixture(t, transform) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rainfall-materials-export-test-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const audio = Buffer.from("shared recording"), cover = Buffer.from("shared cover");
  const snapshot = { id: "work", title: "frozen title", revision: 1, lyrics: "original lyrics", assets: { audio_A: "audio", cover: "cover" } };
  const payload = { lyrics: { plainText: "plain lyrics" } };
  const batch = { id: "batch", snapshotHash: "frozen hash", mode: "production" };
  const unit = { id: "unit", workId: snapshot.id, accountId: "account", bindingId: "binding", destinations: ["netease"], snapshot, payload };
  const snapshotDigest = digest(JSON.stringify(snapshot));
  const prefix = `work-${snapshotDigest.slice(0, 8)}`;
  const coverName = "A/frozen title.png";
  const manifest = { formatVersion: 2, batchId: batch.id, mode: batch.mode, snapshotHash: batch.snapshotHash,
    exportedAt: "2026-12-03T00:00:00.000Z", units: [{ unitId: unit.id, workId: unit.workId, accountId: unit.accountId,
      bindingId: unit.bindingId, destinations: unit.destinations, recordingSlot: "audio_A", revision: 1, snapshotDigest, dataPrefix: prefix,
      assetFiles: { audio_A: "audio_A.wav", cover: coverName } }] };
  const content = new Map([
    ["README.txt", "未上传或发布任何作品。批次：batch"], ["manifest.json", JSON.stringify(manifest)],
    [`${prefix}/metadata.json`, JSON.stringify(snapshot)], [`${prefix}/publication-payload.json`, JSON.stringify(payload)],
    [`${prefix}/lyrics-original.txt`, snapshot.lyrics], [`${prefix}/lyrics.txt`, payload.lyrics.plainText],
    [`${prefix}/audio_A.wav`, audio], [`${prefix}/${coverName}`, cover],
  ]);
  transform?.(content, prefix, manifest);
  const file = path.join(root, "export.zip");
  const zip = new ZipArchive();
  const out = fs.createWriteStream(file);
  const done = finished(out);
  zip.pipe(out);
  for (const [name, data] of content) zip.append(data, { name });
  await zip.finalize();
  await done;
  return { file, fixture: { batch, units: [unit], media: {
    audio_A: { ext: "wav", bytes: audio.length, sha256: digest(audio) }, cover: { ext: "png", bytes: cover.length, sha256: digest(cover) },
  } } };
}

test("archive checker reads the actual ZIP entries, including frozen strings and all media bytes", async t => {
  const { file, fixture } = await archiveFixture(t);
  assert.equal((await verifyMaterialsArchive(file, fixture)).entries, 8);
});

test("archive checker rejects swapped frozen data, matching-size corrupt media, and unexpected entries", async t => {
  for (const [transform, message] of [
    [(files, prefix) => files.set(`${prefix}/audio_A.wav`, Buffer.alloc("shared recording".length)), /media SHA-256/u],
    [(files, prefix) => files.set(`${prefix}/lyrics.txt`, "live draft"), /frozen lyrics/u],
    [(files, _, manifest) => files.set("manifest.json", JSON.stringify({ ...manifest, snapshotHash: "live hash" })), /frozen manifest/u],
    [files => files.set("extra.txt", "extra"), /unexpected ZIP entry/u],
  ]) {
    const { file, fixture } = await archiveFixture(t, transform);
    await assert.rejects(verifyMaterialsArchive(file, fixture), message);
  }
});

test("materials metrics require one Main/Core export and one successful phase with both distinct blobs", () => {
  const event = (source, kind, name, count) => ({ source, kind, name, count, durationMs: 8 });
  const main = event("main", "main-rpc", "internal.export");
  const core = event("core", "core-request", "internal.export");
  const phase = event("core", "core-query-phase", "materials.export", 2);
  const good = { failures: [] };
  recordMaterialsExportTelemetry(good, [main, core, phase], 2);
  assert.deepEqual(good.failures, []);
  assert.equal(good.verifiedDistinctMedia, 2);
  const legacy = { failures: [] };
  recordMaterialsExportTelemetry(legacy, [main, core], 2, true);
  assert.deepEqual(legacy.failures, []);
  assert.equal(legacy.verifiedDistinctMedia, null);
  const failed = { failures: [] };
  recordMaterialsExportTelemetry(failed, [main, core, { ...phase, count: 5 }], 2);
  assert.deepEqual(failed.failures.map(failure => failure.name), ["materialsExport.distinctMedia"]);
});
