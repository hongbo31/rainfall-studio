import { z } from "zod";
import type { PlanCenterPublishAttempt, PlanCenterRun, PlanCenterStageAttempt, PlanWorkflowPublicationTarget } from "./plan-center";
import { PlatformTargetSchema } from "./platform-config";
import type { QishuiAiExport } from "./qishui";

const id = z.uuid();
const revision = z.number().int().positive();
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const PublicationScheduleSchema = z.discriminatedUnion("unit", [
  z.strictObject({ kind: z.literal("scheduled"), unit: z.literal("hour"), minute: z.number().int().min(0).max(59) }),
  z.strictObject({ kind: z.literal("scheduled"), unit: z.literal("day"), localTime }),
  z.strictObject({ kind: z.literal("scheduled"), unit: z.literal("week"), localTime, weekday: z.number().int().min(1).max(7) }),
  z.strictObject({ kind: z.literal("scheduled"), unit: z.literal("month"), localTime, day: z.number().int().min(1).max(31) }),
]);
const execution = z.union([z.strictObject({ kind: z.literal("manual") }), PublicationScheduleSchema]);
const distinct = (items: string[]) => new Set(items).size === items.length;
export const publicationTaskPlanLimit = 20;
const planStep = z.strictObject({ kind: z.literal("plans"), planIds: z.array(id).min(1).max(publicationTaskPlanLimit).refine(distinct) });
const task = z.strictObject({
  id, title: z.string().trim().min(1).max(120),
  execution, steps: z.tuple([planStep]), consent: z.literal(true),
});
// An already open client may still submit the old task-level choice.
const taskSave = task.extend({ prepareContract: z.boolean().optional() })
  .transform(({ prepareContract: _legacyChoice, ...definition }) => definition);
export const PublicationTaskSaveSchema = z.strictObject({ task: taskSave, expectedRevision: revision.nullable() });
export const PublicationTaskStartSchema = z.strictObject({ id, requestId: id, expectedRevision: revision });
export const PublicationTaskToggleSchema = z.strictObject({ id, expectedRevision: revision, enabled: z.boolean() });
export const PublicationTaskPlanToggleSchema = PublicationTaskToggleSchema.extend({ planId: id });
export const PublicationTaskDeleteSchema = z.strictObject({ id, expectedRevision: revision });
export const PublicationTaskIdSchema = z.strictObject({ id });
export const PublicationTaskListSchema = z.strictObject({ expandedTaskId: id.optional() });
export const PublicationTaskPageRequestSchema = z.strictObject({
  query: z.string().max(120).default(""), status: z.string().max(40).default(""),
  page: z.number().int().positive().default(1), pageSize: z.number().int().min(1).max(100).default(50),
  includePlanProgress: z.literal(true).optional(),
});
export const PublicationTaskHistoryPageRequestSchema = PublicationTaskIdSchema.extend({
  page: z.number().int().positive().default(1), pageSize: z.number().int().min(1).max(100).default(20),
  anchorRunId: id.optional(),
});
export const PublicationTaskTimelinePageRequestSchema = PublicationTaskHistoryPageRequestSchema.extend({
  runId: id, pageSize: z.number().int().min(1).max(100).default(100),
});
export const PublicationPlanPageRequestSchema = PublicationTaskPageRequestSchema.omit({ status: true, includePlanProgress: true }).extend({
  query: z.string().max(500).default(""),
  platform: PlatformTargetSchema.optional(),
});
export const PublicationPlansByIdsSchema = z.strictObject({ ids: z.array(id).max(publicationTaskPlanLimit) });
export const PublicationTaskProgressSchema = PublicationTaskIdSchema.extend({ planId: id.optional() });
export const publicationTaskSchemas: Record<string, z.ZodType> = {
  "publicationTasks.list": PublicationTaskListSchema, "publicationTasks.save": PublicationTaskSaveSchema,
  "publicationTasks.page": PublicationTaskPageRequestSchema, "publicationTasks.plans": z.strictObject({}),
  "publicationTasks.plansPage": PublicationPlanPageRequestSchema, "publicationTasks.plansByIds": PublicationPlansByIdsSchema,
  "publicationTasks.progress": PublicationTaskProgressSchema,
  "publicationTasks.start": PublicationTaskStartSchema, "publicationTasks.toggle": PublicationTaskToggleSchema,
  "publicationTasks.togglePlan": PublicationTaskPlanToggleSchema,
  "publicationTasks.delete": PublicationTaskDeleteSchema, "publicationTasks.stop": PublicationTaskIdSchema,
  "publicationTasks.history": PublicationTaskIdSchema,
  "publicationTasks.historyPage": PublicationTaskHistoryPageRequestSchema,
  "publicationTasks.timelinePage": PublicationTaskTimelinePageRequestSchema,
};
export type PublicationTaskInput = z.input<typeof task>;
export type PublicationExecution = z.output<typeof execution>;
export type PublicationPlan = { id: string; revision: number; title: string; artistName?: string; updatedAt?: string; publishes?: boolean; repeatedTitle?: boolean; miguDirectory?: true };
export type PublicationPlanPage = { plans: PublicationPlan[]; page: number; total: number; pageSize: number };
type LegacyPublishStep = { kind: "publish"; targets: PlanWorkflowPublicationTarget[] };
export type PublicationTask = Omit<z.output<typeof task>, "steps"> & {
  steps: [z.output<typeof planStep>, LegacyPublishStep?];
  /** Stored definitions and execution snapshots from before plans owned signing preferences. */
  prepareContract?: boolean;
  disabledPlanIds?: string[];
  revision: number; enabled: boolean; deleted?: boolean; cursor: string;
};

export function enabledPublicationTaskPlanIds(task: PublicationTask) {
  return task.steps[0].planIds.filter(id => !task.disabledPlanIds?.includes(id));
}

export function publicationTaskNeedsPlanConfirmation(task: PublicationTask, plans: PublicationPlan[]) {
  return !!task.steps[1] && enabledPublicationTaskPlanIds(task).some(id => plans.some(plan => plan.id === id && plan.publishes));
}
export type PublicationDispatch = { tmeIds: string[]; fanqieIds: string[] };
export type PublicationRunState = "running" | "waiting" | "action_required" | "completed" | "partial" | "failed" | "stopped";
export type PublicationTaskLogKind = "task" | "plan" | "item" | "step" | "publication";
export type PublicationTaskRunLog = {
  id?: string; at: string; state: PublicationRunState; detail: string; kind?: PublicationTaskLogKind;
  planId?: string; planRunId?: string; itemId?: string; itemOrdinal?: number; itemTitle?: string; stage?: string;
};
export type PublicationTaskActivity = Omit<PublicationTaskRunLog, "id" | "state"> & {
  sourceId: string; fingerprint: string;
};
export type PublicationTaskRun = {
  id: string; taskId: string; requestId: string; source: "manual" | "scheduled";
  snapshot: PublicationTask; plans: PublicationPlan[]; linked: { id: string; planId: string; owned: boolean }[];
  planFailures?: { planId: string; reason: string }[];
  skippedPlanIds?: string[];
  disabledPlanIds?: string[];
  deferredPlanIds?: string[];
  dispatch?: PublicationDispatch; state: PublicationRunState; detail: string; startedAt: string; updatedAt: string;
  logs: PublicationTaskRunLog[];
};
export type PublicationTaskHistoryEntry = Pick<PublicationTaskRun,
  "id" | "taskId" | "source" | "state" | "startedAt" | "updatedAt" | "linked" | "plans"> & { prepareContract?: boolean };
export type PublicationTaskHistoryPage = { runs: PublicationTaskHistoryEntry[]; page: number; pageSize: number; total: number };
export type PublicationTaskTimelinePage = { logs: PublicationTaskRunLog[]; page: number; pageSize: number; total: number };
export type PublicationPlanStage = (
  Pick<PlanCenterStageAttempt, "id" | "stage" | "state" | "reason"> |
  (Pick<PlanCenterPublishAttempt, "id" | "platform" | "state" | "reason"> & { stage: "publication" })
) & {
  updatedAt?: string;
  screenshotId?: string;
  screenshotReason?: string;
  /** Already masked by Core for use in the task summary. */
  externalIdHint?: string;
  exportProgress?: [QishuiAiExport[number]["state"], QishuiAiExport[number]["state"]];
  exportCanResume?: boolean;
  exportIssue?: string;
  conversationUrl?: string;
};
export type PublicationPlanProgress = {
  planId: string; title: string; runId?: string; source?: PlanCenterRun["source"]; owned?: boolean; updatedAt?: string; reason?: string;
  state: PlanCenterRun["state"] | "pending" | "queued" | "skipped";
  items: { id: string; ordinal: number; title?: string; state: string; reason?: string; stages: PublicationPlanStage[] }[];
};
export type PublicationTaskList = {
  tasks: { task: PublicationTask; run?: Omit<PublicationTaskRun, "snapshot" | "logs">; planProgress?: PublicationPlanProgress[] }[];
  plans: PublicationPlan[];
};
export type PublicationTaskPage = Omit<PublicationTaskList, "plans"> & {
  plans: PublicationPlan[]; total: number; page: number; pageSize: number; revisionToken: string;
};
export const publicationRunKey = "publication-task:run:";
export const publicationRunLogKey = "publication-task:execution-log:";
export const publicationRunActivityCursorKey = "publication-task:activity-cursor:";
export const publicationTaskKey = "publication-task:definition:";
export function publicationRunActive(state?: PublicationRunState) {
  return state === "running" || state === "waiting" || state === "action_required";
}
