import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import Database from "better-sqlite3";
import yauzl from "yauzl";
import { measureOverlappingExport } from "./materials-export-journey.mjs";
import { seedManagedAsset } from "./media-range-journey.mjs";
import { createExportFixtureWav, hashFile, inventoryConfiguredDownloads } from "./work-audio-export-journey.mjs";

export const backupExportBudgetsMs = Object.freeze({ exportMs: 5_000, concurrentRevisionMs: 250 });
const backupName = "performance-workspace-backup.zip";
const seededWavs = 5;
const approvalTable = "approvals";
const archiveDatabaseName = "database.sqlite";
const archiveManifestName = "manifest.json";

export function seedBackupWavRecords(studio, artistId) {
  const works = [];
  const wav = createExportFixtureWav();
  for (let index = 1; index <= seededWavs; index++) {
    wav.writeInt16LE(4_560 + index, wav.length - 2);
    const asset = seedManagedAsset(studio, wav, "audio", "wav", "audio/wav");
    const work = studio.saveWork({ artistId, title: `合成备份作品 ${index}`, lyrics: `备份歌词 ${index}`, story: "", prompt: "", parameters: {}, rights: "", ai: "none" });
    const assets = { audio_A: asset.id };
    studio.save("works", { ...work, assets, assetHistory: [asset.id] });
    works.push({ id: work.id, title: work.title, assets, revision: work.revision });
  }
  return works;
}

export function seedBackupExport(studio, artistId, outputRoot) {
  const works = seedBackupWavRecords(studio, artistId);
  const approval = { id: randomUUID(), approved: true, reason: "synthetic approval excluded from backup" };
  studio.save(approvalTable, approval);
  const privateFolder = path.join(studio.root, "credentials");
  fs.mkdirSync(privateFolder, { recursive: true });
  const privateFile = path.join(privateFolder, "performance-archive-exclusion.txt");
  fs.writeFileSync(privateFile, "synthetic private file excluded from backup\n", { flag: "wx" });
  fs.writeFileSync(path.join(outputRoot, "existing-workspace-backup.zip"), "existing synthetic backup\n", { flag: "wx" });
  fs.writeFileSync(path.join(studio.root, "performance-backup-export.json"), JSON.stringify("backup"), { flag: "wx" });
  const media = studio.all("assets").map(asset => {
    const name = `media/sha256/${asset.sha256.slice(0, 2)}/${asset.sha256}.${asset.ext}`;
    return { name, asset, source: path.join(studio.root, name) };
  });
  assert.equal(new Set(media.map(({ name }) => name)).size, media.length, "seeded backup paths must be distinct");
  return { media, works, approval, privateFile, outputRoot, destination: path.join(outputRoot, backupName),
    sourceDatabase: studio.repo.filename, verificationRoot: path.dirname(studio.root) };
}

export function backupExportCoverage(fixture) {
  if (!fixture) return {};
  return { backupExportPaths: fixture.media.map(({ name, asset }) => ({ name, bytes: asset.bytes }))
    .sort((left, right) => left.name.localeCompare(right.name)) };
}

function verifyDatabase(file, fixture, source = false) {
  const database = new Database(path.toNamespacedPath(file), { readonly: true, fileMustExist: true });
  try {
    if (!source) assert.equal(database.pragma("quick_check", { simple: true }), "ok", "backup SQLite integrity");
    const approvals = database.prepare("SELECT data FROM approvals").all().map(({ data }) => JSON.parse(data));
    assert.deepEqual(approvals, source ? [fixture.approval] : [], source ? "source approval preserved" : "backup excludes approvals");
    const getAsset = database.prepare("SELECT data FROM assets WHERE id = ?");
    for (const { asset } of fixture.media) assert.deepEqual(JSON.parse(getAsset.get(asset.id)?.data ?? "null"), asset, "backup asset metadata");
    const getWork = database.prepare("SELECT data FROM works WHERE id = ?");
    for (const expected of fixture.works) {
      const { id, title, assets, revision } = JSON.parse(getWork.get(expected.id)?.data ?? "{}");
      assert.deepEqual({ id, title, assets, revision }, expected, "backup work record");
    }
  } finally {
    database.close();
  }
}

async function containsApprovalBytes(file, approvalId) {
  if (!approvalId) return false;
  const marker = Buffer.from(approvalId, "utf8");
  let tail = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(file)) {
    const bytes = Buffer.concat([tail, chunk]);
    if (bytes.includes(marker)) return true;
    tail = bytes.subarray(Math.max(0, bytes.length - marker.length + 1));
  }
  return false;
}

export async function verifyWorkspaceBackup(file, fixture) {
  const expectedMedia = new Map(fixture.media.map(({ name, asset }) => [name, asset]));
  const entries = new Map();
  const seen = new Set();
  const directory = fs.mkdtempSync(path.join(fixture.verificationRoot, "backup-verify-"));
  const dbFile = path.join(directory, archiveDatabaseName);
  let manifest;
  let zip;
  try {
    zip = await yauzl.openPromise(file, { strictFileNames: true, validateEntrySizes: true });
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      assert.ok(!seen.has(name), `duplicate backup entry ${name}`);
      seen.add(name);
      assert.notEqual((entry.externalFileAttributes >>> 16) & 0xf000, 0xa000, `linked backup entry ${name}`);
      if (name === archiveManifestName) {
        assert.ok(entry.uncompressedSize <= 256 * 1024, "oversized backup manifest");
        const chunks = [];
        for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
        manifest = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        continue;
      }
      if (name === archiveDatabaseName) {
        assert.ok(entry.uncompressedSize > 0 && entry.uncompressedSize <= 512 * 1024 * 1024, "backup SQLite size");
        await pipeline(await zip.openReadStreamPromise(entry), fs.createWriteStream(dbFile, { flags: "wx" }));
        entries.set(name, { name, bytes: entry.uncompressedSize, sha256: await hashFile(dbFile) });
        continue;
      }
      const asset = expectedMedia.get(name);
      assert.ok(asset, `unexpected backup entry ${name}`);
      assert.equal(entry.uncompressedSize, asset.bytes, `${name} backup media size`);
      const hash = createHash("sha256");
      for await (const chunk of await zip.openReadStreamPromise(entry)) hash.update(chunk);
      const sha256 = hash.digest("hex");
      assert.equal(sha256, asset.sha256, `${name} backup media SHA-256`);
      entries.set(name, { name, bytes: entry.uncompressedSize, sha256 });
    }
    assert.equal(entries.size, expectedMedia.size + 1, "backup entry count");
    const { files, createdAt, ...format } = manifest ?? {};
    assert.deepEqual(format, { formatVersion: 1, schemaVersion: 3, appVersion: "0.2.0", mode: "production" }, "backup format and mode");
    assert.ok(typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt)), "backup timestamp");
    assert.ok(Array.isArray(files), "backup manifest entries");
    const compareNames = (left, right) => left.name.localeCompare(right.name);
    assert.deepEqual([...files].sort(compareNames), [...entries.values()].sort(compareNames), "backup manifest file digests");
    assert.ok(entries.has(archiveDatabaseName), "backup SQLite entry");
    verifyDatabase(dbFile, fixture);
    return { entries: entries.size + 1, databaseBytes: entries.get(archiveDatabaseName).bytes,
      databaseSha256: entries.get(archiveDatabaseName).sha256, approvalsExcluded: true,
      approvalBytesRetained: await containsApprovalBytes(dbFile, fixture.approval?.id) };
  } finally {
    zip?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

export async function exerciseBackupExport(fixture, invoke, readRevision, measureBaseline = false) {
  const { outputRoot, destination, media } = fixture;
  const existing = inventoryConfiguredDownloads(outputRoot);
  const existingHashes = await Promise.all(existing.map(hashFile));
  const privateHash = await hashFile(fixture.privateFile);
  verifyDatabase(fixture.sourceDatabase, fixture, true);
  assert.ok(!fs.existsSync(destination), "backup target starts empty");
  const rejected = [["backup", { destination: existing[0] }], ["backup", { path: fixture.sourceDatabase }],
    ["diagnostics", {}], ["materials", {}]];
  for (const [kind, input] of rejected) {
    const result = await invoke(kind, input);
    assert.equal(result?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", `rejected ${kind} invocation`);
  }
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), existing, "denied backup changed the download folder");
  const { result, exportMs, concurrentRevisionMs, exportStillPending, revisionCompletedDuringExport } =
    await measureOverlappingExport(() => invoke("backup", {}), readRevision);
  assert.equal(result?.ok, true, JSON.stringify(result?.error));
  assert.equal(result.value.path, destination, "backup result must reference the fixed destination");
  assert.equal(fs.realpathSync(destination), destination, "backup destination must be canonical");
  assert.equal(result.value.secretsIncluded, false);
  assert.equal(result.value.assets, media.length);
  assert.equal(await hashFile(destination), result.value.sha256, "backup response SHA-256");
  const verified = await verifyWorkspaceBackup(destination, fixture);
  if (!measureBaseline) assert.equal(verified.approvalBytesRetained, false, "backup retained deleted approval bytes");
  const repeated = await invoke("backup", {});
  assert.equal(repeated?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", "the offline retry cannot reuse an occupied selected path");
  assert.equal(await hashFile(destination), result.value.sha256, "retry changed committed backup");
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), [...existing, destination].sort(), "backup must leave exactly one new archive");
  assert.deepEqual(await Promise.all(existing.map(hashFile)), existingHashes, "previous downloads changed");
  for (const { source, asset } of media) assert.equal(await hashFile(source), asset.sha256, "managed source changed");
  assert.equal(await hashFile(fixture.privateFile), privateHash, "private source sentinel changed");
  verifyDatabase(fixture.sourceDatabase, fixture, true);

  const timings = { exportMs, concurrentRevisionMs };
  const failures = Object.entries(timings).filter(([name, ms]) => !(name === "concurrentRevisionMs" && measureBaseline) && ms > backupExportBudgetsMs[name])
    .map(([name, measured]) => ({ name: `backupExport.${name}`, measured, budget: backupExportBudgetsMs[name] }));
  if (!measureBaseline && (!exportStillPending || !revisionCompletedDuringExport))
    failures.push({ name: "backupExport.concurrentRevisionOverlap", exportStillPending, revisionCompletedDuringExport });
  return { ...verified, ...timings, revisionCompletedDuringExport, zipBytes: fs.statSync(destination).size, archiveSha256: result.value.sha256,
    assets: media.length, resultFiles: 1, rejectedInvocations: rejected.length + 1, preservedSourceAndExistingData: true,
    secretsIncluded: false, measurementBaseline: measureBaseline, budgetsMs: backupExportBudgetsMs, failures };
}

export function recordBackupExportTelemetry(report, events, expectedMedia, measureBaseline = false) {
  const main = events.filter(row => row.source === "main" && row.kind === "main-rpc" && row.name === "internal.export");
  const core = events.filter(row => row.source === "core" && row.kind === "core-request" && row.name === "internal.export");
  report.mainExportMs = main[0]?.durationMs;
  report.coreExportMs = core[0]?.durationMs;
  report.coreExportQueueWaitMs = core[0]?.queueWaitMs;
  if (main.length !== 1 || core.length !== 1 || [...main, ...core].some(row => !Number.isFinite(row.durationMs)))
    report.failures.push({ name: "backupExport.transportCalls", main: main.length, core: core.length });
  const phases = events.filter(row => row.source === "core" && row.kind === "core-query-phase" && row.name === "backup.export");
  report.verifiedUniqueMedia = phases.length === 1 ? phases[0].count : null;
  if (!measureBaseline || phases.length) {
    if (report.verifiedUniqueMedia !== expectedMedia || !Number.isFinite(phases[0]?.durationMs))
      report.failures.push({ name: "backupExport.uniqueMedia", measured: report.verifiedUniqueMedia, expected: expectedMedia });
    else report.coreBackupPhaseMs = phases[0].durationMs;
  }
}
