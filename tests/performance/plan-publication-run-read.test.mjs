import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { buildSync } from "esbuild";
import test from "node:test";

const bundle = buildSync({ stdin: { contents: `
  export { Repository } from './src/core/database';
  export { planPublicationStatus } from './src/core/plan-center-publication';
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "node", packages: "external", format: "cjs" });
const mod = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(mod, mod.exports,
  createRequire(import.meta.url), process.cwd());
const { Repository, planPublicationStatus } = mod.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("Plan Center run detail reads one publication link from a 25k history through its index", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const count = 25_000;
  const rows = [];
  for (let index = 0; index < count; index++) {
    const runId = index === count - 1 ? "target-run" : `run-${index}`;
    rows.push({ id: `plan-publication:v1:link-${index}`, value: {
      id: `link-${index}`,
      runId,
      itemId: `item-${index}`,
      platform: "qqmusic",
      accountId: "synthetic-account",
      albumIntent: { mode: "existing", albumId: "synthetic-album" },
      state: "local_queue",
      onlineVerified: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    } });
  }
  repo.transaction(() => { for (const row of rows) repo.save("settings", row); });

  const settingsByPrefix = repo.settingsByPrefix.bind(repo);
  let runIdPrefixReads = 0;
  t.mock.method(repo, "settingsByPrefix", (...args) => {
    if (args[0] === "plan-publication:v1:" && args[1]?.path === "$.value.runId") runIdPrefixReads++;
    return settingsByPrefix(...args);
  });

  const result = planPublicationStatus({ repo }, "target-run");
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "link-24999");
  assert.equal(runIdPrefixReads, 0, "run-scoped detail must not parse every publication link");
  assert.equal(planPublicationStatus({ repo }).length, count, "the unscoped status API retains full-list semantics");

  const indexName = "settings_plan_publication_run_idx";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${indexName}
    WHERE id GLOB 'plan-publication:v1:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END IS NOT NULL
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END=?
    ORDER BY rowid`).all("target-run").map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(indexName));
  assert.doesNotMatch(queryPlan, /TEMP B-TREE FOR ORDER BY/u,
    "the matching run index should preserve rowid order");

  const legacySamples = [];
  const indexedSamples = [];
  for (let sample = 0; sample < 35; sample++) {
    const startedAt = performance.now();
    const legacy = settingsByPrefix("plan-publication:v1:", { path: "$.value.runId", values: ["target-run"] });
    legacySamples.push(performance.now() - startedAt);
    assert.equal(legacy.length, 1);
    const indexedStartedAt = performance.now();
    const page = planPublicationStatus({ repo }, "target-run");
    indexedSamples.push(performance.now() - indexedStartedAt);
    assert.equal(page.length, 1);
  }
  const legacyP95Ms = percentile95(legacySamples);
  const indexedP95Ms = percentile95(indexedSamples);
  t.diagnostic(`synthetic 25k publication links: prefix-filter P95 ${legacyP95Ms.toFixed(2)}ms; run-index P95 ${indexedP95Ms.toFixed(2)}ms`);
  assert.ok(indexedP95Ms <= 5, `run-index P95 ${indexedP95Ms.toFixed(2)}ms exceeds 5ms`);
});
