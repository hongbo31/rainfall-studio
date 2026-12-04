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

test("Qishui history parses only submitted jobs from large workflow publication records", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-history-qishui-source-"));
  const studio = new Studio(root, "production");
  const { repo } = studio;
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  const unrelatedCount = 25_000;
  repo.transaction(() => {
    for (let index = 0; index < unrelatedCount; index++) {
      const runId = `unrelated-${String(index).padStart(5, "0")}`;
      insert.run(`plan-workflow-publication:${runId}`, JSON.stringify({ id: `plan-workflow-publication:${runId}`, value: {
        runId, state: "completed", detail: "WORKFLOW_PUBLICATION_SUBMITTED",
        dispatch: { tmeIds: [], fanqieIds: [], providerSnapshot: "x".repeat(320) },
        qishui: [{ runId, accountId: "account", workId: `work-${index}`, variant: "A",
          submitted: false, credits: { performer: "测试歌手", composer: "作曲", lyricist: "作词" } }],
      } }));
    }
    for (let index = 0; index < 40; index++) {
      const runId = `submitted-${String(index).padStart(3, "0")}`;
      insert.run(`plan-workflow-publication:${runId}`, JSON.stringify({ id: `plan-workflow-publication:${runId}`, value: {
        runId, state: "completed", qishui: [{ runId, accountId: "account", workId: `submitted-work-${index}`,
          variant: "A", submitted: true, submittedAt: "2026-12-02T08:00:00.000Z",
          submittedTitle: `已提交歌曲${index}`, credits: { performer: "测试歌手" } }],
      } }));
    }
  });

  const baselineSamples = [];
  let baselineRows;
  for (let sample = 0; sample < 15; sample++) {
    const startedAt = performance.now();
    baselineRows = repo.settingsByPrefix("plan-workflow-publication:").flatMap(({ value }) =>
      (value?.qishui ?? []).filter(job => job.submitted === true).map(job => ({ runId: value.runId, job })));
    baselineSamples.push(performance.now() - startedAt);
  }

  const samples = [];
  let rows;
  for (let sample = 0; sample < 35; sample++) {
    const startedAt = performance.now();
    rows = repo.submittedWorkflowQishuiJobs();
    samples.push(performance.now() - startedAt);
  }
  assert.equal(rows.length, 40);
  assert(rows.every(row => row.job.submitted === true));
  assert.equal(rows[0].runId, "submitted-000");
  assert.equal(rows[0].job.submittedTitle, "已提交歌曲0");
  const p95Ms = percentile95(samples);
  const baselineP95Ms = percentile95(baselineSamples);
  assert.equal(baselineRows.length, rows.length);
  t.diagnostic(`25k unsubmitted workflow records + 40 receipts: full-prefix parse P95 ${baselineP95Ms.toFixed(2)}ms, submitted-only result P95 ${p95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms < baselineP95Ms, `submitted-only P95 ${p95Ms.toFixed(2)}ms did not improve on full-prefix parse ${baselineP95Ms.toFixed(2)}ms`);
  assert.ok(p95Ms <= 150, `submitted Qishui query P95 ${p95Ms.toFixed(2)}ms exceeds 150ms local budget`);
});
