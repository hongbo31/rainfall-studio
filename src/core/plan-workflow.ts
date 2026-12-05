import { randomUUID } from "node:crypto";
import { CreationTaskDraftSchema } from "../shared/generation-config";
import { artistProfileSchema, artistSongType, secondSingerSchema } from "../shared/local-artist";
import { bestLyricVersion, canResumeLyricResponse, lyricResultVersion, meetsLyricTarget, type LyricJob } from "../shared/lyric-writing";
import { accountSupportsTarget } from "../shared/platform-accounts";
import type { MiguCreationSnapshot, MiguTemplate } from "../shared/migu";
import { publicationWorkflowHandler, workflowNodesCatalog } from "../shared/platform-directory";
import { isLocalPublicationWorkflow, isQishuiStudioWorkflow, localPublicationPlatform, qishuiStudioUsesLyrics, workflowProvider, workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { freezeQishuiStudioPlan, qishuiStudioPlanIssue } from "./plan-qishui-studio";
import { withoutWorkflowLyrics, workflowBrowserMusic, workflowPuleInputsComplete } from "../shared/plan-workflow-fields";
import { puleCustomLyricsLimit } from "../shared/plan-pule";
import { cleanPuleGeneratedText, puleSongFields } from "../shared/pule-browser";
import { z } from "zod";
import { isPlanCenterDefinition, type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun } from "../shared/plan-center";
import type { Repository, Row } from "./database";
import { withArtistSnapshot } from "./generation-config";
import { findMiguTemplate, requireMiguAccount, requireMiguTemplate, resolveMiguCreation } from "./migu-templates";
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
    ...(workflowPublicationPlatforms(plan.workflow?.graph).includes("migu") && { coverResolution: downloadTemplate.coverResolution }),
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

function withMiguCreation(plan: PlanCenterPlan, accountName: string, miguCreation: MiguCreationSnapshot): PlanCenterPlan {
  const { miguTemplateRevision, miguPromptTemplateRevision, ...workflow } = plan.workflow!;
  const { id, revision, name } = miguCreation.prompt;
  return { ...plan, workflow, artistId: "", artistSnapshot: undefined,
    songType: miguCreation.instrumental ? "instrumental" : "vocal",
    outputs: { ...plan.outputs, lyrics: !miguCreation.instrumental, cover: true },
    workflowSnapshot: { accountName, template: { id, revision, name }, miguCreation,
      downloadTemplateName: miguCreation.templateName, downloadTemplateRevision: miguCreation.templateRevision },
  };
}

function workflowAccountMatches({ platform, downloadTarget }: NonNullable<PlanCenterPlan["workflow"]>, provider: string) {
  return !platform || (platform === "migu" && downloadTarget?.platform === "migu") || accountSupportsTarget(provider, platform);
}

export function freezePlanWorkflow(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const workflow = plan.workflow;
  if (!workflow) return plan;
  if (isQishuiStudioWorkflow(workflow.graph)) return freezeQishuiStudioPlan(repo, plan);
  if (workflow.graph?.nodes.includes("publish:migu")) {
    const issue = planWorkflowPublicationIssue(repo, plan);
    if (issue) throw Error(issue);
    if (localPublicationPlatform(workflow.graph) === "migu") return plan;
  }
  if (workflow.platform === "migu" && !isLocalPublicationWorkflow(workflow.graph)) {
    const account = requireMiguAccount(repo, workflow.accountId);
    const download = workflow.downloadTarget;
    if (download?.platform !== "migu") throw Error("MIGU_TEMPLATE_REQUIRED");
    if (download.accountId !== account.id) throw Error("WORKFLOW_PUBLICATION_ACCOUNT_MISMATCH");
    if (workflowPublicationPlatforms(workflow.graph).some(platform => platform !== "migu")) throw Error("WORKFLOW_NODE_UNAVAILABLE");
    return withMiguCreation(plan, account.name, resolveMiguCreation(repo, { ...download,
      templateRevision: workflow.miguTemplateRevision, promptTemplateRevision: workflow.miguPromptTemplateRevision,
    }));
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
  if (isQishuiStudioWorkflow(plan.workflow?.graph)) {
    try { return freezeQishuiStudioPlan(repo, plan); }
    catch { return { ...plan, workflow: { ...plan.workflow!, qishuiStudioSnapshot: undefined } }; }
  }
  if (!plan.routing || !isPlanCenterDefinition(plan)) return plan;
  const migu = plan.workflowSnapshot?.miguCreation;
  if (migu) {
    const template = findMiguTemplate(repo, migu.accountId, migu.templateId);
    const prompt = template && repo.maybe("promptTemplates", template.promptTemplateId);
    const account = repo.maybe("accounts", migu.accountId);
    if (!template || !account?.name?.trim() || typeof prompt?.content !== "string" || !prompt.content.trim()) return plan;
    if (account.name === plan.workflowSnapshot?.accountName && migu.templateRevision === template.revision &&
        migu.coverResolution === template.coverResolution &&
        migu.prompt.id === prompt.id && migu.prompt.revision === prompt.revision) return plan;
    return withMiguCreation(plan, account.name, resolveMiguCreation(repo, { accountId: migu.accountId, templateId: migu.templateId }));
  }
  if (!plan.artistId) return plan;
  const artist = repo.maybe("accountLocalArtists", plan.artistId);
  const saved = plan.artistSnapshot;
  if (!artist) return plan;
  const download = plan.workflow?.downloadTarget;
  const downloadTemplate = download?.platform === "migu" ? findMiguTemplate(repo, download.accountId, download.templateId) : undefined;
  if (download?.platform === "migu" && !downloadTemplate) return plan;
  const savedPrompt = plan.workflowSnapshot?.template;
  const downloadUnchanged = !downloadTemplate || (downloadTemplate.revision === plan.workflowSnapshot?.downloadTemplateRevision &&
    savedPrompt?.id === downloadTemplate.promptTemplateId &&
    repo.maybe("promptTemplates", downloadTemplate.promptTemplateId)?.revision === savedPrompt.revision &&
    (!workflowPublicationPlatforms(plan.workflow?.graph).includes("migu") || saved?.defaults.coverResolution === downloadTemplate.coverResolution));
  if (saved && saved.id === artist.id && saved.revision === artist.revision && downloadUnchanged) return plan;
  if (!plan.workflow) return withArtistSnapshot(plan, { ...artist, accountLocalArtist: true });
  if (!plan.workflowSnapshot || artist.accountId && artist.accountId !== plan.workflow.accountId) return plan;
  const details = workflowArtistDetails.safeParse(artist);
  return details.success ? withWorkflowArtist(repo, plan, artist, plan.workflowSnapshot.accountName, details.data, downloadTemplate) : plan;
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
  if (isQishuiStudioWorkflow(plan.workflow?.graph)) {
    const text = qishuiStudioUsesLyrics(plan.workflow?.graph);
    return { ...plan, authorization: { text, music: true, publish: false },
      text: { ...plan.text, consent: text }, music: { ...plan.music, consent: true } };
  }
  return { ...plan, authorization: { text: true, music: true, publish }, text: { ...plan.text, consent: true },
    music: { ...plan.music, consent: true, budgetCredits: plan.music.budgetCredits ?? 1,
      maxCostPerRequestCredits: plan.music.maxCostPerRequestCredits ?? 1,
      creditPolicy: { mode: 'uncapped_existing_credits', noRecharge: true, actualCostUnknown: true, consent: true } },
  };
}

export function planWorkflowIssue(repo: Repository, plan: PlanCenterPlan, source: "definition" | "run" = "definition") {
  if (!plan.workflow) return;
  if (isQishuiStudioWorkflow(plan.workflow.graph)) return qishuiStudioPlanIssue(repo, plan);
  if (isLocalPublicationWorkflow(plan.workflow.graph)) return planWorkflowPublicationIssue(repo, plan);
  if (source === "definition") {
    const issue = downloadTargetIssue(repo, plan);
    if (issue) return issue;
  }
  const account = repo.maybe("accounts", plan.workflow.accountId);
  const migu = plan.workflowSnapshot?.miguCreation;
  if (migu) {
    if (account?.provider !== "migu" || account.deleted || !account.name?.trim()) return "MIGU_ACCOUNT_REQUIRED";
    if (source === "definition") {
      const template = findMiguTemplate(repo, migu.accountId, migu.templateId);
      if (!template || template.revision !== migu.templateRevision) return "MIGU_TEMPLATE_CHANGED";
      const prompt = repo.maybe("promptTemplates", template.promptTemplateId);
      if (typeof prompt?.content !== "string" || !prompt.content.trim()) return "MIGU_PROMPT_REQUIRED";
      if (prompt.id !== migu.prompt.id || prompt.revision !== migu.prompt.revision) return "MIGU_PROMPT_CHANGED";
    }
  } else {
    if (!account || !workflowAccountMatches(plan.workflow, account.provider) || account.name !== plan.workflowSnapshot?.accountName)
      return "WORKFLOW_ACCOUNT_CHANGED";
    const artist = repo.maybe("accountLocalArtists", plan.artistId);
    const snapshot = plan.artistSnapshot;
    if (!artist || !snapshot || snapshot.id !== artist.id || (artist.accountId && artist.accountId !== account.id) ||
        (source === "definition" && artist.revision !== snapshot.revision)) return "WORKFLOW_ARTIST_CHANGED";
    const template = plan.workflowSnapshot?.template;
    if (!plan.workflow.graph && plan.workflow.mode === "musician" && !template) return "WORKFLOW_TEMPLATE_REQUIRED";
    if (template && repo.maybe("promptTemplates", template.id)?.revision !== template.revision) return "WORKFLOW_TEMPLATE_CHANGED";
  }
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
      const account = target && repo.maybe("accounts", target.accountId);
      if (account?.provider !== "migu" || account.deleted || !account.name?.trim()) return "MIGU_ACCOUNT_REQUIRED";
      if (!target?.miguTemplateId || !findMiguTemplate(repo, target.accountId, target.miguTemplateId)) return "MIGU_TEMPLATE_REQUIRED";
      if (localPublicationPlatform(plan.workflow?.graph) !== "migu") {
        const download = plan.workflow?.downloadTarget;
        if (download?.platform !== "migu" || download.accountId !== target.accountId || download.templateId !== target.miguTemplateId ||
            target.miguUploadDirectory) return "MIGU_WORKFLOW_ARCHIVE_REQUIRED";
      }
      continue;
    }
    if (!target || !accountSupportsTarget(repo.maybe("accounts", target.accountId)?.provider, target.platform))
      return "WORKFLOW_PUBLICATION_ACCOUNT_REQUIRED";
  }
}

export function verifiedPlanLyrics(repo: Repository, attemptId: string, jobId: string, plan: PlanCenterPlan) {
  const job = repo.maybe("lyricJobs", jobId) as (LyricJob & { planAttemptId?: string }) | undefined;
  const version = job && (job.resultVersionId ? lyricResultVersion(job) : bestLyricVersion(job.versions));
  const migu = plan.workflowSnapshot?.miguCreation;
  const qishui = plan.workflow?.qishuiStudioSnapshot;
  if (!job || job.planAttemptId !== attemptId || job.state !== "complete" || !version || job.songType !== plan.songType ||
      (qishui && (job.qishuiCreation?.accountId !== qishui.accountId || job.qishuiCreation.voice !== qishui.voice)) ||
      (migu && (job.miguCreation?.accountId !== migu.accountId || job.miguCreation.templateId !== migu.templateId ||
        job.miguCreation.templateRevision !== migu.templateRevision)) ||
      (job.targetScore !== undefined && (!job.resultVersionId || version.review?.revisionId !== version.id || !version.lyrics)))
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const material = { source: "workflow", title: version.title, alternateTitle: version.alternateTitle,
    musicPrompt: version.style, ...(plan.songType !== "instrumental" ? { lyrics: version.lyrics ?? "" } : {}),
    lyricJobId: jobId, lyricVersionId: version.id };
  // Validate mapped values while recording the lyric result, before a music attempt can be claimed.
  const music = workflowBrowserMusic(plan.workflow);
  if (music) mappedMusicDraft(plan, music.inputs, material, music.creationMode !== "text");
  return material;
}

const puleDraftSchema = z.strictObject(puleSongFields);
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
  const draft = (structuredLyrics ? puleDraftSchema : legacyPuleDraftSchema).safeParse({
    title: fields[effectiveInputs.title!],
    ...(effectiveInputs.alternateTitle ? { alternateTitle: fields[effectiveInputs.alternateTitle] } : {}),
    style: fields[effectiveInputs.style!],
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
    if (/^\s*(?:-|(?:no|avoid|without)\b|不使用|不要|避免|排除|禁止)/iu.test(part)) return part;
    return part.replace(differentVoice, gender === "male" ? "男" : "女").replace(differentEnglishVoice, "");
  }).join("");
}

export function workflowCreationDraft(run: PlanCenterRun, item: PlanCenterItem, structuredLyrics = false) {
  if (run.snapshot.material.source !== "workflow") return run.snapshot.creationDraft;
  const material = item.material;
  if (material?.source !== "workflow") throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const gender = run.snapshot.workflowSnapshot?.artist?.gender ??
    (run.snapshot.workflow?.graph ? run.snapshot.artistSnapshot?.defaults.voice : undefined);
  const music = workflowBrowserMusic(run.snapshot.workflow);
  const fields = music ? mappedMusicDraft(run.snapshot, music.inputs, material, music.creationMode !== "text", structuredLyrics) : {
    title: material.title, lyrics: run.snapshot.songType === "instrumental" ? "" : material.lyrics, style: material.musicPrompt,
    ...(material.alternateTitle ? { alternateTitle: material.alternateTitle } : {}),
  };
  const vocalGender = run.snapshot.songType === "vocal" && (gender === "male" || gender === "female") ? gender : undefined;
  return CreationTaskDraftSchema.parse({
    ...fields,
    ...(vocalGender ? { vocalGender } : {}),
    ...(music && vocalGender && typeof fields.style === "string" ? { style: alignBrowserVocalStyle(fields.style, vocalGender) } : {}),
  });
}

const lyricTitleRepairing = "LYRIC_TITLE_REPAIRING";
const qishuiLyricsInProgress = "QISHUI_LYRICS_IN_PROGRESS";

export function tickPlanLyrics(s: Studio, run: PlanCenterRun, item: PlanCenterItem, next: { state: string; attemptId?: string }) {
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
    const blueprintResult = job.blueprint ? { result: { ...existing.result, hasLyricBlueprint: true } } : {};
    const record = { attemptId: existing.id, evidenceId: job.id, ...blueprintResult };
    if (job.state === "complete" && !run.stopRequested) {
      const bestDraftAdopted = job.targetScore !== undefined && !meetsLyricTarget(lyricResultVersion(job)?.review, job.targetScore);
      const reason = bestDraftAdopted ? "LYRIC_BEST_DRAFT_ADOPTED" : job.titleRepaired ? "LYRIC_TITLE_REPAIRED" : undefined;
      if (existing.state === "unknown") center.reconcile({ ...record, status: "succeeded", reason, source: "provider", actor: "lyric-writing" });
      else center.record({ ...record, status: "succeeded", reason });
    } else if (job.state === "unknown") {
      if (existing.state !== "unknown") center.record({
        attemptId: existing.id, status: "unknown", reason: job.reason ?? "TEXT_OUTCOME_UNKNOWN", ...blueprintResult,
      });
    } else if (["blocked", "rejected", "stopped", "complete"].includes(job.state)) {
      const reason = job.reason ?? (run.stopRequested || job.state === "stopped" ? "WORKFLOW_LYRICS_STOPPED" : "LYRIC_SCORE_BELOW_THRESHOLD");
      if (existing.state === "unknown") center.reconcile({ ...record, status: "failed", reason, source: "provider", actor: "lyric-writing" });
      else center.record({ ...record, status: "failed", reason });
    } else if (existing.state !== "unknown" && (job.state === "ready" || job.state === "dispatching")) {
      const repairing = job.titleRepairPending && !job.stopRequested && !run.stopRequested;
      const reason = repairing ? lyricTitleRepairing :
        isQishuiStudioWorkflow(run.snapshot.workflow?.graph) ? qishuiLyricsInProgress : undefined;
      const blueprintReady = !!job.blueprint && existing.result?.hasLyricBlueprint !== true;
      if (blueprintReady || existing.reason !== reason && (reason || existing.reason === lyricTitleRepairing)) {
        center.record({ attemptId: existing.id, status: "waiting", reason, ...blueprintResult });
      }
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
      const qishui = workflow.qishuiStudioSnapshot;
      setupPhase = "route-snapshot-readback";
      if ((!qishui && (!workflowSnapshot || (!workflowSnapshot.miguCreation && !artistSnapshot))) ||
          !routeSnapshot?.text.profileId || !routeSnapshot.text.profileRevision)
        throw Error("LYRIC_PLAN_SNAPSHOT_INCOMPLETE");
      const text = routeSnapshot!.text;
      const previous = ordinal > 1
        ? store.stagesForRunItem(run.id, item.id).findLast(row =>
          row.stage === "lyric_write" && row.ordinal < ordinal && row.externalTaskId)
        : undefined;
      const previousReason = previous?.reason;
      const resumeDraft = previousReason === "LYRIC_TITLE_REPAIR_REQUIRED" ||
        previousReason === "LYRIC_SCORE_BELOW_THRESHOLD" || previousReason === "LYRIC_REVIEW_INVALID" ||
        (run.snapshot.songType === "vocal" &&
          previousReason !== "LYRIC_TITLE_DUPLICATE_EXHAUSTED" && previousReason !== "LYRIC_TITLE_RETRY_BUDGET_INSUFFICIENT" &&
          canResumeLyricResponse(previousReason));
      const retrySource = previous?.externalTaskId && previous.state === "failed" && resumeDraft
        ? { jobId: previous.externalTaskId, attemptId: previous.id } : undefined;
      s.repo.transaction(() => {
        setupPhase = "lyric-job-initialize";
        const lyricService = s.lyricWritingService();
        const input = {
          id: randomUUID(), mode: workflow.mode, inspiration: workflow.inspiration,
          expectedSongType: run.snapshot.songType, profileId: text.profileId, profileRevision: text.profileRevision,
          maxRewrites: workflow.maxRewrites, targetScore: workflow.targetScore, consent: true,
        };
        const job = qishui
          ? lyricService.startQishuiForPlan({ ...input, artistId: null }, attemptId, qishui, retrySource)
          : workflowSnapshot?.miguCreation
          ? lyricService.startMiguForPlan({ ...input, artistId: null }, attemptId, workflowSnapshot.miguCreation, retrySource)
          : lyricService.startForPlan({ ...input, artistId: run.snapshot.artistId }, attemptId, retrySource, {
            ...artistSnapshot!, profile: workflowSnapshot?.artist, promptTemplateId: workflowSnapshot?.template?.id,
          });
        setupPhase = "link-lyric-job-to-attempt";
        center.record({
          attemptId, status: "waiting", externalTaskId: job.id,
          reason: job.titleRepairPending && job.state === "ready" ? lyricTitleRepairing : qishui ? qishuiLyricsInProgress : undefined,
        });
      });
    } catch (error) {
      const failure = lyricSetupFailure(error, setupPhase);
      center.record({ attemptId, status: "failed", reason: failure.reason, result: { localSetupDiagnostic: failure.diagnostic } });
    }
  });
}
