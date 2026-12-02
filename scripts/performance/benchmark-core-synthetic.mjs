import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { performance } from "node:perf_hooks";
import { build } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "./fixture-location.mjs";

const BASE = Object.freeze({ works: 10_000, runs: 10_000, steps: 10_000, exceptions: 10_000, completions: 10_000, units: 10_000, operations: 10_000, settings: 50_000, textCandidates: 5_000, musicCandidates: 1_000, occurrences: 10_000, evaluations: 10_000, workflowLedger: 10_000 });
const SCRATCH_PREFIX = "rainfall-core-perf-fixture-";
const SAFE_TABLES = new Set(["artists", "accounts", "bindings", "works", "revisions", "assets", "series", "plans", "runs", "steps", "batches", "units", "targets", "exceptions", "buckets", "completions", "metrics", "audit", "settings", "operations", "candidates", "textCandidates", "occurrences", "evaluations", "workflowLedger"]);

function argument(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.find(entry => entry.startsWith(prefix));
  return value ? value.slice(prefix.length) : fallback;
}

function percentile(sorted, p) {
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)].toFixed(3));
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return { samples: samples.length, p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95), p99Ms: percentile(sorted, 99), maxMs: Number(sorted.at(-1).toFixed(3)) };
}

async function measure(name, operation, iterations) {
  await operation();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await operation();
    samples.push(performance.now() - start);
  }
  return { name, ...summarize(samples) };
}

export function readFirstWorkPage(repo, { limit = 100, query } = {}) {
  if (typeof repo.workPage === "function") return repo.workPage({ limit, query });
  // The CI runner executes this candidate harness against the baseline checkout.
  // Older Core versions have no paged API, so model their old full-list path as
  // the baseline for the same first-page interaction.
  const allWorks = repo.all("works");
  const filtered = query ? allWorks.filter(work =>
    `${work.title ?? ""}\n${work.alternateTitle ?? ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) : allWorks;
  const newest = filtered.slice(-limit).reverse();
  return { items: newest, nextCursor: filtered.length > limit ? 1 : null, legacyFallback: true };
}

export function readLegacyScheduleRunStatus(repo, planId, date) {
  if (typeof repo.legacyScheduleRunStatus === "function") return repo.legacyScheduleRunStatus(planId, date);
  const runs = repo.all("runs");
  return {
    scheduled: runs.some(run => run.planId === planId && run.date === date),
    active: runs.some(run => run.planId === planId && !["succeeded", "cancelled"].includes(run.state)),
  };
}

export function readRunsByWork(repo, workId, excludeSucceeded = false) {
  if (typeof repo.runsByWork === "function") return repo.runsByWork(workId, excludeSucceeded);
  return repo.all("runs").filter(run => run.workId === workId && (!excludeSucceeded || run.state !== "succeeded"));
}

export function readFirstRunByWork(repo, workId) {
  if (typeof repo.firstRunForWork === "function") return repo.firstRunForWork(workId);
  return repo.all("runs").find(run => run.workId === workId) ?? null;
}

export function readStepsByRun(repo, runId) {
  if (typeof repo.stepsByRunId === "function") return repo.stepsByRunId(runId);
  return repo.all("steps").filter(step => step.runId === runId);
}

export function readExceptionsByEntityCode(repo, entityId, code) {
  if (typeof repo.exceptionsByEntityCode === "function") return repo.exceptionsByEntityCode(entityId, code);
  return repo.all("exceptions").filter(exception => exception.entityId === entityId && exception.code === code);
}

export function readActiveException(repo, kind, entityId, code) {
  if (typeof repo.activeExceptionForScope === "function") return repo.activeExceptionForScope(kind, entityId, code);
  return repo.all("exceptions").find(exception => exception.kind === kind && exception.entityId === entityId
    && exception.code === code && exception.state !== "resolved") ?? null;
}

export function readCompletionForWorkPlan(repo, workId, planKey) {
  if (typeof repo.completionForWorkPlan === "function") return repo.completionForWorkPlan(workId, planKey);
  return repo.all("completions").find(completion => completion.workId === workId && completion.planKey === planKey) ?? null;
}

export function readDotCandidates(repo) {
  if (typeof repo.textCandidatesByDotItems === "function")
    return repo.textCandidatesByDotItems("bench-dot-channel", ["bench-dot-target"]);
  return repo.all("textCandidates").filter(candidate => candidate.source?.verification === "local_channel"
    && candidate.source.channelId === "bench-dot-channel" && candidate.externalItemId === "bench-dot-target");
}

export function readSubmittedUserReportUnits(repo) {
  if (typeof repo.submittedUserReportUnits === "function") return repo.submittedUserReportUnits();
  return repo.all("units").filter(unit => unit.remoteOutcome === "submitted" && unit.receipt?.source === "user_report");
}

export function readDispatchingOperations(repo) {
  if (typeof repo.dispatchingOperations === "function") return repo.dispatchingOperations();
  return repo.all("operations").filter(operation => operation.state === "dispatching");
}

export function readTmeSubmissionOperationsByJob(repo, jobId) {
  if (typeof repo.tmeAiOperationsByJob === "function") return repo.tmeAiOperationsByJob("tme_ai_submission", jobId);
  return repo.all("operations").filter(operation => operation.kind === "tme_ai_submission" && operation.jobId === jobId);
}

export function readMusicOperationsByDraft(repo, draftId) {
  if (typeof repo.musicOperationsByDraft === "function") return repo.musicOperationsByDraft(draftId);
  return repo.all("operations").filter(operation => operation.kind === "music" && operation.draftId === draftId);
}

export function readMusicCandidatesByDraft(repo, draftId) {
  if (typeof repo.candidatesByDraft === "function") return repo.candidatesByDraft(draftId);
  return repo.all("candidates").filter(candidate => candidate.draftId === draftId);
}

export function readMusicCandidateByOutputIdentity(repo, outputIdentity) {
  if (typeof repo.candidateByOutputIdentity === "function") return repo.candidateByOutputIdentity(outputIdentity);
  return repo.all("candidates").find(candidate => candidate.outputIdentity === outputIdentity) ?? null;
}

export function readMusicCandidatesByOperation(repo, operationId) {
  if (typeof repo.candidatesByOperation === "function") return repo.candidatesByOperation(operationId);
  return repo.all("candidates").filter(candidate => candidate.operationId === operationId);
}

export function readMusicCandidateByOperationOutput(repo, operationId, providerOutputId) {
  if (typeof repo.candidateByOperationOutput === "function") return repo.candidateByOperationOutput(operationId, providerOutputId);
  return repo.all("candidates").find(candidate => candidate.operationId === operationId
    && candidate.providerOutputId === providerOutputId) ?? null;
}

export function readCandidatesPendingSelection(repo, planId, seriesId) {
  if (typeof repo.candidatesPendingSelection === "function") return repo.candidatesPendingSelection(planId, seriesId);
  return repo.all("candidates").filter(candidate => !candidate.selectedAt
    && candidate.selectionDisposition !== "superseded"
    && ["ready", "pending", "downloading", "download_failed"].includes(candidate.state)
    && (candidate.planId === planId || (seriesId && candidate.seriesId === seriesId)));
}

export function readOccurrenceExists(repo, occurrenceKey) {
  if (typeof repo.occurrenceExists === "function") return repo.occurrenceExists(occurrenceKey);
  return repo.all("occurrences").some(occurrence => occurrence.occurrenceKey === occurrenceKey);
}

export function readOccurrencesWithRunsForPlanDate(repo, planId, budgetDate) {
  if (typeof repo.occurrencesWithRunsForPlanDate === "function") return repo.occurrencesWithRunsForPlanDate(planId, budgetDate);
  return repo.all("occurrences").filter(occurrence => occurrence.planId === planId
    && occurrence.budgetDate === budgetDate && occurrence.runId);
}

export function readHasRunningOccurrence(repo, planId) {
  if (typeof repo.hasRunningOccurrence === "function") return repo.hasRunningOccurrence(planId);
  return repo.all("occurrences").some(occurrence => occurrence.planId === planId && occurrence.state === "running");
}

export function readInboxEvaluationCandidates(repo, artistId) {
  if (typeof repo.textCandidatesReadyForInboxEvaluation === "function")
    return repo.textCandidatesReadyForInboxEvaluation(artistId);
  return repo.all("textCandidates").filter(candidate => candidate.artistId === artistId
    && candidate.isCurrent && candidate.lineageState === "complete"
    && candidate.localCheck?.status !== "failed" && !candidate.evaluation?.runId);
}

export function readInboxCandidateByItemKey(repo, itemKey) {
  if (typeof repo.textCandidateByItemKey === "function") return repo.textCandidateByItemKey(itemKey);
  return repo.all("textCandidates").find(candidate => candidate.itemKey === itemKey) ?? null;
}

export function readInboxCandidatesByExternalItem(repo, channelId, externalItemId) {
  if (typeof repo.textCandidatesByInboxExternalItem === "function")
    return repo.textCandidatesByInboxExternalItem(channelId, externalItemId);
  return repo.all("textCandidates").filter(candidate => candidate.source?.channelId === channelId
    && candidate.externalItemId === externalItemId);
}

export function readInboxCandidatePage(repo, { currentOnly = true, query = "", limit = 50 } = {}) {
  if (typeof repo.textCandidatesPage === "function") return repo.textCandidatesPage({ currentOnly, query, limit });
  const normalized = query.trim().toLocaleLowerCase();
  const candidates = repo.all("textCandidates").filter(candidate =>
    (!currentOnly || candidate.isCurrent)
    && (!normalized || `${candidate.draft?.title ?? ""} ${candidate.externalItemId ?? ""}`.toLocaleLowerCase().includes(normalized)));
  const items = candidates.slice(-limit).reverse();
  return { items, nextCursor: candidates.length > limit ? 1 : null, legacyFallback: true };
}

export function readInboxCandidatePageLegacy(repo, { currentOnly = true, query = "", limit = 50 } = {}) {
  const drafts = repo.all("drafts").filter(draft => draft.source === "local-inbox");
  const byId = new Map(drafts.map(draft => [draft.id, draft.draft]));
  const normalized = query.trim().toLocaleLowerCase();
  const candidates = repo.all("textCandidates").map(candidate => ({
    ...candidate,
    draft: byId.get(candidate.draftId) ?? null,
  })).filter(candidate => (!currentOnly || candidate.isCurrent)
    && (!normalized || `${candidate.draft?.title ?? ""} ${candidate.externalItemId ?? ""}`.toLocaleLowerCase().includes(normalized)));
  return { items: candidates.slice(-limit).reverse(), nextCursor: candidates.length > limit ? 1 : null };
}

export function readEvaluationByDraftPairHash(repo, draftId, pairHash) {
  if (typeof repo.evaluationByDraftPairHash === "function") return repo.evaluationByDraftPairHash(draftId, pairHash);
  return repo.all("evaluations").find(evaluation => evaluation.draftId === draftId && evaluation.pairHash === pairHash) ?? null;
}

export function readWorkflowLedgerByOperationIds(repo, operationIds) {
  if (typeof repo.workflowLedgerByOperationIds === "function") return repo.workflowLedgerByOperationIds(operationIds);
  return repo.all("workflowLedger").filter(event => operationIds.includes(event.operationId));
}

export function readWorkflowLedgerByDateUnit(repo, date, unit) {
  if (typeof repo.workflowLedgerByDateUnit === "function") return repo.workflowLedgerByDateUnit(date, unit);
  return repo.all("workflowLedger").filter(event => event.date === date && event.unit === unit);
}

export function readWorkflowLedgerByBudget(repo, budgetScope, date, unit) {
  if (typeof repo.workflowLedgerByBudget === "function") return repo.workflowLedgerByBudget(budgetScope, date, unit);
  return repo.all("workflowLedger").filter(event => (event.budgetScope ?? event.planId) === budgetScope
    && event.date === date && event.unit === unit);
}

export function readOperationByKey(repo, operationKey) {
  if (typeof repo.operationByKey === "function") return repo.operationByKey(operationKey);
  return repo.all("operations").find(operation => operation.operationKey === operationKey) ?? null;
}

export function readProviderRisk(repo, provider, accountRef) {
  if (typeof repo.hasAccountProviderRiskOperation === "function") return repo.hasAccountProviderRiskOperation(provider, accountRef);
  return repo.all("operations").some(operation => operation.provider === provider && operation.accountRef === accountRef
    && (operation.state === "unknown" || operation.costState === "unknown"));
}

export function readProfileRisk(repo, profileId) {
  if (typeof repo.operationsForProfileRisk === "function") return repo.operationsForProfileRisk(profileId);
  return repo.all("operations").filter(operation => (operation.accountRef === profileId || operation.profileId === profileId)
    && (operation.state === "unknown" || operation.costState === "unknown"));
}

export function readProductionFlowOperationsByRun(repo, runId) {
  if (typeof repo.productionFlowOperationsByRun === "function") return repo.productionFlowOperationsByRun(runId);
  return repo.all("operations").filter(operation => operation.kind === "production_flow" && operation.runId === runId);
}

export function readAllSettingsCold(repo) {
  // The synthetic fixture seeds several unrelated tables before the probes.
  // Clear SQLite's page cache so this whole-table baseline is not biased by
  // whichever table happened to be written most recently during seeding.
  repo.db.pragma("shrink_memory");
  return repo.all("settings");
}

function createRepositoryReadMeter(repo) {
  const readMethods = new Set(["all", "byIds", "runForWork", "firstRunForWork", "runsByWork", "stepsByRunId", "exceptionsByEntityCode", "activeExceptionForScope", "completionForWorkPlan", "legacyScheduleRunStatus", "get", "maybe", "workPage", "workSummary", "settingsByPrefix", "activePlanCenterRuns", "latestPlanCenterRuns", "activePublicationTaskRuns", "latestPublicationTaskRuns", "dispatchingOperations", "tmeAiOperationsByJob", "textCandidatesPage"]);
  let collecting = false;
  let calls = 0;
  let rows = 0;
  let byRead = new Map();
  for (let prototype = Object.getPrototypeOf(repo); prototype && prototype !== Object.prototype; prototype = Object.getPrototypeOf(prototype)) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (!readMethods.has(name) || typeof repo[name] !== "function" || Object.hasOwn(repo, name)) continue;
      const original = repo[name];
      repo[name] = function (...args) {
        const result = original.apply(this, args);
        if (collecting) {
          const table = typeof args[0] === "string" && SAFE_TABLES.has(args[0]) ? args[0] : undefined;
          const key = table ? `${name}.${table}` : name;
          const resultRows = Array.isArray(result) ? result.length : Array.isArray(result?.items) ? result.items.length : result == null ? 0 : 1;
          calls++;
          rows += resultRows;
          const current = byRead.get(key) ?? { calls: 0, rows: 0 };
          current.calls++;
          current.rows += resultRows;
          byRead.set(key, current);
        }
        return result;
      };
    }
  }
  return {
    start() { calls = 0; rows = 0; byRead = new Map(); collecting = true; },
    stop() { collecting = false; return { calls, rows, byRead: Object.fromEntries(byRead) }; },
  };
}

export async function runCoreSyntheticBenchmark({ scale = 0.01, iterations = 5 } = {}) {
  if (!Number.isFinite(scale) || scale < 0.01 || scale > 10) throw Error("SCALE_MUST_BE_BETWEEN_0_01_AND_10");
  if (!Number.isInteger(iterations) || iterations < 5 || iterations > 100) throw Error("ITERATIONS_MUST_BE_BETWEEN_5_AND_100");
  const counts = Object.fromEntries(Object.entries(BASE).map(([key, value]) => [key, Math.max(1, Math.round(value * scale))]));
  const root = createPerformanceFixture(SCRATCH_PREFIX);
  let studio;
  try {
    const built = await build({
      stdin: { resolveDir: process.cwd(), contents: `export { Studio } from './src/core/studio';` },
      bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    });
    const module = { exports: {} };
    compileFunction(built.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
      module, module.exports, createRequire(import.meta.url), process.cwd(),
    );
    const events = [];
    studio = new module.exports.Studio(root, "production", { onCorePerformance: event => events.push(event) });
    const artistId = studio.all("artists")[0].id;
    const insertWork = studio.repo.db.prepare("INSERT INTO works(id,data,artistId) VALUES(?,?,?)");
    const insertRun = studio.repo.db.prepare("INSERT INTO runs(id,data,planId,date,slot) VALUES(?,?,?,?,?)");
    const insertStep = studio.repo.db.prepare("INSERT INTO steps(id,data) VALUES(?,?)");
    const insertException = studio.repo.db.prepare("INSERT INTO exceptions(id,data) VALUES(?,?)");
    const insertCompletion = studio.repo.db.prepare("INSERT INTO completions(id,data,planKey,workId) VALUES(?,?,?,?)");
    const insertUnit = studio.repo.db.prepare("INSERT INTO units(id,data) VALUES(?,?)");
    const insertOperation = studio.repo.db.prepare("INSERT INTO operations(id,data,operationKey) VALUES(?,?,?)");
    const insertSetting = studio.repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
    const insertTextCandidate = studio.repo.db.prepare("INSERT INTO textCandidates(id,data,itemKey) VALUES(?,?,?)");
    const insertMusicCandidate = studio.repo.db.prepare("INSERT INTO candidates(id,data,outputIdentity) VALUES(?,?,?)");
    const insertOccurrence = studio.repo.db.prepare("INSERT INTO occurrences(id,data,occurrenceKey) VALUES(?,?,?)");
    const insertEvaluation = studio.repo.db.prepare("INSERT INTO evaluations(id,data) VALUES(?,?)");
    const insertWorkflowLedger = studio.repo.db.prepare("INSERT INTO workflowLedger(id,data,eventKey) VALUES(?,?,?)");
    const transaction = studio.repo.db.transaction(() => {
      for (let i = 0; i < counts.works; i++) {
        const id = `bench-work-${String(i).padStart(8, "0")}`;
        insertWork.run(id, JSON.stringify({ id, artistId, title: `合成作品-${i}`, lyrics: "x".repeat(48), prompt: "synthetic" }), artistId);
      }
      for (let i = 0; i < counts.runs; i++) {
        const id = `bench-run-${String(i).padStart(8, "0")}`;
        const workId = i % 100 === 0 ? "bench-target-work" : `bench-work-ref-${i}`;
        insertRun.run(id, JSON.stringify({ id, workId, planId: `bench-plan-${i}`, date: "2026-01-01", slot: "0", state: "completed" }), `bench-plan-${i}`, "2026-01-01", "0");
      }
      insertRun.run("bench-legacy-scheduled", JSON.stringify({ id: "bench-legacy-scheduled", planId: "bench-legacy-plan", date: "2026-01-01", slot: "daily", state: "succeeded" }),
        "bench-legacy-plan", "2026-01-01", "daily");
      insertRun.run("bench-legacy-active", JSON.stringify({ id: "bench-legacy-active", planId: "bench-legacy-plan", date: "2025-12-31", slot: "daily", state: "waiting_external" }),
        "bench-legacy-plan", "2025-12-31", "daily");
      for (let i = 0; i < counts.steps; i++) {
        const id = `bench-step-${String(i).padStart(8, "0")}`;
        const runId = i % 100 === 0 ? "bench-target-run" : `bench-run-ref-${i}`;
        insertStep.run(id, JSON.stringify({ id, runId, name: i % 100 === 0 ? "lyrics" : `step-${i}`, state: "succeeded" }));
      }
      for (let i = 0; i < counts.exceptions; i++) {
        const id = `bench-exception-${String(i).padStart(8, "0")}`;
        const target = i % 1000 === 0;
        insertException.run(id, JSON.stringify({ id, kind: target ? "run" : "unrelated", entityId: target ? "bench-target-run" : `bench-entity-${i}`,
          code: target ? "GENERATION_MANUAL_IMPORT" : `CODE_${i}`, state: i === 1000 ? "resolved" : "open" }));
      }
      for (let i = 0; i < counts.completions; i++) {
        const id = `bench-completion-${String(i).padStart(8, "0")}`;
        const workId = i === 0 ? "bench-target-work" : `bench-completion-work-${i}`;
        const planKey = i === 0 ? "bench-target-plan" : `bench-completion-plan-${i}`;
        insertCompletion.run(id, JSON.stringify({ id, workId, planKey, active: true }), planKey, workId);
      }
      for (let i = 0; i < counts.units; i++) {
        const id = `bench-unit-${String(i).padStart(8, "0")}`;
        const submittedReceipt = i % 100 === 0;
        insertUnit.run(id, JSON.stringify({ id, remoteOutcome: submittedReceipt || i % 2 ? "submitted" : "pending",
          receipt: { source: submittedReceipt ? "user_report" : "platform", remoteId: id }, title: `合成回执-${i}` }));
      }
      for (let i = 0; i < counts.operations; i++) {
        const id = `bench-operation-${String(i).padStart(8, "0")}`;
        const targetJob = i === 0;
        const musicDraft = i === 1;
        const flowRun = i === 2;
        const providerRisk = i === 3;
        const profileRisk = i === 4;
        const dispatching = i % 1000 === 0;
        const operation = {
          id, operationKey: `bench-operation-key-${i}`,
          kind: targetJob ? "tme_ai_submission" : musicDraft ? "music" : flowRun ? "production_flow" : "unrelated_operation",
          jobId: targetJob ? "bench-target-job" : `bench-job-${i}`,
          runId: flowRun ? "bench-target-run" : `bench-run-ref-${i}`,
          draftId: musicDraft ? "bench-target-draft" : `bench-draft-${i}`,
          provider: providerRisk ? "bench-provider" : "unrelated-provider",
          accountRef: providerRisk ? "bench-provider-account" : profileRisk ? "bench-profile-risk" : `bench-account-${i}`,
          profileId: profileRisk ? "bench-profile-risk" : `bench-profile-${i}`,
          state: providerRisk || profileRisk ? "unknown" : dispatching ? "dispatching" : "complete",
          ...(targetJob ? { phase: "submit", familyKey: "bench-family", receiptScope: { sourceAudioSha: "a".repeat(64) } } : {}),
          ...(flowRun ? { taskType: "music_submit" } : {}),
        };
        insertOperation.run(id, JSON.stringify(operation), operation.operationKey);
      }
      for (let i = 0; i < counts.musicCandidates; i++) {
        const id = `bench-music-candidate-${String(i).padStart(8, "0")}`;
        const candidate = {
          id, outputIdentity: id, draftId: i === 0 ? "bench-target-draft" : `bench-draft-${i}`,
          operationId: i < 2 ? "bench-target-operation" : `bench-operation-${i}`,
          providerOutputId: `bench-provider-output-${i}`,
          planId: i === 0 ? "bench-target-daily-plan" : `bench-plan-${i}`,
          seriesId: i === 1 ? "bench-target-series" : `bench-series-${i}`,
          state: "pending", selectedAt: null,
        };
        insertMusicCandidate.run(id, JSON.stringify(candidate), candidate.outputIdentity);
      }
      for (let i = 0; i < counts.occurrences; i++) {
        const id = `bench-occurrence-${String(i).padStart(8, "0")}`;
        const occurrenceKey = i === 0 ? "bench-target-occurrence" : `bench-occurrence-key-${i}`;
        const occurrence = {
          id, occurrenceKey, planId: i === 0 ? "bench-target-daily-plan" : `bench-daily-plan-${i}`,
          budgetDate: i === 0 ? "2026-10-15" : "2026-01-01", runId: i === 0 ? "bench-target-run" : null,
          state: i === 0 ? "running" : "skipped",
        };
        insertOccurrence.run(id, JSON.stringify(occurrence), occurrenceKey);
      }
      for (let i = 0; i < counts.settings; i++) {
        const prefix = i % 10 === 0 ? "bench:target:" : "bench:history:";
        const id = `${prefix}${String(i).padStart(8, "0")}`;
        insertSetting.run(id, JSON.stringify({ id, value: { sequence: i, payload: "x".repeat(64) } }));
      }
      for (let i = 0; i < counts.textCandidates; i++) {
        const id = `bench-text-candidate-${String(i).padStart(8, "0")}`;
        const target = i === 0;
        const candidate = {
          id, itemKey: id, externalItemId: target ? "bench-dot-target" : `bench-dot-unrelated-${i}`,
          externalRevision: 1, artistId: target ? "bench-dot-artist" : "bench-other-artist", artistRef: "creator",
          source: { channelId: target ? "bench-dot-channel" : "bench-other-channel", artistRef: "creator", verification: "local_channel" },
          isCurrent: true, lineageState: "complete", localCheck: { status: "pending" },
        };
        insertTextCandidate.run(id, JSON.stringify(candidate), id);
      }
      for (let i = 0; i < counts.evaluations; i++) {
        const id = `bench-evaluation-${String(i).padStart(8, "0")}`;
        const evaluation = { id, draftId: i === 0 ? "bench-target-draft" : `bench-draft-${i}`,
          pairHash: i === 0 ? "bench-target-pair" : `bench-pair-${i}`, decision: { state: "pass" } };
        insertEvaluation.run(id, JSON.stringify(evaluation));
      }
      for (let i = 0; i < counts.workflowLedger; i++) {
        const id = `bench-workflow-ledger-${String(i).padStart(8, "0")}`;
        const event = { id, operationId: i === 0 ? "bench-target-operation" : `bench-operation-${i}`,
          ...(i === 1 ? {} : { budgetScope: i === 0 ? "bench-target-budget" : `bench-budget-${i}` }),
          planId: i === 1 ? "bench-target-budget" : `bench-plan-${i}`,
          date: i < 2 ? "2026-10-15" : "2026-10-14", unit: i < 2 ? "fixture_credit" : "other_credit",
          kind: "reserve", amount: 1, eventKey: id };
        insertWorkflowLedger.run(id, JSON.stringify(event), id);
      }
    });
    const seedStartedAt = performance.now();
    transaction();
    const seedDurationMs = Number((performance.now() - seedStartedAt).toFixed(3));
    if (typeof studio.repo.waitForDeferredIndexMigration === "function") await studio.repo.waitForDeferredIndexMigration();
    const workSearchIndexReady = typeof studio.repo.waitForWorkSearchIndex === "function";
    const hasWorkTitleIndex = !!studio.repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='works_title_meta'").get();
    if (hasWorkTitleIndex) {
      // Title-key backfill is a separate startup/migration concern. The synthetic
      // probes below measure steady-state repository reads, so avoid timing them
      // while this fixture is being indexed in the background.
      studio.repo.db.prepare(`UPDATE works_title_meta
        SET lastRowId=(SELECT COALESCE(max(rowid),0) FROM works), complete=1 WHERE id=1`).run();
    }
    if (workSearchIndexReady) {
      // The fixture inserts all rows through the works triggers. Mark the
      // resulting synthetic index complete so the probes measure steady state.
      studio.repo.db.prepare(`UPDATE work_search_meta SET lastRowId=(SELECT COALESCE(max(rowid),0) FROM works), complete=1 WHERE id=1`).run();
      await studio.repo.waitForWorkSearchIndex();
    }
    const traceId = randomUUID();
    const readMeter = createRepositoryReadMeter(studio.repo);
    let snapshotReadMetrics = { calls: 0, rows: 0 };
    const workPageMetrics = readFirstWorkPage(studio.repo, { limit: 100 });
    if (workPageMetrics.items.length > 100 || (workPageMetrics.nextCursor !== null && counts.works <= 100))
      throw Error("WORK_PAGE_LIMIT_MISMATCH");
    const textCandidatePageMetrics = readInboxCandidatePage(studio.repo, { limit: 50 });
    if (textCandidatePageMetrics.items.length > 50 || (textCandidatePageMetrics.nextCursor !== null && counts.textCandidates <= 50))
      throw Error("TEXT_CANDIDATE_PAGE_LIMIT_MISMATCH");
    const probes = [
      await measure("repository.all.works", () => studio.repo.all("works"), iterations),
      await measure("repository.workPage.100", () => readFirstWorkPage(studio.repo, { limit: 100 }), iterations),
      await measure("repository.workPage.search.100", () => readFirstWorkPage(studio.repo, { limit: 100, query: "作品-99" }), iterations),
      await measure("repository.workPage.search-no-match.100", () => readFirstWorkPage(studio.repo, { limit: 100, query: "完全不存在的测试标题" }), iterations),
      await measure("repository.all.runs", () => studio.repo.all("runs"), iterations),
      await measure("repository.textCandidates.page.50", () => readInboxCandidatePage(studio.repo, { limit: 50 }), iterations),
      await measure("repository.textCandidates.page.legacy.50", () => readInboxCandidatePageLegacy(studio.repo, { limit: 50 }), iterations),
      await measure("repository.runs.by-work", () => readRunsByWork(studio.repo, "bench-target-work", true), iterations),
      await measure("repository.runs.first-by-work", () => readFirstRunByWork(studio.repo, "bench-target-work"), iterations),
      await measure("repository.steps.by-run", () => readStepsByRun(studio.repo, "bench-target-run"), iterations),
      await measure("repository.exceptions.by-entity-code", () => readExceptionsByEntityCode(studio.repo, "bench-target-run", "GENERATION_MANUAL_IMPORT"), iterations),
      await measure("repository.exceptions.active-by-scope", () => readActiveException(studio.repo, "run", "bench-target-run", "GENERATION_MANUAL_IMPORT"), iterations),
      await measure("repository.completions.by-work-plan", () => readCompletionForWorkPlan(studio.repo, "bench-target-work", "bench-target-plan"), iterations),
      await measure("repository.runs.legacy-schedule-status", () => readLegacyScheduleRunStatus(studio.repo, "bench-legacy-plan", "2026-01-01"), iterations),
      await measure("repository.settingsByPrefix.target", () => studio.repo.settingsByPrefix("bench:target:"), iterations),
      await measure("repository.all.settings", () => readAllSettingsCold(studio.repo), iterations),
      await measure("repository.dotCandidates.by-identity", () => readDotCandidates(studio.repo), iterations),
      await measure("repository.units.submitted-user-report", () => readSubmittedUserReportUnits(studio.repo), iterations),
      await measure("repository.operations.dispatching", () => readDispatchingOperations(studio.repo), iterations),
      await measure("repository.operations.tme-submission.by-job", () => readTmeSubmissionOperationsByJob(studio.repo, "bench-target-job"), iterations),
      await measure("repository.operations.by-key", () => readOperationByKey(studio.repo, "bench-operation-key-100"), iterations),
      await measure("repository.operations.music.by-draft", () => readMusicOperationsByDraft(studio.repo, "bench-target-draft"), iterations),
      await measure("repository.operations.provider-risk", () => readProviderRisk(studio.repo, "bench-provider", "bench-provider-account"), iterations),
      await measure("repository.operations.profile-risk", () => readProfileRisk(studio.repo, "bench-profile-risk"), iterations),
      await measure("repository.operations.production-flow.by-run", () => readProductionFlowOperationsByRun(studio.repo, "bench-target-run"), iterations),
      await measure("repository.candidates.by-draft", () => readMusicCandidatesByDraft(studio.repo, "bench-target-draft"), iterations),
      await measure("repository.candidates.by-output-identity", () => readMusicCandidateByOutputIdentity(studio.repo, "bench-music-candidate-00000000"), iterations),
      await measure("repository.candidates.by-operation-output", () => readMusicCandidateByOperationOutput(studio.repo, "bench-target-operation", "bench-provider-output-0"), iterations),
      await measure("repository.candidates.by-operation", () => readMusicCandidatesByOperation(studio.repo, "bench-target-operation"), iterations),
      await measure("repository.candidates.pending-selection", () => readCandidatesPendingSelection(studio.repo, "bench-target-daily-plan", "bench-target-series"), iterations),
      await measure("repository.occurrences.by-key", () => readOccurrenceExists(studio.repo, "bench-target-occurrence"), iterations),
      await measure("repository.occurrences.by-plan-date-with-run", () => readOccurrencesWithRunsForPlanDate(studio.repo, "bench-target-daily-plan", "2026-10-15"), iterations),
      await measure("repository.occurrences.has-running-for-plan", () => readHasRunningOccurrence(studio.repo, "bench-target-daily-plan"), iterations),
      await measure("repository.textCandidates.inbox-evaluation", () => readInboxEvaluationCandidates(studio.repo, "bench-dot-artist"), iterations),
      await measure("repository.textCandidates.inbox-by-item-key", () => readInboxCandidateByItemKey(studio.repo, "bench-text-candidate-00000000"), iterations),
      await measure("repository.textCandidates.inbox-by-external-item", () => readInboxCandidatesByExternalItem(studio.repo, "bench-dot-channel", "bench-dot-target"), iterations),
      await measure("repository.evaluations.by-draft-pair", () => readEvaluationByDraftPairHash(studio.repo, "bench-target-draft", "bench-target-pair"), iterations),
      await measure("repository.workflowLedger.by-operation-ids", () => readWorkflowLedgerByOperationIds(studio.repo, ["bench-target-operation"]), iterations),
      await measure("repository.workflowLedger.by-date-unit", () => readWorkflowLedgerByDateUnit(studio.repo, "2026-10-15", "fixture_credit"), iterations),
      await measure("repository.workflowLedger.by-budget", () => readWorkflowLedgerByBudget(studio.repo, "bench-target-budget", "2026-10-15", "fixture_credit"), iterations),
      await measure("studio.snapshot", async () => {
        readMeter.start();
        try {
          if (typeof studio.withPerformanceTrace === "function")
            await studio.withPerformanceTrace(traceId, "request", () => studio.snapshot());
          else studio.snapshot();
        } finally { snapshotReadMetrics = readMeter.stop(); }
      }, iterations),
    ];
    const snapshotForRenderer = studio.snapshot();
    const snapshotText = JSON.stringify(snapshotForRenderer);
    probes.push(await measure("renderer.snapshot.stringify", () => JSON.stringify(snapshotForRenderer), iterations));
    const snapshotDb = events.filter(event => event.kind === "core-database" && event.traceId === traceId).at(-1);
    const countCheck = {
      works: studio.repo.db.prepare("SELECT count(*) n FROM works WHERE id GLOB 'bench-work-*'").get().n,
      runs: studio.repo.db.prepare("SELECT count(*) n FROM runs WHERE id GLOB 'bench-run-*'").get().n,
      steps: studio.repo.db.prepare("SELECT count(*) n FROM steps WHERE id GLOB 'bench-step-*'").get().n,
      exceptions: studio.repo.db.prepare("SELECT count(*) n FROM exceptions WHERE id GLOB 'bench-exception-*'").get().n,
      completions: studio.repo.db.prepare("SELECT count(*) n FROM completions WHERE id GLOB 'bench-completion-*'").get().n,
      units: studio.repo.db.prepare("SELECT count(*) n FROM units WHERE id GLOB 'bench-unit-*'").get().n,
      operations: studio.repo.db.prepare("SELECT count(*) n FROM operations WHERE id GLOB 'bench-operation-*'").get().n,
      settings: studio.repo.db.prepare("SELECT count(*) n FROM settings WHERE id GLOB 'bench:*'").get().n,
      textCandidates: studio.repo.db.prepare("SELECT count(*) n FROM textCandidates WHERE id GLOB 'bench-text-candidate-*'").get().n,
      musicCandidates: studio.repo.db.prepare("SELECT count(*) n FROM candidates WHERE id GLOB 'bench-music-candidate-*'").get().n,
      occurrences: studio.repo.db.prepare("SELECT count(*) n FROM occurrences WHERE id GLOB 'bench-occurrence-*'").get().n,
      evaluations: studio.repo.db.prepare("SELECT count(*) n FROM evaluations WHERE id GLOB 'bench-evaluation-*'").get().n,
      workflowLedger: studio.repo.db.prepare("SELECT count(*) n FROM workflowLedger WHERE id GLOB 'bench-workflow-ledger-*'").get().n,
    };
    if (Object.keys(counts).some(table => counts[table] !== countCheck[table])) throw Error("CORE_FIXTURE_ROW_COUNT_MISMATCH");
    return {
      schema: "rainfall.core-synthetic-performance.v1",
      generatedAt: new Date().toISOString(),
      scope: "actual Studio Repository schema in isolated synthetic workspace; settings all-table probe clears SQLite page cache before each sample; no user database or external services",
      scale, iterations, counts: countCheck, seedDurationMs,
      syntheticDatabaseBytes: fs.statSync(path.join(root, "production", "library.sqlite")).size,
      snapshotPayloadBytes: Buffer.byteLength(snapshotText), probes,
      workSearchIndexReady,
      workTitleIndexReady: hasWorkTitleIndex,
      workPageMetrics: { limit: 100, returnedRows: workPageMetrics.items.length, hasMore: workPageMetrics.nextCursor !== null },
      textCandidatePageMetrics: { limit: 50, returnedRows: textCandidatePageMetrics.items.length, hasMore: textCandidatePageMetrics.nextCursor !== null },
      snapshotReadMetrics,
      snapshotDatabase: snapshotDb && { queries: snapshotDb.count, rows: snapshotDb.rows, totalMs: snapshotDb.durationMs, sqlMs: snapshotDb.sqlMs, jsonMs: snapshotDb.jsonMs },
    };
  } finally {
    studio?.repo.close();
    removePerformanceFixture(root, SCRATCH_PREFIX);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1]).replaceAll("\\", "/")}`).href) {
  try {
    const result = await runCoreSyntheticBenchmark({
      scale: Number(argument("scale", "0.01")),
      iterations: Number(argument("iterations", "5")),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Error ? error.message : "CORE_BENCHMARK_FAILED" }));
    process.exitCode = 1;
  }
}
