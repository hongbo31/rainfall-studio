import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Repository } from "./database";
import { listQishuiStyles } from "./qishui-studio";
import { CenterStore } from "./plan-center/storage";
import type { Studio } from "./studio";
import { QishuiStudioPlanSnapshotSchema, type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun, type PlanCenterStageAttempt } from "../shared/plan-center";
import { defaultWorkflowQishuiInputs, workflowQishuiInputsComplete, type WorkflowQishuiInputs } from "../shared/plan-workflow-fields";
import { isQishuiStudioWorkflow, qishuiStudioUsesLyrics } from "../shared/plan-workflow-graph";
import { qishuiInstrumentalStyleSuffix, qishuiPromptLimit, qishuiStudioSchemas, resolveQishuiPlanStyle, type QishuiStudioInput, type QishuiStudioRun } from "../shared/qishui";

export function freezeQishuiStudioPlan(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const workflow = plan.workflow!;
  const draft = workflow.qishuiStudio!;
  const style = resolveQishuiPlanStyle(listQishuiStyles(repo, workflow.accountId), draft);
  if (!style) throw Error(draft.styleTemplateId || draft.promptTemplateId ? "QISHUI_STYLE_REQUIRED" : "QISHUI_STUDIO_SETTINGS_REQUIRED");
  const settings = style.settings;
  const usesLyrics = qishuiStudioUsesLyrics(workflow.graph);
  if (usesLyrics && !workflowQishuiInputsComplete(draft.inputs ?? defaultWorkflowQishuiInputs,
    draft.creationMode, settings.songType === "instrumental")) throw Error("QISHUI_STUDIO_PLAN_INPUT_INVALID");
  const { promptTemplateId } = settings;
  const source = promptTemplateId ? repo.maybe("promptTemplates", promptTemplateId) : undefined;
  const prompt = source?.content?.trim()
    ? { id: source.id, revision: source.revision, name: source.name, content: source.content } : null;
  if (usesLyrics && !prompt) throw Error("QISHUI_PROMPT_REQUIRED");
  const frozen = { ...plan, songType: settings.songType, workflow: {
    ...workflow,
    qishuiStudio: { ...draft, styleTemplateId: style.isDefault ? undefined : style.id, promptTemplateId: undefined },
    qishuiStudioSnapshot: QishuiStudioPlanSnapshotSchema.parse({ ...settings, prompt, styleTemplateName: style.name }),
  } };
  if (!usesLyrics) planInput(frozen, randomUUID());
  return frozen;
}

export function qishuiStudioPlanIssue(repo: Repository, plan: PlanCenterPlan) {
  const workflow = plan.workflow;
  const frozen = workflow?.qishuiStudioSnapshot;
  const accountId = frozen?.accountId ?? workflow?.accountId;
  const account = accountId && repo.maybe("accounts", accountId);
  if (!account || account.deleted || account.provider !== "qishui") return "QISHUI_ACCOUNT_REQUIRED";
  if (!frozen) {
    const selection = workflow?.qishuiStudio;
    if ((selection?.styleTemplateId || selection?.promptTemplateId) &&
        !resolveQishuiPlanStyle(listQishuiStyles(repo, account.id), selection)) return "QISHUI_STYLE_REQUIRED";
    return "QISHUI_STUDIO_SETTINGS_REQUIRED";
  }
  if (!qishuiStudioUsesLyrics(plan.workflow?.graph)) return;
  const draft = plan.workflow!.qishuiStudio!;
  if (!workflowQishuiInputsComplete(draft.inputs ?? defaultWorkflowQishuiInputs, draft.creationMode, plan.songType === "instrumental"))
    return "QISHUI_STUDIO_PLAN_INPUT_INVALID";
  if (!frozen.prompt) return "QISHUI_PROMPT_REQUIRED";
  if (workflow?.doubaoLyrics) return;
  const route = plan.routeSnapshot?.text;
  const provider = plan.workflow?.graph?.nodes.find(node => node.startsWith("text:"))?.slice(5);
  if (!route?.profileId || !route.profileRevision || !["deepseek", "doubao"].includes(route.providerId ?? "") ||
      provider && route.providerId !== provider) return "WORKFLOW_TEXT_PROVIDER_REQUIRED";
  if (!repo.maybe("settings", "api-profile:" + route.profileId)?.textPricing) return "TEXT_PROFILE_OR_PRICE_REQUIRED";
}

function planInput(plan: PlanCenterPlan, requestId: string, item?: PlanCenterItem): QishuiStudioInput {
  const workflow = plan.workflow!;
  const draft = workflow.qishuiStudio!;
  const pure = plan.songType === "instrumental";
  const advanced = draft.creationMode === "professional";
  const linked = qishuiStudioUsesLyrics(workflow.graph);
  const material = item?.material;
  const inputs = draft.inputs ?? defaultWorkflowQishuiInputs;
  const fields = { title: material?.title, alternateTitle: material?.alternateTitle, style: material?.musicPrompt, lyrics: material?.lyrics };
  const fromText = (field: keyof WorkflowQishuiInputs) => {
    const source = inputs[field];
    const value = source && fields[source];
    return typeof value === "string" ? value : "";
  };
  const styleLimit = pure ? qishuiPromptLimit - qishuiInstrumentalStyleSuffix.length : qishuiPromptLimit;
  const parsed = qishuiStudioSchemas["qishui.studio.start"].safeParse({
    accountId: workflow.accountId, requestId, creationMode: draft.creationMode,
    ...(draft.model ? { model: draft.model } : {}),
    inspiration: advanced ? "" : linked ? fromText("inspiration").slice(0, qishuiPromptLimit) : draft.inspiration,
    style: !advanced ? "" : linked ? fromText("style").slice(0, styleLimit) : draft.style,
    lyrics: !advanced || pure ? "" : linked ? fromText("lyrics") : draft.lyrics,
  });
  if (!parsed.success) throw Error("QISHUI_STUDIO_PLAN_INPUT_INVALID");
  const { inspiration, style, lyrics } = parsed.data;
  if (advanced ? !style || style.length > styleLimit || !pure && !lyrics.trim() : !inspiration)
    throw Error("QISHUI_STUDIO_PLAN_INPUT_INVALID");
  return parsed.data;
}

const scope = z.strictObject({ runId: z.uuid(), requestId: z.uuid() });
const report = z.strictObject({ runId: z.uuid(), status: z.object({
  requestId: z.uuid(), state: z.enum(["running", "authorization", "completed", "failed", "stopped", "unknown"]),
  step: z.string().regex(/^[a-z0-9-]{1,80}$/), title: z.string().trim().max(500).optional(),
  reason: z.string().regex(/^[A-Z0-9_]{1,120}$/).optional(), screenshotId: z.string().max(500).optional(),
}) });
const live = new Set(["running", "waiting"]);

function tracked(state: string, reason?: string) {
  return state === "dispatching" || state === "waiting" ||
    state === "unknown" && reason === "RESTART_RECONCILE_REQUIRED";
}

function studioRun(run?: PlanCenterRun): run is PlanCenterRun {
  return !!run && isQishuiStudioWorkflow(run.snapshot.workflow?.graph);
}

function attemptFor(store: CenterStore, run: PlanCenterRun, requestId: string) {
  return store.all("stage", { field: "runId", values: [run.id] }).find(stage =>
    stage.stage === "music_submit" && stage.externalTaskId === requestId);
}

function dispatchable(run: PlanCenterRun) {
  return (live.has(run.state) || run.state === "blocked" && run.reason === "RESTART_RECONCILE_REQUIRED") &&
    !run.stopRequested && run.snapshot.authorization.music && run.snapshot.music.consent;
}

function listJobs(studio: Studio, store: CenterStore) {
  const service = studio.planCenterService();
  return store.activeRunsInInsertionOrder().flatMap(run => {
    if (!studioRun(run) || !dispatchable(run) || qishuiStudioPlanIssue(studio.repo, run.snapshot)) return [];
    const next = service.next({ runId: run.id });
    const frozen = run.snapshot.workflow!.qishuiStudioSnapshot;
    if (next?.stage !== "music_submit" || !next.itemId || !frozen || next.state !== "ready" && !tracked(next.state, next.reason)) return [];
    const item = store.get("item", next.itemId);
    if (!item) return [];
    return studio.repo.transaction(() => {
      const attempt = (next.attemptId ? store.get("stage", next.attemptId) :
        service.claim({ runId: run.id, itemId: item.id, stage: "music_submit" })) as PlanCenterStageAttempt | undefined;
      if (!attempt?.id || !tracked(attempt.state, attempt.reason) ||
        attempt.state === "unknown" && !attempt.externalTaskId) return [];
      // A request ID is persisted before Main can click Generate. Restart and polling reuse it.
      const requestId = attempt.externalTaskId ?? randomUUID();
      let input: QishuiStudioInput;
      try {
        input = planInput(run.snapshot, requestId, item);
      } catch {
        service.record({ attemptId: attempt.id, status: "failed", reason: "QISHUI_STUDIO_PLAN_INPUT_INVALID" });
        return [];
      }
      if (!attempt.externalTaskId) service.record({ attemptId: attempt.id, externalTaskId: requestId, status: "waiting" });
      const { prompt, styleTemplateName, ...settings } = frozen;
      return [{ runId: run.id, input, settings, ...(prompt?.name ? { promptEngine: prompt.name } : {}) }];
    });
  });
}

export function planQishuiStudioAction(studio: Studio, action: string, raw: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const store = new CenterStore(studio.repo);
  if (action === "qishuiStudioJobs") {
    z.strictObject({}).parse(raw);
    return listJobs(studio, store);
  }
  if (action === "qishuiStudioCheck") {
    const { runId, requestId } = scope.parse(raw);
    const run = store.get("run", runId);
    if (!studioRun(run) || !dispatchable(run) || qishuiStudioPlanIssue(studio.repo, run.snapshot)) return false;
    const attempt = attemptFor(store, run, requestId);
    return !!attempt && tracked(attempt.state, attempt.reason);
  }
  if (action !== "qishuiStudioRecord") throw Error("METHOD_NOT_ALLOWED");
  const { runId, status } = report.parse(raw);
  return studio.repo.transaction(() => {
    const run = store.get("run", runId);
    if (!studioRun(run)) throw Error("QISHUI_STUDIO_PLAN_SCOPE");
    const attempt = attemptFor(store, run, status.requestId);
    if (!attempt || !tracked(attempt.state, attempt.reason)) return null;
    const recorded = recordStatus(studio, store, run, attempt, status);
    return recorded && { ...recorded,
      planCompleted: recorded.state === "succeeded" && store.get("run", runId)?.state === "completed" };
  });
}

function recordStatus(studio: Studio, store: CenterStore, run: PlanCenterRun, attempt: PlanCenterStageAttempt, status: QishuiStudioRun) {
  const state = status.state === "completed" ? "succeeded" : status.state === "unknown" ? "unknown"
    : status.state === "failed" || status.state === "stopped" ? "failed" : "waiting";
  const reason = status.state === "authorization" ? "QISHUI_STUDIO_AUTHORIZATION_REQUIRED"
    : status.state === "stopped" ? "QISHUI_STUDIO_STOPPED" : status.reason;
  if (attempt.state === state && attempt.reason === reason && attempt.result?.step === status.step &&
      attempt.result?.title === status.title && attempt.result?.screenshotId === status.screenshotId) return null;
  if (state === "succeeded" && status.title) {
    const item = store.get("item", attempt.itemId);
    if (item) store.put("item", { ...item, material: { ...item.material, title: status.title, source: "workflow" } });
  }
  return studio.planCenterService().record({
    attemptId: attempt.id, status: state, reason, ...(state === "succeeded" ? { evidenceId: status.requestId } : {}),
    result: { step: status.step, ...(status.title ? { title: status.title } : {}),
      ...(status.screenshotId ? { screenshotId: status.screenshotId } : {}) },
  });
}
