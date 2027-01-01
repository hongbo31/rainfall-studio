import { z } from "zod";
import { lyricStyleIdSchema } from "./lyric-styles";
import { maxPublicationWorks } from "./platform-config";
import { imageSelectionSchema } from "./platform-image";
import { credentialFailureMessages } from "./credential-errors";
import { coverResolutionSchema } from "./cover-handoff";

export const qishuiOrigin = "https://music.douyin.com";
export const qishuiCreateUrl = qishuiOrigin + "/studio/create";
export const qishuiPublishUrl = qishuiOrigin + "/console/publish?source=nav";
export const qishuiModels = ["Sodance v3.0", "MiniMax v2.6", "TemPolor v4.1a", "音潮 v3.0",
  "SeedMusic v1.0 preview", "TemPolor v4.0", "Sway v5.5"] as const;
export const qishuiAiVideoModels = ["modelName-aATc2D", "Seedance 2.0 Pro", "Seedance 2.0 Mini"] as const;
export const qishuiAiStudioUrl = qishuiOrigin + "/studio";
export const qishuiAiReleaseIdentityFailure = "QISHUI_AI_CANDIDATE_IDENTITY_CHANGED";
export const qishuiAiOriginalReleaseRetry = "QISHUI_AI_ORIGINAL_RELEASE_RETRY";
export const qishuiAiExportReview = "QISHUI_AI_EXPORT_REVIEW_REQUIRED";
export const qishuiAiExportResume = "QISHUI_AI_EXPORT_RESUME";
export const qishuiClassicRenameResume = "QISHUI_CLASSIC_RENAME_RESUME";
export const qishuiStudioProgressPrefix = "QISHUI_STUDIO_PROGRESS:";
export function canRetryQishuiAiRelease(reason: string | undefined, step: unknown) {
  if (step === "opening-release")
    return reason === qishuiAiReleaseIdentityFailure || reason === "QISHUI_RELEASE_ENTRY_UNAVAILABLE" ||
      reason === "QISHUI_RELEASE_ENTRY_LOADING_TIMEOUT";
  if (step === "ai-locating-release-song")
    return reason === qishuiAiReleaseIdentityFailure || reason === "QISHUI_CANDIDATE_UNAVAILABLE";
  return step === "ai-waiting-release-detail" && (reason === qishuiAiReleaseIdentityFailure ||
    reason === "QISHUI_AI_SONG_DETAIL_UNAVAILABLE" || reason === "QISHUI_AI_SONG_DETAIL_MISMATCH" ||
    reason === "QISHUI_AI_DETAIL_RELEASE_UNAVAILABLE" || reason === "QISHUI_RELEASE_ENTRY_LOADING_TIMEOUT" ||
    reason === "QISHUI_RELEASE_ENTRY_UNAVAILABLE" ||
    reason === "QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE" ||
    reason === "QISHUI_AI_CANDIDATE_PAIR_CHANGED" || reason === "QISHUI_AI_CANDIDATE_TITLE_AMBIGUOUS");
}
const qishuiExportResultWaitMinutes = 15;
export const qishuiExportResultTimeoutMs = qishuiExportResultWaitMinutes * 60_000;
const qishuiReleaseDataWaitMinutes = 15;
export const qishuiReleaseDataTimeoutMs = qishuiReleaseDataWaitMinutes * 60_000;
export const qishuiReleaseLyricsLimit = 50_000;
export function qishuiProjectIdFromUrl(value: string) {
  try {
    const url = new URL(value, qishuiOrigin);
    if (url.origin !== qishuiOrigin || url.username || url.password || !/^\/studio\/agent\/?$/u.test(url.pathname) ||
        url.searchParams.get("locate_type") !== "music_project" || !url.searchParams.get("session_id")?.trim()) return;
    const payload = JSON.parse(url.searchParams.get("locate_payload") ?? "");
    if (typeof payload?.project_id === "string") return payload.project_id.trim() || undefined;
  } catch { return; }
}
export const QishuiProjectUrlSchema = z.url().refine(value => !!qishuiProjectIdFromUrl(value), "QISHUI_PROJECT_URL_UNVERIFIED");
export const QishuiAiConversationUrlSchema = z.url().refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === qishuiOrigin && !url.username && !url.password &&
    (/^\/studio\/agent\/[^/]+\/?$/u.test(url.pathname) ||
      /^\/studio(?:\/agent)?\/?$/u.test(url.pathname) && !!url.searchParams.get("session_id")?.trim());
}, "QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
export const QishuiStudioJumpUrlSchema = z.union([QishuiProjectUrlSchema, QishuiAiConversationUrlSchema.refine(value =>
  URL.canParse(value) && new URL(value).searchParams.get("locate_type") !== "music_project")]);
export const QishuiAiPublishUrlSchema = z.url().refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === qishuiOrigin &&
      /^\/console\/complete-publish(?:-astra)?\/?$/u.test(url.pathname);
  } catch { return false; }
}, "QISHUI_AI_PUBLISH_URL_INVALID");
export const qishuiRegions = { global: "全球", china: "中国（含港澳台）", mainland: "中国大陆" } as const;
export const qishuiPromptLimit = 1000;
export const qishuiInstrumentalStyleSuffix = "\n纯音乐，无人声、无歌词。";
export const qishuiGenerationRetryableRejection = "QISHUI_GENERATION_RETRYABLE_REJECTION";
export const qishuiGenerationRetryableTimeout = "QISHUI_GENERATION_RETRYABLE_TIMEOUT";
export const qishuiReleaseRetryableCutoff = "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE";
export const qishuiReleaseWorkInfoFailed = "QISHUI_RELEASE_WORK_INFO_FAILED";
export const qishuiCanvasRetryReasons: ReadonlySet<string> = new Set([
  qishuiGenerationRetryableRejection, qishuiGenerationRetryableTimeout, qishuiReleaseRetryableCutoff, qishuiReleaseWorkInfoFailed,
]);
const account = z.strictObject({ accountId: z.uuid() });
export const QishuiStudioSettingsSchema = account.extend({
  promptTemplateId: z.uuid().nullable(),
  lyricStyleId: lyricStyleIdSchema.nullish(),
  songType: z.enum(["vocal", "instrumental"]),
  region: z.enum(["global", "china", "mainland"]),
  artistLink: z.literal("none"),
  voice: z.enum(["male", "female"]),
});
export type QishuiStudioSettings = z.infer<typeof QishuiStudioSettingsSchema>;
const styleName = z.string().trim().min(1).max(60).normalize();
const qishuiStyleCover = z.strictObject({ assetId: z.uuid(), resolution: coverResolutionSchema });
export const QishuiStyleInputSchema = QishuiStudioSettingsSchema.extend({
  templateId: z.uuid().optional(), name: styleName, cover: qishuiStyleCover.nullable().optional(),
});
export type QishuiStyleTemplate = {
  id: string; name: string; isDefault: boolean; settings: QishuiStudioSettings; cover?: z.infer<typeof qishuiStyleCover>;
};

export function resolveQishuiPlanStyle(styles: readonly QishuiStyleTemplate[], selection: {
  styleTemplateId?: string;
  promptTemplateId?: string;
}) {
  if (selection.styleTemplateId) return styles.find(style => style.id === selection.styleTemplateId);
  const defaultStyle = styles.find(style => style.isDefault);
  const legacyPromptId = selection.promptTemplateId;
  if (!legacyPromptId || defaultStyle?.settings.promptTemplateId === legacyPromptId) return defaultStyle;
  const matches = styles.filter(style => style.settings.promptTemplateId === legacyPromptId);
  if (matches.length === 1) return matches[0];
}

const aiMaterialPath = z.string().trim().min(1).max(32767);
const aiNamedMaterial = z.strictObject({
  path: aiMaterialPath,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).optional(),
});
export const QishuiAiSongSchema = z.strictObject({
  modelCategory: z.enum(["auto", "music", "video"]),
  model: z.string().trim().optional(),
  inspiration: z.string().trim().min(1).max(50_000),
  materials: z.strictObject({
    referenceImages: z.array(aiMaterialPath).max(30),
    audio: z.strictObject({ path: aiMaterialPath,
      range: z.enum(["full", "highlight1", "highlight2", "highlight3"]) }).optional(),
    characters: z.array(aiNamedMaterial).max(20),
    scenes: z.array(aiNamedMaterial).max(30),
    style: aiNamedMaterial.optional(),
  }),
}).refine(value => value.modelCategory === "auto" ? !value.model
  : value.modelCategory === "music" ? qishuiModels.includes(value.model as typeof qishuiModels[number])
    : qishuiAiVideoModels.includes(value.model as typeof qishuiAiVideoModels[number]),
  "QISHUI_AI_MODEL_INVALID");
export type QishuiAiSongInput = z.infer<typeof QishuiAiSongSchema>;

const studioInput = account.extend({
  requestId: z.uuid(),
  writingMode: z.enum(["classic", "ai"]).default("classic"),
  aiSong: QishuiAiSongSchema.optional(),
  creationMode: z.enum(["inspiration", "professional"]),
  model: z.enum(qishuiModels).optional(),
  titleA: z.string().trim().max(80).optional(),
  titleB: z.string().trim().max(80).optional(),
  coverImage: imageSelectionSchema.optional(),
  exportMode: z.enum(["mixing-mastering", "ai-mastering"]).default("mixing-mastering"),
  masteringStyle: z.enum(["standard", "powerful", "warm"]).default("standard"),
  publication: z.discriminatedUnion("platform", [
    z.strictObject({ platform: z.literal("qishui"), accountId: z.uuid().optional(), styleTemplateId: z.uuid().optional() }),
    z.strictObject({ platform: z.literal("migu"), accountId: z.uuid(), templateId: z.uuid() }),
    z.strictObject({ platform: z.literal("netease"), accountId: z.uuid(), artistId: z.uuid() }),
    z.strictObject({ platform: z.literal("fanqie"), accountId: z.uuid(), artistId: z.uuid() }),
  ]).default({ platform: "qishui" }),
  songType: z.enum(["vocal", "instrumental"]).optional(),
  voice: z.enum(["male", "female"]).optional(),
  inspiration: z.string().trim().max(qishuiPromptLimit),
  style: z.string().trim().max(qishuiPromptLimit),
  lyrics: z.string().max(2000),
});
export type QishuiStudioInput = z.infer<typeof studioInput>;
const miaoxiangCoverTarget = z.discriminatedUnion("platform", [
  z.strictObject({ platform: z.literal("migu"), accountId: z.uuid(), templateId: z.uuid() }),
  z.strictObject({ platform: z.literal("fanqie"), accountId: z.uuid(), artistId: z.uuid() }),
]);
export const QishuiStudioCoverSchema = account.extend({
  requestId: z.uuid(),
  target: miaoxiangCoverTarget,
  title: z.string().trim().min(1).max(80).optional(),
  variant: z.enum(["A", "B"]).optional(),
  image: imageSelectionSchema,
  prompt: z.string().trim().min(1).max(1000),
});
export const QishuiStudioExportArchiveSchema = z.strictObject({
  accountId: z.uuid(),
  target: z.discriminatedUnion("platform", [
    ...miaoxiangCoverTarget.options,
    z.strictObject({ platform: z.literal("netease"), accountId: z.uuid(), artistId: z.uuid() }),
  ]),
  variant: z.enum(["A", "B"]),
  title: z.string().trim().min(1).max(80),
  sourceFile: z.string().min(1).max(32767),
  lyrics: z.string().max(50_000).optional(),
  requestId: z.uuid().optional(),
  strictRequestId: z.uuid().optional(),
  coverBase64: z.string().min(1).max(40_000_000).optional(),
}).refine(input => !!input.strictRequestId || input.target.platform === "netease" || (input.lyrics?.length ?? 0) <= 2000);
const releaseRun = account.extend({ requestId: z.uuid(), releaseLyrics: z.string().max(qishuiReleaseLyricsLimit).optional() });
const confirmAuthorization = z.literal(true).optional();
const releaseWritingMode = z.enum(["classic", "ai"]);
export const QishuiProjectReleaseInputSchema = account.extend({
  publicationAccountId: z.uuid(), projectUrl: QishuiProjectUrlSchema, writingMode: releaseWritingMode,
  releaseLyrics: releaseRun.shape.releaseLyrics, confirmAuthorization,
});
export type QishuiProjectReleaseInput = z.infer<typeof QishuiProjectReleaseInputSchema>;
export const QishuiReleaseFailureSchema = account.extend({
  requestId: z.uuid(), publicationAccountId: z.uuid().optional(), writingMode: releaseWritingMode,
  projectUrl: QishuiProjectUrlSchema.optional(), conversationUrl: QishuiAiConversationUrlSchema.optional(),
  releaseLyrics: releaseRun.shape.releaseLyrics,
  at: z.iso.datetime(), title: z.string().optional(), step: z.string(), reason: z.string(),
  screenshotId: z.uuid().optional(),
  screenshotReason: z.string().max(48).optional(),
});
export type QishuiReleaseFailure = z.infer<typeof QishuiReleaseFailureSchema>;

export const qishuiStudioSchemas = {
  "qishui.studio.settings": account,
  "qishui.studio.save": QishuiStudioSettingsSchema,
  "qishui.studio.styles.list": account,
  "qishui.studio.generated.list": account,
  "qishui.studio.styles.save": QishuiStyleInputSchema,
  "qishui.studio.start": studioInput,
  "qishui.studio.status": account.extend({ requestId: z.uuid().optional() }),
  "qishui.studio.stop": account.extend({ requestId: z.uuid() }),
  "qishui.studio.openRun": account.extend({ requestId: z.uuid() }),
  "qishui.studio.authorize": account.extend({ requestId: z.uuid(), confirmed: z.literal(true) }),
  "qishui.studio.releaseCandidate": releaseRun.extend({ publicationAccountId: z.uuid().optional(), confirmAuthorization }),
  "qishui.studio.releaseConversation": releaseRun.extend({
    publicationAccountId: z.uuid(), conversationUrl: QishuiStudioJumpUrlSchema, confirmAuthorization,
  }),
  "qishui.studio.releaseProject": QishuiProjectReleaseInputSchema,
  "qishui.studio.releaseFailures": z.strictObject({}),
  "qishui.studio.cover.generate": QishuiStudioCoverSchema,
  "qishui.studio.export.archive": QishuiStudioExportArchiveSchema,
};
export type QishuiStudioRun = {
  requestId: string;
  state: "running" | "candidate_ready" | "authorization" | "completed" | "failed" | "stopped" | "unknown";
  step: string;
  title?: string;
  candidateId?: string;
  alternateCandidateId?: string;
  reason?: string;
  warnings?: string[];
  terms?: string;
  screenshotId?: string;
  screenshotReason?: string;
  releaseUrl?: string;
  projectUrl?: string;
  conversationUrl?: string;
  sourcePromptTemplateId?: string | null;
  alternateTitle?: string;
  aiCandidateDurations?: readonly [string, string];
  releaseCanResume?: boolean;
  aiExport?: QishuiAiExport;
  exportProgress?: z.infer<typeof QishuiAiExportProgressSchema>;
  exportCanResume?: boolean;
  exportIssue?: string;
};
export const QishuiAiExportStateSchema = z.enum(["missing", "requested", "downloaded", "archiving", "archived"]);
export const QishuiAiExportProgressSchema = z.tuple([QishuiAiExportStateSchema, QishuiAiExportStateSchema]);
const exportCandidate = z.strictObject({
  messageId: z.string().min(1).max(300), ordinal: z.union([z.literal(0), z.literal(1)]),
  title: z.string().min(1).max(200), duration: z.string().max(24).optional(),
  lyricsMessageId: z.string().max(300).optional(),
});
const exportArtifact = z.strictObject({
  token: z.uuid(), extension: z.enum(["mp3", "wav", "m4a", "flac", "aac", "ogg"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u), lyrics: z.string().trim().min(1).max(qishuiReleaseLyricsLimit),
});
const exportVersion = z.strictObject({
  candidate: exportCandidate, title: z.string().trim().min(1).max(200),
  state: QishuiAiExportStateSchema, artifact: exportArtifact.optional(),
}).refine(value => Boolean(value.artifact) === ["downloaded", "archiving", "archived"].includes(value.state));
export const QishuiAiExportSchema = z.tuple([exportVersion, exportVersion]).refine(([a, b]) =>
  a.candidate.ordinal === 0 && b.candidate.ordinal === 1 && a.candidate.messageId === b.candidate.messageId &&
  (![a, b].some(entry => entry.state === "archiving" || entry.state === "archived") ||
    [a, b].every(entry => entry.artifact)), "QISHUI_AI_EXPORT_CHECKPOINT_INVALID");
export type QishuiAiExport = z.infer<typeof QishuiAiExportSchema>;
export const qishuiAiExportCanResume = (exports?: QishuiAiExport) =>
  !!exports && exports.every(entry => entry.state !== "requested" && entry.state !== "archiving");
export function qishuiAiArchiveSourceFailed(issue: unknown, progress: unknown) {
  if (issue !== "DOWNLOAD_SOURCE_INVALID") return false;
  const states = QishuiAiExportProgressSchema.safeParse(progress).data;
  return states?.[0] === "archiving" && states[1] === "downloaded" || states?.[0] === "archived" && states[1] === "archiving";
}
export type QishuiStudioReleaseSource = {
  requestId: string;
  accountId: string;
  title: string;
  candidateId: string;
  at: string;
  writingMode: "classic" | "ai";
  conversationUrl?: string;
  projectUrl?: string;
};
const qishuiStudioWarningLabels: Record<string, string> = {
  ...credentialFailureMessages,
  QISHUI_AI_MODEL_FALLBACK_AUTO: "指定音乐模型暂不可用，本次已切换到妙响自动选模型",
  AI_LYRICS_UNAVAILABLE_A: "第一首歌词未能从本次对话读取，请在官网核对并补存",
  AI_LYRICS_UNAVAILABLE_B: "第二首歌词未能从本次对话读取，请在官网核对并补存",
  QISHUI_COVER_ARCHIVE_FAILED: "封面处理未完成",
  QISHUI_COVER_CONFIGURATION_INVALID: "封面配置字段不完整或格式无效，请重新选择图像渠道和模型",
  QISHUI_COVER_STEP_FAILED: "封面处理遇到未分类错误，请检查图像渠道配置、封面分辨率和下载目录",
  QISHUI_EXPORT_CHECKPOINT_FAILED: "执行记录同步未完成",
  QISHUI_PROJECT_CLEANUP_UNVERIFIED: "工程清理未完成，请到妙响的「工程文件」核对剩余工程及发行链接",
  REVISION_CONFLICT: "所选图像渠道配置已更新，请刷新计划并重新选择渠道和模型",
  PROFILE_NOT_FOUND: "所选图像渠道配置不存在，请重新选择",
  CREDENTIAL_NOT_CONFIGURED: "所选图像渠道尚未配置可用 API Key",
  IMAGE_PROFILE_REQUIRED: "所选图像渠道或模型不可用，请重新选择",
  IMAGE_TRANSPORT_UNAVAILABLE: "图像生成连接暂不可用",
  QISHUI_STUDIO_RUN_CHANGED: "妙响执行记录已变化，封面请求与当前歌曲不匹配",
  QISHUI_STUDIO_CHECKPOINT_CHANGED: "妙响执行检查点与本次歌曲不匹配，请刷新后重新配置计划",
  PRODUCTION_REQUIRED: "当前运行环境无法调用真实图像服务",
  HTTP_TIMEOUT: "图像服务超时",
  HTTP_CONNECT_TIMEOUT: "连接图像服务超时",
  HTTP_DNS_FAILED: "图像服务域名解析失败",
  HTTP_TLS_FAILED: "图像服务安全连接失败",
  IMAGE_HTTP_401: "图像服务认证失败",
  IMAGE_HTTP_402: "图像服务额度不足",
  IMAGE_HTTP_403: "图像服务权限不足",
  IMAGE_HTTP_429: "图像服务限流",
  IMAGE_DOWNLOAD_FAILED: "封面下载失败",
  IMAGE_DIMENSIONS: "封面尺寸无效",
  IMAGE_RESPONSE_INVALID: "图像服务返回无效内容",
  IMAGE_OUTCOME_UNKNOWN: "封面结果待核对",
  DOWNLOAD_WRITE_FAILED: "封面写入目录失败",
  DOWNLOAD_ROOT_REQUIRED: "未设置下载目录",
  DOWNLOAD_ROOT_UNAVAILABLE: "下载目录不可用",
};
export function qishuiStudioWarningMessage(warnings: string[]) {
  const modelDetails: string[] = [];
  const coverDetails: string[] = [];
  const otherDetails: string[] = [];
  for (const warning of warnings) {
    const separator = warning.indexOf(":");
    const variant = separator >= 0 ? warning.slice(0, separator) : "";
    const code = separator >= 0 ? warning.slice(separator + 1) : warning;
    const version = variant === "A" ? "歌名一" : variant === "B" ? "歌名二" : undefined;
    if (code === "QISHUI_AI_MODEL_FALLBACK_AUTO") {
      modelDetails.push(qishuiStudioWarningLabels[code] + "。");
    } else if (version || code.startsWith("IMAGE_") || code.startsWith("HTTP_") || code.startsWith("DOWNLOAD_")) {
      coverDetails.push(`${version ? `${version}封面：` : "封面："}${qishuiStudioWarningLabels[code] ?? code}`);
    } else {
      otherDetails.push(qishuiStudioWarningLabels[code] ?? code);
    }
  }
  return [
    ...modelDetails,
    ...(coverDetails.length ? [`音频和歌词已保存，但${coverDetails.join("；")}。请检查封面文件或图像配置。`] : []),
    ...otherDetails.map(detail => `歌曲文件已保存，但${detail}。请刷新执行记录核对状态。`),
  ].join(" ");
}
export const QishuiStudioCheckpointSchema = account.extend({
  requestId: z.uuid(),
  phase: z.enum(["generating", "generated", "classic-instrumental-ready", "conversation-ready", "exporting", "exported", "releasing", "submitting", "reviewing"]),
  publication: studioInput.shape.publication.default({ platform: "qishui" }),
  exportVariant: z.enum(["A", "B"]).optional(),
  exportScreenshotId: z.uuid().optional(),
  exportScreenshotReason: z.string().max(48).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  candidateId: z.string().regex(/^\d+_\d{1,30}$/u).optional(),
  alternateCandidateId: z.string().regex(/^\d+_\d{1,30}$/u).optional(),
  cutoffCandidateId: z.string().regex(/^\d+_\d{1,30}$/u).optional(),
  releaseUrl: QishuiAiPublishUrlSchema.optional(),
  projectUrl: QishuiProjectUrlSchema.optional(),
  conversationUrl: QishuiAiConversationUrlSchema.optional(),
  alternateTitle: z.string().trim().min(1).max(200).optional(),
  aiCandidateDurations: z.tuple([z.string().regex(/^(?:\d+:)?\d+:\d{2}$/u), z.string().regex(/^(?:\d+:)?\d+:\d{2}$/u)]).optional(),
  aiExport: QishuiAiExportSchema.optional(),
  manualProject: z.literal(true).optional(),
  promptTemplateId: z.uuid().nullable(),
  promptEngine: z.string().optional(),
  at: z.iso.datetime(),
});
export type QishuiStudioCheckpoint = z.infer<typeof QishuiStudioCheckpointSchema>;

export const qishuiStudioCreationErrors = {
  QISHUI_EXPORT_RENAME_UNVERIFIED: "候选已生成，音轨完整名称待核对，请检查原任务，避免重复生成。",
  QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED: "无法核对原批次的两首候选，请在原账号检查作品库。",
  QISHUI_AI_MODEL_CONTROL_UNAVAILABLE: "妙响写歌区未找到可用的「选择模型」按钮。",
  QISHUI_AI_MODEL_PANEL_UNAVAILABLE: "妙响模型面板暂未就绪，请查看官网窗口。",
  QISHUI_AI_MODEL_AUTO_CONTROL_UNAVAILABLE: "无法确认妙响是否已启用音乐自动选模，请检查「模型选择」中的音乐状态。创作请求未发送。",
  QISHUI_AI_MODEL_CATEGORY_UNAVAILABLE: "妙响模型面板未显示所选类别。",
  QISHUI_AI_MODEL_UNAVAILABLE: "妙响模型列表未显示指定型号。",
  QISHUI_AI_MODEL_SELECTION_UNVERIFIED: "妙响未确认选中的模型，创作请求未发送。",
  QISHUI_PROJECT_TAB_UNAVAILABLE: "资产页未能打开「工程文件」标签。",
  QISHUI_PROJECT_LIST_UNAVAILABLE: "工程列表未能载入，未执行删除。",
  QISHUI_PROJECT_MORE_UNAVAILABLE: "当前工程的更多操作按钮不可点击。",
  QISHUI_PROJECT_DELETE_MENU_UNAVAILABLE: "未从本次展开的菜单核实「删除」操作。",
  QISHUI_PROJECT_DELETE_CONFIRM_UNAVAILABLE: "未从本次工程文件删除弹窗核实「删除」或「确定」按钮。",
  QISHUI_PROJECT_DELETE_RECEIPT_UNKNOWN: "已确认删除，未能核实当前工程已从列表移除。",
  QISHUI_AI_RELEASE_LINK_BLOCKED: "AI 回复中的发行链接不可点击，请核对本次发行入口。",
  QISHUI_RELEASE_RECEIPT_UNKNOWN: "已点击发布，暂未核实到审核回执。请在官网核对本次作品状态。",
  QISHUI_RELEASE_REVIEW_LOGIN_REQUIRED: "已点击发布，汽水在等待审核回执时要求重新登录本次发布账号。请在本次官网窗口登录后核对作品状态。",
  QISHUI_RELEASE_REVIEW_PAGE_ERROR: "已点击发布，汽水页面随后报错。请查看失败截图并核对官网作品状态。",
  QISHUI_RELEASE_LYRICS_REQUIRED: "汽水要求补填歌词。请选择汽水发布节点的上游歌词来源，并确认本次作词结果中有歌词。",
  QISHUI_RELEASE_LYRICS_TOO_LONG: "本次歌词超过汽水歌词输入框的字数上限。",
  QISHUI_RELEASE_LYRICS_FIELD_UNAVAILABLE: "未能在本首歌曲的歌词框填写并核对歌词。",
  QISHUI_RELEASE_COVER_FILE_PICKER_OPENED: "官网打开了本地选图窗口，智能封面界面未打开。",
  QISHUI_RELEASE_COVER_ENTRY_UNAVAILABLE: "未能打开本首歌曲的智能封面入口。",
  QISHUI_RELEASE_COVER_NOTICE_UNAVAILABLE: "未能确认汽水智能封面的使用须知。",
  QISHUI_RELEASE_COVER_PROMPT_UNAVAILABLE: "未能填写智能封面的内容描述。",
  QISHUI_RELEASE_COVER_GENERATE_UNAVAILABLE: "未能点击「一键生成封面」。",
  QISHUI_RELEASE_COVER_RESULT_TIMEOUT: "等待智能封面生成超时，未出现「使用封面」。",
  QISHUI_RELEASE_COVER_CONFIRM_UNAVAILABLE: "未能点击「确定使用」。",
  QISHUI_RELEASE_COVER_UPLOAD_UNVERIFIED: "未确认新封面上传完成，发布流程暂停。",
  QISHUI_RELEASE_COVER_UPLOAD_RETRY_EXHAUSTED: "专辑封面已重试上传 3 次，官网仍显示失败。",
  QISHUI_RELEASE_COVER_UPLOAD_RETRY_UNAVAILABLE: "专辑封面的「重试」暂不可点击。",
  QISHUI_RELEASE_DATA_TIMEOUT: `发行页、完整版音频或抖音音频片段在 ${qishuiReleaseDataWaitMinutes} 分钟内未就绪，请查看官网窗口。`,
  QISHUI_RELEASE_AUDIO_NOT_READY: "发布前音频上传状态发生变化，请等待完整版音频和音频片段全部上传完成。",
  QISHUI_RELEASE_CLIP_RETRY_UNAVAILABLE: "音频片段上传失败，无法确认本曲的重试按钮。",
  QISHUI_RELEASE_CLIP_RETRY_EXHAUSTED: "音频片段重试 3 次后，官网仍显示上传高光片段失败。",
  QISHUI_RELEASE_MATERIALS_UNVERIFIED: "补填后汽水仍提示缺少歌词或封面，请核对发布页。",
  QISHUI_RELEASE_SONG_FORM_UNAVAILABLE: "无法展开「上传歌曲」并核对必填项，请查看官网窗口。",
  QISHUI_PROJECT_URL_UNVERIFIED: "作品已导出，但浏览器地址栏未出现可定位本次工程的完整地址。",
  QISHUI_AI_CONVERSATION_URL_UNVERIFIED: "歌曲已生成，但汽水尚未给出可用于接续的对话地址。请在原页面核对本次对话。",
  QISHUI_RELEASE_LINK_INVALID: "跳转链接须为本次任务的妙响工程或对话地址，请核对所选上游字段。",
  QISHUI_RELEASE_BROWSER_SCOPE_CHANGED: "已无法核实本次编辑器的浏览器会话，发行窗口尚未打开。",
  QISHUI_RELEASE_SOURCE_INVALID: "请选择汽水发行节点可用的上游结果。",
  QISHUI_AI_CANDIDATE_IDENTITY_CHANGED: "定位到的歌曲与本次生成记录不一致，请核对妙响对话。",
  QISHUI_AI_ORIGINAL_RELEASE_RETRY: "正在从原妙响对话核对歌曲并继续发行。",
  QISHUI_AI_EXPORT_REVIEW_REQUIRED: "已生成，导出待核对",
  QISHUI_AI_EXPORT_RESUME: "正在接续原任务导出",
  QISHUI_AI_EXPORT_STAGING_INVALID: "已保存的导出材料缺失或内容已改变，请核对原任务。",
  QISHUI_AI_ORIGINAL_RELEASE_MISSING: "找不到本次已生成歌曲的核对记录，请打开原妙响对话查看。",
  QISHUI_AI_CANDIDATE_MESSAGE_UNAVAILABLE: "歌曲已生成，但未能在当前对话中定位本轮回复。请打开官网窗口核对原任务。",
  QISHUI_AI_RETURN_TO_SONG_LIST_FAILED: "第一首已导出，但返回此前生成的歌曲列表失败；第二首尚未开始导出，请检查网络或官网窗口后继续。",
  QISHUI_AI_CANDIDATE_PAIR_CHANGED: "找到了本轮回复，但两首歌曲卡片未完整显示。请在原对话核对歌曲。",
  QISHUI_AI_SONG_DETAIL_UNAVAILABLE: "歌曲已生成，但未等到本首歌的详情面板。",
  QISHUI_AI_SONG_DETAIL_MISMATCH: "歌曲已生成，但右侧详情仍未显示本次选中的版本。",
  QISHUI_AI_DETAIL_RELEASE_UNAVAILABLE: "已确认本次歌曲详情，但底部「发行全曲」暂不可操作。",
  QISHUI_RELEASE_ENTRY_LOADING_TIMEOUT: "歌曲详情或「发行全曲」按钮在 60 秒内未加载就绪，尚未点击发行。",
  QISHUI_AI_DETAIL_EDITOR_UNAVAILABLE: "本首歌详情中的「编辑器」按钮不可用。",
  QISHUI_AI_EDITOR_START_UNAVAILABLE: "点击「编辑器」后，未等到打开确认或音轨界面。",
  QISHUI_EDITOR_SWITCH_CONFIRMATION_AMBIGUOUS: "无法唯一确认「保存并打开」按钮。请查看官网编辑器窗口。",
  QISHUI_ARCHIVE_LYRICS_REQUIRED: "未取得本首歌的完整歌词，不能保存为完整的歌曲文件包。",
  QISHUI_ARCHIVE_AUDIO_INVALID: "下载文件无法识别为有效音频。请核对本首歌的导出结果。",
  QISHUI_ARCHIVE_COVER_REQUIRED: "本首歌没有可以保存的封面。请检查风格模板及封面配置。",
  QISHUI_ARCHIVE_COVER_PROFILE_REQUIRED: "风格模板要求生成封面，请为本计划配置图像渠道和模型。",
  FFPROBE_MISSING: "缺少音频校验工具，无法验证下载文件。",
  QISHUI_GENERATE_UNAVAILABLE: "汽水官网没有显示可用的生成按钮；请核对创作模式、模型、输入内容和页面提示。",
  QISHUI_GENERATE_BUTTON_OBSCURED: "汽水生成按钮滚动到视口后，按钮内部仍未找到安全点击位置；可能被页面浮层遮挡。本次未提交，请关闭遮挡内容后重试。",
  QISHUI_GENERATE_BUTTON_NOT_ACTIONABLE: "汽水生成按钮可见，但页面变化期间未能通过安全点击检查；可能有悬停动画、位置变化或浮层拦截。本次未提交，请查看失败截图后重试。",
  [qishuiGenerationRetryableRejection]: "妙响明确提示本次歌曲生成失败。系统会从画布作词节点重新生成，再提交妙响；最多自动重试 3 次。",
  [qishuiGenerationRetryableTimeout]: "妙响生成超时，复查后仍未确认候选歌曲。当前歌曲按画布规则最多补跑 3 次。",
  [qishuiReleaseRetryableCutoff]: "汽水拒绝发布，提示音频结尾有明显截断感。当前歌曲的画布最多自动重跑 3 次。",
  QISHUI_RELEASE_SUBMITTED_AUDIO_CUTOFF: "汽水已拒绝这首歌，请调整音频结尾的淡出效果后再上传。",
  QISHUI_RELEASE_ALTERNATE_CANDIDATE_UNAVAILABLE: "汽水提示结尾截断，未能核实同批第二首，请在妙响核对。",
  [qishuiReleaseWorkInfoFailed]: "汽水发布页提示作品信息获取失败。计划中的当前歌曲最多自动重跑 3 次。",
  QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED: "汽水官网拒绝了本次创作描述：描述暂不支持生成。请调整风格描述或歌词后再执行。",
  QISHUI_GENERATION_REJECTED: "汽水官网提示歌曲生成失败；请查看失败截图中的官网提示，调整内容后再执行。",
  QISHUI_GENERATION_AMBIGUOUS: "汽水已收到生成操作，但页面候选无法确认本次生成的两首歌曲。请在官网核对结果，不要重复提交。",
  QISHUI_GENERATION_START_UNCONFIRMED: "汽水生成操作后，页面未确认出现生成中状态或失败提示。请在官网核对原任务，不要重复提交。",
  QISHUI_GENERATION_ALREADY_RUNNING: "汽水账号当时已有歌曲正在生成，本轮尚未提交。",
  QISHUI_GENERATION_WAITING_EXISTING: "正在等待汽水账号已有歌曲生成结束",
  QISHUI_STUDIO_WAITING_ACCOUNT: "正在等待同账号的歌曲列表或工程文件可用",
  QISHUI_GENERATION_WAITING_IDENTITY: "浏览器已打开，等待同账号共享歌曲列表或工程清理就绪",
  QISHUI_RELEASE_WAITING_ACCOUNT: "本轮歌曲已生成，等待同账号的发布流程可用",
  QISHUI_GENERATION_EXISTING_TIMEOUT: "等待汽水账号已有歌曲生成结束超时，本轮尚未提交。请查看官网生成进度。",
  QISHUI_GENERATION_REFRESHING: "汽水明确拒绝了本轮创作，正在刷新创作页",
  QISHUI_GENERATION_RECHECKING: "妙响生成超时，正在刷新并核对本次候选歌曲",
  QISHUI_GENERATION_RETRY_REFRESH_FAILED: "汽水明确拒绝了本轮创作。创作页刷新失败，画布重跑已暂停。",
  QISHUI_GENERATION_TIMEOUT_RECHECK_FAILED: "妙响生成超时，刷新创作页失败。请核对原任务。",
  QISHUI_GENERATION_CANDIDATES_UNCONFIRMED: "汽水生成状态已出现，但进度结束后仍未能读取本次两首歌曲。请在官网核对原任务，不要重复提交。",
  QISHUI_GENERATION_TIMEOUT: "汽水已收到生成操作，但 15 分钟内没有确认本次候选歌曲。请在官网核对原任务，不要重复提交。",
  QISHUI_GENERATION_NOTICE_DISMISS_FAILED: "汽水官网显示生成失败，但未能关闭所有失败提示；本次没有自动重试，请查看官网窗口。",
  QISHUI_STUDIO_LOGIN_REQUIRED: "汽水页面显示当前账号未登录或需要登录后创作；请先在该账号的汽水专属窗口完成登录，再重新运行。",
  QISHUI_STUDIO_PAGE_LOADING_TIMEOUT: "汽水创作页在 25 秒内仍未完成加载；请检查官网窗口和网络连接后重试。",
  QISHUI_STUDIO_CREATION_ENTRY_MISSING: "已打开汽水官网，但没有找到创作入口；页面结构可能已变化，请查看本次失败截图。",
  QISHUI_STUDIO_CREATION_ENTRY_CLICK_FAILED: "找到汽水创作入口，但入口不可点击；可能被弹窗遮挡或官网控件已变化，请查看失败截图。",
  QISHUI_STUDIO_CREATION_ENTRY_AMBIGUOUS: "汽水页面出现多个创作入口，无法安全确定操作目标；请查看本次失败截图。",
  QISHUI_STUDIO_CREATION_PANEL_TIMEOUT: "汽水创作入口已识别，但创作模式面板在 25 秒内没有打开；请查看官网窗口和失败截图。",
  QISHUI_STUDIO_CREATION_PANEL_AMBIGUOUS: "汽水页面出现多个创作模式面板，无法安全确定操作目标；请查看本次失败截图。",
  QISHUI_STUDIO_PAGE_CHANGED: "自动化页面已离开汽水创作台，操作已停止；请确认汽水专属窗口仍停留在创作页后重试。",
  // Keep this message for older saved runs; new executions use the specific reasons above.
  QISHUI_STUDIO_LOGIN_OR_PAGE_REQUIRED: "未能识别汽水登录状态或创作入口；请查看历史执行截图和日志。",
  QISHUI_STUDIO_MODE_UNAVAILABLE: "未能在汽水官网切换到所选创作模式",
  QISHUI_STUDIO_INSPIRATION_UNVERIFIED: "未能确认汽水官网已写入完整的灵感内容",
  QISHUI_STUDIO_PURE_MUSIC_UNVERIFIED: "未能确认汽水官网的纯音乐开关已切换",
  QISHUI_STUDIO_LYRICS_UNVERIFIED: "未能确认汽水官网已写入完整的歌词",
  QISHUI_STUDIO_STYLE_UNVERIFIED: "未能确认汽水官网已写入完整的风格描述",
  QISHUI_STUDIO_VOICE_UNVERIFIED: "未能确认汽水官网已选中配置的人声性别",
  QISHUI_AI_EXPORT_DIALOG_UNAVAILABLE: "歌曲已生成，但执行器未识别导出设置窗口。请查看本次官网窗口或失败截图。",
  QISHUI_EXPORT_DIALOG_OPEN_TIMEOUT: "点击编辑器的发布按钮后，未识别到本次导出设置窗口。请查看官网窗口或失败截图。",
  QISHUI_EXPORT_DIALOG_AMBIGUOUS: "汽水页面出现多个弹窗，无法确认哪个是本次导出窗口；请关闭多余弹窗后重试。",
  QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE: "导出窗口已打开，但设置仍未就绪。请查看步骤日志中的具体控件。",
  QISHUI_EXPORT_DIALOG_TITLE_UNAVAILABLE: "导出窗口已识别，但未找到“导出”标题；请查看失败截图确认页面变化。",
  QISHUI_EXPORT_SONG_NAME_FIELD_UNAVAILABLE: "导出窗口已打开，但没有找到歌曲名输入框；请查看失败截图确认页面变化。",
  QISHUI_EXPORT_CONFIRM_BUTTON_UNAVAILABLE: "导出设置已填写，但未找到确认导出按钮；请查看失败截图确认页面变化。",
  QISHUI_EXPORT_DIALOG_UNAVAILABLE: "旧版检测未能通过对话框名称识别导出窗口；请查看失败截图，升级后可由导出窗口结构定位。",
  QISHUI_EXPORT_STYLE_UNAVAILABLE: "旧版检测按普通按钮查找母带风格失败；官网实际将风格选项呈现为单选项，请升级后重试原执行。",
  QISHUI_EXPORT_STYLE_SECTION_UNAVAILABLE: "导出窗口已打开，但母带风格区域没有出现；请确认所选导出模式支持母带风格。",
  QISHUI_EXPORT_STYLE_GROUP_UNAVAILABLE: "已找到母带风格区域，但没有找到风格单选组；官网控件结构可能已变化。",
  QISHUI_EXPORT_STYLE_OPTION_UNAVAILABLE: "母带风格单选组已显示，但所选风格选项不可用；请确认该导出模式支持此风格。",
  QISHUI_EXPORT_STYLE_SELECTION_UNVERIFIED: "已点击所选母带风格，但官网没有确认其已选中；请查看失败截图后重试。",
  QISHUI_EXPORT_PREPARATION_NOT_STARTED: "已点击导出，但官网仍未显示进度或成功回执；请在官网核对结果，勿重新生成歌曲。",
  QISHUI_EXPORT_RESULT_TIMEOUT: `已等待导出 ${qishuiExportResultWaitMinutes} 分钟，弹窗仍未出现“下载作品”。请在官网核对本次导出结果。`,
  QISHUI_EXPORT_CLICK_NOT_ACCEPTED: "已点击导出两次，但未观察到提交请求或页面变化；请检查汽水窗口，勿重新生成歌曲。",
  QISHUI_EXPORT_PREPARATION_TIMEOUT: "多次确认导出后，汽水仍未结束“导出准备中”；系统已自动重试 3 次，请检查汽水窗口。",
  QISHUI_EXPORT_REPLY_TIMEOUT: "汽水多次未返回导出成功消息；系统已自动重试 3 次，请检查官网窗口和执行截图。",
  QISHUI_EXPORT_CARD_UNAVAILABLE: "汽水多次返回导出消息但没有出现作品下载卡片；系统已自动重试 3 次，请检查页面。",
  QISHUI_EXPORT_RETRY_BUTTON_UNAVAILABLE: "官网显示导出失败或中断，但当前作品的重试按钮未出现、不可点击或无法唯一确认。",
  QISHUI_EXPORT_RETRY_EXHAUSTED: "官网多次导出失败，请打开原工程核对导出结果。",
  QISHUI_EXPORT_RECOVERY_UNVERIFIED: "无法核实原工程、分轨或导出状态，已暂停。请打开原工程核对。",
  QISHUI_EXPORT_RETRY_UNCONFIRMED: "官网未确认本次导出重试，页面仍停在失败状态。请核对本次导出。",
  QISHUI_EXPORT_FAILED_CARD: "汽水明确返回“导出失败，请重试”。请在官网核对本次导出。",
  QISHUI_EXPORT_CARD_TITLE_MISMATCH: "汽水返回的作品卡片歌名与本次导出歌名不一致；为避免下载错误作品，流程已停止。",
  QISHUI_EXPORT_CARD_AMBIGUOUS: "找到多张符合本次导出的作品卡片，请在官网核对。",
  QISHUI_EDITOR_ISSUE_CARD_UNAVAILABLE: "导出弹窗已关闭，但未找到本次导出的作品卡片。",
  QISHUI_EDITOR_ISSUE_MENU_UNAVAILABLE: "作品已导出，但未能打开本次作品的「更多操作」菜单。请在官网核对发行入口。",
  QISHUI_AI_RELEASE_LINK_AMBIGUOUS: "AI 回复出现多个发行链接，请在官网核对本次作品。",
  QISHUI_AI_RELEASE_LINK_UNVERIFIED: "点击“发行歌曲”后，未从本次 AI 回复核实该作品的发行链接。",
  QISHUI_AI_RELEASE_ENTRY_UNAVAILABLE: "未能从本次导出作品的更多菜单找到“发行歌曲”。",
  QISHUI_EXPORT_DOWNLOAD_UNAVAILABLE: "已找到本次歌曲的作品卡片，但其中没有出现 aria-label 为“下载作品”的下载按钮；汽水页面控件可能已变化。",
  QISHUI_EXPORT_CONVERSATION_UNAVAILABLE: "汽水创作页没有唯一的活动对话区域，无法安全确认本次导出消息；请检查页面布局是否变化。",
  QISHUI_EXPORT_DOWNLOAD_BUTTON_BLOCKED: "已找到工程文件导出卡片的下载按钮，但按钮被遮挡或页面布局变化，无法确认安全点击位置；请查看失败截图。",
  QISHUI_EXPORT_DOWNLOAD_CLICK_FAILED: "已找到工程文件导出卡片的下载按钮，但浏览器未能完成点击；页面可能正在变化或按钮被拦截，请查看失败截图。",
  QISHUI_EXPORT_DOWNLOAD_SOURCE_UNVERIFIED: "歌曲已导出，页面跳转后未能确认本次下载。请在汽水原作品的导出结果中补下载缺失版本。",
  QISHUI_EXPORT_DOWNLOAD_TIMEOUT: "已点击汽水的下载作品，但 15 分钟内浏览器没有交付音频文件。",
  QISHUI_EXPORT_DOWNLOAD_INTERRUPTED: "官网已导出，本次浏览器下载被中断。",
  QISHUI_EXPORT_DOWNLOAD_EMPTY: "官网已导出，但浏览器收到的文件为空。",
  QISHUI_EXPORT_DOWNLOAD_RETRY_EXHAUSTED: "官网已导出，同一作品下载三次后仍未收到完整音频。",
  QISHUI_EXPORT_DOWNLOAD_SAVE_FAILED: "音频已接收，但无法保存到本机临时目录。",
  QISHUI_EXPORT_DOWNLOAD_PAGE_CLOSED: "接收音频前，官网导出窗口已关闭。",
  QISHUI_EXPORT_RETURN_TO_CREATE_FAILED: "第一首已下载，但返回汽水创作页时页面导航失败；第二首尚未开始导出，请检查窗口后再继续。",
  QISHUI_EXPORT_SECOND_CANDIDATE_UNAVAILABLE: "已返回汽水创作页，但 2 分钟内没有重新加载出第二首候选歌曲；第二首尚未导出。",
  QISHUI_EXPORT_ARCHIVE_FIRST_FAILED: "两首候选的下载流程已完成，但第一首写入本地发布目录失败；请检查下载目录和磁盘空间。",
  QISHUI_EXPORT_ARCHIVE_SECOND_FAILED: "两首候选的下载流程已完成，但第二首写入本地发布目录失败；请检查下载目录和磁盘空间。",
  QISHUI_EXPORT_CHECKPOINT_FAILED: "两首歌曲已保存；执行记录同步未完成，请刷新计划详情核对状态。",
  QISHUI_EXPORT_EDITOR_ENTRY_TIMEOUT: "歌曲已生成，未能打开原候选歌曲的「编辑器」入口。请查看平台操作明细和失败截图。",
  QISHUI_EDITOR_OPEN_UNCONFIRMED: "点击「编辑器」后未确认进入本次歌曲的编辑器。请查看平台操作明细和失败截图。",
  QISHUI_EDITOR_PROJECT_LIMIT: "官网提示工程数量过多。请在妙响整理工程后，从原歌曲继续。",
  QISHUI_EXPORT_EDITOR_TIMEOUT: "已尝试打开本次歌曲，仍未确认编辑器加载了原音轨。",
  QISHUI_EDITOR_SOURCE_LOAD_TIMEOUT: "已进入编辑器，但未确认本首歌的原音轨加载完成。",
  QISHUI_EDITOR_SOURCE_EMPTY: "官网打开了空工程。重新打开本次原候选后仍未加载源轨。",
  QISHUI_EDITOR_SWITCH_CONFIRMATION_UNAVAILABLE: "官网已显示切换编辑器的确认框，未能点击「保存并打开」。",
  QISHUI_AI_EDITOR_LOAD_TIMEOUT: "AI 写歌的原候选已生成，未能确认编辑器加载了本次音轨。",
  QISHUI_CLASSIC_SPLIT_TIMEOUT: "音轨分离在刷新重试 3 次后仍未完成；已保留生成歌曲，请在官网核对编辑器状态。",
  QISHUI_CLASSIC_SPLIT_CANDIDATE_UNAVAILABLE: "刷新后未能重新定位本次候选歌曲，已停止以避免处理其他作品。",
  QISHUI_CLASSIC_SPLIT_EDITOR_UNAVAILABLE: "本次歌曲的编辑器或音轨尚未就绪，已停止音轨分离；请查看失败截图。",
  QISHUI_AI_SOURCE_TRACK_AMBIGUOUS: "编辑器中未找到唯一的原音轨，已停止音轨分离。",
  QISHUI_AI_SOURCE_TRACK_UNAVAILABLE: "当前工程尚未加载原音轨，重新打开原候选后仍未就绪。",
  QISHUI_AI_TRACK_CANVAS_AMBIGUOUS: "编辑器中未找到唯一可见的波形区域，已停止音轨分离。",
  QISHUI_AI_TRACK_CANVAS_UNAVAILABLE: "当前源轨波形尚未加载，重新检查后仍未就绪。",
  QISHUI_AI_SPLIT_MENU_UNAVAILABLE: "右键波形后未找到“音轨分离”菜单，请检查编辑器。",
  QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE: "音轨分离菜单中未找到“两轨（人声+伴奏）”选项，请检查编辑器。",
  QISHUI_AI_SPLIT_TWO_TRACKS_NOT_ACCEPTED: "已点击“两轨（人声+伴奏）”，但菜单未关闭且未开始分离；请检查编辑器和失败截图。",
  QISHUI_AI_SPLIT_RESULT_UNCONFIRMED: "已点击分轨，但等待结束时人声/伴奏轨仍在处理或波形未加载完成。请核对原工程的分轨结果。",
  QISHUI_AI_SPLIT_RETRY_UNAVAILABLE: "本次源轨显示重试，点击未完成。请查看原工程。",
  QISHUI_AI_SPLIT_RETRY_UNCONFIRMED: "本次源轨已尝试重试，官网尚未确认结果。请查看原工程。",
  QISHUI_AI_SPLIT_RETRY_EXHAUSTED: "本次源轨的分轨在三次重试后仍显示失败。请查看原工程。",
  QISHUI_AI_DRAFT_UNVERIFIED: "未能核对输入框中的本轮创作文案。",
  QISHUI_AI_SEND_UNAVAILABLE: "创作文案已填写，发送按钮暂不可点击。",
  QISHUI_AI_SEND_DRAFT_RETAINED: "已尝试发送，文案仍在输入框，官网未返回新对话或回复。请先核对对话记录。",
  QISHUI_AI_SEND_RECEIPT_UNKNOWN: "未收到本轮发送回执。请先核对官网对话记录。",
  QISHUI_AI_SONG_PAIR_TIMEOUT: "已等待 AI 写歌 10 分钟，仍未确认两首歌曲生成完成。请在汽水官网核对本次对话。",
  QISHUI_AI_CONVERSATION_CONFIRMATION_EXHAUSTED: "已在本次对话自动回复 4 次，官网仍要求确认。请打开原对话查看。",
  QISHUI_AI_REPLY_ACTION_UNAVAILABLE: "创作文案已送达，妙响确认卡无法安全操作。请在原对话先核对是否已有生成结果。",
  QISHUI_AI_REPLY_ACTION_UNCONFIRMED: "已尝试点击 AI 回复中的按钮，官网未确认操作结果。请在原对话核对。",
  QISHUI_AI_CONVERSATION_CHANGED: "汽水官网已切换对话，流程已暂停。请打开原对话核对歌曲。",
  QISHUI_AI_CONVERSATION_PAGE_CLOSED: "汽水创作窗口已关闭。请查看本次保存的对话地址，核对生成结果。",
  QISHUI_AI_CONVERSATION_LOGIN_EXPIRED: "汽水在本次创作中要求重新登录。请登录后核对原对话中的生成结果。",
  QISHUI_AI_CONVERSATION_QUOTA_REACHED: "汽水 AI 提示创作额度或次数已用完，请打开原对话查看。",
  QISHUI_AI_CONVERSATION_QUOTA_AFTER_SUBMISSION: "汽水开始处理歌曲后提示额度或次数已用完。请先核对原对话中的歌曲。",
  QISHUI_AI_SONG_REJECTION_AFTER_SUBMISSION: "汽水开始处理歌曲后提示生成失败。请先在原对话核对已处理的歌曲。",
  QISHUI_AI_SONG_REFRESH_EXHAUSTED: "汽水在 3 次重试后仍返回生成失败。请查看本次对话中的平台提示。",
  QISHUI_AI_SONG_REFRESH_UNAVAILABLE: "官网显示本轮歌曲生成失败，但重试按钮尚未就绪或无法唯一确认。请在原对话核对失败歌曲。",
  QISHUI_AI_SONG_PAIR_AMBIGUOUS: "同一回复出现超过两张歌曲卡，无法确认哪两首属于本轮。请在原对话核对。",
  QISHUI_AI_SONG_REFRESH_UNCONFIRMED: "无法确认本次歌曲重试是否开始。请在汽水官网核对原对话的最新歌曲卡片。",
};

export const qishuiStudioStepLabels: Record<string, string> = {
  "ai-preparing": "正在配置 AI 写歌模型和素材",
  "ai-conversation-ready": "两首歌已生成，汽水对话地址已准备好",
  "ai-awaiting-send": "正在等待汽水确认收到创作文案",
  "ai-generating": "AI 正在创作并生成两首歌曲（最多等待 10 分钟）",
  "ai-locating-release-song": "歌曲已生成，正在核对本轮候选（最多 30 秒）",
  "ai-waiting-release-detail": "正在确认本首歌曲详情和底部「发行全曲」",
  "ai-exporting-first": "正在编辑并导出第一首歌曲",
  "ai-exporting-second": "正在编辑并导出第二首歌曲",
  "exporting-for-release": "正在编辑作品并获取汽水发布链接",
  "ai-release-link-ready": "汽水发布入口已准备好",
  "project-link-ready": "歌曲已导出 · 工程跳转链接已就绪",
  "export-reading-project-link": "已确认导出完成，正在读取工程导航链接",
  "cleaning-projects": "正在清理未关联发行链接的工程",
  "opening-studio": "正在打开汽水创作台",
  "waiting-account": "正在等待同一妙响账号空闲",
  "filling-creation": "正在设置创作参数",
  generating: "正在等待两首候选歌曲",
  "rechecking-generation-timeout": "妙响生成超时，正在刷新并核对本次候选歌曲",
  "waiting-existing-generation": "正在等待汽水账号已有歌曲生成结束",
  "waiting-generation-identity": "浏览器已打开，等待同账号共享歌曲列表或工程清理就绪",
  "refreshing-after-rejection": "汽水明确拒绝了本轮创作，正在刷新创作页",
  "candidate-ready": "已生成候选歌曲，等待汽水发行模块继续",
  "classic-instrumental-ready": "纯音乐已生成 · 可发行全曲",
  "exporting-first": "正在导出并下载第一首候选歌曲",
  "exporting-second": "正在导出并下载第二首候选歌曲",
  "archiving-first": "第一首已下载，正在保存到本地发布目录",
  "returning-to-create": "第一首已保存，正在返回汽水创作页准备下载第二首",
  "archiving-second": "第二首已下载，正在保存到本地发布目录",
  "export-opening-dialog": "正在打开汽水导出设置",
  "editor-splitting-tracks": "正在分轨并等待人声、伴奏波形加载（最多 10 分钟）",
  "editor-reopening-1": "正在重新打开本次歌曲的编辑器 1/3",
  "editor-reopening-2": "正在重新打开本次歌曲的编辑器 2/3",
  "editor-reopening-3": "正在重新打开本次歌曲的编辑器 3/3",
  "editor-split-refresh-1": "音轨分离超时，刷新编辑器并重试 1/3",
  "editor-split-refresh-2": "音轨分离超时，刷新编辑器并重试 2/3",
  "editor-split-refresh-3": "音轨分离超时，刷新编辑器并重试 3/3",
  "editor-splitting-retry-1": "正在重新分离音轨 1/3",
  "editor-splitting-retry-2": "正在重新分离音轨 2/3",
  "editor-splitting-retry-3": "正在重新分离音轨 3/3",
  "export-filling-settings": "正在填写歌名、导出模式和母带风格",
  "export-confirming": "正在向汽水确认导出设置",
  "export-requesting-release-link": "已确认导出完成，正在获取汽水发行链接",
  "export-waiting-preparation": "已点击确认导出，正在等待汽水开始准备（最长等待 60 秒）",
  "export-preparing": "汽水已接收导出，正在准备音频（最长等待 5 分钟）",
  "export-waiting-reply": "导出准备结束，正在等待汽水返回下载卡片（最长等待 5 分钟）",
  "export-waiting-result": `已点击导出，正在等待“下载作品”出现（最长等待 ${qishuiExportResultWaitMinutes} 分钟）`,
  "export-in-progress": `汽水正在导出，等待“下载作品”出现（自点击起最长等待 ${qishuiExportResultWaitMinutes} 分钟）`,
  "export-downloading": "汽水下载卡片已出现，正在接收音频文件（最长等待 15 分钟）",
  "export-download-retrying-1": "音频传输中断，正在重新下载本次作品（第 2 次）",
  "export-download-retrying-2": "音频传输中断，正在重新下载本次作品（第 3 次）",
  "export-retrying-1": "导出重试 1/3 · 等待官网响应",
  "export-retrying-2": "导出重试 2/3 · 等待官网响应",
  "export-retrying-3": "导出重试 3/3 · 等待官网响应",
  "export-complete": "两首候选歌曲已导出并保存到发布目录",
  "opening-release": "正在打开全曲发行",
  "waiting-release-data": "正在等待完整版音频和抖音音频片段加载",
  "opening-release-settings": "正在确认汽水发布设置已打开",
  "filling-release": "正在填写发行选项",
  "filling-release-lyrics": "正在填写本首歌曲的歌词",
  "generating-release-cover": "正在用歌词生成汽水封面",
  "waiting-release-cover": "正在等待新封面上传完成",
  "waiting-authorization": "正在等待官网弹出歌曲授权确认",
  "reviewing-authorization": "等待确认歌曲授权",
  "submitting-release": "正在提交授权",
  "waiting-review": "正在等待审核回执",
  "in-review": "已完成作品上传，审核中",
};
export const QishuiReleaseSchema = z.strictObject({
  accountId: z.uuid(),
  workIds: z.array(z.uuid()).min(1).max(maxPublicationWorks),
});
export type QishuiSessionState = "closed" | "login_required" | "studio_ready" | "release_page" | "release_form" | "unverified";

export const QishuiFillSchema = z.strictObject({
  accountId:z.uuid(), workId:z.uuid(), planRunId:z.uuid().optional(), variant:z.enum(['A','B']),
  writingMode: z.enum(["classic", "ai"]).default("classic"),
  publishUrl: QishuiAiPublishUrlSchema.optional(),
  useVersionMetadata:z.literal(true).optional(),
  performer:z.string().trim().min(1).max(100),
  lyricist:z.string().trim().min(1).max(100),
  composer:z.string().trim().min(1).max(100),
  ai:z.boolean(), aiTool:z.enum(['Suno','Udio','天音','海绵音乐','腾讯启明星','天工AI','Mureka','其他']),
}).refine(value => value.writingMode !== "ai" || !!value.publishUrl, "QISHUI_AI_PUBLISH_URL_REQUIRED");
export type QishuiFillInput=z.infer<typeof QishuiFillSchema>;
export const QishuiJobSchema=z.strictObject({accountId:z.uuid(),workId:z.uuid(),planRunId:z.uuid().optional()});
export const QishuiAuthorizationSchema=QishuiJobSchema.extend({mode:z.enum(['exclusive_agency','exclusive','nonexclusive'])});
export const QishuiAcceptSchema=QishuiJobSchema.extend({reviewToken:z.uuid(),contractHash:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)});
export type QishuiJobStage='prepared'|'running'|'form_ready'|'authorization'|'contract_review'|'verification_required'|'unknown';
export type QishuiMaterial={file:string;sha256:string;bytes:number};
export type QishuiWorkSource={workId:string;artistId:string;title:string;lyrics:string;instrumental:boolean;audio:QishuiMaterial;cover:QishuiMaterial;fingerprint:string};
