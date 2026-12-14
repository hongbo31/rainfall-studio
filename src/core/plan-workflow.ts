import { doubaoPlanIssue, doubaoPlanMaterial, tickDoubaoPlanLyrics } from "./plan-doubao-lyrics";
import { randomUUID } from "node:crypto";
import { CreationTaskDraftSchema } from "../shared/generation-config";
import { artistProfileSchema, artistSongType, secondSingerSchema } from "../shared/local-artist";
import { bestLyricVersion, canResumeLyricResponse, lyricResultVersion, type LyricJob } from "../shared/lyric-writing";
import { accountSupportsTarget } from "../shared/platform-accounts";
import type { MiguTemplate } from "../shared/migu";
import { publicationWorkflowHandler, workflowNodesCatalog } from "../shared/platform-directory";
import { isLocalPublicationWorkflow, localPublicationPlatform, workflowProvider, workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { withoutWorkflowLyrics, workflowBrowserMusic, workflowLyricComposition, workflowPuleInputsComplete } from "../shared/plan-workflow-fields";
import { puleCustomLyricsLimit } from "../shared/plan-pule";
import { cleanPuleGeneratedText, puleSongFields } from "../shared/pule-browser";
import { z } from "zod";
import { isPlanCenterDefinition, type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun } from "../shared/plan-center";
import type { Repository, Row } from "./database";
import { withArtistSnapshot } from "./generation-config";
import { findMiguTemplate, requireMiguTemplate } from "./migu-templates";
import { publicationDirectoryPart } from "./download-filenames";
import type { Studio } from "./studio";
import { sqliteFailureKind } from "./sqlite-diagnostics";
import { CenterStore } from "./plan-center/storage";

const workflowArtistDetails = z.object({ profile: artistProfileSchema, secondSinger: secondSingerSchema.nullish() });

// Keep format metadata separate from the strict stage and provider receipt schemas.
export const planMusicLyricsFormatKey = (attemptId: string) => "plan-center:music-lyrics-format:" + attemptId;

export function planMusicUsesLyricInput(run: PlanCenterRun, item: PlanCenterItem) {
  if (run.snapshot.songType === "instrumental") return false;
  const music = workflowBrowserMusic(run.snapshot.workflow);
  if (music?.provider === "suno_cn" && music.creationMode === "text")
    return (music.inputs.style ?? music.inputs.inspiration) === "lyrics";
  return !!music || item.material?.source === "workflow" || !!run.snapshot.creationDraft;
}

function lyricSetupFailure(error: unknown, phase: string) {
  const errorName = error instanceof Error ? error.name : "NonError";
  const nativeCode = error instanceof Error && "code" in error && typeof error.code === "string" &&
    /^[A-Z0-9_]{1,80}$/u.test(error.code) ? error.code : undefined;
  const codedReason = error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)
    ? error.message
    : undefined;
  const reason = codedReason ?? (errorName === "ZodError"
    ? "LYRIC_JOB_SETUP_VALIDATION_FAILED"
    : errorName === "TypeError"
      ? "LYRIC_JOB_SETUP_RUNTIME_FAILED"
      : "LYRIC_JOB_SETUP_FAILED");
  const issues = errorName === "ZodError" && error && typeof error === "object" && "issues" in error
    ? (error as { issues?: Array<{ path?: unknown }> }).issues
    : undefined;
  const validationPaths = Array.isArray(issues)
    ? issues.slice(0, 3).map(issue => Array.isArray(issue.path)
      ? issue.path.map(part => typeof part === "number" ? String(part) :
        typeof part === "string" && /^[\w-]{1,80}$/u.test(part) ? part : "?").join(".")
      : "").filter(Boolean)
    : [];
  const validationIssueCount = Array.isArray(issues) ? issues.length : undefined;
  return {
    reason,
    diagnostic: {
      kind: "lyric-local-setup",
      phase,
      errorClass: ["ZodError", "TypeError", "RangeError", "SyntaxError", "Error", "NonError"].includes(errorName)
        ? errorName
        : errorName.replace(/[^A-Za-z0-9]/gu, "").slice(0, 40) || "Error",
      ...(validationIssueCount !== undefined ? { validationIssueCount } : {}),
      ...(sqliteFailureKind(error) ? { sqliteFailureKind: sqliteFailureKind(error) } : {}),
      ...(nativeCode ? { nativeCode } : {}),
      ...(validationPaths.length ? { validationPaths } : {}),
    },
  };
}

function downloadTargetIssue(repo: Repository, plan: PlanCenterPlan) {
  const target = plan.workflow?.downloadTarget;
  if (!target) return;
  const account = repo.maybe("accounts", target.accountId);
  if (account?.provider !== target.platform || account.deleted) return "WORKFLOW_PUBLICATION_ACCOUNT_REQUIRED";
  if (target.platform === "migu") {
    const template = findMiguTemplate(repo, target.accountId, target.templateId);
    if (!template) return "MIGU_TEMPLATE_REQUIRED";
    if (!repo.maybe("promptTemplates", template.promptTemplateId)) return "MIGU_PROMPT_REQUIRED";
  } else {
    const creative = repo.maybe("accountLocalArtists", plan.artistId);
    if (!creative) return "WORKFLOW_ARTIST_CHANGED";
    const key = (name: string) => publicationDirectoryPart(name).toLowerCase();
    const names = (artist: Row) => [artist.profile?.singer || artist.name, artist.secondSinger?.name]
      .filter((name): name is string => typeof name === "string" && !!name.trim()).map(key);
    const configured = new Set(repo.accountLocalArtistsByAccount(account.id).flatMap(names));
    if (names(creative).some(name => !configured.has(name))) return "WORKFLOW_FANQIE_DOWNLOAD_SINGER_REQUIRED";
  }
}

function withWorkflowArtist(repo: Repository, plan: PlanCenterPlan, artist: Row, accountName: string,
  { profile, secondSinger }: z.infer<typeof workflowArtistDetails>, downloadTemplate?: MiguTemplate): PlanCenterPlan {
  const defaults = downloadTemplate ? {
    ...artist.defaults, language: downloadTemplate.language,
    voice: downloadTemplate.instrumental ? "instrumental"
      : artistSongType(artist.defaults) === "instrumental" ? (profile.gender === "male" ? "male" : "female") : artist.defaults?.voice,
  } : artist.defaults;
  const songType = artistSongType(defaults);
  const promptId = downloadTemplate?.promptTemplateId ?? artist.promptTemplateId;
  const template = promptId ? repo.maybe("promptTemplates", promptId) : null;
  return { ...withArtistSnapshot(plan, { ...artist, defaults, profile, secondSinger, accountLocalArtist: true }),
    songType, outputs: { ...plan.outputs, lyrics: songType === "vocal", ...(downloadTemplate && { cover: true }) },
    workflowSnapshot: { accountName, artist: profile, secondSinger: secondSinger ?? undefined,
      ...(downloadTemplate && { downloadTemplateName: downloadTemplate.name, downloadTemplateRevision: downloadTemplate.revision }),
      template: template ? { id: template.id, name: template.name, revision: template.revision } : null },
  };
}

function workflowAccountMatches({ platform, downloadTarget }: NonNullable<PlanCenterPlan["workflow"]>, provider: string) {
  return !platform || (platform === "migu" && downloadTarget?.platform === "migu") || accountSupportsTarget(provider, platform);
}

export function freezePlanWorkflow(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const workflow = plan.workflow;
  if (!workflow) return plan;
  if (workflow.graph?.nodes.includes("publish:migu")) {
    if (localPublicationPlatform(workflow.graph) !== "migu") throw Error("WORKFLOW_NODE_UNAVAILABLE");
    const issue = planWorkflowPublicationIssue(repo, plan);
    if (issue) throw Error(issue);
    return plan;
  }
  const account = repo.get("accounts", workflow.accountId);
  if (!workflowAccountMatches(workflow, account.provider)) throw Error("ACCOUNT_PROVIDER_MISMATCH");
  const scopedTarget = workflow.publications?.find(target => target.platform === workflow.platform);
  if (scopedTarget && scopedTarget.accountId !== account.id) throw Error("WORKFLOW_PUBLICATION_ACCOUNT_MISMATCH");
  if (isLocalPublicationWorkflow(workflow.graph)) return plan;
  const issue = downloadTargetIssue(repo, plan);
  if (issue) throw Error(issue);
  const download = workflow.downloadTarget;
  const downloadTemplate = download?.platform === "migu" ? requireMiguTemplate(repo, download.accountId, download.templateId) : undefined;
  const artist = repo.get("accountLocalArtists", plan.artistId);
  if (artist.accountId && artist.accountId !== account.id) throw Error("ARTIST_ACCOUNT_MISMATCH");
  const saved = withWorkflowArtist(repo, plan, artist, account.name, workflowArtistDetails.parse(artist), downloadTemplate);
  if (!workflow.graph && workflow.mode === "musician" && !saved.workflowSnapshot?.template) throw Error("WORKFLOW_TEMPLATE_REQUIRED");
  return saved;
}

/** Resolve artist data for a definition before showing it or starting an execution. */
export function refreshPlanArtist(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  if (!plan.artistId || !plan.routing || !isPlanCenterDefinition(plan)) return plan;
  const artist = repo.maybe("accountLocalArtists", plan.artistId);
  const saved = plan.artistSnapshot;
  if (!artist) return plan;
  const download = plan.workflow?.downloadTarget;
  const downloadTemplate = download?.platform === "migu" ? findMiguTemplate(repo, download.accountId, download.templateId) : undefined;
  if (download?.platform === "migu" && !downloadTemplate) return plan;
  const savedPrompt = plan.workflowSnapshot?.template;
  const downloadUnchanged = !downloadTemplate || (downloadTemplate.revision === plan.workflowSnapshot?.downloadTemplateRevision &&
    savedPrompt?.id === downloadTemplate.promptTemplateId &&
    repo.maybe("promptTemplates", downloadTemplate.promptTemplateId)?.revision === savedPrompt.revision);
  const engineId = downloadTemplate?.promptTemplateId ?? artist.promptTemplateId;
  const sameEngine = !plan.workflow?.doubaoLyrics || (engineId === savedPrompt?.id &&
    (!engineId || repo.maybe("promptTemplates", engineId)?.revision === savedPrompt?.revision));
  if (saved && saved.id === artist.id && saved.revision === artist.revision && downloadUnchanged && sameEngine) return plan;
  if (!plan.workflow) return withArtistSnapshot(plan, { ...artist, accountLocalArtist: true });
  if (!plan.workflowSnapshot || artist.accountId && artist.accountId !== plan.workflow.accountId) return plan;
  const details = workflowArtistDetails.safeParse(artist);
  return details.success ? withWorkflowArtist(repo, plan, artist, plan.workflowSnapshot.accountName, details.data, downloadTemplate) : plan;
}

export function freezeWorkflowPromptForRun(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const snapshot = plan.workflowSnapshot;
  const template = snapshot?.template;
  if (!plan.workflow?.doubaoLyrics || !template) return plan;
  const prompt = repo.maybe("promptTemplates", template.id);
  if (prompt?.revision !== template.revision || typeof prompt.content !== "string") return plan;
  return { ...plan, workflowSnapshot: { ...snapshot, template: { ...template, content: prompt.content } } };
}

/** Resolve inputs for the run's song type while preserving the saved mappings. */
export function withWorkflowMusicInputs(plan: PlanCenterPlan): PlanCenterPlan {
  const { workflow } = plan;
  if (!workflow) return plan;
  const music = workflow.browserMusic ?? workflow.pule;
  if (!music) return plan;
  const inputs = plan.songType === "instrumental" ? withoutWorkflowLyrics(music.inputs) :
    workflow.browserMusic?.creationMode === "text" || music.inputs.lyrics ? music.inputs : { ...music.inputs, lyrics: "lyrics" as const };
  if (inputs === music.inputs) return plan;
  if (workflow.browserMusic)
    return { ...plan, workflow: { ...workflow, browserMusic: { ...workflow.browserMusic, inputs } } };
  return { ...plan, workflow: { ...workflow, pule: { ...music, inputs } } };
}

export function workflowKeepsBothRecordings(plan: Pick<PlanCenterPlan, "workflow" | "workflowSnapshot">) {
  return !!plan.workflow?.graph && (plan.workflow.downloadTarget?.platform === "migu" || !!plan.workflowSnapshot?.secondSinger);
}

export function planWorkflowMusicIssue(repo: Repository, plan: PlanCenterPlan) {
  const music = workflowBrowserMusic(plan.workflow);
  if (!music) return;
  if (!music.accountId || repo.maybe("accounts", music.accountId)?.provider !== music.provider)
    return music.provider === "yourmusic" ? "WORKFLOW_PULE_ACCOUNT_REQUIRED" : "WORKFLOW_SUNO_CN_ACCOUNT_REQUIRED";
  const textMode = music.provider === "suno_cn" && music.creationMode === "text";
  const inputs = textMode
    ? { ...music.inputs, style: music.inputs.style ?? music.inputs.inspiration }
    : music.inputs;
  if (!workflowPuleInputsComplete(inputs, plan.songType === "instrumental", !textMode))
    return plan.workflow?.pule ? "WORKFLOW_PULE_INPUTS_REQUIRED" : "WORKFLOW_MUSIC_INPUTS_REQUIRED";
  if (textMode && !(music.inputs.style ?? music.inputs.inspiration))
    return "WORKFLOW_SUNO_CN_INSPIRATION_REQUIRED";
}

export function authorizeGraphPlanExecution(plan: PlanCenterPlan, publish = false): PlanCenterPlan {
  if (isLocalPublicationWorkflow(plan.workflow?.graph)) return { ...plan, authorization: { ...plan.authorization, publish } };
  return { ...plan, authorization: { text: true, music: true, publish }, text: { ...plan.text, consent: true },
    music: { ...plan.music, consent: true, budgetCredits: plan.music.budgetCredits ?? 1,
      maxCostPerRequestCredits: plan.music.maxCostPerRequestCredits ?? 1,
      creditPolicy: { mode: 'uncapped_existing_credits', noRecharge: true, actualCostUnknown: true, consent: true } },
  };
}

export function planWorkflowIssue(repo: Repository, plan: PlanCenterPlan, source: "definition" | "run" = "definition") {
  if (!plan.workflow) return;
  if (plan.workflow.doubaoLyrics) {
    const issue = doubaoPlanIssue(repo, plan);
    if (issue) return issue;
  }
  if (isLocalPublicationWorkflow(plan.workflow.graph)) return planWorkflowPublicationIssue(repo, plan);
  if (source === "definition") {
    const issue = downloadTargetIssue(repo, plan);
    if (issue) return issue;
  }
  const account = repo.maybe("accounts", plan.workflow.accountId);
  if (!account || !workflowAccountMatches(plan.workflow, account.provider) || account.name !== plan.workflowSnapshot?.accountName)
    return "WORKFLOW_ACCOUNT_CHANGED";
  const artist = repo.maybe("accountLocalArtists", plan.artistId);
  const snapshot = plan.artistSnapshot;
  if (!artist || !snapshot || snapshot.id !== artist.id || (artist.accountId && artist.accountId !== account.id) ||
      (source === "definition" && artist.revision !== snapshot.revision)) return "WORKFLOW_ARTIST_CHANGED";
  const template = plan.workflowSnapshot?.template;
  if (!plan.workflow.graph && plan.workflow.mode === "musician" && !template) return "WORKFLOW_TEMPLATE_REQUIRED";
  if (template && !(plan.workflow.doubaoLyrics && source === "run" && template.content !== undefined) && repo.maybe("promptTemplates", template.id)?.revision !== template.revision) return "WORKFLOW_TEMPLATE_CHANGED";
  const graph = plan.workflow.graph;
  if (graph?.nodes.some(id => !workflowNodesCatalog.some(node => node.id === id && node.available))) return "WORKFLOW_NODE_UNAVAILABLE";
  const textProvider = workflowProvider(graph, "text"), musicProvider = workflowProvider(graph, "music");
  if (textProvider && plan.routeSnapshot?.text.providerId !== textProvider) return "WORKFLOW_TEXT_PROVIDER_REQUIRED";
  if (musicProvider && plan.routeSnapshot?.music.providerId !== musicProvider) return "WORKFLOW_MUSIC_PROVIDER_REQUIRED";
  const textId = plan.routeSnapshot?.text.profileId;
  if (plan.workflow.graph && textId && !repo.maybe('settings', 'api-profile:' + textId)?.textPricing)
    return 'TEXT_PROFILE_OR_PRICE_REQUIRED';
  return planWorkflowMusicIssue(repo, plan) ?? planWorkflowPublicationIssue(repo, plan);
}

export function planWorkflowPublicationIssue(repo: Repository, plan: PlanCenterPlan) {
  const platforms = workflowPublicationPlatforms(plan.workflow?.graph);
  if (!platforms.length) return;
  if (!plan.outputs.cover && !isLocalPublicationWorkflow(plan.workflow?.graph)) return "WORKFLOW_PUBLICATION_COVER_REQUIRED";
  for (const platform of platforms) {
    const handler = publicationWorkflowHandler(platform);
    if (!handler) return "WORKFLOW_NODE_UNAVAILABLE";
    const target = plan.workflow?.publications?.find(row => row.platform === platform);
    if (handler === "migu") {
      if (localPublicationPlatform(plan.workflow?.graph) !== "migu") return "WORKFLOW_NODE_UNAVAILABLE";
      const account = target && repo.maybe("accounts", target.accountId);
      if (account?.provider !== "migu" || account.deleted || !account.name?.trim()) return "MIGU_ACCOUNT_REQUIRED";
      if (!target?.miguTemplateId || !findMiguTemplate(repo, target.accountId, target.miguTemplateId)) return "MIGU_TEMPLATE_REQUIRED";
      continue;
    }
    if (!target || !accountSupportsTarget(repo.maybe("accounts", target.accountId)?.provider, target.platform))
      return "WORKFLOW_PUBLICATION_ACCOUNT_REQUIRED";
  }
}

export function verifiedPlanLyrics(repo: Repository, attemptId: string, jobId: string, plan: PlanCenterPlan) {
  if (plan.workflow?.doubaoLyrics) {
    const material = doubaoPlanMaterial(repo, attemptId, jobId, plan);
    const music = workflowBrowserMusic(plan.workflow);
    if (music) mappedMusicDraft(plan, music.inputs, material, music.creationMode !== "text");
    return material;
  }
  const job = repo.maybe("lyricJobs", jobId) as (LyricJob & { planAttemptId?: string }) | undefined;
  const version = job && (job.resultVersionId ? lyricResultVersion(job) : bestLyricVersion(job.versions));
  if (!job || job.planAttemptId !== attemptId || job.state !== "complete" || job.songType !== plan.songType ||
      !version?.title?.trim() || !version.alternateTitle?.trim() || !version.style?.trim())
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const hasLyrics = typeof version.lyrics === "string" && !!version.lyrics.trim();
  if (job.pipelineVersion === 1) {
    const needsLyrics = workflowLyricComposition(plan.songType, plan.workflow) === "vocal";
    const review = job.draft?.review;
    const scored = review && typeof review.analysis === "string" &&
      Number.isInteger(review.score) && review.score >= 0 && review.score <= 100;
    if (!job.resultVersionId || !job.draft || job.draft.style !== version.style ||
        job.draft.lyrics !== version.lyrics || hasLyrics !== needsLyrics || (needsLyrics && !scored))
      throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  } else if (job.targetScore !== undefined && (!job.resultVersionId || version.review?.revisionId !== version.id || !hasLyrics)) {
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  }
  const material = { source: "workflow", title: version.title, alternateTitle: version.alternateTitle,
    musicPrompt: version.style, ...(plan.songType !== "instrumental" && hasLyrics ? { lyrics: version.lyrics } : {}),
    lyricJobId: jobId, lyricVersionId: version.id,
    ...(job.pipelineVersion === 1 ? { lyricPipelineVersion: 1 as const } : {}) };
  // Validate mapped values while recording the lyric result, before a music attempt can be claimed.
  const music = workflowBrowserMusic(plan.workflow);
  if (music) mappedMusicDraft(plan, music.inputs, material, music.creationMode !== "text");
  return material;
}

const puleDraftSchema = z.strictObject(puleSongFields);
const originalStyleDraft = puleDraftSchema.extend({ style: z.string().max(1000).refine(value => !!value.trim()) });
const legacyPuleDraftSchema = puleDraftSchema.extend({
  lyrics: z.string().max(puleCustomLyricsLimit).transform(cleanPuleGeneratedText),
});
function mappedMusicDraft(plan: PlanCenterPlan, inputs: NonNullable<ReturnType<typeof workflowBrowserMusic>>["inputs"], material: Record<string, unknown>, requireLyrics = true, structuredLyrics = true) {
  const instrumental = plan.songType === "instrumental";
  const effectiveInputs = requireLyrics
    ? inputs
    : { ...inputs, style: inputs.style ?? inputs.inspiration };
  if (!workflowPuleInputsComplete(effectiveInputs, instrumental, requireLyrics))
    throw Error(plan.workflow?.pule ? "WORKFLOW_PULE_INPUTS_REQUIRED" : "WORKFLOW_MUSIC_INPUTS_REQUIRED");
  const fields = { title: material.title, alternateTitle: material.alternateTitle, style: material.musicPrompt, lyrics: material.lyrics };
  const preserveStyle = !!plan.workflow?.doubaoLyrics || material.lyricPipelineVersion === 1;
  const schema = preserveStyle ? originalStyleDraft : structuredLyrics ? puleDraftSchema : legacyPuleDraftSchema;
  const draft = schema.safeParse({
    title: fields[effectiveInputs.title!],
    ...(effectiveInputs.alternateTitle ? { alternateTitle: fields[effectiveInputs.alternateTitle] } : {}),
    // Text mode sends the selected inspiration separately from the music style.
    style: preserveStyle && !requireLyrics ? fields.style : fields[effectiveInputs.style!],
    lyrics: instrumental || !requireLyrics ? "" : fields[effectiveInputs.lyrics!],
  });
  if (!draft.success || requireLyrics && !instrumental && !draft.data.lyrics.trim())
    throw Error(plan.workflow?.pule ? "WORKFLOW_PULE_INPUT_VALUE_INVALID" : "WORKFLOW_MUSIC_INPUT_VALUE_INVALID");
  return draft.data;
}

function alignBrowserVocalStyle(style: string, gender: "male" | "female") {
  const differentVoice = gender === "male" ? /女(?=声|[高中低]音|主唱|歌手|性人声)/gu : /男(?=声|[高中低]音|主唱|歌手|性人声)/gu;
  const differentEnglishVoice = gender === "male"
    ? /\bfemale[\s_-]*(?=(?:vocals?|voice|lead|singer|soprano|mezzo|alto)\b)/giu
    : /\bmale[\s_-]*(?=(?:vocals?|voice|lead|singer|rap|rapper|tenor|baritone|bass)\b)/giu;
  return style.split(/([,，;；\n]+)/u).map(part => {
    // Keep exclusions as written. The selected lead vocal is sent separately from these tags.
    if (/^\s*(?:-|(?:no|avoid|without)\b|不使用|不要|避免|排除|禁止|禁忌|不含|无)/iu.test(part)) return part;
    return part.replace(differentVoice, gender === "male" ? "男" : "女").replace(differentEnglishVoice, "");
  }).join("");
}

export function workflowCreationDraft(run: PlanCenterRun, item: PlanCenterItem, structuredLyrics = false) {
  if (run.snapshot.material.source !== "workflow") return run.snapshot.creationDraft;
  const material = item.material;
  if (material?.source !== "workflow") throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const gender = run.snapshot.workflowSnapshot?.artist.gender ??
    (run.snapshot.workflow?.graph ? run.snapshot.artistSnapshot?.defaults.voice : undefined);
  const music = workflowBrowserMusic(run.snapshot.workflow);
  const preserveStyle = !!run.snapshot.workflow?.doubaoLyrics || material.lyricPipelineVersion === 1;
  const useOriginalLyrics = structuredLyrics || preserveStyle;
  const fields = music ? mappedMusicDraft(run.snapshot, music.inputs, material, music.creationMode !== "text", useOriginalLyrics) : {
    title: material.title, lyrics: run.snapshot.songType === "instrumental" ? "" : material.lyrics, style: material.musicPrompt,
    ...(material.alternateTitle ? { alternateTitle: material.alternateTitle } : {}),
  };
  const vocalGender = run.snapshot.songType === "vocal" && (gender === "male" || gender === "female") ? gender : undefined;
  return CreationTaskDraftSchema.parse({
    ...fields,
    ...(vocalGender ? { vocalGender } : {}),
    ...(music && vocalGender && typeof fields.style === "string" && (music.provider === "suno_cn" || !preserveStyle)
      ? { style: alignBrowserVocalStyle(fields.style, vocalGender) } : {}),
  });
}

function lyricProgress(job: LyricJob) {
  if (job.titleRepairPending) return "LYRIC_TITLE_REPAIRING";
  if (job.phase === "score") return "LYRIC_OPTIMIZING_AND_SCORING";
  if (job.phase === "title") return "LYRIC_GENERATING_TITLES";
  return "LYRIC_CREATING_DRAFT";
}

function lyricStageResult(job: LyricJob) {
  return {
    ...(job.pipelineVersion === 1 ? { lyricPipelineVersion: 1, lyricPhase: job.phase,
      ...(job.draft?.review ? { hasLyricReview: true } : {}) } : {}),
    ...(job.referenceTitles?.length || job.blueprint?.tracks.length ? { hasLyricBlueprint: true } : {}),
  };
}

const invalidLyricResults = new Set([
  "WORKFLOW_LYRICS_EVIDENCE_REQUIRED", "WORKFLOW_MUSIC_INPUT_VALUE_INVALID", "WORKFLOW_PULE_INPUT_VALUE_INVALID",
]);

export function tickPlanLyrics(s: Studio, run: PlanCenterRun, item: PlanCenterItem, next: { state: string; attemptId?: string }) {
  if (run.snapshot.workflow?.doubaoLyrics) return tickDoubaoPlanLyrics(s, run, item, next);
  const center = s.planCenterService();
  const store = new CenterStore(s.repo);
  const existing = next.attemptId ? store.get("stage", next.attemptId) : undefined;
  if (existing && (existing.runId !== run.id || existing.itemId !== item.id || existing.stage !== "lyric_write")) return;
  if (run.stopRequested && existing && !existing.externalTaskId) {
    if (existing.state === "unknown") center.reconcile({
      attemptId: existing.id, status: "not_found", evidenceId: existing.id, source: "system", actor: "plan-workflow",
    });
    else if (existing.state === "dispatching") center.record({
      attemptId: existing.id, status: "failed", reason: "WORKFLOW_LYRICS_STOPPED",
    });
    return;
  }
  if (existing?.externalTaskId) {
    if (!["dispatching", "waiting", "unknown"].includes(existing.state)) return;
    const lyricService = s.lyricWritingService();
    const job = run.stopRequested ? lyricService.stop(existing.externalTaskId) : lyricService.read(existing.externalTaskId);
    const resultFields = lyricStageResult(job);
    const stageEvidence = Object.keys(resultFields).length
      ? { result: { ...existing.result, ...resultFields } } : {};
    const evidenceChanged = stageEvidence.result !== undefined &&
      JSON.stringify(stageEvidence.result) !== JSON.stringify(existing.result);
    const record = { attemptId: existing.id, evidenceId: job.id, ...stageEvidence };
    if (job.state === "complete" && !run.stopRequested) {
      const reason = job.titleRepaired ? "LYRIC_TITLE_REPAIRED" : undefined;
      try {
        if (existing.state === "unknown") center.reconcile({ ...record, status: "succeeded", reason, source: "provider", actor: "lyric-writing" });
        else center.record({ ...record, status: "succeeded", reason });
      } catch (error) {
        if (!(error instanceof Error) || !invalidLyricResults.has(error.message)) throw error;
        if (existing.state === "unknown") center.reconcile({ ...record, status: "failed", reason: error.message,
          source: "provider", actor: "lyric-writing" });
        else center.record({ ...record, status: "failed", reason: error.message });
      }
    } else if (job.state === "unknown") {
      const reason = job.reason ?? "TEXT_OUTCOME_UNKNOWN";
      if (existing.state !== "unknown" || existing.reason !== reason || evidenceChanged)
        center.record({ attemptId: existing.id, status: "unknown", reason, ...stageEvidence });
    } else if (["blocked", "rejected", "stopped", "complete"].includes(job.state)) {
      const reason = job.reason ?? (run.stopRequested || job.state === "stopped" ? "WORKFLOW_LYRICS_STOPPED" : "LYRIC_RESULT_INVALID");
      if (existing.state === "unknown") center.reconcile({ ...record, status: "failed", reason, source: "provider", actor: "lyric-writing" });
      else center.record({ ...record, status: "failed", reason });
    } else if (existing.state === "unknown") {
      if (evidenceChanged) center.record({ attemptId: existing.id, status: "unknown", reason: existing.reason, ...stageEvidence });
    } else if (job.state === "ready" || job.state === "dispatching") {
      const reason = lyricProgress(job);
      if (evidenceChanged || existing.reason !== reason || existing.state !== "waiting")
        center.record({ attemptId: existing.id, status: "waiting", reason, ...stageEvidence });
    }
    return;
  }
  if (run.stopRequested || !["ready", "dispatching"].includes(next.state)) return;
  const workflow = run.snapshot.workflow!;
  s.repo.transaction(() => {
    const attempt = existing ?? center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
    if (!("id" in attempt) || typeof attempt.id !== "string" || !("ordinal" in attempt) ||
        typeof attempt.ordinal !== "number" || attempt.state !== "dispatching") return;
    const { id: attemptId, ordinal } = attempt;
    let setupPhase = "workflow-precheck";
    try {
      const issue = planWorkflowIssue(s.repo, run.snapshot, "run");
      if (issue) throw Error(issue);
      const { artistSnapshot, workflowSnapshot, routeSnapshot } = run.snapshot;
      setupPhase = "route-snapshot-readback";
      if (!artistSnapshot || !workflowSnapshot || !routeSnapshot?.text.profileId || !routeSnapshot.text.profileRevision)
        throw Error("LYRIC_PLAN_SNAPSHOT_INCOMPLETE");
      const text = routeSnapshot!.text;
      const previous = ordinal > 1
        ? store.stagesForRunItem(run.id, item.id).findLast(row =>
          row.stage === "lyric_write" && row.ordinal < ordinal && row.externalTaskId)
        : undefined;
      const resumePhase = previous?.result?.lyricPhase;
      const safelyResumable = canResumeLyricResponse(previous?.reason) || previous?.reason === "WORKFLOW_LYRICS_TOO_LONG" ||
        (resumePhase === "title" && previous?.reason === "TEXT_BUDGET_INSUFFICIENT");
      const retrySource = previous?.externalTaskId && previous.state === "failed" && safelyResumable
        ? { jobId: previous.externalTaskId, attemptId: previous.id } : undefined;
      s.repo.transaction(() => {
        setupPhase = "lyric-job-initialize";
        const job = s.lyricWritingService().startForPlan({
          id: randomUUID(), mode: workflow.mode,
          inspiration: workflow.inspiration || run.snapshot.theme || run.snapshot.storyContext?.storyBeat || "",
          artistId: run.snapshot.artistId, compositionKind: workflowLyricComposition(run.snapshot.songType, workflow),
          expectedSongType: run.snapshot.songType, profileId: text.profileId, profileRevision: text.profileRevision,
          maxRewrites: 0, consent: true,
        }, attemptId, retrySource, {
          ...artistSnapshot!, profile: workflowSnapshot!.artist,
          promptTemplateId: workflowSnapshot!.template?.id,
        }, workflowSnapshot!.template ?? undefined);
        setupPhase = "link-lyric-job-to-attempt";
        center.record({
          attemptId, status: "waiting", externalTaskId: job.id,
          reason: lyricProgress(job), result: lyricStageResult(job),
        });
      });
    } catch (error) {
      const failure = lyricSetupFailure(error, setupPhase);
      center.record({ attemptId, status: "failed", reason: failure.reason, result: { localSetupDiagnostic: failure.diagnostic } });
    }
  });
}
