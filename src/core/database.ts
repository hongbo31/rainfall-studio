import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { defaultFanqieAccountId } from "../shared/platform-accounts";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import type { LyricJobHistoryCursor } from "../shared/lyric-writing";
import type { InboxReceipt } from "../shared/inbox";
import type { PlatformTarget } from "../shared/platform-config";
import type { PublicationTaskHistoryEntry, PublicationTaskRunLog } from "../shared/publication-tasks";
import type { PlanCenterRun } from "../shared/plan-center";
import { artistProfileSchema, secondSingerSchema } from "../shared/local-artist";
export type Row = Record<string, any>;
export type TaskPlanRunSummary = Pick<PlanCenterRun, "id" | "state" | "source" | "reason" | "updatedAt"> & {
  stopRequested: 0 | 1;
  localPublication: "publish:fanqie" | "publish:migu" | null;
  miguDetail: string | null;
};
const LARGE_INDEX_ASYNC_THRESHOLD = 2_000;
const fanqiePollPredicate = `CASE WHEN json_valid(data) THEN (
  json_extract(data, '$.value.state')='ready'
  OR (json_extract(data, '$.value.state')='uploaded'
    AND (json_extract(data, '$.value.authorization')='awaiting_signature'
      OR (json_extract(data, '$.value.publicationRunId') IS NOT NULL
        AND json_extract(data, '$.value.record.stage')='contract_pending')))
) END`;
const localPublicationGraphSql = (data: string, field: string) => `
    json_array_length(${data}, '$.value.${field}.nodes')=1
    AND json_extract(${data}, '$.value.${field}.nodes[0]') IN ('publish:fanqie', 'publish:migu')
    AND json_array_length(${data}, '$.value.${field}.edges')=0`;
// Match isPublicationPlan, including definitions saved before origin and source were stored.
const publicationPickerEligible = (data: string) => `CASE WHEN json_valid(${data}) THEN (
  COALESCE(json_extract(${data}, '$.value.origin'), '')<>'manual'
  AND COALESCE(json_extract(${data}, '$.value.material.source'), '')<>'creation'
  AND (json_extract(${data}, '$.value.outputs.music')=1 OR (${localPublicationGraphSql(data, "workflow.graph")}))
) END`;
const settingValueField = (data: string, field: string) =>
  `CASE WHEN json_valid(${data}) THEN json_extract(${data}, '$.value.${field}') END`;
const lyricVersionWorkId = "CASE WHEN json_valid(data) THEN json_extract(data, '$.version.workId') END";
const lyricVersionPredicate = `id GLOB 'lyrics-version:*'
  AND CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='lyrics-version'`;
const activePublicationTaskStates = "('running','waiting','action_required')";
const productionFlowRunnableRunPredicate = `id GLOB 'production-flow:run:*'
  AND ${settingValueField("data", "state")} IN ('ready','waiting')`;
// This is only a prefilter for ProductionFlowService's existing JS checks. SQLite
// must retain every JSON value that JavaScript considers truthy, including old
// nonboolean enabled values, before strict revision/ownership checks run in JS.
const productionFlowEnabledPlanPredicate = `id GLOB 'production-flow:plan:*'
  AND CASE WHEN json_valid(data) THEN (
    json_type(data, '$.value.enabled') IN ('true','array','object')
    OR (json_type(data, '$.value.enabled') IN ('integer','real')
      AND json_extract(data, '$.value.enabled')<>0)
    OR (json_type(data, '$.value.enabled')='text'
      AND json_extract(data, '$.value.enabled')<>'')
  ) END`;
// Trigger input IDs and local dates are strings. The JSON type guard keeps an
// old numeric field from matching a string input through SQL coercion, matching
// the service's original strict (===) comparisons.
const productionFlowRunTextField = (field: "requestId" | "planId" | "budgetDate") =>
  `CASE WHEN json_valid(data) AND json_type(data, '$.value.${field}')='text'
    THEN json_extract(data, '$.value.${field}') END`;
const activePublicationTaskRowsSql = `FROM settings INDEXED BY settings_active_publication_task_run_task_idx
  WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "state")} IN ${activePublicationTaskStates}`;
const liveTaskPlanRowsSql = `SELECT id FROM settings INDEXED BY settings_active_plan_run_plan_idx
  WHERE id GLOB 'plan-center:run:*'
    AND ${settingValueField("data", "state")} IN ('running','waiting','blocked','stopping')
    AND ${settingValueField("data", "state")}<>'blocked'
    AND (COALESCE(${settingValueField("data", "stopRequested")}, 0)=0
      OR (${localPublicationGraphSql("data", "snapshot.workflow.graph")}))`;
const publicationTaskDefinitionsSql = `FROM settings AS task INDEXED BY settings_publication_task_definition_active_idx
  WHERE task.id GLOB 'publication-task:definition:*'
    AND COALESCE(${settingValueField("task.data", "deleted")}, 0)=0`;
const enabledPublicationTaskPredicate = `id GLOB 'publication-task:definition:*'
  AND ${settingValueField("data", "enabled")}=1
  AND COALESCE(${settingValueField("data", "deleted")}, 0)=0`;
const scheduledPublicationTaskPredicate = `${settingValueField("data", "execution.kind")}='scheduled'`;
function publicationTaskSearch(query: string) {
  const normalized = query.trim();
  if (!normalized) return { predicate: "", params: {} };
  const pattern = `%${normalized.replace(/[\\%_]/gu, value => "\\" + value)}%`;
  return {
    predicate: `AND (
      lower(COALESCE(json_extract(task.data, '$.value.title'), '')) LIKE @pattern ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM json_each(task.data, '$.value.steps[0].planIds') AS linked
        JOIN settings AS plan ON plan.id='plan-center:plan:' || linked.value
        WHERE lower(COALESCE(json_extract(plan.data, '$.value.title'), '')) LIKE @pattern ESCAPE '\\'
      )
    )`,
    params: { pattern },
  };
}
// Use the same newest-live-then-newest rule for list, filter and progress.
function publicationTaskDashboardSelection(requestedSql: string) {
  return `WITH requested(task_rowid, task_id, enabled) AS MATERIALIZED (${requestedSql}),
    live_children(id) AS MATERIALIZED (${liveTaskPlanRowsSql}),
    direct AS MATERIALIZED (
      SELECT requested.*, CASE WHEN EXISTS (SELECT 1 ${activePublicationTaskRowsSql}) THEN (
        SELECT rowid ${activePublicationTaskRowsSql}
          AND ${settingValueField("data", "taskId")}=requested.task_id
        ORDER BY ${settingValueField("data", "startedAt")} DESC, rowid DESC LIMIT 1
      ) END AS active_rowid FROM requested
    ),
    active AS MATERIALIZED (
      SELECT task_rowid, task_id, enabled,
        CASE WHEN EXISTS (SELECT 1 FROM live_children) THEN (
          SELECT parent.rowid FROM settings AS parent INDEXED BY settings_latest_publication_task_run_idx
          WHERE parent.id GLOB 'publication-task:run:*'
            AND ${settingValueField("parent.data", "taskId")}=direct.task_id
            AND (parent.rowid=direct.active_rowid OR EXISTS (
              SELECT 1 FROM json_each(${settingValueField("parent.data", "linked")}) AS link
              WHERE CASE WHEN link.type='object' THEN 'plan-center:run:' || json_extract(link.value, '$.id') END
                IN (SELECT id FROM live_children)
            ))
          ORDER BY ${settingValueField("parent.data", "startedAt")} DESC, parent.rowid DESC LIMIT 1
        ) ELSE active_rowid END AS active_rowid
      FROM direct
    ),
    selected AS MATERIALIZED (
      SELECT active.*, COALESCE(active.active_rowid, (
        SELECT rowid FROM settings INDEXED BY settings_latest_publication_task_run_idx
        WHERE id GLOB 'publication-task:run:*'
          AND ${settingValueField("data", "taskId")}=active.task_id
        ORDER BY ${settingValueField("data", "startedAt")} DESC, rowid DESC LIMIT 1
      )) AS run_rowid FROM active
    )`;
}
const settingEpochField = (data: string, field: "createdAt" | "startedAt" | "updatedAt") => {
  const stamp = settingValueField(data, field);
  // Guard against SQLite's non-deterministic date keywords in malformed legacy settings.
  return `CASE WHEN ${stamp} GLOB '[0-9][0-9][0-9][0-9]-*' THEN unixepoch(${stamp}) END`;
};
const planHistoryCreatedAt = (() => {
  const stamp = settingValueField("data", "createdAt");
  const utc = `substr(${stamp}, -1)='Z'`;
  const offset = `substr(${stamp}, -6)`;
  const fraction = `substr(${stamp}, 21, min(3, length(${stamp}) - 20 - CASE WHEN ${utc} THEN 1 ELSE 6 END))`;
  // The run schema accepts offsets up to 23:59 and Date.parse truncates fractional milliseconds.
  // Compute both separately from SQLite's whole-second UTC conversion.
  return `CASE WHEN ${stamp} GLOB '????-??-??T??:??:??*' THEN unixepoch(substr(${stamp}, 1, 19)) * 1000
    + CASE WHEN substr(${stamp}, 20, 1)='.' THEN CAST(substr(${fraction} || '000', 1, 3) AS INTEGER) ELSE 0 END
    - CASE WHEN ${utc} THEN 0 ELSE (CASE WHEN substr(${offset}, 1, 1)='-' THEN -1 ELSE 1 END)
      * (CAST(substr(${offset}, 2, 2) AS INTEGER) * 60 + CAST(substr(${offset}, 5, 2) AS INTEGER)) * 60000 END
  END`;
})();
const planHistoryRunsSql = `FROM settings INDEXED BY settings_plan_center_history_order_idx
  WHERE id GLOB 'plan-center:run:*' AND ${settingValueField("data", "planId")}`;
const planLegacyHistorySql = `SELECT CASE WHEN json_type(entry.value, '$.history')='object'
    THEN json_extract(entry.value, '$.history') END AS history
  FROM (SELECT ${settingValueField("data", "entries")} AS entries FROM settings
    WHERE id GLOB 'plan-center:migration:*' ORDER BY rowid DESC LIMIT 1) AS latest, json_each(latest.entries) AS entry
  WHERE CASE WHEN entry.type='object' THEN trim(json_extract(entry.value, '$.planId')) END=?
  ORDER BY entry.key LIMIT 1`;
type DeferredIndexStatement = { name: string; sql: string };
type IndexMigrationMessage =
  | { type: "ready"; name: string }
  | { type: "error"; message: string }
  | { type: "done" };
type IndexMigrationState = {
  worker: Worker;
  pending: Set<string>;
  listeners: Set<(message: IndexMigrationMessage) => void>;
  completion: Promise<void>;
  resolveCompletion: () => void;
};
const indexMigrations = new Map<string, IndexMigrationState>();
const indexMigrationWorkerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const Database = require(workerData.sqliteModulePath);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  let db;
  try {
    db = new Database(workerData.filename);
    db.pragma("busy_timeout=1000");
    db.pragma("synchronous=NORMAL");
    await delay(250);
    for (const index of workerData.indexes) {
      let attempt = 0;
      while (true) {
        try {
          db.exec(index.sql);
          parentPort.postMessage({ type: "ready", name: index.name });
          break;
        } catch (error) {
          const busy = error && typeof error.code === "string" && /^(SQLITE_BUSY|SQLITE_LOCKED)/u.test(error.code);
          if (!busy || attempt >= 30) throw error;
          attempt += 1;
          await delay(250);
        }
      }
      await delay(15);
    }
  } catch (error) {
    parentPort.postMessage({ type: "error", message: String(error && error.stack || error) });
  } finally {
    if (db && db.open) db.close();
    parentPort.postMessage({ type: "done" });
  }
})();
`;
export type RepositoryQuerySample = {
  name: string;
  operation: "read" | "write";
  durationMs: number;
  sqlMs: number;
  jsonMs: number;
  rows: number;
};
export type LyricWritingJobRecord = {
  job: Row;
  cursor: LyricJobHistoryCursor;
};
export type LyricWritingJobPage = {
  rows: LyricWritingJobRecord[];
  hasMore: boolean;
  nextCursor: LyricJobHistoryCursor | null;
};
function workSearchTokens(...values: string[]) {
  const tokens = new Set<string>();
  for (const value of values) {
    const chars = [...(value ?? "").toLocaleLowerCase()];
    for (let index = 0; index < chars.length; index++) {
      if (!/^[\p{L}\p{N}]$/u.test(chars[index])) continue;
      tokens.add(chars[index]);
      const next = chars[index + 1];
      if (next && /^[\p{L}\p{N}]$/u.test(next)) tokens.add(chars[index] + next);
    }
  }
  return [...tokens].join(" ");
}
function normalizedWorkTitle(value: string) {
  return value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
}
export const tables = [
  "artists",
  "accounts",
  "bindings",
  "works",
  "revisions",
  "assets",
  "series",
  "plans",
  "runs",
  "steps",
  "batches",
  "units",
  "targets",
  "claims",
  "buckets",
  "ledger",
  "completions",
  "metrics",
  "imports",
  "exceptions",
  "approvals",
  "settings",
  "audit",
  "creativeSessions",
  "creativeTurns",
  "drafts",
  "evaluations",
  "operations",
  "candidates",
  "dailyPlans",
  "occurrences",
  "workflowLedger",
  "selectionEvents",
  "seriesCheckpoints",
  "inboxBatches",
  "inboxReceipts",
  "textCandidates",
  "promptTemplates",
  "accountLocalArtists",
  "lyricJobs",
  "inspirationJobs",
] as const;
export type Table = (typeof tables)[number];
const columns: Partial<Record<Table, string[]>> = {
  bindings: ["artistId", "accountId"],
  works: ["artistId"],
  revisions: ["workId"],
  runs: ["planId", "date", "slot"],
  units: ["batchId", "fingerprint"],
  targets: ["batchId", "unitId"],
  claims: ["claimKey"],
  ledger: ["operationId", "bucketId", "eventKey"],
  completions: ["planKey", "workId"],
  metrics: ["metricKey"],
  creativeTurns: ["requestId"],
  operations: ["operationKey"],
  candidates: ["outputIdentity"],
  occurrences: ["occurrenceKey"],
  workflowLedger: ["eventKey"],
  selectionEvents: ["requestId", "candidateId", "checkpointKey"],
  inboxBatches: ["batchKey"],
  inboxReceipts: ["receiptKey"],
  textCandidates: ["itemKey"],
};
export function hash(value: any) {
  return createHash("sha256")
    .update(
      typeof value === "string" || Buffer.isBuffer(value)
        ? value
        : JSON.stringify(value),
    )
    .digest("hex");
}
export class Repository {
  db: Database.Database;
  private readonly centerRevisionEpoch = randomUUID();
  publicationHistoryRevision = 0;
  private deferredIndexes = new Set<string>();
  private deferredIndexStatements: DeferredIndexStatement[] = [];
  private indexRowCounts = new Map<string, number>();
  private deferredIndexMigrationState?: IndexMigrationState;
  private unsubscribeIndexMigration?: () => void;
  private workSearchBackfillImmediate?: ReturnType<typeof setImmediate>;
  private workSearchBackfillTimer?: ReturnType<typeof setTimeout>;
  private workSearchBackfillStopped = false;
  private workSearchBackfillResolve?: () => void;
  private workSearchBackfillPromise?: Promise<void>;
  private workSearchEnabled = false;
  private workTitleBackfillImmediate?: ReturnType<typeof setImmediate>;
  private workTitleBackfillTimer?: ReturnType<typeof setTimeout>;
  private workTitleBackfillStopped = false;
  private workTitleBackfillResolve?: () => void;
  private workTitleBackfillPromise?: Promise<void>;
  private workIndexChanges = 0;
  constructor(public filename: string, private readonly onQuery?: (sample: RepositoryQuerySample) => void) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new Database(filename);
    const version = this.db.pragma("user_version", { simple: true }) as number;
    if (version > 3) {
      this.db.close();
      throw Error("FUTURE_SCHEMA");
    }
    this.db.pragma("foreign_keys=ON");
    this.db.pragma("journal_mode=WAL");
    this.db.pragma("synchronous=FULL");
    this.db.pragma("busy_timeout=5000");
    this.db.function("publication_picker_lower", { deterministic: true }, (value: string) => value.toLocaleLowerCase());
    this.db.function("publication_picker_workflow_artist", { deterministic: true }, (profile: unknown, secondSinger: unknown) => {
      if (typeof profile !== "string") return 0;
      try {
        return Number(artistProfileSchema.safeParse(JSON.parse(profile)).success &&
          (secondSinger === null || typeof secondSinger === "string" && secondSingerSchema.safeParse(JSON.parse(secondSinger)).success));
      } catch { return 0; }
    });
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS artists(id TEXT PRIMARY KEY,data TEXT NOT NULL);CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,data TEXT NOT NULL);`,
    );
    for (const table of tables) {
      if (table === "artists" || table === "accounts") continue;
      let extras = (columns[table] || []).map((c) => `${c} TEXT`).join(",");
      if (table === "bindings")
        extras +=
          ",FOREIGN KEY(artistId) REFERENCES artists(id),FOREIGN KEY(accountId) REFERENCES accounts(id)";
      if (table === "works")
        extras += ",FOREIGN KEY(artistId) REFERENCES artists(id)";
      if (table === "revisions")
        extras += ",FOREIGN KEY(workId) REFERENCES works(id)";
      if (table === "units")
        extras +=
          ",FOREIGN KEY(batchId) REFERENCES batches(id),UNIQUE(fingerprint)";
      if (table === "targets")
        extras +=
          ",FOREIGN KEY(batchId) REFERENCES batches(id),FOREIGN KEY(unitId) REFERENCES units(id)";
      if (table === "claims") extras += ",UNIQUE(claimKey)";
      if (table === "runs") extras += ",UNIQUE(planId,date,slot)";
      if (table === "ledger")
        extras +=
          ",FOREIGN KEY(bucketId) REFERENCES buckets(id),UNIQUE(eventKey)";
      if (table === "completions") extras += ",UNIQUE(planKey,workId)";
      if (table === "metrics") extras += ",UNIQUE(metricKey)";
      const unique: Partial<Record<Table, string>> = {
        creativeTurns: "requestId",
        operations: "operationKey",
        candidates: "outputIdentity",
        occurrences: "occurrenceKey",
        workflowLedger: "eventKey",
        selectionEvents: "requestId",
        inboxBatches: "batchKey",
        inboxReceipts: "receiptKey",
        textCandidates: "itemKey",
      };
      if (unique[table]) extras += `,UNIQUE(${unique[table]})`;
      if (table === "selectionEvents")
        extras += ",UNIQUE(candidateId),UNIQUE(checkpointKey)";
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS ${table}(id TEXT PRIMARY KEY,data TEXT NOT NULL${extras ? "," + extras : ""})`,
      );
    }
    const selectionColumns = (
      this.db.pragma("table_info(selectionEvents)") as { name: string }[]
    ).map((c) => c.name);
    for (const col of ["candidateId", "checkpointKey"])
      if (!selectionColumns.includes(col))
        this.db.exec(`ALTER TABLE selectionEvents ADD COLUMN ${col} TEXT`);
    this.db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS selection_candidate_unique ON selectionEvents(candidateId);CREATE UNIQUE INDEX IF NOT EXISTS selection_checkpoint_unique ON selectionEvents(checkpointKey)",
    );
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS bindings_artist_idx ON bindings(artistId, accountId);
      CREATE INDEX IF NOT EXISTS inbox_receipts_channel_idx ON inboxReceipts(
        CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END);
      CREATE INDEX IF NOT EXISTS inbox_receipts_channel_batch_idx ON inboxReceipts(
        CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.receipt.batchId') END);
      CREATE INDEX IF NOT EXISTS settings_dot_delivery_receipt_scope_idx ON settings(
        CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.workspaceId') END)
      WHERE id GLOB 'dot-delivery-receipt:*';
      CREATE INDEX IF NOT EXISTS bindings_account_idx ON bindings(accountId, artistId);
      CREATE INDEX IF NOT EXISTS revisions_work_idx ON revisions(workId);
      CREATE INDEX IF NOT EXISTS units_submitted_user_report_idx ON units(id)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.remoteOutcome') END='submitted'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.receipt.source') END='user_report';
      CREATE INDEX IF NOT EXISTS operations_dispatching_idx ON operations(id)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching';
      CREATE INDEX IF NOT EXISTS operations_tme_submission_job_phase_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.jobId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission';
      CREATE INDEX IF NOT EXISTS operations_tme_prepare_job_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.jobId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_prepare';
      CREATE INDEX IF NOT EXISTS operations_tme_submission_family_phase_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.familyKey') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission';
      CREATE INDEX IF NOT EXISTS operations_tme_submission_audio_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.receiptScope.sourceAudioSha') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END='submit';
      CREATE INDEX IF NOT EXISTS operations_turn_unknown_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.turnId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown';
      CREATE INDEX IF NOT EXISTS operations_provider_risk_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.provider') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown';
      CREATE INDEX IF NOT EXISTS operations_evidence_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.result.evidenceId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.result.evidenceId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS operations_kind_state_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS operations_kind_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END);
      CREATE INDEX IF NOT EXISTS operations_unsettled_idx ON operations(id)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown';
      CREATE INDEX IF NOT EXISTS operations_kind_request_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.requestId') END);
      CREATE INDEX IF NOT EXISTS operations_kind_draft_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END);
      CREATE INDEX IF NOT EXISTS operations_kind_attempt_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.attemptId') END);
      CREATE INDEX IF NOT EXISTS operations_kind_run_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END);
      CREATE INDEX IF NOT EXISTS operations_kind_run_task_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.taskType') END);
      CREATE INDEX IF NOT EXISTS operations_work_kind_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END);
      CREATE INDEX IF NOT EXISTS operations_unit_budget_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END);
      CREATE INDEX IF NOT EXISTS operations_kind_song_ids_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.songIds[0]') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.songIds[1]') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='music';
      CREATE INDEX IF NOT EXISTS candidates_draft_idx
        ON candidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS candidates_operation_output_idx
        ON candidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.operationId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.providerOutputId') END);
      CREATE INDEX IF NOT EXISTS candidates_plan_state_idx
        ON candidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS candidates_series_state_idx
        ON candidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS drafts_series_revision_idx
        ON drafts(CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesBaseRevision') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS occurrences_plan_budget_idx
        ON occurrences(CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetDate') END);
      CREATE INDEX IF NOT EXISTS occurrences_plan_state_idx
        ON occurrences(CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS operations_account_risk_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown';
      CREATE INDEX IF NOT EXISTS operations_profile_risk_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.profileId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown';
      CREATE INDEX IF NOT EXISTS operations_provider_account_state_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.provider') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS operations_account_state_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS operations_profile_state_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.profileId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS operations_unit_plan_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END);
      CREATE INDEX IF NOT EXISTS operations_work_kind_phase_idx
        ON operations(CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END);
      CREATE INDEX IF NOT EXISTS batches_snapshot_hash_idx ON batches(CASE WHEN json_valid(data) THEN json_extract(data, '$.snapshotHash') END);
      CREATE INDEX IF NOT EXISTS batches_running_idx ON batches(id)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='RUNNING'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.paused') END IS NOT 1;
      CREATE INDEX IF NOT EXISTS units_batch_json_idx ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END);
      CREATE INDEX IF NOT EXISTS units_recovery_state_idx
        ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN
          ('COMMITTING','READY','PREPARING','UPLOADING','UPLOADED','RETRY_WAIT');
      CREATE INDEX IF NOT EXISTS units_binding_revocable_idx
        ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.bindingId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END NOT IN
            ('SUBMITTED','SUBMISSION_UNKNOWN','CANCELLED');
      CREATE INDEX IF NOT EXISTS units_tme_batch_idx
        ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_uia';
      CREATE INDEX IF NOT EXISTS account_local_artists_account_idx
        ON accountLocalArtists(CASE WHEN json_valid(data) THEN json_extract(data, '$.accountId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS targets_batch_json_idx ON targets(CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END);
      CREATE INDEX IF NOT EXISTS targets_unit_idx ON targets(CASE WHEN json_valid(data) THEN json_extract(data, '$.unitId') END);
      CREATE INDEX IF NOT EXISTS exceptions_state_rowid_idx ON exceptions(CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS buckets_kind_json_idx ON buckets(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END);
      CREATE INDEX IF NOT EXISTS buckets_identity_idx ON buckets(
        CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.scope') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.date') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.timezone') END);
      CREATE INDEX IF NOT EXISTS ledger_bucket_idx ON ledger(bucketId);
      CREATE INDEX IF NOT EXISTS ledger_operation_idx ON ledger(operationId);
      CREATE INDEX IF NOT EXISTS completions_active_json_idx ON completions(CASE WHEN json_valid(data) THEN json_extract(data, '$.active') END) WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.active') END=1;
      CREATE INDEX IF NOT EXISTS settings_unified_publication_work_idx ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END, id) WHERE id GLOB 'unified-publication:v1:*';
      CREATE INDEX IF NOT EXISTS settings_unified_publication_family_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END)
        WHERE id GLOB 'unified-publication:v1:*';
      CREATE INDEX IF NOT EXISTS settings_unified_publication_preparing_idx
        ON settings(id)
        WHERE id GLOB 'unified-publication:v1:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='preparing';
      CREATE INDEX IF NOT EXISTS settings_unified_publication_submission_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.submissionJobId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END)
        WHERE id GLOB 'unified-publication:v1:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.submissionJobId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_tme_ai_submission_client_idx
        ON settings(id)
        WHERE id GLOB 'tme-ai-submission:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.submissionByClient') END=1;
      CREATE INDEX IF NOT EXISTS settings_tme_submission_work_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END)
        WHERE id GLOB 'tme-ai-submission:*';
      CREATE INDEX IF NOT EXISTS settings_tme_submission_family_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END)
        WHERE id GLOB 'tme-ai-submission:*';
      CREATE INDEX IF NOT EXISTS settings_tme_prepare_grant_work_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.input.workId') END)
        WHERE id GLOB 'tme-ai-prepare:grant:*';
      CREATE INDEX IF NOT EXISTS settings_tme_prepare_grant_family_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END)
        WHERE id GLOB 'tme-ai-prepare:grant:*';
      CREATE INDEX IF NOT EXISTS settings_tme_prepare_job_work_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END)
        WHERE id GLOB 'tme-ai-prepare:job:*';
      CREATE INDEX IF NOT EXISTS settings_tme_prepare_job_grant_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.grantId') END)
        WHERE id GLOB 'tme-ai-prepare:job:*';
      CREATE INDEX IF NOT EXISTS settings_tme_prepare_job_family_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END)
        WHERE id GLOB 'tme-ai-prepare:job:*';
      CREATE INDEX IF NOT EXISTS settings_plan_publication_task_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.publicationTaskId') END)
        WHERE id GLOB 'plan-publication:v1:*';
      CREATE INDEX IF NOT EXISTS settings_plan_fanqie_history_receipt_idx
        ON settings(id)
        WHERE id GLOB 'plan-fanqie:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('uploaded','unknown');
      CREATE INDEX IF NOT EXISTS settings_plan_fanqie_work_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END)
        WHERE id GLOB 'plan-fanqie:*';
      CREATE INDEX IF NOT EXISTS settings_plan_fanqie_run_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END)
        WHERE id GLOB 'plan-fanqie:*';
      CREATE INDEX IF NOT EXISTS settings_plan_fanqie_poll_idx
        ON settings(id)
        WHERE id GLOB 'plan-fanqie:*' AND ${fanqiePollPredicate};
      CREATE INDEX IF NOT EXISTS settings_tme_observation_account_idx ON settings(json_extract(data, '$.observation.accountId'), json_extract(data, '$.observation.observedAt') DESC) WHERE id GLOB 'tme-observation:*';
      CREATE INDEX IF NOT EXISTS settings_tme_observation_evidence_idx ON settings(json_extract(data, '$.evidenceKey')) WHERE id GLOB 'tme-observation:*';
      CREATE INDEX IF NOT EXISTS settings_plan_dot_request_external_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.request.expectedExternalItemId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.request.channelId') END)
        WHERE id GLOB 'plan-dot:request:*';
      CREATE INDEX IF NOT EXISTS settings_plan_center_item_work_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END)
        WHERE id GLOB 'plan-center:item:*';
      CREATE INDEX IF NOT EXISTS settings_plan_center_item_run_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END)
        WHERE id GLOB 'plan-center:item:*';
      CREATE INDEX IF NOT EXISTS settings_plan_center_stage_run_item_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.itemId') END)
        WHERE id GLOB 'plan-center:stage:*';
      CREATE INDEX IF NOT EXISTS settings_plan_center_unknown_music_submit_idx ON settings(id)
        WHERE id GLOB 'plan-center:stage:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.stage') END='music_submit'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='unknown';
      CREATE INDEX IF NOT EXISTS settings_plan_center_publish_run_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END)
        WHERE id GLOB 'plan-center:publish:*';
      CREATE INDEX IF NOT EXISTS settings_plan_center_album_run_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdByRunId') END)
        WHERE id GLOB 'plan-center:album:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdByRunId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS text_candidates_dot_identity_idx
        ON textCandidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.source.channelId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.externalItemId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.externalRevision') END)
        WHERE json_valid(data)
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.source.verification') END='local_channel';
      CREATE INDEX IF NOT EXISTS text_candidates_inbox_identity_idx
        ON textCandidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.source.channelId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.externalItemId') END);
      CREATE INDEX IF NOT EXISTS text_candidates_current_page_idx
        ON textCandidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.isCurrent') END);
      CREATE INDEX IF NOT EXISTS text_candidates_inbox_eval_idx
        ON textCandidates(CASE WHEN json_valid(data) THEN json_extract(data, '$.artistId') END,
          itemKey)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.isCurrent') END=1
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.lineageState') END='complete'
          AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.localCheck.status') END, '')!='failed'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.evaluation.runId') END IS NULL;
      CREATE INDEX IF NOT EXISTS evaluations_draft_pair_idx
        ON evaluations(CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.pairHash') END);
      CREATE INDEX IF NOT EXISTS workflow_ledger_operation_idx
        ON workflowLedger(CASE WHEN json_valid(data) THEN json_extract(data, '$.operationId') END);
      CREATE INDEX IF NOT EXISTS workflow_ledger_date_unit_idx
        ON workflowLedger(CASE WHEN json_valid(data) THEN json_extract(data, '$.date') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END);
      CREATE INDEX IF NOT EXISTS workflow_ledger_budget_idx
        ON workflowLedger(COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END,
            CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END),
          CASE WHEN json_valid(data) THEN json_extract(data, '$.date') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END);
      CREATE INDEX IF NOT EXISTS assets_sha256_idx ON assets(json_extract(data, '$.sha256'));
      CREATE INDEX IF NOT EXISTS assets_kind_idx ON assets(json_extract(data, '$.kind'));
      CREATE INDEX IF NOT EXISTS assets_derived_key_idx ON assets(json_extract(data, '$.derivedKey'));
      CREATE INDEX IF NOT EXISTS works_material_job_idx ON works(json_extract(data, '$.materialGenerationJobId'));
      CREATE INDEX IF NOT EXISTS works_production_run_idx ON works(json_extract(data, '$.productionFlowRunId'));
      CREATE INDEX IF NOT EXISTS works_cover_asset_idx ON works(json_extract(data, '$.assets.cover'));
      CREATE INDEX IF NOT EXISTS works_cover_b_asset_idx ON works(json_extract(data, '$.assets.cover_B'))`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS runs_legacy_active_plan_idx
      ON runs(planId)
      WHERE COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END, '') NOT IN ('succeeded','cancelled')`);
    this.applyIndexDdl([
      "CREATE INDEX IF NOT EXISTS lyric_jobs_dispatching_idx ON lyricJobs(CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END) WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching'",
      "CREATE INDEX IF NOT EXISTS lyric_jobs_ready_idx ON lyricJobs(CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END) WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='ready'",
      "CREATE INDEX IF NOT EXISTS inspiration_jobs_dispatching_idx ON inspirationJobs(CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END) WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching'",
      "CREATE INDEX IF NOT EXISTS inspiration_jobs_ready_idx ON inspirationJobs(CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END) WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='ready'",
      "CREATE INDEX IF NOT EXISTS lyric_jobs_created_at_idx ON lyricJobs(CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END)",
      "CREATE INDEX IF NOT EXISTS inspiration_jobs_created_at_idx ON inspirationJobs(CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END)",
    ].join(";"));
    // Legacy scheduling only needs explicitly enabled plans; avoid decoding every
    // plan row on each scheduler tick when the library grows.
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS plans_legacy_enabled_schedule_idx ON plans(id)
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.enabled') END=1`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS works_title_keys(workId TEXT PRIMARY KEY, titleKey TEXT NOT NULL, sourceRowId INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS works_title_meta(id INTEGER PRIMARY KEY CHECK(id=1), lastRowId INTEGER NOT NULL, complete INTEGER NOT NULL);
      INSERT OR IGNORE INTO works_title_meta(id,lastRowId,complete) VALUES(1,0,0)`);
    this.applyIndexDdl("CREATE INDEX IF NOT EXISTS works_title_key_idx ON works_title_keys(titleKey)");
    // The scheduler asks for a small, fixed set of live Plan Center runs on
    // every tick. Keep only those run keys in this partial index so the hot
    // read does not scan and JSON-parse the full settings history.
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_active_plan_run_plan_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END, id)
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','blocked','stopping');
      CREATE INDEX IF NOT EXISTS settings_latest_plan_run_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC)
      WHERE id GLOB 'plan-center:run:*';
      CREATE INDEX IF NOT EXISTS settings_production_flow_runnable_run_idx ON settings(id)
      WHERE ${productionFlowRunnableRunPredicate};
      CREATE INDEX IF NOT EXISTS settings_production_flow_enabled_plan_idx ON settings(id)
      WHERE ${productionFlowEnabledPlanPredicate};
      CREATE INDEX IF NOT EXISTS settings_production_flow_run_request_idx
      ON settings(${productionFlowRunTextField("requestId")})
      WHERE id GLOB 'production-flow:run:*';
      CREATE INDEX IF NOT EXISTS settings_production_flow_run_day_idx
      ON settings(${productionFlowRunTextField("planId")}, ${productionFlowRunTextField("budgetDate")})
      WHERE id GLOB 'production-flow:run:*';
      CREATE INDEX IF NOT EXISTS settings_plan_center_run_request_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END)
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_plan_center_task_run_updated_epoch_idx
      ON settings(${settingValueField("data", "planId")}, ${settingEpochField("data", "updatedAt")})
      WHERE id GLOB 'plan-center:run:*' AND ${settingValueField("data", "source")}='publication_task';
      CREATE INDEX IF NOT EXISTS settings_plan_center_creation_plan_idx ON settings(id)
      WHERE id GLOB 'plan-center:plan:*'
        AND CASE WHEN json_valid(data) THEN json_type(data, '$.value.creationDraft') END='object';
      CREATE INDEX IF NOT EXISTS settings_plan_center_creation_run_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC)
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.snapshot.material.source') END='creation'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_cover_inbox_waiting_item_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planItemId') END)
      WHERE id GLOB 'cover-inbox:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planItemId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_cover_inbox_waiting_idx ON settings(id)
      WHERE id GLOB 'cover-inbox:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting';
      CREATE INDEX IF NOT EXISTS settings_cover_inbox_dispatching_idx ON settings(id)
      WHERE id GLOB 'cover-inbox:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.generation.state') END='dispatching';
      CREATE INDEX IF NOT EXISTS settings_cover_inbox_work_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END)
      WHERE id GLOB 'cover-inbox:*';
      CREATE INDEX IF NOT EXISTS settings_active_publication_task_run_task_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.taskId') END, id)
      WHERE id GLOB 'publication-task:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','action_required');
      CREATE INDEX IF NOT EXISTS settings_latest_publication_task_run_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.taskId') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.value.startedAt') END DESC)
      WHERE id GLOB 'publication-task:run:*';
      CREATE INDEX IF NOT EXISTS settings_publication_task_log_scope_time_idx
      ON settings(${settingValueField("data", "taskId")}, ${settingValueField("data", "runId")}, ${settingValueField("data", "at")})
      WHERE id GLOB 'publication-task:execution-log:*';
      CREATE INDEX IF NOT EXISTS settings_publication_task_run_updated_epoch_idx
      ON settings(${settingValueField("data", "taskId")}, ${settingEpochField("data", "updatedAt")})
      WHERE id GLOB 'publication-task:run:*';
      CREATE INDEX IF NOT EXISTS settings_publication_task_scheduled_request_idx
      ON settings(${settingValueField("data", "taskId")}, ${settingValueField("data", "requestId")})
      WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "source")}='scheduled';
      CREATE INDEX IF NOT EXISTS settings_manual_publication_task_request_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END,
        CASE WHEN json_valid(data) THEN json_extract(data, '$.value.startedAt') END DESC)
      WHERE id GLOB 'publication-task:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.source') END='manual';
      CREATE INDEX IF NOT EXISTS settings_publication_task_definition_active_idx
      ON settings(COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.deleted') END, 0))
      WHERE id GLOB 'publication-task:definition:*';
      CREATE INDEX IF NOT EXISTS settings_publication_task_definition_enabled_idx ON settings(id)
        WHERE ${enabledPublicationTaskPredicate};
      CREATE INDEX IF NOT EXISTS settings_publication_task_definition_scheduled_kind_idx ON settings(${settingValueField("data", "execution.kind")})
        WHERE ${enabledPublicationTaskPredicate} AND ${scheduledPublicationTaskPredicate};
      CREATE INDEX IF NOT EXISTS settings_plan_publication_run_idx
      ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END)
      WHERE id GLOB 'plan-publication:v1:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_plan_center_definition_created_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC)
        WHERE id GLOB 'plan-center:plan:*'`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_plan_center_activity_run_idx
        ON settings(${settingValueField("data", "runId")})
        WHERE id GLOB 'plan-center:activity:*'`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_plan_publication_item_idx
        ON settings(${settingValueField("data", "itemId")})
        WHERE id GLOB 'plan-publication:*'`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_plan_center_history_order_idx
        ON settings(${settingValueField("data", "planId")}, ${planHistoryCreatedAt})
        WHERE id GLOB 'plan-center:run:*'`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_lyric_version_work_idx
        ON settings(${lyricVersionWorkId}) WHERE ${lyricVersionPredicate}`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_publication_picker_v2_created_idx
        ON settings(${settingValueField("data", "createdAt")} DESC)
        WHERE id GLOB 'plan-center:plan:*' AND ${publicationPickerEligible("data")};
      CREATE INDEX IF NOT EXISTS settings_publication_picker_v2_title_idx
        ON settings(${settingValueField("data", "title")})
        WHERE id GLOB 'plan-center:plan:*' AND ${publicationPickerEligible("data")}`);
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS settings_plan_album_operation_run_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END)
        WHERE id GLOB 'plan-albums:v1:operation:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_plan_album_operation_state_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END)
        WHERE id GLOB 'plan-albums:v1:operation:*';
      CREATE INDEX IF NOT EXISTS settings_plan_album_create_scope_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.selectionHash') END)
        WHERE id GLOB 'plan-albums:v1:operation:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.kind') END='create';
      CREATE INDEX IF NOT EXISTS settings_plan_album_binding_run_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdByRunId') END)
        WHERE id GLOB 'plan-albums:v1:binding:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdByRunId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS settings_plan_album_binding_selection_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.selectionHash') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountId') END)
        WHERE id GLOB 'plan-albums:v1:binding:*';
      CREATE INDEX IF NOT EXISTS settings_plan_album_catalog_scope_idx
        ON settings(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.platform') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountFingerprint') END)
        WHERE id GLOB 'plan-albums:v1:catalog:*'`);
    // Track needs one work's active legacy run, not the entire run history on
    // every workspace snapshot. The guarded expression keeps old/corrupt rows
    // from making this additive index fail during database open.
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS runs_work_id_idx
      ON runs(CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END)
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS steps_run_id_idx
        ON steps(CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS exceptions_entity_code_scope_idx
        ON exceptions(CASE WHEN json_valid(data) THEN json_extract(data, '$.entityId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.code') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END);
      CREATE INDEX IF NOT EXISTS completions_work_plan_idx
        ON completions(CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.planKey') END)`);
    // Large work libraries are read through bounded pages rather than parsed
    // as one workspace snapshot. Keep common filters indexable on old DBs.
    this.applyIndexDdl(`CREATE INDEX IF NOT EXISTS works_artist_idx ON works(artistId);
      CREATE INDEX IF NOT EXISTS works_audio_a_idx
        ON works(CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_A') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_A') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS works_audio_b_idx
        ON works(CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_B') END)
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_B') END IS NOT NULL;
      CREATE INDEX IF NOT EXISTS works_title_exact_idx ON works(json_extract(data, '$.title'))`);
    this.db.pragma("user_version=3");
    this.initializeWorkSearchIndex();
    this.initializeWorkTitleIndex();
    this.initializePlanTimelineTracking();
    this.initializeCenterRevisions();
    this.startDeferredIndexMigration();
  }
  private initializeCenterRevisions() {
    // TEMP counters follow this connection's transactions, including rollback.
    // External writers are covered conservatively by PRAGMA data_version.
    this.db.exec(`CREATE TEMP TABLE center_revisions (
      domain TEXT PRIMARY KEY, value INTEGER NOT NULL
    ) WITHOUT ROWID;
      INSERT INTO center_revisions(domain,value) VALUES ('plan',0),('task',0)`);
    const plan = (alias: string) => `(${alias}.id GLOB 'plan-center:*'
      OR ${alias}.id GLOB 'qishui-studio:*'
      OR ${alias}.id GLOB 'qishui-studio-styles:*'
      OR ${alias}.id GLOB 'migu-templates:*'
      OR ${alias}.id GLOB 'migu-template-batch-limits:*'
      OR ${alias}.id GLOB 'migu-template-cover-resolutions:*')`;
    const task = (alias: string) => `(${plan(alias)} OR ${alias}.id GLOB 'publication-task:*')`;
    for (const [event, condition, planChanged, taskChanged] of [
      ['INSERT', `${task('NEW')}`, `${plan('NEW')}`, `${task('NEW')}`],
      ['UPDATE', `(OLD.id IS NOT NEW.id OR OLD.data IS NOT NEW.data) AND (${task('OLD')} OR ${task('NEW')})`,
        `(${plan('OLD')} OR ${plan('NEW')})`, `(${task('OLD')} OR ${task('NEW')})`],
      ['DELETE', `${task('OLD')}`, `${plan('OLD')}`, `${task('OLD')}`],
    ]) {
      this.db.exec(`CREATE TEMP TRIGGER center_revisions_settings_${event.toLowerCase()} AFTER ${event} ON main.settings
        WHEN ${condition}
        BEGIN
          UPDATE center_revisions SET value=value+1 WHERE domain='plan' AND ${planChanged};
          UPDATE center_revisions SET value=value+1 WHERE domain='task' AND ${taskChanged};
        END`);
    }
    // These rows can change artist names, workflow snapshots or plan options.
    for (const table of ['accountLocalArtists','artists','accounts','promptTemplates']) {
      for (const event of ['INSERT','UPDATE','DELETE']) {
        const changed = event === 'UPDATE' ? 'WHEN OLD.id IS NOT NEW.id OR OLD.data IS NOT NEW.data' : '';
        this.db.exec(`CREATE TEMP TRIGGER center_revisions_${table}_${event.toLowerCase()} AFTER ${event} ON main.${table}
          ${changed} BEGIN UPDATE center_revisions SET value=value+1; END`);
      }
    }
  }
  centerChangeVersion(domain: 'plan' | 'task') {
    const local = this.prepare('SELECT value FROM temp.center_revisions WHERE domain=?').get(domain) as { value: number };
    const external = this.db.pragma('data_version', { simple: true }) as number;
    return `${this.centerRevisionEpoch}:${external}:${local.value}`;
  }
  private initializePlanTimelineTracking() {
    // These rows are transactional acknowledgments for the current Core only.
    // After reopen, every active task reads its timeline and deduplicates against its saved cursor.
    this.db.exec(`CREATE TEMP TABLE plan_timeline_observed (
      taskRunId TEXT NOT NULL, planRunId TEXT NOT NULL, dataVersion INTEGER NOT NULL,
      PRIMARY KEY (taskRunId, planRunId)
    ) WITHOUT ROWID;
      CREATE INDEX temp.plan_timeline_observed_by_plan ON plan_timeline_observed(planRunId)`);
    const prefixes = ["run", "item", "stage", "publish", "activity"];
    const inScope = (alias: string) => prefixes.map(kind => `${alias}.id GLOB 'plan-center:${kind}:*'`).join(" OR ");
    const runId = (alias: string) => `CASE WHEN ${alias}.id GLOB 'plan-center:run:*'
      THEN substr(${alias}.id, length('plan-center:run:') + 1)
      WHEN ${inScope(alias)} THEN ${settingValueField(alias + ".data", "runId")} END`;
    for (const [event, condition, ids] of [
      ["INSERT", inScope("NEW"), runId("NEW")],
      ["UPDATE", `(OLD.id IS NOT NEW.id OR OLD.data IS NOT NEW.data) AND (${inScope("OLD")} OR ${inScope("NEW")})`,
        `${runId("OLD")}, ${runId("NEW")}`],
      ["DELETE", inScope("OLD"), runId("OLD")],
    ]) {
      this.db.exec(`CREATE TEMP TRIGGER plan_timeline_observed_${event.toLowerCase()} AFTER ${event} ON main.settings
        WHEN ${condition}
        BEGIN
          DELETE FROM plan_timeline_observed WHERE planRunId IN (${ids});
        END`);
    }
  }
  watchPublicationTaskPlanOutcomes(notify: () => void) {
    this.db.function("notify_publication_task_plan_outcome", () => {
      // The callback only schedules a later Core turn. It never reads or writes SQLite here.
      try { notify(); } catch { /* The regular tick also observes committed outcomes. */ }
      return null;
    });
    this.db.exec(`CREATE TEMP TABLE publication_task_plan_outcomes (
      runId TEXT PRIMARY KEY, planId TEXT NOT NULL
    ) WITHOUT ROWID`);
    const planId = settingValueField("NEW.data", "planId");
    const state = settingValueField("NEW.data", "state");
    const stopRequested = settingValueField("NEW.data", "stopRequested");
    for (const event of ["INSERT", "UPDATE"] as const) {
      const changed = event === "UPDATE" ? "AND OLD.data IS NOT NEW.data" : "";
      this.db.exec(`CREATE TEMP TRIGGER publication_task_plan_outcome_${event.toLowerCase()} AFTER ${event} ON main.settings
        WHEN NEW.id GLOB 'plan-center:run:*' AND ${planId} IS NOT NULL
          AND (${state} IN ('completed', 'failed', 'stopped', 'blocked') OR ${stopRequested}=1) ${changed}
        BEGIN
          INSERT OR REPLACE INTO publication_task_plan_outcomes (runId, planId)
            VALUES (substr(NEW.id, length('plan-center:run:') + 1), ${planId});
          SELECT notify_publication_task_plan_outcome();
        END`);
    }
  }
  takePublicationTaskPlanOutcomeParents(): Row[] {
    if (this.db.inTransaction) throw Error("PUBLICATION_TASK_OUTCOME_NOT_COMMITTED");
    return this.db.transaction(() => {
      if (!this.prepare("SELECT 1 FROM temp.publication_task_plan_outcomes LIMIT 1").get()) return [];
      const startedAt = performance.now();
      const rawRows = this.prepare(`SELECT parent.data
        FROM settings AS parent INDEXED BY settings_active_publication_task_run_task_idx
        WHERE parent.id GLOB 'publication-task:run:*'
          AND ${settingValueField("parent.data", "state")} IN ${activePublicationTaskStates}
          AND (EXISTS (
            SELECT 1 FROM json_each(${settingValueField("parent.data", "linked")}) AS child
            WHERE CASE WHEN child.type='object' THEN json_extract(child.value, '$.id') END
              IN (SELECT runId FROM temp.publication_task_plan_outcomes)
              AND NOT EXISTS (
                SELECT 1 FROM json_each(${settingValueField("parent.data", "planFailures")}) AS failure
                WHERE CASE WHEN failure.type='object' THEN json_extract(failure.value, '$.planId') END
                  = CASE WHEN child.type='object' THEN json_extract(child.value, '$.planId') END
              )
          ) OR EXISTS (
            SELECT 1 FROM json_each(${settingValueField("parent.data", "deferredPlanIds")}) AS deferred
            WHERE deferred.value IN (SELECT planId FROM temp.publication_task_plan_outcomes)
          ))`).all() as { data: string }[];
      this.prepare("DELETE FROM temp.publication_task_plan_outcomes").run();
      return this.decodeOperationRows("publication-task.plan-outcome-parents", rawRows, startedAt, performance.now() - startedAt);
    })();
  }
  private prepare(sql: string) {
    const availableSql = this.deferredIndexes.size
      ? sql.replace(/\bINDEXED\s+BY\s+([A-Za-z_][A-Za-z0-9_]*)/gi, (hint, name: string) =>
          this.deferredIndexes.has(name) ? "" : hint,
        )
      : sql;
    return this.db.prepare(availableSql);
  }
  private applyIndexDdl(sql: string) {
    for (const statement of sql.split(";").map((part) => part.trim()).filter(Boolean)) {
      const index = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][A-Za-z0-9_]*)\s+ON\s+([A-Za-z_][A-Za-z0-9_]*)/i.exec(statement);
      if (!index) {
        this.db.exec(statement);
        continue;
      }
      const [, name, table] = index;
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name)) continue;
      let rowCount = this.indexRowCounts.get(table);
      if (rowCount === undefined) {
        const result = this.db.prepare(`SELECT count(*) AS total FROM "${table}"`).get() as { total: number } | undefined;
        rowCount = Number(result?.total ?? 0);
        this.indexRowCounts.set(table, rowCount);
      }
      if (rowCount >= LARGE_INDEX_ASYNC_THRESHOLD) {
        this.deferredIndexes.add(name);
        this.deferredIndexStatements.push({ name, sql: statement });
      } else {
        this.db.exec(statement);
      }
    }
  }
  private startDeferredIndexMigration() {
    if (!this.deferredIndexStatements.length || this.filename === ":memory:" || this.filename.startsWith("file::memory:")) return;
    const filename = path.resolve(this.filename);
    const key = process.platform === "win32" ? filename.toLocaleLowerCase() : filename;
    const receive = (message: IndexMigrationMessage) => {
      if (message.type === "ready") this.deferredIndexes.delete(message.name);
      else if (message.type === "error") process.emitWarning(`Deferred SQLite index migration failed: ${message.message.split(/\r?\n/u)[0]}`);
    };
    const existing = indexMigrations.get(key);
    if (existing) {
      for (const name of this.deferredIndexes) if (!existing.pending.has(name)) this.deferredIndexes.delete(name);
      existing.listeners.add(receive);
      this.deferredIndexMigrationState = existing;
      this.unsubscribeIndexMigration = () => existing.listeners.delete(receive);
      return;
    }
    const anchors = [
      typeof __filename === "string" ? __filename : undefined,
      process.argv[1] ? path.resolve(process.argv[1]) : undefined,
      path.join(process.cwd(), "package.json"),
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
        ? path.join((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!, "app", "package.json")
        : undefined,
    ].filter((value): value is string => Boolean(value));
    let sqliteModulePath: string | undefined;
    for (const anchor of anchors) {
      try {
        sqliteModulePath = createRequire(path.resolve(anchor)).resolve("better-sqlite3");
        break;
      } catch {
        // Keep trying the runtime's other known module roots.
      }
    }
    if (!sqliteModulePath) {
      process.emitWarning("Deferred SQLite index migration skipped: better-sqlite3 could not be resolved from the runtime.");
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(indexMigrationWorkerSource, {
        eval: true,
        workerData: {
          filename,
          sqliteModulePath,
          indexes: this.deferredIndexStatements,
        },
      });
    } catch (error) {
      process.emitWarning(`Deferred SQLite index migration could not start: ${String(error)}`);
      return;
    }
    let resolveCompletion!: () => void;
    const completion = new Promise<void>((resolve) => { resolveCompletion = resolve; });
    const state: IndexMigrationState = {
      worker,
      pending: new Set(this.deferredIndexStatements.map((item) => item.name)),
      listeners: new Set([receive]),
      completion,
      resolveCompletion,
    };
    indexMigrations.set(key, state);
    this.deferredIndexMigrationState = state;
    this.unsubscribeIndexMigration = () => state.listeners.delete(receive);
    worker.on("message", (message: IndexMigrationMessage) => {
      if (message.type === "ready") state.pending.delete(message.name);
      if (message.type === "error") process.emitWarning(`Deferred SQLite index migration failed: ${message.message.split(/\r?\n/u)[0]}`);
      for (const listener of state.listeners) listener(message);
    });
    worker.on("error", (error) => process.emitWarning(`Deferred SQLite index worker failed: ${String(error)}`));
    worker.on("exit", () => {
      if (indexMigrations.get(key) === state) indexMigrations.delete(key);
      state.listeners.clear();
      state.resolveCompletion();
    });
    worker.unref();
  }
  all(table: Table): Row[] {
    const startedAt = performance.now();
    const rawRows = this.db
      .prepare(`SELECT data FROM ${this.check(table)} ORDER BY rowid`)
      .all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map((x) => JSON.parse(x.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `all.${table}`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return table === "accounts" ? rows.filter(row => !row.deleted) : rows;
  }
  seriesPage(limit: number, cursor?: number): { items: Row[]; nextCursor: number | null } {
    const startedAt = performance.now();
    const rawRows = (cursor === undefined
      ? this.prepare("SELECT rowid AS cursor, data FROM series ORDER BY rowid ASC LIMIT ?").all(limit + 1)
      : this.prepare("SELECT rowid AS cursor, data FROM series WHERE rowid > ? ORDER BY rowid ASC LIMIT ?").all(cursor, limit + 1)) as { cursor: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const selected = rawRows.slice(0, limit);
    const jsonStartedAt = performance.now();
    const items = selected.map(row => JSON.parse(row.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "series.page", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return { items, nextCursor: rawRows.length > limit ? selected.at(-1)?.cursor ?? null : null };
  }
  unitsNeedingRecovery(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM units INDEXED BY units_recovery_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN
        ('COMMITTING','READY','PREPARING','UPLOADING','UPLOADED','RETRY_WAIT')
      ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "units.needing-recovery", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  unitsForBindingRevocation(bindingId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM units INDEXED BY units_binding_revocable_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.bindingId') END=?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END NOT IN
            ('SUBMITTED','SUBMISSION_UNKNOWN','CANCELLED'))
      ORDER BY rowid`).all(bindingId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "units.for-binding-revocation", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  tmeUiaUnits(batchId?: string): Row[] {
    const startedAt = performance.now();
    const batchExpression = "CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END";
    const kindExpression = "CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END";
    const query = batchId
      ? this.prepare(`SELECT data FROM units INDEXED BY units_tme_batch_idx
          WHERE ${kindExpression}='tme_uia' AND ${batchExpression}=? ORDER BY rowid`)
      : this.prepare(`SELECT data FROM units INDEXED BY units_tme_batch_idx
          WHERE ${kindExpression}='tme_uia' ORDER BY rowid`);
    const rawRows = (batchId ? query.all(batchId) : query.all()) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: batchId ? "units.tme-uia.for-batch" : "units.tme-uia.all", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  accountLocalArtistsByAccount(accountId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM accountLocalArtists INDEXED BY account_local_artists_account_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountId') END=? ORDER BY rowid`).all(accountId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "account-local-artists.for-account", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  lyricWritingJobsByState(state: "ready" | "dispatching"): Row[] {
    const startedAt = performance.now();
    const rawRows = (["lyricJobs", "inspirationJobs"] as const).flatMap(table => {
      const index = table === "lyricJobs"
        ? state === "ready" ? "lyric_jobs_ready_idx" : "lyric_jobs_dispatching_idx"
        : state === "ready" ? "inspiration_jobs_ready_idx" : "inspiration_jobs_dispatching_idx";
      return this.prepare("SELECT data FROM " + table + " INDEXED BY " + index +
        " WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='" + state + "' ORDER BY rowid")
        .all() as { data: string }[];
    });
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "lyric-writing.jobs-by-state." + state, operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  lyricWritingJobsPage(limit: number, cursor: LyricJobHistoryCursor | null): LyricWritingJobPage {
    const startedAt = performance.now();
    const tableOrder = { inspirationJobs: 0, lyricJobs: 1 } as const;
    const rawRows = (["lyricJobs", "inspirationJobs"] as const).flatMap(table => {
      const rank = tableOrder[table];
      const index = table === "lyricJobs" ? "lyric_jobs_created_at_idx" : "inspiration_jobs_created_at_idx";
      const createdAt = "CASE WHEN json_valid(data) THEN json_extract(data, '$.createdAt') END";
      let after = "";
      let params: (string | number)[] = [];
      if (cursor) {
        const cursorRank = tableOrder[cursor.table];
        if (rank < cursorRank) {
          after = " AND " + createdAt + " < ?";
          params = [cursor.createdAt];
        } else if (rank > cursorRank) {
          after = " AND " + createdAt + " <= ?";
          params = [cursor.createdAt];
        } else {
          after = " AND (" + createdAt + " < ? OR (" + createdAt + " = ? AND rowid < ?))";
          params = [cursor.createdAt, cursor.createdAt, cursor.rowId];
        }
      }
      const sql = "SELECT data, rowid AS rowId, " + createdAt + " AS createdAt FROM " + table +
        " INDEXED BY " + index + " WHERE " + createdAt + " IS NOT NULL" + after +
        " ORDER BY " + createdAt + " DESC, rowid DESC LIMIT ?";
      const rows = this.prepare(sql).all(...params, limit + 1) as { data: string; rowId: number; createdAt: string }[];
      return rows.map(row => ({ ...row, table }));
    });
    rawRows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) ||
      tableOrder[a.table] - tableOrder[b.table] || b.rowId - a.rowId);
    const hasMore = rawRows.length > limit;
    const selected = rawRows.slice(0, limit);
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = selected.map(row => ({
      job: JSON.parse(row.data),
      cursor: { createdAt: row.createdAt, table: row.table, rowId: row.rowId },
    }));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "lyric-writing.jobs-page", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return { rows, hasMore, nextCursor: hasMore ? rows.at(-1)?.cursor ?? null : null };
  }
  enabledLegacySchedulePlans(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM plans INDEXED BY plans_legacy_enabled_schedule_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.enabled') END=1 ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plans.legacy-schedule-enabled", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  submittedUserReportUnits(fanqieAccountId?: string): Row[] {
    const startedAt = performance.now();
    const fanqieScope = fanqieAccountId === undefined ? "" : `AND EXISTS (
      SELECT 1 FROM json_each(units.data, '$.destinations') AS destination
      WHERE CASE WHEN destination.type='object' THEN json_extract(destination.value, '$.target')='fanqie'
        AND COALESCE(json_extract(destination.value, '$.accountId'), json_extract(units.data, '$.accountId'))=? END
    )`;
    const rawRows = this.prepare(`SELECT data FROM units INDEXED BY units_submitted_user_report_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.remoteOutcome') END='submitted'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.receipt.source') END='user_report'
        ${fanqieScope}
      ORDER BY rowid`).all(...(fanqieAccountId === undefined ? [] : [fanqieAccountId])) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "units.submitted-user-report", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  private decodeOperationRows(name: string, rawRows: { data: string }[], startedAt: number, sqlMs: number) {
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  operationByKey(operationKey: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare("SELECT data FROM operations WHERE operationKey=? LIMIT 1").get(operationKey) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "operations.by-key", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  operationByEvidenceId(evidenceId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM operations INDEXED BY operations_evidence_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.result.evidenceId') END=? ORDER BY rowid LIMIT 1`).get(evidenceId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "operations.by-evidence-id", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  operationsByKind(kind: string, state?: string): Row[] {
    const startedAt = performance.now();
    const rawRows = state === undefined
      ? this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_idx
          WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=? ORDER BY rowid`).all(kind) as { data: string }[]
      : this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_state_idx
          WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=?
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END=? ORDER BY rowid`).all(kind, state) as { data: string }[];
    return this.decodeOperationRows(`operations.${kind}${state ? `.state-${state}` : ""}`, rawRows, startedAt, performance.now() - startedAt);
  }
  operationsByKindStates(kind: string, states: string[]): Row[] {
    const uniqueStates = [...new Set(states)];
    if (!uniqueStates.length) return [];
    const startedAt = performance.now();
    const placeholders = uniqueStates.map(() => "?").join(",");
    const rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN (${placeholders}) ORDER BY rowid`).all(kind, ...uniqueStates) as { data: string }[];
    return this.decodeOperationRows(`operations.${kind}.states`, rawRows, startedAt, performance.now() - startedAt);
  }
  operationsWithUnsettledRisk(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_unsettled_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown' ORDER BY rowid`).all() as { data: string }[];
    return this.decodeOperationRows("operations.unsettled-risk", rawRows, startedAt, performance.now() - startedAt);
  }
  operationByKindRequest(kind: string, requestId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_request_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.requestId') END=? ORDER BY rowid LIMIT 1`).get(kind, requestId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `operations.${kind}.by-request`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  musicOperationsByDraft(draftId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_draft_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='music'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END=? ORDER BY rowid`).all(draftId) as { data: string }[];
    return this.decodeOperationRows("operations.music.by-draft", rawRows, startedAt, performance.now() - startedAt);
  }
  candidatesByDraft(draftId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM candidates INDEXED BY candidates_draft_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END=? ORDER BY rowid`).all(draftId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "candidates.by-draft", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  textCandidateByItemKey(itemKey: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare("SELECT data FROM textCandidates WHERE itemKey=? LIMIT 1").get(itemKey) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "text-candidates.by-item-key", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  textCandidatesByInboxExternalItem(channelId: string, externalItemId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM textCandidates INDEXED BY text_candidates_inbox_identity_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.source.channelId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.externalItemId') END=? ORDER BY rowid`).all(channelId, externalItemId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(raw => JSON.parse(raw.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "text-candidates.inbox-by-external-item", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  textCandidatesPage(input: { currentOnly?: boolean; query?: string; before?: number; limit?: number }) {
    const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 50)));
    const where = ["json_valid(candidate.data)"];
    const params: Array<string | number | null> = [];
    if (input.currentOnly !== false) {
      where.push("CASE WHEN json_valid(candidate.data) THEN json_extract(candidate.data, '$.isCurrent') END=1");
    }
    if (input.before !== undefined) {
      where.push("candidate.rowid < ?");
      params.push(input.before);
    }
    const query = (input.query ?? "").trim().toLocaleLowerCase();
    if (query) {
      const escaped = query.replace(/[\\%_]/gu, "\\$&");
      const pattern = `%${escaped}%`;
      where.push(`(
        lower(CASE WHEN json_valid(candidate.data) THEN json_extract(candidate.data, '$.externalItemId') END) LIKE ? ESCAPE '\\'
        OR lower(CASE WHEN json_valid(draft.data) THEN json_extract(draft.data, '$.draft.title') END) LIKE ? ESCAPE '\\'
      )`);
      params.push(pattern, pattern);
    }
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT candidate.rowid AS cursor, candidate.data AS candidateData,
        CASE WHEN json_valid(draft.data) THEN draft.data ELSE NULL END AS draftData
      FROM textCandidates AS candidate${input.currentOnly !== false ? " INDEXED BY text_candidates_current_page_idx" : ""}
      LEFT JOIN drafts AS draft ON draft.id=CASE WHEN json_valid(candidate.data) THEN json_extract(candidate.data, '$.draftId') END
      WHERE ${where.join(" AND ")} ORDER BY candidate.rowid DESC LIMIT ?`)
      .all(...params, limit + 1) as { cursor: number; candidateData: string; draftData: string | null }[];
    const sqlMs = performance.now() - startedAt;
    const selected = rawRows.slice(0, limit);
    const jsonStartedAt = performance.now();
    const items = selected.map(row => {
      const candidate = JSON.parse(row.candidateData) as Row;
      const draftRow = row.draftData ? JSON.parse(row.draftData) as Row : null;
      return { ...candidate, draft: draftRow?.draft ?? null };
    });
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "text-candidates.page", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return {
      items,
      nextCursor: rawRows.length > limit ? selected.at(-1)?.cursor ?? null : null,
    };
  }
  textCandidatesReadyForInboxEvaluation(artistId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM textCandidates INDEXED BY text_candidates_inbox_eval_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.artistId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.isCurrent') END=1
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.lineageState') END='complete'
        AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.localCheck.status') END, '')!='failed'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.evaluation.runId') END IS NULL
      ORDER BY rowid`).all(artistId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(raw => JSON.parse(raw.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "text-candidates.ready-for-inbox-evaluation", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  evaluationByDraftPairHash(draftId: string, pairHash: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM evaluations INDEXED BY evaluations_draft_pair_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.pairHash') END=? ORDER BY rowid LIMIT 1`).get(draftId, pairHash) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "evaluations.by-draft-pair", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  workflowLedgerByOperationIds(operationIds: readonly string[]): Row[] {
    const ids = [...new Set(operationIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!ids.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM workflowLedger INDEXED BY workflow_ledger_operation_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.operationId') END
        IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify(ids)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(raw => JSON.parse(raw.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "workflow-ledger.by-operation-ids", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  workflowLedgerByDateUnit(date: string, unit: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM workflowLedger INDEXED BY workflow_ledger_date_unit_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.date') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END=? ORDER BY rowid`).all(date, unit) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(raw => JSON.parse(raw.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "workflow-ledger.by-date-unit", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  workflowLedgerByBudget(budgetScope: string, date: string, unit: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM workflowLedger INDEXED BY workflow_ledger_budget_idx
      WHERE COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END,
          CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END)=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.date') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END=? ORDER BY rowid`).all(budgetScope, date, unit) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(raw => JSON.parse(raw.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "workflow-ledger.by-budget", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  candidateByOutputIdentity(outputIdentity: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare("SELECT data FROM candidates WHERE outputIdentity=? LIMIT 1").get(outputIdentity) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "candidates.by-output-identity", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  candidateByOperationOutput(operationId: string, providerOutputId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM candidates INDEXED BY candidates_operation_output_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.operationId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.providerOutputId') END=?
      ORDER BY rowid LIMIT 1`).get(operationId, providerOutputId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "candidates.by-operation-output", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  candidatesByOperation(operationId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM candidates INDEXED BY candidates_operation_output_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.operationId') END=? ORDER BY rowid`).all(operationId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "candidates.by-operation", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  candidatesBySeries(seriesId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM candidates INDEXED BY candidates_series_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesId') END=? ORDER BY rowid`).all(seriesId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "candidates.by-series", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  candidatesForSelectionSiblings(draftId: string, seriesId: string | null, seriesBaseRevision: number): Row[] {
    const startedAt = performance.now();
    const rowsById = new Map(this.candidatesByDraft(draftId).map(row => [row.id, row]));
    let sqlMs = 0;
    let jsonMs = 0;
    if (seriesId) {
      const queryStartedAt = performance.now();
      const rawRows = this.prepare(`SELECT candidates.data FROM drafts INDEXED BY drafts_series_revision_idx
        JOIN candidates INDEXED BY candidates_draft_idx
          ON CASE WHEN json_valid(candidates.data) THEN json_extract(candidates.data, '$.draftId') END=drafts.id
        WHERE CASE WHEN json_valid(drafts.data) THEN json_extract(drafts.data, '$.seriesId') END=?
          AND COALESCE(CASE WHEN json_valid(drafts.data) THEN json_extract(drafts.data, '$.seriesBaseRevision') END, 0)=?
        ORDER BY candidates.rowid`).all(seriesId, seriesBaseRevision) as { data: string }[];
      sqlMs = performance.now() - queryStartedAt;
      const jsonStartedAt = performance.now();
      for (const raw of rawRows) {
        const row = JSON.parse(raw.data) as Row;
        rowsById.set(row.id, row);
      }
      jsonMs = performance.now() - jsonStartedAt;
    }
    const rows = [...rowsById.values()];
    this.reportQuery({ name: "candidates.selection-siblings", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  candidatesPendingSelection(planId: string, seriesId: string | null, seriesBaseRevision = 0): Row[] {
    const startedAt = performance.now();
    const rowsById = new Map<string, Row>();
    const states = "'ready','pending','downloading','download_failed'";
    const common = `CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN (${states})
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.selectedAt') END IS NULL
      AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.selectionDisposition') END, '')!='superseded'
      ${seriesId ? `AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END IS NULL OR COALESCE((
        SELECT CASE WHEN json_valid(drafts.data) THEN json_extract(drafts.data, '$.seriesBaseRevision') END
        FROM drafts WHERE drafts.id=CASE WHEN json_valid(candidates.data) THEN json_extract(candidates.data, '$.draftId') END
      ), 0)>=?)` : ""}`;
    let sqlMs = 0;
    let jsonMs = 0;
    const planStartedAt = performance.now();
    const planRows = this.prepare(`SELECT data FROM candidates INDEXED BY candidates_plan_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END=? AND ${common} ORDER BY rowid`).all(planId, ...(seriesId ? [seriesBaseRevision] : [])) as { data: string }[];
    sqlMs += performance.now() - planStartedAt;
    const planJsonStartedAt = performance.now();
    for (const raw of planRows) {
      const row = JSON.parse(raw.data) as Row;
      rowsById.set(row.id, row);
    }
    jsonMs += performance.now() - planJsonStartedAt;
    if (seriesId) {
      const seriesStartedAt = performance.now();
      const seriesRows = this.prepare(`SELECT data FROM candidates INDEXED BY candidates_series_state_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.seriesId') END=? AND ${common} ORDER BY rowid`).all(seriesId, seriesBaseRevision) as { data: string }[];
      sqlMs += performance.now() - seriesStartedAt;
      const seriesJsonStartedAt = performance.now();
      for (const raw of seriesRows) {
        const row = JSON.parse(raw.data) as Row;
        rowsById.set(row.id, row);
      }
      jsonMs += performance.now() - seriesJsonStartedAt;
    }
    const rows = [...rowsById.values()];
    this.reportQuery({ name: "candidates.pending-selection", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  selectionEventByRequestId(requestId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare("SELECT data FROM selectionEvents WHERE requestId=? LIMIT 1").get(requestId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "selection-events.by-request", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  occurrenceExists(occurrenceKey: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare("SELECT 1 FROM occurrences WHERE occurrenceKey=? LIMIT 1").get(occurrenceKey);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "occurrences.by-key", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  occurrencesWithRunsForPlanDate(planId: string, budgetDate: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM occurrences INDEXED BY occurrences_plan_budget_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetDate') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END IS NOT NULL ORDER BY rowid`).all(planId, budgetDate) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "occurrences.by-plan-date-with-run", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  hasRunningOccurrence(planId: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM occurrences INDEXED BY occurrences_plan_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='running' LIMIT 1`).get(planId);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "occurrences.has-running-for-plan", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  musicOperationsByAttempt(attemptId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_attempt_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='music'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.attemptId') END=? ORDER BY rowid`).all(attemptId) as { data: string }[];
    return this.decodeOperationRows("operations.music.by-attempt", rawRows, startedAt, performance.now() - startedAt);
  }
  productionFlowOperationsByRun(runId: string, taskType?: string): Row[] {
    const startedAt = performance.now();
    const rawRows = taskType === undefined
      ? this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_run_idx
          WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='production_flow'
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END=? ORDER BY rowid`).all(runId) as { data: string }[]
      : this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_run_task_idx
          WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='production_flow'
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END=?
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.taskType') END=? ORDER BY rowid`).all(runId, taskType) as { data: string }[];
    return this.decodeOperationRows("operations.production-flow.by-run", rawRows, startedAt, performance.now() - startedAt);
  }
  hasOperationsForBudget(unit: string, budgetScope: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_unit_budget_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END=? LIMIT 1`).get(unit, budgetScope)
      ?? this.prepare(`SELECT 1 FROM operations INDEXED BY operations_unit_plan_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END=?
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END=?
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END IS NULL LIMIT 1`).get(unit, budgetScope);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.by-budget", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  operationsByBudget(unit: string, budgetScope: string): Row[] {
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT data FROM operations INDEXED BY operations_unit_budget_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END=? ORDER BY rowid`).all(unit, budgetScope) as { data: string }[];
    const legacy = this.prepare(`SELECT data FROM operations INDEXED BY operations_unit_plan_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.unit') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.planId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.budgetScope') END IS NULL ORDER BY rowid`).all(unit, budgetScope) as { data: string }[];
    const byId = new Map<string, { data: string }>();
    for (const row of [...rows, ...legacy]) byId.set(JSON.parse(row.data).id, row);
    return this.decodeOperationRows("operations.by-budget", [...byId.values()], startedAt, performance.now() - startedAt);
  }
  hasProfileRiskOperation(profileId: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_account_risk_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END=?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') LIMIT 1`).get(profileId)
      ?? this.prepare(`SELECT 1 FROM operations INDEXED BY operations_profile_risk_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.profileId') END=?
          AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
            OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') LIMIT 1`).get(profileId);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.profile-risk", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  operationsForProfileRisk(profileId: string): Row[] {
    const startedAt = performance.now();
    const accountRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_account_risk_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END=?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') ORDER BY rowid`).all(profileId) as { data: string }[];
    const profileRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_profile_risk_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.profileId') END=?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') ORDER BY rowid`).all(profileId) as { data: string }[];
    const unique = new Map<string, { data: string }>();
    for (const row of [...accountRows, ...profileRows]) unique.set(JSON.parse(row.data).id, row);
    return this.decodeOperationRows("operations.profile-risk", [...unique.values()], startedAt, performance.now() - startedAt);
  }
  hasProfileDispatchingOperation(profileId: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_account_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching' LIMIT 1`).get(profileId)
      ?? this.prepare(`SELECT 1 FROM operations INDEXED BY operations_profile_state_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.profileId') END=?
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching' LIMIT 1`).get(profileId);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.profile-dispatching", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  hasAccountProviderRiskOperation(provider: string, accountRef: string, kind?: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_provider_risk_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.provider') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END=?
        AND (? IS NULL OR CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=?)
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') LIMIT 1`).get(provider, accountRef, kind ?? null, kind ?? null);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.account-provider-risk", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  hasAccountProviderDispatchingOperation(provider: string, accountRef: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_provider_account_state_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.provider') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.accountRef') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching' LIMIT 1`).get(provider, accountRef);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.account-provider-dispatching", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  musicOperationsBySongIds(songIds: string[]): Row[] {
    if (songIds.length !== 2) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_kind_song_ids_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='music'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.songIds[0]') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.songIds[1]') END=? ORDER BY rowid`).all(songIds[0], songIds[1]) as { data: string }[];
    return this.decodeOperationRows("operations.music.by-song-ids", rawRows, startedAt, performance.now() - startedAt);
  }
  hasTmeOperationForWork(workId: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_work_kind_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END IN ('tme_ai_prepare','tme_ai_submission') LIMIT 1`).get(workId);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.tme.by-work", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  hasTmeSubmissionForWork(workId: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_work_kind_phase_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END='submit' LIMIT 1`).get(workId);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.tme-submission.by-work", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  operationsByTurnId(turnId: string, state?: string): Row[] {
    const startedAt = performance.now();
    const rawRows = state === "unknown"
      ? this.prepare(`SELECT data FROM operations INDEXED BY operations_turn_unknown_idx
          WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.turnId') END=?
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown' ORDER BY rowid`).all(turnId) as { data: string }[]
      : this.prepare(`SELECT data FROM operations WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.turnId') END=? ORDER BY rowid`).all(turnId) as { data: string }[];
    return this.decodeOperationRows("operations.by-turn", rawRows, startedAt, performance.now() - startedAt);
  }
  hasProviderRiskOperation(provider: string | null | undefined): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_provider_risk_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.provider') END IS ?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') LIMIT 1`).get(provider ?? null);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.provider-risk", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  dispatchingOperations(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_dispatching_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching' ORDER BY rowid`).all() as { data: string }[];
    return this.decodeOperationRows("operations.dispatching", rawRows, startedAt, performance.now() - startedAt);
  }
  tmeAiOperationsByJob(kind: "tme_ai_submission" | "tme_ai_prepare", jobId: string, phase?: string): Row[] {
    const startedAt = performance.now();
    let rawRows: { data: string }[];
    if (kind === "tme_ai_submission") {
      const query = this.prepare(`SELECT data FROM operations INDEXED BY operations_tme_submission_job_phase_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.jobId') END=?
          AND (? IS NULL OR CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END=?) ORDER BY rowid`);
      rawRows = query.all(jobId, phase ?? null, phase ?? null) as { data: string }[];
    } else {
      rawRows = this.prepare(`SELECT data FROM operations INDEXED BY operations_tme_prepare_job_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_prepare'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.jobId') END=? ORDER BY rowid`)
        .all(jobId) as { data: string }[];
    }
    return this.decodeOperationRows(`operations.${kind}.by-job`, rawRows, startedAt, performance.now() - startedAt);
  }
  hasTmeSubmissionForFamily(familyKey: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_tme_submission_family_phase_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.familyKey') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END='submit' LIMIT 1`).get(familyKey);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.tme-submission.by-family", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  hasTmeSubmissionForAudioSha(audioSha: string): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM operations INDEXED BY operations_tme_submission_audio_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END='submit'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.receiptScope.sourceAudioSha') END=? LIMIT 1`).get(audioSha);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "operations.tme-submission.by-audio-sha", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  count(table: Table) {
    const startedAt = performance.now();
    const result = this.prepare(`SELECT count(*) AS total FROM ${this.check(table)}`).get() as { total: number };
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: `count.${table}`, operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: result.total });
    return result.total;
  }
  hasAny(table: Table): boolean {
    const startedAt = performance.now();
    const found = this.prepare(`SELECT 1 FROM ${this.check(table)} LIMIT 1`).get();
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: `has-any.${table}`, operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  latest(table: Table, limit: number) {
    const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM ${this.check(table)} ORDER BY rowid DESC LIMIT ?`).all(boundedLimit) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `latest.${table}`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return table === "accounts" ? rows.filter(row => !row.deleted) : rows;
  }
  batchBySnapshotHash(snapshotHash: string): Row | undefined {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM batches INDEXED BY batches_snapshot_hash_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.snapshotHash') END=? ORDER BY rowid LIMIT 1`).get(snapshotHash) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw && JSON.parse(raw.data);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "batches.by-snapshot-hash", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: Number(!!row) });
    return row;
  }
  runningBatches(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM batches INDEXED BY batches_running_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='RUNNING'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.paused') END IS NOT 1 ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "batches.running", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  rowsForBatch(table: "units" | "targets", batchId: string) {
    const index = table === "units" ? "units_batch_json_idx" : "targets_batch_json_idx";
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM ${this.check(table)} INDEXED BY ${index}
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END=? ORDER BY rowid`).all(batchId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `${table}.for-batch`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  claimByKey(claimKey: string): Row | undefined {
    const startedAt = performance.now();
    const raw = this.prepare("SELECT data FROM claims WHERE claimKey=? ORDER BY rowid LIMIT 1").get(claimKey) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw && JSON.parse(raw.data);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "claims.by-key", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: Number(!!row) });
    return row;
  }
  targetsForUnit(unitId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM targets INDEXED BY targets_unit_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.unitId') END=? ORDER BY rowid`).all(unitId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "targets.for-unit", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  exceptionsByEntityId(entityId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM exceptions INDEXED BY exceptions_entity_code_scope_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.entityId') END=? ORDER BY rowid`).all(entityId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "exceptions.by-entity", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  bucketByScope(kind: string, scope: string, date: string, timezone: string): Row | undefined {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM buckets INDEXED BY buckets_identity_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.scope') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.date') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.timezone') END=?
      ORDER BY rowid LIMIT 1`).get(kind, scope, date, timezone) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const row: Row | undefined = raw && JSON.parse(raw.data);
    const durationMs = performance.now() - startedAt;
    this.reportQuery({ name: "buckets.by-scope", operation: "read", durationMs, sqlMs, jsonMs: durationMs - sqlMs, rows: +!!row });
    return row;
  }
  ledgerForBuckets(bucketIds: readonly string[]): Row[] {
    if (!bucketIds.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM ledger INDEXED BY ledger_bucket_idx
      WHERE bucketId IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify(bucketIds)) as { data: string }[];
    return this.decodeOperationRows("ledger.by-buckets", rawRows, startedAt, performance.now() - startedAt);
  }
  ledgerForOperation(operationId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare("SELECT data FROM ledger INDEXED BY ledger_operation_idx WHERE operationId=? ORDER BY rowid")
      .all(operationId) as { data: string }[];
    return this.decodeOperationRows("ledger.by-operation", rawRows, startedAt, performance.now() - startedAt);
  }
  ledgerEventExists(eventKey: string) {
    const startedAt = performance.now();
    const found = !!this.prepare("SELECT 1 FROM ledger WHERE eventKey=? LIMIT 1").get(eventKey);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "ledger.event-exists", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: Number(found) });
    return found;
  }
  submissionBuckets() {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM buckets INDEXED BY buckets_kind_json_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END GLOB 'submission*' ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "buckets.submissions", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  activeCompletionCount() {
    const startedAt = performance.now();
    const row = this.prepare(`SELECT count(*) AS total FROM completions INDEXED BY completions_active_json_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.active') END=1`).get() as { total: number };
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "completions.active-count", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: row.total });
    return row.total;
  }
  unresolvedExceptions(limit: number) {
    const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM exceptions INDEXED BY exceptions_state_rowid_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END!='resolved'
      ORDER BY rowid DESC LIMIT ?`).all(boundedLimit) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "exceptions.recent-unresolved", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  unresolvedExceptionSummary() {
    const startedAt = performance.now();
    const total = this.prepare(`SELECT count(*) AS total FROM exceptions INDEXED BY exceptions_state_rowid_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END!='resolved'`).get() as { total: number };
    const rawRows = this.prepare(`SELECT data FROM exceptions INDEXED BY exceptions_state_rowid_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END!='resolved'
      ORDER BY rowid DESC LIMIT 3`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const recent = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "exceptions.summary", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: recent.length + 1 });
    return { total: total.total, recent };
  }
  byIds(table: Table, ids: readonly string[]): Row[] {
    const uniqueIds = [...new Set(ids.filter(id => typeof id === "string" && id.length > 0))];
    if (uniqueIds.length === 0) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(
      `SELECT data FROM ${this.check(table)} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
    ).all(JSON.stringify(uniqueIds)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `ids.${table}`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return table === "accounts" ? rows.filter(row => !row.deleted) : rows;
  }
  bindingsForArtist(artistId: string) {
    const startedAt = performance.now();
    const rawRows = this.prepare("SELECT data FROM bindings INDEXED BY bindings_artist_idx WHERE artistId=? ORDER BY rowid").all(artistId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "bindings.for-artist", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  bindingsForAccountAndArtist(accountId: string, artistId: string) {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM bindings INDEXED BY bindings_account_idx
      WHERE accountId=? AND artistId=? ORDER BY rowid`).all(accountId, artistId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "bindings.for-account-artist", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  revisionsForWork(workId: string) {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM revisions INDEXED BY revisions_work_idx
      WHERE workId=? ORDER BY rowid`).all(workId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "revisions.for-work", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  workByExactTitle(title: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM works INDEXED BY works_title_exact_idx
      WHERE json_extract(data, '$.title')=? ORDER BY rowid LIMIT 1`).get(title) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "works.by-exact-title", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: raw ? 1 : 0 });
    return row;
  }
  workTitleExistsNormalized(title: string) {
    const titleKey = normalizedWorkTitle(title);
    if (!titleKey) return false;
    const startedAt = performance.now();
    const indexed = this.prepare(`SELECT 1 FROM works_title_keys INDEXED BY works_title_key_idx WHERE titleKey=? LIMIT 1`).get(titleKey);
    let sqlMs = performance.now() - startedAt;
    let jsonMs = 0;
    let found = !!indexed;
    if (!found) {
      const state = this.prepare("SELECT lastRowId,complete FROM works_title_meta WHERE id=1").get() as { lastRowId: number; complete: number };
      if (!state.complete) {
        const fallbackStartedAt = performance.now();
        const rows = this.prepare("SELECT data FROM works WHERE rowid>? ORDER BY rowid").all(state.lastRowId) as { data: string }[];
        sqlMs += performance.now() - fallbackStartedAt;
        const parseStartedAt = performance.now();
        found = rows.some(row => normalizedWorkTitle(JSON.parse(row.data).title ?? "") === titleKey);
        jsonMs += performance.now() - parseStartedAt;
      }
    }
    this.reportQuery({ name: "works.title-key-exists", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: found ? 1 : 0 });
    return found;
  }
  assetBySha256(sha256: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM assets INDEXED BY assets_sha256_idx
      WHERE json_extract(data, '$.sha256')=? ORDER BY rowid LIMIT 1`).get(sha256) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "asset.by-sha256", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: raw ? 1 : 0 });
    return row;
  }
  assetsBySha256(sha256: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM assets INDEXED BY assets_sha256_idx
      WHERE json_extract(data, '$.sha256')=? ORDER BY rowid`).all(sha256) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "assets.by-sha256", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  assetByDerivedKey(derivedKey: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM assets INDEXED BY assets_derived_key_idx
      WHERE json_extract(data, '$.derivedKey')=? ORDER BY rowid LIMIT 1`).get(derivedKey) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "asset.by-derived-key", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: raw ? 1 : 0 });
    return row;
  }
  assetsByDerivedKey(derivedKey: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM assets INDEXED BY assets_derived_key_idx
      WHERE json_extract(data, '$.derivedKey')=? ORDER BY rowid`).all(derivedKey) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "assets.by-derived-key", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  assetsByIds(ids: readonly string[]) { return this.byIds("assets", ids); }
  assetsPage(input: { kind: "audio" | "image" | "video" | "document"; limit: number; before?: number }) {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT rowid AS cursor, data FROM assets INDEXED BY assets_kind_idx
      WHERE json_extract(data, '$.kind')=? AND (? IS NULL OR rowid < ?)
      ORDER BY rowid DESC LIMIT ?`).all(input.kind, input.before ?? null, input.before ?? null, input.limit + 1) as { cursor: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const selected = rawRows.slice(0, input.limit);
    const jsonStartedAt = performance.now();
    const items = selected.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "assets.page", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return { items, nextCursor: rawRows.length > input.limit ? selected.at(-1)?.cursor ?? null : null };
  }
  workByMaterialJobId(jobId: string): Row | null {
    return this.oneWorkByIndexedJsonField("works_material_job_idx", "materialGenerationJobId", jobId, "works.by-material-job");
  }
  workByProductionRunId(runId: string): Row | null {
    return this.oneWorkByIndexedJsonField("works_production_run_idx", "productionFlowRunId", runId, "works.by-production-run");
  }
  workHasCoverSha256(sha256: string, excludeWorkId: string, includeAlternate: boolean) {
    const startedAt = performance.now();
    const alternateClause = includeAlternate
      ? "OR json_extract(works.data, '$.assets.cover_B') IN (SELECT id FROM assets INDEXED BY assets_sha256_idx WHERE json_extract(data, '$.sha256')=?)"
      : "";
    const params = includeAlternate ? [excludeWorkId, sha256, sha256] : [excludeWorkId, sha256];
    const found = this.prepare(`SELECT 1 FROM works WHERE id<>? AND (
      json_extract(works.data, '$.assets.cover') IN (SELECT id FROM assets INDEXED BY assets_sha256_idx WHERE json_extract(data, '$.sha256')=?)
      ${alternateClause}) LIMIT 1`).get(...params);
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "works.has-cover-sha256", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: found ? 1 : 0 });
    return !!found;
  }
  private oneWorkByIndexedJsonField(index: "works_material_job_idx" | "works_production_run_idx", field: "materialGenerationJobId" | "productionFlowRunId", value: string, name: string) {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM works INDEXED BY ${index}
      WHERE json_extract(data, '$.${field}')=? ORDER BY rowid LIMIT 1`).get(value) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: raw ? 1 : 0 });
    return row;
  }
  workPage(input: { limit: number; before?: number; artistId?: string; query?: string; audioOnly?: boolean }) {
    const where = ["rowid > 0"];
    const params: Array<string | number> = [];
    const matchParams: Array<string | number> = [];
    if (input.before !== undefined) { where.push("rowid < ?"); params.push(input.before); }
    if (input.artistId) {
      where.push("(artistId = ? OR CASE WHEN json_valid(data) THEN json_extract(data, '$.artistId') END = ?)");
      params.push(input.artistId, input.artistId);
    }
    if (input.audioOnly) {
      where.push(`(CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_A') END IS NOT NULL
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_B') END IS NOT NULL)`);
    }
    const query = input.query?.trim();
    const queryChars = query ? [...query] : [];
    const shortIndexedQuery = !!query && queryChars.length < 3 && queryChars.length > 0
      && queryChars.every(char => /^[\p{L}\p{N}]$/u.test(char)) && this.workSearchEnabled;
    const indexedQuery = !!query && queryChars.length >= 3 && this.workSearchEnabled;
    let matchRowsSql = "";
    if (query && (indexedQuery || shortIndexedQuery)) {
      const state = this.prepare("SELECT complete, lastRowId FROM work_search_meta WHERE id=1").get() as { complete: number; lastRowId: number };
      const phrase = `"${query.replaceAll('"', '""')}"`;
      const searchTable = shortIndexedQuery ? "works_search_short" : "works_search";
      const searchTerm = shortIndexedQuery ? `"${query.replaceAll('"', '""').toLocaleLowerCase()}"` : phrase;
      if (state.complete) {
        matchRowsSql = `SELECT rowid FROM ${searchTable} WHERE ${searchTable} MATCH ?`;
        matchParams.push(searchTerm);
      } else if (state.lastRowId > 0) {
        const pattern = `%${query.toLocaleLowerCase()}%`;
        matchRowsSql = `SELECT rowid FROM ${searchTable} WHERE ${searchTable} MATCH ? AND rowid <= ?
          UNION ALL
          SELECT rowid FROM works WHERE rowid > ? AND
            (lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.title') END) LIKE ?
            OR lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.alternateTitle') END) LIKE ?)`;
        matchParams.push(searchTerm, state.lastRowId, state.lastRowId, pattern, pattern);
      } else {
        where.push(`(lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.title') END) LIKE ?
          OR lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.alternateTitle') END) LIKE ?)`);
        const pattern = `%${query.toLocaleLowerCase()}%`;
        params.push(pattern, pattern);
      }
    } else if (query) {
      where.push(`(lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.title') END) LIKE ?
        OR lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.alternateTitle') END) LIKE ?)`);
      const pattern = `%${query.toLocaleLowerCase()}%`;
      params.push(pattern, pattern);
    }
    const startedAt = performance.now();
    const finalWhere = matchRowsSql ? where.map(clause => clause.replace(/\browid\b/gu, "works.rowid")) : where;
    const sql = matchRowsSql
      ? `WITH matched_rows(rowid) AS (${matchRowsSql})
        SELECT works.rowid AS cursor, works.data FROM matched_rows JOIN works ON works.rowid=matched_rows.rowid
        WHERE ${finalWhere.join(" AND ")} ORDER BY works.rowid DESC LIMIT ?`
      : `SELECT rowid AS cursor, data FROM works
        WHERE ${where.join(" AND ")} ORDER BY rowid DESC LIMIT ?`;
    const rawRows = this.prepare(sql).all(...(matchRowsSql ? [...matchParams, ...params] : params), input.limit + 1) as { cursor: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const selected = rawRows.slice(0, input.limit);
    const jsonStartedAt = performance.now();
    const items = selected.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "works.page", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return { items, nextCursor: rawRows.length > input.limit ? selected.at(-1)?.cursor ?? null : null };
  }
  async waitForWorkSearchIndex() {
    await this.workSearchBackfillPromise;
    await this.workTitleBackfillPromise;
  }
  workSummary() {
    const startedAt = performance.now();
    const counts = this.prepare(`SELECT count(*) AS total,
      (SELECT count(*) FROM works INDEXED BY works_audio_a_idx
        WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.assets.audio_A') END IS NOT NULL) AS audioA
      FROM works`).get() as { total: number; audioA: number };
    const sqlMs = performance.now() - startedAt;
    const recentStartedAt = performance.now();
    const rawRows = this.prepare("SELECT data FROM works ORDER BY rowid DESC LIMIT 3").all() as { data: string }[];
    const recentSqlMs = performance.now() - recentStartedAt;
    const jsonStartedAt = performance.now();
    const recent = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "works.summary", operation: "read", durationMs: performance.now() - startedAt, sqlMs: sqlMs + recentSqlMs, jsonMs, rows: recent.length + 1 });
    return { ...counts, recent };
  }
  runForWork(workId: string): Row | null {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM runs INDEXED BY runs_work_id_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END = ?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END != 'succeeded')
      ORDER BY rowid LIMIT 1`).all(workId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = rawRows[0] ? JSON.parse(rawRows[0].data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "runs.for-work", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rawRows.length });
    return row;
  }
  firstRunForWork(workId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM runs INDEXED BY runs_work_id_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END=?
      ORDER BY rowid LIMIT 1`).get(workId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "runs.first-for-work", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  runsByWork(workId: string, excludeSucceeded = false): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM runs INDEXED BY runs_work_id_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END=?
        ${excludeSucceeded ? `AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END!='succeeded')` : ""}
      ORDER BY rowid`).all(workId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "runs.by-work", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  stepsByRunId(runId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM steps INDEXED BY steps_run_id_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.runId') END=? ORDER BY rowid`).all(runId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "steps.by-run", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  exceptionsByEntityCode(entityId: string, code: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM exceptions INDEXED BY exceptions_entity_code_scope_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.entityId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.code') END=? ORDER BY rowid`).all(entityId, code) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "exceptions.by-entity-code", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  activeExceptionForScope(kind: string, entityId: string, code: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM exceptions INDEXED BY exceptions_entity_code_scope_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.entityId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.code') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END=?
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END!='resolved')
      ORDER BY rowid LIMIT 1`).get(entityId, code, kind) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "exceptions.active-by-scope", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  completionForWorkPlan(workId: string, planKey: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM completions INDEXED BY completions_work_plan_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.planKey') END=?
      ORDER BY rowid LIMIT 1`).get(workId, planKey) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "completions.by-work-plan", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  legacyScheduleRunStatus(planId: string, date: string) {
    const startedAt = performance.now();
    const row = this.prepare(`SELECT
      EXISTS(SELECT 1 FROM runs WHERE planId=? AND date=? LIMIT 1) AS scheduled,
      EXISTS(SELECT 1 FROM runs INDEXED BY runs_legacy_active_plan_idx
        WHERE planId=?
          AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END, '') NOT IN ('succeeded','cancelled')
        LIMIT 1) AS active`).get(planId, date, planId) as { scheduled: number; active: number };
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "runs.legacy-schedule-status", operation: "read", durationMs: sqlMs,
      sqlMs, jsonMs: 0, rows: Number(row.scheduled) + Number(row.active) });
    return { scheduled: row.scheduled === 1, active: row.active === 1 };
  }
  changeVersion() {
    return this.databaseVersion(this.totalChanges());
  }
  restoreChangeVersion() {
    // Both backfills only update disposable search projections on this connection.
    return this.databaseVersion(this.totalChanges() - this.workIndexChanges);
  }
  private totalChanges() {
    return (this.prepare("SELECT total_changes() AS value").get() as { value: number }).value;
  }
  private databaseVersion(localChanges: number) {
    const external = this.db.pragma("data_version", { simple: true }) as number;
    return `${external}:${localChanges}`;
  }
  settingsByPrefix(prefix: string, filter?: { path: string; values: readonly string[] }): Row[] {
    if (filter?.values.length === 0) return [];
    const pattern = prefix.replace(/[\[*?]/g, char => `[${char}]`) + "*";
    const startedAt = performance.now();
    const rows = filter
      ? this.prepare(`SELECT data FROM settings WHERE id GLOB ?
          AND json_extract(data, ?) IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
          .all(pattern, filter.path, JSON.stringify(filter.values))
      : this.prepare("SELECT data FROM settings WHERE id GLOB ? ORDER BY rowid").all(pattern);
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const parsed = (rows as { data: string }[]).map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "prefix.settings", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: parsed.length });
    return parsed;
  }
  hasPlanDotRequests(): boolean {
    const startedAt = performance.now();
    // The settings primary-key index can answer this prefix existence check
    // without decoding historical requests or their associations.
    const found = !!this.prepare("SELECT 1 FROM settings WHERE id GLOB 'plan-dot:request:*' LIMIT 1").get();
    this.reportQuery({ name: "plan-dot.request-exists", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: performance.now() - startedAt, jsonMs: 0, rows: found ? 1 : 0 });
    return found;
  }
  productionFlowRunnableRuns(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_production_flow_runnable_run_idx
      WHERE ${productionFlowRunnableRunPredicate} ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "production-flow.runnable-runs", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  productionFlowEnabledPlans(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_production_flow_enabled_plan_idx
      WHERE ${productionFlowEnabledPlanPredicate} ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "production-flow.enabled-plans", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  productionFlowRunByRequestId(requestId: string): Row | undefined {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY settings_production_flow_run_request_idx
      WHERE id GLOB 'production-flow:run:*' AND ${productionFlowRunTextField("requestId")}=?
      ORDER BY rowid LIMIT 1`).get(requestId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : undefined;
    this.reportQuery({ name: "production-flow.run-by-request", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: row ? 1 : 0 });
    return row;
  }
  productionFlowRunCountForDay(planId: string, budgetDate: string): number {
    const startedAt = performance.now();
    const row = this.prepare(`SELECT count(*) AS total FROM settings INDEXED BY settings_production_flow_run_day_idx
      WHERE id GLOB 'production-flow:run:*' AND ${productionFlowRunTextField("planId")}=?
        AND ${productionFlowRunTextField("budgetDate")}=?`).get(planId, budgetDate) as { total: number };
    this.reportQuery({ name: "production-flow.run-count-for-day", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: performance.now() - startedAt, jsonMs: 0, rows: 1 });
    return row.total;
  }
  lyricVersionsByWork(workId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_lyric_version_work_idx
      WHERE ${lyricVersionPredicate} AND ${lyricVersionWorkId}=? ORDER BY rowid`).all(workId) as { data: string }[];
    const decodedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    const finishedAt = performance.now();
    this.reportQuery({ name: "lyric-versions.by-work", operation: "read", durationMs: finishedAt - startedAt,
      sqlMs: decodedAt - startedAt, jsonMs: finishedAt - decodedAt, rows: rows.length });
    return rows;
  }
  planCenterCreationPlans(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_center_creation_plan_idx
      WHERE id GLOB 'plan-center:plan:*'
        AND CASE WHEN json_valid(data) THEN json_type(data, '$.value.creationDraft') END='object'
      ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "plan-center.creation-plans", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  latestPlanCenterCreationRuns(planIds: readonly string[]): Row[] {
    const ids = [...new Set(planIds)];
    if (!ids.length) return [];
    const startedAt = performance.now();
    const query = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_center_creation_run_idx
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.snapshot.material.source') END='creation'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=?
      ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC, rowid DESC
      LIMIT 1`);
    const rawRows = ids.flatMap(planId => {
      const row = query.get(planId) as { data: string } | undefined;
      return row ? [row] : [];
    });
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "plan-center.creation-latest-runs", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  waitingCoverInboxByPlanItems(itemIds: readonly string[]): Row[] {
    const ids = [...new Set(itemIds)];
    if (!ids.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_cover_inbox_waiting_item_idx
      WHERE id GLOB 'cover-inbox:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planItemId') END IN (SELECT value FROM json_each(?))
      ORDER BY rowid`).all(JSON.stringify(ids)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "cover-inbox.waiting-by-plan-items", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  inboxReceiptScanEndRowId(): number {
    const row = this.prepare('SELECT COALESCE(max(rowid),0) AS rowId FROM inboxReceipts').get() as { rowId: number };
    return row.rowId;
  }
  inboxReceiptRowsForChannel(channelId: string, afterRowId: number, throughRowId: number, limit: number): { rowId: number; receipt: InboxReceipt }[] {
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT rowid AS rowId, data FROM inboxReceipts INDEXED BY inbox_receipts_channel_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END=?
        AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`).all(channelId, afterRowId, throughRowId, limit) as { rowId: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const decoded = rows.map(row => ({ rowId: row.rowId, receipt: JSON.parse(row.data).receipt as InboxReceipt }));
    const durationMs = performance.now() - startedAt;
    this.reportQuery({ name: 'inbox-receipts.channel-page', operation: 'read', durationMs, sqlMs, jsonMs: durationMs - sqlMs, rows: rows.length });
    return decoded;
  }
  inboxReceiptByBatch(channelId: string, batchId: string): InboxReceipt | null {
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT data FROM inboxReceipts INDEXED BY inbox_receipts_channel_batch_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.receipt.batchId') END=?
      ORDER BY rowid LIMIT 1`).all(channelId, batchId) as { data: string }[];
    return this.decodeOperationRows('inbox-receipts.by-batch', rows, startedAt, performance.now() - startedAt)[0]?.receipt ?? null;
  }
  dotDeliveryReceiptScanEndRowId(): number {
    const row = this.prepare('SELECT COALESCE(max(rowid),0) AS rowId FROM settings').get() as { rowId: number };
    return row.rowId;
  }
  dotDeliveryReceiptRows(channelId: string, workspaceId: string, afterRowId: number, throughRowId: number, limit: number): { rowId: number; row: Row }[] {
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT rowid AS rowId, data FROM settings INDEXED BY settings_dot_delivery_receipt_scope_idx
      WHERE id GLOB 'dot-delivery-receipt:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.workspaceId') END=?
        AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`).all(channelId, workspaceId, afterRowId, throughRowId, limit) as { rowId: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const decoded = rows.map(row => ({ rowId: row.rowId, row: JSON.parse(row.data) as Row }));
    const durationMs = performance.now() - startedAt;
    this.reportQuery({ name: 'dot-delivery-receipts.scope-page', operation: 'read', durationMs, sqlMs, jsonMs: durationMs - sqlMs, rows: rows.length });
    return decoded;
  }
  coverInboxWaitingIds(): string[] {
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT id FROM settings INDEXED BY settings_cover_inbox_waiting_idx
      WHERE id GLOB 'cover-inbox:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting'
      ORDER BY rowid`).all() as { id: string }[];
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: 'cover-inbox.waiting-ids', operation: 'read', durationMs: sqlMs, sqlMs, jsonMs: 0, rows: rows.length });
    return rows.map(row => row.id);
  }
  coverInboxDispatchingRows(): Row[] {
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT data FROM settings INDEXED BY settings_cover_inbox_dispatching_idx
      WHERE id GLOB 'cover-inbox:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.generation.state') END='dispatching'
      ORDER BY rowid`).all() as { data: string }[];
    return this.decodeOperationRows('cover-inbox.dispatching', rows, startedAt, performance.now() - startedAt);
  }
  coverInboxRows(scope: { state: 'waiting' } | { workId: string }): Row[] {
    const startedAt = performance.now();
    const byWork = "workId" in scope;
    const rawRows = (byWork
      ? this.prepare(`SELECT data FROM settings INDEXED BY settings_cover_inbox_work_idx
          WHERE id GLOB 'cover-inbox:*'
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END=?
          ORDER BY rowid`).all(scope.workId)
      : this.prepare(`SELECT data FROM settings INDEXED BY settings_cover_inbox_waiting_idx
          WHERE id GLOB 'cover-inbox:*'
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='waiting'
          ORDER BY rowid`).all()) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: byWork ? "cover-inbox.by-work" : "cover-inbox.waiting", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  planAlbumRowsByRunId(kind: "binding" | "operation", runId: string): Row[] {
    const config = kind === "binding"
      ? { idGlob: "plan-albums:v1:binding:*", path: "$.value.createdByRunId", index: "settings_plan_album_binding_run_idx" }
      : { idGlob: "plan-albums:v1:operation:*", path: "$.value.runId", index: "settings_plan_album_operation_run_idx" };
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY ${config.index}
      WHERE id GLOB '${config.idGlob}' AND CASE WHEN json_valid(data) THEN json_extract(data, '${config.path}') END=?
      ORDER BY rowid`).all(runId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: `plan-albums.${kind}-by-run`, operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  enabledPublicationTaskDefinitions(scope: "all" | "scheduled" = "all"): Row[] {
    const startedAt = performance.now();
    const onlyScheduled = scope === "scheduled";
    const index = onlyScheduled ? "settings_publication_task_definition_scheduled_kind_idx" : "settings_publication_task_definition_enabled_idx";
    const schedule = onlyScheduled ? `AND ${scheduledPublicationTaskPredicate}` : "";
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY ${index}
      WHERE ${enabledPublicationTaskPredicate} ${schedule} ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: onlyScheduled ? "publication-tasks.enabled-scheduled-definitions" : "publication-tasks.enabled-definitions",
      operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planAlbumOperationsByState(state: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_album_operation_state_idx
      WHERE id GLOB 'plan-albums:v1:operation:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END=?
      ORDER BY rowid`).all(state) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "plan-albums.operations-by-state", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  firstPlanAlbumCreation(planId: string, accountId: string, selectionHash: string): Row | undefined {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_album_create_scope_idx
      WHERE id GLOB 'plan-albums:v1:operation:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.kind') END='create'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.selectionHash') END=?
      ORDER BY rowid LIMIT 1`).get(planId, accountId, selectionHash) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : undefined;
    this.reportQuery({ name: "plan-albums.creation-by-scope", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: row ? 1 : 0 });
    return row;
  }
  planAlbumBindingsBySelection(input: {
    planId: string;
    familyKey: string;
    selectionHash: string;
    accountId?: string;
  }): Row[] {
    const startedAt = performance.now();
    const accountClause = input.accountId === undefined ? "" :
      "AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountId') END=?";
    const params = input.accountId === undefined
      ? [input.planId, input.familyKey, input.selectionHash]
      : [input.planId, input.familyKey, input.selectionHash, input.accountId];
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_album_binding_selection_idx
      WHERE id GLOB 'plan-albums:v1:binding:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.selectionHash') END=?
        ${accountClause}
      ORDER BY rowid`).all(...params) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "plan-albums.bindings-by-selection", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  latestPlanAlbumCatalog(input: { platform: string; accountId: string; accountFingerprint: string }): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_album_catalog_scope_idx
      WHERE id GLOB 'plan-albums:v1:catalog:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.platform') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.scope.accountFingerprint') END=?
      ORDER BY rowid DESC LIMIT 1`).get(input.platform, input.accountId, input.accountFingerprint) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    this.reportQuery({ name: "plan-albums.catalog-by-scope", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: row ? 1 : 0 });
    return row;
  }
  submittedWorkflowQishuiJobs(): Array<{ runId: string; job: Row }> {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT
        CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END AS runId,
        job.value AS job
      FROM settings AS publication, json_each(publication.data, '$.value.qishui') AS job
      WHERE publication.id GLOB 'plan-workflow-publication:*'
        AND json_valid(publication.data)
        AND json_extract(job.value, '$.submitted')=1
      ORDER BY publication.rowid, CAST(job.key AS INTEGER)`).all() as Array<{ runId: string; job: string }>;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.flatMap(row => {
      if (typeof row.runId !== "string" || !row.runId || typeof row.job !== "string") return [];
      try {
        const job = JSON.parse(row.job);
        return job && typeof job === "object" && !Array.isArray(job) ? [{ runId: row.runId, job }] : [];
      } catch { return []; }
    });
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "workflow-publication.submitted-qishui", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  clientTmeSubmissionRows(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_tme_ai_submission_client_idx
      WHERE id GLOB 'tme-ai-submission:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.submissionByClient') END=1
      ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "tme-ai-submission.client-receipts", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planFanqieHistoryRows(accountId?: string): Row[] {
    const startedAt = performance.now();
    const accountScope = accountId === undefined ? "" : "AND COALESCE(json_extract(data, '$.value.accountId'), ?) = ?";
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_fanqie_history_receipt_idx
      WHERE id GLOB 'plan-fanqie:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('uploaded','unknown')
        ${accountScope}
      ORDER BY rowid`).all(...(accountId === undefined ? [] : [defaultFanqieAccountId, accountId])) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-history.fanqie-receipts", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planFanqiePollRows(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_fanqie_poll_idx
      WHERE id GLOB 'plan-fanqie:*' AND ${fanqiePollPredicate} ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    this.reportQuery({ name: "plan-fanqie.poll", operation: "read", durationMs: performance.now() - startedAt, sqlMs,
      jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  planFanqieRows(field: "workId" | "runId", ids: readonly string[]): Row[] {
    if (!ids.length) return [];
    const index = field === "workId" ? "settings_plan_fanqie_work_idx" : "settings_plan_fanqie_run_idx";
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY ${index}
      WHERE id GLOB 'plan-fanqie:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.${field}') END IN (SELECT value FROM json_each(?))
      ORDER BY rowid`).all(JSON.stringify([...new Set(ids)])) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    this.reportQuery({ name: `plan-fanqie.by-${field}`, operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  settingsByIds(ids: readonly string[]): Row[] {
    if (!ids.length) return [];
    const startedAt = performance.now();
    // This lookup is shared by all Plan Center entity types. The created-at
    // index is partial to plan definitions, so forcing it here makes run/item
    // lookups fail with SQLITE_ERROR: no query solution.
    const rawRows = this.prepare(`SELECT data FROM settings
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify([...new Set(ids)])) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "settings.by-ids", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  taskPlanRunSummaries(ids: readonly string[]): TaskPlanRunSummary[] {
    if (!ids.length) return [];
    const startedAt = performance.now();
    const rows = this.prepare(`SELECT ${settingValueField("data", "id")} AS id,
      ${settingValueField("data", "state")} AS state, ${settingValueField("data", "source")} AS source,
      ${settingValueField("data", "reason")} AS reason, ${settingValueField("data", "updatedAt")} AS updatedAt,
      ${settingValueField("data", "stopRequested")} AS stopRequested,
      ${settingValueField("data", "miguPublication.detail")} AS miguDetail,
      CASE WHEN json_valid(data) THEN CASE WHEN ${localPublicationGraphSql("data", "snapshot.workflow.graph")}
        THEN json_extract(data, '$.value.snapshot.workflow.graph.nodes[0]') END END AS localPublication
      FROM settings WHERE id IN (SELECT 'plan-center:run:' || value FROM json_each(?)) AND json_valid(data)`)
      .all(JSON.stringify(ids)) as TaskPlanRunSummary[];
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "publication-task.plan-summaries", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: rows.length });
    return rows;
  }
  planDotRunSettingsByIds(ids: readonly string[]): Map<string, Row> {
    if (!ids.length) return new Map();
    const startedAt = performance.now();
    // The SQL key, rather than the JSON id, owns a historical run. Decode each
    // row independently so one damaged run retains maybe()'s missing-row behavior.
    const rawRows = this.prepare(`SELECT id,data FROM settings
      WHERE id GLOB 'plan-center:run:*'
        AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
      .all(JSON.stringify([...new Set(ids)])) as { id: string; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = new Map<string, Row>();
    for (const row of rawRows) {
      try { rows.set(row.id, JSON.parse(row.data) as Row); }
      catch { /* A malformed historical run is treated as missing by maybe(). */ }
    }
    this.reportQuery({ name: "plan-dot.run-settings-by-ids", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs,
      jsonMs: performance.now() - jsonStartedAt, rows: rawRows.length });
    return rows;
  }
  publicationTaskDefinitionPage(query: string, offset: number, limit: number): { rows: Row[]; total: number } {
    const { predicate, params } = publicationTaskSearch(query);
    const startedAt = performance.now();
    const from = `${publicationTaskDefinitionsSql} ${predicate}`;
    const total = (this.prepare(`SELECT count(*) AS total ${from}`).get(params) as { total: number }).total;
    const rawRows = this.prepare(`SELECT task.data ${from} ORDER BY task.rowid LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: Math.max(1, Math.min(50_000, Math.floor(limit))), offset: Math.max(0, Math.floor(offset)) }) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-task.definitions-page", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return { rows, total };
  }
  publicationTaskDashboardStatusPage(query: string, status: string, page: number, pageSize: number) {
    const { predicate, params } = publicationTaskSearch(query);
    const startedAt = performance.now();
    const selection = publicationTaskDashboardSelection(`SELECT task.rowid, ${settingValueField("task.data", "id")},
      ${settingValueField("task.data", "enabled")} ${publicationTaskDefinitionsSql} ${predicate}`);
    const parentState = settingValueField("run.data", "state");
    const rawRows = this.prepare(`${selection},
      matches AS MATERIALIZED (
        SELECT selected.task_rowid, selected.run_rowid, selected.active_rowid
        FROM selected LEFT JOIN settings AS run ON run.rowid=selected.run_rowid
        WHERE CASE WHEN ${parentState} IN ${activePublicationTaskStates} THEN ${parentState}
          WHEN selected.active_rowid IS NOT NULL THEN 'waiting'
          WHEN COALESCE(selected.enabled, 0)=0 THEN 'disabled'
          ELSE COALESCE(${parentState}, 'pending') END=@status
      ),
      meta AS (
        SELECT count(*) AS total, min(@page, max(1, CAST((count(*) + @pageSize - 1) / @pageSize AS INTEGER))) AS page
        FROM matches
      ),
      slice AS (
        SELECT * FROM matches ORDER BY task_rowid LIMIT @pageSize OFFSET (SELECT (page - 1) * @pageSize FROM meta)
      )
      SELECT meta.total, meta.page, task.data AS task, run.data AS run, slice.active_rowid IS NOT NULL AS busy
      FROM meta LEFT JOIN slice ON 1
      LEFT JOIN settings AS task ON task.rowid=slice.task_rowid
      LEFT JOIN settings AS run ON run.rowid=slice.run_rowid
      ORDER BY slice.task_rowid`).all({ ...params, status, page, pageSize }) as
      { total: number; page: number; task: string | null; run: string | null; busy: number }[];
    const parseStartedAt = performance.now();
    let decoded = 0;
    const entries = rawRows.flatMap(({ task, run, busy }) => {
      if (!task) return [];
      decoded += run ? 2 : 1;
      return [{ task: JSON.parse(task) as Row, row: run ? JSON.parse(run) as Row : undefined, busy: !!busy }];
    });
    this.reportQuery({ name: "publication-task.dashboard-status-page", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: parseStartedAt - startedAt, jsonMs: performance.now() - parseStartedAt, rows: decoded });
    return { entries, total: rawRows[0].total, page: rawRows[0].page };
  }
  planPublicationLinksByRunId(runId: string): Row[] {
    if (!runId) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_publication_run_idx
      WHERE id GLOB 'plan-publication:v1:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END IS NOT NULL
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END=?
      ORDER BY rowid`).all(runId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-publication.by-run", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  tmePreparationRows(scope: "grantsForWork" | "grantsForFamily" | "jobsForWork" | "jobsForGrant" | "jobsForFamily", id: string): Row[] {
    const query = {
      grantsForWork: { index: "settings_tme_prepare_grant_work_idx", glob: "tme-ai-prepare:grant:*", field: "input.workId" },
      grantsForFamily: { index: "settings_tme_prepare_grant_family_idx", glob: "tme-ai-prepare:grant:*", field: "familyKey" },
      jobsForWork: { index: "settings_tme_prepare_job_work_idx", glob: "tme-ai-prepare:job:*", field: "workId" },
      jobsForGrant: { index: "settings_tme_prepare_job_grant_idx", glob: "tme-ai-prepare:job:*", field: "grantId" },
      jobsForFamily: { index: "settings_tme_prepare_job_family_idx", glob: "tme-ai-prepare:job:*", field: "familyKey" },
    }[scope];
    return this.publicationSettingsForIds(query, [id], "tme-preparation." + scope);
  }
  tmeSubmissionRows(field: "workId" | "familyKey", id: string): Row[] {
    return this.publicationSettingsForIds({
      index: field === "workId" ? "settings_tme_submission_work_idx" : "settings_tme_submission_family_idx",
      glob: "tme-ai-submission:*", field,
    }, [id], "tme-ai-submission.by-" + field);
  }
  planPublicationLinksByTaskIds(ids: readonly string[]): Row[] {
    return this.publicationSettingsForIds({
      index: "settings_plan_publication_task_idx", glob: "plan-publication:v1:*", field: "publicationTaskId",
    }, ids, "plan-publication.by-task");
  }
  planPublicationLinksByItemId(itemId: string): Row[] {
    return this.publicationSettingsForIds({
      index: "settings_plan_publication_item_idx", glob: "plan-publication:*", field: "itemId",
    }, [itemId], "plan-publication.by-item");
  }
  private publicationSettingsForIds(query: {index: string; glob: string; field: string}, ids: readonly string[], name: string): Row[] {
    if (!ids.length) return [];
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY ${query.index} WHERE id GLOB '${query.glob}'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.${query.field}') END IN (SELECT value FROM json_each(?))
      ORDER BY rowid`).all(JSON.stringify([...new Set(ids)])) as {data: string}[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = raw.map(row => JSON.parse(row.data));
    this.reportQuery({ name, operation: "read", durationMs: performance.now() - startedAt, sqlMs,
      jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  settingsPageByPrefix(prefix: "publication-task:run:" | "publication-task:execution-log:" | "plan-center:activity:", afterId: string, limit: number): Row[] {
    const upperBound = prefix.slice(0, -1) + ";";
    const cursor = afterId >= prefix ? afterId : prefix;
    const pageLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings
      WHERE id>=? AND id<? AND id>?
      ORDER BY id LIMIT ?`).all(prefix, upperBound, cursor, pageLimit) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    const label = prefix === "publication-task:run:" ? "task-runs"
      : prefix === "publication-task:execution-log:" ? "task-logs" : "plan-activities";
    this.reportQuery({ name: `retention.${label}.page`, operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planCenterRowsByRunIds(kind: "item" | "stage" | "publish" | "album" | "activity", runIds: readonly string[]): Row[] {
    const uniqueIds = [...new Set(runIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!uniqueIds.length) return [];
    const scope = {
      item: { prefix: "plan-center:item:", index: "settings_plan_center_item_run_idx", expression: "CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END" },
      stage: { prefix: "plan-center:stage:", index: "settings_plan_center_stage_run_item_idx", expression: "CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END" },
      publish: { prefix: "plan-center:publish:", index: "settings_plan_center_publish_run_idx", expression: "CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END" },
      activity: { prefix: "plan-center:activity:", index: "settings_plan_center_activity_run_idx", expression: settingValueField("data", "runId") },
      album: { prefix: "plan-center:album:", index: "settings_plan_center_album_run_idx", expression: "CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdByRunId') END" },
    }[kind];
    const startedAt = performance.now();
    const rows: { rowid: number; data: string }[] = [];
    // Keep each statement comfortably below SQLite builds with the traditional 999 bind limit.
    for (let offset = 0; offset < uniqueIds.length; offset += 500) {
      const chunk = uniqueIds.slice(offset, offset + 500);
      const placeholders = chunk.map(() => "?").join(",");
      rows.push(...this.prepare(`SELECT rowid, data FROM settings INDEXED BY ${scope.index}
        WHERE id GLOB '${scope.prefix}*' AND ${scope.expression} IN (${placeholders}) ORDER BY rowid`)
        .all(...chunk) as { rowid: number; data: string }[]);
    }
    rows.sort((a, b) => a.rowid - b.rowid);
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const parsed = rows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `plan-center.${kind}.by-runs`, operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: parsed.length });
    return parsed;
  }
  pendingPlanTimelineReads(taskRunId: string, planRunIds: readonly string[]) {
    // Local changes invalidate one plan through the TEMP triggers.
    // SQLite data_version also detects commits by another connection.
    const dataVersion = this.db.pragma("data_version", { simple: true }) as number;
    const observed = this.prepare(`SELECT planRunId FROM temp.plan_timeline_observed WHERE taskRunId=? AND dataVersion=?`)
      .all(taskRunId, dataVersion) as { planRunId: string }[];
    const observedIds = new Set(observed.map(row => row.planRunId));
    return { dataVersion, ids: new Set(planRunIds.filter(id => !observedIds.has(id))) };
  }
  markPlanTimelinesRead(taskRunId: string, ids: ReadonlySet<string>, dataVersion: number) {
    const save = this.prepare(`INSERT INTO temp.plan_timeline_observed (taskRunId, planRunId, dataVersion) VALUES (?, ?, ?)
      ON CONFLICT(taskRunId, planRunId) DO UPDATE SET dataVersion=excluded.dataVersion`);
    for (const id of ids) save.run(taskRunId, id, dataVersion);
  }
  removePlanTimelineObservations(taskRunId: string) {
    this.prepare("DELETE FROM temp.plan_timeline_observed WHERE taskRunId=?").run(taskRunId);
  }
  removeInactivePlanTimelineObservations(activeTaskRunIds: readonly string[]) {
    this.prepare(`DELETE FROM temp.plan_timeline_observed WHERE taskRunId NOT IN (SELECT value FROM json_each(?))`)
      .run(JSON.stringify(activeTaskRunIds));
  }
  planCenterStageRowsByRunItem(runId: string, itemId: string): Row[] {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT rowid, data FROM settings INDEXED BY settings_plan_center_stage_run_item_idx
      WHERE id GLOB 'plan-center:stage:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.runId') END = ?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.itemId') END = ?
      ORDER BY rowid`).all(runId, itemId) as { rowid: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = raw.map(row => JSON.parse(row.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-center.stage.by-run-item", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planCenterItemForWork(workId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_center_item_work_idx
      WHERE id GLOB 'plan-center:item:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END = ?
      ORDER BY rowid LIMIT 1`).get(workId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-center.item-by-work", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  planCenterPromptTemplates(workIds: readonly string[], runIds: readonly string[]) {
    const works = [...new Set(workIds.filter(id => typeof id === "string" && id.length > 0))];
    const runs = [...new Set(runIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!works.length && !runs.length) return [];
    const startedAt = performance.now();
    const rows: { workId: string | null; runId: string | null; name: string | null }[] = [];
    const query = this.prepare(`WITH requested_work(id) AS (SELECT value FROM json_each(?)),
        requested_run(id) AS (SELECT value FROM json_each(?))
      SELECT json_extract(item.data, '$.value.workId') AS workId,
        json_extract(item.data, '$.value.runId') AS runId,
        CASE WHEN json_valid(run.data) THEN json_extract(run.data, '$.value.snapshot.workflowSnapshot.template.name') END AS name
      FROM settings AS item INDEXED BY settings_plan_center_item_work_idx
      JOIN settings AS run ON run.id='plan-center:run:' || CASE WHEN json_valid(item.data) THEN json_extract(item.data, '$.value.runId') END
      WHERE item.id GLOB 'plan-center:item:*'
        AND CASE WHEN json_valid(item.data) THEN json_extract(item.data, '$.value.workId') END IN (SELECT id FROM requested_work)
      UNION ALL
      SELECT NULL AS workId, requested_run.id AS runId,
        CASE WHEN json_valid(run.data) THEN json_extract(run.data, '$.value.snapshot.workflowSnapshot.template.name') END AS name
      FROM requested_run JOIN settings AS run ON run.id='plan-center:run:' || requested_run.id
      WHERE run.id GLOB 'plan-center:run:*'`);
    for (let offset = 0; offset < Math.max(works.length, runs.length); offset += 500) {
      rows.push(...query.all(JSON.stringify(works.slice(offset, offset + 500)), JSON.stringify(runs.slice(offset, offset + 500))) as typeof rows);
    }
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "plan-center.prompt-templates.by-works", operation: "read", durationMs: sqlMs,
      sqlMs, jsonMs: 0, rows: rows.length });
    return rows;
  }
  tmeObservationByEvidenceKey(evidenceKey: string): Row | null {
    const startedAt = performance.now();
    const row = this.prepare(`SELECT data FROM settings INDEXED BY settings_tme_observation_evidence_idx
      WHERE id GLOB 'tme-observation:*' AND json_extract(data, '$.evidenceKey')=? ORDER BY rowid LIMIT 1`)
      .get(evidenceKey) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const parsed = row ? JSON.parse(row.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "tme-observation.by-evidence", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: parsed ? 1 : 0 });
    return parsed;
  }
  planDotRequestsByExternalItems(externalItemIds: readonly string[]) {
    const ids = [...new Set(externalItemIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!ids.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_dot_request_external_idx
      WHERE id GLOB 'plan-dot:request:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.request.expectedExternalItemId') END
          IN (SELECT value FROM json_each(?))
      ORDER BY rowid`).all(JSON.stringify(ids)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-dot.requests-by-external-items", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  textCandidatesByDotItems(channelId: string, externalItemIds: readonly string[]) {
    const ids = [...new Set(externalItemIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!ids.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM textCandidates INDEXED BY text_candidates_dot_identity_idx
      WHERE json_valid(data)
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.source.verification') END='local_channel'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.source.channelId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.externalItemId') END
          IN (SELECT value FROM json_each(?))
      ORDER BY rowid`).all(channelId, JSON.stringify(ids)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "text-candidates.by-dot-items", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  tmeObservations(input: { accountId?: string; workId?: string; limit: number; offset: number }) {
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
    const where = ["settings.id GLOB 'tme-observation:*'", "json_extract(settings.data, '$.kind')='tme-official-observation'"];
    const parameters: (string | number)[] = [];
    if (input.accountId) {
      where.push("json_extract(settings.data, '$.observation.accountId')=?");
      parameters.push(input.accountId);
    }
    if (input.workId) {
      where.push("json_extract(settings.data, '$.observation.workId')=?");
      parameters.push(input.workId);
    }
    const source = input.accountId
      ? "settings INDEXED BY settings_tme_observation_account_idx"
      : "settings";
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT settings.data FROM ${source}
      WHERE ${where.join(" AND ")}
      ORDER BY json_extract(settings.data, '$.observation.observedAt') DESC LIMIT ? OFFSET ?`)
      .all(...parameters, limit, Math.max(0, Math.floor(input.offset))) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data).observation);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "tme-observations.scoped", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  unifiedPublicationRowsForWorks(workIds: readonly string[]) {
    const uniqueIds = [...new Set(workIds.filter(id => typeof id === "string" && id.length > 0))].slice(0, 100);
    if (!uniqueIds.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`WITH requested(work_id) AS (SELECT value FROM json_each(?))
      SELECT settings.data FROM settings INDEXED BY settings_unified_publication_work_idx
      JOIN requested ON CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.workId') END=requested.work_id
      WHERE settings.id GLOB 'unified-publication:v1:*' ORDER BY settings.rowid`).all(JSON.stringify(uniqueIds)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-pipeline.by-works", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  firstUnifiedPublicationFamily(familyKey: string): Row | undefined {
    const row = this.prepare(`SELECT data FROM settings INDEXED BY settings_unified_publication_family_idx
      WHERE id GLOB 'unified-publication:v1:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END=?
      ORDER BY rowid LIMIT 1`).get(familyKey) as { data: string } | undefined;
    return row && JSON.parse(row.data);
  }
  unifiedPublicationRowsPreparing(): Row[] {
    const rows = this.prepare(`SELECT data FROM settings INDEXED BY settings_unified_publication_preparing_idx
      WHERE id GLOB 'unified-publication:v1:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='preparing'
      ORDER BY rowid`).all() as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }
  unifiedPublicationRowsForSubmissions(links: readonly { submissionJobId: string; workId: string }[]) {
    const uniqueLinks = [...new Map(links
      .filter(link => typeof link.submissionJobId === "string" && link.submissionJobId.length > 0 &&
        typeof link.workId === "string" && link.workId.length > 0)
      .map(link => [`${link.submissionJobId}\u0000${link.workId}`, link])).values()];
    if (!uniqueLinks.length) return [];
    const startedAt = performance.now();
    const rawRows: { rowid: number; data: string }[] = [];
    const query = this.prepare(`WITH requested(submission_id, work_id) AS (
        SELECT json_extract(value, '$.submissionJobId'), json_extract(value, '$.workId') FROM json_each(?)
      )
      SELECT settings.rowid, settings.data FROM settings INDEXED BY settings_unified_publication_submission_idx
      JOIN requested
        ON CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.submissionJobId') END=requested.submission_id
        AND CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.workId') END=requested.work_id
      WHERE settings.id GLOB 'unified-publication:v1:*'
        AND CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.submissionJobId') END IS NOT NULL
      ORDER BY settings.rowid`);
    for (let offset = 0; offset < uniqueLinks.length; offset += 500) {
      rawRows.push(...query.all(JSON.stringify(uniqueLinks.slice(offset, offset + 500))) as typeof rawRows);
    }
    rawRows.sort((a, b) => a.rowid - b.rowid);
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-pipeline.by-submissions", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  activePlanCenterRuns(orderedByInsertion = false): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_active_plan_run_plan_idx
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','blocked','stopping')
      ${orderedByInsertion ? "ORDER BY rowid" : ""}`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "active.plan-center-runs", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planCenterUnknownMusicSubmissions(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_center_unknown_music_submit_idx
      WHERE id GLOB 'plan-center:stage:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.stage') END='music_submit'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END='unknown'
      ORDER BY rowid`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "plan-center.unknown-music-submissions", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs, jsonMs: performance.now() - jsonStartedAt, rows: rows.length });
    return rows;
  }
  planCenterRunByRequestId(requestId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY settings_plan_center_run_request_idx
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END=?
      ORDER BY rowid LIMIT 1`).get(requestId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-center.run.by-request-id", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  activePlanCenterRunsByPlanId(planId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_active_plan_run_plan_idx
      WHERE id GLOB 'plan-center:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=?
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','blocked','stopping')
      ORDER BY rowid`).all(planId) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data) as Row);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-center.active-runs.by-plan", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planCenterHistoryPage(planId: string, page: number, pageSize: number) {
    const startedAt = performance.now();
    let jsonMs = 0;
    const result = this.db.transaction(() => {
      const { total } = this.prepare(`SELECT count(*) AS total ${planHistoryRunsSql}=?`).get(planId) as { total: number };
      const actualPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
      const raw = this.prepare(`SELECT data ${planHistoryRunsSql}=?
        ORDER BY ${planHistoryCreatedAt} DESC, rowid DESC LIMIT ? OFFSET ?`)
        .all(planId, pageSize, (actualPage - 1) * pageSize) as { data: string }[];
      const parseStartedAt = performance.now();
      const rows = raw.map(row => JSON.parse(row.data) as Row);
      jsonMs = performance.now() - parseStartedAt;
      const runIds = rows.map(row => typeof row.value?.id === "string" ? row.value.id.trim() : null);
      const runId = settingValueField("data", "runId");
      const completed = rows.length ? this.prepare(`SELECT ${runId} AS runId, count(*) AS total
        FROM settings INDEXED BY settings_plan_center_item_run_idx WHERE id GLOB 'plan-center:item:*'
          AND ${runId} IN (SELECT value FROM json_each(?)) AND ${settingValueField("data", "state")}='completed'
        GROUP BY ${runId}`).all(JSON.stringify(runIds)) as { runId: string; total: number }[] : [];
      const { present } = this.prepare(`SELECT EXISTS(SELECT 1 FROM (${planLegacyHistorySql}) AS legacy,
        json_each(legacy.history) AS record WHERE CASE WHEN record.type='array' THEN json_array_length(record.value)>0 END) AS present`)
        .get(planId) as { present: number };
      return { rows, page: actualPage, total, completed: new Map(completed.map(row => [row.runId, row.total])), hasLegacyHistory: !!present };
    })();
    const durationMs = performance.now() - startedAt;
    this.reportQuery({ name: "plan-center.history-page", operation: "read", durationMs,
      sqlMs: durationMs - jsonMs, jsonMs, rows: result.rows.length });
    return result;
  }
  planCenterRunExecutionNumber(planId: string, runKey: string, createdAt: number): number | undefined {
    const row = this.prepare(`SELECT 1
      + (SELECT count(*) ${planHistoryRunsSql}=@planId AND ${planHistoryCreatedAt}<@createdAt)
      + (SELECT count(*) ${planHistoryRunsSql}=@planId AND ${planHistoryCreatedAt}=@createdAt AND rowid<saved.rowid)
      AS executionNumber FROM settings AS saved WHERE saved.id=@runKey`)
      .get({ planId, runKey, createdAt }) as { executionNumber: number } | undefined;
    return row?.executionNumber;
  }
  hasPlanCenterMigration() {
    return !!this.prepare(`SELECT 1 FROM settings WHERE id GLOB 'plan-center:migration:*' LIMIT 1`).get();
  }
  planCenterLegacyHistory(planId: string): Record<string, unknown> {
    const startedAt = performance.now();
    const row = this.prepare(planLegacyHistorySql).get(planId) as { history: string | null } | undefined;
    const parseStartedAt = performance.now();
    const history = row?.history ? JSON.parse(row.history) as Record<string, unknown> : {};
    this.reportQuery({ name: "plan-center.legacy-history", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: parseStartedAt - startedAt, jsonMs: performance.now() - parseStartedAt, rows: row?.history ? 1 : 0 });
    return history;
  }
  publicationTaskPlanConflictCandidates(planIds: readonly string[], occurrence: number): Row[] {
    if (!planIds.length) return [];
    const startedAt = performance.now();
    const updated = settingEpochField("data", "updatedAt"), created = settingEpochField("data", "createdAt");
    const planScope = `id GLOB 'plan-center:run:*' AND ${settingValueField("data", "source")}='publication_task'
      AND ${settingValueField("data", "planId")} IN (SELECT value FROM json_each(@planIds))`;
    const timeline = `SELECT id FROM settings INDEXED BY settings_plan_center_task_run_updated_epoch_idx
      WHERE ${planScope} AND (${created} IS NULL OR ${created}<=@until)`;
    const second = Math.floor(occurrence / 1000);
    const raw = this.prepare(`WITH candidates(id) AS (
        SELECT id FROM settings INDEXED BY settings_active_plan_run_plan_idx
          WHERE ${planScope} AND ${settingValueField("data", "state")} IN ('running','waiting','blocked','stopping')
        UNION
        ${timeline} AND ${updated}>=@after
        UNION
        ${timeline} AND ${updated} IS NULL
      )
      SELECT data FROM settings WHERE id IN (SELECT id FROM candidates) ORDER BY rowid`)
      .all({ planIds: JSON.stringify(planIds), after: second - 1, until: second + 1 }) as { data: string }[];
    const parseStartedAt = performance.now();
    const rows = raw.map(row => JSON.parse(row.data) as Row);
    this.reportQuery({ name: "publication-task.plan-conflict-candidates", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: parseStartedAt - startedAt, jsonMs: performance.now() - parseStartedAt, rows: rows.length });
    return rows;
  }
  planCenterDashboardRuns(planIds: readonly string[]): Row[] {
    if (!planIds.length) return [];
    const startedAt = performance.now();
    const rawRows = this.prepare(`WITH requested(plan_id) AS (SELECT value FROM json_each(?)),
      latest_ids(id) AS (
        SELECT (SELECT id FROM settings INDEXED BY settings_latest_plan_run_idx
          WHERE id GLOB 'plan-center:run:*'
            AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END=requested.plan_id
          ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC LIMIT 1)
        FROM requested
      ),
      active_ids(id) AS (
        SELECT id FROM settings INDEXED BY settings_active_plan_run_plan_idx
        WHERE id GLOB 'plan-center:run:*'
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','blocked','stopping')
          AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.planId') END IN (SELECT plan_id FROM requested)
      )
      SELECT data FROM settings WHERE id IN (
        SELECT id FROM latest_ids WHERE id IS NOT NULL
        UNION SELECT id FROM active_ids
      )`).all(JSON.stringify(planIds)) as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-center.dashboard-runs", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  planCenterPlanCount(): number {
    const startedAt = performance.now();
    const result = this.prepare("SELECT count(*) AS total FROM settings WHERE id GLOB 'plan-center:plan:*'").get() as { total: number };
    const sqlMs = performance.now() - startedAt;
    this.reportQuery({ name: "plan-center.definition-count", operation: "read", durationMs: sqlMs, sqlMs, jsonMs: 0, rows: 1 });
    return result.total;
  }
  publicationPlanPickerPage(query: string, page: number, pageSize: number, platform?: PlatformTarget): { rows: Row[]; page: number; total: number } {
    const startedAt = performance.now();
    const term = query.trim().toLocaleLowerCase();
    const field = (key: string) => `json_extract(plan.data, '$.value.${key}')`;
    const artistId = settingValueField("plan.data", "artistId");
    const searchFrom = `LEFT JOIN accountLocalArtists AS roster ON roster.id=${artistId}
      LEFT JOIN artists AS library ON library.id=${artistId}`;
    // refreshPlanArtist uses the account-local revision for routed definitions and retains the
    // frozen name if a workflow's artist no longer belongs to its account or profile is invalid.
    const artistName = `COALESCE(CASE WHEN CASE WHEN json_valid(roster.data) THEN (
        COALESCE(${field("artistId")}, '')<>''
        AND ${field("routing")} IS NOT NULL
        AND NOT (COALESCE(${field("artistSnapshot.id")}, '')=roster.id
          AND COALESCE(${field("artistSnapshot.revision")}, 0)=COALESCE(json_extract(roster.data, '$.revision'), 0))
        AND (${field("workflow")} IS NULL OR (
          ${field("workflowSnapshot")} IS NOT NULL
          AND (COALESCE(json_extract(roster.data, '$.accountId'), '')=''
            OR json_extract(roster.data, '$.accountId')=${field("workflow.accountId")})
          AND publication_picker_workflow_artist(json_extract(roster.data, '$.profile'), json_extract(roster.data, '$.secondSinger'))=1))
      ) END THEN json_extract(roster.data, '$.name')
      ELSE ${field("artistSnapshot.name")} END,
      CASE WHEN json_valid(library.data) THEN json_extract(library.data, '$.name') END, '')`;
    const predicate = term ? `AND CASE WHEN json_valid(plan.data) THEN instr(publication_picker_lower(
      COALESCE(${field("title")}, '') || ' ' || ${artistName} || ' ' || COALESCE(${field("id")}, '')
    ), ?) > 0 END` : "";
    const args = term ? [term] : [];
    const platformPredicate = platform ? `AND CASE WHEN json_valid(plan.data) THEN (
      ${field("workflow.platform")} = ?
      OR EXISTS (
        SELECT 1 FROM json_each(${field("workflow.graph.nodes")}) WHERE value = ?
      )
      OR EXISTS (
        SELECT 1 FROM json_each(${field("workflow.publications")}) AS target
        WHERE CASE WHEN target.type = 'object' THEN json_extract(target.value, '$.platform') END = ?
      )
      OR EXISTS (
        SELECT 1 FROM json_each(${field("publishTargets")}) AS target
        WHERE CASE WHEN target.type = 'object' THEN (
          json_extract(target.value, '$.platform') = ? AND COALESCE(json_extract(target.value, '$.enabled'), 1) = 1
        ) END
      )
      OR (? = 'fanqie' AND ${field("fanqie")} IS NOT NULL)
    ) END` : "";
    if (platform) args.push(platform, "publish:" + platform, platform, platform, platform);
    const from = `FROM settings AS plan INDEXED BY settings_publication_picker_v2_created_idx ${term ? searchFrom : ""}
      WHERE plan.id GLOB 'plan-center:plan:*' AND ${publicationPickerEligible("plan.data")} ${predicate} ${platformPredicate}`;
    const count = this.prepare(`SELECT count(*) AS total ${from}`).get(...args) as { total: number };
    const actualPage = Math.min(page, Math.max(1, Math.ceil(count.total / pageSize)));
    const rawRows = this.prepare(`SELECT plan.data ${from}
      ORDER BY ${settingValueField("plan.data", "createdAt")} DESC, plan.rowid ASC LIMIT ? OFFSET ?`)
      .all(...args, pageSize, (actualPage - 1) * pageSize) as { data: string }[];
    const parseStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    this.reportQuery({ name: "publication-task.plan-picker-page", operation: "read",
      durationMs: performance.now() - startedAt, sqlMs: parseStartedAt - startedAt,
      jsonMs: performance.now() - parseStartedAt, rows: rows.length });
    return { rows, page: actualPage, total: count.total };
  }
  publicationPlanPickerRepeatedTitles(titles: readonly string[]): Set<string> {
    if (!titles.length) return new Set();
    const title = settingValueField("data", "title");
    const rows = this.prepare(`SELECT ${title} AS title FROM settings INDEXED BY settings_publication_picker_v2_title_idx
      WHERE id GLOB 'plan-center:plan:*' AND ${publicationPickerEligible("data")}
        AND ${title} IN (SELECT value FROM json_each(?))
      GROUP BY ${title} HAVING count(*)>1`).all(JSON.stringify([...new Set(titles)])) as { title: string }[];
    return new Set(rows.map(row => row.title));
  }
  planCenterDefinitionPage(query: string, page: number, limit: number, platform?: PlatformTarget): { rows: Row[]; page: number; total: number } {
    const normalizedQuery = query.trim();
    const safePage = Math.max(1, Math.min(1_000_000, Math.floor(page)));
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const nameFilter = normalizedQuery
      ? "AND instr(lower(CASE WHEN json_valid(data) THEN json_extract(data, '$.value.title') END), lower(@query))>0"
      : "";
    // Studio workflows store the editor's publication choice separately from their generation platform.
    const platformFilter = platform ? `AND CASE WHEN json_valid(data) THEN CASE
      WHEN json_type(data, '$.value.workflow.qishuiStudio') = 'object'
        THEN COALESCE(json_extract(data, '$.value.workflow.qishuiStudio.publication.platform'), 'qishui') = @platform
      ELSE (
        json_extract(data, '$.value.workflow.platform') = @platform
        OR EXISTS (SELECT 1 FROM json_each(data, '$.value.workflow.graph.nodes') AS node
          WHERE node.value = 'publish:' || @platform)
        OR EXISTS (SELECT 1 FROM json_each(data, '$.value.publishTargets') AS target
          WHERE CASE WHEN target.type = 'object' THEN json_extract(target.value, '$.platform') END = @platform)
        OR (@platform = 'fanqie' AND json_type(data, '$.value.fanqie') = 'object')
      )
    END END` : "";
    const predicate = `WHERE id GLOB 'plan-center:plan:*' ${nameFilter} ${platformFilter}`;
    const params = { ...(normalizedQuery && { query: normalizedQuery }), ...(platform && { platform }) };
    const startedAt = performance.now();
    const count = this.prepare(`SELECT count(*) AS total FROM settings INDEXED BY settings_plan_center_definition_created_idx
      ${predicate}`).get(params) as { total: number };
    const sqlMs = performance.now() - startedAt;
    const total = Number(count.total);
    const actualPage = Math.min(safePage, Math.max(1, Math.ceil(total / safeLimit)));
    const safeOffset = (actualPage - 1) * safeLimit;
    const pageStartedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings ${predicate}
      ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.createdAt') END DESC, rowid ASC
      LIMIT @limit OFFSET @offset`).all({ ...params, limit: safeLimit, offset: safeOffset }) as { data: string }[];
    const pageSqlMs = performance.now() - pageStartedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "plan-center.definition-page", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: sqlMs + pageSqlMs, jsonMs, rows: rows.length });
    return { rows, page: actualPage, total };
  }
  activePublicationTaskRuns(): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT data FROM settings INDEXED BY settings_active_publication_task_run_task_idx
      WHERE id GLOB 'publication-task:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('running','waiting','action_required')`).all() as { data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "active.publication-task-runs", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  publicationTaskRunsByTaskId(taskId: string): Row[] {
    const startedAt = performance.now();
    const rawRows = this.prepare(`SELECT rowid, data FROM settings INDEXED BY settings_latest_publication_task_run_idx
      WHERE id GLOB 'publication-task:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.taskId') END=?
      ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.startedAt') END DESC, rowid DESC`).all(taskId) as { rowid: number; data: string }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(row => JSON.parse(row.data));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-task.runs-by-task", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  publicationTaskControlRuns(taskId: string): { row: Row; linkedCandidateIds: string[] }[] {
    const startedAt = performance.now();
    const savedPlanState = settingValueField("data", "state");
    const raw = this.prepare(`WITH live_children(id) AS MATERIALIZED (${liveTaskPlanRowsSql}), linked_parents AS (
        SELECT rowid, data, ${settingValueField("data", "startedAt")} AS started_at,
          (SELECT json_group_array(json_extract(link.value, '$.id'))
           FROM json_each(${settingValueField("parent.data", "linked")}) AS link
           WHERE CASE WHEN link.type='object' THEN 'plan-center:run:' || json_extract(link.value, '$.id') END
             IN (SELECT id FROM live_children)) AS linked_ids
        FROM settings AS parent INDEXED BY settings_latest_publication_task_run_idx
        WHERE parent.id GLOB 'publication-task:run:*' AND ${settingValueField("parent.data", "taskId")}=?
          AND COALESCE(${settingValueField("parent.data", "state")}, '') NOT IN ${activePublicationTaskStates}
          AND EXISTS (SELECT 1 FROM live_children)
      )
      SELECT rowid, data, ${settingValueField("data", "startedAt")} AS started_at, '[]' AS linked_ids
        FROM settings INDEXED BY settings_active_publication_task_run_task_idx
        WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "taskId")}=? AND ${savedPlanState} IN ${activePublicationTaskStates}
      UNION ALL
      SELECT rowid, data, started_at, linked_ids FROM linked_parents WHERE linked_ids<>'[]'
      ORDER BY started_at DESC, rowid DESC`).all(taskId, taskId) as { data: string; linked_ids: string }[];
    const parseStartedAt = performance.now();
    const rows = raw.map(({ data, linked_ids }) => ({ row: JSON.parse(data) as Row, linkedCandidateIds: JSON.parse(linked_ids) as string[] }));
    this.reportQuery({ name: "publication-task.control-runs", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: parseStartedAt - startedAt, jsonMs: performance.now() - parseStartedAt, rows: rows.length });
    return rows;
  }
  latestPublicationTaskRun(taskId: string): Row | undefined {
    const row = this.prepare(`SELECT data FROM settings INDEXED BY settings_latest_publication_task_run_idx
      WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "taskId")}=?
      ORDER BY ${settingValueField("data", "startedAt")} DESC, rowid DESC LIMIT 1`).get(taskId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : undefined;
  }
  publicationTaskScheduledRequestExists(taskId: string, due: string) {
    return !!this.prepare(`SELECT 1 FROM settings INDEXED BY settings_publication_task_scheduled_request_idx
      WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "source")}='scheduled'
        AND ${settingValueField("data", "taskId")}=? AND ${settingValueField("data", "requestId")}=? LIMIT 1`).get(taskId, due);
  }
  publicationTaskOccurrenceWindows(taskId: string, occurrence: number) {
    const updated = settingEpochField("data", "updatedAt"), started = settingEpochField("data", "startedAt");
    const projection = `SELECT ${settingValueField("data", "startedAt")} AS startedAt, ${settingValueField("data", "updatedAt")} AS updatedAt
      FROM settings INDEXED BY settings_publication_task_run_updated_epoch_idx
      WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "taskId")}=?`;
    const second = Math.floor(occurrence / 1000);
    // SQLite can round fractions differently from Date.parse, and some legacy offsets
    // are not understood by SQLite. The caller compares the projected times exactly.
    return this.prepare(`${projection} AND ${updated}>=? AND (${started} IS NULL OR ${started}<=?)
      UNION ALL ${projection} AND ${updated} IS NULL AND (${started} IS NULL OR ${started}<=?)`)
      .iterate(taskId, second - 1, second + 1, taskId, second + 1) as Iterable<{ startedAt: string; updatedAt: string }>;
  }
  publicationTaskHistoryPage(taskId: string, page: number, pageSize: number, anchorRunId?: string) {
    const startedAt = performance.now();
    const from = `FROM settings INDEXED BY settings_latest_publication_task_run_idx
      WHERE id GLOB 'publication-task:run:*' AND ${settingValueField("data", "taskId")}=?`;
    const fields = ["id", "taskId", "source", "state", "startedAt", "updatedAt", "linked", "plans"]
      .map(field => `${settingValueField("data", field)} AS "${field}"`).join(", ");
    const startedAtField = settingValueField("data", "startedAt");
    const { rows, total, actualPage } = this.db.transaction(() => {
      const { total } = this.prepare(`SELECT count(*) AS total ${from}`).get(taskId) as { total: number };
      const anchor = anchorRunId ? this.prepare(`SELECT rowid, ${startedAtField} AS startedAt FROM settings
        WHERE id=? AND ${settingValueField("data", "taskId")}=?`).get("publication-task:run:" + anchorRunId, taskId) as
        { rowid: number; startedAt: string | null } | undefined : undefined;
      let targetPage = page;
      if (anchor) {
        // The run index orders date values first, then rowid for identical dates.
        const newerDate = anchor.startedAt === null ? `${startedAtField} IS NOT NULL` : `${startedAtField}>?`;
        const dateParams = anchor.startedAt === null ? [] : [anchor.startedAt];
        const { ahead } = this.prepare(`SELECT (SELECT count(*) ${from} AND ${newerDate})
          + (SELECT count(*) ${from} AND ${startedAtField} IS ? AND rowid>?) AS ahead`)
          .get(taskId, ...dateParams, taskId, anchor.startedAt, anchor.rowid) as { ahead: number };
        targetPage = Math.floor(ahead / pageSize) + 1;
      }
      const actualPage = Math.min(targetPage, Math.max(1, Math.ceil(total / pageSize)));
      const rows = this.prepare(`SELECT ${fields}, ${settingValueField("data", "snapshot.prepareContract")} AS prepareContract
        ${from} ORDER BY ${startedAtField} DESC, rowid DESC LIMIT ? OFFSET ?`)
        .all(taskId, pageSize, (actualPage - 1) * pageSize) as (Omit<PublicationTaskHistoryEntry, "linked" | "plans" | "prepareContract"> & {
          linked: string | null; plans: string | null; prepareContract: number | null;
        })[];
      return { rows, total, actualPage };
    })();
    const parseStartedAt = performance.now();
    // Old embedded logs never enter JavaScript on this route.
    const runs = rows.map(({ linked, plans, prepareContract, ...row }): PublicationTaskHistoryEntry => ({
      ...row, linked: JSON.parse(linked ?? "[]"), plans: JSON.parse(plans ?? "[]"),
      ...(prepareContract === null ? {} : { prepareContract: Boolean(prepareContract) }),
    }));
    this.reportQuery({ name: "publication-task.history-page", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: parseStartedAt - startedAt, jsonMs: performance.now() - parseStartedAt, rows: runs.length });
    return { runs, total, page: actualPage };
  }
  publicationTaskTimelinePage(taskId: string, runId: string, page: number, pageSize: number) {
    const startedAt = performance.now();
    const runKey = "publication-task:run:" + runId;
    const from = `FROM settings INDEXED BY settings_publication_task_log_scope_time_idx
      WHERE id GLOB 'publication-task:execution-log:*'
        AND ${settingValueField("data", "taskId")}=? AND ${settingValueField("data", "runId")}=?`;
    const legacy = `FROM settings AS run, json_each(CASE WHEN json_valid(run.data) THEN
      CASE WHEN json_type(run.data, '$.value.logs')='array' THEN json_extract(run.data, '$.value.logs') END END) AS entry
      WHERE run.id=? AND entry.type='object'`;
    const { rows, total, actualPage } = this.db.transaction(() => {
      const owner = this.prepare(`SELECT 1 FROM settings WHERE id=? AND ${settingValueField("data", "taskId")}=?`)
        .get(runKey, taskId);
      if (!owner) throw Error("NOT_FOUND");
      const { total } = this.prepare(`SELECT (SELECT count(*) ${from}) + (SELECT count(*) ${legacy}) AS total`)
        .get(taskId, runId, runKey) as { total: number };
      const actualPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
      // Carry only independent log row IDs through the merge, then read the page payloads.
      const rows = this.prepare(`WITH event_page AS (
          SELECT 0 AS origin, CAST(entry.key AS INTEGER) AS position, json_extract(entry.value, '$.at') AS at, entry.value AS payload
          ${legacy}
          UNION ALL
          SELECT 1 AS origin, rowid AS position, ${settingValueField("data", "at")} AS at, NULL AS payload
          ${from}
          ORDER BY at, origin, position LIMIT ? OFFSET ?
        )
        SELECT event_page.origin, event_page.position,
          CASE WHEN event_page.origin=0 THEN event_page.payload ELSE json_extract(stored.data, '$.value') END AS payload
        FROM event_page LEFT JOIN settings AS stored ON event_page.origin=1 AND stored.rowid=event_page.position
        ORDER BY event_page.at, event_page.origin, event_page.position`)
        .all(runKey, taskId, runId, pageSize, (actualPage - 1) * pageSize) as {
          origin: number; position: number; payload: string;
        }[];
      return { rows, total, actualPage };
    })();
    const parseStartedAt = performance.now();
    const logs = rows.map(({ origin, position, payload }) => {
      const log = JSON.parse(payload) as PublicationTaskRunLog;
      return origin === 1 ? log : { ...log, id: log.id ?? `${runId}:legacy:${position}`, kind: log.kind ?? "task" as const };
    });
    this.reportQuery({ name: "publication-task.timeline-page", operation: "read", durationMs: performance.now() - startedAt,
      sqlMs: parseStartedAt - startedAt, jsonMs: performance.now() - parseStartedAt, rows: logs.length });
    return { logs, total, page: actualPage };
  }
  publicationTaskRunByRequestId(requestId: string): Row | null {
    const startedAt = performance.now();
    const raw = this.prepare(`SELECT data FROM settings INDEXED BY settings_manual_publication_task_request_idx
      WHERE id GLOB 'publication-task:run:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.source') END='manual'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.requestId') END=?
      ORDER BY CASE WHEN json_valid(data) THEN json_extract(data, '$.value.startedAt') END DESC, rowid DESC LIMIT 1`).get(requestId) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const row = raw ? JSON.parse(raw.data) as Row : null;
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-task.run-by-request", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: row ? 1 : 0 });
    return row;
  }
  publicationTaskDashboardRuns(taskIds: readonly string[]) {
    if (!taskIds.length) return [];
    const startedAt = performance.now();
    const selection = publicationTaskDashboardSelection("SELECT NULL, value, NULL FROM json_each(?)");
    const rawRows = this.prepare(`${selection}
      SELECT run.data, selected.active_rowid IS NOT NULL AS busy
      FROM selected JOIN settings AS run ON run.rowid=selected.run_rowid`)
      .all(JSON.stringify(taskIds)) as { data: string; busy: number }[];
    const sqlMs = performance.now() - startedAt;
    const jsonStartedAt = performance.now();
    const rows = rawRows.map(({ data, busy }) => ({ row: JSON.parse(data) as Row, busy: !!busy }));
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: "publication-task.dashboard-runs", operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: rows.length });
    return rows;
  }
  get(table: Table, id: string): Row {
    const startedAt = performance.now();
    const r = this.db
      .prepare(`SELECT data FROM ${this.check(table)} WHERE id=?`)
      .get(id) as { data: string } | undefined;
    const sqlMs = performance.now() - startedAt;
    if (!r) {
      this.reportQuery({ name: `get.${table}`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs: 0, rows: 0 });
      throw Error("NOT_FOUND");
    }
    const jsonStartedAt = performance.now();
    const row = JSON.parse(r.data);
    const jsonMs = performance.now() - jsonStartedAt;
    this.reportQuery({ name: `get.${table}`, operation: "read", durationMs: performance.now() - startedAt, sqlMs, jsonMs, rows: 1 });
    if (table === "accounts" && row.deleted) throw Error("NOT_FOUND");
    return row;
  }
  maybe(table: Table, id: string) {
    try {
      return this.get(table, id);
    } catch {
      return undefined;
    }
  }
  save(table: Table, row: Row): Row {
    const cols = columns[table] || [];
    const names = ["id", "data", ...cols];
    const jsonStartedAt = performance.now();
    const data = JSON.stringify(row);
    const jsonMs = performance.now() - jsonStartedAt;
    const sqlStartedAt = performance.now();
    this.db
      .prepare(
        `INSERT INTO ${this.check(table)}(${names.join(",")}) VALUES(${names.map(() => "?").join(",")}) ON CONFLICT(id) DO UPDATE SET ${names
          .slice(1)
          .map((x) => `${x}=excluded.${x}`)
          .join(",")}`,
      )
      .run(row.id, data, ...cols.map((c) => row[c] ?? null));
    if (table === "accounts" || table === "artists" || table === "works" || table === "units" ||
      (table === "settings" && /^(?:plan-fanqie:|plan-workflow-publication:|tme-ai-submission:|external-publication:tme:|migu-upload-history:)/u.test(row.id))) {
      this.publicationHistoryRevision++;
    }
    let sqlMs = performance.now() - sqlStartedAt;
    if (table === "works") {
      const indexStartedAt = performance.now();
      const rowId = this.prepare("SELECT rowid FROM works WHERE id=?").get(row.id) as { rowid: number };
      this.prepare(`INSERT INTO works_title_keys(workId,titleKey,sourceRowId) VALUES(?,?,?)
        ON CONFLICT(workId) DO UPDATE SET titleKey=excluded.titleKey,sourceRowId=excluded.sourceRowId`)
        .run(row.id, normalizedWorkTitle(String(row.title ?? "")), rowId.rowid);
      sqlMs += performance.now() - indexStartedAt;
    }
    this.reportQuery({ name: `save.${table}`, operation: "write", durationMs: jsonMs + sqlMs, sqlMs, jsonMs, rows: 1 });
    return row;
  }
  append(table: Table, row: Row) {
    if (this.maybe(table, row.id)) return this.get(table, row.id);
    return this.save(table, row);
  }
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }
  invalidatePublicationHistory() { this.publicationHistoryRevision++; }
  audit(type: string, entityId: string, details: Row = {}) {
    const last = this.db
      .prepare("SELECT data FROM audit ORDER BY rowid DESC LIMIT 1")
      .get() as { data: string } | undefined;
    const prev = last ? JSON.parse(last.data).hash : "0".repeat(64);
    const row = {
      id: randomUUID(),
      type,
      entityId,
      details,
      at: new Date().toISOString(),
      prev,
    };
    return this.save("audit", { ...row, hash: hash(row) });
  }
  close() {
    this.unsubscribeIndexMigration?.();
    this.unsubscribeIndexMigration = undefined;
    this.workSearchBackfillStopped = true;
    if (this.workSearchBackfillImmediate) clearImmediate(this.workSearchBackfillImmediate);
    if (this.workSearchBackfillTimer) clearTimeout(this.workSearchBackfillTimer);
    this.workSearchBackfillResolve?.();
    this.workSearchBackfillImmediate = undefined;
    this.workSearchBackfillTimer = undefined;
    this.workTitleBackfillStopped = true;
    if (this.workTitleBackfillImmediate) clearImmediate(this.workTitleBackfillImmediate);
    if (this.workTitleBackfillTimer) clearTimeout(this.workTitleBackfillTimer);
    this.workTitleBackfillResolve?.();
    this.workTitleBackfillImmediate = undefined;
    this.workTitleBackfillTimer = undefined;
    if (this.db.open) this.db.close();
  }
  waitForDeferredIndexMigration() {
    this.deferredIndexMigrationState?.worker.ref();
    return this.deferredIndexMigrationState?.completion ?? Promise.resolve();
  }
  private check(t: Table) {
    if (!tables.includes(t)) throw Error("TABLE");
    return t;
  }
  private initializeWorkSearchIndex() {
    const startedAt = performance.now();
    try {
      this.db.function("work_search_tokens", { deterministic: true }, (title: string, alternateTitle: string) =>
        workSearchTokens(title ?? "", alternateTitle ?? ""));
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS works_search USING fts5(title, alternateTitle, tokenize='trigram');
        CREATE VIRTUAL TABLE IF NOT EXISTS works_search_short USING fts5(tokens, tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS work_search_meta(id INTEGER PRIMARY KEY CHECK(id=1), complete INTEGER NOT NULL, lastRowId INTEGER NOT NULL);
        INSERT OR IGNORE INTO work_search_meta(id, complete, lastRowId) VALUES(1, 0, 0);
        CREATE TRIGGER IF NOT EXISTS works_search_insert AFTER INSERT ON works BEGIN
          INSERT OR REPLACE INTO works_search(rowid, title, alternateTitle) VALUES(NEW.rowid,
            CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.title'), '') ELSE '' END,
            CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.alternateTitle'), '') ELSE '' END);
          INSERT OR REPLACE INTO works_search_short(rowid, tokens) VALUES(NEW.rowid,
            work_search_tokens(CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.title'), '') ELSE '' END,
              CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.alternateTitle'), '') ELSE '' END));
        END;
        CREATE TRIGGER IF NOT EXISTS works_search_update AFTER UPDATE ON works BEGIN
          DELETE FROM works_search WHERE rowid=OLD.rowid;
          DELETE FROM works_search_short WHERE rowid=OLD.rowid;
          INSERT OR REPLACE INTO works_search(rowid, title, alternateTitle) VALUES(NEW.rowid,
            CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.title'), '') ELSE '' END,
            CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.alternateTitle'), '') ELSE '' END);
          INSERT OR REPLACE INTO works_search_short(rowid, tokens) VALUES(NEW.rowid,
            work_search_tokens(CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.title'), '') ELSE '' END,
              CASE WHEN json_valid(NEW.data) THEN COALESCE(json_extract(NEW.data, '$.alternateTitle'), '') ELSE '' END));
        END;
        CREATE TRIGGER IF NOT EXISTS works_search_delete AFTER DELETE ON works BEGIN
          DELETE FROM works_search WHERE rowid=OLD.rowid;
          DELETE FROM works_search_short WHERE rowid=OLD.rowid;
        END`);
      this.workSearchEnabled = true;
      const state = this.prepare("SELECT complete FROM work_search_meta WHERE id=1").get() as { complete: number };
      if (state.complete) return;
      this.startWorkSearchBackfill();
      this.reportQuery({ name: "works.search-index-init", operation: "write", durationMs: performance.now() - startedAt, sqlMs: performance.now() - startedAt, jsonMs: 0, rows: 0 });
    } catch {
      // FTS5 may be unavailable in an older SQLite runtime. Keep the app usable
      // with the bounded LIKE fallback instead of failing database startup.
      this.workSearchEnabled = false;
      this.reportQuery({ name: "works.search-index-unavailable", operation: "read", durationMs: performance.now() - startedAt, sqlMs: performance.now() - startedAt, jsonMs: 0, rows: 0 });
    }
  }
  private startWorkSearchBackfill() {
    this.workSearchBackfillPromise = new Promise(resolve => { this.workSearchBackfillResolve = resolve; });
    const schedule = () => {
      if (this.workSearchBackfillStopped || !this.db.open) { this.workSearchBackfillResolve?.(); return; }
      this.workSearchBackfillImmediate = setImmediate(() => {
        this.workSearchBackfillImmediate = undefined;
        if (this.workSearchBackfillStopped || !this.db.open) { this.workSearchBackfillResolve?.(); return; }
        const changesBefore = this.totalChanges();
        try {
          const complete = this.db.transaction(() => {
            const state = this.prepare("SELECT complete, lastRowId FROM work_search_meta WHERE id=1").get() as { complete: number; lastRowId: number };
            if (state.complete) return true;
            const rows = this.prepare(`SELECT rowid, CASE WHEN json_valid(data) THEN COALESCE(json_extract(data, '$.title'), '') ELSE '' END AS title,
                CASE WHEN json_valid(data) THEN COALESCE(json_extract(data, '$.alternateTitle'), '') ELSE '' END AS alternateTitle
              FROM works WHERE rowid > ? ORDER BY rowid LIMIT 500`).all(state.lastRowId) as { rowid: number; title: string; alternateTitle: string }[];
            if (!rows.length) {
              this.prepare("UPDATE work_search_meta SET complete=1 WHERE id=1").run();
              return true;
            }
            const insert = this.prepare("INSERT OR REPLACE INTO works_search(rowid, title, alternateTitle) VALUES(?, ?, ?)");
            const insertShort = this.prepare("INSERT OR REPLACE INTO works_search_short(rowid, tokens) VALUES(?, ?)");
            for (const row of rows) {
              insert.run(row.rowid, row.title, row.alternateTitle);
              insertShort.run(row.rowid, workSearchTokens(row.title, row.alternateTitle));
            }
            this.prepare("UPDATE work_search_meta SET lastRowId=? WHERE id=1").run(rows.at(-1)!.rowid);
            return false;
          }).immediate();
          if (complete) { this.workSearchBackfillResolve?.(); return; }
          schedule();
        } catch {
          this.workSearchBackfillTimer = setTimeout(schedule, 1000);
        } finally {
          this.workIndexChanges += this.totalChanges() - changesBefore;
        }
      });
    };
    schedule();
  }
  private initializeWorkTitleIndex() {
    const state = this.prepare("SELECT complete FROM works_title_meta WHERE id=1").get() as { complete: number };
    if (!state.complete) this.startWorkTitleBackfill();
  }
  private startWorkTitleBackfill() {
    this.workTitleBackfillPromise = new Promise(resolve => { this.workTitleBackfillResolve = resolve; });
    const schedule = () => {
      if (this.workTitleBackfillStopped || !this.db.open) { this.workTitleBackfillResolve?.(); return; }
      this.workTitleBackfillImmediate = setImmediate(() => {
        this.workTitleBackfillImmediate = undefined;
        if (this.workTitleBackfillStopped || !this.db.open) { this.workTitleBackfillResolve?.(); return; }
        const changesBefore = this.totalChanges();
        try {
          const complete = this.db.transaction(() => {
            const state = this.prepare("SELECT complete,lastRowId FROM works_title_meta WHERE id=1").get() as { complete: number; lastRowId: number };
            if (state.complete) return true;
            const rows = this.prepare("SELECT rowid,id,data FROM works WHERE rowid>? ORDER BY rowid LIMIT 500")
              .all(state.lastRowId) as { rowid: number; id: string; data: string }[];
            if (!rows.length) {
              this.prepare("UPDATE works_title_meta SET complete=1 WHERE id=1").run();
              return true;
            }
            const upsert = this.prepare(`INSERT INTO works_title_keys(workId,titleKey,sourceRowId) VALUES(?,?,?)
              ON CONFLICT(workId) DO UPDATE SET titleKey=excluded.titleKey,sourceRowId=excluded.sourceRowId`);
            for (const row of rows) upsert.run(row.id, normalizedWorkTitle(JSON.parse(row.data).title ?? ""), row.rowid);
            this.prepare("UPDATE works_title_meta SET lastRowId=? WHERE id=1").run(rows.at(-1)!.rowid);
            return false;
          }).immediate();
          if (complete) { this.workTitleBackfillResolve?.(); return; }
          this.workTitleBackfillTimer = setTimeout(schedule, 1000);
        } catch {
          this.workTitleBackfillTimer = setTimeout(schedule, 1000);
        } finally {
          this.workIndexChanges += this.totalChanges() - changesBefore;
        }
      });
    };
    schedule();
  }
  private reportQuery(sample: RepositoryQuerySample) {
    try { this.onQuery?.(sample); } catch { /* Diagnostics must not interrupt repository work. */ }
  }
}
