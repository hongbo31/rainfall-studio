import { setImmediate as yieldToCore } from "node:timers/promises";
import { hash, type Repository, type Row, type Table } from "./database";
import type { RestoreCandidateEvidence } from "./restore-candidate";

const pageSize = 128;

async function readRows(repo: Repository, table: Table, checkWorkspace: () => void, visit: (row: Row) => void) {
  checkWorkspace();
  const first = repo.db.prepare(`SELECT rowid, data FROM ${table} ORDER BY rowid LIMIT ${pageSize}`).safeIntegers();
  const next = repo.db.prepare(`SELECT rowid, data FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ${pageSize}`).safeIntegers();
  type StoredRow = { rowid: bigint; data: string };
  let rows = first.all() as StoredRow[];
  while (rows.length) {
    for (const { data } of rows) visit(JSON.parse(data));
    await yieldToCore();
    checkWorkspace();
    rows = next.all(rows.at(-1)!.rowid) as StoredRow[];
  }
}

function assertOperations(repo: Repository) {
  const pending = repo.db.prepare(`SELECT 1 FROM operations
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN ('dispatching','unknown')
      OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown'
    LIMIT 1`).get();
  if (pending) throw Error("RESTORE_RECONCILIATION_REQUIRED");
}

async function readLedger(repo: Repository, checkWorkspace: () => void, ledger?: ReadonlySet<string>) {
  let reserved = 0;
  let saved = true;
  await readRows(repo, "workflowLedger", checkWorkspace, entry => {
    if (entry.kind === "reserve") reserved += entry.amount;
    if (entry.kind === "settle" || entry.kind === "release") reserved -= entry.amount;
    if (ledger && !ledger.has(hash([entry.eventKey, entry]))) saved = false;
  });
  if (reserved > 0) throw Error("RESTORE_RECONCILIATION_REQUIRED");
  return saved;
}

export async function assertRestoreSafe(repo: Repository, checkWorkspace: () => void) {
  await readLedger(repo, checkWorkspace);
  assertOperations(repo);
}

export async function assertRestoreEvidence(repo: Repository, candidate: RestoreCandidateEvidence, checkWorkspace: () => void) {
  const savedLedger = await readLedger(repo, checkWorkspace, candidate.workflowLedger);
  assertOperations(repo);

  const changed = new Set<string>();
  const match = (rows: ReadonlyMap<string, string>, row: Row, reason: string) => {
    if (rows.get(row.id) !== hash(row)) changed.add(reason);
  };
  await readRows(repo, "settings", checkWorkspace, row => {
    if (/^tme-ai-prepare:(grant|job):/u.test(row.id)) match(candidate.tmePrepare, row, "TME_AI_PREPARE");
    if (/^production-flow:(run|occurrence|download):/u.test(row.id)) match(candidate.productionFlow, row, "PRODUCTION_FLOW");
    if (/^plan-center:(run|item|stage|publish|album|occurrence):/u.test(row.id)) match(candidate.planCenter, row, "PLAN_CENTER");
    if (row.kind === "tme-official-observation") match(candidate.tmeObservations, row, "TME_OBSERVATION");
    if (row.kind === "tme-draft") {
      const draft = row.draft;
      if (draft.pendingAction || draft.remote || Object.keys(draft.uploads || {}).length || draft.identity)
        match(candidate.tmeDrafts, row, "TME");
    }
  });
  await readRows(repo, "operations", checkWorkspace, row => {
    if (row.kind === "tme_ai_prepare") match(candidate.tmePrepareOperations, row, "TME_AI_PREPARE");
  });
  for (const group of ["TME_AI_PREPARE", "PRODUCTION_FLOW", "PLAN_CENTER", "TME_OBSERVATION", "TME"]) {
    if (changed.has(group)) throw Error(`RESTORE_POST_SNAPSHOT_${group}`);
  }
  for (const table of ["inboxBatches", "inboxReceipts", "textCandidates"] as const) {
    await readRows(repo, table, checkWorkspace, row => match(candidate[table], row, "INBOX"));
    if (changed.has("INBOX")) throw Error("RESTORE_POST_SNAPSHOT_INBOX");
  }
  if (!savedLedger) throw Error("RESTORE_POST_SNAPSHOT_ACTIVITY");
}
