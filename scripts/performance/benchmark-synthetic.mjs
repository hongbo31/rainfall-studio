import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createPerformanceFixture, removePerformanceFixture } from "./fixture-location.mjs";

const BASE = Object.freeze({
  works: 10_000,
  runs: 10_000,
  items: 100_000,
  stages: 100_000,
  activities: 100_000,
  settings: 50_000,
});
const SCRATCH_PREFIX = "rainfall-perf-fixture-";

function argument(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.find((entry) => entry.startsWith(prefix));
  return value ? value.slice(prefix.length) : fallback;
}

function parseOptions() {
  const scale = Number(argument("scale", "0.01"));
  const iterations = Number(argument("iterations", "25"));
  if (!Number.isFinite(scale) || scale <= 0 || scale > 10) {
    throw new Error("SCALE_MUST_BE_BETWEEN_0_AND_10");
  }
  if (!Number.isInteger(iterations) || iterations < 5 || iterations > 1000) {
    throw new Error("ITERATIONS_MUST_BE_BETWEEN_5_AND_1000");
  }
  return { scale, iterations };
}

function countsFor(scale) {
  return Object.fromEntries(
    Object.entries(BASE).map(([name, count]) => [name, Math.max(1, Math.round(count * scale))]),
  );
}

function key(prefix, ordinal, width = 8) {
  return `${prefix}-${String(ordinal).padStart(width, "0")}`;
}

function payload(kind, ordinal) {
  // Synthetic, bounded JSON approximates the repository's JSON row storage.
  return JSON.stringify({
    kind,
    ordinal,
    label: `合成样本-${ordinal % 97}`,
    text: "x".repeat(96),
  });
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[index].toFixed(3));
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    samples: samples.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: Number(sorted.at(-1).toFixed(3)),
  };
}

function measure(name, description, rows, operation, iterations) {
  for (let i = 0; i < 3; i++) operation();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    operation();
    samples.push(performance.now() - start);
  }
  return { name, description, rows, ...summarize(samples) };
}

function seed(db, counts) {
  db.pragma("journal_mode=OFF");
  db.pragma("synchronous=OFF");
  db.exec(`
    CREATE TABLE works(id TEXT PRIMARY KEY, status TEXT NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE runs(id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE items(id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE stages(id TEXT PRIMARY KEY, run_id TEXT NOT NULL, stage TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE activities(id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE settings(id TEXT PRIMARY KEY, category TEXT NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
  `);
  const insert = {
    works: db.prepare("INSERT INTO works VALUES (?, ?, ?, ?)"),
    runs: db.prepare("INSERT INTO runs VALUES (?, ?, ?, ?, ?)"),
    items: db.prepare("INSERT INTO items VALUES (?, ?, ?, ?, ?)"),
    stages: db.prepare("INSERT INTO stages VALUES (?, ?, ?, ?, ?, ?)"),
    activities: db.prepare("INSERT INTO activities VALUES (?, ?, ?, ?, ?)"),
    settings: db.prepare("INSERT INTO settings VALUES (?, ?, ?, ?)"),
  };
  const status = ["pending", "running", "completed", "failed"];
  const transaction = db.transaction(() => {
    for (let i = 0; i < counts.works; i++)
      insert.works.run(key("work", i), status[i % status.length], i, payload("work", i));
    for (let i = 0; i < counts.runs; i++)
      insert.runs.run(key("run", i), key("plan", i % 100), status[i % status.length], i, payload("run", i));
    for (let i = 0; i < counts.items; i++)
      insert.items.run(key("item", i), key("run", Math.floor(i / 10) % counts.runs), status[i % status.length], i, payload("item", i));
    for (let i = 0; i < counts.stages; i++)
      insert.stages.run(key("stage", i), key("run", Math.floor(i / 10) % counts.runs), `stage-${i % 8}`, status[i % status.length], i, payload("stage", i));
    for (let i = 0; i < counts.activities; i++)
      insert.activities.run(key("activity", i), key("run", Math.floor(i / 10) % counts.runs), `event-${i % 12}`, i, payload("activity", i));
    for (let i = 0; i < counts.settings; i++) {
      const category = i % 10 === 0 ? "api-profile" : i % 3 === 0 ? "plan-state" : "history";
      insert.settings.run(key("setting", i), category, i, payload("setting", i));
    }
  });
  const started = performance.now();
  transaction();
  const seedDurationMs = Number((performance.now() - started).toFixed(3));
  db.exec(`
    CREATE INDEX works_status_updated ON works(status, updated_at DESC, id);
    CREATE INDEX runs_status_created ON runs(status, created_at DESC, id);
    CREATE INDEX items_run_created ON items(run_id, created_at, id);
    CREATE INDEX stages_run_created ON stages(run_id, created_at, id);
    CREATE INDEX activities_run_created ON activities(run_id, created_at, id);
    CREATE INDEX settings_category_updated ON settings(category, updated_at DESC, id);
  `);
  return seedDurationMs;
}

export function runSyntheticBenchmark({ scale = 0.01, iterations = 25 } = {}) {
  const counts = countsFor(scale);
  const tempRoot = createPerformanceFixture(SCRATCH_PREFIX);
  const dbPath = path.join(tempRoot, "synthetic.sqlite");
  const db = new Database(dbPath);
  try {
    const seedDurationMs = seed(db, counts);
    const sampleIterations = Math.min(iterations, scale >= 1 ? 12 : 30);
    const runId = key("run", Math.min(42, counts.runs - 1));
    const probes = [
      measure("works.list.status-page", "Indexed status-filtered work page; parse returned JSON", 100,
        () => db.prepare("SELECT data FROM works WHERE status = ? ORDER BY updated_at DESC, id LIMIT 100").all("completed").forEach((r) => JSON.parse(r.data)), sampleIterations),
      measure("runs.list.status-page", "Indexed status-filtered run page; parse returned JSON", 100,
        () => db.prepare("SELECT data FROM runs WHERE status = ? ORDER BY created_at DESC, id LIMIT 100").all("running").forEach((r) => JSON.parse(r.data)), sampleIterations),
      measure("run.detail.children", "Load one run plus its item and stage summaries", 21,
        () => {
          const run = db.prepare("SELECT data FROM runs WHERE id = ?").get(runId);
          if (run) JSON.parse(run.data);
          db.prepare("SELECT data FROM items WHERE run_id = ? ORDER BY created_at, id LIMIT 10").all(runId).forEach((r) => JSON.parse(r.data));
          db.prepare("SELECT data FROM stages WHERE run_id = ? ORDER BY created_at, id LIMIT 10").all(runId).forEach((r) => JSON.parse(r.data));
        }, sampleIterations),
      measure("activities.latest", "Load the latest 100 activities for a run", 100,
        () => db.prepare("SELECT data FROM activities WHERE run_id = ? ORDER BY created_at DESC, id DESC LIMIT 100").all(runId).forEach((r) => JSON.parse(r.data)), sampleIterations),
      measure("settings.category-page", "Load one indexed settings category page", 100,
        () => db.prepare("SELECT data FROM settings WHERE category = ? ORDER BY updated_at DESC, id LIMIT 100").all("api-profile").forEach((r) => JSON.parse(r.data)), sampleIterations),
      measure("settings.full-json-scan", "Baseline risk probe: read and JSON-parse all settings", counts.settings,
        () => db.prepare("SELECT data FROM settings").all().forEach((r) => JSON.parse(r.data)), Math.min(sampleIterations, 12)),
      measure("runs.aggregate-count", "Aggregate counts by status", 4,
        () => db.prepare("SELECT status, count(*) AS total FROM runs GROUP BY status").all(), sampleIterations),
    ];
    const countCheck = Object.fromEntries(
      Object.keys(counts).map((table) => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n]),
    );
    if (Object.keys(counts).some((table) => countCheck[table] !== counts[table]))
      throw new Error("SYNTHETIC_ROW_COUNT_MISMATCH");
    return {
      schema: "rainfall.synthetic-performance.v1",
      generatedAt: new Date().toISOString(),
      scope: "synthetic SQLite only; excludes app Core, IPC, renderer, file scanning, and external services",
      scale,
      iterations: sampleIterations,
      counts: countCheck,
      totalRows: Object.values(countCheck).reduce((sum, n) => sum + n, 0),
      syntheticDatabaseBytes: fs.statSync(dbPath).size,
      seedDurationMs,
      probes,
    };
  } finally {
    db.close();
    removePerformanceFixture(tempRoot, SCRATCH_PREFIX);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { scale, iterations } = parseOptions();
    process.stdout.write(`${JSON.stringify(runSyntheticBenchmark({ scale, iterations }), null, 2)}\n`);
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Error ? error.message : "BENCHMARK_FAILED" }));
    process.exitCode = 1;
  }
}
