import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const compiled = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { Repository } from './src/core/database';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const mod = { exports: {} };
compileFunction(compiled.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("publication history retrieves exact Tencent submission links without scanning unrelated tasks", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-submission-links-"));
  const repo = new Repository(path.join(root, "db.sqlite"));
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const requested = [];
  const expectedIds = [];
  const rows = [];
  const unrelatedCount = 25_000;
  for (let index = 0; index < unrelatedCount; index++) {
    const id = randomUUID();
    rows.push([`unified-publication:v1:${id}`, JSON.stringify({ id, value: {
      id, submissionJobId: randomUUID(), workId: randomUUID(), targets: ["qqmusic"],
    } })]);
  }
  for (let index = 0; index < 100; index++) {
    const submissionJobId = randomUUID(), workId = randomUUID(), id = randomUUID();
    requested.push({ submissionJobId, workId });
    expectedIds.push(id);
    const wrongWorkId = randomUUID(), decoyId = randomUUID();
    rows.push([`unified-publication:v1:${decoyId}`, JSON.stringify({ id: decoyId, value: {
      id: decoyId, submissionJobId, workId: wrongWorkId, targets: ["kugou"],
    } })]);
    rows.push([`unified-publication:v1:${id}`, JSON.stringify({ id, value: {
      id, submissionJobId, workId, targets: ["qqmusic", "kugou"],
    } })]);
  }
  repo.transaction(() => { for (const [id, data] of rows) insert.run(id, data); });

  const legacyPrefixRead = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    assert.notEqual(args[0], "unified-publication:v1:",
      "publication history must resolve links by submission/work instead of reading every unified task");
    return legacyPrefixRead(...args);
  });

  const samples = [];
  let result;
  for (let sample = 0; sample < 35; sample++) {
    const startedAt = performance.now();
    result = repo.unifiedPublicationRowsForSubmissions(requested);
    samples.push(performance.now() - startedAt);
  }
  assert.deepEqual(result.map(row => row.value.id), expectedIds,
    "linked tasks retain row order and exclude matching submission IDs for a different work");

  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN WITH requested(submission_id, work_id) AS (
      SELECT json_extract(value, '$.submissionJobId'), json_extract(value, '$.workId') FROM json_each(?)
    )
    SELECT settings.rowid, settings.data FROM settings INDEXED BY settings_unified_publication_submission_idx
    JOIN requested
      ON CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.submissionJobId') END=requested.submission_id
      AND CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.workId') END=requested.work_id
    WHERE settings.id GLOB 'unified-publication:v1:*'
      AND CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.submissionJobId') END IS NOT NULL
    ORDER BY settings.rowid`).all(JSON.stringify(requested));
  assert(queryPlan.some(row => String(row.detail).includes("settings_unified_publication_submission_idx")),
    "submission/work lookups must use the additive partial index");

  const p95Ms = percentile95(samples);
  t.diagnostic(`synthetic publication history with ${unrelatedCount} unrelated unified tasks: linked lookup P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 50, `linked lookup P95 ${p95Ms.toFixed(2)}ms exceeds the 50ms query budget`);
});

test("publication history reads client Tencent receipts through the submission partial index", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-tme-submissions-"));
  const repo = new Repository(path.join(root, "db.sqlite"));
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const unrelatedCount = 25_000;
  repo.transaction(() => {
    for (let index = 0; index < unrelatedCount; index++) {
      const id = `attempt-${String(index).padStart(5, "0")}`;
      insert.run(`tme-ai-submission:${id}`, JSON.stringify({ id, value: {
        id, workId: `work-${index}`, submissionByClient: false,
        phase: "prepared", detail: "synthetic attempt " + "x".repeat(320), receipt: null,
      } }));
    }
    for (let index = 0; index < 100; index++) {
      const id = `client-${String(index).padStart(3, "0")}`;
      insert.run(`tme-ai-submission:${id}`, JSON.stringify({ id, value: {
        id, workId: `client-work-${index}`, submissionByClient: true,
        receipt: { source: "official-tencent-review-record", remoteId: String(18280000 + index) },
      } }));
    }
  });

  const baselineSamples = [];
  let baselineRows;
  for (let sample = 0; sample < 15; sample++) {
    const startedAt = performance.now();
    baselineRows = repo.settingsByPrefix("tme-ai-submission:").filter(row => row.value?.submissionByClient === true);
    baselineSamples.push(performance.now() - startedAt);
  }
  const samples = [];
  let rows;
  for (let sample = 0; sample < 35; sample++) {
    const startedAt = performance.now();
    rows = repo.clientTmeSubmissionRows();
    samples.push(performance.now() - startedAt);
  }

  assert.equal(rows.length, 100);
  assert(rows.every(row => row.value.submissionByClient === true));
  assert.deepEqual(rows.map(row => row.value.id), baselineRows.map(row => row.value.id));
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_tme_ai_submission_client_idx
    WHERE id GLOB 'tme-ai-submission:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.submissionByClient') END=1
    ORDER BY rowid`).all();
  assert(queryPlan.some(row => String(row.detail).includes("settings_tme_ai_submission_client_idx")),
    "client receipt selection must use the partial JSON index");

  const baselineP95Ms = percentile95(baselineSamples), p95Ms = percentile95(samples);
  t.diagnostic(`25k non-client submission jobs + 100 receipts: full-prefix parse P95 ${baselineP95Ms.toFixed(2)}ms, indexed selection P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 50, `indexed client-receipt P95 ${p95Ms.toFixed(2)}ms exceeds 50ms`);
  assert.ok(p95Ms < baselineP95Ms, `indexed P95 ${p95Ms.toFixed(2)}ms did not improve on full-prefix parse ${baselineP95Ms.toFixed(2)}ms`);
});

test("Tencent history keeps filtering correctly while a legacy database builds the index", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-tme-index-migration-"));
  const filename = path.join(root, "db.sqlite");
  const initial = new Repository(filename);
  const insert = initial.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  initial.transaction(() => {
    for (let index = 0; index < 2_500; index++) {
      const id = `legacy-${String(index).padStart(4, "0")}`;
      const submitted = index < 7;
      insert.run(`tme-ai-submission:${id}`, JSON.stringify({ id, value: {
        id, submissionByClient: submitted, receipt: submitted ? { remoteId: String(18281000 + index) } : null,
      } }));
    }
  });
  initial.db.exec("DROP INDEX settings_tme_ai_submission_client_idx");
  initial.close();

  const repo = new Repository(filename);
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const duringMigration = repo.clientTmeSubmissionRows();
  assert.equal(duringMigration.length, 7);
  assert(duringMigration.every(row => row.value.submissionByClient === true));
  await repo.waitForDeferredIndexMigration();
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_tme_ai_submission_client_idx
    WHERE id GLOB 'tme-ai-submission:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.submissionByClient') END=1`).all();
  assert(queryPlan.some(row => String(row.detail).includes("settings_tme_ai_submission_client_idx")),
    "legacy database should switch to the rebuilt partial index without changing results");
  assert.equal(repo.clientTmeSubmissionRows().length, 7);
});
