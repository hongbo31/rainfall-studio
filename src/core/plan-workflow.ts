import { tianyinNeedsUpstream, planLyricPromptEngine } from "../shared/plan-workflow-fields";
import { resolveLyricEngine, styleEngine } from "./lyric-styles";
import { randomUUID } from "node:crypto";
import { recordPlanLyricPerformance } from "./plan-lyric-performance";
import { CreationTaskDraftSchema } from "../shared/generation-config";
import { artistProfileSchema, artistSongType, secondSingerSchema } from "../shared/local-artist";
import { bestLyricVersion, canResumeLyricResponse, lyricFormatDetail, lyricCurrentVersion, lyricResultVersion, type LyricJob } from "../shared/lyric-writing";
import { accountSupportsTarget } from "../shared/platform-accounts";
import { neteaseCoverMinEdge, neteaseTemplateSchema } from "../shared/netease-album";
import type { MiguCreationSnapshot, MiguTemplate } from "../shared/migu";
import { publicationWorkflowHandler, workflowNodesCatalog } from "../shared/platform-directory";
import { isLocalPublicationWorkflow, isQishuiStudioWorkflow, localPublicationPlatform, qishuiStudioUsesLyrics, workflowProvider, workflowPublicationPlatforms } from "../shared/plan-workflow-graph";
import { freezeQishuiStudioPlan, qishuiStudioPlanIssue } from "./plan-qishui-studio";
import { doubaoPlanIssue, doubaoPlanMaterial, tickDoubaoPlanLyrics } from "./plan-doubao-lyrics";
import { tickTianyinPlanLyrics, tianyinPlanIssue, tianyinPlanMaterial } from "./plan-tianyin-lyrics";
import { withoutWorkflowLyrics, workflowBrowserMusic, workflowLyricComposition, workflowOutputText, workflowPuleInputsComplete, workflowSourceIsLyrics } from "../shared/plan-workflow-fields";
import { tianyinPromptLimit } from "../shared/tianyin-lyrics";
import { puleCustomLyricsLimit } from "../shared/plan-pule";
import { cleanPuleGeneratedText, puleContentRejected, puleSongFields } from "../shared/pule-browser";
import { z } from "zod";
import { isPlanCenterDefinition, type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun } from "../shared/plan-center";
import type { Repository, Row } from "./database";
import { withArtistSnapshot } from "./generation-config";
import { findMiguTemplate, requireMiguAccount, requireMiguTemplate, resolveMiguCreation } from "./migu-templates";
import { publicationDirectoryPart } from "./download-filenames";
import type { Studio } from "./studio";
import { sqliteFailureKind } from "./sqlite-diagnostics";
import { CenterStore } from "./plan-center/storage";
import { qishuiGenerationRetryableRejection } from "../shared/qishui";

const workflowArtistDetails = z.object({ profile: artistProfileSchema, secondSinger: secondSingerSchema.nullish() });

// Keep format metadata separate from the strict stage and provider receipt schemas.
export const planMusicLyricsFormatKey = (attemptId: string) => "plan-center:music-lyrics-format:" + attemptId;
export const sunoSensitiveContentRejected = "SUNO_CN_CONTENT_REJECTED";

export function workflowBrowserContentRejection(workflow: PlanCenterPlan["workflow"]) {
  const provider = workflowBrowserMusic(workflow)?.provider;
  if (provider === "suno_cn") return sunoSensitiveContentRejected;
  if (provider === "yourmusic") return puleContentRejected;
}

export function planMusicUsesLyricInput(run: PlanCenterRun, item: PlanCenterItem) {
  if (run.snapshot.songType === "instrumental") return false;
  const music = workflowBrowserMusic(run.snapshot.workflow);
  if (music?.provider === "suno_cn" && music.creationMode === "text")
    return workflowSourceIsLyrics(music.inputs.style ?? music.inputs.inspiration);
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
    if (!resolveLyricEngine(repo, template)) return "MIGU_PROMPT_REQUIRED";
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
  const template = resolveLyricEngine(repo, downloadTemplate ?? artist);
  return { ...withArtistSnapshot(plan, { ...artist, defaults, profile, secondSinger, accountLocalArtist: true }),
    songType, outputs: { ...plan.outputs, lyrics: songType === "vocal", ...(downloadTemplate && { cover: true }) },
    workflowSnapshot: { accountName, artist: profile, secondSinger: secondSinger ?? undefined,
      ...(downloadTemplate && { downloadTemplateName: downloadTemplate.name, downloadTemplateRevision: downloadTemplate.revision }),
      template: template ? { id: template.id, name: template.name, revision: template.revision,
        ...(template.lyricStyleId && { lyricStyleId: template.lyricStyleId, content: template.content }) } : null },
  };
}

function withMiguCreation(plan: PlanCenterPlan, accountName: string, miguCreation: MiguCreationSnapshot): PlanCenterPlan {
  const { miguTemplateRevision, miguPromptTemplateRevision, ...workflow } = plan.workflow!;
  const { id, revision, name, lyricStyleId } = miguCreation.prompt;
  return { ...plan, workflow, artistId: "", artistSnapshot: undefined,
    songType: miguCreation.instrumental ? "instrumental" : "vocal",
    outputs: { ...plan.outputs, lyrics: !miguCreation.instrumental, cover: true },
    workflowSnapshot: { accountName, template: { id, revision, name, ...(lyricStyleId && { lyricStyleId }) }, miguCreation,
      downloadTemplateName: miguCreation.templateName, downloadTemplateRevision: miguCreation.templateRevision },
  };
}

function workflowAccountMatches({ platform, downloadTarget }: NonNullable<PlanCenterPlan["workflow"]>, provider: string) {
  return !platform || (platform === "migu" && downloadTarget?.platform === "migu") || accountSupportsTarget(provider, platform);
}

export function freezePlanWorkflow(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const workflow = plan.workflow;
  if (!workflow) return plan;
  if (workflow.platform === "netease" && !workflowPublicationPlatforms(workflow.graph).length && !isLocalPublicationWorkflow(workflow.graph))
    plan = { ...plan, outputs:{ ...plan.outputs, cover:false } };
  if (workflow.graph?.nodes.includes("publish:netease")) {
    if (workflowPublicationPlatforms(workflow.graph).length > 1) throw Error("NETEASE_ALBUM_ARCHIVE_CONFLICT");
    const target = workflow.publications?.find(row => row.platform === "netease");
    const template = target?.neteaseTemplateId && repo.maybe("accountLocalArtists", target.neteaseTemplateId);
    if (!template || template.accountId !== target?.accountId || !neteaseTemplateSchema.safeParse(template.defaults?.neteaseAlbum).success)
      throw Error("NETEASE_ALBUM_TEMPLATE_REQUIRED");
    plan = { ...plan, outputs: { ...plan.outputs, cover: false }, workflow: { ...workflow,
      publications: workflow.publications?.map(row => row === target ? { ...row, neteaseTemplateRevision:template.revision } : row) } };
    const issue = planWorkflowPublicationIssue(repo, plan);
    if (issue) throw Error(issue);
    if (isLocalPublicationWorkflow(workflow.graph)) return plan;
  }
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
  if ((!plan.routing && !plan.workflow) || !isPlanCenterDefinition(plan)) return plan;
  const migu = plan.workflowSnapshot?.miguCreation;
  if (migu) {
    const template = findMiguTemplate(repo, migu.accountId, migu.templateId);
    const prompt = template && resolveLyricEngine(repo, template);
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
  const selectedSource = downloadTemplate ?? artist;
  const prompt = plan.workflowSnapshot ? resolveLyricEngine(repo, selectedSource) : undefined;
  const promptUnchanged = savedPrompt?.id === prompt?.id && savedPrompt?.revision === prompt?.revision;
  const downloadUnchanged = !downloadTemplate || (downloadTemplate.revision === plan.workflowSnapshot?.downloadTemplateRevision &&
    savedPrompt?.id === prompt?.id &&
    (!workflowPublicationPlatforms(plan.workflow?.graph).includes("migu") || saved?.defaults.coverResolution === downloadTemplate.coverResolution));
  if (saved && saved.id === artist.id && saved.revision === artist.revision && downloadUnchanged &&
      (promptUnchanged || savedPrompt?.id === selectedSource.promptTemplateId && !prompt)) return plan;
  if (!plan.workflow) return withArtistSnapshot(plan, { ...artist, accountLocalArtist: true });
  if (!plan.workflowSnapshot || artist.accountId && artist.accountId !== plan.workflow.accountId) return plan;
  const details = workflowArtistDetails.safeParse(artist);
  return details.success ? withWorkflowArtist(repo, plan, artist, plan.workflowSnapshot.accountName, details.data, downloadTemplate) : plan;
}

export function freezeWorkflowPromptForRun(repo: Repository, plan: PlanCenterPlan): PlanCenterPlan {
  const snapshot = plan.workflowSnapshot;
  const template = snapshot?.template;
  if (!template || snapshot.miguCreation || template.lyricStyleId) return plan;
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
  return !!plan.workflow?.graph && (plan.workflow.graph.nodes.includes("publish:netease") || plan.workflow.downloadTarget?.platform === "migu" || !!plan.workflowSnapshot?.secondSinger);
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
    return { ...plan, authorization: { text, music: true, publish },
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
  const naming = plan.workflow.titleOnly;
  const engine = planLyricPromptEngine(plan);
  if (naming?.source === "style" && !engine?.lyricStyleId && !engine?.content?.trim() &&
      !(engine && repo.maybe("promptTemplates", engine.id)?.content?.trim()) &&
      !(naming.description?.trim() && naming.analysis?.trim())) return "WORKFLOW_TITLE_SOURCE_REQUIRED";
  if (naming && !plan.workflow.tianyinLyrics && workflowLyricComposition(plan.songType, plan.workflow) === "vocal")
    return "WORKFLOW_TITLE_LYRICS_REQUIRED";
  if (plan.workflow.doubaoLyrics) {
    const issue = doubaoPlanIssue(repo, plan);
    if (issue) return issue;
  }
  if (plan.workflow.tianyinLyrics) {
    const issue = tianyinPlanIssue(repo, plan);
    if (issue) return issue;
  }
  if (isQishuiStudioWorkflow(plan.workflow.graph)) return qishuiStudioPlanIssue(repo, plan) ??
    (plan.workflow.graph?.nodes.includes("publish:netease") ? planWorkflowPublicationIssue(repo, plan) : undefined);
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
      const prompt = resolveLyricEngine(repo, template);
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
    if (template && !(source === "run" && template.content !== undefined)) {
      const current = styleEngine(repo, template.lyricStyleId) ?? repo.maybe("promptTemplates", template.id);
      if (current?.id !== template.id || current?.revision !== template.revision) return "WORKFLOW_TEMPLATE_CHANGED";
    }
  }
  const graph = plan.workflow.graph;
  if (graph?.nodes.some(id => !workflowNodesCatalog.some(node => node.id === id && node.available))) return "WORKFLOW_NODE_UNAVAILABLE";
  const textProvider = workflowProvider(graph, "text"), musicProvider = workflowProvider(graph, "music");
  if (textProvider && (!plan.workflow.tianyinLyrics || tianyinNeedsUpstream(plan.workflow)) &&
      plan.routeSnapshot?.text.providerId !== textProvider) return "WORKFLOW_TEXT_PROVIDER_REQUIRED";
  if (musicProvider && plan.routeSnapshot?.music.providerId !== musicProvider) return "WORKFLOW_MUSIC_PROVIDER_REQUIRED";
  const textId = plan.routeSnapshot?.text.profileId;
  if (plan.workflow.graph && textId && !repo.maybe('settings', 'api-profile:' + textId)?.textPricing)
    return 'TEXT_PROFILE_OR_PRICE_REQUIRED';
  return planWorkflowMusicIssue(repo, plan) ?? planWorkflowPublicationIssue(repo, plan);
}

export function planWorkflowPublicationIssue(repo: Repository, plan: PlanCenterPlan) {
  const platforms = workflowPublicationPlatforms(plan.workflow?.graph);
  if (!platforms.length) return;
  if (platforms.includes("netease")) {
    if (platforms.length > 1) return "NETEASE_ALBUM_ARCHIVE_CONFLICT";
    const target = plan.workflow?.publications?.find(row => row.platform === "netease");
    const owner = target && repo.maybe("accounts", target.accountId);
    if (!owner || owner.deleted || owner.provider !== "netease" ||
        isLocalPublicationWorkflow(plan.workflow?.graph) && plan.workflow?.accountId !== target?.accountId) return "WORKFLOW_PUBLICATION_ACCOUNT_REQUIRED";
    const template = target?.neteaseTemplateId && repo.maybe("accountLocalArtists", target.neteaseTemplateId);
    if (!template || template.accountId !== target?.accountId || !neteaseTemplateSchema.safeParse(template.defaults?.neteaseAlbum).success)
      return "NETEASE_ALBUM_TEMPLATE_REQUIRED";
    if (template.defaults.coverResolution !== undefined && template.defaults.coverResolution < neteaseCoverMinEdge)
      return "NETEASE_ALBUM_COVER_RESOLUTION";
    if (target?.neteaseTemplateRevision !== template.revision) return "NETEASE_ALBUM_CHANGED";
    const studioTarget = plan.workflow?.qishuiStudio?.publication;
    if (studioTarget && (studioTarget.platform !== "netease" || studioTarget.artistId !== template.id ||
        studioTarget.accountId !== owner.id)) return "WORKFLOW_PUBLICATION_ACCOUNT_MISMATCH";
    return;
  }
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
  if (plan.workflow?.tianyinLyrics) {
    const material = tianyinPlanMaterial(repo, attemptId, jobId, plan);
    const music = workflowBrowserMusic(plan.workflow);
    if (music) mappedMusicDraft(plan, music.inputs, material, music.creationMode !== "text");
    return material;
  }
  if (plan.workflow?.doubaoLyrics) {
    const material = doubaoPlanMaterial(repo, attemptId, jobId, plan);
    const music = workflowBrowserMusic(plan.workflow);
    if (music) mappedMusicDraft(plan, music.inputs, material, music.creationMode !== "text");
    return material;
  }
  const job = repo.maybe("lyricJobs", jobId) as (LyricJob & { planAttemptId?: string; duplicateVersionIds?: string[];
    compositionKind?: ReturnType<typeof workflowLyricComposition> }) | undefined;
  const migu = plan.workflowSnapshot?.miguCreation;
  const qishui = plan.workflow?.qishuiStudioSnapshot;
  if (!job || job.planAttemptId !== attemptId || job.state !== "complete" || job.songType !== plan.songType ||
      (qishui && (job.qishuiCreation?.accountId !== qishui.accountId || job.qishuiCreation.voice !== qishui.voice)) ||
      (migu && (job.miguCreation?.accountId !== migu.accountId || job.miguCreation.templateId !== migu.templateId ||
        job.miguCreation.templateRevision !== migu.templateRevision)))
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const version = job.resultVersionId ? lyricResultVersion(job) : bestLyricVersion(job.versions);
  if (!version?.title?.trim() || !version.alternateTitle?.trim() || !version.style?.trim())
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const hasLyrics = typeof version.lyrics === "string" && !!version.lyrics.trim();
  if (job.pipelineVersion === 1) {
    const composition = job.compositionKind ?? workflowLyricComposition(plan.songType, plan.workflow);
    const review = job.draft?.review;
    const scored = review && typeof review.analysis === "string" &&
      Number.isInteger(review.score) && review.score >= 0 && review.score <= 100;
    if (!job.resultVersionId || !job.draft || job.draft.style !== version.style ||
        job.draft.lyrics !== version.lyrics || (composition !== "auto" && hasLyrics !== (composition === "vocal")) ||
        (hasLyrics && !scored))
      throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  } else {
    // Validate saved evidence from executions that finished before the pipeline changed.
    const unresolvedDuplicate = job.similarityIssue
      ? !job.similarityIssue.resolved && job.similarityIssue.confidence !== "advisory"
      : job.reason?.startsWith("LYRIC_CROSS_SONG_DUPLICATE");
    const duplicate = job.duplicateVersionIds?.includes(version.id) ??
      (unresolvedDuplicate && lyricCurrentVersion(job)?.id === version.id);
    if (duplicate) throw Error("LYRIC_CROSS_SONG_DUPLICATE");
    if (job.targetScore !== undefined && (!job.resultVersionId || version.review?.revisionId !== version.id || !hasLyrics))
      throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  }
  const material = { source: "workflow", ...version, musicPrompt: version.style,
    ...(plan.songType === "instrumental" || !hasLyrics ? { lyrics: undefined } : {}),
    lyricJobId: jobId, lyricVersionId: version.id,
    ...(job.pipelineVersion === 1 ? { lyricPipelineVersion: 1 as const } : {}) };
  // Validate mapped values while recording the lyric result, before a music attempt can be claimed.
  const music = workflowBrowserMusic(plan.workflow);
  if (music) mappedMusicDraft(plan, music.inputs, material, music.creationMode !== "text");
  return { ...material, lyrics: material.lyrics ?? null };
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
  const fields = { ...material, style: material.musicPrompt ?? material.style };
  const from = (key?: string) => workflowOutputText(fields, key);
  const preserveStyle = !!plan.workflow?.doubaoLyrics || !!plan.workflow?.tianyinLyrics || material.lyricPipelineVersion === 1;
  const schema = preserveStyle ? originalStyleDraft : structuredLyrics ? puleDraftSchema : legacyPuleDraftSchema;
  const draft = schema.safeParse({
    title: from(effectiveInputs.title),
    ...(effectiveInputs.alternateTitle ? { alternateTitle: from(effectiveInputs.alternateTitle) } : {}),
    // Text mode sends the selected inspiration separately from the music style.
    style: preserveStyle && !requireLyrics ? fields.style : from(effectiveInputs.style),
    lyrics: instrumental || !requireLyrics ? "" : from(effectiveInputs.lyrics),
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
  const gender = run.snapshot.workflowSnapshot?.artist?.gender ??
    (run.snapshot.workflow?.graph ? run.snapshot.artistSnapshot?.defaults.voice : undefined);
  const music = workflowBrowserMusic(run.snapshot.workflow);
  const preserveStyle = !!run.snapshot.workflow?.doubaoLyrics || !!run.snapshot.workflow?.tianyinLyrics || material.lyricPipelineVersion === 1;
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
  if (lyricFormatDetail(job.textIssue)) return "LYRIC_FORMAT_RETRYING";
  if (job.titleRepairPending) return "LYRIC_TITLE_REPAIRING";
  if (job.phase === "score") return "LYRIC_OPTIMIZING_AND_SCORING";
  if (job.phase === "title") return "LYRIC_GENERATING_TITLES";
  return "LYRIC_CREATING_DRAFT";
}

function lyricStageResult(job: LyricJob) {
  return {
    ...(job.pipelineVersion === 1 ? { lyricPipelineVersion: 1, lyricPhase: job.phase,
      lyricFormatIssue: lyricFormatDetail(job.textIssue),
      ...(job.draft?.review ? { hasLyricReview: true } : {}) } : {}),
    ...(job.referenceTitles?.length || job.blueprint?.tracks.length ? { hasLyricBlueprint: true } : {}),
  };
}

const invalidLyricResults = new Set([
  "LYRIC_CROSS_SONG_DUPLICATE", "WORKFLOW_LYRICS_EVIDENCE_REQUIRED",
  "WORKFLOW_MUSIC_INPUT_VALUE_INVALID", "WORKFLOW_PULE_INPUT_VALUE_INVALID",
]);

function startPlanLyricJob(s: Studio, run: PlanCenterRun, attemptId: string,
  retrySource?: { jobId: string; attemptId: string }, compositionGuidance?: string, upstream?: { style: string; lyrics: string }) {
  const workflow = run.snapshot.workflow!;
  const { artistSnapshot, workflowSnapshot, routeSnapshot } = run.snapshot;
  const qishui = workflow.qishuiStudioSnapshot;
  if ((!qishui && (!workflowSnapshot || (!workflowSnapshot.miguCreation && !artistSnapshot))) ||
      !routeSnapshot?.text.profileId || !routeSnapshot.text.profileRevision)
    throw Error("LYRIC_PLAN_SNAPSHOT_INCOMPLETE");
  const text = routeSnapshot!.text;
  const lyricService = s.lyricWritingService();
  const naming = workflow.titleOnly;
  const writer = workflow.tianyinLyrics;
  const source = writer?.promptSource;
  const engine = planLyricPromptEngine(run.snapshot);
  const fallbackStyle = engine?.lyricStyleId || engine?.name || naming?.description || "";
  const input = {
    styleFields: workflow.lyricStyleFields,
    ...(naming && { naming: {
      style: upstream?.style ?? fallbackStyle,
      context: upstream?.lyrics ?? [naming.description, naming.analysis].filter(Boolean).join("\n"),
      useEngine: naming.source === "style",
      ...(writer && source?.kind === "style" && { tianyin: { description: source.description, analysis: source.analysis,
        prompt: writer.prompt, limit: tianyinPromptLimit } }),
    } }),
    id: randomUUID(), mode: workflow.mode,
    inspiration: workflow.inspiration || run.snapshot.theme || run.snapshot.storyContext?.storyBeat || "",
    compositionKind: run.snapshot.songType !== "instrumental" && workflow.tianyinLyrics?.promptSource?.kind === "upstream" &&
      workflow.tianyinLyrics.promptSource.field === "lyrics" ? "vocal" : workflowLyricComposition(run.snapshot.songType, workflow),
    expectedSongType: run.snapshot.songType, profileId: text.profileId, profileRevision: text.profileRevision,
    maxRewrites: 0, consent: true,
  };
  recordPlanLyricPerformance(s, run, "lyric.local-start");
  return qishui
    ? lyricService.startQishuiForPlan({ ...input, artistId: null }, attemptId, qishui, retrySource, compositionGuidance)
    : workflowSnapshot?.miguCreation
    ? lyricService.startMiguForPlan({ ...input, artistId: null }, attemptId, workflowSnapshot.miguCreation, retrySource, compositionGuidance)
    : lyricService.startForPlan({ ...input, artistId: run.snapshot.artistId }, attemptId, retrySource, {
      ...artistSnapshot!, profile: workflowSnapshot?.artist, promptTemplateId: workflowSnapshot?.template?.id,
    }, workflowSnapshot?.template ?? undefined, compositionGuidance);
}

export function tickPlanLyrics(s: Studio, run: PlanCenterRun, item: PlanCenterItem, next: { state: string; attemptId?: string }) {
  const store = new CenterStore(s.repo);
  const existing = next.attemptId ? store.get("stage", next.attemptId) : undefined;
  if (existing && (existing.runId !== run.id || existing.itemId !== item.id || existing.stage !== "lyric_write")) return;
  let compositionGuidance: string | undefined;
  if (!run.stopRequested && !existing?.externalTaskId && ["ready", "dispatching"].includes(next.state) &&
      workflowBrowserMusic(run.snapshot.workflow)?.provider === "suno_cn") {
    const attempts = store.stagesForRunItem(run.id, item.id);
    const rejectedIndex = attempts.findLastIndex(row => row.stage === "music_submit");
    const rejected = attempts[rejectedIndex];
    const lyricIndex = existing ? attempts.findIndex(row => row.id === existing.id) : attempts.length;
    if (rejected?.state === "failed" && rejected.reason === sunoSensitiveContentRejected &&
        !rejected.externalTaskId && !rejected.evidenceId && lyricIndex > rejectedIndex)
      compositionGuidance = "根据苏诺的内容审核结果，保留当前引擎的曲风、本首主题和选定蓝本的主题方向，针对涉及审核的表达做符合平台内容要求的原创改写。";
  }
  if (!run.stopRequested && !existing?.externalTaskId && ["ready", "dispatching"].includes(next.state) &&
      isQishuiStudioWorkflow(run.snapshot.workflow?.graph) && qishuiStudioUsesLyrics(run.snapshot.workflow?.graph)) {
    const attempts = store.stagesForRunItem(run.id, item.id);
    const rejectedIndex = attempts.findLastIndex(row => row.stage === "music_submit");
    const rejected = attempts[rejectedIndex];
    const lyricIndex = existing ? attempts.findIndex(row => row.id === existing.id) : attempts.length;
    if (rejected?.state === "failed" && rejected.reason === qishuiGenerationRetryableRejection && lyricIndex > rejectedIndex)
      compositionGuidance = "汽水音乐刚刚拒绝了上一版歌曲描述。请重新构思本首歌词与风格描述，保留提示词引擎、主题和借鉴蓝本方向，但彻底重写表达；避免引用或复现参考歌曲原句，使用清晰、简洁且适合汽水生成的原创内容。";
  }
  if (run.snapshot.workflow?.tianyinLyrics) return tickTianyinPlanLyrics(s, run, item, next,
    (attemptId, upstream) => startPlanLyricJob(s, run, attemptId, undefined, compositionGuidance, upstream));
  if (run.snapshot.workflow?.doubaoLyrics) return tickDoubaoPlanLyrics(s, run, item, next, compositionGuidance);
  const center = s.planCenterService();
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
      if (existing.state !== "unknown" || existing.reason !== (job.reason ?? "TEXT_OUTCOME_UNKNOWN") || evidenceChanged) center.record({
        attemptId: existing.id, status: "unknown", reason: job.reason ?? "TEXT_OUTCOME_UNKNOWN", ...stageEvidence,
      });
    } else if (["blocked", "rejected", "stopped", "complete"].includes(job.state)) {
      const reason = job.reason ?? (run.stopRequested || job.state === "stopped" ? "WORKFLOW_LYRICS_STOPPED" : "LYRIC_RESULT_INVALID");
      if (existing.state === "unknown") center.reconcile({ ...record, status: "failed", reason, source: "provider", actor: "lyric-writing" });
      else center.record({ ...record, status: "failed", reason });
    } else if (existing.state === "unknown") {
      if (evidenceChanged) center.record({ attemptId: existing.id, status: "unknown", reason: existing.reason, ...stageEvidence });
    } else if (job.state === "ready" || job.state === "dispatching") {
      const reason = lyricProgress(job);
      if (evidenceChanged || existing.reason !== reason || existing.state !== "waiting") {
        center.record({ attemptId: existing.id, status: "waiting", reason, ...stageEvidence });
      }
    }
    return;
  }
  if (run.stopRequested || !["ready", "dispatching"].includes(next.state)) return;
  const linkedJobId = s.repo.transaction(() => {
    const attempt = existing ?? center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
    if (!("id" in attempt) || typeof attempt.id !== "string" || !("ordinal" in attempt) ||
        typeof attempt.ordinal !== "number" || attempt.state !== "dispatching") return;
    const { id: attemptId, ordinal } = attempt;
    let setupPhase = "workflow-precheck";
    try {
      const issue = planWorkflowIssue(s.repo, run.snapshot, "run");
      if (issue) throw Error(issue);
      const previous = ordinal > 1
        ? store.stagesForRunItem(run.id, item.id).findLast(row =>
          row.stage === "lyric_write" && row.ordinal < ordinal && row.externalTaskId)
        : undefined;
      const resumePhase = previous?.result?.lyricPhase;
      const safelyResumable = canResumeLyricResponse(previous?.reason) || previous?.reason === "WORKFLOW_LYRICS_TOO_LONG" ||
        (resumePhase === "title" && previous?.reason === "TEXT_BUDGET_INSUFFICIENT");
      const retrySource = previous?.externalTaskId && previous.state === "failed" && safelyResumable
        ? { jobId: previous.externalTaskId, attemptId: previous.id } : undefined;
      return s.repo.transaction(() => {
        setupPhase = "lyric-job-initialize";
        const job = startPlanLyricJob(s, run, attemptId, retrySource, compositionGuidance);
        setupPhase = "link-lyric-job-to-attempt";
        center.record({
          attemptId, status: "waiting", externalTaskId: job.id,
          reason: lyricProgress(job), result: lyricStageResult(job),
        });
        return job.id;
      });
    } catch (error) {
      const failure = lyricSetupFailure(error, setupPhase);
      center.record({ attemptId, status: "failed", reason: failure.reason, result: { localSetupDiagnostic: failure.diagnostic } });
    }
  });
  if (linkedJobId) recordPlanLyricPerformance(s, run, "lyric.job-linked", linkedJobId);
}
