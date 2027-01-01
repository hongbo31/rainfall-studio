import { tianyinNeedsUpstream } from "../shared/plan-workflow-fields";
import { drawStyleContext, resolveLyricEngine } from "./lyric-styles";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Repository } from "./database";
import { listQishuiStyles, readQishuiStudioRun } from "./qishui-studio";
import { requireMiguTemplate } from "./migu-templates";
import { accountSupportsTarget } from "../shared/platform-accounts";
import { artistSongType } from "../shared/local-artist";
import { CenterStore } from "./plan-center/storage";
import { handoffQishuiConversation } from "./plan-workflow-publication";
import type { Studio } from "./studio";
import { QishuiStudioPlanSnapshotSchema, type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun, type PlanCenterStageAttempt } from "../shared/plan-center";
import { defaultWorkflowQishuiAiInputs, defaultWorkflowQishuiInputs, qishuiDefaultReleaseLink, resolveQishuiAiSongInputs,
  workflowOutputText, workflowQishuiInputsComplete, type WorkflowQishuiInputs } from "../shared/plan-workflow-fields";
import { isQishuiStudioWorkflow, qishuiStudioNode, qishuiStudioUsesLyrics, workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { publicationRunKey, type PublicationTaskRun } from "../shared/publication-tasks";
import { qishuiClassicRenameResume, QishuiStudioCheckpointSchema } from "../shared/qishui";
import { qishuiReleaseSources } from "../shared/platform-directory";
import { QishuiAiConversationUrlSchema, QishuiProjectUrlSchema, QishuiAiExportProgressSchema, qishuiAiOriginalReleaseRetry, qishuiAiExportResume, qishuiInstrumentalStyleSuffix, qishuiPromptLimit, qishuiStudioProgressPrefix, qishuiStudioSchemas, qishuiStudioStepLabels, qishuiStudioWarningMessage, resolveQishuiPlanStyle, type QishuiStudioInput, type QishuiStudioRun, type QishuiStudioSettings } from "../shared/qishui";

function selectedQishuiInputs(inputs?: WorkflowQishuiInputs): WorkflowQishuiInputs {
  return inputs ? { title: "title", alternateTitle: "alternateTitle", ...inputs } : defaultWorkflowQishuiInputs;
}

export function freezeQishuiStudioPlan(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const workflow = plan.workflow!;
  const draft = workflow.qishuiStudio!;
  const releaseSources = qishuiReleaseSources(workflow.graph);
  for (const binding of [workflow.qishuiRelease?.link, workflow.qishuiRelease?.lyrics]) {
    if (binding && !releaseSources.some(source => source.nodeId === binding.nodeId && source.field === binding.field))
      throw Error("QISHUI_RELEASE_SOURCE_INVALID");
  }
  const generator = repo.maybe("accounts", workflow.accountId);
  if (!generator || generator.deleted || !["miaoxiang", "qishui"].includes(generator.provider)) throw Error("QISHUI_ACCOUNT_REQUIRED");
  const target = draft.publication;
  let settings: QishuiStudioSettings;
  let styleName = "";
  if (target.platform === "migu") {
    const account = repo.maybe("accounts", target.accountId);
    if (!account || account.deleted || !accountSupportsTarget(account.provider, "migu")) throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
    const template = requireMiguTemplate(repo, target.accountId, target.templateId);
    settings = { accountId: generator.id, promptTemplateId: template.promptTemplateId, lyricStyleId: template.lyricStyleId,
      songType: template.instrumental ? "instrumental" : "vocal", region: "global", artistLink: "none", voice: template.gender };
    styleName = template.name;
  } else if (target.platform === "fanqie" || target.platform === "netease") {
    const account = repo.maybe("accounts", target.accountId);
    const artist = repo.maybe("accountLocalArtists", target.artistId);
    if (!account || account.deleted || !accountSupportsTarget(account.provider, target.platform) ||
      !artist || artist.accountId !== account.id) throw Error("QISHUI_PUBLICATION_ARTIST_REQUIRED");
    const songType = artistSongType(artist.defaults) === "instrumental" ? "instrumental" : "vocal";
    const voice = artist.defaults?.voice === "male" || artist.defaults?.voice === "female"
      ? artist.defaults.voice : artist.profile?.gender === "male" || artist.profile?.gender === "female" ? artist.profile.gender : undefined;
    if (songType !== "instrumental" && !voice) throw Error("QISHUI_PUBLICATION_VOICE_REQUIRED");
    settings = { accountId: generator.id, promptTemplateId: artist.promptTemplateId, lyricStyleId: artist.lyricStyleId,
      songType, region: "global", artistLink: "none", voice: voice ?? "female" };
    styleName = artist.name;
  } else {
    const targetAccountId = target.accountId ?? workflow.accountId;
    const account = repo.maybe("accounts", targetAccountId);
    if (!account || account.deleted || !accountSupportsTarget(account.provider, "qishui")) throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
    const style = resolveQishuiPlanStyle(listQishuiStyles(repo, targetAccountId), {
      styleTemplateId: target.styleTemplateId ?? (targetAccountId === workflow.accountId ? draft.styleTemplateId : undefined),
      promptTemplateId: targetAccountId === workflow.accountId ? draft.promptTemplateId : undefined,
    });
    if (!style) throw Error(target.styleTemplateId || draft.styleTemplateId || draft.promptTemplateId ? "QISHUI_STYLE_REQUIRED" : "QISHUI_STUDIO_SETTINGS_REQUIRED");
    settings = { ...style.settings, accountId: generator.id };
    styleName = style.name;
  }
  const usesLyrics = qishuiStudioUsesLyrics(workflow.graph);
  if (usesLyrics && draft.writingMode !== "ai" && !workflowQishuiInputsComplete(selectedQishuiInputs(draft.inputs),
    draft.creationMode, settings.songType === "instrumental")) throw Error("QISHUI_STUDIO_PLAN_INPUT_INVALID");
  const source = resolveLyricEngine(repo, settings);
  const prompt = source?.content?.trim()
    ? { id: source.id, revision: source.revision, name: source.name, content: source.content, ...(source.lyricStyleId && { lyricStyleId: source.lyricStyleId }) } : null;
  if (draft.styleFields && !prompt?.lyricStyleId) throw Error("QISHUI_STYLE_REFERENCE_REQUIRED");
  if (!prompt && (target.platform !== "qishui" || usesLyrics && draft.writingMode !== "ai")) throw Error("QISHUI_PROMPT_REQUIRED");
  const frozen = { ...plan, songType: settings.songType, workflow: {
    ...workflow,
    qishuiStudio: { ...draft, promptTemplateId: undefined },
    qishuiStudioSnapshot: QishuiStudioPlanSnapshotSchema.parse({ ...settings, prompt, styleTemplateName: styleName }),
  } };
  if (!usesLyrics) planInput(frozen, randomUUID());
  return frozen;
}

export function qishuiStudioPlanIssue(repo: Repository, plan: PlanCenterPlan) {
  const workflow = plan.workflow;
  const frozen = workflow?.qishuiStudioSnapshot;
  const accountId = frozen?.accountId ?? workflow?.accountId;
  const account = accountId && repo.maybe("accounts", accountId);
  if (!account || account.deleted || !["qishui", "miaoxiang"].includes(account.provider)) return "QISHUI_ACCOUNT_REQUIRED";
  if (!frozen) {
    const selection = workflow?.qishuiStudio;
    if (selection?.publication?.platform === "qishui" &&
      !resolveQishuiPlanStyle(listQishuiStyles(repo, selection.publication.accountId ?? account.id), {
        styleTemplateId: selection.publication.styleTemplateId ?? selection.styleTemplateId,
        promptTemplateId: selection.promptTemplateId,
      })) return "QISHUI_STYLE_REQUIRED";
    return "QISHUI_STUDIO_SETTINGS_REQUIRED";
  }
  if (workflow?.qishuiStudio?.styleFields && !frozen.prompt?.lyricStyleId) return "QISHUI_STYLE_REFERENCE_REQUIRED";
  if (!qishuiStudioUsesLyrics(plan.workflow?.graph)) return;
  const draft = plan.workflow!.qishuiStudio!;
  if (draft.writingMode !== "ai" && !workflowQishuiInputsComplete(selectedQishuiInputs(draft.inputs),
    draft.creationMode, plan.songType === "instrumental"))
    return "QISHUI_STUDIO_PLAN_INPUT_INVALID";
  if (draft.writingMode !== "ai" && !frozen.prompt) return "QISHUI_PROMPT_REQUIRED";
  if (workflow?.doubaoLyrics || workflow?.tianyinLyrics && !tianyinNeedsUpstream(workflow)) return;
  const route = plan.routeSnapshot?.text;
  const provider = plan.workflow?.graph?.nodes.find(node => node.startsWith("text:"))?.slice(5);
  if (!route?.profileId || !route.profileRevision || !["deepseek", "doubao"].includes(route.providerId ?? "") ||
      provider && route.providerId !== provider) return "WORKFLOW_TEXT_PROVIDER_REQUIRED";
  if (!repo.maybe("settings", "api-profile:" + route.profileId)?.textPricing) return "TEXT_PROFILE_OR_PRICE_REQUIRED";
}

function studioStyleReference(store: CenterStore, run: PlanCenterRun, item: PlanCenterItem) {
  const workflow = run.snapshot.workflow!;
  const fields = workflow.qishuiStudio?.styleFields;
  if (!fields?.length) return;
  const category = workflow.qishuiStudioSnapshot?.prompt?.lyricStyleId;
  if (!category) throw Error("QISHUI_STYLE_REFERENCE_REQUIRED");
  if (item.qishuiStyleReference) {
    if (item.qishuiStyleReference.category !== category) throw Error("QISHUI_STYLE_REFERENCE_REQUIRED");
    return item.qishuiStyleReference.content;
  }
  const jobId = item.material?.lyricJobId;
  const referenceId = item.material?.styleReferenceId ?? (typeof jobId === "string"
    ? store.repo.maybe("lyricJobs", jobId)?.styleReferenceId : undefined);
  const pair = drawStyleContext(store.repo, category, {
    description: fields.includes("description"), analysis: fields.includes("analysis"),
    referenceId: typeof referenceId === "string" ? referenceId : undefined, limit: 50_000,
  });
  store.put("item", { ...item, qishuiStyleReference: { category, referenceId: pair.referenceId, content: pair.content } });
  return pair.content;
}

function planInput(plan: PlanCenterPlan, requestId: string, item?: PlanCenterItem, styleReference?: string): QishuiStudioInput {
  const workflow = plan.workflow!;
  const draft = workflow.qishuiStudio!;
  const pure = plan.songType === "instrumental";
  const advanced = draft.creationMode === "professional";
  const linked = qishuiStudioUsesLyrics(workflow.graph);
  const material = item?.material;
  const inputs = selectedQishuiInputs(draft.inputs);
  const upstreamOutputs = material ? {
    ...material,
    style: typeof material.style === "string" ? material.style : material.musicPrompt,
  } : undefined;
  const fromText = (field: keyof WorkflowQishuiInputs) => {
    const source = inputs[field];
    return workflowOutputText(upstreamOutputs, source);
  };
  const styleLimit = pure ? qishuiPromptLimit - qishuiInstrumentalStyleSuffix.length : qishuiPromptLimit;
  const aiInputs = draft.aiInputs ?? (linked ? defaultWorkflowQishuiAiInputs : undefined);
  const resolvedAiInputs = resolveQishuiAiSongInputs({
    outputs: upstreamOutputs,
    customInspiration: draft.aiSong?.inspiration ?? "",
    styleReference,
    ...(linked && aiInputs ? { sources: aiInputs } : {}),
    manualTitleA: draft.titleA,
    manualTitleB: draft.titleB,
  });
  const aiSong = draft.aiSong && draft.writingMode === "ai" ? {
    ...draft.aiSong,
    // Validate a plan with references but no free text before an execution item exists.
    inspiration: resolvedAiInputs.inspiration || (!item && draft.styleFields?.length ? "风格模板" : ""),
  } : undefined;
  const parsed = qishuiStudioSchemas["qishui.studio.start"].safeParse({
    accountId: workflow.accountId, requestId, writingMode: draft.writingMode, aiSong,
    creationMode: draft.creationMode,
    ...(draft.model ? { model: draft.model } : {}),
    titleA: linked ? draft.writingMode === "ai" ? resolvedAiInputs.titleA : fromText("title") : draft.titleA,
    titleB: linked ? draft.writingMode === "ai" ? resolvedAiInputs.titleB : fromText("alternateTitle") : draft.titleB,
    exportMode: draft.exportMode, masteringStyle: draft.masteringStyle,
    publication: draft.publication,
    ...(draft.coverImage ? { coverImage: draft.coverImage } : {}),
    songType: plan.workflow?.qishuiStudioSnapshot?.songType ?? plan.songType,
    voice: plan.workflow?.qishuiStudioSnapshot?.voice,
    inspiration: advanced ? "" : linked ? fromText("inspiration").slice(0, qishuiPromptLimit) : draft.inspiration,
    style: !advanced ? "" : linked ? fromText("style").slice(0, styleLimit) : draft.style,
    lyrics: !advanced || pure ? "" : linked ? fromText("lyrics") : draft.lyrics,
  });
  if (!parsed.success) throw Error("QISHUI_STUDIO_PLAN_INPUT_INVALID");
  const { inspiration, style, lyrics } = parsed.data;
  if (draft.writingMode === "ai" ? !parsed.data.aiSong || !parsed.data.titleA || !parsed.data.titleB
    : advanced ? !style || style.length > styleLimit || !pure && !lyrics.trim() : !inspiration)
    throw Error("QISHUI_STUDIO_PLAN_INPUT_INVALID");
  return parsed.data;
}

const scope = z.strictObject({ runId: z.uuid(), requestId: z.uuid() });
const report = z.strictObject({ runId: z.uuid(), status: z.object({
  requestId: z.uuid(), state: z.enum(["running", "candidate_ready", "authorization", "completed", "failed", "stopped", "unknown"]),
  step: z.string().regex(/^[a-z0-9-]{1,80}$/), title: z.string().trim().max(500).optional(),
  reason: z.string().max(500).optional(), screenshotId: z.string().max(500).optional(),
  screenshotReason: z.string().max(48).optional(),
  releaseUrl: z.url().optional(), alternateTitle: z.string().trim().max(200).optional(),
  conversationUrl: QishuiAiConversationUrlSchema.optional(),
  projectUrl: QishuiProjectUrlSchema.optional(),
  exportProgress: QishuiAiExportProgressSchema.optional(), exportCanResume: z.boolean().optional(),
  exportIssue: z.string().max(120).optional(),
  warnings: z.array(z.string().max(120)).max(10).optional(),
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

const renameFailure = "QISHUI_EXPORT_RENAME_UNVERIFIED";
const renameClaimed = "QISHUI_CLASSIC_RENAME_CLAIMED";

function settledRenameOwner(store: CenterStore, run: PlanCenterRun) {
  const taskId = run.requestId.split(":")[1];
  if (run.source !== "publication_task" || !taskId || run.requestId !== `publication:${taskId}:${run.planId}`) return false;
  const owner = store.repo.maybe("settings", publicationRunKey + taskId)?.value as PublicationTaskRun | undefined;
  return !!owner && ["partial", "failed"].includes(owner.state) &&
    !!owner.linked?.some(link => link.id === run.id && link.planId === run.planId && link.owned) &&
    !!owner.planFailures?.some(failure => failure.planId === run.planId && failure.reason === renameFailure);
}

export function canStopClassicRename(store: CenterStore, run: PlanCenterRun) {
  return (live.has(run.state) || run.state === "blocked") && settledRenameOwner(store, run) &&
    store.all("stage", { field: "runId", values: [run.id] })
      .some(attempt => attempt.stage === "music_submit" && attempt.result?.classicRenameOnly === true);
}

// Old classic checkpoints say only "exporting". An A checkpoint alone is not
// proof we stopped before the export click. Require the original editor trace.
export function canResumeClassicRename(store: CenterStore, run: PlanCenterRun, item: PlanCenterItem,
  attempt: PlanCenterStageAttempt, queued = false): boolean {
  if (attempt.stage !== "music_submit" || attempt.result?.step !== "exporting-first" || !attempt.externalTaskId ||
      attempt.evidenceId || attempt.observations?.length || attempt.supersededByRunId || attempt.result.exportProgress ||
      attempt.result.releaseUrl || attempt.result.projectUrl || attempt.result.conversationUrl || attempt.result.exportIssue ||
      run.stopRequested || run.snapshot.authorization.publish || !run.snapshot.authorization.music || !run.snapshot.music.consent ||
      !studioRun(run) || workflowPublicationPlatforms(run.snapshot.workflow?.graph).length ||
      run.id !== attempt.runId || item.id !== attempt.itemId || item.runId !== run.id || item.planId !== run.planId ||
      item.workId || item.versions.length || item.materials || item.ordinal !== 1) return false;
  if (queued ? !dispatchable(run) || attempt.state !== "dispatching" || attempt.reason !== qishuiClassicRenameResume
    : run.state !== "failed" || run.reason !== renameFailure || attempt.state !== "unknown" || attempt.reason !== renameFailure ||
      item.state !== "unknown" || item.reason !== renameFailure || attempt.result.classicRenameOnly) return false;
  const workflow = run.snapshot.workflow!, settings = workflow.qishuiStudioSnapshot, selection = workflow.qishuiStudio;
  if (!settings || settings.accountId !== workflow.accountId || selection?.writingMode !== "classic" ||
      selection.publication?.platform !== "fanqie" || selection.styleFields?.length && !item.qishuiStyleReference ||
      !attempt.stepLogs?.some(log => log.target === renameFailure && log.outcome === "failed") ||
      attempt.stepLogs.some(log => /^(?:export-|exporting-second|editor-split|confirm-export|archiving-)/u.test(log.target ?? ""))) return false;
  if (run.source === "publication_task" && !settledRenameOwner(store, run)) return false;
  const ownerScope = { field: "runId" as const, values: [run.id] };
  if (store.all("item", ownerScope).some(row => row.id !== item.id && row.state !== "stopped") ||
      store.all("publish", ownerScope).length || store.activeRunsForPlan(run.planId).some(row => row.id !== run.id)) return false;
  const submits = store.all("stage", ownerScope).filter(row => row.stage === "music_submit");
  if (submits.length !== 1 || submits[0].id !== attempt.id) return false;
  const key = `qishui-studio-run:${workflow.accountId}:${attempt.externalTaskId}`;
  const checkpoint = QishuiStudioCheckpointSchema.safeParse(store.repo.maybe("settings", key)?.value).data;
  if (!checkpoint || checkpoint.accountId !== workflow.accountId || checkpoint.requestId !== attempt.externalTaskId ||
      checkpoint.phase !== "exporting" || checkpoint.exportVariant !== "A" || checkpoint.exportScreenshotId ||
      checkpoint.exportScreenshotReason || checkpoint.aiExport || checkpoint.conversationUrl || checkpoint.manualProject ||
      checkpoint.projectUrl || checkpoint.releaseUrl || !checkpoint.candidateId ||
      !checkpoint.title?.trim() || !checkpoint.alternateTitle?.trim() || checkpoint.title.trim() === checkpoint.alternateTitle.trim() ||
      checkpoint.promptTemplateId !== settings.promptTemplateId ||
      checkpoint.publication.platform !== "fanqie" || checkpoint.publication.accountId !== selection.publication.accountId ||
      checkpoint.publication.artistId !== selection.publication.artistId) return false;
  try {
    const original = planInput(run.snapshot, attempt.externalTaskId, item, item.qishuiStyleReference?.content);
    return !!original.titleA && !!original.titleB && original.titleA.trim() !== original.titleB.trim() &&
      original.titleA === attempt.result.title && original.titleB === attempt.result.alternateTitle;
  } catch { return false; }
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
      const classicRenameOnly = attempt.result?.classicRenameOnly === true;
      const resumeClassicRename = classicRenameOnly && attempt.reason === qishuiClassicRenameResume;
      if (classicRenameOnly && (!attempt.externalTaskId || attempt.reason === renameClaimed)) return [];
      if (resumeClassicRename && !canResumeClassicRename(store, run, item, attempt, true)) {
        service.record({ attemptId: attempt.id, status: "unknown", reason: "QISHUI_EXPORT_RECEIPT_UNKNOWN" });
        return [];
      }
      // A request ID is persisted before Main can click Generate. Restart and polling reuse it.
      const requestId = attempt.externalTaskId ?? randomUUID();
      let input: QishuiStudioInput;
      try {
        input = planInput(run.snapshot, requestId, item, studioStyleReference(store, run, item));
      } catch (error) {
        const reason = error instanceof Error && /^(QISHUI_STYLE_REFERENCE_(REQUIRED|TOO_LONG)|LYRIC_STYLE_(NOT_FOUND|PROMPT_TOO_LONG))$/.test(error.message)
          ? error.message : "QISHUI_STUDIO_PLAN_INPUT_INVALID";
        service.record({ attemptId: attempt.id, status: classicRenameOnly ? "unknown" : "failed", reason });
        return [];
      }
      if (!attempt.externalTaskId) service.record({ attemptId: attempt.id, externalTaskId: requestId, status: "waiting" });
      const { prompt, styleTemplateName, ...settings } = frozen;
      const workflow = run.snapshot.workflow!;
      const publishQishui = input.publication.platform === "qishui" &&
        run.snapshot.authorization.publish && workflow.graph?.edges.some(edge => edge.from === qishuiStudioNode && edge.to === "publish:qishui");
      const defaultLink = input.writingMode === "ai" ? qishuiDefaultReleaseLink
        : { ...qishuiDefaultReleaseLink, field: input.songType === "instrumental" ? "candidateId" : "projectUrl" };
      const binding = input.songType === "instrumental" ? defaultLink : workflow.qishuiRelease?.link ?? defaultLink;
      const releaseSource = publishQishui ? binding.nodeId === qishuiStudioNode
        ? { field: binding.field }
        : { value: workflowOutputText(item.material, binding.field) } : undefined;
      const releaseLyrics = publishQishui && workflow.qishuiRelease?.lyrics
        ? workflowOutputText(item.material, workflow.qishuiRelease.lyrics.field) : undefined;
      let resume: QishuiStudioRun | undefined;
      if (attempt.externalTaskId) {
        try {
          const saved = readQishuiStudioRun(studio.repo, input.accountId, requestId);
          if (saved?.state === "completed" || saved?.state === "candidate_ready") resume = saved;
        } catch { /* Main handles an invalid checkpoint in this job's own execution. */ }
      }
      // Consume the user's one-shot permission before handing the job to Main.
      // A crash after this point may only poll the same external request.
      if (resumeClassicRename) store.put("stage", { ...attempt, reason: renameClaimed, updatedAt: studio.now().toISOString() });
      return [{ runId: run.id, attemptId: attempt.id, input, settings, releaseSource, releaseLyrics, resume,
        ...(classicRenameOnly ? { classicRenameOnly: true as const } : {}),
        ...(resumeClassicRename ? { resumeClassicRename: true as const } : {}),
        ...(attempt.reason === qishuiAiOriginalReleaseRetry ? { retryOriginalRelease: true as const } : {}),
        ...(attempt.reason === qishuiAiExportResume ? { resumeOriginalExport: true as const } : {}),
        ...(prompt?.name ? { promptEngine: prompt.name } : {}) }];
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
    if (!studioRun(run) || !dispatchable(run) || studio.planCenterService().policyFailure(run.snapshot, run.source) ||
        qishuiStudioPlanIssue(studio.repo, run.snapshot)) return false;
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
  const renameOnly = attempt.result?.classicRenameOnly === true;
  if (renameOnly && status.reason === qishuiClassicRenameResume) {
    // A busy account has not reached any editor action. Preserve the original
    // request and evidence while the same live worker waits for its turn.
    if (attempt.reason !== renameClaimed || status.state !== "running" || status.step !== "waiting-account") return null;
    return store.put("stage", { ...attempt, reason: qishuiClassicRenameResume, updatedAt: studio.now().toISOString() });
  }
  const state = status.state === "completed" ? "succeeded" : status.state === "unknown" || renameOnly && ["failed", "stopped"].includes(status.state) ? "unknown"
    : status.state === "failed" || status.state === "stopped" ? "failed" : "waiting";
  const warning = status.warnings?.length ? qishuiStudioWarningMessage(status.warnings) : undefined;
  const conversationUrl = status.conversationUrl ?? QishuiAiConversationUrlSchema.safeParse(attempt.result?.conversationUrl).data;
  const exportProgress = status.exportProgress ?? QishuiAiExportProgressSchema.safeParse(attempt.result?.exportProgress).data;
  const reason = status.state === "authorization" ? "QISHUI_STUDIO_AUTHORIZATION_REQUIRED"
    : status.state === "stopped" ? "QISHUI_STUDIO_STOPPED"
    : status.state === "running" && status.step === "waiting-existing-generation" ? "QISHUI_GENERATION_WAITING_EXISTING"
    : status.state === "running" && status.step === "waiting-generation-identity" ? "QISHUI_GENERATION_WAITING_IDENTITY"
    : status.state === "running" && status.step === "refreshing-after-rejection" ? "QISHUI_GENERATION_REFRESHING"
    : status.state === "running" && status.step === "rechecking-generation-timeout" ? "QISHUI_GENERATION_RECHECKING"
    : status.reason ?? (status.state === "running" && Object.hasOwn(qishuiStudioStepLabels, status.step)
      ? qishuiStudioProgressPrefix + status.step : warning);
  if (attempt.state === state && attempt.reason === reason && attempt.result?.step === status.step &&
      attempt.result?.title === status.title && attempt.result?.screenshotId === status.screenshotId &&
      attempt.result?.screenshotReason === status.screenshotReason &&
      attempt.result?.releaseUrl === status.releaseUrl && attempt.result?.conversationUrl === conversationUrl &&
      attempt.result?.projectUrl === status.projectUrl &&
      attempt.result?.alternateTitle === status.alternateTitle &&
      JSON.stringify(attempt.result?.exportProgress) === JSON.stringify(exportProgress) &&
      attempt.result?.exportCanResume === status.exportCanResume && attempt.result?.exportIssue === status.exportIssue) return null;
  if (state === "succeeded" && status.title) {
    const item = store.get("item", attempt.itemId);
    if (item) store.put("item", { ...item, material: { ...item.material, title: status.title, source: "workflow" } });
    if (status.conversationUrl && status.step === "ai-conversation-ready" && run.snapshot.workflow?.qishuiStudio?.writingMode === "ai" &&
      run.snapshot.workflow.qishuiStudio.publication.platform === "qishui")
      handoffQishuiConversation(studio.repo, run, { itemId: attempt.itemId, title: status.title, conversationUrl: status.conversationUrl });
  }
  return studio.planCenterService().record({
    attemptId: attempt.id, status: state, reason, ...(state === "succeeded" ? { evidenceId: status.requestId } : {}),
    result: { step: status.step, ...(status.title ? { title: status.title } : {}),
      ...(status.releaseUrl ? { releaseUrl: status.releaseUrl } : {}),
      ...(status.projectUrl ? { projectUrl: status.projectUrl } : {}),
      ...(conversationUrl ? { conversationUrl } : {}),
      ...(status.alternateTitle ? { alternateTitle: status.alternateTitle } : {}),
      ...(exportProgress ? { exportProgress } : {}),
      ...(status.exportCanResume !== undefined ? { exportCanResume: status.exportCanResume } : {}),
      ...(status.exportIssue ? { exportIssue: status.exportIssue } : {}),
      ...(status.screenshotId ? { screenshotId: status.screenshotId } : {}),
      ...(status.screenshotReason ? { screenshotReason: status.screenshotReason } : {}) },
  });
}
