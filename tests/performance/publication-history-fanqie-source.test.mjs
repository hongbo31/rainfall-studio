import assert from "node:assert/strict";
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

test("Fanqie publication history selects uploaded receipts through a partial index", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-fanqie-source-"));
  const repo = new Repository(path.join(root, "db.sqlite"));
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const unrelatedCount = 25_000;
  repo.transaction(() => {
    for (let index = 0; index < unrelatedCount; index++) {
      const id = `inactive-${String(index).padStart(5, "0")}`;
      insert.run(`plan-fanqie:${id}`, JSON.stringify({ id, value: {
        id, state: index % 2 ? "existing" : "failed", detail: "synthetic non-receipt " + "x".repeat(320), record: null,
      } }));
    }
    for (let index = 0; index < 100; index++) {
      const id = `receipt-${String(index).padStart(3, "0")}`;
      const state = index % 2 ? "uploaded" : "unknown";
      insert.run(`plan-fanqie:${id}`, JSON.stringify({ id, value: {
        id, state, updatedAt: "2026-12-02T08:00:00.000Z", accountId: "account", workId: `work-${index}`,
        record: { id: String(7619704199712094000n + BigInt(index)), title: `合成作品${index}`, stage: "reviewing" },
      } }));
    }
  });

  const baselineSamples = [];
  let baselineRows;
  for (let sample = 0; sample < 15; sample++) {
    const startedAt = performance.now();
    baselineRows = repo.settingsByPrefix("plan-fanqie:").filter(({ value }) =>
      value?.state === "uploaded" || value?.state === "unknown");
    baselineSamples.push(performance.now() - startedAt);
  }
  const samples = [];
  let rows;
  for (let sample = 0; sample < 35; sample++) {
    const startedAt = performance.now();
    rows = repo.planFanqieHistoryRows();
    samples.push(performance.now() - startedAt);
  }

  assert.equal(rows.length, 100);
  assert.deepEqual(rows.map(row => row.value.id), baselineRows.map(row => row.value.id));
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_plan_fanqie_history_receipt_idx
    WHERE id GLOB 'plan-fanqie:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('uploaded','unknown')
    ORDER BY rowid`).all();
  assert(queryPlan.some(row => String(row.detail).includes("settings_plan_fanqie_history_receipt_idx")),
    "Fanqie history must select receipt keys from the partial index");

  const baselineP95Ms = percentile95(baselineSamples), p95Ms = percentile95(samples);
  t.diagnostic(`25k unrelated Fanqie status rows + 100 receipts: full-prefix parse P95 ${baselineP95Ms.toFixed(2)}ms, indexed selection P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 50, `indexed Fanqie receipt P95 ${p95Ms.toFixed(2)}ms exceeds 50ms`);
  assert.ok(p95Ms < baselineP95Ms, `indexed P95 ${p95Ms.toFixed(2)}ms did not improve on full-prefix parse ${baselineP95Ms.toFixed(2)}ms`);
});
