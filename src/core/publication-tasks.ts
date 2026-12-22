import { randomUUID } from "node:crypto";
import { MembershipPolicyError, type MembershipPolicyFailure } from "../shared/membership-policy";
import { DateTime } from "luxon";
import {
  PublicationTaskDeleteSchema, PublicationTaskPlanToggleSchema, PublicationTaskSaveSchema, PublicationTaskStartSchema, PublicationTaskToggleSchema,
  enabledPublicationTaskPlanIds,
  publicationRunActive, publicationRunActivityCursorKey, publicationRunKey, publicationRunLogKey, publicationTaskKey, publicationTaskNeedsPlanConfirmation,
  type PublicationDispatch, type PublicationExecution, type PublicationPlan, type PublicationRunState,
  type PublicationTask, type PublicationTaskActivity, type PublicationTaskList, type PublicationTaskPage, type PublicationTaskRun, type PublicationTaskRunLog,
  type PublicationTaskHistoryPage, type PublicationTaskTimelinePage,
} from "../shared/publication-tasks";
import type { Repository, Row } from "./database";
import type { PlanCenterRun } from "../shared/plan-center";
import { workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";

type Ports = {
  permissionForPlans?: (planIds: readonly string[], linkedRunIds?: readonly string[]) => MembershipPolicyFailure | undefined;
  now: () => Date;
  plans: (ids: readonly string[]) => PublicationPlan[];
  scheduledPlanConflicts: (planIds: readonly string[], occurrence: string) => string[];
  startPlan: (plan: PublicationPlan, requestId: string, includePlanPublication: boolean, prepareContract?: boolean) => string | null;
  observePlanState: (id: string) => string | undefined;
  observePlan: (id: string, includeActivities?: boolean) => { state: string; detail?: string; failure?: string; activities?: PublicationTaskActivity[] } | undefined;
  trackPlanTimelines?: boolean;
  planLinked?: (link: PlanLinkDiagnostic) => void;
  stopPlan: (id: string) => void;
  observePublication: (dispatch: PublicationDispatch, prepareContract?: boolean) => { state: PublicationRunState; detail: string; activities?: PublicationTaskActivity[] };
};

type PlanLinkDiagnostic = {
  taskRunId: string;
  planRunId: string;
  predecessor?: { planRunId: string; observedAt: string; observedSince: number };
};

type ActivityCursor = { runId: string; sources: Record<string, { fingerprint: string; at: string }> };

export function publicationOwnerActive(repo: Repository, ownerId?: string) {
  if (!ownerId) return true;
  const run = repo.maybe("settings", publicationRunKey + ownerId)?.value as PublicationTaskRun | undefined;
  if (run) return publicationRunActive(run.state);
  const plan = repo.maybe("settings", "plan-center:run:" + ownerId)?.value as PlanCenterRun | undefined;
  return !!plan && !plan.stopRequested && ["running", "waiting", "blocked"].includes(plan.state) &&
    plan.snapshot.authorization.publish && workflowPublicationPlatforms(plan.snapshot.workflow?.graph).length > 0;
}

export function latestPublicationOccurrence(execution: PublicationExecution, after: string, now: string) {
  if (execution.kind === "manual") return;
  const end = DateTime.fromISO(now).setZone("Asia/Shanghai");
  let at: DateTime;
  if (execution.unit === "hour") {
    at = end.startOf("hour").set({ minute: execution.minute });
    if (at > end) at = at.minus({ hours: 1 });
  } else {
    const [hour, minute] = execution.localTime.split(":").map(Number);
    const time = { hour, minute };
    if (execution.unit === "day") {
      at = end.startOf("day").set(time);
      if (at > end) at = at.minus({ days: 1 });
    } else if (execution.unit === "week") {
      at = end.startOf("week").plus({ days: execution.weekday - 1 }).set(time);
      if (at > end) at = at.minus({ weeks: 1 });
    } else {
      const inMonth = (month: DateTime) => month.startOf("month").set({ ...time, day: Math.min(execution.day, month.daysInMonth!) });
      at = inMonth(end);
      if (at > end) at = inMonth(end.minus({ months: 1 }));
    }
  }
  return at.toMillis() > Date.parse(after) ? at.toUTC().toISO()! : undefined;
}

function errorDetail(error: unknown) {
  if (error instanceof MembershipPolicyError) return error.failure.message;
  return error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message) ? error.message : "PUBLICATION_TASK_STEP_FAILED";
}

function describePlan(run: PublicationTaskRun, planId: string) {
  const planIds = run.snapshot.steps[0].planIds;
  const index = planIds.indexOf(planId);
  const title = run.plans.find(plan => plan.id === planId)?.title ?? "不可用计划";
  return index < 0 ? planId : `${index + 1}/${planIds.length} · ${title}`;
}

function withDeferredPlanIds(run: PublicationTaskRun, planIds: string[]) {
  const updated = { ...run };
  if (planIds.length) updated.deferredPlanIds = planIds;
  else delete updated.deferredPlanIds;
  return updated;
}

export function overlapsOccurrence(startedAt: string, finishedAt: string, occurrence: number) {
  return Date.parse(startedAt) <= occurrence && occurrence < Date.parse(finishedAt);
}

function linkedPlanActive(state: string | undefined) {
  return !!state && !["completed", "failed", "stopped", "blocked"].includes(state);
}

export class PublicationTaskService {
  constructor(private repo: Repository, private ports: Ports) {}
  private now() { return this.ports.now().toISOString(); }
  private definitions() {
    return this.repo.settingsByPrefix(publicationTaskKey).map(row => row.value as PublicationTask);
  }
  private runs(taskId?: string) {
    if (taskId) return this.repo.publicationTaskRunsByTaskId(taskId).map(row => row.value as PublicationTaskRun);
    return this.repo.settingsByPrefix(publicationRunKey)
      .map(row => row.value as PublicationTaskRun).reverse().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  private putTask(task: PublicationTask) {
    this.repo.save("settings", { id: publicationTaskKey + task.id, value: task });
    return task;
  }
  private putRun(run: PublicationTaskRun) {
    this.repo.save("settings", { id: publicationRunKey + run.id, value: run });
    return run;
  }
  private recordActivities(run: PublicationTaskRun, activities: PublicationTaskActivity[]) {
    if (!activities.length) return;
    const cursorId = publicationRunActivityCursorKey + run.id;
    const cursor = this.repo.maybe("settings", cursorId)?.value as ActivityCursor | undefined;
    const sources = { ...(cursor?.sources ?? {}) };
    const cutoff = this.ports.now().getTime() - diagnosticRetentionMs;
    let changed = false;
    for (const activity of activities) {
      // Old source rows may remain after their activity log and fingerprint have expired.
      if (Date.parse(activity.at) < cutoff) continue;
      const previous = sources[activity.sourceId];
      if (previous?.fingerprint === activity.fingerprint) continue;
      const log: PublicationTaskRunLog = {
        id: randomUUID(), at: activity.at || this.now(), state: run.state, detail: activity.detail,
        kind: activity.kind, planId: activity.planId, planRunId: activity.planRunId,
        itemId: activity.itemId, itemOrdinal: activity.itemOrdinal, itemTitle: activity.itemTitle, stage: activity.stage,
      };
      this.repo.save("settings", { id: publicationRunLogKey + run.id + ":" + log.id, value: { ...log, runId: run.id, taskId: run.taskId } });
      sources[activity.sourceId] = { fingerprint: activity.fingerprint, at: log.at };
      changed = true;
    }
    if (changed) this.repo.save("settings", { id: cursorId, value: { runId: run.id, sources } satisfies ActivityCursor });
  }
  private task(id: string, expectedRevision?: number) {
    const task = this.repo.maybe("settings", publicationTaskKey + id)?.value as PublicationTask | undefined;
    if (!task || task.deleted) throw Error("NOT_FOUND");
    if (expectedRevision !== undefined && task.revision !== expectedRevision) throw Error("REVISION_CONFLICT");
    return task;
  }
  private resolvePlans(task: Pick<PublicationTask, "steps">) {
    const ids = task.steps[0].planIds;
    const options = new Map(this.ports.plans(ids).map(plan => [plan.id, plan]));
    return ids.flatMap(id => {
      const plan = options.get(id);
      return plan ? [plan] : [];
    });
  }

  private activeLinkedPlan(run: PublicationTaskRun) {
    // A blocked child is a settled failure for task scheduling.
    return run.linked.find(link => linkedPlanActive(this.ports.observePlanState(link.id)));
  }
  private controlRuns(taskId: string) {
    return this.repo.publicationTaskControlRuns(taskId)
      .map(({ row, linkedCandidateIds }) => ({ run: row.value as PublicationTaskRun, linkedCandidateIds }));
  }
  private controlRunHasActiveWork(run: PublicationTaskRun, linkedCandidateIds: string[]) {
    return publicationRunActive(run.state) || linkedCandidateIds.some(id => linkedPlanActive(this.ports.observePlanState(id)));
  }
  private taskHasActiveWork(taskId: string) {
    return this.controlRuns(taskId).some(({ run, linkedCandidateIds }) => this.controlRunHasActiveWork(run, linkedCandidateIds));
  }
  private occurrenceOccupied(taskId: string, due: string) {
    if (this.repo.publicationTaskScheduledRequestExists(taskId, due) || this.taskHasActiveWork(taskId)) return true;
    const occurrence = Date.parse(due);
    for (const { startedAt, updatedAt } of this.repo.publicationTaskOccurrenceWindows(taskId, occurrence)) {
      if (overlapsOccurrence(startedAt, updatedAt, occurrence)) return true;
    }
    return false;
  }

  private summarizeTask(task: PublicationTask, selected?: { row?: Row; busy: boolean },
    selectedRuns?: Map<string, PublicationTaskRun>): PublicationTaskList["tasks"][number] {
    const run = selected?.row?.value as PublicationTaskRun | undefined;
    if (!run) return { task };
    selectedRuns?.set(run.id, run);
    const { snapshot, logs, ...summary } = run;
    if (selected?.busy && !publicationRunActive(summary.state)) {
      summary.state = "waiting";
      const link = this.activeLinkedPlan(run);
      const active = link && this.ports.observePlan(link.id, false);
      if (link && active && linkedPlanActive(active.state)) {
        summary.detail = "关联计划执行中 · " + describePlan(run, link.planId) + (active.detail ? " · " + active.detail : "");
      }
    }
    return { task, run: summary };
  }

  private dashboard(tasks: PublicationTask[], selectedRuns?: Map<string, PublicationTaskRun>): PublicationTaskList["tasks"] {
    const selected = this.repo.publicationTaskDashboardRuns(tasks.map(task => task.id));
    const runsByTask = new Map(selected.map(entry => [entry.row.value.taskId, entry]));
    return tasks.map(task => this.summarizeTask(task, runsByTask.get(task.id), selectedRuns));
  }
  list(): PublicationTaskList["tasks"] {
    return this.repo.db.transaction(() => this.dashboard(this.definitions().filter(task => !task.deleted)))();
  }
  listPage(input: { query: string; status: string; page: number; pageSize: number },
    selectedRuns?: Map<string, PublicationTaskRun>): Omit<PublicationTaskPage, "plans" | "revisionToken"> {
    const query = input.query.trim();
    const pageSize = Math.max(1, Math.min(100, Math.floor(input.pageSize)));
    let page = Math.max(1, Math.floor(input.page));
    return this.repo.db.transaction(() => {
      if (input.status) {
        const result = this.repo.publicationTaskDashboardStatusPage(query, input.status, page, pageSize);
        return { tasks: result.entries.map(entry => this.summarizeTask(entry.task.value as PublicationTask, entry, selectedRuns)),
          total: result.total, page: result.page, pageSize };
      }
      let result = this.repo.publicationTaskDefinitionPage(query, (page - 1) * pageSize, pageSize);
      const pageCount = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > pageCount) {
        page = pageCount;
        result = this.repo.publicationTaskDefinitionPage(query, (page - 1) * pageSize, pageSize);
      }
      const tasks = result.rows.map(row => row.value as PublicationTask);
      return { tasks: this.dashboard(tasks, selectedRuns), total: result.total, page, pageSize };
    })();
  }
  dashboardTask(id: string): PublicationTaskList["tasks"][number] {
    return this.repo.db.transaction(() => this.summarizeTask(this.task(id), this.repo.publicationTaskDashboardRuns([id])[0]))();
  }
  history(id: string) {
    const runs = this.runs(id);
    if (!runs.length) return runs;
    const logs = this.repo.settingsByPrefix(publicationRunLogKey, { path: "$.value.taskId", values: [id] })
      .map(row => row.value as PublicationTaskRunLog & { runId: string; taskId: string });
    const byRun = new Map<string, PublicationTaskRunLog[]>();
    for (const log of logs) {
      const entries = byRun.get(log.runId);
      if (entries) entries.push(log);
      else byRun.set(log.runId, [log]);
    }
    return runs.map(run => {
      const legacy = (Array.isArray(run.logs) ? run.logs : []).map((log, index) => ({
        ...log, id: log.id ?? `${run.id}:legacy:${index}`, kind: log.kind ?? "task" as const,
      }));
      const merged = [...legacy, ...(byRun.get(run.id) ?? [])].sort((a, b) => a.at.localeCompare(b.at));
      return { ...run, logs: merged };
    });
  }
  historyPage(input: { id: string; page: number; pageSize: number; anchorRunId?: string }): PublicationTaskHistoryPage {
    const { id, page, pageSize, anchorRunId } = input;
    return { ...this.repo.publicationTaskHistoryPage(id, page, pageSize, anchorRunId), pageSize };
  }
  timelinePage(input: { id: string; runId: string; page: number; pageSize: number }): PublicationTaskTimelinePage {
    const { id, runId, page, pageSize } = input;
    return { ...this.repo.publicationTaskTimelinePage(id, runId, page, pageSize), pageSize };
  }
  pruneLogsBefore(cutoff: number, cursors: { runs?: string; logs?: string; activities?: string } = {}, limit = 50) {
    const requestedLimit = Number.isFinite(limit) ? Math.floor(limit) : 50;
    const pageLimit = Math.max(1, Math.min(500, requestedLimit));
    const runRows = this.repo.settingsPageByPrefix(publicationRunKey, cursors.runs ?? "", pageLimit);
    const logRows = this.repo.settingsPageByPrefix(publicationRunLogKey, cursors.logs ?? "", pageLimit);
    const activityRows = this.repo.settingsPageByPrefix("plan-center:activity:", cursors.activities ?? "", pageLimit);
    let updatedRuns = 0, deletedLogs = 0, deletedActivities = 0, updatedCursors = 0;
    this.repo.transaction(() => {
      for (const row of runRows) {
        const run = row.value as PublicationTaskRun;
        const previous = Array.isArray(run.logs) ? run.logs : [];
        const logs = previous.filter(entry => typeof entry?.at === "string" && Date.parse(entry.at) >= cutoff);
        const cursorId = publicationRunActivityCursorKey + run.id;
        const cursor = this.repo.maybe("settings", cursorId)?.value as ActivityCursor | undefined;
        const sources = Object.fromEntries(Object.entries(cursor?.sources ?? {})
          .filter(([, entry]) => Date.parse(entry.at) >= cutoff));
        const previousSources = Object.keys(cursor?.sources ?? {});
        if (logs.length !== previous.length) {
          this.putRun({ ...run, logs });
          updatedRuns++;
        }
        if (Object.keys(sources).length !== previousSources.length) {
          if (Object.keys(sources).length) this.repo.save("settings", { id: cursorId, value: { runId: run.id, sources } satisfies ActivityCursor });
          else if (cursor) this.repo.db.prepare("DELETE FROM settings WHERE id=?").run(cursorId);
          updatedCursors++;
        }
      }
      for (const row of logRows) {
        if (Date.parse(row.value?.at) < cutoff) {
          this.repo.db.prepare("DELETE FROM settings WHERE id=?").run(row.id);
          deletedLogs++;
        }
      }
      for (const row of activityRows) {
        const at = Date.parse(row.value?.at);
        if (!Number.isFinite(at) || at < cutoff) {
          this.repo.db.prepare("DELETE FROM settings WHERE id=?").run(row.id);
          deletedActivities++;
        }
      }
    });
    const lastId = (rows: Row[], previous: string | undefined) => rows.length ? rows[rows.length - 1].id : previous ?? "";
    return {
      cursors: {
        runs: lastId(runRows, cursors.runs), logs: lastId(logRows, cursors.logs), activities: lastId(activityRows, cursors.activities),
      },
      runsDone: runRows.length < pageLimit, logsDone: logRows.length < pageLimit, activitiesDone: activityRows.length < pageLimit,
      scannedRuns: runRows.length, scannedLogs: logRows.length, scannedActivities: activityRows.length,
      updatedRuns, updatedCursors, deletedLogs, deletedActivities,
    };
  }
  save(raw: unknown) {
    const input = PublicationTaskSaveSchema.parse(raw);
    return this.repo.transaction(() => {
      const previous = this.repo.maybe("settings", publicationTaskKey + input.task.id)?.value as PublicationTask | undefined;
      if (previous?.deleted || (previous?.revision ?? null) !== input.expectedRevision) throw Error("REVISION_CONFLICT");
      if (this.taskHasActiveWork(input.task.id)) throw Error("PUBLICATION_TASK_ACTIVE");
      if (this.resolvePlans(input.task).length !== input.task.steps[0].planIds.length) throw Error("PUBLICATION_PLAN_UNAVAILABLE");
      const added = input.task.steps[0].planIds.filter(id => !previous?.steps[0].planIds.includes(id));
      const denied = this.ports.permissionForPlans?.(added);
      if (denied) throw new MembershipPolicyError(denied);
      const disabledPlanIds = input.task.steps[0].planIds.filter(id => previous?.disabledPlanIds?.includes(id));
      return this.putTask({ ...input.task, ...(disabledPlanIds.length && { disabledPlanIds }),
        revision: (previous?.revision ?? 0) + 1, enabled: previous?.enabled ?? true, cursor: this.now() });
    });
  }
  toggle(raw: unknown) {
    const { id, expectedRevision, enabled } = PublicationTaskToggleSchema.parse(raw);
    return this.repo.transaction(() => {
      const task = this.task(id, expectedRevision);
      if (this.taskHasActiveWork(id)) throw Error("PUBLICATION_TASK_ACTIVE");
      const denied = enabled ? this.ports.permissionForPlans?.(enabledPublicationTaskPlanIds(task)) : undefined;
      if (denied) throw new MembershipPolicyError(denied);
      return this.putTask({ ...task, enabled, revision: task.revision + 1, cursor: this.now() });
    });
  }
  togglePlan(raw: unknown) {
    const { id, planId, expectedRevision, enabled } = PublicationTaskPlanToggleSchema.parse(raw);
    return this.repo.transaction(() => {
      const task = this.task(id, expectedRevision);
      if (!task.steps[0].planIds.includes(planId)) throw Error("PUBLICATION_PLAN_UNAVAILABLE");
      const disabled = new Set(task.disabledPlanIds);
      if (enabled === !disabled.has(planId)) return task;
      const denied = enabled ? this.ports.permissionForPlans?.([planId]) : undefined;
      if (denied) throw new MembershipPolicyError(denied);
      if (enabled) disabled.delete(planId);
      else disabled.add(planId);
      const updated = { ...task, revision: task.revision + 1 };
      if (disabled.size) updated.disabledPlanIds = [...disabled];
      else delete updated.disabledPlanIds;
      // When resuming an all-off task, don't catch up occurrences from its paused period.
      if (enabled && disabled.size === task.steps[0].planIds.length - 1) updated.cursor = this.now();
      return this.putTask(updated);
    });
  }
  delete(raw: unknown) {
    const { id, expectedRevision } = PublicationTaskDeleteSchema.parse(raw);
    return this.repo.transaction(() => {
      const task = this.task(id, expectedRevision);
      if (this.taskHasActiveWork(id)) throw Error("PUBLICATION_TASK_ACTIVE");
      this.putTask({ ...task, enabled: false, deleted: true, revision: task.revision + 1 });
      return { id };
    });
  }
  private startTask(task: PublicationTask, requestId: string, source: PublicationTaskRun["source"], skippedPlanIds: string[] = []) {
    const at = this.now();
    const { prepareContract: _legacyChoice, ...snapshot } = task;
    const run: PublicationTaskRun = {
      id: randomUUID(), taskId: task.id, requestId, source, snapshot, plans: [], linked: [],
      ...(skippedPlanIds.length ? { skippedPlanIds } : {}),
      state: "running", detail: "任务已启动", startedAt: at, updatedAt: at,
      logs: [{ at, state: "running", detail: source === "manual" ? "手动启动" : "定时启动", kind: "task" }],
    };
    try {
      run.plans = this.resolvePlans(task);
      const denied = this.ports.permissionForPlans?.(enabledPublicationTaskPlanIds(task));
      if (denied) return this.note(run, "failed", denied.message);
      if (publicationTaskNeedsPlanConfirmation(task, run.plans)) throw Error("PUBLICATION_PLAN_CONFIRMATION_REQUIRED");
      return this.putRun(run);
    } catch (error) { return this.note(run, "failed", errorDetail(error)); }
  }
  start(raw: unknown) {
    const { id, requestId, expectedRevision } = PublicationTaskStartSchema.parse(raw);
    const started = this.repo.transaction(() => {
      const existing = this.repo.publicationTaskRunByRequestId(requestId)?.value as PublicationTaskRun | undefined;
      if (existing) {
        if (existing.taskId !== id || existing.snapshot.revision !== expectedRevision) throw Error("REQUEST_ID_CONFLICT");
        return existing;
      }
      const task = this.task(id, expectedRevision);
      if (!task.enabled) throw Error("PUBLICATION_TASK_DISABLED");
      if (this.taskHasActiveWork(id)) throw Error("PUBLICATION_TASK_ACTIVE");
      if (!enabledPublicationTaskPlanIds(task).length) throw Error("PUBLICATION_TASK_NO_ENABLED_PLANS");
      return this.startTask(task, requestId, "manual");
    });
    // Start the first linked plan in the same foreground action. Later plans stay
    // sequential and are advanced by the coalesced scheduler tick after each result.
    if (publicationRunActive(started.state) && !started.dispatch) {
      try { this.reportPlanLinked(this.advance(started)); }
      catch (error) { this.note(started, "failed", errorDetail(error)); }
    }
    return (this.repo.maybe("settings", publicationRunKey + started.id)?.value as PublicationTaskRun | undefined) ?? started;
  }
  private note(run: PublicationTaskRun, state: PublicationRunState, detail: string) {
    if (run.state === state && run.detail === detail) return run;
    const at = this.now();
    const logs = Array.isArray(run.logs) ? run.logs : [];
    if (this.ports.trackPlanTimelines && !publicationRunActive(state)) this.repo.removePlanTimelineObservations(run.id);
    return this.putRun({ ...run, state, detail, updatedAt: at, logs: [...logs, { at, state, detail, kind: "task" }] });
  }
  private recordPlanFailure(run: PublicationTaskRun, planId: string, reason: string) {
    const planFailures = [...(run.planFailures ?? []), { planId, reason }];
    const deferredPlanIds = (run.deferredPlanIds ?? []).filter(id => id !== planId);
    return this.note(withDeferredPlanIds({ ...run, planFailures }, deferredPlanIds), "running",
      "计划失败 · " + describePlan(run, planId) + " · " + reason);
  }
  stop(id: string) {
    return this.repo.transaction(() => {
      // Accept the task id used by the current UI, while retaining compatibility with
      // older callers that passed a publication run id.
      const taskRecord = this.repo.maybe("settings", publicationTaskKey + id)?.value as PublicationTask | undefined;
      const runRecord = taskRecord ? undefined : this.repo.maybe("settings", publicationRunKey + id)?.value as PublicationTaskRun | undefined;
      const taskId = taskRecord?.id ?? runRecord?.taskId;
      if (!taskId) throw Error("NOT_FOUND");
      this.task(taskId);
      const activeRuns = this.controlRuns(taskId).filter(({ run, linkedCandidateIds }) => this.controlRunHasActiveWork(run, linkedCandidateIds));
      if (!activeRuns.length) throw Error("PUBLICATION_TASK_NOT_ACTIVE");
      for (const { run, linkedCandidateIds } of activeRuns) {
        const wasActive = this.controlRunHasActiveWork(run, linkedCandidateIds);
        const stopFailures: string[] = [];
        for (const link of run.linked.filter(row => row.owned)) {
          const state = this.ports.observePlanState(link.id);
          if (state && !["completed", "failed", "stopped"].includes(state)) {
            try { this.ports.stopPlan(link.id); }
            catch { stopFailures.push(describePlan(run, link.planId)); }
          }
        }
        if (wasActive) {
          this.note(run, "stopped", stopFailures.length
            ? `已停止本次任务并发送停止请求；${stopFailures.length} 个计划仍待停止确认 · ${stopFailures.join("、")}`
            : "已停止本次任务并停止关联计划");
        }
      }
      return this.repo.latestPublicationTaskRun(taskId)?.value as PublicationTaskRun;
    });
  }

  tick() {
    const now = this.now();
    for (const definition of this.repo.enabledPublicationTaskDefinitions("scheduled")) {
      const task = definition.value as PublicationTask;
      this.repo.transaction(() => {
        const current = this.task(task.id);
        const due = latestPublicationOccurrence(current.execution, current.cursor, now);
        if (!due || !current.enabled) return;
        if (!this.occurrenceOccupied(current.id, due)) {
          const planIds = enabledPublicationTaskPlanIds(current);
          if (planIds.length) {
            const skippedPlanIds = this.ports.scheduledPlanConflicts(planIds, due);
            if (skippedPlanIds.length < planIds.length) this.startTask(current, due, "scheduled", skippedPlanIds);
          }
        }
        // Consume this occurrence even if an execution is already in progress.
        this.putTask({ ...current, cursor: due });
      });
    }
    const active = this.repo.activePublicationTaskRuns();
    if (this.ports.trackPlanTimelines)
      this.repo.removeInactivePlanTimelineObservations(active.map(row => row.value.id));
    this.advanceActiveRuns(active);
  }
  advancePlanOutcomes() {
    this.advanceActiveRuns(this.repo.takePublicationTaskPlanOutcomeParents());
  }
  private advanceActiveRuns(rows: readonly Row[]) {
    for (const row of rows) {
      const entry = row.value as PublicationTaskRun;
      const linked = this.repo.transaction(() => {
        const run = this.repo.get("settings", publicationRunKey + entry.id).value as PublicationTaskRun;
        if (!publicationRunActive(run.state)) return;
        try { return this.advance(run); }
        catch (error) { this.note(run, "failed", errorDetail(error)); }
      });
      this.reportPlanLinked(linked);
    }
  }
  private reportPlanLinked(link: PlanLinkDiagnostic | undefined) {
    if (!link) return;
    try { this.ports.planLinked?.(link); }
    catch { /* Diagnostics must not change task results. */ }
  }
  private advance(run: PublicationTaskRun): PlanLinkDiagnostic | undefined {
    if (run.dispatch) {
      const { state, detail, activities = [] } = this.ports.observePublication(run.dispatch, run.snapshot.prepareContract);
      this.recordActivities(run, activities);
      this.note(run, state, detail);
      return;
    }
    const planIds = run.snapshot.steps[0].planIds;
    if (this.ports.permissionForPlans) {
      const enabled = new Set(enabledPublicationTaskPlanIds(this.task(run.taskId)));
      const denied = this.ports.permissionForPlans(planIds.filter(id => enabled.has(id)), run.linked.map(link => link.id));
      if (denied) {
        this.note(run, "waiting", denied.message);
        return;
      }
    }
    const failedPlans = new Set(run.planFailures?.map(failure => failure.planId));
    const skippedPlans = new Set(run.skippedPlanIds);
    const links = run.linked.filter(link => !failedPlans.has(link.planId));
    const pending = this.ports.trackPlanTimelines && links.length
      ? this.repo.pendingPlanTimelineReads(run.id, links.map(link => link.id)) : undefined;
    const observed = links.map(link => ({
      link, result: this.ports.observePlan(link.id, !pending || pending.ids.has(link.id)),
    }));
    const lastObserved = this.ports.planLinked ? observed.at(-1) : undefined;
    const predecessor = lastObserved?.result && (lastObserved.result.failure !== undefined ||
      ["completed", "failed", "stopped", "blocked"].includes(lastObserved.result.state))
      ? { planRunId: lastObserved.link.id, observedAt: this.now(), observedSince: performance.now() } : undefined;
    const activities = observed.flatMap(row => row.result?.activities ?? []);
    if (pending?.ids.size) {
      // Commit the log, its deduplication cursor, and the acknowledgment together.
      this.repo.transaction(() => {
        this.recordActivities(run, activities);
        this.repo.markPlanTimelinesRead(run.id, pending.ids, pending.dataVersion);
      });
    } else this.recordActivities(run, activities);
    for (const { link, result } of observed) {
      if (result && result.failure === undefined && !["failed", "stopped", "blocked"].includes(result.state)) continue;
      const reason = result?.failure ?? result?.detail ??
        (!result ? "找不到该计划的执行记录" : result.state === "stopped" ? "计划已停止" : result.state === "blocked" ? "计划执行受阻" : "计划执行失败");
      failedPlans.add(link.planId);
      run = this.recordPlanFailure(run, link.planId, reason);
    }
    let deferredPlanIds = run.deferredPlanIds ?? [];
    const current = observed.find(row => !failedPlans.has(row.link.planId) && row.result?.state !== "completed");
    const disabledPlans = new Set(run.disabledPlanIds);
    const unresolved = planIds.filter(id => !failedPlans.has(id) && !skippedPlans.has(id) && !disabledPlans.has(id) &&
      !run.linked.some(link => link.planId === id));
    if (!current && unresolved.length) {
      const disabled = new Set(this.task(run.taskId).disabledPlanIds);
      while (unresolved.length && disabled.has(unresolved[0])) {
        const id = unresolved.shift()!;
        disabledPlans.add(id);
        deferredPlanIds = deferredPlanIds.filter(planId => planId !== id);
        run = this.note(withDeferredPlanIds({ ...run, disabledPlanIds: [...disabledPlans] }, deferredPlanIds), "running",
          "已跳过关闭的计划 · " + describePlan(run, id));
      }
    }
    // Keep each task's plans sequential: don't launch a later plan while an earlier
    // linked run is still active, but let completed, failed, stopped, and blocked
    // outcomes release the next plan in the same tick that observes the result.
    const nextId = current ? undefined : unresolved[0];
    const status = (linked: PublicationTaskRun["linked"], deferred = deferredPlanIds) => {
      const scheduled = new Set([...linked.map(link => link.planId), ...failedPlans, ...skippedPlans, ...disabledPlans]);
      if (current) {
        const actionRequired = current.result?.state === "action_required";
        return {
          state: actionRequired ? "action_required" as const : "waiting" as const,
          detail: "关联计划执行中 · " + describePlan(run, current.link.planId) + ` · 已调度 ${scheduled.size}/${planIds.length}` +
            (actionRequired && current.result?.detail ? " · " + current.result.detail : ""),
        };
      }
      if (deferred.length) return { state: "waiting" as const, detail: "等待同计划执行结束 · " + describePlan(run, deferred[0]) +
        ` · 已调度 ${scheduled.size}/${planIds.length}` };
      return { state: "running" as const, detail: `继续调度计划 · 已调度 ${scheduled.size}/${planIds.length}` };
    };
    if (nextId) {
      const next = run.plans.find(plan => plan.id === nextId);
      if (!next) {
        this.recordPlanFailure(run, nextId, "PUBLICATION_PLAN_UNAVAILABLE");
        return;
      }
      try {
        return this.repo.transaction(() => {
          if (run.snapshot.steps[1] && next.publishes) throw Error("PUBLICATION_PLAN_CONFIRMATION_REQUIRED");
          const includePlanPublication = run.snapshot.consent === true && !run.snapshot.steps[1];
          const occupied = run.source === "scheduled" && this.ports.scheduledPlanConflicts([nextId], run.requestId).length > 0;
          const id = occupied ? null :
            this.ports.startPlan(next, "publication:" + run.id + ":" + nextId, includePlanPublication, run.snapshot.prepareContract);
          if (id === null) {
            if (run.source === "scheduled") {
              this.note({ ...run, skippedPlanIds: [...skippedPlans, nextId] }, "running",
                "定时已跳过计划 " + describePlan(run, nextId) + " · 另一次执行尚未结束");
            } else {
              const deferred = [...new Set([...deferredPlanIds, nextId])];
              const updated = withDeferredPlanIds(run, deferred);
              const nextStatus = status(updated.linked, deferred);
              const conflictDetail = "等待计划 " + describePlan(run, nextId) + " · 另一次执行尚未结束" +
                ` · 其他计划已调度 ${new Set([...run.linked.map(link => link.planId), ...failedPlans, ...skippedPlans, ...disabledPlans]).size}/${planIds.length}`;
              this.note(updated, nextStatus.state, conflictDetail);
            }
            return;
          }
          const linked = [...run.linked, { id, planId: nextId, owned: true }];
          const deferred = deferredPlanIds.filter(id => id !== nextId);
          const updated = withDeferredPlanIds({ ...run, linked }, deferred);
          const nextStatus = status(linked, deferred);
          this.note(updated, nextStatus.state, nextStatus.detail);
          return { taskRunId: run.id, planRunId: id, predecessor };
        });
      } catch (error) {
        const activeRunId = error instanceof Error
          ? (error as Error & { activeRunId?: string }).activeRunId : undefined;
        if (activeRunId && /^[A-Za-z0-9._:-]{1,500}$/u.test(activeRunId)) {
          if (run.source === "scheduled") {
            this.note({ ...run, skippedPlanIds: [...skippedPlans, nextId] }, "running",
              "定时已跳过计划 " + describePlan(run, nextId) + " · 另一次执行尚未结束");
          } else {
            const linked = run.linked.filter(link => link.planId !== nextId);
            const updatedLinks = [...linked, { id: activeRunId, planId: nextId, owned: false }];
            const deferred = deferredPlanIds.filter(id => id !== nextId);
            const updated = withDeferredPlanIds({ ...run, linked: updatedLinks }, deferred);
            const nextStatus = status(updatedLinks, deferred);
            this.note(updated, nextStatus.state, "沿用计划已有执行 · " + describePlan(run, nextId) +
              ` · 已调度 ${new Set([...updatedLinks.map(link => link.planId), ...failedPlans, ...skippedPlans, ...disabledPlans]).size}/${planIds.length}`);
          }
        } else this.recordPlanFailure(run, nextId, errorDetail(error));
      }
      return;
    }
    if (current || deferredPlanIds.length) {
      const nextStatus = status(run.linked);
      this.note(run, nextStatus.state, nextStatus.detail);
      return;
    }
    const skippedCount = skippedPlans.size + disabledPlans.size;
    const succeeded = planIds.length - failedPlans.size - skippedCount;
    if (failedPlans.size) {
      const skipped = skippedCount ? ` · 跳过 ${skippedCount} 个` : "";
      this.note(run, succeeded ? "partial" : "failed", `执行完毕 · 成功 ${succeeded} 个 · 失败 ${failedPlans.size} 个${skipped}`);
      return;
    }
    if (skippedCount) {
      const label = run.source === "scheduled" ? "定时执行" : "手动执行";
      this.note(run, succeeded ? "completed" : "stopped", `${label} · 完成 ${succeeded} 个 · 跳过 ${skippedCount} 个`);
      return;
    }
    this.note(run, "completed", "关联计划已全部完成");
  }
}
