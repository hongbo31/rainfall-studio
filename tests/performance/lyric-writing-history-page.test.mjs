import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: "export { Repository } from './src/core/database'; export { LyricWritingService } from './src/core/lyric-writing';", resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(compiled, compiled.exports, createRequire(import.meta.url), process.cwd());
const { Repository, LyricWritingService } = compiled.exports;
const rowCount = 10_000;
const pageSize = 50;
const largeText = "构成完整的历史载荷".repeat(85);

function seedJob(repo, table, tablePrefix, index, createdAt, state = "complete") {
  const id = tablePrefix + String(index).padStart(5, "0");
  const job = { id, ...(table === "inspirationJobs" ? { kind: "inspiration" } : {}), state, phase: "generate",
    ...(state === "ready" && table === "lyricJobs" ? { pipelineVersion: 1 } : {}), reason: null, inspiration: "归家与灯火".repeat(8), musicianName: "测试艺人", createdAt, songType: "vocal",
    versions: [{ id: "version-" + id, title: "歌名 " + id, alternateTitle: "备选 " + id, style: largeText, lyrics: largeText, review: null }] };
  repo.db.prepare("INSERT INTO " + table + "(id,data) VALUES(?,?)").run(id, JSON.stringify(job));
}

test("AI lyric history uses bounded indexed pages, preserves tie order, and avoids startup full scans", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const insert = repo.db.transaction(() => {
    const epoch = Date.parse("2026-01-01T00:00:00.000Z");
    for (let index = 0; index < rowCount; index++) {
      const createdAt = new Date(epoch + Math.floor(index / 3) * 1000).toISOString();
      seedJob(repo, "lyricJobs", "lyric-", index, createdAt);
      seedJob(repo, "inspirationJobs", "inspiration-", index, createdAt);
    }
  });
  insert();
  seedJob(repo, "lyricJobs", "dispatching-", 0, "2026-12-01T00:00:00.000Z", "dispatching");
  seedJob(repo, "lyricJobs", "ready-", 0, "2026-12-01T00:00:00.000Z", "ready");
  const service = new LyricWritingService(repo);
  assert.equal(samples.some(sample => sample.name === "all.lyricJobs" || sample.name === "all.inspirationJobs"), false, "startup recovery must only read indexed active states");
  assert.equal(samples.filter(sample => sample.name === "lyric-writing.jobs-by-state.dispatching").length, 1);
  assert.equal(service.ready().length, 1, "ready work is still returned from the indexed state read");
  assert.equal(repo.get("lyricJobs", "dispatching-00000").state, "unknown", "startup recovery still marks interrupted dispatches for review");

  const legacy = service.list();
  const ids = [];
  let page = service.list({ limit: pageSize });
  assert.equal(Array.isArray(page), false);
  while (true) {
    ids.push(...page.items.map(item => item.id));
    if (!page.hasMore) break;
    assert.ok(page.nextCursor);
    page = service.list({ limit: pageSize, cursor: page.nextCursor });
  }
  assert.deepEqual(ids, legacy.map(item => item.id), "the complete paged view must match the existing full-list order");
  assert.equal(new Set(ids).size, rowCount * 2 + 2, "cursor pages must not repeat records");
  assert.equal(ids.length, rowCount * 2 + 2, "cursor pages must not omit history");

  const explain = repo.db.prepare("EXPLAIN QUERY PLAN SELECT data, rowid AS rowId, CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END AS createdAt FROM lyricJobs INDEXED BY lyric_jobs_created_at_idx WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END IS NOT NULL ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END DESC, rowid DESC LIMIT ?").all(pageSize + 1);
  assert.ok(explain.some(row => String(row.detail).includes("lyric_jobs_created_at_idx")), JSON.stringify(explain));
  const samplesMs = [];
  for (let index = 0; index < 30; index++) {
    const startedAt = performance.now();
    const firstPage = service.list({ limit: pageSize });
    samplesMs.push(performance.now() - startedAt);
    assert.equal(firstPage.items.length, pageSize);
    assert.equal(firstPage.hasMore, true);
  }
  samplesMs.sort((a, b) => a - b);
  const p95Ms = samplesMs[Math.ceil(samplesMs.length * 0.95) - 1];
  t.diagnostic("20k synthetic history first-page P95: " + p95Ms.toFixed(2) + "ms (50-row page; budget 50ms)");
  assert.ok(p95Ms <= 50, "20k synthetic history first-page P95 exceeded 50ms: " + p95Ms.toFixed(2) + "ms");
  const lastPageSample = samples.filter(sample => sample.name === "lyric-writing.jobs-page").at(-1);
  assert.equal(lastPageSample.rows, pageSize);
});

test("lyric history list without paging options retains its full-array API", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const timestamp = "2026-12-01T00:00:00.000Z";
  seedJob(repo, "lyricJobs", "legacy-", 0, timestamp);
  const jobs = new LyricWritingService(repo).list();
  assert.ok(Array.isArray(jobs));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, "legacy-00000");
});
