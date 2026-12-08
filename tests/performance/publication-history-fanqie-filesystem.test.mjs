import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from './src/core/studio';
    export { fanqieUploadHistory } from './src/core/fanqie-publication-history';
    export { readPublicationHistory } from './src/core/publication-history';
  ` },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Studio, fanqieUploadHistory, readPublicationHistory } = mod.exports;

function fixtureRoot(t, close) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-fanqie-history-cache-"));
  const dataRoot = path.resolve(root);
  t.after(() => {
    close?.();
    if (path.dirname(dataRoot) !== path.resolve(os.tmpdir()) ||
        !path.basename(dataRoot).startsWith("rainfall-fanqie-history-cache-") || fs.realpathSync(dataRoot) !== dataRoot)
      throw Error("FANQIE_HISTORY_FIXTURE_CLEANUP_REJECTED");
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  return dataRoot;
}

test("Fanqie upload history reuses a validated directory snapshot on unchanged refreshes", async t => {
  let studio;
  const dataRoot = fixtureRoot(t, () => studio?.close());

  studio = new Studio(dataRoot, "production");
  const accountId = "9e871d73-f7d4-42bb-83b2-476e6a5a017f";
  const accountKey = "b".repeat(64);
  studio.repo.save("accounts", { id: accountId, provider: "fanqie", name: "Synthetic" });
  const folder = path.join(dataRoot, "production", "fanqie", "accounts", accountId, "uploads");
  fs.mkdirSync(folder, { recursive: true });
  const now = "2026-12-02T00:00:00.000Z";
  for (let index = 0; index < 3_000; index++) {
    const ordinal = index.toString(16);
    const id = ordinal.padStart(64, "0");
    const job = {
      id,
      accountKey,
      title: `Synthetic song ${index}`,
      officialRecord: { id: String(7619704199700000000n + BigInt(index)), title: `Synthetic song ${index}`, stage: "published", createdAtText: now },
      updatedAt: now,
      input: { workId: `00000000-0000-4000-8000-${ordinal.padStart(12, "0")}`, authors: { singer: "Synthetic singer" } },
    };
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify(job));
  }

  let fakeNow = Date.now();
  t.mock.method(Date, "now", () => fakeNow);
  let uploadFileStats = 0;
  let uploadFolderReads = 0;
  let uploadFileReads = 0;
  const originalLstat = fs.promises.lstat;
  const originalReaddir = fs.promises.readdir;
  const originalReadFile = fs.promises.readFile;
  const uploadFolderPath = path.resolve(fs.realpathSync.native(folder)).toLowerCase();
  const receiptPrefix = uploadFolderPath + path.sep;
  t.mock.method(fs.promises, "lstat", function (file, ...args) {
    if (typeof file === "string" && path.resolve(file).toLowerCase().startsWith(receiptPrefix) && file.toLowerCase().endsWith(".json")) uploadFileStats++;
    return originalLstat.call(this, file, ...args);
  });
  t.mock.method(fs.promises, "readdir", function (directory, ...args) {
    if (typeof directory === "string" && path.resolve(directory).toLowerCase() === uploadFolderPath) uploadFolderReads++;
    return originalReaddir.call(this, directory, ...args);
  });
  t.mock.method(fs.promises, "readFile", function (file, ...args) {
    if (typeof file === "string" && path.resolve(file).toLowerCase().startsWith(receiptPrefix) && file.toLowerCase().endsWith(".json")) uploadFileReads++;
    return originalReadFile.call(this, file, ...args);
  });

  const read = reportMetric => fanqieUploadHistory(studio.repo, dataRoot, new Map([[accountId, "Synthetic"]]), reportMetric);
  const coldMetrics = [];
  const collectColdMetric = (name, durationMs, count) => coldMetrics.push({ name, durationMs, count });
  const coldStarted = performance.now();
  const [cold, concurrentCold] = await Promise.all([read(collectColdMetric), read(collectColdMetric)]);
  const coldMs = performance.now() - coldStarted;
  assert.equal(cold.length, 3_000);
  assert.equal(concurrentCold.length, 3_000);
  assert.equal(uploadFileStats, 3_000, "cold read must verify every receipt file");
  assert.equal(uploadFolderReads, 1, "cold read must enumerate the upload directory once");
  assert.equal(uploadFileReads, 3_000, "cold read must parse each verified receipt once");
  const metric = name => coldMetrics.find(sample => sample.name === name);
  for (const name of ["file-lstat-work", "file-content-read-work", "file-json-parse-work", "file-schema-validation-work"]) {
    assert.equal(metric(name)?.count, 3_000, `${name} should account for each cold receipt`);
  }

  uploadFileStats = 0;
  uploadFolderReads = 0;
  uploadFileReads = 0;
  const samples = [];
  for (let index = 0; index < 12; index++) {
    const started = performance.now();
    assert.equal((await read()).length, 3_000);
    samples.push(performance.now() - started);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1];
  assert.equal(uploadFileStats, 0, "unchanged refresh must not stat every cached receipt file");
  assert.equal(uploadFolderReads, 0, "unchanged refresh must not enumerate cached upload folders");
  assert.equal(uploadFileReads, 0, "unchanged refresh must not reread cached receipt contents");
  assert.ok(p95Ms < 50, `cached 3,000-record source read P95 ${p95Ms.toFixed(2)}ms exceeded 50ms`);

  fakeNow += 30_001;
  uploadFileStats = 0;
  uploadFolderReads = 0;
  uploadFileReads = 0;
  const revalidationStarted = performance.now();
  assert.equal((await read()).length, 3_000);
  const revalidationMs = performance.now() - revalidationStarted;
  assert.equal(uploadFileStats, 3_000, "periodic freshness verification must stat every cached receipt");
  assert.equal(uploadFolderReads, 1, "periodic freshness verification must enumerate the upload directory once");
  assert.equal(uploadFileReads, 0, "unchanged files must reuse parsed JSON after metadata verification");
  assert.ok(revalidationMs < 350, `3,000-record periodic revalidation ${revalidationMs.toFixed(2)}ms exceeded 350ms`);
  const mappingPhases = [];
  const recordPhaseDuration = studio.recordCorePerformancePhaseDuration.bind(studio);
  t.mock.method(studio, "recordCorePerformancePhaseDuration", (name, durationMs, count) => {
    mappingPhases.push({ name, durationMs, count });
    return recordPhaseDuration(name, durationMs, count);
  });
  const history = await readPublicationHistory(studio, { platform: "fanqie" });
  assert.equal(history.total, 3_000);
  assert.equal(history.rows.length, 50);
  assert.ok(mappingPhases.some(phase => phase.name === "publish.history.fanqie-files-map-yield" && phase.count > 0),
    "large Fanqie mapping must release the Core event loop between slices");
  const workMs = name => metric(name)?.durationMs.toFixed(2) ?? "not sampled";
  t.diagnostic(`3,000 Fanqie files: cold ${coldMs.toFixed(2)}ms (lstat work ${workMs("file-lstat-work")}ms, content read ${workMs("file-content-read-work")}ms, JSON parse ${workMs("file-json-parse-work")}ms, schema ${workMs("file-schema-validation-work")}ms; per-file work is summed across bounded workers), warm P95 ${p95Ms.toFixed(2)}ms (0 file stats/reads), 30s revalidation ${revalidationMs.toFixed(2)}ms (3,000 stats, 0 content reads)`);
});

function legacyReceipts(t, count) {
  const dataRoot = fixtureRoot(t);
  const accountId = "9e871d73-f7d4-42bb-83b2-476e6a5a017f";
  const directory = path.join(dataRoot, "production", "fanqie", "accounts", accountId);
  const uploads = path.join(directory, "uploads");
  fs.mkdirSync(uploads, { recursive: true });
  const accountKey = "a".repeat(64);
  const batchId = "2d897173-2fd7-443b-8777-476e6a5a017f";
  const ids = Array.from({ length: count }, (_, index) => {
    const id = (index + 1).toString(16).padStart(64, "0");
    const title = `Synthetic song ${index}`;
    fs.writeFileSync(path.join(uploads, id + ".json"), JSON.stringify({
      id, accountKey, title,
      officialRecord: { id: String(7619704199700000000n + BigInt(index)), title, stage: "published" },
      updatedAt: "2026-12-02T00:00:00.000Z",
      input: { workId: id, authors: { singer: "Singer" } },
      download: { id, batchId },
    }));
    return id;
  });
  return { dataRoot, directory, uploads, accountId, accountKey, batchId, ids };
}

test("legacy Fanqie prompt metadata checks each batch path once per read and preserves first matching records", async t => {
  const { dataRoot, directory, accountId, accountKey, batchId, ids } = legacyReceipts(t, 40);
  const first = path.join(directory, "download-runs", batchId, "batch.json");
  const second = path.join(directory, "download-batch.json");
  const third = path.join(directory, "download-history", batchId + ".json");
  const write = (file, records) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id: batchId, accountKey, ...records }));
  };
  const track = (index, engine, singer = "Singer") =>
    ({ id: ids[index], singer, folder: `Synthetic_${singer}_${engine}` });
  write(first, { tracks: [track(0, "OtherSinger", "Other"), track(0, "First"), track(0, "Duplicate")] });
  write(second, { items: [track(0, "Later"), track(1, "Fallback")] });
  const canonicalDirectory = fs.realpathSync.native(directory);
  const candidates = [first, second, third]
    .map(file => path.join(canonicalDirectory, path.relative(directory, file)).toLowerCase());
  const checks = [];
  const original = fs.promises.lstat;
  t.mock.method(fs.promises, "lstat", function (file, ...options) {
    const index = candidates.indexOf(file.toLowerCase());
    if (index !== -1) checks.push(index);
    return original.call(this, file, ...options);
  });
  const repository = {};
  const read = async () => new Map((await fanqieUploadHistory(repository, dataRoot, new Map([[accountId, "Synthetic"]])))
    .map(({ job, promptEngine }) => [job.id, promptEngine]));

  const initial = await read();
  assert.equal(initial.get(ids[0]), "First");
  assert.equal(initial.get(ids[1]), "Fallback");
  assert.equal(initial.get(ids[2]), undefined);
  assert.deepEqual(checks, [0, 1, 2]);

  checks.length = 0;
  write(first, { tracks: [track(0, "Updated")] });
  write(third, { tracks: [track(2, "NewHistory")] });
  const updated = await read();
  assert.equal(updated.get(ids[0]), "Updated");
  assert.equal(updated.get(ids[1]), "Fallback");
  assert.equal(updated.get(ids[2]), "NewHistory");
  assert.deepEqual(checks, [0, 1, 2]);
});

test("cold Fanqie history reports cumulative file work that exceeds Core process uptime", async t => {
  const count = 8;
  const { dataRoot, uploads } = legacyReceipts(t, count);
  const canonicalUploads = fs.realpathSync.native(uploads);
  const traceId = "2d897173-2fd7-443b-8777-476e6a5a017f";
  let clock = 10;
  t.mock.method(performance, "now", () => clock);
  const original = fs.promises.readFile;
  let pending = 0;
  let finishBatch;
  const batch = new Promise(resolve => { finishBatch = resolve; });
  t.mock.method(fs.promises, "readFile", async function (file, ...options) {
    if (file.toLowerCase().startsWith(canonicalUploads.toLowerCase() + path.sep) && ++pending === count) {
      clock += 20;
      finishBatch();
    }
    await batch;
    return original.call(this, file, ...options);
  });
  const events = [];
  const studio = Object.assign(Object.create(Studio.prototype), {
    root: dataRoot, mode: "production", now: () => new Date("2026-12-02T00:00:00.000Z"),
    repo: {
      all: () => [], planFanqieHistoryRows: () => [], submittedUserReportUnits: () => [], settingsByPrefix: () => [],
      planCenterPromptTemplates: () => [],
    },
    performanceTrace: { getStore: () => ({ traceId }) },
    recordCorePerformance: event => events.push(event),
  });
  const result = await readPublicationHistory(studio, { platform: "fanqie" });
  assert.equal(result.total, count);
  assert.ok(events.some(event => event.label === "publish.history.fanqie.receipt-batch-wall" && event.durationMs === 20));
  assert.deepEqual(events.find(event => event.label === "publish.history.fanqie.file-content-read-work"), {
    kind: "query-phase", label: "publish.history.fanqie.file-content-read-work",
    durationMs: count * 20, count, traceId,
  });
});
