import { randomUUID } from "node:crypto";
import { z } from "zod";
import { apiProfileSchema, type TextPricing } from "../shared/api-profiles";
import { artistSongType, type SongType } from "../shared/local-artist";
import type { MiguCreationSnapshot } from "../shared/migu";
import { StyleReferenceFieldsSchema, type QishuiStudioPlanSnapshot, type WorkflowPromptSnapshot } from "../shared/plan-center";
import { puleCustomLyricsLimit } from "../shared/plan-pule";
import { accountSupportsTarget } from "../shared/platform-accounts";
import { publicationPlatforms } from "../shared/platform-config";
import { qishuiStudioSchemas } from "../shared/qishui";
import {
  bestLyricVersion, canResumeLyricResponse, comparableLyricTitle, limitLyricStyle,
  isLyricFormatIssue, lyricFormatIssues, lyricFormatRequestLimit, lyricPhaseRequestLimit, lyricResultVersion, lyricStyleLimit,
  lyricTitleRegenerationLimit, LyricInspirationStartSchema, LyricMiguStartSchema,
  LyricQishuiStartSchema, LyricRetryTitleSchema, LyricStartFieldsSchema, LyricStartSchema,
  type LyricJob, type LyricJobHistoryCursor, type LyricJobSummary, type LyricJobSummaryPage,
  type LyricFormatIssue, type LyricProviderRequestLog, type LyricTextIssue, type LyricVersion,
} from "../shared/lyric-writing";
import {
  ProviderTextRecordSchema, ProviderTextRequestSchema, providerTextCost,
  type ProviderTextRequest, type ProviderTextResult,
} from "../shared/provider-text";
import { hash, type Repository, type Row } from "./database";
import { recentEngineTitles } from "./doubao-lyrics-history";
import { readGenerationConfig } from "./generation-config";
import { requestedLyricReferenceCount } from "./lyric-blueprints";
import {
  lyricGenerationMessages, lyricNamingMessages, lyricPipelineLyricsLimit, lyricReviewMessages,
  inspectLyricGeneration, readLyricNames, readLyricReview, lyricTitleQualityIssue,
  type LyricNamePair, type LyricCompositionMode, type LyricDraftFields,
} from "./lyric-pipeline";
import { LyricReferenceHistory } from "./lyric-reference-history";
import { retainUniqueLyricTitles } from "./lyric-title-repair";
import { drawStyleContext, drawStylePrompt, resolveLyricEngine } from "./lyric-styles";
import { resolveMiguCreation } from "./migu-templates";
import { CenterStore } from "./plan-center/storage";
import { qishuiStudioSettings } from "./qishui-studio";

type Phase = keyof typeof lyricPhaseRequestLimit;
type JobTable = "lyricJobs" | "inspirationJobs";
type RetrySource = { jobId: string; attemptId: string };
type Job = LyricJob & {
  inputHash: string;
  providerId: ProviderTextRequest["providerId"];
  price: TextPricing;
  promptEngineId?: string;
  styleReferenceId?: string;
  namingOnly?: true;
  template?: string | null;
  promptTemplateId?: string | null;
  promptTemplateRevision?: number | null;
  musician?: Record<string, unknown> | null;
  artistId?: string | null;
  publicationPlatform?: string;
  planAttemptId?: string;
  compositionGuidance?: string;
  readyAt?: string;
  titleRecordedAt?: string;
  claimedOutputTokens?: number;
  referenceCount?: 0 | 1 | 2;
  compositionKind?: LyricCompositionMode;
  draftId?: string;
  attempts?: Partial<Record<Phase, number>>;
  titleRegenerations?: number;
  manualTitleRepair?: true;
  automaticBudget?: true;
  feedback?: string;
  retainedDraftFields?: LyricDraftFields;
  retainedTitles?: Partial<LyricNamePair>;
  rejectedTitles?: string[];
  rejectedReferenceTitles?: string[];
  referenceIssue?: { kind: "recent" | "same_response"; titles: string[] };
};

const PlanStart = LyricStartFieldsSchema.extend({
  styleFields: StyleReferenceFieldsSchema.optional(),
  naming: z.strictObject({
    style: z.string(), context: z.string(), useEngine: z.boolean(),
    tianyin: z.strictObject({ description: z.boolean(), analysis: z.boolean(), prompt: z.string(), limit: z.number() }).optional(),
  }).optional(),
  compositionKind: z.enum(["vocal", "instrumental", "inspiration", "auto"]).optional(),
});
type StartInput = z.output<typeof PlanStart> | z.output<typeof LyricInspirationStartSchema>
  | z.output<typeof LyricMiguStartSchema> | z.output<typeof LyricQishuiStartSchema>;
type PlanSource = {
  attemptId: string;
  retrySource?: RetrySource;
  artist?: Row;
  prompt?: WorkflowPromptSnapshot;
  compositionGuidance?: string;
  migu?: MiguCreationSnapshot;
  qishui?: QishuiStudioPlanSnapshot;
};

const onlyTitleRetry = "LYRIC_TITLE_DUPLICATE_EXHAUSTED";
const replacedPipeline = "LYRIC_PIPELINE_RESTART_REQUIRED";
const budgetCeiling = 1_000_000_000_000;
const outputTokens: Record<Phase, number> = { generate: 8192, score: 8192, title: 1024 };
const finishReasons = new Set(["stop", "length", "content_filter", "tool_calls", "aborted", "insufficient_system_resource"]);
const historicStates = ["lyricJobs", "inspirationJobs"] as const;

function compositionPhase(job: Job): Phase {
  if (job.pipelineVersion !== 1 || job.phase === "rewrite" || job.phase === "prompt") throw Error(replacedPipeline);
  return job.phase;
}

function phaseRequestLimit(job: Job, phase: Phase) {
  if (job.textIssue?.phase === phase && isLyricFormatIssue(job.textIssue.reason)) return lyricFormatRequestLimit;
  return phase === "generate" && job.titleRegenerations ? 1 : lyricPhaseRequestLimit[phase];
}

function responseProblem(result: ProviderTextResult) {
  if (result.httpStatus === 200) {
    if (result.finishReason === "length") return "TEXT_OUTPUT_TRUNCATED";
    if (result.finishReason === "aborted" || result.finishReason === "insufficient_system_resource") return "TEXT_OUTPUT_INTERRUPTED";
    if (result.finishReason === "content_filter") return "TEXT_CONTENT_FILTERED";
    if (!result.providerRequestId) return "TEXT_RESPONSE_RECEIPT_MISSING";
    if (!result.content?.trim()) return "TEXT_CONTENT_INVALID";
  } else if (result.httpStatus !== null) return "TEXT_HTTP_RESPONSE_INVALID";
  return result.reason ?? "LYRIC_RESULT_INVALID";
}

function issueFor(job: Job, result: ProviderTextResult, reason: string): LyricTextIssue {
  return {
    phase: job.phase, reason, httpStatus: result.httpStatus,
    ...(result.status === "unknown" ? { operationId: result.operationId } : {}),
    ...(result.transport ? { transport: result.transport } : {}),
    finishReason: result.finishReason && !finishReasons.has(result.finishReason) ? "other" : result.finishReason,
    hasReceipt: !!result.providerRequestId,
    completionTokens: result.usage?.completionTokens ?? null,
    maxOutputTokens: job.claimedOutputTokens,
  };
}

function artistContext(artist: Row, songType: SongType) {
  const { singer, gender, voicePersona } = artist.profile ?? {};
  const { genre, language, mood, lyricTone, instruments, voice, bpmMin, bpmMax, duration, seriesStory } = artist.defaults ?? {};
  const music = { genre, language, mood, instruments, bpmMin, bpmMax, duration, seriesStory };
  return songType === "instrumental" ? music : { ...music, singer: singer || artist.name, gender, voicePersona, lyricTone, voice };
}

function titleRetryable(job: Job) {
  return job.pipelineVersion === 1 && job.phase === "title" && job.state === "blocked" && !!job.draft &&
    job.reservedMicros === 0 && !job.stopRequested &&
    (job.reason === onlyTitleRetry || canResumeLyricResponse(job.reason) || job.reason === "TEXT_BUDGET_INSUFFICIENT");
}

function titleText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

export class LyricWritingService {
  private readonly references: LyricReferenceHistory;

  constructor(readonly repo: Repository, private readonly now: () => Date = () => new Date(),
    private readonly onReady?: (jobId: string, table: JobTable) => void) {
    this.references = new LyricReferenceHistory(repo);
    this.repo.transaction(() => {
      for (const stored of this.repo.lyricWritingJobsByState("dispatching") as Job[]) {
        const requestLogs = this.updateLog(stored, stored.operationId, { status: "unknown", reason: "TEXT_PROCESS_INTERRUPTED" });
        this.save({ ...stored, requestLogs, state: "unknown", reason: "TEXT_PROCESS_INTERRUPTED" });
      }
      for (const stored of this.repo.lyricWritingJobsByState("ready") as Job[]) {
        if (stored.pipelineVersion !== 1) this.save({ ...stored, state: "blocked", reason: replacedPipeline });
      }
    });
  }

  private find(id: string) {
    return (this.repo.maybe("lyricJobs", id) ?? this.repo.maybe("inspirationJobs", id)) as Job | undefined;
  }

  private get(id: string): Job {
    const job = this.find(id);
    if (!job) throw Error("NOT_FOUND");
    return job;
  }

  private save(job: Job): Job {
    const dispatchable = job.pipelineVersion === 1 && job.state === "ready" && !job.stopRequested;
    const table = job.pipelineVersion !== 1 && job.kind === "inspiration" && this.repo.maybe("inspirationJobs", job.id)
      ? "inspirationJobs" : "lyricJobs";
    const next = dispatchable ? { ...job, readyAt: this.now().toISOString() } : job;
    this.repo.save(table, next);
    if (dispatchable) {
      try { this.onReady?.(next.id, table); } catch { /* Polling also finds persisted ready rows. */ }
    }
    return next;
  }

  private view(job: Job): LyricJob {
    const {
      id, kind, pipelineVersion, referenceTitles, referenceIssue, draft, inspirationResult, profileId, profileRevision, profileLabel,
      modelId, currency, musicianName, templateName, similarityIssue, noveltyAttempts, blueprint, miguCreation,
      qishuiCreation, inspiration, songType, versions, currentVersionId, targetScore, resultVersionId, phase,
      titleRepaired, state, reason, reviewIssue, textIssue, requestLogs, operationId, stopRequested, maxRewrites,
      rewrites, budgetMicros, spentMicros, reservedMicros, suggestedPrompt, createdAt,
    } = job;
    return {
      id, kind, pipelineVersion, ...(referenceTitles?.length ? { referenceTitles } : {}), ...(referenceIssue ? { referenceIssue } : {}), draft, inspirationResult,
      profileId, profileRevision, profileLabel, modelId, currency, musicianName, templateName,
      similarityIssue, noveltyAttempts, blueprint, miguCreation, qishuiCreation, inspiration, songType,
      versions: versions.map(version => ({ ...version, style: limitLyricStyle(version.style) })),
      currentVersionId, targetScore, resultVersionId, phase, titleRepaired, state, reason, reviewIssue, textIssue,
      requestLogs, operationId, stopRequested, maxRewrites, rewrites, budgetMicros, spentMicros, reservedMicros,
      suggestedPrompt, createdAt, ...(job.planAttemptId ? { planManaged: true } : {}),
      ...(titleRetryable(job) ? { titleRepairPending: true } : {}),
    };
  }

  read(id: string) {
    return this.view(this.get(id));
  }

  private summary(job: Job): LyricJobSummary {
    const { id, kind, state, phase, inspiration, musicianName, createdAt, songType } = job;
    const title = job.inspirationResult?.title ?? (job.pipelineVersion === 1
      ? lyricResultVersion(job)?.title : bestLyricVersion(job.versions)?.title) ?? null;
    return { id, ...(kind ? { kind } : {}), state, phase, inspiration: inspiration.slice(0, 100), musicianName, createdAt, songType, title };
  }

  list(options?: { limit?: number; cursor?: LyricJobHistoryCursor | null }): LyricJobSummary[] | LyricJobSummaryPage {
    if (options !== undefined) {
      const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(100, Math.floor(options.limit!))) : 50;
      const cursor = options.cursor ?? null;
      if (cursor && (typeof cursor.createdAt !== "string" || !historicStates.includes(cursor.table) ||
          !Number.isSafeInteger(cursor.rowId) || cursor.rowId < 1)) throw Error("LYRIC_HISTORY_CURSOR_INVALID");
      const page = this.repo.lyricWritingJobsPage(limit, cursor);
      return { items: page.rows.map(row => this.summary(row.job as Job)), hasMore: page.hasMore, nextCursor: page.nextCursor };
    }
    const rows = historicStates.flatMap(table => this.repo.all(table)) as Job[];
    return rows.reverse().sort((first, second) => second.createdAt.localeCompare(first.createdAt)).map(job => this.summary(job));
  }

  ready() {
    return (this.repo.lyricWritingJobsByState("ready") as Job[])
      .filter(job => job.pipelineVersion === 1 && !job.stopRequested)
      .map(({ id, profileId, profileRevision, state, stopRequested, readyAt }) =>
        ({ id, profileId, profileRevision, state, stopRequested, ...(typeof readyAt === "string" ? { readyAt } : {}) }));
  }

  private profile(id: string, revision: number) {
    const row = this.repo.maybe("settings", "api-profile:" + id);
    if (row?.revision !== revision) throw Error("TEXT_PROFILE_REVISION_CHANGED");
    const profile = apiProfileSchema.parse({ ...row, id });
    const { providerId, modelId, textPricing, label } = profile;
    if (profile.kind !== "text" || (providerId !== "deepseek" && providerId !== "doubao") || !modelId || !textPricing)
      throw Error("TEXT_PROFILE_OR_PRICE_REQUIRED");
    return { providerId, modelId, price: textPricing, label };
  }

  start(raw: unknown) {
    return this.startJob(LyricStartSchema.parse(raw));
  }

  startInspiration(raw: unknown) {
    return this.startJob(LyricInspirationStartSchema.parse(raw));
  }

  startMigu(raw: unknown) {
    return this.startJob(LyricMiguStartSchema.parse(raw));
  }

  startQishui(raw: unknown) {
    return this.startJob(LyricQishuiStartSchema.parse(raw));
  }

  startForPlan(raw: unknown, attemptId: string, retrySource?: RetrySource, artist?: Row, prompt?: WorkflowPromptSnapshot,
    compositionGuidance?: string) {
    const input = PlanStart.parse(raw);
    if (!input.artistId || (artist && artist.id !== input.artistId)) throw Error("PLAN_WORKFLOW_INVALID");
    return this.startJob(input, { attemptId, retrySource, artist, prompt, compositionGuidance });
  }

  startMiguForPlan(raw: unknown, attemptId: string, migu: MiguCreationSnapshot, retrySource?: RetrySource, compositionGuidance?: string) {
    const input = PlanStart.parse(raw);
    if (input.artistId !== null) throw Error("PLAN_WORKFLOW_INVALID");
    return this.startJob(input, { attemptId, retrySource, migu, compositionGuidance });
  }

  startQishuiForPlan(raw: unknown, attemptId: string, qishui: QishuiStudioPlanSnapshot, retrySource?: RetrySource,
    compositionGuidance?: string) {
    const input = PlanStart.parse(raw);
    if (input.artistId !== null || !qishui.prompt) throw Error("QISHUI_PROMPT_REQUIRED");
    return this.startJob(input, { attemptId, retrySource, qishui, compositionGuidance });
  }

  private startJob(input: StartInput, plan?: PlanSource): LyricJob {
    return this.repo.transaction(() => {
      const inputHash = hash(plan ? { input, plan } : input);
      const existing = this.find(input.id);
      if (existing) {
        if (existing.inputHash !== inputHash) throw Error("LYRIC_REQUEST_CONFLICT");
        return this.view(existing);
      }
      if (input.followDefault && readGenerationConfig(this.repo).roles.text !== input.profileId)
        throw Error("LYRIC_DEFAULT_PROFILE_CHANGED");
      const profile = this.profile(input.profileId, input.profileRevision);
      const migu = "templateRevision" in input ? resolveMiguCreation(this.repo, input) : plan?.migu;
      let qishui = plan?.qishui;
      if ("qishuiSettings" in input) {
        const settings = qishuiStudioSettings(this.repo, input.qishuiSettings.accountId);
        if (!settings || hash(settings) !== hash(input.qishuiSettings)) throw Error("QISHUI_STUDIO_SETTINGS_CHANGED");
        const row = resolveLyricEngine(this.repo, settings);
        if (!row || typeof row.content !== "string" || !row.content.trim()) throw Error("QISHUI_PROMPT_REQUIRED");
        if (row.revision !== input.promptTemplateRevision) throw Error("WORKFLOW_TEMPLATE_CHANGED");
        qishui = { ...settings, prompt: { id: row.id, name: row.name, content: row.content, revision: row.revision, lyricStyleId: row.lyricStyleId } };
      }

      const artistId = "artistId" in input ? input.artistId : null;
      const artist = plan?.artist ?? (artistId ? this.repo.get("accountLocalArtists", artistId) : null);
      const songType = qishui?.songType ?? (migu ? migu.instrumental ? "instrumental" : "vocal" : artistSongType(artist?.defaults));
      if ("platform" in input) {
        const account = this.repo.get("accounts", input.accountId);
        if (!accountSupportsTarget(account.provider, input.platform)) throw Error("ACCOUNT_PROVIDER_MISMATCH");
        if (!artist || artist.accountId !== input.accountId) throw Error("ARTIST_ACCOUNT_MISMATCH");
        if (artist.revision !== input.artistRevision) throw Error("LYRIC_ARTIST_CHANGED");
      } else if ("expectedSongType" in input && input.expectedSongType && input.expectedSongType !== songType) {
        throw Error("LYRIC_MUSICIAN_SONG_TYPE_CHANGED");
      }

      const explicitTemplateId = !plan && "artistId" in input && "templateId" in input ? input.templateId : undefined;
      const templateId = explicitTemplateId === undefined ? artist?.promptTemplateId : explicitTemplateId;
      const frozenPrompt = plan?.prompt;
      let templateRow: Row | null | undefined = qishui?.prompt ?? migu?.prompt;
      if (!templateRow && explicitTemplateId === undefined && !plan && artist?.lyricStyleId)
        templateRow = resolveLyricEngine(this.repo, artist);
      if (!templateRow && templateId) {
        templateRow = frozenPrompt && frozenPrompt.id === templateId && frozenPrompt.content !== undefined
          ? frozenPrompt : this.repo.get("promptTemplates", templateId);
      }
      const category = templateRow?.lyricStyleId;
      const naming = plan && "naming" in input ? input.naming : undefined;
      const fields = plan && "styleFields" in input ? input.styleFields : undefined;
      const selection = { description: !fields || fields.includes("description"), analysis: !fields || fields.includes("analysis") };
      const prior = (category || naming) && plan?.retrySource ? this.find(plan.retrySource.jobId) : undefined;
      const namingPair = naming?.useEngine && category ? drawStyleContext(this.repo, category, {
        writer: naming.tianyin, referenceId: prior?.styleReferenceId, ...selection,
      }) : undefined;
      const pair = !naming && category ? prior?.styleReferenceId && prior.promptTemplateId === templateRow?.id && prior.template
        ? { referenceId: prior.styleReferenceId, content: prior.template }
        : drawStylePrompt(this.repo, category, songType === "instrumental", undefined, selection) : undefined;
      const engineText = typeof templateRow?.content === "string" ? templateRow.content : null;
      const titleContext = naming?.useEngine && engineText?.trim() ? engineText : naming?.context ?? null;
      const template = naming ? prior?.template ?? namingPair?.content ?? titleContext : pair?.content ?? engineText;
      const promptTemplateId = typeof templateRow?.id === "string" ? templateRow.id : null;
      const manualInspiration = "platform" in input || ("mode" in input && input.mode === "inspiration");
      const compositionKind: LyricCompositionMode = naming ? "inspiration" : plan && "compositionKind" in input && input.compositionKind
        ? pair && input.compositionKind === "auto" ? songType : input.compositionKind
        : !plan && manualInspiration ? "inspiration" : songType;
      const miguCreation = migu && { accountId: migu.accountId, templateId: migu.templateId, templateName: migu.templateName,
        templateRevision: migu.templateRevision, language: migu.language, genres: migu.genres, instrumental: migu.instrumental };
      const qishuiCreation = qishui && { accountId: qishui.accountId, songType: qishui.songType, voice: qishui.voice };
      const musician = artist ? artistContext(artist, songType) :
        qishui ? { voice: songType === "instrumental" ? "instrumental" : qishui.voice, platform: "汽水音乐" } : null;
      const job: Job = {
        id: input.id, inputHash, pipelineVersion: 1, planAttemptId: plan?.attemptId, artistId,
        compositionKind, ...(compositionKind === "inspiration" ? { kind: "inspiration" } : {}),
        songType, miguCreation, qishuiCreation, musician, musicianName: artist?.profile?.singer ?? artist?.name ?? null,
        inspiration: "inspiration" in input ? input.inspiration : "",
        compositionGuidance: plan?.compositionGuidance,
        publicationPlatform: "platform" in input ? publicationPlatforms.find(platform => platform.id === input.platform)?.label : undefined,
        profileId: input.profileId, profileRevision: input.profileRevision, profileLabel: profile.label,
        modelId: profile.modelId, providerId: profile.providerId, price: profile.price, currency: profile.price.currency,
        template, templateName: templateRow?.name ?? null, promptTemplateId, promptTemplateRevision: templateRow?.revision ?? null,
        promptEngineId: promptTemplateId ? "template:" + promptTemplateId : "builtin:lyric-writing",
        ...(pair && { styleReferenceId: pair.referenceId }),
        referenceCount: pair || naming ? 0 : requestedLyricReferenceCount(this.repo, promptTemplateId, template),
        budgetMicros: input.budgetMicros ?? 0, ...(input.budgetMicros === undefined ? { automaticBudget: true } : {}),
        maxRewrites: 0, rewrites: 0, versions: [], suggestedPrompt: null,
        state: "ready", phase: "generate", reason: null, stopRequested: false,
        spentMicros: 0, reservedMicros: 0, operationId: null, createdAt: this.now().toISOString(),
      };
      if (naming) {
        const style = limitLyricStyle(namingPair?.style || naming.style);
        if (!style || !template?.trim()) throw Error("WORKFLOW_TITLE_SOURCE_REQUIRED");
        Object.assign(job, { namingOnly: true, phase: "title", draftId: randomUUID(), draft: { style },
          styleReferenceId: namingPair?.referenceId });
      }
      if (plan?.retrySource) Object.assign(job, this.retryDraft(job, plan.retrySource));
      if (job.automaticBudget) job.budgetMicros = this.estimateBudget(job);
      return this.view(this.save(job));
    });
  }

  private retryDraft(job: Job, source: RetrySource): Partial<Job> {
    const prior = this.find(source.jobId);
    const plans = new CenterStore(this.repo);
    const previousStage = plans.get("stage", source.attemptId);
    const nextStage = job.planAttemptId ? plans.get("stage", job.planAttemptId) : undefined;
    if (!prior || prior.planAttemptId !== source.attemptId || !previousStage || !nextStage ||
        previousStage.id === nextStage.id || previousStage.stage !== "lyric_write" || nextStage.stage !== "lyric_write" ||
        previousStage.externalTaskId !== prior.id || previousStage.runId !== nextStage.runId ||
        previousStage.itemId !== nextStage.itemId || previousStage.ordinal >= nextStage.ordinal ||
        prior.stopRequested || prior.reservedMicros !== 0 || !["blocked", "rejected"].includes(prior.state))
      throw Error("LYRIC_RETRY_DRAFT_UNAVAILABLE");
    // An explicit retry can start the new pipeline for an old terminal record.
    if (prior.pipelineVersion !== 1) return {};
    const upgradedQishuiMode = !!job.qishuiCreation && prior.compositionKind !== job.compositionKind &&
      (prior.compositionKind === "auto" || job.compositionKind === "auto");
    if (prior.namingOnly !== job.namingOnly || prior.profileId !== job.profileId || prior.profileRevision !== job.profileRevision ||
        prior.promptEngineId !== job.promptEngineId || prior.template !== job.template ||
        (prior.compositionKind !== job.compositionKind && !upgradedQishuiMode) ||
        prior.artistId !== job.artistId || prior.inspiration !== job.inspiration ||
        (job.compositionGuidance !== undefined && prior.compositionGuidance !== job.compositionGuidance) ||
        hash(prior.miguCreation ?? null) !== hash(job.miguCreation ?? null) ||
        hash(prior.qishuiCreation ?? null) !== hash(job.qishuiCreation ?? null))
      throw Error("LYRIC_RETRY_DRAFT_UNAVAILABLE");
    if (upgradedQishuiMode) return {};
    return {
      phase: compositionPhase(prior), draft: prior.draft, draftId: prior.draftId, referenceTitles: prior.referenceTitles,
      compositionGuidance: prior.compositionGuidance,
      retainedTitles: prior.retainedTitles, rejectedTitles: prior.rejectedTitles, retainedDraftFields: prior.retainedDraftFields,
      feedback: prior.feedback,
      titleRegenerations: prior.titleRegenerations,
      manualTitleRepair: prior.phase === "title" ? true : undefined,
    };
  }

  private lyricLimit(job: Job) {
    if (!job.planAttemptId) return lyricPipelineLyricsLimit;
    return job.qishuiCreation ? qishuiStudioSchemas["qishui.studio.start"].shape.lyrics.maxLength ?? 2_000 : puleCustomLyricsLimit;
  }

  private exceedsLyricLimit(job: Job, lyrics: string | undefined) {
    if (!lyrics) return false;
    if (job.planAttemptId && job.qishuiCreation)
      return !qishuiStudioSchemas["qishui.studio.start"].shape.lyrics.safeParse(lyrics).success;
    return Array.from(lyrics).length > this.lyricLimit(job);
  }

  private estimateBudget(job: Job) {
    // Reserve each bounded phase from (possibly longer) current data and future responses.
    const source = this.generationContext(job);
    const bound = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
    const referenceBytes = job.referenceCount === 0 ? 0 : 500 * (180 * 6 + 3);
    const reviewedReferenceBytes = job.referenceCount === 0 ? 0 : (job.referenceCount ?? 20) * (180 * 6 + 3) + lyricStyleLimit * 6;
    const engineBytes = bound(job.template) + bound(job.compositionGuidance ?? "");
    const canReturnLyrics = job.compositionKind === "vocal" || job.compositionKind === "auto";
    const lyricBytes = canReturnLyrics ? this.lyricLimit(job) * 6 : 0;
    const bounds: Record<Phase, number> = {
      generate: engineBytes + bound(source) + referenceBytes + lyricBytes + 8192,
      score: lyricBytes + engineBytes + bound(job.inspiration) + reviewedReferenceBytes + 12_000,
      title: (job.namingOnly ? engineBytes : lyricBytes) + 500 * (2 * 40 * 6 + 6) + 40_000,
    };
    const phases: Phase[] = job.namingOnly ? ["title"] : canReturnLyrics ? ["generate", "score", "title"] : ["generate", "title"];
    const estimate = phases.reduce((total, phase) => {
      const initialRequests = lyricFormatRequestLimit;
      const retryRequests = job.namingOnly ? 0 : lyricTitleRegenerationLimit * initialRequests;
      const price = providerTextCost(job.price, {
        promptTokens: bounds[phase], completionTokens: outputTokens[phase] * (phase === "title" ? 1 : 2),
      });
      return total + (initialRequests + retryRequests) * price;
    }, 0);
    return Math.min(budgetCeiling, Math.max(1, estimate));
  }

  private generationContext(job: Job) {
    return {
      theme: job.inspiration || undefined,
      musician: job.musician,
      ...(job.publicationPlatform ? { platform: job.publicationPlatform } : {}),
      ...(job.miguCreation ? { miguTemplate: { language: job.miguCreation.language, genres: job.miguCreation.genres,
        instrumental: job.miguCreation.instrumental } } : {}),
      ...(job.qishuiCreation ? { qishuiCreation: { voice: job.qishuiCreation.voice, songType: job.qishuiCreation.songType } } : {}),
    };
  }

  private titleHistory(job: Job): string[] {
    const history = recentEngineTitles(this.repo, job.promptEngineId!, job.promptTemplateId ?? null, job.template ?? null, job.id);
    const artistTitles = job.artistId ? (this.repo.db.prepare(
      "SELECT json_extract(data,'$.title') AS title FROM works WHERE artistId=? AND json_type(data,'$.title')='text' " +
      "ORDER BY json_extract(data,'$.createdAt') DESC, rowid DESC LIMIT 50"
    ).all(job.artistId) as { title: string }[]).map(row => row.title) : [];
    const plans = new CenterStore(this.repo);
    const stage = job.planAttemptId ? plans.get("stage", job.planAttemptId) : undefined;
    const item = stage?.itemId ? plans.get("item", stage.itemId) : undefined;
    const priorTitles = item ? plans.all("item", { field: "runId", values: [item.runId] })
      .filter(previous => previous.ordinal < item.ordinal)
      .flatMap(previous => [previous.material?.title, previous.material?.alternateTitle]).filter(titleText) : [];
    const combined = [...history, ...artistTitles, ...priorTitles, ...(job.referenceTitles ?? []), ...(job.rejectedTitles ?? [])];
    return [...new Map(combined.map(title => [comparableLyricTitle(title), title])).values()].filter(titleText);
  }

  private messages(job: Job, phase: Phase) {
    if (phase === "generate") {
      const excludedReferences = job.referenceCount === 0 ? [] : [...new Map(
        [...this.references.recent(job.promptEngineId!), ...(job.rejectedReferenceTitles ?? [])]
          .map(title => [comparableLyricTitle(title), title] as const),
      ).values()];
      return lyricGenerationMessages({
        template: job.template ?? null, kind: job.compositionKind, referenceCount: job.referenceCount, excludedReferences,
        context: this.generationContext(job), guidance: job.compositionGuidance, feedback: job.feedback,
        retained: job.retainedDraftFields, lyricsLimit: this.lyricLimit(job),
      });
    }
    if (!job.draft || !job.draftId) throw Error("LYRIC_DRAFT_REQUIRED");
    if (phase === "score") {
      if (!job.draft.lyrics) throw Error("LYRIC_DRAFT_REQUIRED");
      return lyricReviewMessages(job.draft, { template: job.template, theme: job.inspiration, referenceTitles: job.referenceTitles,
        guidance: job.compositionGuidance, feedback: job.feedback, lyricsLimit: this.lyricLimit(job) });
    }
    return lyricNamingMessages(job.draft, {
      excludedTitles: this.titleHistory(job), retained: job.retainedTitles,
      language: job.miguCreation?.language ?? job.draft.language ??
        (typeof job.musician?.language === "string" ? job.musician.language : undefined),
      referenceTitles: job.referenceTitles,
      referenceTheme: job.draft.referenceTheme,
      template: job.namingOnly ? null : job.template,
      namingContext: job.namingOnly ? job.template : undefined,
      feedback: job.feedback,
    });
  }

  private requestCost(job: Job, phase: Phase, messages: ProviderTextRequest["messages"]) {
    const expand = phase !== "title" && job.textIssue?.phase === phase && job.textIssue.reason === "TEXT_OUTPUT_TRUNCATED";
    const maxOutputTokens = outputTokens[phase] * (expand ? 2 : 1);
    const reservedMicros = providerTextCost(job.price, {
      promptTokens: Buffer.byteLength(JSON.stringify(messages), "utf8") + 1024,
      completionTokens: maxOutputTokens,
    });
    return { maxOutputTokens, reservedMicros };
  }

  claim(id: string) {
    try {
      const request = this.repo.transaction(() => {
        const job = this.get(id);
        if (job.state !== "ready" || job.stopRequested || job.pipelineVersion !== 1) throw Error("LYRIC_STATE_NOT_READY");
        const phase = compositionPhase(job);
        const count = job.attempts?.[phase] ?? 0;
        if (count >= phaseRequestLimit(job, phase)) throw Error("LYRIC_REQUEST_LIMIT_REACHED");
        this.profile(job.profileId, job.profileRevision);
        const messages = this.messages(job, phase);
        const { maxOutputTokens, reservedMicros } = this.requestCost(job, phase, messages);
        if (job.spentMicros + reservedMicros > job.budgetMicros) throw Error("TEXT_BUDGET_INSUFFICIENT");
        const operationId = randomUUID();
        const parsed = ProviderTextRequestSchema.safeParse({
          operationId, jobId: id, ownerKey: "lyric-writing:" + id, providerId: job.providerId,
          profileId: job.profileId, profileRevision: job.profileRevision, modelId: job.modelId, price: job.price,
          phase, maxOutputTokens, messages, revisionId: phase === "generate" ? null : job.draftId ?? null, pairHash: null,
        });
        if (!parsed.success) throw Error("LYRIC_INPUT_TOO_LARGE");
        const now = this.now().toISOString();
        const requestLogs: LyricProviderRequestLog[] | undefined = job.providerId === "deepseek" ? [
          ...(job.requestLogs ?? []), {
            operationId, providerId: "deepseek", phase, modelId: job.modelId, maxOutputTokens,
            requestOptions: { thinking: "disabled", responseFormat: "json_object", stream: false },
            messages, status: "prepared", createdAt: now, updatedAt: now,
          },
        ] : job.requestLogs;
        this.save({ ...job, attempts: { ...job.attempts, [phase]: count + 1 }, state: "dispatching",
          operationId, reservedMicros, claimedOutputTokens: maxOutputTokens, reason: null, requestLogs });
        return parsed.data;
      });
      return request;
    } catch (error) {
      const reason = error instanceof Error && /^[A-Z_]+$/u.test(error.message) ? error.message : "LYRIC_REQUEST_INVALID";
      if (reason !== "LYRIC_STATE_NOT_READY") this.note(id, reason);
      throw error;
    }
  }

  context(id: string) {
    const job = this.get(id);
    const dispatchAllowed = job.pipelineVersion === 1 && job.state === "dispatching" && !job.stopRequested &&
      this.repo.maybe("settings", "api-profile:" + job.profileId)?.revision === job.profileRevision;
    return { job: { ...this.view(job), requestLogs: undefined }, dispatchAllowed };
  }

  private updateLog(job: Job, operationId: string | null, values: Partial<LyricProviderRequestLog>) {
    return job.requestLogs?.map(entry => entry.operationId === operationId
      ? { ...entry, ...values, updatedAt: this.now().toISOString() } : entry);
  }

  private retryResponse(job: Job, phase: Phase, reason: string, feedback?: string): Partial<Job> {
    if ((job.attempts?.[phase] ?? 0) < phaseRequestLimit(job, phase)) {
      const nextFeedback = feedback ?? "请按规定的字段和格式返回完整结果。";
      const { reservedMicros } = this.requestCost(job, phase, this.messages({ ...job, feedback: nextFeedback }, phase));
      if (job.spentMicros + reservedMicros <= job.budgetMicros)
        return { state: "ready", reason: null, feedback: nextFeedback };
    }
    return { state: "blocked", reason };
  }

  private retryFormat(job: Job, phase: Phase, result: ProviderTextResult, reason: LyricFormatIssue, feedback?: string) {
    const textIssue = { ...issueFor(job, result, reason), retries: Math.max(0, (job.attempts?.[phase] ?? 1) - 1) };
    const retry = this.retryResponse({ ...job, textIssue }, phase, reason, feedback ?? `${lyricFormatIssues[reason]}。请补齐对应字段，并按固定键名返回 JSON。`);
    return { ...retry, textIssue };
  }

  private acceptGeneration(job: Job, content: string, result: ProviderTextResult): Partial<Job> {
    const parsed = inspectLyricGeneration(content, job.compositionKind, job.retainedDraftFields);
    if (!parsed.ok) {
      const retainedDraftFields = { ...parsed.fields };
      if (this.exceedsLyricLimit(job, retainedDraftFields.lyrics)) delete retainedDraftFields.lyrics;
      return { ...this.retryFormat({ ...job, retainedDraftFields }, "generate", result, parsed.issue), retainedDraftFields };
    }
    const generated = parsed.value;
    if (job.referenceCount !== undefined && generated.referenceTitles.length !== job.referenceCount)
      return this.retryResponse(job, "generate", "LYRIC_BLUEPRINT_INVALID", "请按本引擎要求返回实际借鉴曲目数。");
    if (this.exceedsLyricLimit(job, generated.draft.lyrics)) {
      const retainedDraftFields = { style: generated.draft.style };
      return { ...this.retryResponse({ ...job, retainedDraftFields }, "generate", "WORKFLOW_LYRICS_TOO_LONG",
        "歌词超出音乐平台字数限制，请在限制内返回完整歌词并保留结构标记。"), retainedDraftFields };
    }
    const draftId = randomUUID();
    const conflict = this.references.record(job.promptEngineId!, job.titleRegenerations ? draftId : job.id, generated.referenceTitles);
    if (conflict === "invalid") return this.retryResponse(job, "generate", "LYRIC_BLUEPRINT_INVALID",
      "借鉴曲名格式无效，请返回清楚、非空的实际歌曲名称。");
    return {
      state: "ready", reason: null, feedback: undefined, textIssue: undefined, rejectedReferenceTitles: undefined, retainedDraftFields: undefined,
      referenceIssue: conflict ? { kind: conflict, titles: generated.referenceTitles } : undefined,
      phase: generated.draft.lyrics === undefined ? "title" : "score", draftId,
      draft: { ...generated.draft, language: job.miguCreation?.language ?? generated.draft.language },
      referenceTitles: generated.referenceTitles.length ? generated.referenceTitles : undefined,
      retainedTitles: undefined, rejectedTitles: undefined,
    };
  }

  private acceptReview(job: Job, content: string, result: ProviderTextResult): Partial<Job> {
    if (!job.draft?.lyrics) return { state: "blocked", reason: "LYRIC_DRAFT_REQUIRED" };
    const review = readLyricReview(content);
    if (!review) return this.retryFormat(job, "score", result, "LYRIC_FORMAT_REVIEW_INVALID");
    if (this.exceedsLyricLimit(job, review.lyrics)) return this.retryResponse(job, "score", "WORKFLOW_LYRICS_TOO_LONG",
      "优化稿超出音乐平台字数限制，请在限制内返回完整歌词；不要删除段落或演唱标记来凑字数。");
    return {
      state: "ready", phase: "title", reason: null, feedback: undefined, textIssue: undefined,
      draft: { ...job.draft, lyrics: review.lyrics, review: review.review },
    };
  }

  private acceptTitles(job: Job, content: string, result: ProviderTextResult): Partial<Job> {
    const { draft, draftId } = job;
    if (!draft || !draftId) return { state: "blocked", reason: "LYRIC_DRAFT_REQUIRED" };
    const history = this.titleHistory(job);
    const previous = retainUniqueLyricTitles(job.retainedTitles ?? {}, history, job.rejectedTitles);
    const candidates = readLyricNames(content);
    const qualityRejected = Object.values(candidates).filter((title): title is string => !!title && lyricTitleQualityIssue(title) !== null);
    const acceptable = Object.fromEntries(Object.entries(candidates).filter((entry): entry is [string, string] =>
      typeof entry[1] === "string" && lyricTitleQualityIssue(entry[1]) === null)) as Partial<LyricNamePair>;
    const merged = { ...acceptable, ...previous.retained };
    const { retained, rejected } = retainUniqueLyricTitles(merged, history, [...previous.rejected, ...qualityRejected]);
    if (!retained.title || !retained.alternateTitle) {
      const names = { retainedTitles: retained, rejectedTitles: rejected };
      const missingA = !retained.title && !candidates.title;
      const missingB = !retained.alternateTitle && !candidates.alternateTitle;
      if (missingA || missingB) {
        const reason = missingA && missingB ? "LYRIC_FORMAT_TITLES_REQUIRED"
          : missingA ? "LYRIC_FORMAT_TITLE_A_REQUIRED" : "LYRIC_FORMAT_TITLE_B_REQUIRED";
        return { ...this.retryFormat({ ...job, ...names }, "title", result, reason), ...names };
      }
      const retry = this.retryResponse({ ...job, ...names, textIssue: undefined }, "title", onlyTitleRetry, qualityRejected.length
        ? "歌名像一句描述而非正式歌名，或含宣传标签/超出长度。请改为简短、自然、易记且贴合本首主题的歌名。已保留的合格歌名保持原样。"
        : "重名或不合规则的字段请换新名字。已保留的歌名保持原样。");
      const titleRegenerations = job.titleRegenerations ?? 0;
      if (!job.namingOnly && !job.manualTitleRepair && (job.attempts?.title ?? 0) >= lyricPhaseRequestLimit.title &&
          titleRegenerations < lyricTitleRegenerationLimit) {
        const regenerate = { state: "ready", reason: null, phase: "generate", attempts: {}, textIssue: undefined,
          feedback: "上一稿未能取得两个合格且不同的歌名。请按同一提示词引擎和本次创作要求重新创作。",
          titleRegenerations: titleRegenerations + 1 } as const;
        const next = { ...job, ...regenerate };
        const { reservedMicros } = this.requestCost(next, "generate", this.messages(next, "generate"));
        if (job.spentMicros + reservedMicros <= job.budgetMicros)
          return { ...regenerate, ...names };
      }
      return { ...retry, ...names, textIssue: undefined };
    }
    const version: LyricVersion = {
      id: draftId, title: retained.title, alternateTitle: retained.alternateTitle, style: draft.style,
      ...(draft.lyrics === undefined ? {} : { lyrics: draft.lyrics }),
      ...(draft.language ? { language: draft.language } : {}),
      review: null,
    };
    return {
      state: "complete", reason: null, feedback: undefined, textIssue: undefined,
      resultVersionId: version.id, versions: [version], titleRecordedAt: this.now().toISOString(),
      titleRepaired: (job.attempts?.title ?? 0) > 1 || job.retainedTitles || job.titleRegenerations ? true : undefined,
      retainedTitles: undefined, rejectedTitles: undefined,
    };
  }

  record(raw: unknown) {
    const { id, operationId, result } = ProviderTextRecordSchema.parse(raw);
    return this.repo.transaction(() => {
      const original = this.get(id);
      if (original.pipelineVersion !== 1 || original.operationId !== operationId || result.operationId !== operationId ||
          original.state !== "dispatching" || result.providerId !== original.providerId ||
          result.requestedModelId !== original.modelId) throw Error("LYRIC_OPERATION_SCOPE");
      const phase = compositionPhase(original);
      const transportStage = result.transport?.stage;
      const unsent = result.status === "confirmed_unsent" ||
        (result.status === "invalid" && result.reason === "TEXT_DISPATCH_BLOCKED" && result.httpStatus === null);
      const sent = result.httpStatus !== null || !!result.providerRequestId ||
        transportStage === "write_finished" || transportStage === "response_headers" || transportStage === "response_complete";
      const requestLogs = this.updateLog(original, operationId, {
        status: unsent ? "not_sent" : sent ? "sent" : "unknown", httpStatus: result.httpStatus,
        providerRequestId: result.providerRequestId, reason: result.reason, transportStage,
      });
      const job = { ...original, requestLogs };
      const finish = (update: Partial<Job>) => this.view(this.save({ ...job, ...update }));
      if (unsent) {
        const reason = result.reason ?? "TEXT_REQUEST_PREPARATION_FAILED";
        return finish({ reservedMicros: 0, state: job.stopRequested ? "stopped" : "blocked",
          reason: job.stopRequested ? null : reason, textIssue: issueFor(job, result, reason) });
      }

      let cost: number | undefined;
      if (result.providerModel && job.price.responseModelIds.includes(result.providerModel) && result.usage) {
        try { cost = providerTextCost(job.price, result.usage); }
        catch { return finish({ state: "unknown", reason: "TEXT_COST_RANGE", textIssue: issueFor(job, result, "TEXT_COST_RANGE") }); }
      }
      if (cost !== undefined) {
        job.spentMicros += cost;
        job.reservedMicros = 0;
      }
      if (cost === undefined || result.status === "unknown") {
        const reason = result.reason ?? "TEXT_OUTCOME_UNKNOWN";
        return finish({ state: "unknown", reason, textIssue: issueFor(job, result, reason) });
      }
      if (job.stopRequested) return finish({ state: "stopped", reason: null });
      if (job.spentMicros > job.budgetMicros) return finish({ state: "blocked", reason: "TEXT_ACTUAL_COST_EXCEEDED_BUDGET" });
      const content = result.content;
      if (result.status !== "complete" || result.httpStatus !== 200 || result.finishReason !== "stop" ||
          !result.providerRequestId || !content?.trim()) {
        const reason = responseProblem(result);
        const state = result.httpStatus === 200 && canResumeLyricResponse(reason)
          ? this.retryResponse({ ...job, textIssue: issueFor(job, result, reason) }, phase, reason) : { state: "blocked" as const, reason };
        return finish({ ...state, textIssue: issueFor(job, result, reason) });
      }
      if (phase === "generate") return finish(this.acceptGeneration(job, content, result));
      if (phase === "score") return finish(this.acceptReview(job, content, result));
      return finish(this.acceptTitles(job, content, result));
    });
  }

  note(id: string, reason: string) {
    return this.repo.transaction(() => {
      const job = this.get(id);
      return this.view(job.state === "ready" ? this.save({ ...job, state: "blocked", reason }) : job);
    });
  }

  stop(id: string) {
    return this.repo.transaction(() => {
      const job = this.get(id);
      if (job.state !== "ready" && job.state !== "dispatching") return this.view(job);
      return this.view(this.save({ ...job, stopRequested: true, state: job.state === "ready" ? "stopped" : "dispatching" }));
    });
  }

  retryTitle(raw: unknown) {
    const { id } = LyricRetryTitleSchema.parse(raw);
    return this.repo.transaction(() => {
      const job = this.get(id);
      if (job.planAttemptId) throw Error("PLAN_MANAGED_LYRICS");
      if (!titleRetryable(job)) throw Error("LYRIC_TITLE_REPAIR_UNAVAILABLE");
      this.profile(job.profileId, job.profileRevision);
      const budgetMicros = job.automaticBudget ? Math.min(budgetCeiling, job.budgetMicros + lyricFormatRequestLimit *
        providerTextCost(job.price, { promptTokens: Buffer.byteLength(JSON.stringify(this.messages(job, "title"))) + 8192,
          completionTokens: outputTokens.title })) : job.budgetMicros;
      return this.view(this.save({ ...job, state: "ready", reason: null, operationId: null,
        budgetMicros, attempts: { ...job.attempts, title: 0 }, manualTitleRepair: true, textIssue: undefined }));
    });
  }
}
