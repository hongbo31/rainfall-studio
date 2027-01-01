import { PublicationPlanPageRequestSchema, PublicationPlansByIdsSchema, PublicationTaskHistoryPageRequestSchema,
  PublicationTaskIdSchema, PublicationTaskListSchema, PublicationTaskPageRequestSchema, PublicationTaskProgressSchema,
  PublicationTaskTimelinePageRequestSchema, publicationRunActive, publicationRunKey,
  type PublicationPlan, type PublicationPlanPage, type PublicationPlanProgress, type PublicationPlanStage, type PublicationTaskList,
  type PublicationTaskPage, type PublicationTaskRun } from "../shared/publication-tasks";
import {
  PlanCenterPlanSchema, PlanCenterRunRecordSchema, isPublicationPlan, planRunActive, planRunHasOutstandingWork, planStageCancelsOnStop,
  type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun, type PlanCenterStageAttempt,
} from "../shared/plan-center";
import { readSunoBrowserReceipt } from "../shared/plan-pule";
import { workflowBrowserMusic } from "../shared/plan-workflow-fields";
import { isQishuiStudioWorkflow, localPublicationPlatform, workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { QishuiAiConversationUrlSchema, QishuiAiExportProgressSchema, qishuiAiExportReview, qishuiStudioStepLabels } from "../shared/qishui";
import { miguErrors } from "../shared/migu";
import { diagnosticRetentionMs, diagnosticRetentionSweepMs } from "../shared/diagnostic-retention";
import { fanqieDownloadIssues } from "../shared/fanqie-downloads";
import { stopPlanExecution } from "./plan-center-integration";
import { CenterStore } from "./plan-center/storage";
import { canResumeClassicRename } from "./plan-qishui-studio";
import { fanqieDirectoryCleanupStatus, isFanqieDirectoryCleanupOnlyFailure, isFanqieDirectoryDisconnectedBeforeUpload } from "./plan-fanqie-directory";
import { refreshPlanArtist } from "./plan-workflow";
import { readWorkflowPublication } from "./plan-workflow-publication";
import { overlapsOccurrence, PublicationTaskService } from "./publication-tasks";
import type { PublicationTaskActivity } from "../shared/publication-tasks";
import type { PuleStep } from "../shared/pule-browser";
import { observeDispatch } from "./publication-queue";
import type { Studio } from "./studio";
import type { TaskPlanRunSummary } from "./database";
import { membershipPolicyFailure } from "../shared/membership-policy";

function planIncludesPublication(plan: PlanCenterPlan) {
  return workflowPublicationPlatforms(plan.workflow?.graph).length > 0 ||
    (plan.authorization.publish && (!!plan.fanqie || plan.publishTargets.some(target => target.enabled)));
}

function completedWithoutDownloads(run: PlanCenterRun) {
  return fanqieEmptyResult(run) && localPublicationPlatform(run.snapshot.workflow?.graph) === "fanqie";
}

function fanqieEmptyResult(run: Pick<PlanCenterRun, "state" | "reason"> & { stopRequested: boolean | 0 | 1 }) {
  return run.state === "stopped" && !run.stopRequested && run.reason === "FANQIE_DOWNLOADS_EMPTY";
}

function miguRunDetail(run: PlanCenterRun) {
  return run.miguPublication?.detail || (run.reason && (miguErrors[run.reason] ?? run.reason));
}

function taskObservedPlanState(run: PlanCenterRun, localPublication = localPublicationPlatform(run.snapshot.workflow?.graph)) {
  if (localPublication) return completedWithoutDownloads(run) ? "completed" : run.state;
  return run.stopRequested ? "stopped" : run.state;
}

function blockedPlanFailure(items: PlanCenterItem[], publication: ReturnType<typeof readWorkflowPublication>) {
  const failed = items.find(item => ["failed", "not_found", "blocked"].includes(item.state));
  if (failed) return failed.reason ?? "PUBLICATION_TASK_STEP_FAILED";
  // A dispatched publication can still require receipt reconciliation or the user's confirmation.
  if (publication?.state === "action_required" && !publication.dispatch && !publication.qishui?.length) return publication.detail;
}

function awaitsPublicationConfirmation(store: CenterStore, publication: ReturnType<typeof readWorkflowPublication>) {
  if (publication?.state !== "action_required") return false;
  if (publication.detail === "WORKFLOW_QISHUI_USER_REQUIRED") return publication.qishui.some(job => !job.submitted);
  const ids = publication.dispatch?.fanqieIds;
  if (!ids?.length) return false;
  const jobs = store.repo.settingsByIds(ids.map(id => "plan-fanqie:" + id)).map(row => row.value);
  return jobs.length === ids.length && jobs.every(job => !["blocked", "unknown"].includes(job.state)) &&
    jobs.some(job => job.state === "uploaded" && job.record?.stage === "contract_pending");
}

function sunoSubmissionFailure(run: PlanCenterRun, items: PlanCenterItem[], attempts: PlanCenterStageAttempt[]) {
  if (run.source !== "publication_task" || run.snapshot.authorization.publish ||
    workflowBrowserMusic(run.snapshot.workflow)?.provider !== "suno_cn") return;
  const item = items.find(row => row.state === "unknown");
  if (!item) return;
  const latest = attempts.filter(row => row.runId === run.id && row.itemId === item.id && row.stage === "music_submit")
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  if (!latest || latest.state !== "unknown") return;
  const receipt = readSunoBrowserReceipt(latest.result);
  const reason = latest.reason && !["WORKFLOW_SUNO_CN_BROWSER_RECEIPT_UNKNOWN", "RESTART_RECONCILE_REQUIRED"].includes(latest.reason)
    ? latest.reason : receipt ? "WORKFLOW_SUNO_CN_WAV_RECOVERY_REQUIRED" : "WORKFLOW_SUNO_CN_BROWSER_RECEIPT_UNKNOWN";
  return { attemptId: latest.id, reason };
}

function settledMusicFailure(run: PlanCenterRun, items: PlanCenterItem[], attempts: PlanCenterStageAttempt[]) {
  if (run.source === "publication_task" && isQishuiStudioWorkflow(run.snapshot.workflow?.graph)) {
    const attempt = attempts.find(row => row.stage === "music_submit" && row.state === "unknown" &&
      items.some(item => item.id === row.itemId && item.state === "unknown"));
    if (attempt) return { attemptId: attempt.id, reason: attempt.reason ?? "QISHUI_GENERATION_RECEIPT_UNKNOWN" };
  }
  if (workflowBrowserMusic(run.snapshot.workflow)?.provider !== "yourmusic")
    return sunoSubmissionFailure(run, items, attempts);
  if (run.source !== "publication_task") return;
  const attempt = attempts.find(row => row.runId === run.id && row.stage === "music_submit" &&
    row.state === "unknown" && row.result?.browserRecoveryExhausted === true &&
    items.some(item => item.id === row.itemId && item.state === "unknown"));
  if (attempt?.reason) return { attemptId: attempt.id, reason: attempt.reason };
}

function settledPlanFailure(store: CenterStore, run: PlanCenterRun, root: string) {
  if (run.state !== "blocked" || run.stopRequested) return;
  const local = localPublicationPlatform(run.snapshot.workflow?.graph);
  if (local === "migu") return run.reason ?? "MIGU_OPERATION_FAILED";
  const scope = { field: "runId" as const, values: [run.id] };
  const items = store.all("item", scope);
  const attempts = store.all("stage", scope);
  const musicFailure = settledMusicFailure(run, items, attempts);
  const activity = {
    stageAttempts: musicFailure ? attempts.filter(row => row.id !== musicFailure.attemptId) : attempts,
    publishAttempts: store.all("publish", scope),
    albumBindings: store.all("album", { field: "createdByRunId", values: [run.id] }),
  };
  if (planRunHasOutstandingWork(run, activity) || activity.stageAttempts.some(attempt => planStageCancelsOnStop(run, attempt))) return;
  if (local === "fanqie") {
    return isFanqieDirectoryCleanupOnlyFailure(root, run) || isFanqieDirectoryDisconnectedBeforeUpload(root, run)
      ? run.reason : undefined;
  }
  const publication = readWorkflowPublication(store.repo, run.id);
  if (publication?.dispatch || publication?.qishui?.length) return;
  if (run.snapshot.fanqie && items.some(item => {
    const job = store.repo.maybe("settings", "plan-fanqie:" + item.id)?.value;
    return ["dispatching", "unknown"].includes(job?.state) ||
      job?.state === "uploaded" && job.record?.stage === "contract_pending" && (job.prepareContract ?? run.prepareContract ?? true);
  })) return;
  return blockedPlanFailure(items, publication) ?? musicFailure?.reason;
}

type ReleasedPlan = { state: "failed" | "stopped"; reason?: string };

function taskPlanOwnership(store: CenterStore, run: PlanCenterRun) {
  if (run.source !== "publication_task") return;
  const [prefix, taskRunId] = run.requestId.split(":", 2);
  if (prefix !== "publication" || !taskRunId || run.requestId !== `publication:${taskRunId}:${run.planId}`) return;
  const parent = store.repo.maybe("settings", publicationRunKey + taskRunId)?.value as PublicationTaskRun | undefined;
  if (!parent?.linked?.some(link => link.id === run.id && link.planId === run.planId && link.owned)) return;
  const failure = parent.planFailures?.find(row => row.planId === run.planId);
  const settledAt = failure || !publicationRunActive(parent.state) ? parent.updatedAt : undefined;
  return { failure, settledAt };
}

function releasePreviousTaskPlan(store: CenterStore, run: PlanCenterRun, root: string,
  owner: ReturnType<typeof taskPlanOwnership>): ReleasedPlan | undefined {
  if (run.source !== "publication_task") return;
  // The parent failure is historical. A user-approved continuation still owns
  // this plan until its existing pair has finished or stopped.
  if (run.snapshot.workflow?.qishuiStudio && store.all("stage", { field: "runId", values: [run.id] })
    .some(attempt => attempt.result?.classicRenameOnly === true)) return;
  if (owner) {
    if (!owner.settledAt) return;
    // Release scheduling ownership. The old attempt and publisher journals still guard the original works.
    return { state: owner.failure || run.state === "blocked" ? "failed" : "stopped", reason: run.reason ?? owner.failure?.reason };
  }
  if (run.state !== "blocked" || run.stopRequested) return;
  const reason = settledPlanFailure(store, run, root);
  return reason ? { state: "failed", reason } : undefined;
}

function maskExternalId(id?: string) {
  const value = id?.trim();
  if (!value) return undefined;
  if (value.length > 8) return value.slice(0, 4) + "…" + value.slice(-4);
  return value.length > 2 ? "…" + value.slice(-2) : "…";
}

const planStageLabels: Record<PlanCenterStageAttempt["stage"], string> = {
  dot: "获取素材", text_generate: "生成文本", text_score: "文本评分", lyric_write: "AI 作词",
  cover: "封面图片", music_submit: "提交音乐生成", music_assets: "下载歌曲", materials: "归档作品",
};
const planStepStates: Record<string, string> = {
  pending: "待执行", queued: "排队中", running: "执行中", waiting: "等待中", blocked: "受阻",
  stopped: "已停止", completed: "已完成", failed: "失败", unknown: "结果待核对", not_found: "未找到",
  dispatching: "正在提交", succeeded: "已完成", submitted: "已提交", reviewing: "审核中",
  published: "已发布", rejected: "未通过",
};
const browserStepLabels: Record<PuleStep, string> = {
  opening: "打开创作页面", login: "检查登录状态", form: "填写歌曲信息", upload: "上传音频",
  waiting_existing_generation: "等待苏诺之音账号中的歌曲生成完成",
  processing: "处理音频", generation: "提交歌曲生成", rename: "修改歌曲名称",
  download: "准备下载歌曲", receive: "接收歌曲文件", cover: "生成封面",
};

function activityReason(reason?: string) {
  const value = reason?.replace(/\s+/gu, " ").trim();
  if (!value) return "";
  return " · " + value.slice(0, 240);
}

function planActivities(store: CenterStore, run: PlanCenterRun, items: PlanCenterItem[]): PublicationTaskActivity[] {
  const scope = { field: "runId" as const, values: [run.id] };
  const planTitle = store.get("plan", run.planId)?.title ?? "关联计划";
  const itemById = new Map(items.map(item => [item.id, item]));
  const itemLabel = (itemId: string) => {
    const item = itemById.get(itemId);
    const title = typeof item?.material?.title === "string" ? item.material.title.trim() : "";
    return { item, label: `歌曲 ${item?.ordinal ?? "?"}${title ? " · " + title.slice(0, 100) : ""}` };
  };
  const activity = (input: Omit<PublicationTaskActivity, "sourceId" | "fingerprint"> & { sourceId: string; fingerprintValue: unknown }) => {
    const { fingerprintValue, ...fields } = input;
    return { ...fields, fingerprint: JSON.stringify(fingerprintValue) } satisfies PublicationTaskActivity;
  };
  const rows: PublicationTaskActivity[] = [];
  const isMigu = localPublicationPlatform(run.snapshot.workflow?.graph) === "migu";
  const qishuiStudio = isQishuiStudioWorkflow(run.snapshot.workflow?.graph);
  const planReason = isMigu ? miguRunDetail(run) : run.neteasePublication?.detail ?? run.reason;
  rows.push(activity({
    sourceId: `plan:${run.id}`, fingerprintValue: [run.state, run.stopRequested, planReason], at: run.updatedAt,
    kind: "plan", planId: run.planId, planRunId: run.id,
    detail: `${planTitle} · ${isMigu ? "咪咕发布" : "计划"}${planStepStates[run.stopRequested ? "stopped" : run.state] ?? run.state}${activityReason(planReason)}`,
  }));
  for (const item of items) rows.push(activity({
    sourceId: `item:${item.id}`, fingerprintValue: [item.state, item.reason], at: item.updatedAt,
    kind: "item", planId: run.planId, planRunId: run.id, itemId: item.id, itemOrdinal: item.ordinal,
    itemTitle: typeof item.material?.title === "string" ? item.material.title : undefined,
    detail: `${planTitle} · ${itemLabel(item.id).label} · ${planStepStates[item.state] ?? item.state}${activityReason(item.reason)}`,
  }));
  for (const attempt of store.all("stage", scope)) {
    const { item } = itemLabel(attempt.itemId);
    const qishuiStep = qishuiStudio && attempt.stage === "music_submit" && typeof attempt.result?.step === "string"
      ? qishuiStudioStepLabels[attempt.result.step] : undefined;
    const label = qishuiStep ?? planStageLabels[attempt.stage] ?? attempt.stage;
    rows.push(activity({
      sourceId: `stage:${attempt.id}`, fingerprintValue: [attempt.state, attempt.reason, !!attempt.externalTaskId, qishuiStep], at: attempt.updatedAt,
      kind: "step", planId: run.planId, planRunId: run.id, itemId: attempt.itemId,
      itemOrdinal: item?.ordinal, itemTitle: typeof item?.material?.title === "string" ? item.material.title : undefined,
      stage: attempt.stage,
      detail: `${planTitle} · ${itemLabel(attempt.itemId).label} · ${label} · ${planStepStates[attempt.state] ?? attempt.state}${activityReason(attempt.reason)}`,
    }));
  }
  for (const attempt of store.all("publish", scope)) {
    const { item } = itemLabel(attempt.itemId);
    rows.push(activity({
      sourceId: `publication:${attempt.id}`, fingerprintValue: [attempt.state, attempt.reason, !!attempt.externalId], at: attempt.updatedAt,
      kind: "publication", planId: run.planId, planRunId: run.id, itemId: attempt.itemId,
      itemOrdinal: item?.ordinal, itemTitle: typeof item?.material?.title === "string" ? item.material.title : undefined,
      stage: `publish:${attempt.platform}`,
      detail: `${planTitle} · ${itemLabel(attempt.itemId).label} · ${attempt.platform}发布 · ${planStepStates[attempt.state] ?? attempt.state}${activityReason(attempt.reason)}`,
    }));
  }
  for (const { id, value } of store.repo.planCenterRowsByRunIds("activity", [run.id])) {
    const step = value?.step as PuleStep | undefined;
    if (!step || !browserStepLabels[step] || typeof value.at !== "string") continue;
    const item = itemById.get(value.itemId);
    rows.push(activity({
      sourceId: `browser:${id}`, fingerprintValue: id, at: value.at, kind: "step",
      planId: run.planId, planRunId: run.id, itemId: value.itemId,
      itemOrdinal: item?.ordinal, itemTitle: typeof item?.material?.title === "string" ? item.material.title : undefined,
      stage: value.stage,
      detail: `${planTitle} · ${itemLabel(value.itemId).label} · ${browserStepLabels[step]}`,
    }));
  }
  return rows;
}

function planProgress(store: CenterStore, { task, run }: PublicationTaskList["tasks"][number],
  optionsById: ReadonlyMap<string, PublicationPlan>, root: string, {
    storedRun, onlyPlanId, summaries,
  }: { storedRun?: PublicationTaskRun; onlyPlanId?: string; summaries?: ReadonlyMap<string, TaskPlanRunSummary> } = {}): PublicationPlanProgress[] {
  const frozen = run?.plans ?? [];
  const stored = storedRun ?? (!summaries && run ? store.repo.maybe("settings", publicationRunKey + run.id)?.value as PublicationTaskRun | undefined : undefined);
  const orderedPlans = stored?.snapshot?.steps[0].planIds ?? (frozen.length ? frozen.map(plan => plan.id) : task.steps[0].planIds);
  const planIds = onlyPlanId ? orderedPlans.filter(planId => planId === onlyPlanId) : orderedPlans;
  if (!planIds.length) return [];
  const links = new Map(run?.linked.map(link => [link.planId, link]));
  const scope = { field: "runId" as const, values: planIds.flatMap(id => links.get(id)?.id ?? []) };
  const children = new Map(summaries ? [] : store.getMany("run", scope.values).map(child => [child.id, child]));
  const items = summaries ? [] : store.all("item", scope);
  const attempts = summaries ? [] : store.all("stage", scope);
  const publications = summaries ? [] : store.all("publish", scope);
  const frozenById = new Map<string, (typeof frozen)[number]>();
  for (const plan of frozen) if (!frozenById.has(plan.id)) frozenById.set(plan.id, plan);
  const failuresByPlan = new Map<string, string>();
  for (const entry of run?.planFailures ?? []) if (!failuresByPlan.has(entry.planId)) failuresByPlan.set(entry.planId, entry.reason);
  const byAttempt = (a: { ordinal: number; createdAt: string }, b: { ordinal: number; createdAt: string }) =>
    a.ordinal - b.ordinal || a.createdAt.localeCompare(b.createdAt);
  const itemsByRun = new Map<string, typeof items>();
  const attemptsByItem = new Map<string, typeof attempts>();
  const publicationsByItem = new Map<string, typeof publications>();
  for (const item of items) {
    const rows = itemsByRun.get(item.runId) ?? [];
    rows.push(item);
    itemsByRun.set(item.runId, rows);
  }
  for (const itemRows of itemsByRun.values()) itemRows.sort((a, b) => a.ordinal - b.ordinal);
  for (const attempt of attempts) {
    const rows = attemptsByItem.get(attempt.itemId) ?? [];
    rows.push(attempt);
    attemptsByItem.set(attempt.itemId, rows);
  }
  for (const rows of attemptsByItem.values()) rows.sort(byAttempt);
  for (const attempt of publications) {
    const rows = publicationsByItem.get(attempt.itemId) ?? [];
    rows.push(attempt);
    publicationsByItem.set(attempt.itemId, rows);
  }
  for (const rows of publicationsByItem.values()) rows.sort(byAttempt);
  return planIds.map(planId => {
    const current = optionsById.get(planId);
    const title = frozenById.get(planId)?.title ?? current?.title ?? store.get("plan", planId)?.title ?? "不可用计划";
    const link = links.get(planId);
    const child = link && children.get(link.id);
    const summary = link && summaries?.get(link.id);
    const childState = child ?? summary;
    const failure = failuresByPlan.get(planId);
    const result: PublicationPlanProgress = { planId, title, state: "pending", items: [] };
    if (link && childState) {
      result.runId = childState.id;
      result.source = childState.source;
      result.owned = link.owned;
      result.updatedAt = childState.updatedAt;
      const fanqieEmpty = child ? completedWithoutDownloads(child) : summary?.localPublication === "publish:fanqie" && fanqieEmptyResult(summary);
      result.state = fanqieEmpty ? "completed" : childState.state;
      const reason = childState.reason ?? undefined;
      result.reason = child && localPublicationPlatform(child.snapshot.workflow?.graph) === "migu" ? miguRunDetail(child) :
        summary?.localPublication === "publish:migu" ? summary.miguDetail || (reason && (miguErrors[reason] ?? reason)) : reason;
    } else if (link) {
      result.state = "failed";
      result.reason = "PUBLICATION_PLAN_RUN_MISSING";
    } else if (run?.disabledPlanIds?.includes(planId)) {
      result.state = "skipped";
      result.reason = "PUBLICATION_TASK_PLAN_DISABLED";
    } else if (run?.skippedPlanIds?.includes(planId)) {
      result.state = "skipped";
      result.reason = "PUBLICATION_PLAN_SCHEDULE_SKIPPED";
    } else if (!run && task.disabledPlanIds?.includes(planId)) {
      result.state = "skipped";
    } else if (!current && (!run || run.detail === "PUBLICATION_PLAN_UNAVAILABLE")) {
      result.state = "failed";
      result.reason = "PUBLICATION_PLAN_UNAVAILABLE";
    } else if (run) {
      result.state = publicationRunActive(run.state) ? "queued" : "skipped";
    }
    if (child) {
      result.items = (itemsByRun.get(child.id) ?? []).map(item => {
        const stages = new Map<string, PublicationPlanStage>();
        for (const attempt of attemptsByItem.get(item.id) ?? []) {
          const { id, stage, state, reason, updatedAt, externalTaskId, result } = attempt;
          stages.set(stage, {
            id, stage, state, reason, updatedAt, externalIdHint: maskExternalId(externalTaskId),
            screenshotId: typeof result?.screenshotId === "string" ? result.screenshotId : undefined,
            screenshotReason: typeof result?.screenshotReason === "string" ? result.screenshotReason : undefined,
            exportProgress: QishuiAiExportProgressSchema.safeParse(result?.exportProgress).data,
            exportCanResume: reason === "QISHUI_EXPORT_RENAME_UNVERIFIED" ? canResumeClassicRename(store, child, item, attempt)
              : typeof result?.exportCanResume === "boolean" ? result.exportCanResume : undefined,
            exportIssue: typeof result?.exportIssue === "string" ? result.exportIssue : undefined,
            conversationUrl: stage === "music_submit" && state === "unknown" &&
              (reason === "QISHUI_AI_REPLY_ACTION_UNAVAILABLE" || reason === "QISHUI_AI_REPLY_ACTION_UNCONFIRMED")
              ? QishuiAiConversationUrlSchema.safeParse(result?.conversationUrl).data : undefined,
          });
        }
        for (const { id, platform, accountId, state, reason, updatedAt, externalId } of publicationsByItem.get(item.id) ?? [])
          stages.set(`publish:${platform}:${accountId}`, {
            id, stage: "publication", platform, state, reason, updatedAt, externalIdHint: maskExternalId(externalId),
          });
        const title = typeof item.material?.title === "string" ? item.material.title : child.snapshot.creationDraft?.title;
        return { id: item.id, ordinal: item.ordinal, title, state: item.state, reason: item.reason, stages: [...stages.values()] };
      });
    }
    if (failure) {
      result.state = "failed";
      result.reason = failure;
    } else if (child && !result.reason && ["blocked", "failed"].includes(result.state)) {
      result.reason = result.items.find(item => item.reason && ["blocked", "failed", "not_found"].includes(item.state))?.reason;
    }
    const cleanup = child && fanqieDirectoryCleanupStatus(root, child);
    if (cleanup === "queued") result.reason = "FANQIE_DOWNLOAD_CLEANUP_PENDING";
    if (cleanup === "recycled") result.reason = "FANQIE_DOWNLOAD_CLEANUP_RECOVERED";
    return result;
  });
}

function taskService(s: Studio) {
  const store = new CenterStore(s.repo);
  const planOption = (definition: PlanCenterPlan): PublicationPlan => {
    const plan = refreshPlanArtist(s.repo, definition);
    return { id: plan.id, revision: plan.revision, title: plan.title, updatedAt: plan.updatedAt,
      artistName: plan.artistSnapshot?.name ?? s.repo.maybe("artists", plan.artistId)?.name, publishes: planIncludesPublication(plan),
      ...(localPublicationPlatform(plan.workflow?.graph) === "migu" && { miguDirectory: true }),
    };
  };
  const plans = () => store.all("plan").filter(isPublicationPlan)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")).map(planOption);
  const plansByIds = (ids: readonly string[]) => store.getMany("plan", ids).filter(isPublicationPlan).map(planOption);
  return { plans, plansByIds, planOption, store, service: new PublicationTaskService(s.repo, {
    trackPlanTimelines: true,
    planLinked: ({ taskRunId, planRunId, predecessor }) => {
      if (predecessor) s.recordCorePerformance({
        kind: "plan-work", label: "task.plan-terminal-observed", at: predecessor.observedAt,
        durationMs: performance.now() - predecessor.observedSince, traceId: predecessor.planRunId, operationId: taskRunId,
      });
      s.recordCorePerformance({
        kind: "plan-work", label: "task.plan-linked", durationMs: 0, traceId: planRunId, operationId: taskRunId,
      });
    },
    now: s.now, plans: plansByIds,
    ...(s.membershipPolicy?.() === undefined ? {} : { permissionForPlans(planIds: readonly string[], linkedRunIds: readonly string[] = []) {
      const policy = s.membershipPolicy?.();
      if (policy === undefined) return;
      const denied = membershipPolicyFailure(policy, "publish");
      if (denied) return denied;
      const center = s.planCenterService();
      for (const plan of store.getMany("plan", planIds)) {
        const failure = center.publicationPolicyFailure(plan);
        if (failure) return failure;
      }
      for (const run of store.getMany("run", linkedRunIds)) {
        if (["completed", "failed", "stopped"].includes(run.state)) continue;
        const failure = center.policyFailure(run.snapshot, run.source);
        if (failure) return failure;
      }
    } }),
    scheduledPlanConflicts(planIds, occurrence) {
      const at = Date.parse(occurrence);
      const candidates = s.repo.publicationTaskPlanConflictCandidates(planIds, at);
      const conflicts = candidates.map(row => PlanCenterRunRecordSchema.parse(row.value)).filter(run => {
        const owner = taskPlanOwnership(store, run);
        if (planRunActive(run) && !releasePreviousTaskPlan(store, run, s.root, owner)) return true;
        // The child may receive a later update after its task has released ownership.
        return overlapsOccurrence(run.createdAt, run.updatedAt, at) && (!owner?.settledAt || at < Date.parse(owner.settledAt));
      });
      return [...new Set(conflicts.map(run => run.planId))];
    },
    startPlan(plan, requestId, includePlanPublication, prepareContract) {
      const current = store.get("plan", plan.id), center = s.planCenterService();
      if (!current || !isPublicationPlan(current)) throw Error("PUBLICATION_PLAN_UNAVAILABLE");
      if (current.revision !== plan.revision) throw Error("PUBLICATION_PLAN_CHANGED");
      const existing = store.runByRequestId(requestId);
      if (existing) return center.runForPublication({ id: plan.id, expectedRevision: plan.revision,
        summaryHash: existing.summaryHash, requestId }, includePlanPublication, prepareContract).id;
      const { summaryHash, summary } = center.previewForPublication({ id: plan.id });
      if (summary.routeIssue) throw Error(summary.routeIssue);
      const released: { run: PlanCenterRun; outcome: ReleasedPlan }[] = [];
      for (const run of store.activeRunsForPlan(plan.id).filter(run => run.source === "publication_task")) {
        const outcome = releasePreviousTaskPlan(store, run, s.root, taskPlanOwnership(store, run));
        if (!outcome) return null;
        released.push({ run, outcome });
      }
      for (const { run, outcome } of released) {
        store.put("run", { ...run, ...outcome, stopRequested: true });
        s.repo.audit("planCenter.taskRun.released", run.id, { planId: plan.id, ...outcome });
      }
      const run = center.runForPublication({ id: plan.id, expectedRevision: plan.revision, summaryHash, requestId }, includePlanPublication, prepareContract);
      return run.id;
    },
    observePlanState(id) {
      const run = store.get("run", id);
      return run && taskObservedPlanState(run);
    },
    observePlan(id, includeActivities = true) {
      let run = store.get("run", id);
      if (!run) return;
      const local = localPublicationPlatform(run.snapshot.workflow?.graph);
      const qishuiStudio = isQishuiStudioWorkflow(run.snapshot.workflow?.graph);
      let state = taskObservedPlanState(run, local);
      const itemScope = { field: "runId" as const, values: [id] };
      const readItems = includeActivities || (!local && (state === "blocked" || state !== "completed" && !run.reason)) ||
        (qishuiStudio && state === "waiting");
      let items = readItems ? store.all("item", itemScope) : [];
      if (qishuiStudio && state === "waiting" && items.some(item => item.state === "unknown" &&
          (item.reason === "QISHUI_EXPORT_RETRY_UNCONFIRMED" || item.reason === qishuiAiExportReview))) {
        const center = s.planCenterService();
        const next = center.next({ runId: id });
        if (next?.stage === "music_submit" && next.state === "unknown" &&
            (next.reason === "QISHUI_EXPORT_RETRY_UNCONFIRMED" || next.reason === qishuiAiExportReview)) {
          // Recompute older waiting summaries from the terminal browser attempt before dispatching another plan.
          center.refreshPublication(id);
          run = store.get("run", id) ?? run;
          state = taskObservedPlanState(run, local);
          items = store.all("item", itemScope);
        }
      }
      const activities = includeActivities ? planActivities(store, run, items) : undefined;
      if (qishuiStudio && state === "blocked" && run.reason === qishuiAiExportReview) {
        // Settle the failed export for the parent only. Keep the original checkpoint for manual recovery.
        const attempt = store.all("stage", itemScope).find(row => row.stage === "music_submit" &&
          row.state === "unknown" && row.reason === qishuiAiExportReview &&
          items.some(item => item.id === row.itemId && item.state === "unknown"));
        const issue = attempt?.result?.exportIssue;
        if (typeof issue === "string" && issue.trim()) return { state, failure: issue, activities };
        return { state: "action_required", detail: "已生成，导出待核对", activities };
      }
      if (local) {
        const detail = local === "netease" ? run.neteasePublication?.detail ?? run.reason :
          local === "migu" ? miguRunDetail(run) : run.reason && (fanqieDownloadIssues[run.reason] ?? run.reason);
        return {
          state, detail, failure: run.state === "blocked" ? detail ?? (local === "migu" ? miguErrors.MIGU_OUTCOME_UNKNOWN : local === "netease" ? "网易云上传待核对" : "番茄上传待核对") : undefined,
          activities,
        };
      }
      if (qishuiStudio && state === "waiting" && items.some(item => item.reason === "QISHUI_STUDIO_AUTHORIZATION_REQUIRED"))
        return { state: "action_required", detail: "请在本次汽水计划详情确认歌曲授权", activities };
      const publication = state === "blocked" ? readWorkflowPublication(s.repo, id) : undefined;
      const failure = state === "blocked" ? blockedPlanFailure(items, publication) : undefined;
      if (!failure && publication && awaitsPublicationConfirmation(store, publication))
        return { state: "action_required", detail: publication.detail, activities };
      const musicFailure = state === "blocked" && (qishuiStudio || workflowBrowserMusic(run.snapshot.workflow))
        ? settledMusicFailure(run, items, store.all("stage", { field: "runId", values: [id] })) : undefined;
      return { state,
        detail: run.reason ?? items.find(item => item.reason)?.reason,
        failure: failure ?? musicFailure?.reason,
        activities };
    },
    stopPlan: id => { if (store.get("run", id)?.source === "publication_task") stopPlanExecution(s, id); },
    observePublication: (dispatch, prepareContract) => observeDispatch(s, dispatch, prepareContract),
  }) };
}

type PublicationLogRetentionProgress = {
  cutoff: number;
  cursors: { runs?: string; logs?: string; activities?: string };
  done: { runs: boolean; logs: boolean; activities: boolean };
};
type PublicationLogRetentionState = {
  lastCompletedAt: number;
  progress?: PublicationLogRetentionProgress;
  retryAfter?: number;
};
const publicationLogRetention = new WeakMap<Studio, PublicationLogRetentionState>();
export function createPublicationTaskPlanOutcomeWake(
  enqueue: (advance: () => void) => Promise<unknown>,
  advance: (repo: Studio["repo"]) => void,
  onError: () => void,
) {
  const queued = new WeakSet<Studio["repo"]>();
  return (repo: Studio["repo"]) => {
    if (queued.has(repo)) return;
    queued.add(repo);
    // Let the SQLite transaction finish, then use the same writer as task controls.
    setImmediate(() => {
      let enteredQueue = false;
      void Promise.resolve().then(() => enqueue(() => {
        enteredQueue = true;
        queued.delete(repo);
        advance(repo);
      })).catch(() => {
        if (!enteredQueue) queued.delete(repo);
        onError();
      });
    });
  };
}
export function advancePublicationTasksForPlanOutcomes(s: Studio, repo: Studio["repo"]) {
  if (s.mode === "production" && !s.closing && s.repo === repo) taskService(s).service.advancePlanOutcomes();
}
export function tickPublicationTasks(s: Studio) {
  if (s.mode !== "production") return;
  const service = taskService(s).service, now = s.now().getTime();
  const state = publicationLogRetention.get(s) ?? { lastCompletedAt: 0 };
  if (!state.progress && now - state.lastCompletedAt >= diagnosticRetentionSweepMs) {
    state.progress = { cutoff: now - diagnosticRetentionMs, cursors: {},
      done: { runs: false, logs: false, activities: false } };
  }
  if (state.progress && now >= (state.retryAfter ?? 0)) {
    try {
      const progress = state.progress;
      const page = service.pruneLogsBefore(progress.cutoff, progress.cursors, 50);
      progress.cursors = page.cursors;
      progress.done = { runs: progress.done.runs || page.runsDone,
        logs: progress.done.logs || page.logsDone, activities: progress.done.activities || page.activitiesDone };
      state.retryAfter = undefined;
      if (progress.done.runs && progress.done.logs && progress.done.activities) {
        state.lastCompletedAt = now;
        state.progress = undefined;
      }
    } catch {
      // Retain the cursor and retry on a later tick; avoid flooding the log if the DB stays busy.
      state.retryAfter = now + 60_000;
      console.warn("PUBLICATION_TASK_LOG_RETENTION_INCOMPLETE");
    }
  }
  publicationLogRetention.set(s, state);
  service.tick();
}

export function callPublicationTasks(s: Studio, method: string, input: unknown) {
  const { service, plans, plansByIds, planOption, store } = taskService(s);
  if (method === "publicationTasks.list") {
    const { expandedTaskId } = PublicationTaskListSchema.parse(input ?? {});
    const options = plans(), tasks = service.list();
    const expanded = expandedTaskId && tasks.find(row => row.task.id === expandedTaskId);
    if (expanded) expanded.planProgress = planProgress(store, expanded, new Map(options.map(plan => [plan.id, plan])), s.root);
    return { tasks, plans: options } satisfies PublicationTaskList;
  }
  if (method === "publicationTasks.page") {
    const revisionToken = s.snapshotRevision("task");
    const request = PublicationTaskPageRequestSchema.parse(input ?? {});
    const selectedRuns = request.includePlanProgress ? new Map<string, PublicationTaskRun>() : undefined;
    const page = service.listPage(request, selectedRuns);
    const planIds = [...new Set(page.tasks.flatMap(row => row.task.steps[0].planIds))];
    const plans = plansByIds(planIds);
    if (selectedRuns) {
      const options = new Map(plans.map(plan => [plan.id, plan]));
      const childIds = [...new Set(page.tasks.flatMap(row => row.run?.linked.map(link => link.id) ?? []))];
      const summaries = new Map(s.repo.taskPlanRunSummaries(childIds).map(run => [run.id, run]));
      for (const row of page.tasks) {
        row.planProgress = planProgress(store, row, options, s.root, {
          storedRun: row.run && selectedRuns.get(row.run.id), summaries,
        });
      }
    }
    return { ...page, plans, revisionToken } satisfies PublicationTaskPage;
  }
  if (method === "publicationTasks.plans") return plans();
  if (method === "publicationTasks.plansPage" || method === "publicationTasks.plansByIds") {
    const markRepeated = (options: PublicationPlan[]) => {
      const repeated = s.repo.publicationPlanPickerRepeatedTitles(options.map(option => option.title));
      return options.map(option => repeated.has(option.title) ? { ...option, repeatedTitle: true } : option);
    };
    if (method === "publicationTasks.plansByIds") {
      const { ids } = PublicationPlansByIdsSchema.parse(input ?? {});
      const byId = new Map(plansByIds(ids).map(option => [option.id, option]));
      return markRepeated([...new Set(ids)].flatMap(id => {
        const option = byId.get(id);
        return option ? [option] : [];
      }));
    }
    const { query, page, pageSize, platform } = PublicationPlanPageRequestSchema.parse(input ?? {});
    const result = s.repo.publicationPlanPickerPage(query, page, pageSize, platform);
    const options = result.rows.map(row => planOption(PlanCenterPlanSchema.parse(row.value)));
    return { plans: markRepeated(options), page: result.page, total: result.total, pageSize } satisfies PublicationPlanPage;
  }
  if (method === "publicationTasks.progress") {
    const { id, planId } = PublicationTaskProgressSchema.parse(input ?? {});
    const entry = service.dashboardTask(id);
    const storedRun = entry.run ? store.repo.maybe("settings", publicationRunKey + entry.run.id)?.value as PublicationTaskRun | undefined : undefined;
    const planIds = storedRun?.snapshot.steps[0].planIds ??
      (entry.run?.plans.length ? entry.run.plans.map(plan => plan.id) : entry.task.steps[0].planIds);
    const options = plansByIds(planId ? [planId] : planIds);
    return planProgress(store, entry, new Map(options.map(plan => [plan.id, plan])), s.root, { storedRun, onlyPlanId: planId });
  }
  if (method === "publicationTasks.history") return service.history(PublicationTaskIdSchema.parse(input).id);
  if (method === "publicationTasks.historyPage") return service.historyPage(PublicationTaskHistoryPageRequestSchema.parse(input));
  if (method === "publicationTasks.timelinePage") return service.timelinePage(PublicationTaskTimelinePageRequestSchema.parse(input));
  if (s.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  switch (method) {
    case "publicationTasks.save": return service.save(input);
    case "publicationTasks.start": return service.start(input);
    case "publicationTasks.stop": return service.stop(PublicationTaskIdSchema.parse(input).id);
    case "publicationTasks.toggle": return service.toggle(input);
    case "publicationTasks.togglePlan": return service.togglePlan(input);
    case "publicationTasks.delete": return service.delete(input);
    default: throw Error("METHOD_NOT_ALLOWED");
  }
}
