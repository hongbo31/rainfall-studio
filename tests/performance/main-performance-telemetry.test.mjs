import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, before } from "node:test";
import { build } from "esbuild";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const temporaryBase = os.tmpdir();
let temporaryRoot;
let PerformanceTelemetry;
let cleanupExpiredDiagnostics;

before(async () => {
  temporaryRoot = await fs.mkdtemp(path.join(temporaryBase, "rainfall-p0-telemetry-"));
  const collectorBundle = path.join(temporaryRoot, "performance-telemetry.mjs");
  await build({
    entryPoints: [path.join(repositoryRoot, "src/main/performance-telemetry.ts")],
    outfile: collectorBundle,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
  });
  ({ PerformanceTelemetry } = await import(pathToFileURL(collectorBundle).href));

  process.env.NODE_PATH = path.join(repositoryRoot, "node_modules");
  Module._initPaths();
  const retentionBundle = path.join(temporaryRoot, "diagnostic-retention.cjs");
  await build({
    entryPoints: [path.join(repositoryRoot, "src/main/diagnostic-retention.ts")],
    outfile: retentionBundle,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    packages: "external",
  });
  const require = createRequire(path.join(repositoryRoot, "package.json"));
  ({ cleanupExpiredDiagnostics } = require(retentionBundle));
});

after(async () => {
  if (!temporaryRoot) return;
  const resolved = path.resolve(temporaryRoot);
  assert.ok(resolved.startsWith(path.resolve(temporaryBase) + path.sep));
  await fs.rm(resolved, { recursive: true, force: true });
});

test("writes only approved lyric phase timings and keeps long queue waits", async () => {
  const dataRoot = path.join(temporaryRoot, "lyric-data");
  await fs.mkdir(dataRoot);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const telemetry = new PerformanceTelemetry(dataRoot, () => now);
  const traceId = "a1b2c3d4-e5f6-4789-8abc-0123456789ab";
  try {
    assert.equal(telemetry.record("main", {
      kind: "lyric-provider-phase", name: "rewrite.queue", durationMs: 7_200_000, traceId,
      jobId: "must-not-persist-job", body: "must-not-persist-lyrics",
    }), true);
    assert.equal(telemetry.record("main", {
      kind: "lyric-provider-phase", name: "score.response", durationMs: 680.238, traceId,
    }), true);
    assert.equal(telemetry.record("main", {
      kind: "lyric-provider-phase", name: "generate.profile-id-and-secret", durationMs: 1,
    }), false);
    assert.equal(telemetry.record("renderer", {
      kind: "lyric-provider-phase", name: "generate.response", durationMs: 1,
    }), false);
  } finally { await telemetry.close(); }
  const lines = (await fs.readFile(path.join(dataRoot, "diagnostics", "performance-2026-11-30.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines, [
    { at: new Date(now).toISOString(), source: "main", kind: "lyric-provider-phase", name: "rewrite.queue", traceId, durationMs: 7_200_000 },
    { at: new Date(now).toISOString(), source: "main", kind: "lyric-provider-phase", name: "score.response", traceId, durationMs: 680.24 },
  ]);
});

test("text transport timings retain only a validated operation ID and fixed phase", async () => {
  const dataRoot = path.join(temporaryRoot, "text-operation-data");
  await fs.mkdir(dataRoot);
  const now = Date.parse("2026-12-03T12:00:00.000Z");
  const telemetry = new PerformanceTelemetry(dataRoot, () => now);
  const operationId = "a1b2c3d4-e5f6-4789-8abc-0123456789ab";
  try {
    assert.equal(telemetry.record("main", { kind: "lyric-provider-phase", name: "score.response_headers",
      operationId, durationMs: 63.124, privateText: "must-not-persist" }), true);
    assert.equal(telemetry.record("main", { kind: "lyric-provider-phase", name: "score.secret-stage",
      operationId, durationMs: 1 }), false);
  } finally { await telemetry.close(); }
  const lines = (await fs.readFile(path.join(dataRoot, "diagnostics", "performance-2026-12-03.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines, [{ at: new Date(now).toISOString(), source: "main", kind: "lyric-provider-phase",
    name: "score.response_headers", operationId, durationMs: 63.12 }]);
});

test("writes bounded allowlisted samples with correlatable IDs", async () => {
  const dataRoot = path.join(temporaryRoot, "regular-data");
  await fs.mkdir(dataRoot);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const telemetry = new PerformanceTelemetry(dataRoot, () => now);
  const traceId = "a1b2c3d4-e5f6-4789-8abc-0123456789ab";

  assert.equal(telemetry.record("core", {
    kind: "core-request", name: "planCenter.list", durationMs: 12.5, queueWaitMs: 2, traceId,
  }), true);
  assert.equal(telemetry.record("core", {
    kind: "core-database", name: "request", durationMs: 4.5, sqlMs: 2.5, jsonMs: 2, count: 3, rows: 42, traceId,
    privateText: "must-not-persist",
  }), true);
  assert.equal(telemetry.record("core", {
    kind: "core-query-phase", name: "publish.history.fanqie-files", durationMs: 3.4, traceId,
  }), true);
  assert.equal(telemetry.record("renderer", {
    kind: "navigation", name: "load", durationMs: 30,
  }), true);
  assert.equal(telemetry.record("renderer", {
    kind: "query", name: "snapshot-revision", durationMs: 3,
  }), true);
  assert.equal(telemetry.record("renderer", {
    kind: "query", name: "scheduler-state", running: 2, queued: 3, automaticQueued: 1,
    automaticCompleted: 4, automaticSkipped: 2,
  }), true);
  assert.equal(telemetry.record("main", {
    kind: "credential-lock", name: "shared-operation", queueWaitMs: 3, durationMs: 40,
    privateText: "must-not-persist",
  }), true);
  assert.equal(telemetry.record("main", {
    kind: "credential-lock", name: "profile-id-and-secret", queueWaitMs: 9,
  }), false);
  assert.equal(telemetry.record("renderer", {
    kind: "navigation", name: "unapproved-user-text", durationMs: 1,
  }), false);
  const accepted = telemetry.recordBatch("renderer", {
    events: Array.from({ length: 25 }, () => ({
      kind: "long-task", name: "long-task", durationMs: 8, privateText: "must-not-persist",
    })),
  });
  assert.equal(accepted, 20);
  await telemetry.close();

  const file = path.join(dataRoot, "diagnostics", "performance-2026-11-30.jsonl");
  const lines = (await fs.readFile(file, "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(lines.length, 27);
  assert.equal(lines[0].traceId, traceId);
  assert.equal(lines[0].source, "core");
  assert.deepEqual({ kind: lines[1].kind, sqlMs: lines[1].sqlMs, jsonMs: lines[1].jsonMs, count: lines[1].count, rows: lines[1].rows },
    { kind: "core-database", sqlMs: 2.5, jsonMs: 2, count: 3, rows: 42 });
  assert.deepEqual({ kind: lines[2].kind, name: lines[2].name, durationMs: lines[2].durationMs, traceId: lines[2].traceId },
    { kind: "core-query-phase", name: "publish.history.fanqie-files", durationMs: 3.4, traceId });
  assert.equal(lines[0].privateText, undefined);
  const schedulerRow = lines.find(row => row.name === "scheduler-state");
  assert.deepEqual({
    source: "renderer",
    kind: "query",
    name: "scheduler-state",
    running: schedulerRow?.running,
    queued: schedulerRow?.queued,
    automaticQueued: schedulerRow?.automaticQueued,
    automaticCompleted: schedulerRow?.automaticCompleted,
    automaticSkipped: schedulerRow?.automaticSkipped,
  }, {
    source: "renderer", kind: "query", name: "scheduler-state", running: 2,
    queued: 3, automaticQueued: 1, automaticCompleted: 4, automaticSkipped: 2,
  });
  assert.doesNotMatch(JSON.stringify(lines), /must-not-persist/u);
  assert.equal(telemetry.stats().queued, 0);
  assert.equal(telemetry.stats().dropped, 7);
  assert.equal(telemetry.stats().failures, 0);
});

test("links plan and provider timing with allowlisted names and UUIDs", async () => {
  const dataRoot = path.join(temporaryRoot, "plan-work-data");
  await fs.mkdir(dataRoot);
  const at = "2026-12-22T12:00:00.000Z";
  const telemetry = new PerformanceTelemetry(dataRoot, () => Date.parse(at));
  const planRunId = "a1b2c3d4-e5f6-4789-8abc-0123456789ab";
  const lyricJobId = "a1b2c3d4-e5f6-4789-8abc-0123456789ac";
  try {
    assert.equal(telemetry.record("core", { kind: "core-plan-work", name: "lyric.job-linked",
      traceId: planRunId, operationId: lyricJobId, body: "do not persist lyrics" }), true);
    assert.equal(telemetry.record("core", { kind: "core-plan-work", name: "task.plan-terminal-observed",
      traceId: planRunId, operationId: "do not persist account", durationMs: 12.4 }), true);
    assert.equal(telemetry.record("core", { kind: "core-plan-work", name: "lyric.private-description" }), false);
    assert.equal(telemetry.record("renderer", { kind: "core-plan-work", name: "lyric.local-start" }), false);
    assert.equal(telemetry.record("main", { kind: "lyric-provider-phase", name: "generate.queue", lyricJobId }), true);
  } finally { await telemetry.close(); }
  const lines = (await fs.readFile(path.join(dataRoot, "diagnostics", "performance-2026-12-22.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines, [
    { at, source: "core", kind: "core-plan-work", name: "lyric.job-linked", traceId: planRunId, operationId: lyricJobId },
    { at, source: "core", kind: "core-plan-work", name: "task.plan-terminal-observed", traceId: planRunId, durationMs: 12.4 },
    { at, source: "main", kind: "lyric-provider-phase", name: "generate.queue", lyricJobId },
  ]);
});

test("records fixed startup phases without accepting paths or user data", async () => {
  const dataRoot = path.join(temporaryRoot, "startup-data");
  await fs.mkdir(dataRoot);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const telemetry = new PerformanceTelemetry(dataRoot, () => now);
  try {
    assert.equal(telemetry.record("main", { kind: "main-startup", name: "core-ready", durationMs: 327.456,
      dataRoot: "must-not-persist", account: "must-not-persist" }), true);
    assert.equal(telemetry.record("main", { kind: "main-startup", name: "core-process-spawn", durationMs: 40.2 }), true);
    assert.equal(telemetry.record("main", { kind: "main-startup", name: "core-module-loaded", durationMs: 232.2 }), true);
    assert.equal(telemetry.record("main", { kind: "main-startup", name: "core-ready.user-path", durationMs: 1 }), false);
    assert.equal(telemetry.record("renderer", { kind: "main-startup", name: "core-ready", durationMs: 1 }), false);
    assert.equal(telemetry.record("core", { kind: "core-startup", name: "repository-open", durationMs: 41.2,
      filename: "must-not-persist" }), true);
    assert.equal(telemetry.record("core", { kind: "core-startup", name: "repository-open.user-path", durationMs: 1 }), false);
  } finally { await telemetry.close(); }
  const lines = (await fs.readFile(path.join(dataRoot, "diagnostics", "performance-2026-11-30.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(lines, [
    { at: new Date(now).toISOString(), source: "main", kind: "main-startup", name: "core-ready", durationMs: 327.46 },
    { at: new Date(now).toISOString(), source: "main", kind: "main-startup", name: "core-process-spawn", durationMs: 40.2 },
    { at: new Date(now).toISOString(), source: "main", kind: "main-startup", name: "core-module-loaded", durationMs: 232.2 },
    { at: new Date(now).toISOString(), source: "core", kind: "core-startup", name: "repository-open", durationMs: 41.2 },
  ]);
});

test("records allowlisted Main event-loop and memory samples without truncating byte counts", async () => {
  const dataRoot = path.join(temporaryRoot, "main-health-data");
  await fs.mkdir(dataRoot);
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  const telemetry = new PerformanceTelemetry(dataRoot, () => now, 35);
  assert.equal(telemetry.record("main", {
    kind: "main-health", name: "memory-rss", bytes: 96 * 1024 * 1024,
  }), true);
  assert.equal(telemetry.record("main", {
    kind: "main-health", name: "unapproved-value", bytes: 1,
  }), false);
  assert.equal(telemetry.record("core", {
    kind: "core-health", name: "memory-rss", bytes: 192 * 1024 * 1024,
  }), true);
  assert.equal(telemetry.record("core", {
    kind: "core-health", name: "database-wal-bytes", bytes: 16 * 1024 * 1024,
  }), true);
  assert.equal(telemetry.record("core", {
    kind: "core-health", name: "unapproved-value", bytes: 1,
  }), false);

  await new Promise(resolve => setTimeout(resolve, 150));
  await telemetry.close();
  const file = path.join(dataRoot, "diagnostics", "performance-2026-11-30.jsonl");
  const lines = (await fs.readFile(file, "utf8")).trim().split("\n").map(JSON.parse);
  assert.ok(lines.some(row => row.kind === "main-health" && row.name === "event-loop-delay-max"));
  assert.ok(lines.some(row => row.kind === "main-health" && row.name === "memory-rss" && row.bytes === 96 * 1024 * 1024));
  assert.ok(lines.some(row => row.kind === "main-health" && row.name === "memory-heap-used" && row.bytes > 0));
  assert.ok(lines.some(row => row.source === "core" && row.kind === "core-health" && row.name === "memory-rss" && row.bytes === 192 * 1024 * 1024));
  assert.ok(lines.some(row => row.source === "core" && row.kind === "core-health" && row.name === "database-wal-bytes" && row.bytes === 16 * 1024 * 1024));
  assert.ok(lines.every(row => row.name !== "unapproved-value"));
});

test("close waits for a batch already removed from the queue", async () => {
  const dataRoot = path.join(temporaryRoot, "closing-data");
  await fs.mkdir(dataRoot);
  const telemetry = new PerformanceTelemetry(dataRoot, () => Date.parse("2026-11-30T12:00:00.000Z"));
  telemetry.record("main", { kind: "main-rpc", name: "work.selectAudioVersion", durationMs: 3 });
  const writing = telemetry.flush();
  assert.equal(telemetry.stats().queued, 0);
  let written = false;
  void writing.then(() => { written = true; });
  try {
    await telemetry.close();
    assert.equal(written, true);
    assert.match(await fs.readFile(path.join(dataRoot, "diagnostics", "performance-2026-11-30.jsonl"), "utf8"), /work\.selectAudioVersion/u);
  } finally {
    await writing;
  }
});

test("refuses a diagnostics junction that points outside dataRoot", async () => {
  const dataRoot = path.join(temporaryRoot, "linked-data");
  const externalDirectory = path.join(temporaryRoot, "external");
  await fs.mkdir(dataRoot);
  await fs.mkdir(externalDirectory);
  await fs.symlink(externalDirectory, path.join(dataRoot, "diagnostics"), "junction");
  const telemetry = new PerformanceTelemetry(dataRoot, () => Date.parse("2026-11-30T12:00:00.000Z"));
  telemetry.record("core", { kind: "core-tick", name: "studio.tick", durationMs: 9 });
  await telemetry.close();
  assert.equal(telemetry.stats().failures, 1);
  assert.deepEqual(await fs.readdir(externalDirectory), []);
});

test("refuses a daily log symlink instead of appending to its target", async (context) => {
  const dataRoot = path.join(temporaryRoot, "linked-file-data");
  const diagnostics = path.join(dataRoot, "diagnostics");
  const externalFile = path.join(temporaryRoot, "external-performance.jsonl");
  const logFile = path.join(diagnostics, "performance-2026-11-30.jsonl");
  await fs.mkdir(diagnostics, { recursive: true });
  await fs.writeFile(externalFile, "keep-existing-data\n");
  try {
    await fs.symlink(externalFile, logFile, "file");
  } catch (error) {
    if (["EPERM", "EACCES", "UNKNOWN"].includes(error?.code)) {
      context.skip("host policy does not allow creating a file symlink");
      return;
    }
    throw error;
  }
  const telemetry = new PerformanceTelemetry(dataRoot, () => Date.parse("2026-11-30T12:00:00.000Z"));
  telemetry.record("core", { kind: "core-tick", name: "studio.tick", durationMs: 9 });
  await telemetry.close();
  assert.equal(telemetry.stats().failures, 1);
  assert.equal(await fs.readFile(externalFile, "utf8"), "keep-existing-data\n");
});

test("retains daily performance files for seven days by mtime", async () => {
  const dataRoot = path.join(temporaryRoot, "retention-data");
  const diagnostics = path.join(dataRoot, "diagnostics");
  const staleFile = path.join(diagnostics, "performance-2026-11-20.jsonl");
  await fs.mkdir(diagnostics, { recursive: true });
  await fs.writeFile(staleFile, "{}\n");
  const staleTime = new Date(Date.parse("2026-11-21T00:00:00.000Z"));
  await fs.utimes(staleFile, staleTime, staleTime);
  const report = await cleanupExpiredDiagnostics(dataRoot, Date.parse("2026-11-30T12:00:00.000Z"));
  assert.equal(report.deleted, 1);
  await assert.rejects(fs.access(staleFile));
});

test("prunes expired lifecycle rows asynchronously and keeps recent rows", async () => {
  const dataRoot = path.join(temporaryRoot, "lifecycle-retention-data");
  const diagnostics = path.join(dataRoot, "diagnostics");
  const logFile = path.join(diagnostics, "native-lifecycle.jsonl");
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  await fs.mkdir(diagnostics, { recursive: true });
  await fs.writeFile(logFile, [
    JSON.stringify({ at: new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString(), sequence: 1 }),
    JSON.stringify({ at: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(), sequence: 2 }),
  ].join("\n") + "\n");

  const report = await cleanupExpiredDiagnostics(dataRoot, now);
  const rows = (await fs.readFile(logFile, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(report.trimmed, 1);
  assert.deepEqual(rows.map(row => row.sequence), [2]);
});

test("prunes Fanqie trace rows and expires only owned screenshots", async () => {
  const dataRoot = path.join(temporaryRoot, "fanqie-retention-data");
  const runId = "6c6c3df8-ddbe-47d2-9fa2-11e873c0aa11";
  const runDirectory = path.join(dataRoot, "production", "fanqie", "download-runs", runId);
  const screenshots = path.join(runDirectory, "screenshots");
  const traceFile = path.join(runDirectory, "trace.jsonl");
  const screenshotFile = path.join(screenshots, "event-142-b6f3252c-628a-4e9c-8e2d-0ad9ddacf9f5.png");
  const now = Date.parse("2026-11-30T12:00:00.000Z");
  await fs.mkdir(screenshots, { recursive: true });
  await fs.writeFile(traceFile, [
    JSON.stringify({ at: new Date(now - 9 * 24 * 60 * 60 * 1000).toISOString(), sequence: 1 }),
    JSON.stringify({ at: new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString(), sequence: 2 }),
  ].join("\n") + "\n");
  await fs.writeFile(screenshotFile, "synthetic screenshot evidence");
  const staleTime = new Date(now - 9 * 24 * 60 * 60 * 1000);
  await fs.utimes(screenshotFile, staleTime, staleTime);

  const report = await cleanupExpiredDiagnostics(dataRoot, now);
  const rows = (await fs.readFile(traceFile, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(report.trimmed, 1);
  assert.equal(report.deleted, 1);
  assert.deepEqual(rows.map(row => row.sequence), [2]);
  await assert.rejects(fs.access(screenshotFile));
});

test("diagnostic sweeps expire browser failure pairs at the Beijing date boundary", async () => {
  const dataRoot = path.join(temporaryRoot, "automation-retention-data");
  const diagnostics = path.join(dataRoot, "diagnostics", "automation");
  const now = Date.parse("2026-12-05T06:00:00.000Z");
  await fs.mkdir(diagnostics, { recursive: true });

  async function writeFailure(id, at, modificationTime) {
    const files = [path.join(diagnostics, id + ".json"), path.join(diagnostics, id + ".png")];
    await fs.writeFile(files[0], JSON.stringify({ id, platform: "suno_cn", at, step: "rename", hasScreenshot: true }));
    await fs.writeFile(files[1], "synthetic screenshot");
    for (const file of files) await fs.utimes(file, modificationTime, modificationTime);
    return files;
  }

  const old = await writeFailure("62b4d9b5-6ad2-439f-9143-2e1fdc4c527a",
    "2026-11-28T15:59:59.999Z", new Date(now));
  const retained = await writeFailure("2f04e250-8194-425e-906d-568b82411cb8",
    "2026-11-28T16:00:00.000Z", new Date("2026-11-26T00:00:00.000Z"));

  const later = await cleanupExpiredDiagnostics(dataRoot, now);
  assert.equal(later.deleted, 2);
  assert.equal(later.failures, 0);
  for (const file of old) await assert.rejects(fs.access(file), { code: "ENOENT" });
  for (const file of retained) await fs.access(file);
});
