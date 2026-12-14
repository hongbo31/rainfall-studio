import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { performanceFixtureRoot } from "../../scripts/performance/fixture-location.mjs";
import { readActiveException, readAllSettingsCold, readCompletionForWorkPlan, readDispatchingOperations, readDotCandidates, readExceptionsByEntityCode, readFirstRunByWork, readFirstWorkPage, readLegacyScheduleRunStatus, readMusicCandidatesByDraft, readMusicOperationsByDraft, readOperationByKey, readProfileRisk, readProviderRisk, readProductionFlowOperationsByRun, readRunsByWork, readStepsByRun, readTmeSubmissionOperationsByJob, readEvaluationByDraftPairHash, readInboxCandidateByItemKey, readInboxCandidatesByExternalItem, readInboxEvaluationCandidates, readWorkflowLedgerByBudget, readWorkflowLedgerByDateUnit, readWorkflowLedgerByOperationIds } from "../../scripts/performance/benchmark-core-synthetic.mjs";

const script = path.resolve("scripts/performance/benchmark-core-synthetic.mjs");
const fixturePrefix = "rainfall-core-perf-fixture-";

test("Core benchmark measures actual Repository and snapshot paths in a disposable fixture", () => {
  const fixtureRoot = performanceFixtureRoot();
  const before = new Set(fs.readdirSync(fixtureRoot).filter(name => name.startsWith(fixturePrefix)));
  const result = spawnSync(process.execPath, [script, "--scale=0.01", "--iterations=5"], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
    env: { ...process.env, RAINFALL_PERF_FIXTURE_ROOT: fixtureRoot },
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schema, "rainfall.core-synthetic-performance.v1");
  assert.deepEqual(report.counts, { works: 100, runs: 100, steps: 100, exceptions: 100, completions: 100, units: 100, operations: 100, settings: 500, textCandidates: 50, musicCandidates: 10, occurrences: 100, evaluations: 100, workflowLedger: 100 });
  assert.ok(report.syntheticDatabaseBytes > 0);
  assert.equal(report.workSearchIndexReady, true);
  assert.equal(report.workTitleIndexReady, true);
  assert.equal(report.probes.length, 42);
  assert.ok(report.probes.some(probe => probe.name === "repository.workPage.100"));
  assert.ok(report.probes.some(probe => probe.name === "repository.workPage.search.100"));
  assert.ok(report.probes.some(probe => probe.name === "repository.workPage.search-no-match.100"));
  assert.ok(report.probes.some(probe => probe.name === "repository.textCandidates.page.50"));
  assert.ok(report.probes.some(probe => probe.name === "repository.textCandidates.page.legacy.50"));
  assert.ok(report.probes.some(probe => probe.name === "repository.runs.legacy-schedule-status"));
  for (const name of ["repository.runs.by-work", "repository.runs.first-by-work", "repository.steps.by-run",
    "repository.exceptions.by-entity-code", "repository.exceptions.active-by-scope", "repository.completions.by-work-plan"])
    assert.ok(report.probes.some(probe => probe.name === name), `missing ${name}`);
  assert.ok(report.probes.some(probe => probe.name === "repository.dotCandidates.by-identity"));
  for (const name of ["repository.textCandidates.inbox-evaluation", "repository.textCandidates.inbox-by-item-key",
    "repository.textCandidates.inbox-by-external-item", "repository.evaluations.by-draft-pair",
    "repository.workflowLedger.by-operation-ids", "repository.workflowLedger.by-date-unit", "repository.workflowLedger.by-budget"])
    assert.ok(report.probes.some(probe => probe.name === name), `missing ${name}`);
  assert.ok(report.probes.some(probe => probe.name === "repository.units.submitted-user-report"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.dispatching"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.tme-submission.by-job"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.by-key"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.music.by-draft"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.provider-risk"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.profile-risk"));
  assert.ok(report.probes.some(probe => probe.name === "repository.operations.production-flow.by-run"));
  assert.ok(report.probes.some(probe => probe.name === "repository.candidates.by-draft"));
  assert.ok(report.probes.some(probe => probe.name === "studio.snapshot"));
  assert.ok(report.probes.some(probe => probe.name === "renderer.snapshot.stringify"));
  assert.ok(report.snapshotPayloadBytes > 0);
  assert.ok(report.snapshotDatabase.queries > 0);
  assert.ok(report.snapshotDatabase.rows < report.counts.works + report.counts.runs + report.counts.settings);
  assert.ok(report.snapshotReadMetrics.calls > 0);
  assert.ok(report.snapshotReadMetrics.rows < report.counts.works + report.counts.runs + report.counts.settings);
  assert.equal(report.snapshotReadMetrics.byRead["all.settings"], undefined);
  assert.equal(report.snapshotReadMetrics.byRead["all.runs"], undefined);
  assert.equal(report.snapshotReadMetrics.byRead["all.works"], undefined, "workspace snapshot must not load all works");
  assert.equal(report.workPageMetrics.limit, 100);
  assert.equal(report.workPageMetrics.returnedRows, 100);
  assert.equal(report.textCandidatePageMetrics.limit, 50);
  assert.equal(report.textCandidatePageMetrics.returnedRows, 50);
  for (const probe of report.probes) {
    assert.equal(probe.samples, 5);
    assert.ok(probe.p50Ms >= 0);
    assert.ok(probe.p95Ms >= probe.p50Ms);
    assert.ok(probe.p99Ms >= probe.p95Ms);
  }
  assert.match(report.scope, /isolated synthetic workspace/u);
  assert.doesNotMatch(result.stdout, /[A-Z]:\\Users\\/u, "report must not expose user filesystem paths");
  const after = fs.readdirSync(fixtureRoot).filter(name => name.startsWith(fixturePrefix));
  assert.deepEqual(after.filter(name => !before.has(name)), [], "temporary Core database must be removed");
});

test("Core benchmark can compare the paged catalog against a legacy full-list baseline", () => {
  let reads = 0;
  const page = readFirstWorkPage({ all(table) {
    assert.equal(table, "works");
    reads++;
    return Array.from({ length: 5 }, (_, index) => ({ id: String(index) }));
  } }, { limit: 2 });
  assert.equal(reads, 1);
  assert.deepEqual(page.items.map(item => item.id), ["4", "3"]);
  assert.equal(page.legacyFallback, true);
  assert.equal(page.nextCursor, 1);
  const matching = readFirstWorkPage({ all() { return [
    { id: "old", title: "A Moon Song" }, { id: "new", title: "Song in Rain" },
  ]; } }, { limit: 1, query: "song" });
  assert.deepEqual(matching.items.map(item => item.id), ["new"]);
});

test("Dot candidate benchmark prefers indexed lookup and preserves legacy fallback", () => {
  const matching = { id: "expected", externalItemId: "bench-dot-target", source: { channelId: "bench-dot-channel", verification: "local_channel" } };
  let indexed = 0;
  const selected = readDotCandidates({
    textCandidatesByDotItems(channelId, externalIds) {
      indexed++;
      assert.equal(channelId, "bench-dot-channel");
      assert.deepEqual(externalIds, ["bench-dot-target"]);
      return [matching];
    },
    all() { throw Error("indexed lookup must avoid full table reads"); },
  });
  assert.equal(indexed, 1);
  assert.deepEqual(selected, [matching]);

  let fullReads = 0;
  const fallback = readDotCandidates({ all(table) {
    fullReads++;
    assert.equal(table, "textCandidates");
    return [matching, { ...matching, id: "other", source: { ...matching.source, channelId: "other" } }];
  } });
  assert.equal(fullReads, 1);
  assert.deepEqual(fallback, [matching]);
});

test("inbox and workflow budget benchmarks prefer scoped indexes and preserve legacy fallbacks", () => {
  const candidate = { id: "candidate", itemKey: "key", draftId: "draft", pairHash: "pair", artistId: "artist", externalItemId: "item", isCurrent: true,
    lineageState: "complete", localCheck: { status: "pending" }, source: { channelId: "channel", externalItemId: "item" } };
  assert.deepEqual(readInboxEvaluationCandidates({ textCandidatesReadyForInboxEvaluation(id) { assert.equal(id, "artist"); return [candidate]; }, all() { throw Error("must use eligible artist index"); } }, "artist"), [candidate]);
  assert.equal(readInboxCandidateByItemKey({ textCandidateByItemKey(key) { assert.equal(key, "key"); return candidate; }, all() { throw Error("must use item-key index"); } }, "key"), candidate);
  assert.deepEqual(readInboxCandidatesByExternalItem({ textCandidatesByInboxExternalItem(channel, item) { assert.deepEqual([channel, item], ["channel", "item"]); return [candidate]; }, all() { throw Error("must use inbox identity index"); } }, "channel", "item"), [candidate]);
  assert.equal(readEvaluationByDraftPairHash({ evaluationByDraftPairHash(draft, pair) { assert.deepEqual([draft, pair], ["draft", "pair"]); return candidate; }, all() { throw Error("must use draft/pair index"); } }, "draft", "pair"), candidate);
  const ledger = [{ operationId: "op", budgetScope: "scope", date: "today", unit: "credit", kind: "reserve", amount: 1 }];
  assert.deepEqual(readWorkflowLedgerByOperationIds({ workflowLedgerByOperationIds(ids) { assert.deepEqual(ids, ["op"]); return ledger; }, all() { throw Error("must use operation index"); } }, ["op"]), ledger);
  assert.deepEqual(readWorkflowLedgerByDateUnit({ workflowLedgerByDateUnit(date, unit) { assert.deepEqual([date, unit], ["today", "credit"]); return ledger; }, all() { throw Error("must use date/unit index"); } }, "today", "credit"), ledger);
  assert.deepEqual(readWorkflowLedgerByBudget({ workflowLedgerByBudget(scope, date, unit) { assert.deepEqual([scope, date, unit], ["scope", "today", "credit"]); return ledger; }, all() { throw Error("must use budget index"); } }, "scope", "today", "credit"), ledger);

  assert.deepEqual(readInboxEvaluationCandidates({ all(table) { assert.equal(table, "textCandidates"); return [candidate, { ...candidate, isCurrent: false }]; } }, "artist"), [candidate]);
  assert.equal(readInboxCandidateByItemKey({ all(table) { assert.equal(table, "textCandidates"); return [candidate]; } }, "key"), candidate);
  assert.deepEqual(readInboxCandidatesByExternalItem({ all(table) { assert.equal(table, "textCandidates"); return [candidate]; } }, "channel", "item"), [candidate]);
  assert.equal(readEvaluationByDraftPairHash({ all(table) { assert.equal(table, "evaluations"); return [candidate]; } }, "draft", "pair"), candidate);
  assert.deepEqual(readWorkflowLedgerByOperationIds({ all(table) { assert.equal(table, "workflowLedger"); return ledger; } }, ["op"]), ledger);
  assert.deepEqual(readWorkflowLedgerByDateUnit({ all(table) { assert.equal(table, "workflowLedger"); return ledger; } }, "today", "credit"), ledger);
  assert.deepEqual(readWorkflowLedgerByBudget({ all(table) { assert.equal(table, "workflowLedger"); return ledger; } }, "scope", "today", "credit"), ledger);
});

test("operation benchmarks prefer bounded recovery and job lookups with legacy fallbacks", () => {
  const dispatching = [{ id: "dispatching", state: "dispatching" }];
  assert.deepEqual(readDispatchingOperations({ dispatchingOperations() { return dispatching; }, all() { throw Error("must use indexed dispatching lookup"); } }), dispatching);
  assert.deepEqual(readDispatchingOperations({ all(table) { assert.equal(table, "operations"); return [dispatching[0], { id: "done", state: "complete" }]; } }), dispatching);

  const target = [{ id: "target", kind: "tme_ai_submission", jobId: "job" }];
  assert.deepEqual(readTmeSubmissionOperationsByJob({ tmeAiOperationsByJob(kind, jobId) {
    assert.equal(kind, "tme_ai_submission"); assert.equal(jobId, "job"); return target;
  }, all() { throw Error("must use indexed job lookup"); } }, "job"), target);
  assert.deepEqual(readTmeSubmissionOperationsByJob({ all(table) {
    assert.equal(table, "operations"); return [...target, { id: "other", kind: "tme_ai_submission", jobId: "other" }];
  } }, "job"), target);

  const music = { id: "music", kind: "music", draftId: "draft", operationKey: "music-key" };
  assert.deepEqual(readMusicOperationsByDraft({ musicOperationsByDraft() { return [music]; }, all() { throw Error("must use indexed music draft lookup"); } }, "draft"), [music]);
  assert.deepEqual(readMusicCandidatesByDraft({ candidatesByDraft() { return [music]; }, all() { throw Error("must use indexed candidate draft lookup"); } }, "draft"), [music]);
  assert.equal(readOperationByKey({ operationByKey() { return music; }, all() { throw Error("must use operation key index"); } }, "music-key"), music);
  assert.equal(readProviderRisk({ hasAccountProviderRiskOperation() { return true; }, all() { throw Error("must use provider risk index"); } }, "provider", "account"), true);
  assert.deepEqual(readProfileRisk({ operationsForProfileRisk() { return [music]; }, all() { throw Error("must use profile risk index"); } }, "profile"), [music]);
  assert.deepEqual(readProductionFlowOperationsByRun({ productionFlowOperationsByRun() { return [music]; }, all() { throw Error("must use workflow run index"); } }, "run"), [music]);
});

test("settings all-table benchmark clears SQLite cache before each sample", () => {
  const calls = [];
  const settings = [{ id: "one" }];
  const result = readAllSettingsCold({
    db: { pragma(value) { calls.push(["pragma", value]); } },
    all(table) { calls.push(["all", table]); return settings; },
  });
  assert.deepEqual(calls, [["pragma", "shrink_memory"], ["all", "settings"]]);
  assert.equal(result, settings);
});

test("legacy scheduler benchmark prefers indexed status and preserves baseline fallback", () => {
  const expected = { scheduled: true, active: false };
  assert.deepEqual(readLegacyScheduleRunStatus({
    legacyScheduleRunStatus(planId, date) { assert.equal(planId, "plan"); assert.equal(date, "2026-12-01"); return expected; },
    all() { throw Error("indexed legacy schedule check must avoid run history"); },
  }, "plan", "2026-12-01"), expected);
  let reads = 0;
  assert.deepEqual(readLegacyScheduleRunStatus({ all(table) {
    reads++;
    assert.equal(table, "runs");
    return [
      { planId: "plan", date: "2026-12-01", state: "succeeded" },
      { planId: "plan", date: "2026-11-30", state: "waiting_external" },
      { planId: "other", date: "2026-12-01", state: "waiting_external" },
    ];
  } }, "plan", "2026-12-01"), { scheduled: true, active: true });
  assert.equal(reads, 1);
});

test("legacy completion-flow benchmarks use scoped reads and preserve full-scan semantics", () => {
  const runs = [{ id: "first", workId: "work", state: "succeeded" }, { id: "next", workId: "work", state: "waiting" }];
  assert.deepEqual(readRunsByWork({ runsByWork(workId, excludeSucceeded) {
    assert.equal(workId, "work"); assert.equal(excludeSucceeded, true); return [runs[1]];
  }, all() { throw Error("work run lookup must not scan all runs"); } }, "work", true), [runs[1]]);
  assert.equal(readFirstRunByWork({ firstRunForWork(id) { assert.equal(id, "work"); return runs[0]; }, all() { throw Error("first run lookup must use work index"); } }, "work"), runs[0]);
  assert.deepEqual(readStepsByRun({ stepsByRunId(id) { assert.equal(id, "run"); return [{ runId: id }]; }, all() { throw Error("step lookup must use run index"); } }, "run"), [{ runId: "run" }]);
  assert.deepEqual(readExceptionsByEntityCode({ exceptionsByEntityCode(entityId, code) {
    assert.equal(entityId, "run"); assert.equal(code, "manual"); return [{ entityId, code }];
  }, all() { throw Error("exception lookup must use entity/code index"); } }, "run", "manual"), [{ entityId: "run", code: "manual" }]);
  assert.equal(readActiveException({ activeExceptionForScope(kind, entityId, code) {
    assert.deepEqual([kind, entityId, code], ["run", "run", "manual"]); return { state: "open" };
  }, all() { throw Error("active exception lookup must use scope index"); } }, "run", "run", "manual").state, "open");
  assert.equal(readCompletionForWorkPlan({ completionForWorkPlan(workId, planKey) {
    assert.deepEqual([workId, planKey], ["work", "plan"]); return { workId, planKey };
  }, all() { throw Error("completion lookup must use key index"); } }, "work", "plan").planKey, "plan");

  assert.deepEqual(readRunsByWork({ all(table) { assert.equal(table, "runs"); return runs; } }, "work", true), [runs[1]]);
  assert.equal(readFirstRunByWork({ all(table) { assert.equal(table, "runs"); return runs; } }, "work"), runs[0]);
  assert.deepEqual(readStepsByRun({ all(table) { assert.equal(table, "steps"); return [{ runId: "run" }, { runId: "other" }]; } }, "run"), [{ runId: "run" }]);
  assert.deepEqual(readExceptionsByEntityCode({ all(table) { assert.equal(table, "exceptions"); return [{ entityId: "run", code: "manual" }, { entityId: "other", code: "manual" }]; } }, "run", "manual"), [{ entityId: "run", code: "manual" }]);
  assert.equal(readActiveException({ all(table) { assert.equal(table, "exceptions"); return [{ kind: "run", entityId: "run", code: "manual", state: "resolved" }, { kind: "run", entityId: "run", code: "manual", state: "open" }]; } }, "run", "run", "manual").state, "open");
  assert.equal(readCompletionForWorkPlan({ all(table) { assert.equal(table, "completions"); return [{ workId: "other" }, { workId: "work", planKey: "plan" }]; } }, "work", "plan").planKey, "plan");
});
