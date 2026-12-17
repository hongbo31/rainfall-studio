import type { LyricBlueprintSelection } from "./lyric-blueprints";
import { z } from "zod";
import type { TextPricing } from "./api-profiles";
import { songTypeSchema, type SongType } from "./local-artist";
import { MiguCreationRevisionSchema, type MiguCreationSnapshot } from "./migu";
import { PlatformTargetSchema } from "./platform-config";
import { QishuiStudioSettingsSchema } from "./qishui";

export const defaultLyricTargetScore = 90;
export const legacyLyricTargetScore = 95;
export const lyricRewriteLimit = 10;
export const lyricNoveltyRetryLimit = 2;
export const lyricFormatRequestLimit = 4;
export const lyricGenerationFormatRetrying = "LYRIC_GENERATION_FORMAT_RETRYING";
export const lyricPhaseRequestLimit = { generate: 3, score: 2, title: 3 } as const;
export const lyricTitleRegenerationLimit = 3;

export function lyricWritingRequestLimit(hasLyrics: boolean) {
  const reviewAndName = lyricFormatRequestLimit + (hasLyrics ? lyricFormatRequestLimit : 0);
  return lyricFormatRequestLimit + reviewAndName + lyricTitleRegenerationLimit * (1 + reviewAndName);
}

export const lyricTitleLimit = 40;
export const lyricStyleLimit = 1_000;
export const lyricInspirationLimit = 4_000;
export const limitLyricStyle = (style: string) => Array.from(style).slice(0, lyricStyleLimit).join("").trimEnd();
const id = z.strictObject({ id: z.uuid() });
export const LyricScoreSchema = z.number().int().min(0).max(100);
export const LyricStartFieldsSchema = id.extend({
  mode: z.enum(["inspiration", "musician"]),
  inspiration: z.string().trim().max(16_000),
  artistId: z.uuid().nullable(),
  expectedSongType: songTypeSchema.optional(),
  templateId: z.uuid().nullable().optional(),
  profileId: z.uuid(),
  profileRevision: z.number().int().positive(),
  followDefault: z.boolean().optional(),
  budgetMicros: z.number().int().positive().max(1_000_000_000_000).optional(),
  targetScore: LyricScoreSchema.optional(),
  maxRewrites: z.number().int().min(0).max(lyricRewriteLimit).optional(),
  consent: z.literal(true),
});
export const LyricStartSchema = LyricStartFieldsSchema.refine(input => input.mode === "inspiration" ? !!input.inspiration && !input.artistId : !!input.artistId);
export const LyricInspirationStartSchema = LyricStartFieldsSchema.pick({
  id: true, profileId: true, profileRevision: true, followDefault: true, budgetMicros: true, consent: true,
}).extend({
  platform: PlatformTargetSchema,
  accountId: z.uuid(),
  artistId: z.uuid(),
  artistRevision: z.number().int().positive(),
});
export const LyricMiguStartSchema = LyricStartFieldsSchema.pick({
  id: true, mode: true, profileId: true, profileRevision: true, followDefault: true,
  budgetMicros: true, targetScore: true, maxRewrites: true, consent: true,
}).extend(MiguCreationRevisionSchema.shape);
export const LyricQishuiStartSchema = LyricStartFieldsSchema.pick({
  id: true, mode: true, profileId: true, profileRevision: true, followDefault: true,
  budgetMicros: true, targetScore: true, maxRewrites: true, consent: true,
}).extend({
  qishuiSettings: QishuiStudioSettingsSchema,
  promptTemplateRevision: z.number().int().positive(),
});
export const LyricRetryTitleSchema = id.extend({ consent: z.literal(true) });
export const lyricWritingSchemas = {
  "lyricWriting.start": LyricStartSchema,
  "lyricWriting.startInspiration": LyricInspirationStartSchema,
  "lyricWriting.startMigu": LyricMiguStartSchema,
  "lyricWriting.startQishui": LyricQishuiStartSchema,
  "lyricWriting.list": z.strictObject({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.strictObject({ createdAt: z.string().min(1).max(80), table: z.enum(["lyricJobs", "inspirationJobs"]), rowId: z.number().int().positive() }).nullable().optional(),
  }),
  "lyricWriting.read": id,
  "lyricWriting.stop": id,
  "lyricWriting.retryTitle": LyricRetryTitleSchema,
};

export const lyricTitleSchema = z.string().transform(value => {
  // Remove emoji that contain a letter or digit before selecting the title characters.
  const text = value.replace(/[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Default_Ignorable_Code_Point}]/gu, "").normalize("NFC");
  // Keep vowel and accent marks attached to letters, including in languages such as Thai.
  const parts = text.match(/\p{L}[\p{Mn}\p{Mc}]*|\p{Nd}/gu) ?? [];
  return parts.join("");
}).pipe(z.string().min(1).max(lyricTitleLimit));
export const comparableLyricTitle = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{Nd}]/gu, "");
export const lyricCriterionMaxScore = 20;
const criterionScore = z.number().int().min(0).max(lyricCriterionMaxScore);
const lyricRubric = z.strictObject({
  styleFit: criterionScore,
  narrative: criterionScore,
  naturalness: criterionScore,
  singability: criterionScore,
  hook: criterionScore,
});
export const lyricReviewCriteria = {
  styleFit: "风格贴合",
  narrative: "叙事与情绪",
  naturalness: "语言自然度",
  singability: "文本可唱性",
  hook: "副歌记忆点",
} satisfies Record<keyof z.infer<typeof lyricRubric>, string>;
export const LyricReviewSchema = z.strictObject({
  revisionId: z.uuid(), score: LyricScoreSchema, languageMatches: z.boolean(),
  findings: z.array(z.string().trim().min(1).max(1_000)).max(12),
  rubric: lyricRubric.optional(),
});
export type LyricWritingDraft = {
  style: string;
  lyrics?: string;
  language?: string;
  referenceTheme?: string;
  review?: { analysis: string; score: number; styleMatches?: boolean; themeMatches?: boolean };
};
export type LyricVersion = Omit<LyricWritingDraft, "review"> & {
  id: string;
  title: string;
  alternateTitle: string;
  creativeSummary?: string;
  rewriteNumber?: number;
  review: z.infer<typeof LyricReviewSchema> | null;
  reviewIssue?: LyricReviewIssue;
};
export type LyricReviewIssue = "json" | "fields" | "score" | "rubric" | "languageMatches" | "findings" | "revision";
export type LyricTextIssue = {
  phase: LyricJob["phase"];
  reason: string;
  httpStatus: number | null;
  finishReason: string | null;
  hasReceipt: boolean;
  completionTokens: number | null;
  maxOutputTokens?: number;
  retries?: number;
  operationId?: string;
  transport?: { stage: "preflight" | "connected" | "dispatch_allowed" | "write_finished" | "response_headers" | "response_complete"; elapsedMs: number };
};
export type LyricProviderRequestLog = {
  operationId: string;
  providerId: "deepseek";
  phase: LyricJob["phase"];
  modelId: string;
  maxOutputTokens: number;
  requestOptions: { thinking: "disabled"; responseFormat: "json_object"; stream: false };
  messages: Array<{ role: "system" | "user"; content: string }>;
  status: "prepared" | "sent" | "not_sent" | "unknown";
  createdAt: string;
  updatedAt: string;
  httpStatus?: number | null;
  providerRequestId?: string | null;
  reason?: string | null;
  transportStage?: "preflight" | "connected" | "dispatch_allowed" | "write_finished" | "response_headers" | "response_complete";
};

export const lyricFormatIssues = {
  LYRIC_FORMAT_JSON: "模型回包无法解析为 JSON 对象",
  LYRIC_FORMAT_STYLE_REQUIRED: "缺少有效的风格描述",
  LYRIC_FORMAT_STYLE_TOO_LONG: `风格描述超过 ${lyricStyleLimit} 字`,
  LYRIC_FORMAT_LYRICS_REQUIRED: "带词模式缺少有效歌词",
  LYRIC_FORMAT_LYRICS_UNEXPECTED: "无词模式返回了歌词",
  LYRIC_FORMAT_LYRICS_INVALID: "歌词格式无效或超过长度限制",
  LYRIC_FORMAT_REFERENCES_INVALID: "参考曲名字段格式无效",
  LYRIC_FORMAT_REVIEW_INVALID: "优化稿、分析或评分格式不完整",
  LYRIC_FORMAT_TITLE_A_REQUIRED: "缺少有效的歌名一",
  LYRIC_FORMAT_TITLE_B_REQUIRED: "缺少有效的歌名二",
  LYRIC_FORMAT_TITLES_REQUIRED: "缺少有效的歌名一和歌名二",
} as const;
export type LyricFormatIssue = keyof typeof lyricFormatIssues;
export function isLyricFormatIssue(reason?: string | null): reason is LyricFormatIssue {
  return !!reason && Object.hasOwn(lyricFormatIssues, reason);
}
export function lyricFormatDetail(issue?: LyricTextIssue) {
  return issue && isLyricFormatIssue(issue.reason) ? { reason: issue.reason, retries: issue.retries } : null;
}

export function canResumeLyricResponse(reason: string | null | undefined) {
  if (isLyricFormatIssue(reason)) return true;
  return reason === "TEXT_RESPONSE_METADATA_INVALID" || reason === "TEXT_OUTPUT_TRUNCATED" ||
    reason === "TEXT_OUTPUT_INTERRUPTED" || reason === "TEXT_RESPONSE_RECEIPT_MISSING" ||
    reason === "TEXT_CONTENT_INVALID" || reason === "LYRIC_RESULT_INVALID" ||
    reason === "LYRIC_REVIEW_RETRY_EXHAUSTED" || reason === "LYRIC_REVIEW_RETRY_BUDGET_INSUFFICIENT" ||
    reason === "LYRIC_TITLE_DUPLICATE_EXHAUSTED" || reason === "LYRIC_TITLE_RETRY_BUDGET_INSUFFICIENT" ||
    reason === "LYRIC_BLUEPRINT_DUPLICATE" || reason === "LYRIC_BLUEPRINT_INVALID" || reason === "LYRIC_BLUEPRINT_SAME_RESPONSE" ||
    reason === "LYRIC_REVIEW_RESPONSE_INVALID" || reason === "LYRIC_STYLE_OR_THEME_MISMATCH" ||
    reason === "LYRIC_PIPELINE_RESTART_REQUIRED";
}

export type LyricJob = {
  id: string;
  kind?: "inspiration";
  pipelineVersion?: 1;
  referenceTitles?: string[];
  referenceIssue?: { kind: "recent" | "same_response"; titles: string[] };
  draft?: LyricWritingDraft;
  inspirationResult?: {
    id: string;
    title: string;
    alternateTitle: string;
    inspiration: string;
    review: z.infer<typeof LyricReviewSchema> | null;
  };
  profileId: string;
  profileRevision: number;
  profileLabel: string;
  modelId: string;
  currency: TextPricing["currency"];
  musicianName: string | null;
  templateName: string | null;
  similarityIssue?: {
    referenceTitle: string;
    matchedLines: string[];
    confidence?: "high" | "advisory";
    matchType?: "single-line" | "adjacent-lines";
    referenceCreativeSummary?: string;
    resolved?: boolean;
  };
  noveltyAttempts?: number;
  noveltyRetryPending?: true;
  blueprint?: LyricBlueprintSelection;
  miguCreation?: Pick<MiguCreationSnapshot, "accountId" | "templateId" | "templateRevision" | "templateName" | "language" | "genres" | "instrumental">;
  qishuiCreation?: { accountId: string; songType: SongType; voice: "male" | "female" };
  inspiration: string;
  songType?: SongType;
  versions: LyricVersion[];
  currentVersionId?: string;
  targetScore?: number;
  resultVersionId?: string;
  phase: "generate" | "score" | "title" | "rewrite" | "prompt";
  titleRepairPending?: true;
  titleRepaired?: true;
  planManaged?: true;
  state: "ready" | "dispatching" | "complete" | "rejected" | "unknown" | "stopped" | "blocked";
  reason: string | null;
  reviewIssue?: LyricReviewIssue;
  textIssue?: LyricTextIssue;
  requestLogs?: LyricProviderRequestLog[];
  operationId: string | null;
  stopRequested: boolean;
  maxRewrites: number;
  rewrites: number;
  budgetMicros: number;
  spentMicros: number;
  reservedMicros: number;
  suggestedPrompt: string | null;
  createdAt: string;
};
export type LyricJobSummary = Pick<LyricJob, "id" | "kind" | "state" | "phase" | "inspiration" | "musicianName" | "createdAt" | "songType"> & { title: string | null };
export type LyricJobHistoryCursor = {
  createdAt: string;
  table: "lyricJobs" | "inspirationJobs";
  rowId: number;
};
export type LyricJobSummaryPage = {
  items: LyricJobSummary[];
  hasMore: boolean;
  nextCursor: LyricJobHistoryCursor | null;
};

export function lyricResultText(result: Pick<LyricVersion, "title" | "alternateTitle" | "style" | "lyrics">) {
  const oneLine = (value: string) => value.replace(/[\r\n]+/gu, " ");
  const lines = [`${oneLine(result.title)}、${oneLine(result.alternateTitle)}`, oneLine(result.style)];
  if (result.lyrics !== undefined) lines.push(result.lyrics);
  return lines.join("\n").replace(/\r\n?|\n/gu, "\r\n");
}

export function bestLyricVersion(versions: LyricVersion[]) {
  let best: LyricVersion | undefined;
  for (const version of versions) {
    if (!version.review) continue;
    if (!best?.review || (version.review.languageMatches && !best.review.languageMatches) ||
      (version.review.languageMatches === best.review.languageMatches && version.review.score >= best.review.score)) best = version;
  }
  return best ?? versions.at(-1);
}

export function highestScoredLyricVersion(versions: LyricVersion[]) {
  let best: LyricVersion | undefined;
  for (const version of versions) {
    const review = version.review;
    if (!review || !review.languageMatches || review.revisionId !== version.id || !version.lyrics) continue;
    if (!best?.review || review.score > best.review.score ||
      (review.score === best.review.score && (review.languageMatches || !best.review.languageMatches))) best = version;
  }
  return best;
}

export function lyricCurrentVersion({ currentVersionId, versions }: Pick<LyricJob, "currentVersionId" | "versions">) {
  return currentVersionId ? versions.find(version => version.id === currentVersionId) : versions.at(-1);
}

export function lyricResultVersion(job: Pick<LyricJob, "currentVersionId" | "resultVersionId" | "versions">) {
  return job.resultVersionId ? job.versions.find(version => version.id === job.resultVersionId) : lyricCurrentVersion(job);
}

export function meetsLyricTarget(review: LyricVersion["review"] | undefined, targetScore: number) {
  return !!review?.languageMatches && review.score >= targetScore;
}
