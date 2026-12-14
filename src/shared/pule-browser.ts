import { z } from "zod";
import { generatedAudioTransferTimeoutMs } from "./music-download";
import type { FanqieArchiveAudioAttribution } from "./download-archive";
import { MiguPublishSelectionSchema } from "./migu";
import { AccountWorkWindowSchema } from "./platform-accounts";
import { PlatformTargetSchema } from "./platform-config";
import type { CredentialIdentity } from "./api-profiles";
import { imageSelectionSchema, type ImageChoice } from "./platform-image";

export const puleOrigin = "https://app.yourmusic.fun";
export const puleContentRejected = "PULE_CONTENT_REJECTED";
export const sunoWavIdentityMissing = "SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING";
export const puleCreateUrl = puleOrigin + "/create";
export const puleLoginUrl = puleOrigin + "/?inviteCode=FJVMEINAXD";
export const puleAudioExtensions = ["mp3", "wav", "aac", "ogg", "m4a"];
export const puleAudioMaxBytes = 80 * 1024 * 1024;
export const puleDownloadTimeoutMs = generatedAudioTransferTimeoutMs;
export const puleDownloadRetryLimit = 3;
export const pulePageErrors = {
  PULE_PAGE_STYLES_UNAVAILABLE: "谱乐 AI 的样式加载失败，已自动重试。请检查网络或代理后重新打开。",
  PULE_CREATE_PAGE_UNAVAILABLE: "谱乐 AI 页面加载不完整，已自动重试。请重新打开官网页面。",
} as const;

/** Normalize titles and prompt text. Composition lyrics carry their own notation. */
export function cleanPuleGeneratedText(value: string) {
  return value.replace(/\r\n?/gu, "\n")
    .replace(/[\p{P}\p{S}\p{Cf}\p{Cc}]/gu, character => character === "\n" ? "\n" : " ")
    .replace(/[^\S\n]+/gu, " ").trim();
}

export const normalizedLyricsFormat = "structured-v1" as const;
export const structuredLyricsFormat = "structured-v2" as const;
export const isStructuredLyricsFormat = (value: unknown): value is typeof normalizedLyricsFormat | typeof structuredLyricsFormat =>
  value === normalizedLyricsFormat || value === structuredLyricsFormat;
export const textareaValue = (text: string) => text.replace(/\r\n?/gu, "\n");
const browserLyricsLimit = 5000;
export const puleLyricsSchema = z.string().max(browserLyricsLimit * 2)
  .refine(value => textareaValue(value).length <= browserLyricsLimit, "歌词不能超过 5000 字符")
  .refine(value => !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\r\n\t]/gu, "")), "歌词包含无效字符");

export function sunoCnPreflightBlocked(code: string) {
  return code === "SUNO_CN_VOCAL_STYLE_CONFLICT" || code === "SUNO_CN_INSUFFICIENT_CREDITS";
}

const pulePublicationSchema = z.discriminatedUnion("platform", [
  z.strictObject({ platform: PlatformTargetSchema.exclude(["migu"]), accountId: z.uuid() }),
  MiguPublishSelectionSchema.extend({ platform: z.literal("migu") }),
]);
export type PulePublication = z.infer<typeof pulePublicationSchema>;
export const puleScopeSchema = AccountWorkWindowSchema.required({ artistId: true })
  .extend({ publication: pulePublicationSchema.optional(), coverImage: imageSelectionSchema.optional() });
export const puleSongFields = {
  title: z.string().transform(cleanPuleGeneratedText).pipe(z.string().min(1).max(80)),
  alternateTitle: z.string().transform(cleanPuleGeneratedText).pipe(z.string().min(1).max(80)).optional(),
  lyrics: puleLyricsSchema,
  style: z.string().transform(cleanPuleGeneratedText).pipe(z.string().min(1).max(1000)),
};
export const puleStartSchema = puleScopeSchema.extend({
  requestId: z.uuid(),
  mode: z.enum(["custom", "cover"]),
  creationMode: z.enum(["custom", "text"]).default("custom"),
  inspiration: z.string().max(1000).transform(cleanPuleGeneratedText).optional(),
  ...puleSongFields,
  instrumental: z.boolean(),
  uploadToken: z.uuid().optional(),
  uploadAuthorized: z.literal(true).optional(),
}).superRefine((value, ctx) => {
  if (value.creationMode === "text" && !value.inspiration?.trim())
    ctx.addIssue({ code: "custom", path: ["inspiration"], message: "文生音乐需要填写创作灵感" });
  if (value.creationMode === "custom" && !value.instrumental && !value.lyrics.trim())
    ctx.addIssue({ code: "custom", path: ["lyrics"], message: "需要填写歌词" });
  if (value.mode === "cover" && (!value.uploadToken || !value.uploadAuthorized))
    ctx.addIssue({ code: "custom", path: ["uploadToken"], message: "需要选择有权上传的音频" });
});

const jobId = z.strictObject({ id: z.uuid() });
export const puleBrowserSchemas = {
  "puleBrowser.status": z.strictObject({ force: z.boolean().optional() }),
  "puleBrowser.history": z.strictObject({}),
  "puleBrowser.historyPage": z.strictObject({ cursor: z.string().min(1).max(90).optional() }),
  "puleBrowser.chooseAudio": z.strictObject({}),
  "puleBrowser.start": puleStartSchema,
  "puleBrowser.confirm": jobId.extend({ quoteId: z.uuid() }),
  "puleBrowser.stop": jobId,
};

export const sunoCnBrowserSchemas = {
  "sunoCnBrowser.status": puleBrowserSchemas["puleBrowser.status"],
  "sunoCnBrowser.history": puleBrowserSchemas["puleBrowser.history"],
  "sunoCnBrowser.historyPage": puleBrowserSchemas["puleBrowser.historyPage"],
  "sunoCnBrowser.start": puleStartSchema,
  "sunoCnBrowser.stop": puleBrowserSchemas["puleBrowser.stop"],
  "sunoCnBrowser.retryCovers": jobId,
};

export type PuleStart = z.infer<typeof puleStartSchema>;
export type PuleSessionState = "closed" | "unverified" | "login_required" | "signed_in";
export type PuleVersion = "A" | "B";
export type PuleScope = {
  accountName: string;
  gender?: "female" | "male" | "other";
  timbre?: string;
  timbreWeight?: number;
  styleWeight?: number;
  songType?: "instrumental" | "vocal";
  archiveRoot: string | null;
  archiveFolderNames: Record<PuleVersion, string>;
  archiveFolderParts?: Record<PuleVersion, string[]>;
  archiveAttribution?: FanqieArchiveAudioAttribution;
  singers: Record<PuleVersion, string>;
  coverProfile: (CredentialIdentity & { modelId?: string }) | null;
  coverResolution?: number;
  coverStyle?: string;
  mood?: string;
};
export type SunoCoverScope = Pick<PuleScope, "archiveRoot" | "coverProfile" | "coverResolution" | "coverStyle" | "mood"> & {
  singers?: PuleScope["singers"];
  genre?: string;
};
export type PuleCharge = "processing" | "generation";
export const PuleStepSchema = z.enum(["opening", "login", "form", "upload", "processing", "waiting_existing_generation", "generation", "rename", "download", "receive", "cover"]);
export type PuleStep = z.infer<typeof PuleStepSchema>;
export type PuleQuote = { id: string; kind: PuleCharge; credits: number };
export type PuleAudioChoice = { token: string; name: string };
type PuleSavedFile = { name: string; path: string };
export type PuleFile = PuleSavedFile & {
  version: PuleVersion;
  songId: string;
  lyrics?: PuleSavedFile;
  cover?: PuleSavedFile;
};
export type PuleJob = {
  id: string;
  accountId: string;
  accountName?: string;
  title: string;
  alternateTitle?: string;
  status: "running" | "awaiting_confirmation" | "completed" | "failed" | "needs_review" | "stopped";
  step: PuleStep;
  updatedAt: string;
  quote?: PuleQuote;
  possibleCharge?: PuleCharge;
  chargeAttempts?: { kind: PuleCharge; credits?: number }[];
  coverAttempts?: PuleVersion[];
  coverImage?: Pick<ImageChoice, "providerId" | "modelId">;
  outputDirectory?: string;
  outputDirectories?: Record<PuleVersion, string>;
  code?: string;
  coverErrorCode?: string;
  failureScreenshot?: { screenshotId?: string; screenshotReason?: string };
  songIds?: string[];
  files: PuleFile[];
};

export function canRetrySunoCovers(job: PuleJob) {
  const ids = job.songIds;
  return job.status === "needs_review" && job.step === "cover" && ids?.length === 2 && ids[0] !== ids[1] &&
    job.files.length === 2 && job.files.some(file => !file.cover) &&
    (["A", "B"] as const).every((version, index) =>
      job.files.some(file => file.version === version && file.songId === ids[index]));
}
