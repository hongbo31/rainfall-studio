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
  export { Studio } from './src/core/studio';
` }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external" });
const mod = { exports: {} };
compileFunction(compiled.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Studio } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("publication history resolves prompt names only for the visible page, and batches engine-filter lookups", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-prompt-scope-"));
  const studio = new Studio(root, "production", { now: () => new Date("2026-12-02T08:00:00.000Z") });
  const { repo } = studio;
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const unrelatedCount = 25_000;
  const unrelated = [];
  for (let index = 0; index < unrelatedCount; index++) {
    const runId = `old-run-${index}`;
    const workId = `old-work-${index}`;
    unrelated.push([`plan-center:run:${runId}`, JSON.stringify({ id: runId,
      value: { id: runId, snapshot: { workflowSnapshot: { template: { name: "旧无关风格" } } } } })]);
    unrelated.push([`plan-center:item:${index.toString().padStart(5, "0")}`,
      JSON.stringify({ id: String(index), value: { id: String(index), runId, workId } })]);
  }
  const candidates = [];
  for (let index = 0; index < 60; index++) {
    const runId = randomUUID(), workId = randomUUID(), title = `合成作品${index}`;
    const engine = index % 2 === 0 ? "国风叙事" : "DJ电子";
    candidates.push({ runId, workId, title, engine });
    unrelated.push([`plan-center:run:${runId}`, JSON.stringify({ id: runId,
      value: { id: runId, snapshot: { workflowSnapshot: { template: { name: engine } } } } })]);
    unrelated.push([`plan-center:item:target-${index.toString().padStart(3, "0")}`,
      JSON.stringify({ id: `target-${index}`, value: { id: `target-${index}`, runId, workId } })]);
    unrelated.push([`plan-fanqie:synthetic-${index.toString().padStart(3, "0")}`, JSON.stringify({
      value: { state: "uploaded", runId, workId, singer: "测试歌手", updatedAt: "2026-12-01T08:00:00.000Z",
        record: { id: String(7619704199712094000n + BigInt(index)), title, stage: "published", createdAtText: "2026-12-01 08:00:00" } },
    })]);
  }
  repo.transaction(() => { for (const [id, data] of unrelated) insert.run(id, data); });

  const originalSettingsByPrefix = repo.settingsByPrefix.bind(repo);
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    assert(!(["plan-center:run:", "plan-center:item:"].includes(args[0]) && !args[1]),
      `history must not enumerate all ${args[0]} rows to look up prompt names`);
    return originalSettingsByPrefix(...args);
  });
  const originalPromptLookup = repo.planCenterPromptTemplates.bind(repo);
  const scopes = [];
  t.mock.method(repo, "planCenterPromptTemplates", (workIds, runIds) => {
    scopes.push({ works: workIds.length, runs: runIds.length });
    return originalPromptLookup(workIds, runIds);
  });

  const samples = [];
  let result;
  for (let sample = 0; sample < 35; sample++) {
    const startedAt = performance.now();
    result = await studio.call("publish.history", {});
    samples.push(performance.now() - startedAt);
  }
  assert.equal(result.total, candidates.length);
  assert.equal(result.rows.length, 50);
  assert.equal(result.rows.every(row => row.promptEngine), true);
  assert.equal(Math.max(...scopes.map(scope => scope.works)), 50,
    "unfiltered history should only resolve work metadata for the current 50-row page");
  assert.equal(Math.max(...scopes.map(scope => scope.runs)), 50,
    "unfiltered history should only resolve run metadata for the current 50-row page");

  const filtered = await studio.call("publish.history", { promptEngine: "DJ" });
  assert.equal(filtered.total, 30);
  assert(filtered.rows.every(row => row.promptEngine === "DJ电子"));
  assert.equal(scopes.at(-1).works, 60,
    "engine search must check every otherwise-matching row to preserve exact totals");

  const indexPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_plan_center_item_work_idx
    WHERE id GLOB 'plan-center:item:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END IN (SELECT value FROM json_each(?))`).all(JSON.stringify(candidates.slice(0, 50).map(row => row.workId)));
  assert(indexPlan.some(row => String(row.detail).includes("settings_plan_center_item_work_idx")),
    "visible-page item lookup must use the workId partial index");

  const p95Ms = percentile95(samples);
  t.diagnostic(`synthetic publication history with ${unrelatedCount} unrelated run/item pairs: page P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 50, `page P95 ${p95Ms.toFixed(2)}ms exceeds the 50ms local query budget`);
});
