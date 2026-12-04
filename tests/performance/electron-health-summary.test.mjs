import assert from "node:assert/strict";
import test from "node:test";
import { summarizeElectronTelemetry } from "../../scripts/performance/benchmark-electron-journey.mjs";

test("summarizes Main and Core health samples separately from RPC latency", () => {
  const events = [
    { source: "main", kind: "main-health", name: "event-loop-delay-max", durationMs: 1 },
    { source: "main", kind: "main-health", name: "event-loop-delay-max", durationMs: 5 },
    { source: "main", kind: "main-health", name: "memory-rss", bytes: 96 * 1024 * 1024 },
    { source: "main", kind: "main-health", name: "memory-heap-used", bytes: 32 * 1024 * 1024 },
    { source: "core", kind: "core-health", name: "event-loop-delay-max", durationMs: 3 },
    { source: "core", kind: "core-health", name: "memory-rss", bytes: 192 * 1024 * 1024 },
    { source: "core", kind: "core-health", name: "memory-heap-used", bytes: 64 * 1024 * 1024 },
    { source: "core", kind: "core-health", name: "database-file-bytes", bytes: 400 * 1024 * 1024 },
    { source: "core", kind: "core-health", name: "database-wal-bytes", bytes: 8 * 1024 * 1024 },
    { source: "core", kind: "core-request", name: "planCenter.dashboard", durationMs: 12, queueWaitMs: 2 },
    { source: "main", kind: "main-rpc", name: "publish.history", durationMs: 18, queueWaitMs: 1 },
    { source: "core", kind: "core-request", name: "publish.history", durationMs: 14, queueWaitMs: 2, traceId: "00000000-0000-4000-8000-000000000001" },
    { source: "core", kind: "core-tick", name: "studio.tick", durationMs: 35 },
    { source: "core", kind: "core-tick", name: "studio.tick", durationMs: 75 },
    { source: "core", kind: "core-tick", name: "studio.tick", durationMs: 110 },
    { source: "core", kind: "core-tick-phase", name: "publicationTasks", durationMs: 105 },
    { source: "core", kind: "core-tick-phase", name: "productionFlow", durationMs: 265 },
    { source: "core", kind: "core-tick-error", name: "studio.tick" },
    { source: "core", kind: "core-query-phase", name: "publish.history.fanqie-files", durationMs: 12, traceId: "00000000-0000-4000-8000-000000000001" },
    { source: "renderer", kind: "query", name: "scheduler-state", running: 2, queued: 3, automaticQueued: 1, automaticCompleted: 7, automaticSkipped: 2 },
  ];

  const result = summarizeElectronTelemetry(events);
  assert.deepEqual(result["main.health"], {
    eventLoopSamples: 2,
    eventLoopDelayP95Ms: 5,
    eventLoopDelayMaxMs: 5,
    rssSamples: 1,
    rssBytesP95: 100663296,
    heapSamples: 1,
    heapUsedBytesP95: 33554432,
    databaseSamples: 0,
    databaseWalSamples: 0,
  });
  assert.deepEqual(result["core.health"], {
    eventLoopSamples: 1,
    eventLoopDelayP95Ms: 3,
    eventLoopDelayMaxMs: 3,
    rssSamples: 1,
    rssBytesP95: 201326592,
    heapSamples: 1,
    heapUsedBytesP95: 67108864,
    databaseSamples: 1,
    databaseBytesP95: 419430400,
    databaseWalSamples: 1,
    databaseWalBytesP95: 8388608,
  });
  assert.equal(result["core.planCenter.dashboard"].p95Ms, 12);
  assert.equal(result["main.publish.history"].p95Ms, 18);
  assert.equal(result["core.publish.history"].p95Ms, 14);
  assert.equal(result.coreTickSamples, 3);
  assert.equal(result.coreTickP95Ms, 110);
  assert.equal(result.coreTickP99Ms, 110);
  assert.equal(result.coreTickMaxMs, 110);
  assert.equal(result.coreTickPhaseSamples, 2);
  assert.equal(result.coreTickPhaseMaxMs, 265);
  assert.deepEqual(result["coreTickPhase.publicationTasks"], { calls: 1, p95Ms: 105, maxMs: 105 });
  assert.deepEqual(result["coreTickPhase.productionFlow"], { calls: 1, p95Ms: 265, maxMs: 265 });
  assert.equal(result.coreTickErrorCount, 1);
  assert.deepEqual(result["corePhase.publish.history.fanqie-files"], { calls: 1, p95Ms: 12, maxMs: 12 });
  assert.deepEqual(result.firstCorePublishHistory, {
    durationMs: 14,
    databaseMs: 0,
    phasesMs: { "publish.history.fanqie-files": 12 },
  });
  assert.deepEqual(result.rendererScheduler, {
    samples: 1,
    runningP95: 2,
    queuedP95: 3,
    automaticQueuedP95: 1,
    automaticCompleted: 7,
    automaticSkipped: 2,
  });
});

test("correlates Core database samples with their RPC trace and reports non-database time", () => {
  const events = [
    { source: "core", kind: "core-request", name: "publish.history", durationMs: 100, traceId: "00000000-0000-4000-8000-000000000001" },
    { source: "core", kind: "core-database", name: "request", durationMs: 40, sqlMs: 25, jsonMs: 15, count: 5, rows: 40, traceId: "00000000-0000-4000-8000-000000000001" },
    { source: "core", kind: "core-request", name: "publish.history", durationMs: 80, traceId: "00000000-0000-4000-8000-000000000002" },
    { source: "core", kind: "core-database", name: "request", durationMs: 900, sqlMs: 800, jsonMs: 100, count: 1, rows: 1, traceId: "00000000-0000-4000-8000-000000000003" },
  ];

  const result = summarizeElectronTelemetry(events)["coreDatabase.publish.history"];
  assert.deepEqual(result, {
    requestCalls: 2,
    databaseTracedCalls: 1,
    databaseTraceCoverage: 0.5,
    durationP95Ms: 40,
    sqlP95Ms: 25,
    jsonP95Ms: 15,
    queryCountP95: 5,
    rowsP95: 40,
    rowsMax: 40,
    nonDatabaseP95Ms: 80,
  });
});
