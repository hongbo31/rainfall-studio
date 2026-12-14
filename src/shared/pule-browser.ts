import { z } from "zod";
import { generatedAudioTransferTimeoutMs } from "./music-download";
import type { FanqieArchiveAudioAttribution } from "./download-archive";
import { MiguPublishSelectionSchema } from "./migu";
import { AccountWorkWindowSchema } from "./platform-accounts";
import { PlatformTargetSchema } from "./platform-config";
import type { CredentialIdentity } from "./api-profiles";
import { imageSelectionSchema, type ImageChoice } from "./platform-image";

export const puleOrigin = "https://app.yourmusic.fun";
export const puleCreateUrl = puleOrigin + "/create";
export const puleLoginUrl = puleOrigin + "/?inviteCode=FJVMEINAXD";
export const puleAudioExtensions = ["mp3", "wav", "aac", "ogg", "m4a"];
export const puleAudioMaxBytes = 80 * 1024 * 1024;
export const puleDownloadTimeoutMs = generatedAudioTransferTimeoutMs;
export const puleDownloadRetryLimit = 3;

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
  "puleBrowser.status": z.strictObject({}),
  "puleBrowser.history": z.strictObject({}),
  "puleBrowser.chooseAudio": z.strictObject({}),
  "puleBrowser.start": puleStartSchema,
  "puleBrowser.confirm": jobId.extend({ quoteId: z.uuid() }),
  "puleBrowser.stop": jobId,
};

export const sunoCnBrowserSchemas = {
  "sunoCnBrowser.status": puleBrowserSchemas["puleBrowser.status"],
  "sunoCnBrowser.history": puleBrowserSchemas["puleBrowser.history"],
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
export const PuleStepSchema = z.enum(["opening", "login", "form", "upload", "processing", "generation", "rename", "download", "receive", "cover"]);
export type PuleStep = z.infer<typeof PuleStepSchema>;
export const PuleBrowserDiagnosticSchema = z.strictObject({
  at: z.string().datetime(),
  step: PuleStepSchema,
  event: z.enum(["step", "navigation", "popup_scan", "popup_closed", "session_check", "control_check", "form_fill",
    "charge_gate", "submit_click", "result_scan", "result_pair", "download_menu", "download_retry",
    "audio_transfer", "audio_saved", "cover", "failure"]),
  outcome: z.enum(["started", "passed", "not_found", "retry", "failed", "skipped"]),
  interaction: z.enum(["pointer", "dom_click"]).optional(),
  code: z.string().regex(/^[A-Z0-9_]{1,160}$/u).optional(),
  popupKind: z.enum(["sign_in", "leave_prompt", "announcement", "generic"]).optional(),
  popupVisibility: z.enum(["visible", "display_none", "visibility_hidden", "transparent", "zero_size", "inert"]).optional(),
  popupAriaHidden: z.boolean().optional(),
  popupPointerEvents: z.enum(["auto", "none", "other"]).optional(),
  bodyPointerEvents: z.enum(["auto", "none", "other"]).optional(),
  popupZIndex: z.number().int().min(-100_000).max(1_000_000).optional(),
  popupCloseCount: z.number().int().min(0).max(100).optional(),
  popupHitTarget: z.enum(["close_button", "same_dialog", "other_dialog", "backdrop", "other", "none"]).optional(),
  popupAttempt: z.number().int().min(1).max(10).optional(),
  artifactId: z.uuid().optional(),
  htmlCaptured: z.boolean().optional(),
  screenshotCaptured: z.boolean().optional(),
  errorName: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u).optional(),
  control: z.enum(["create_page", "popup", "account", "create_tab", "title", "lyrics", "style", "voice",
    "generation", "song_pair", "rename", "song_menu", "download_menu", "download_confirm", "audio_file", "cover"]).optional(),
  matchCount: z.number().int().min(0).max(100_000).optional(),
  responseStatus: z.number().int().min(100).max(599).optional(),
  durationMs: z.number().int().min(0).max(24 * 60 * 60_000).optional(),
  version: z.enum(["A", "B"]).optional(),
  session: z.enum(["signed_in", "login_required", "unverified", "closed"]).optional(),
  songIds: z.array(z.string().regex(/^[a-z0-9_-]{1,150}$/iu)).max(2).optional(),
  urlPath: z.string().max(200).regex(/^\/(?:[a-z0-9_./-]*)$/iu).optional(),
});
export type PuleBrowserDiagnostic = z.infer<typeof PuleBrowserDiagnosticSchema>;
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
