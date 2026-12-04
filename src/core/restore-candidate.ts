import fs from "node:fs";
import path from "node:path";
import { setImmediate as yieldToCore } from "node:timers/promises";
import { publicationRunActive, publicationRunKey, publicationTaskKey } from "../shared/publication-tasks";
import { hash, Repository, type Row, type Table } from "./database";

type EvidenceGroup = "tmePrepare" | "tmePrepareOperations" | "productionFlow" | "planCenter" |
  "tmeObservations" | "tmeDrafts" | "inboxBatches" | "inboxReceipts" | "textCandidates";
export type RestoreCandidateEvidence = Record<EvidenceGroup, ReadonlyMap<string, string>> & {
  workflowLedger: ReadonlySet<string>;
};

const reviewRequired = "RESTORED_REQUIRES_REVIEW";
const pageSize = 128;

async function prepareRows(candidate: Repository, table: Table, signal: AbortSignal | undefined,
  prepare: (row: Row) => Row | undefined,
) {
  const first = candidate.db.prepare(`SELECT rowid, data FROM ${table} ORDER BY rowid LIMIT ${pageSize}`).safeIntegers();
  const next = candidate.db.prepare(`SELECT rowid, data FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ${pageSize}`).safeIntegers();
  type StoredRow = { rowid: bigint; data: string };
  let page = first.all() as StoredRow[];
  while (page.length) {
    signal?.throwIfAborted();
    const changes = page.map(({ data }) => prepare(JSON.parse(data) as Row)).filter(row => row !== undefined);
    if (changes.length) candidate.transaction(() => {
      for (const row of changes) candidate.save(table, row);
    });
    await yieldToCore();
    signal?.throwIfAborted();
    page = next.all(page.at(-1)!.rowid) as StoredRow[];
  }
}

function remember(map: Map<string, string>, row: Row) {
  map.set(row.id, hash(row));
  return undefined;
}

function scrubSetting(row: Row, now: () => Date): Row | undefined {
  let updated = row;
  if (row.kind === "tme-draft") {
    const draft = row.draft;
    const state = ["CHECKING", "FILLING", "UPLOADING", "SAVING"].includes(draft.state) ? "RECONCILE_REQUIRED" : draft.state;
    updated = { ...row, draft: { ...draft, identity: null, state, reason: "RESTORED_REQUIRES_ACCOUNT_REVIEW" } };
  }

  const { id, value } = updated;
  if (id.startsWith("tme-ai-prepare:grant:")) {
    return { ...updated, value: { ...value, suspended: true, suspensionReason: reviewRequired } };
  }
  if (id.startsWith("tme-ai-prepare:job:") && value.state !== "awaiting_terms_review") {
    const state = value.state === "reconcile_required" ? value.state : "blocked";
    return { ...updated, value: { ...value, revision: value.revision + 1, state, reason: reviewRequired } };
  }
  if (id.startsWith("production-flow:plan:")) {
    if (value.enabled === false && value.authorizationRevision === null) return undefined;
    return { ...updated, value: { ...value, enabled: false, authorizationRevision: null } };
  }
  if (id === "inbox-channel") return updated.enabled === false ? undefined : { ...updated, enabled: false };
  if (id.startsWith("plan-center:plan:") || id.startsWith(publicationTaskKey)) {
    if (value.enabled === false) return undefined;
    return { ...updated, value: { ...value, enabled: false } };
  }
  if (id.startsWith(publicationRunKey) && publicationRunActive(value.state)) {
    const at = now().toISOString();
    return { ...updated, value: { ...value, state: "stopped", detail: reviewRequired, updatedAt: at,
      logs: [...value.logs, { at, state: "stopped", detail: reviewRequired }] } };
  }
  if (id.startsWith("plan-center:run:") && !["completed", "stopped"].includes(value.state)) {
    return { ...updated, value: { ...value, stopRequested: true, state: "stopping", reason: reviewRequired } };
  }
  if (id.startsWith("plan-center:stage:") && value.state === "dispatching") {
    return { ...updated, value: { ...value, state: "unknown", reason: reviewRequired } };
  }
  if (id.startsWith("production-flow:run:") && value.state !== "completed") {
    return { ...updated, value: { ...value, state: "blocked", candidateApproved: false, publicationApproval: null, reasons: [reviewRequired] } };
  }
  return updated === row ? undefined : updated;
}

/** Prepares only the extracted database. Original evidence is hashed before sanitizing its records. */
export async function prepareRestoreCandidate(stagedDb: string, now: () => Date, mediaNames: ReadonlySet<string>,
  sourceRoot: string, signal?: AbortSignal,
): Promise<RestoreCandidateEvidence> {
  signal?.throwIfAborted();
  const filename = path.toNamespacedPath(stagedDb);
  const state = fs.lstatSync(filename, { throwIfNoEntry: false });
  if (!state?.isFile() || state.size === 0) throw Error("DATABASE_INTEGRITY");
  const candidate = new Repository(filename);
  const evidence = {
    tmePrepare: new Map<string, string>(),
    tmePrepareOperations: new Map<string, string>(),
    productionFlow: new Map<string, string>(),
    planCenter: new Map<string, string>(),
    tmeObservations: new Map<string, string>(),
    tmeDrafts: new Map<string, string>(),
    inboxBatches: new Map<string, string>(),
    inboxReceipts: new Map<string, string>(),
    textCandidates: new Map<string, string>(),
    workflowLedger: new Set<string>(),
  };
  try {
    // A legacy candidate can start a migration worker. Drain its connection
    // before preparing a standalone SQLite file for the final rename.
    await candidate.waitForDeferredIndexMigration();
    signal?.throwIfAborted();
    if (candidate.db.pragma("integrity_check", { simple: true }) !== "ok" ||
        (candidate.db.pragma("foreign_key_check") as unknown[]).length)
      throw Error("DATABASE_INTEGRITY");

    await prepareRows(candidate, "assets", signal, asset => {
      if (!/^[a-f0-9]{64}$/u.test(asset.sha256) || !/^[a-z0-9]+$/u.test(asset.ext)) throw Error("PATH_INVALID");
      const file = path.join(sourceRoot, "media", "sha256", asset.sha256.slice(0, 2), `${asset.sha256}.${asset.ext}`);
      const name = path.relative(sourceRoot, file).split(path.sep).join("/");
      if (!mediaNames.has(name)) throw Error("ASSET_NOT_IN_MANIFEST");
      return undefined;
    });

    candidate.db.pragma("secure_delete=ON");
    candidate.db.prepare("DELETE FROM approvals").run();
    for (const table of ["lyricJobs", "inspirationJobs"] as const) {
      await prepareRows(candidate, table, signal, job => {
        if (job.state === "ready" || job.state === "dispatching") {
          return { ...job, state: job.state === "ready" ? "stopped" : "unknown", reason: reviewRequired };
        }
      });
    }
    await prepareRows(candidate, "settings", signal, row => {
      if (/^tme-ai-prepare:(grant|job):/u.test(row.id)) remember(evidence.tmePrepare, row);
      if (/^production-flow:(run|occurrence|download):/u.test(row.id)) remember(evidence.productionFlow, row);
      if (/^plan-center:(run|item|stage|publish|album|occurrence):/u.test(row.id)) remember(evidence.planCenter, row);
      if (row.kind === "tme-official-observation") remember(evidence.tmeObservations, row);
      if (row.kind === "tme-draft") remember(evidence.tmeDrafts, row);
      return scrubSetting(row, now);
    });
    await prepareRows(candidate, "accounts", signal, account =>
      account.deleted ? undefined : { ...account, authStatus: "reauth_required", scopes: [] });
    await prepareRows(candidate, "plans", signal, plan => plan.enabled === false ? undefined : { ...plan, enabled: false });
    await prepareRows(candidate, "dailyPlans", signal, plan =>
      ({ ...plan, state: "draft", enabled: false, authorizationRevision: null }));
    await prepareRows(candidate, "operations", signal, operation => {
      if (operation.kind === "tme_ai_prepare") remember(evidence.tmePrepareOperations, operation);
      if (operation.state === "dispatching") return { ...operation, state: "unknown" };
    });
    await prepareRows(candidate, "creativeTurns", signal, turn => {
      if (["queued", "running"].includes(turn.state)) return { ...turn, state: "paused", reasons: [reviewRequired] };
    });
    await prepareRows(candidate, "units", signal, unit => {
      if (["COMMITTING", "SUBMISSION_UNKNOWN"].includes(unit.state)) return { ...unit, state: "SUBMISSION_UNKNOWN" };
      if (!["SUBMITTED", "CANCELLED", "DUPLICATE"].includes(unit.state)) {
        return { ...unit, previousState: unit.state, state: "PAUSED" };
      }
    });
    await prepareRows(candidate, "runs", signal, run => {
      if (run.state !== "succeeded") return { ...run, state: run.state === "unknown" ? "unknown" : "waiting_confirmation" };
    });
    for (const table of ["inboxBatches", "inboxReceipts", "textCandidates"] as const) {
      await prepareRows(candidate, table, signal, row => remember(evidence[table], row));
    }
    await prepareRows(candidate, "workflowLedger", signal, row => {
      evidence.workflowLedger.add(hash([row.eventKey, row]));
      return undefined;
    });

    signal?.throwIfAborted();
    if (candidate.db.pragma("journal_mode=DELETE", { simple: true }) !== "delete") throw Error("DATABASE_INTEGRITY");
    return evidence;
  } finally {
    candidate.close();
  }
}
