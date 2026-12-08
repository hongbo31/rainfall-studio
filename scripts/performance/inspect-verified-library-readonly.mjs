import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { readVerifiedDesktop } from "../lib/verified-desktop.mjs";

const TABLES = [
  "works",
  "assets",
  "plans",
  "runs",
  "steps",
  "settings",
  "operations",
  "units",
  "completions",
  "inboxReceipts",
];

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(
    sorted[
      Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
    ].toFixed(3),
  );
}

function sample(db, sql, iterations) {
  const statement = db.prepare(sql);
  statement.all();
  const elapsed = [];
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    statement.all();
    elapsed.push(performance.now() - start);
  }
  return {
    p50Ms: percentile(elapsed, 0.5),
    p95Ms: percentile(elapsed, 0.95),
    p99Ms: percentile(elapsed, 0.99),
  };
}

export function profileLibraryReadonly(file, { iterations = 15 } = {}) {
  if (
    !path.isAbsolute(file) ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > 100
  ) {
    throw Error("READ_ONLY_PROFILE_INPUT_INVALID");
  }
  const before = fs.statSync(file);
  if (!before.isFile()) throw Error("READ_ONLY_PROFILE_DATABASE_INVALID");
  const db = new DatabaseSync(file, {
    readOnly: true,
    enableForeignKeyConstraints: false,
  });
  try {
    db.exec("PRAGMA query_only=ON");
    const firstDataVersion = db
      .prepare("PRAGMA data_version")
      .get().data_version;
    const available = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((row) => row.name),
    );
    if (!available.has("works") || !available.has("settings"))
      throw Error("READ_ONLY_PROFILE_SCHEMA_UNEXPECTED");
    const counts = {};
    for (const table of TABLES) {
      if (available.has(table))
        counts[table] = db
          .prepare(`SELECT COUNT(*) AS count FROM "${table}"`)
          .get().count;
    }
    const timings = {};
    if (available.has("works"))
      timings.worksFirstPage = sample(
        db,
        "SELECT id FROM works ORDER BY rowid DESC LIMIT 100",
        iterations,
      );
    if (available.has("runs"))
      timings.runsFirstPage = sample(
        db,
        "SELECT id FROM runs ORDER BY rowid DESC LIMIT 100",
        iterations,
      );
    if (available.has("settings"))
      timings.planSettingsFirstPage = sample(
        db,
        "SELECT id FROM settings WHERE id >= 'plan-center:' AND id < 'plan-center;' ORDER BY id LIMIT 50",
        iterations,
      );
    const after = fs.statSync(file);
    if (before.dev !== after.dev || before.ino !== after.ino)
      throw Error("READ_ONLY_PROFILE_DATABASE_CHANGED");
    const wal = `${file}-wal`;
    return {
      schema: 1,
      measuredAt: new Date().toISOString(),
      databaseBytes: after.size,
      walBytes: fs.statSync(wal, { throwIfNoEntry: false })?.size ?? 0,
      sqliteUserVersion: db.prepare("PRAGMA user_version").get().user_version,
      concurrentWriteObserved:
        db.prepare("PRAGMA data_version").get().data_version !==
        firstDataVersion,
      counts,
      timings,
      iterations,
    };
  } finally {
    db.close();
  }
}

export function verifiedLibraryFile(localAppData = process.env.LOCALAPPDATA) {
  return path.join(
    readVerifiedDesktop(localAppData).dataRoot,
    "production",
    "library.sqlite",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.stdout.write(
      `${JSON.stringify(profileLibraryReadonly(verifiedLibraryFile()))}\n`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    process.stderr.write(
      `${/^[A-Z][A-Z0-9_]+$/.test(message) ? message : "READ_ONLY_PROFILE_FAILED"}\n`,
    );
    process.exitCode = 1;
  }
}
