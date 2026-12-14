import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from './src/core/studio';
    export { fanqieUploadHistory } from './src/core/fanqie-publication-history';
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
const { Studio, fanqieUploadHistory } = mod.exports;

test("Fanqie upload history reuses a validated directory snapshot on unchanged refreshes", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-fanqie-history-cache-"));
  const dataRoot = path.resolve(root);
  let studio;
  t.after(() => {
    studio?.close();
    if (path.dirname(dataRoot) !== path.resolve(os.tmpdir()) ||
        !path.basename(dataRoot).startsWith("rainfall-fanqie-history-cache-") || fs.realpathSync(dataRoot) !== dataRoot)
      throw Error("FANQIE_HISTORY_FIXTURE_CLEANUP_REJECTED");
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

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
  const workMs = name => metric(name)?.durationMs.toFixed(2) ?? "not sampled";
  t.diagnostic(`3,000 Fanqie files: cold ${coldMs.toFixed(2)}ms (lstat work ${workMs("file-lstat-work")}ms, content read ${workMs("file-content-read-work")}ms, JSON parse ${workMs("file-json-parse-work")}ms, schema ${workMs("file-schema-validation-work")}ms; per-file work is summed across bounded workers), warm P95 ${p95Ms.toFixed(2)}ms (0 file stats/reads), 30s revalidation ${revalidationMs.toFixed(2)}ms (3,000 stats, 0 content reads)`);
});
