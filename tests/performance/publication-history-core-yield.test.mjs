import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const compiled = await build({
  stdin: { resolveDir: process.cwd(), contents: "export { readPublicationHistory } from './src/core/publication-history';" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(compiled.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { readPublicationHistory } = mod.exports;
const count = 2_000;
const at = "2026-12-02T08:00:00.000Z";
const sha = "a".repeat(64);

function studioFor(repo) {
  const phases = [];
  const studio = {
    mode: "production", repo, now: () => new Date(at),
    recordCorePerformancePhase: () => {},
    recordCorePerformancePhaseDuration: (name, durationMs, yieldCount) => phases.push({ name, durationMs, yieldCount }),
  };
  return { studio, phases };
}

function commonRepo() {
  return {
    publicationHistoryRevision: 0,
    all: () => [],
    settingsByPrefix: () => [],
    submittedUserReportUnits: () => [],
    planCenterPromptTemplates: () => [],
  };
}

function simulateLargeIndexedRead(rows) {
  const deadline = performance.now() + 12;
  while (performance.now() < deadline) { /* The real indexed SQLite read is synchronous. */ }
  return rows;
}

async function expectHistoryYields(studio, phases, platform) {
  let unrelatedTurnRan = false;
  const nextTurn = new Promise(resolve => setImmediate(() => { unrelatedTurnRan = true; resolve(); }));
  const result = await readPublicationHistory(studio, { platform });
  const ranBeforeCompletion = unrelatedTurnRan;
  await nextTurn;
  assert.equal(ranBeforeCompletion, true, "another event-loop turn should run before history finishes");
  assert.equal(result.total, count);
  assert.equal(result.rows.length, 50);
  assert.ok(phases.some(phase => phase.name === `publish.history.${platform === "tme" ? "tencent" : platform}.yield`
    && phase.yieldCount > 0), "large receipt history should yield while composing the page");
}

test("Tencent history releases the Core event loop while composing many client receipts", async () => {
  const rows = Array.from({ length: count }, (_, index) => ({ value: {
    id: `client-${index}`, workId: `work-${index}`,
    receipt: {
      source: "official-tencent-review-record", entityType: "song", remoteId: `song_${index + 10000}`,
      title: `歌曲${index}`, artistName: "合成歌手", status: "reviewing", subjectHash: sha,
      scopeHash: sha, submittedAt: at, observedAt: at, evidenceHash: sha,
      url: "https://y.tencentmusic.com/creator/records",
    },
  } }));
  const repo = { ...commonRepo(), clientTmeSubmissionRows: () => simulateLargeIndexedRead(rows), unifiedPublicationRowsForSubmissions: () => [] };
  const { studio, phases } = studioFor(repo);
  await expectHistoryYields(studio, phases, "tme");
});

test("Qishui history releases the Core event loop while composing many submitted jobs", async () => {
  const jobs = Array.from({ length: count }, (_, index) => ({
    runId: `run-${index}`,
    job: {
      accountId: "synthetic-account", workId: `work-${index}`, variant: "A",
      submittedTitle: `歌曲${index}`, submittedAt: at, credits: { performer: "合成歌手" },
    },
  }));
  const repo = { ...commonRepo(), submittedWorkflowQishuiJobs: () => simulateLargeIndexedRead(jobs) };
  const { studio, phases } = studioFor(repo);
  await expectHistoryYields(studio, phases, "qishui");
});
