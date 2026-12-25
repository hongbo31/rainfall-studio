import { z } from "zod";
import { lyricStyleIdSchema } from "./lyric-styles";
import { coverResolutionSchema } from "./cover-handoff";
import { miguLoginErrors, miguLoginSchemas, type MiguIdentityConfirmation } from "./migu-login";

export const miguOrigin = "https://poke.migu.cn";
export const miguPortalUrl = miguOrigin + "/?page=13&type=song#/home/videoTalent/homepage";
export const miguBatchLimit = 10;
export const miguCoverResolution = 1440;
export const MiguBatchLimitSchema = z.number().int().min(1).max(miguBatchLimit);
export const miguLanguages = ["中文", "英语", "日语", "韩语"] as const;
export const miguGenres = [
  "国风", "流行", "节奏布鲁斯", "布鲁斯", "嘻哈", "爵士", "乡村", "民谣", "摇滚", "金属", "放克",
  "电子", "EDM", "古典", "世界音乐", "雷鬼", "拉丁", "巴萨诺瓦", "凯尔特音乐", "非洲音乐", "中国传统音乐", "新世纪音乐", "阿卡贝拉",
] as const;
export const miguCopyrightScopes = ["全球", "中国大陆"] as const;
export const miguCopyrightProofMode = "统一发布协议";
export const miguCreatorDeclarations = ["个人原创", "AI工具原创生成", "二次演绎、改编", "AI工具二次演绎、改编生成"] as const;

const name = z.string().trim().min(1).max(55).normalize()
  .refine(value => !/[<>:"/\\|?*\u0000-\u001f]/u.test(value) && !value.endsWith(".") &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(value), "MIGU_DIRECTORY_NAME_INVALID");
const revision = z.number().int().positive();
const miguAccount = z.strictObject({ accountId: z.uuid() });
export const MiguPublishSelectionSchema = miguAccount.extend({ templateId: z.uuid() });
export type MiguPublishSelection = z.infer<typeof MiguPublishSelectionSchema>;

export function cleanMiguUploadDirectory(value: string) {
  const trimmed = value.trim();
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

export const MiguUploadDirectorySchema = z.string().max(32767).transform(cleanMiguUploadDirectory)
  .refine(directory => !directory || !/[\u0000-\u001f\u007f]/u.test(directory) &&
    (/^[A-Za-z]:[\\/][^<>:"|?*]*$/u.test(directory) || /^\/(?![\\/])/u.test(directory)), "MIGU_PATH_INVALID")
  .transform(directory => directory || undefined);
export const MiguPlanSourceSchema = MiguPublishSelectionSchema.extend({
  directory: MiguUploadDirectorySchema.optional(),
  batchLimit: MiguBatchLimitSchema.optional(),
});
export type MiguPlanSource = z.infer<typeof MiguPlanSourceSchema>;
export const MiguPlanExecutionSourceSchema = MiguPlanSourceSchema.extend({
  generatedFiles: z.array(z.strictObject({ file: z.string().min(1).max(32767), sha256: z.string().regex(/^[a-f0-9]{64}$/u) }))
    .max(600).optional(),
  templateRevision: z.number().int().positive().optional(),
});
export type MiguPlanExecutionSource = z.infer<typeof MiguPlanExecutionSourceSchema>;

export const PublicationDownloadTargetSchema = z.discriminatedUnion("platform", [
  miguAccount.extend({ platform: z.literal("fanqie") }),
  MiguPublishSelectionSchema.extend({ platform: z.literal("migu") }),
]);
export type PublicationDownloadTarget = z.infer<typeof PublicationDownloadTargetSchema>;
export type MiguDownloadTarget = Extract<PublicationDownloadTarget, { platform: "migu" }>;

const legacyProofPath = z.string().min(1).max(32767).nullable();
const coverAssetId = z.uuid().nullable();
const miguTemplateFields = miguAccount.extend({
  name: name.refine(value => value.length <= 30, "MIGU_TEMPLATE_NAME_TOO_LONG"),
  promptTemplateId: z.uuid().nullable(),
  lyricStyleId: lyricStyleIdSchema.nullish(),
  language: z.enum(miguLanguages),
  instrumental: z.boolean(),
  gender: z.enum(["male", "female"]).default("female"),
  genres: z.array(z.enum(miguGenres)).min(1).max(miguGenres.length),
  copyrightScope: z.enum(miguCopyrightScopes),
  copyrightProofMode: z.literal(miguCopyrightProofMode).default(miguCopyrightProofMode),
  creatorDeclaration: z.enum(miguCreatorDeclarations),
  aName: name,
  bName: name,
});
export const MiguTemplateSchema = miguTemplateFields.extend({
  id: z.uuid(), revision, copyrightProofPath: legacyProofPath.default(null), batchLimit: MiguBatchLimitSchema.default(miguBatchLimit),
  coverResolution: coverResolutionSchema.default(miguCoverResolution),
  generateCover: z.boolean().default(true), coverAssetId: coverAssetId.default(null),
});
export type MiguTemplate = z.infer<typeof MiguTemplateSchema>;
export const MiguCreationRevisionSchema = MiguPublishSelectionSchema.extend({
  templateRevision: revision, promptTemplateRevision: revision,
});
export const MiguCreationSnapshotSchema = MiguCreationRevisionSchema.omit({ promptTemplateRevision: true }).extend({
  ...miguTemplateFields.pick({ language: true, genres: true, instrumental: true, gender: true, aName: true, bName: true }).shape,
  templateName: miguTemplateFields.shape.name,
  coverResolution: coverResolutionSchema.optional(),
  generateCover: z.boolean().optional(), coverAssetId: coverAssetId.optional(),
  prompt: z.strictObject({ id: z.uuid(), revision, lyricStyleId: lyricStyleIdSchema.optional(), name: z.string().min(1), content: z.string().min(1) }),
});
export type MiguCreationSnapshot = z.infer<typeof MiguCreationSnapshotSchema>;
export const MiguTemplateInputSchema = miguTemplateFields.extend({
  templateId: z.uuid().optional(), expectedRevision: revision.optional(), copyrightProofPath: legacyProofPath.optional(),
  batchLimit: MiguBatchLimitSchema.optional(),
  coverResolution: coverResolutionSchema.optional(),
  generateCover: z.boolean().optional(), coverAssetId: coverAssetId.optional(),
}).refine(input => !!input.templateId === !!input.expectedRevision, "MIGU_TEMPLATE_REVISION_REQUIRED")
  .refine(input => Boolean(input.promptTemplateId) !== Boolean(input.lyricStyleId), "MIGU_PROMPT_REQUIRED");
export const MiguTemplateDeleteSchema = MiguPublishSelectionSchema.extend({ expectedRevision: revision });
export const MiguPublishSourceSchema = MiguPublishSelectionSchema.extend({
  directory: z.string().max(32767).optional(), batchLimit: MiguBatchLimitSchema.optional(),
});
export type MiguPublishSource = z.infer<typeof MiguPublishSourceSchema>;
export const MiguPublishStartSchema = MiguPublishSourceSchema.extend({ batchKey: z.string().regex(/^[a-f0-9]{64}$/u) });

export const miguSchemas = {
  ...miguLoginSchemas,
  "migu.templates.list": miguAccount,
  "migu.templates.save": MiguTemplateInputSchema,
  "migu.templates.delete": MiguTemplateDeleteSchema,
  "migu.path": MiguPublishSelectionSchema,
  "migu.preview": MiguPublishSourceSchema,
  "migu.planPath": MiguPublishSelectionSchema,
  "migu.run": MiguPublishStartSchema,
  "migu.status": miguAccount,
  "migu.stop": miguAccount,
};

export type MiguPreview = {
  path: string;
  batchKey: string | null;
  songs: string[];
  skipped: number;
  blocked?: number;
  missingLyrics?: number;
};
export const MiguFailureScreenshotSchema = z.strictObject({
  id: z.uuid().optional(),
  step: z.string().min(1).max(96),
  reason: z.string().max(48).optional(),
});
export type MiguFailureScreenshot = z.infer<typeof MiguFailureScreenshotSchema>;

export type MiguRunStatus = {
  state: "running" | "completed" | "partial_failed" | "failed" | "stopped";
  step: string;
  message?: string;
  reason?: string;
  identityConfirmation?: MiguIdentityConfirmation;
  publishedTitles: string[];
  failedTitles: string[];
  removedFiles: number;
  cleanupErrors?: string[];
  startedAt: string;
  finishedAt?: string;
  diagnosticsPath?: string;
  screenshot?: MiguFailureScreenshot;
};

export const miguErrors: Record<string, string> = {
  ...miguLoginErrors,
  MIGU_ACCOUNT_REQUIRED: "请选择有效的咪咕音乐账号。",
  MIGU_ACCOUNT_CHANGED: "专属浏览器中的咪咕账号已变化，请在账号管理切换回原账号。",
  MIGU_ACCOUNT_FOLDER_AMBIGUOUS: "咪咕账号的目录名称重复，请调整账号名称或另选上传目录。",
  MIGU_TEMPLATE_REQUIRED: "请在账号管理选择或创建该咪咕账号的风格模板。",
  MIGU_TEMPLATE_NAME_DUPLICATE: "该账号已有同名风格模板。",
  MIGU_TEMPLATE_NAME_TOO_LONG: "咪咕风格模板名称最多 30 个字。",
  MIGU_DIRECTORY_NAME_INVALID: "请输入可用作文件夹名称的模板名称、A 名称和 B 名称。",
  MIGU_VARIANT_NAMES_DUPLICATE: "A 名称和 B 名称需要对应不同目录。",
  MIGU_PROMPT_REQUIRED: "请选择仍可用的提示词引擎。",
  MIGU_PROMPT_CHANGED: "提示词引擎已更新，请重新选择风格模板。",
  MIGU_PATH_REQUIRED: "请选择音乐上传路径，或在配置中心设置下载目录。",
  MIGU_PATH_INVALID: "上传路径不可用，请选择实际使用的普通目录。",
  MIGU_BATCH_CHANGED: "本批歌曲、材料、模板或上传上限已变化，请重新扫描。",
  MIGU_ALREADY_SUBMITTED: "本批含该咪咕账号已提交或待核对的音频，请重新预览。",
  MIGU_TEMPLATE_CHANGED: "咪咕风格模板已更新，请重新选择。",
  PUBLICATION_COVER_REQUIRED: "请选择静态封面后再保存。",
  PUBLICATION_COVER_RESOLUTION: "静态封面的尺寸须与封面分辨率一致。",
  PUBLICATION_COVER_INVALID: "封面图片无法读取，请选择有效的静态图片。",
  PUBLICATION_COVER_ANIMATED: "请选择静态图片，不能使用动图。",
  PUBLICATION_COVER_SIZE: "封面文件不能超过 20 MB。",
  PUBLICATION_COVER_FORMAT: "请选择 PNG、JPEG 或 WebP 图片。",
  MIGU_SOURCE_BUSY: "本批文件正在另一次咪咕发布中，请稍后重新预览。",
  MIGU_RUN_BUSY: "该咪咕账号已有一批正在执行。",
  MIGU_WAITING_ACCOUNT: "正在等待同一咪咕账号的当前批次结束。",
  MIGU_DOWNLOADS_EMPTY: "咪咕上传目录没有待发布的歌曲。",
  MIGU_MATERIALS_INCOMPLETE: "咪咕上传目录内的歌曲材料不完整，请核对音频、歌词与封面。",
  MIGU_LOGIN_REQUIRED: "咪咕账号未登录，请先在账号管理的专属登录窗口登录。",
  MIGU_AUDIO_TAB_UNAVAILABLE: "咪咕官网「我上传的」仅显示视频。请在账号管理核对登录账号及音频发布权限。",
  MIGU_AUDIO_TAB_UNVERIFIED: "无法确认咪咕官网「我上传的」音频入口，请在官网核对页面。",
  MIGU_BATCH_PARTIAL_FAILED: "咪咕本批部分歌曲发布失败，请查看执行记录。",
  MIGU_BATCH_REJECTED: "咪咕本批歌曲发布失败，请查看执行记录。",
  MIGU_AGREEMENT_REQUIRED: "咪咕要求人工确认发布协议，请在官网核对。",
  MIGU_LOCAL_CLEANUP_FAILED: "咪咕回执已记录，本地材料清理未完成。",
  MIGU_PLAN_INTERRUPTED: "咪咕发布计划中断，请核对本批歌曲。",
  MIGU_PLAN_STOPPED: "已停止本次咪咕发布。",
  MIGU_PLAN_SCOPE_CHANGED: "咪咕发布计划的账号、模板或上传目录已变化。",
  MIGU_WORKFLOW_ARCHIVE_REQUIRED: "请使用咪咕节点所选账号和模板的生成目录。",
  MIGU_WORKFLOW_MATERIALS_CHANGED: "本次生成的咪咕发布素材缺失或已变化，请核对执行记录。",
  MIGU_OUTCOME_UNKNOWN: "咪咕发布结果待核对。请在官网核对本批歌曲。",
  MIGU_OPERATION_FAILED: "咪咕批量发布未完成，请查看执行阶段和日志。",
  MIGU_STATE_UNAVAILABLE: "无法读取或保存本次发布状态，请检查应用数据目录。",
  MIGU_BROWSER_UNAVAILABLE: "无法打开咪咕账号的专属浏览器，请从账号管理检查登录窗口。",
  PRODUCTION_REQUIRED: "请切换到真实本地库。",
  REVISION_CONFLICT: "配置版本已变化，请刷新后重试。",
};
