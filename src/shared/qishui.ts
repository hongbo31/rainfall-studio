import { z } from "zod";
import { maxPublicationWorks } from "./platform-config";
import { imageSelectionSchema } from "./platform-image";
import { credentialFailureMessages } from "./credential-errors";

export const qishuiOrigin = "https://music.douyin.com";
export const qishuiCreateUrl = qishuiOrigin + "/studio/create";
export const qishuiPublishUrl = qishuiOrigin + "/console/publish?source=nav";
export const qishuiModels = ["Sodance v3.0", "MiniMax v2.6", "TemPolor v4.1a", "音潮 v3.0",
  "SeedMusic v1.0 preview", "TemPolor v4.0", "Sway v5.5"] as const;
export const qishuiAiVideoModels = ["modelName-aATc2D", "Seedance 2.0 Pro", "Seedance 2.0 Mini"] as const;
export const qishuiAiStudioUrl = qishuiOrigin + "/studio";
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
export const qishuiReleaseRetryableCutoff = "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE";
export const qishuiCanvasRetryReasons: ReadonlySet<string> = new Set([
  qishuiGenerationRetryableRejection, qishuiReleaseRetryableCutoff,
]);
const account = z.strictObject({ accountId: z.uuid() });
export const QishuiStudioSettingsSchema = account.extend({
  promptTemplateId: z.uuid().nullable(),
  songType: z.enum(["vocal", "instrumental"]),
  region: z.enum(["global", "china", "mainland"]),
  artistLink: z.literal("none"),
  voice: z.enum(["male", "female"]),
});
export type QishuiStudioSettings = z.infer<typeof QishuiStudioSettingsSchema>;
const styleName = z.string().trim().min(1).max(60).normalize();
export const QishuiStyleInputSchema = QishuiStudioSettingsSchema.extend({
  templateId: z.uuid().optional(), name: styleName,
});
export type QishuiStyleTemplate = { id: string; name: string; isDefault: boolean; settings: QishuiStudioSettings };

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
  target: miaoxiangCoverTarget,
  variant: z.enum(["A", "B"]),
  title: z.string().trim().min(1).max(80),
  sourceFile: z.string().min(1).max(32767),
  lyrics: z.string().max(2000).optional(),
});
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
  "qishui.studio.releaseCandidate": account.extend({ requestId: z.uuid() }),
  "qishui.studio.cover.generate": QishuiStudioCoverSchema,
  "qishui.studio.export.archive": QishuiStudioExportArchiveSchema,
};
export type QishuiStudioRun = {
  requestId: string;
  state: "running" | "candidate_ready" | "authorization" | "completed" | "failed" | "stopped" | "unknown";
  step: string;
  title?: string;
  candidateId?: string;
  reason?: string;
  warnings?: string[];
  terms?: string;
  screenshotId?: string;
  releaseUrl?: string;
  alternateTitle?: string;
};
const qishuiStudioWarningLabels: Record<string, string> = {
  ...credentialFailureMessages,
  AI_LYRICS_UNAVAILABLE_A: "第一首歌词未能从本次对话读取，请在官网核对并补存",
  AI_LYRICS_UNAVAILABLE_B: "第二首歌词未能从本次对话读取，请在官网核对并补存",
  QISHUI_COVER_ARCHIVE_FAILED: "封面处理未完成",
  QISHUI_COVER_CONFIGURATION_INVALID: "封面配置字段不完整或格式无效，请重新选择图像渠道和模型",
  QISHUI_COVER_STEP_FAILED: "封面处理遇到未分类错误，请检查图像渠道配置、封面分辨率和下载目录",
  QISHUI_EXPORT_CHECKPOINT_FAILED: "执行记录同步未完成",
  QISHUI_PROJECT_CLEANUP_UNVERIFIED: "工程文件清理未完成，请到妙响的「工程文件」核对剩余的「新项目」",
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
  const coverDetails: string[] = [];
  const otherDetails: string[] = [];
  for (const warning of warnings) {
    const separator = warning.indexOf(":");
    const variant = separator >= 0 ? warning.slice(0, separator) : "";
    const code = separator >= 0 ? warning.slice(separator + 1) : warning;
    const version = variant === "A" ? "歌名一" : variant === "B" ? "歌名二" : undefined;
    if (version || code.startsWith("IMAGE_") || code.startsWith("HTTP_") || code.startsWith("DOWNLOAD_")) {
      coverDetails.push(`${version ? `${version}封面：` : "封面："}${qishuiStudioWarningLabels[code] ?? code}`);
    } else {
      otherDetails.push(qishuiStudioWarningLabels[code] ?? code);
    }
  }
  return [
    ...(coverDetails.length ? [`音频和歌词已保存，但${coverDetails.join("；")}。请检查封面文件或图像配置。`] : []),
    ...otherDetails.map(detail => `歌曲文件已保存，但${detail}。请刷新执行记录核对状态。`),
  ].join(" ");
}
export const QishuiStudioCheckpointSchema = account.extend({
  requestId: z.uuid(),
  phase: z.enum(["generating", "generated", "exporting", "exported", "releasing", "submitting", "reviewing"]),
  publication: studioInput.shape.publication.default({ platform: "qishui" }),
  title: z.string().trim().min(1).max(200).optional(),
  candidateId: z.string().regex(/^\d+_\d{1,30}$/u).optional(),
  releaseUrl: QishuiAiPublishUrlSchema.optional(),
  alternateTitle: z.string().trim().min(1).max(200).optional(),
  promptTemplateId: z.uuid().nullable(),
  promptEngine: z.string().optional(),
  at: z.iso.datetime(),
});
export type QishuiStudioCheckpoint = z.infer<typeof QishuiStudioCheckpointSchema>;

export const qishuiStudioCreationErrors = {
  QISHUI_GENERATE_UNAVAILABLE: "汽水官网没有显示可用的生成按钮；请核对创作模式、模型、输入内容和页面提示。",
  QISHUI_GENERATE_BUTTON_OBSCURED: "汽水生成按钮滚动到视口后，按钮内部仍未找到安全点击位置；可能被页面浮层遮挡。本次未提交，请关闭遮挡内容后重试。",
  QISHUI_GENERATE_BUTTON_NOT_ACTIONABLE: "汽水生成按钮可见，但页面变化期间未能通过安全点击检查；可能有悬停动画、位置变化或浮层拦截。本次未提交，请查看失败截图后重试。",
  [qishuiGenerationRetryableRejection]: "妙响明确提示本次歌曲生成失败。系统会从画布作词节点重新生成，再提交妙响；最多自动重试 3 次。",
  [qishuiReleaseRetryableCutoff]: "汽水拒绝发布，提示音频结尾有明显截断感。当前歌曲的画布最多自动重跑 3 次。",
  QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED: "汽水官网拒绝了本次创作描述：描述暂不支持生成。请调整风格描述或歌词后再执行。",
  QISHUI_GENERATION_REJECTED: "汽水官网提示歌曲生成失败；请查看失败截图中的官网提示，调整内容后再执行。",
  QISHUI_GENERATION_AMBIGUOUS: "汽水已收到生成操作，但页面候选无法确认本次生成的两首歌曲。请在官网核对结果，不要重复提交。",
  QISHUI_GENERATION_START_UNCONFIRMED: "汽水生成操作后，页面未确认出现生成中状态或失败提示。请在官网核对原任务，不要重复提交。",
  QISHUI_GENERATION_ALREADY_RUNNING: "汽水账号当时已有歌曲正在生成，本轮尚未提交。",
  QISHUI_GENERATION_WAITING_EXISTING: "正在等待汽水账号已有歌曲生成结束",
  QISHUI_GENERATION_EXISTING_TIMEOUT: "等待汽水账号已有歌曲生成结束超时，本轮尚未提交。请查看官网生成进度。",
  QISHUI_GENERATION_REFRESHING: "汽水明确拒绝了本轮创作，正在刷新创作页",
  QISHUI_GENERATION_RETRY_REFRESH_FAILED: "汽水明确拒绝了本轮创作。创作页刷新失败，画布重跑已暂停。",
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
  QISHUI_EXPORT_DIALOG_OPEN_TIMEOUT: "点击导出后，汽水页面没有出现弹窗；请检查页面响应并查看失败截图。",
  QISHUI_EXPORT_DIALOG_AMBIGUOUS: "汽水页面出现多个弹窗，无法确认哪个是本次导出窗口；请关闭多余弹窗后重试。",
  QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE: "弹窗已打开，但没有识别到汽水导出窗口结构；官网页面可能已更新。",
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
  QISHUI_EXPORT_RESULT_TIMEOUT: "已等待导出 10 分钟，弹窗仍未出现“下载作品”。请在官网核对本次导出结果。",
  QISHUI_EXPORT_CLICK_NOT_ACCEPTED: "已点击导出两次，但未观察到提交请求或页面变化；请检查汽水窗口，勿重新生成歌曲。",
  QISHUI_EXPORT_PREPARATION_TIMEOUT: "多次确认导出后，汽水仍未结束“导出准备中”；系统已自动重试 3 次，请检查汽水窗口。",
  QISHUI_EXPORT_REPLY_TIMEOUT: "汽水多次未返回导出成功消息；系统已自动重试 3 次，请检查官网窗口和执行截图。",
  QISHUI_EXPORT_CARD_UNAVAILABLE: "汽水多次返回导出消息但没有出现作品下载卡片；系统已自动重试 3 次，请检查页面。",
  QISHUI_EXPORT_FAILED_CARD: "汽水明确返回“导出失败，请重试”。请在官网核对本次导出。",
  QISHUI_EXPORT_CARD_TITLE_MISMATCH: "汽水返回的作品卡片歌名与本次导出歌名不一致；为避免下载错误作品，流程已停止。",
  QISHUI_EXPORT_CARD_AMBIGUOUS: "找到多张符合本次导出的作品卡片，请在官网核对。",
  QISHUI_EDITOR_ISSUE_CARD_UNAVAILABLE: "导出弹窗已关闭，但未找到本次导出的作品卡片。",
  QISHUI_AI_RELEASE_LINK_AMBIGUOUS: "AI 回复出现多个发行链接，请在官网核对本次作品。",
  QISHUI_AI_RELEASE_LINK_UNVERIFIED: "点击“发行歌曲”后，未从本次 AI 回复核实该作品的发行链接。",
  QISHUI_AI_RELEASE_ENTRY_UNAVAILABLE: "未能从本次导出作品的更多菜单找到“发行歌曲”。",
  QISHUI_EXPORT_DOWNLOAD_UNAVAILABLE: "已找到本次歌曲的作品卡片，但其中没有出现 aria-label 为“下载作品”的下载按钮；汽水页面控件可能已变化。",
  QISHUI_EXPORT_CONVERSATION_UNAVAILABLE: "汽水创作页没有唯一的活动对话区域，无法安全确认本次导出消息；请检查页面布局是否变化。",
  QISHUI_EXPORT_DOWNLOAD_BUTTON_BLOCKED: "已找到工程文件导出卡片的下载按钮，但按钮被遮挡或页面布局变化，无法确认安全点击位置；请查看失败截图。",
  QISHUI_EXPORT_DOWNLOAD_CLICK_FAILED: "已找到工程文件导出卡片的下载按钮，但浏览器未能完成点击；页面可能正在变化或按钮被拦截，请查看失败截图。",
  QISHUI_EXPORT_DOWNLOAD_TIMEOUT: "已点击汽水的下载作品，但 15 分钟内浏览器没有交付音频文件。",
  QISHUI_EXPORT_RETURN_TO_CREATE_FAILED: "第一首已下载，但返回汽水创作页时页面导航失败；第二首尚未开始导出，请检查窗口后再继续。",
  QISHUI_EXPORT_SECOND_CANDIDATE_UNAVAILABLE: "已返回汽水创作页，但 2 分钟内没有重新加载出第二首候选歌曲；第二首尚未导出。",
  QISHUI_EXPORT_ARCHIVE_FIRST_FAILED: "两首候选的下载流程已完成，但第一首写入本地发布目录失败；请检查下载目录和磁盘空间。",
  QISHUI_EXPORT_ARCHIVE_SECOND_FAILED: "两首候选的下载流程已完成，但第二首写入本地发布目录失败；请检查下载目录和磁盘空间。",
  QISHUI_EXPORT_CHECKPOINT_FAILED: "两首歌曲已保存；执行记录同步未完成，请刷新计划详情核对状态。",
  QISHUI_EXPORT_EDITOR_ENTRY_TIMEOUT: "已点击候选歌曲，但 5 分钟内没有出现“编辑器”入口；请检查汽水页面是否完成歌曲选择。",
  QISHUI_CLASSIC_SPLIT_TIMEOUT: "音轨分离在刷新重试 3 次后仍未完成；已保留生成歌曲，请在官网核对编辑器状态。",
  QISHUI_CLASSIC_SPLIT_CANDIDATE_UNAVAILABLE: "刷新后未能重新定位本次候选歌曲，已停止以避免处理其他作品。",
  QISHUI_CLASSIC_SPLIT_EDITOR_UNAVAILABLE: "本次歌曲的编辑器或音轨尚未就绪，已停止音轨分离；请查看失败截图。",
  QISHUI_AI_SOURCE_TRACK_AMBIGUOUS: "编辑器中未找到唯一的原音轨，已停止音轨分离。",
  QISHUI_AI_TRACK_CANVAS_AMBIGUOUS: "编辑器中未找到唯一可见的波形区域，已停止音轨分离。",
  QISHUI_AI_SPLIT_MENU_UNAVAILABLE: "右键波形后未找到“音轨分离”菜单，请检查编辑器。",
  QISHUI_AI_SPLIT_TWO_TRACKS_UNAVAILABLE: "音轨分离菜单中未找到“2轨”选项，请检查编辑器。",
  QISHUI_AI_SPLIT_TWO_TRACKS_NOT_ACCEPTED: "已点击“2轨”，但菜单未关闭且未开始分离；请检查编辑器和失败截图。",
};

export const qishuiStudioStepLabels: Record<string, string> = {
  "ai-preparing": "正在配置 AI 写歌模型和素材",
  "ai-generating": "AI 正在创作并生成两首歌曲",
  "ai-exporting-first": "正在编辑并导出第一首歌曲",
  "ai-exporting-second": "正在编辑并导出第二首歌曲",
  "exporting-for-release": "正在编辑作品并获取汽水发布链接",
  "ai-release-link-ready": "汽水发布入口已准备好",
  "cleaning-projects": "正在清理工程文件中的「新项目」",
  "opening-studio": "正在打开汽水创作台",
  "filling-creation": "正在设置创作参数",
  generating: "正在等待两首候选歌曲",
  "waiting-existing-generation": "正在等待汽水账号已有歌曲生成结束",
  "refreshing-after-rejection": "汽水明确拒绝了本轮创作，正在刷新创作页",
  "candidate-ready": "已生成候选歌曲，等待汽水发行模块继续",
  "exporting-first": "正在导出并下载第一首候选歌曲",
  "exporting-second": "正在导出并下载第二首候选歌曲",
  "archiving-first": "第一首已下载，正在保存到本地发布目录",
  "returning-to-create": "第一首已保存，正在返回汽水创作页准备下载第二首",
  "archiving-second": "第二首已下载，正在保存到本地发布目录",
  "export-opening-dialog": "正在打开汽水导出设置",
  "editor-splitting-tracks": "正在分离人声与伴奏（最多等待 10 分钟）",
  "editor-split-refresh-1": "音轨分离超时，刷新编辑器并重试 1/3",
  "editor-split-refresh-2": "音轨分离超时，刷新编辑器并重试 2/3",
  "editor-split-refresh-3": "音轨分离超时，刷新编辑器并重试 3/3",
  "editor-splitting-retry-1": "正在重新分离音轨 1/3",
  "editor-splitting-retry-2": "正在重新分离音轨 2/3",
  "editor-splitting-retry-3": "正在重新分离音轨 3/3",
  "export-filling-settings": "正在填写歌名、导出模式和母带风格",
  "export-confirming": "正在向汽水确认导出设置",
  "export-requesting-release-link": "正在从导出作品获取汽水发行链接",
  "export-waiting-preparation": "已点击确认导出，正在等待汽水开始准备（最长等待 60 秒）",
  "export-preparing": "汽水已接收导出，正在准备音频（最长等待 5 分钟）",
  "export-waiting-reply": "导出准备结束，正在等待汽水返回下载卡片（最长等待 5 分钟）",
  "export-waiting-result": "已点击导出，正在等待“下载作品”出现（最长等待 10 分钟）",
  "export-in-progress": "汽水正在导出，等待“下载作品”出现（自点击起最长等待 10 分钟）",
  "export-downloading": "汽水下载卡片已出现，正在接收音频文件（最长等待 15 分钟）",
  "export-retrying-1": "汽水导出未成功，正在重新提交（重试 1/3）",
  "export-retrying-2": "汽水导出未成功，正在重新提交（重试 2/3）",
  "export-retrying-3": "汽水导出未成功，正在重新提交（重试 3/3）",
  "export-complete": "两首候选歌曲已导出并保存到发布目录",
  "opening-release": "正在打开全曲发行",
  "waiting-release-data": "正在等待完整版音频和抖音音频片段加载",
  "opening-release-settings": "正在确认汽水发布设置已打开",
  "filling-release": "正在填写发行选项",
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
