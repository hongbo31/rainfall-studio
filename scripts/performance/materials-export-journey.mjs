import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import yauzl from "yauzl";
import { seedManagedAsset } from "./media-range-journey.mjs";
import { hashFile, inventoryConfiguredDownloads } from "./work-audio-export-journey.mjs";

export const materialsExportBudgetsMs = Object.freeze({ exportMs: 2_000, concurrentRevisionMs: 250 });
const waveAndCoverCount = 2;
const digest = data => createHash("sha256").update(data).digest("hex");
const elapsed = (started, ended = performance.now()) => Number((ended - started).toFixed(1));

export function seedMaterialsExport(studio, artistId, accountId, outputRoot, audio) {
  const cover = seedManagedAsset(studio,
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aivsAAAAASUVORK5CYII=", "base64"),
    "image", "png", "image/png");
  const batchId = randomUUID(), otherBatchId = randomUUID(), bindingId = randomUUID();
  const assets = { audio_A: audio.id, cover: cover.id };
  const units = [], liveWorks = [];
  for (let index = 1; index <= 5; index++) {
    const live = studio.saveWork({ artistId, title: `当前草稿 ${index}`, lyrics: `已修改歌词 ${index}`, story: "", prompt: "", parameters: {}, rights: "", ai: "none" });
    studio.save("works", { ...live, revision: 2, assets, assetHistory: [audio.id, cover.id] });
    liveWorks.push({ id: live.id, title: live.title, lyrics: live.lyrics, revision: 2 });
    const snapshot = { id: live.id, revision: 1, title: `冻结发布材料 ${index}`, lyrics: `[主歌]\n冻结歌词 ${index}`, assets };
    const payload = { schemaVersion: 1, workId: live.id, workRevision: 1, title: snapshot.title,
      audio: { assetId: audio.id, sha256: audio.sha256, mime: audio.mime, bytes: audio.bytes },
      cover: { assetId: cover.id, sha256: cover.sha256, mime: cover.mime, bytes: cover.bytes },
      lyrics: { raw: snapshot.lyrics, plainText: `冻结歌词 ${index}` } };
    units.push({ id: randomUUID(), batchId, workId: live.id, accountId, bindingId, state: "manual",
      ...(index === 1 ? {} : { recordingSlot: "audio_A" }), destinations: ["netease"], snapshot, payload });
  }
  const batch = { id: batchId, mode: "production", state: "manual", snapshotHash: digest(JSON.stringify(units.map(unit => unit.snapshot))) };
  studio.save("batches", batch);
  studio.save("batches", { ...batch, id: otherBatchId });
  // The duplicate unit must point to the same snapshot prefix without re-archiving its files.
  units.push({ ...units[0], id: randomUUID(), destinations: ["qishui"] });
  for (const unit of units) studio.save("units", unit);
  fs.writeFileSync(path.join(studio.root, "performance-materials-export.json"), JSON.stringify(batchId), { flag: "wx" });
  const media = Object.fromEntries(Object.entries({ audio_A: audio, cover }).map(([role, asset]) => [role, {
    bytes: asset.bytes, sha256: asset.sha256, ext: asset.ext,
    source: path.join(studio.root, "media", "sha256", asset.sha256.slice(0, 2), `${asset.sha256}.${asset.ext}`),
  }]));
  return { batch, units, liveWorks, otherBatchId, outputRoot, media };
}

export function materialsExportCoverage(fixture) {
  if (!fixture) return {};
  return { materialsExportUnits: fixture.units.length,
    materialsExportSnapshots: new Set(fixture.units.map(unit => unit.snapshot.id)).size,
    materialsExportAudioBytes: fixture.media.audio_A.bytes, materialsExportAudioSha256: fixture.media.audio_A.sha256,
    materialsExportCoverBytes: fixture.media.cover.bytes, materialsExportCoverSha256: fixture.media.cover.sha256 };
}

export async function verifyMaterialsArchive(file, { batch, units, media }) {
  const expected = new Map();
  const expectedUnits = units.map(unit => {
    const { snapshot, payload } = unit;
    const snapshotDigest = digest(JSON.stringify(snapshot));
    const dataPrefix = `${snapshot.id}-${snapshotDigest.slice(0, 8)}`;
    expected.set(`${dataPrefix}/metadata.json`, { json: snapshot });
    expected.set(`${dataPrefix}/publication-payload.json`, { json: payload });
    expected.set(`${dataPrefix}/lyrics-original.txt`, { lyrics: snapshot.lyrics });
    expected.set(`${dataPrefix}/lyrics.txt`, { lyrics: payload.lyrics.plainText });
    const assetFiles = {};
    for (const [role, expectedMedia] of Object.entries(media)) {
      const relative = role === "cover" ? `A/${snapshot.title}.${expectedMedia.ext}` : `${role}.${expectedMedia.ext}`;
      assetFiles[role] = relative;
      expected.set(`${dataPrefix}/${relative}`, { media: expectedMedia });
    }
    return { unitId: unit.id, workId: unit.workId, recordingSlot: unit.recordingSlot ?? "audio_A", revision: snapshot.revision,
      accountId: unit.accountId, bindingId: unit.bindingId, destinations: unit.destinations, snapshotDigest, dataPrefix, assetFiles };
  });
  expected.set("README.txt", { readme: true });
  expected.set("manifest.json", { manifest: true });
  const entries = expected.size;
  const zip = await yauzl.openPromise(file, { strictFileNames: true, validateEntrySizes: true });
  try {
    for await (const entry of zip.eachEntry()) {
      const check = expected.get(entry.fileName);
      assert.ok(check, `unexpected ZIP entry ${entry.fileName}`);
      expected.delete(entry.fileName);
      if (check.media) {
        assert.equal(entry.uncompressedSize, check.media.bytes, `${entry.fileName} media size`);
        const hash = createHash("sha256");
        for await (const chunk of await zip.openReadStreamPromise(entry)) hash.update(chunk);
        assert.equal(hash.digest("hex"), check.media.sha256, `${entry.fileName} media SHA-256`);
        continue;
      }
      assert.ok(entry.uncompressedSize <= 256 * 1024, `oversized ZIP metadata ${entry.fileName}`);
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      if (check.readme) assert.ok(text.includes(batch.id) && text.includes("未上传或发布任何作品"), "ZIP local material notice");
      if (check.json) assert.deepEqual(JSON.parse(text), check.json, `${entry.fileName} frozen JSON`);
      if (check.lyrics !== undefined) assert.equal(text, check.lyrics, `${entry.fileName} frozen lyrics`);
      if (check.manifest) {
        const { exportedAt, ...manifest } = JSON.parse(text);
        assert.ok(typeof exportedAt === "string" && Number.isFinite(Date.parse(exportedAt)), "manifest export time");
        assert.deepEqual(manifest, { formatVersion: 2, batchId: batch.id, mode: batch.mode,
          snapshotHash: batch.snapshotHash, units: expectedUnits }, "frozen manifest");
      }
    }
    assert.equal(expected.size, 0, `missing ZIP entries: ${[...expected.keys()].join(", ")}`);
  } finally {
    zip.close();
  }
  return { entries };
}

export async function readMaterialsExportState(page, fixture) {
  return page.evaluate(async ({ batchId, workIds }) => {
    const [diagnostics, works] = await Promise.all([
      window.rainfall.call("publicationDiagnostics.read", { batchId }),
      window.rainfall.call("works.readMany", { ids: workIds }),
    ]);
    if (!diagnostics.ok || !works.ok) throw Error("MATERIALS_EXPORT_FIXTURE_MISSING");
    return { batch: diagnostics.value.batches.find(batch => batch.id === batchId),
      units: diagnostics.value.units.filter(unit => unit.batchId === batchId), targets: diagnostics.value.targets,
      works: works.value.map(({ id, title, lyrics, revision }) => ({ id, title, lyrics, revision })) };
  }, { batchId: fixture.batch.id, workIds: fixture.liveWorks.map(work => work.id) });
}

export async function measureOverlappingExport(exportFile, readRevision) {
  const started = performance.now();
  let exportEndedAt;
  const exporting = exportFile().then(result => {
    exportEndedAt = performance.now();
    return result;
  });
  // Give the export an opportunity to enter Core before issuing the status request.
  const measuring = delay(25).then(async () => {
    const revisionStarted = performance.now();
    const exportStillPending = exportEndedAt === undefined;
    const result = await readRevision();
    const revisionEndedAt = performance.now();
    assert.ok(result?.ok && typeof result.value === "string", "concurrent status response");
    return { concurrentRevisionMs: elapsed(revisionStarted, revisionEndedAt), exportStillPending, revisionEndedAt };
  });
  const [result, revision] = await Promise.all([exporting, measuring]);
  return { result, exportMs: elapsed(started, exportEndedAt), concurrentRevisionMs: revision.concurrentRevisionMs,
    exportStillPending: revision.exportStillPending, revisionCompletedDuringExport: revision.revisionEndedAt < exportEndedAt };
}

export async function exerciseMaterialsExport(fixture, invoke, readState, readRevision, measureBaseline = false) {
  const { batch, outputRoot } = fixture;
  const batchId = batch.id;
  const existing = inventoryConfiguredDownloads(outputRoot);
  const existingHashes = await Promise.all(existing.map(hashFile));
  const before = await readState(fixture);
  assert.deepEqual(before.batch, batch, "seeded material batch");
  assert.deepEqual(before.units, fixture.units, "seeded material units");
  const byId = (left, right) => left.id.localeCompare(right.id);
  assert.deepEqual(before.works.sort(byId), fixture.liveWorks.slice().sort(byId), "live drafts differ from the frozen snapshots");
  const rejected = [["materials", { batchId: fixture.otherBatchId }], ["materials", { batchId, destination: existing[0] }],
    ["backup", { batchId }], ["cover", { batchId }]];
  for (const [kind, input] of rejected) {
    const result = await invoke(kind, input);
    assert.equal(result?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", `rejected ${kind} invocation`);
  }
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), existing, "denied export changed the download folder");

  const { result, exportMs, concurrentRevisionMs, exportStillPending, revisionCompletedDuringExport } =
    await measureOverlappingExport(() => invoke("materials", { batchId }), readRevision);
  assert.equal(result?.ok, true, JSON.stringify(result?.error));
  assert.equal(result.value.uploaded, false, "export must be local");
  const file = result.value.path;
  assert.ok(typeof file === "string" && path.dirname(file) === outputRoot && /^Rainfall-materials-\d+\.zip$/u.test(path.basename(file)),
    "archive path is outside the pinned download directory or has an invalid name");
  assert.equal(fs.realpathSync(file), file, "archive path must be canonical");
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), [...existing, file].sort(), "export must leave exactly one new archive");
  const { entries } = await verifyMaterialsArchive(file, fixture);
  assert.deepEqual(await Promise.all(existing.map(hashFile)), existingHashes, "previous downloads changed");
  for (const asset of Object.values(fixture.media)) assert.equal(await hashFile(asset.source), asset.sha256, "managed source changed");
  const after = await readState(fixture);
  assert.deepEqual({ ...after, works: after.works.sort(byId) }, before, "export changed frozen batch or live records");

  const timings = { exportMs, concurrentRevisionMs };
  const failures = Object.entries(timings).filter(([name, ms]) => !(name === "concurrentRevisionMs" && measureBaseline) && ms > materialsExportBudgetsMs[name])
    .map(([name, measured]) => ({ name: `materialsExport.${name}`, measured, budget: materialsExportBudgetsMs[name] }));
  if (!measureBaseline && (!exportStillPending || !revisionCompletedDuringExport))
    failures.push({ name: "materialsExport.concurrentRevisionOverlap", exportStillPending, revisionCompletedDuringExport });
  return { ...timings, revisionCompletedDuringExport, zipBytes: fs.statSync(file).size, entries, resultFiles: 1, rejectedInvocations: rejected.length,
    preservedBatchAndExistingData: true, uploaded: false, measurementBaseline: measureBaseline, budgetsMs: materialsExportBudgetsMs, failures };
}

export function recordMaterialsExportTelemetry(report, events, expectedMedia = waveAndCoverCount, measureBaseline = false) {
  const main = events.filter(row => row.source === "main" && row.kind === "main-rpc" && row.name === "internal.export");
  const core = events.filter(row => row.source === "core" && row.kind === "core-request" && row.name === "internal.export");
  report.mainExportMs = main[0]?.durationMs;
  report.coreExportMs = core[0]?.durationMs;
  report.coreExportQueueWaitMs = core[0]?.queueWaitMs;
  if (main.length !== 1 || core.length !== 1 || [...main, ...core].some(row => !Number.isFinite(row.durationMs)))
    report.failures.push({ name: "materialsExport.transportCalls", main: main.length, core: core.length });
  const phases = events.filter(row => row.source === "core" && row.kind === "core-query-phase" && row.name === "materials.export");
  report.verifiedDistinctMedia = phases.length === 1 ? phases[0].count : null;
  if (!measureBaseline || phases.length) {
    if (report.verifiedDistinctMedia !== expectedMedia || !Number.isFinite(phases[0]?.durationMs))
      report.failures.push({ name: "materialsExport.distinctMedia", measured: report.verifiedDistinctMedia, expected: expectedMedia });
    else report.coreMaterialsPhaseMs = phases[0].durationMs;
  }
}
