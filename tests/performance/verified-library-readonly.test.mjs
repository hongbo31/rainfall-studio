import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  createPerformanceFixture,
  removePerformanceFixture,
} from "../../scripts/performance/fixture-location.mjs";
import {
  profileLibraryReadonly,
  verifiedLibraryFile,
} from "../../scripts/performance/inspect-verified-library-readonly.mjs";

test("accepted desktop pointer profiles only aggregate data and never writes the library", () => {
  const root = createPerformanceFixture("rainfall-core-perf-fixture-");
  try {
    const dataRoot = path.join(root, "library-root");
    const production = path.join(dataRoot, "production");
    const pointerDirectory = path.join(root, "RainfallStudioLauncher");
    fs.mkdirSync(production, { recursive: true });
    fs.mkdirSync(pointerDirectory);
    const file = path.join(production, "library.sqlite");
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE works(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE runs(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE settings(id TEXT PRIMARY KEY, data TEXT)",
    );
    db.prepare("INSERT INTO works VALUES (?, ?)").run(
      "PRIVATE_SONG_ID",
      "PRIVATE_SONG_TITLE",
    );
    db.prepare("INSERT INTO runs VALUES (?, ?)").run(
      "PRIVATE_RUN_ID",
      "PRIVATE_RUN_DATA",
    );
    db.prepare("INSERT INTO settings VALUES (?, ?)").run(
      "plan-center:PRIVATE",
      "PRIVATE_SETTING",
    );
    db.close();
    fs.writeFileSync(
      path.join(pointerDirectory, "verified-desktop.json"),
      JSON.stringify({
        format: 1,
        validation: "accepted",
        dataRoot,
      }),
    );

    const before = createHash("sha256")
      .update(fs.readFileSync(file))
      .digest("hex");
    assert.equal(verifiedLibraryFile(root), file);
    const report = profileLibraryReadonly(file, { iterations: 3 });
    const after = createHash("sha256")
      .update(fs.readFileSync(file))
      .digest("hex");
    assert.equal(after, before);
    assert.equal(report.counts.works, 1);
    assert.equal(report.counts.runs, 1);
    assert.equal(report.counts.settings, 1);
    assert.equal(report.iterations, 3);
    assert.ok(report.timings.planSettingsFirstPage.p95Ms >= 0);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_/);
  } finally {
    removePerformanceFixture(root, "rainfall-core-perf-fixture-");
  }
});

test("missing or unaccepted desktop pointer cannot redirect the read-only profile", () => {
  const root = createPerformanceFixture("rainfall-core-perf-fixture-");
  try {
    assert.throws(
      () => verifiedLibraryFile(root),
      /VERIFIED_DESKTOP_POINTER_UNREADABLE/,
    );
    const directory = path.join(root, "RainfallStudioLauncher");
    fs.mkdirSync(directory);
    fs.writeFileSync(
      path.join(directory, "verified-desktop.json"),
      JSON.stringify({
        format: 1,
        validation: "candidate",
        dataRoot: root,
      }),
    );
    assert.throws(
      () => verifiedLibraryFile(root),
      /VERIFIED_DESKTOP_POINTER_INVALID/,
    );
  } finally {
    removePerformanceFixture(root, "rainfall-core-perf-fixture-");
  }
});

test("CLI does not disclose a missing production library path", () => {
  const root = createPerformanceFixture("rainfall-core-perf-fixture-");
  try {
    const directory = path.join(root, "RainfallStudioLauncher");
    const dataRoot = path.join(root, "PRIVATE_DATA_ROOT");
    fs.mkdirSync(directory);
    fs.writeFileSync(
      path.join(directory, "verified-desktop.json"),
      JSON.stringify({ format: 1, validation: "accepted", dataRoot }),
    );
    const script = path.resolve(
      import.meta.dirname,
      "../../scripts/performance/inspect-verified-library-readonly.mjs",
    );
    const result = spawnSync(process.execPath, [script], {
      env: { ...process.env, LOCALAPPDATA: root },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "READ_ONLY_PROFILE_FAILED");
    assert.equal(result.stdout, "");
    assert.equal(fs.existsSync(dataRoot), false);
  } finally {
    removePerformanceFixture(root, "rainfall-core-perf-fixture-");
  }
});

test("read-only profile includes committed WAL rows without checkpointing", () => {
  const root = createPerformanceFixture("rainfall-core-perf-fixture-");
  const file = path.join(root, "library.sqlite");
  const writer = new DatabaseSync(file);
  try {
    writer.exec("PRAGMA journal_mode=WAL");
    writer.exec(
      "CREATE TABLE works(id TEXT PRIMARY KEY); CREATE TABLE settings(id TEXT PRIMARY KEY)",
    );
    writer.prepare("INSERT INTO works VALUES (?)").run("PRIVATE_WAL_ROW");
    const wal = `${file}-wal`;
    const before = createHash("sha256")
      .update(fs.readFileSync(wal))
      .digest("hex");
    const report = profileLibraryReadonly(file, { iterations: 2 });
    const after = createHash("sha256")
      .update(fs.readFileSync(wal))
      .digest("hex");
    assert.equal(report.counts.works, 1);
    assert.equal(report.concurrentWriteObserved, false);
    assert.equal(after, before);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_WAL_ROW/);
  } finally {
    writer.close();
    removePerformanceFixture(root, "rainfall-core-perf-fixture-");
  }
});
