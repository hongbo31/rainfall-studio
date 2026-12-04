import { z } from "zod";

export const DownloadArchiveRevisionSchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
});
export const DownloadArchiveAccountSchema = DownloadArchiveRevisionSchema.extend({
  accountId: z.uuid().nullable(),
});
export const DownloadArchiveDirectorySchema = DownloadArchiveRevisionSchema.extend({
  root: z.string().min(1).max(32767).nullable(),
});
export const DownloadArchiveFolderSchema = z.strictObject({
  accountId: z.uuid(),
  root: z.string().min(1),
  rootIdentity: z.string().min(1),
  name: z.string().min(1),
  parents: z.array(z.string().min(1)).min(2).max(3).optional(),
  audioVersion: z.enum(["A", "B"]).optional(),
  artistId: z.uuid().optional(),
  promptEngine: z.string().min(1).optional(),
});
export type DownloadArchiveFolder = z.infer<typeof DownloadArchiveFolderSchema>;
export function downloadArchiveFolderParts(folder: Pick<DownloadArchiveFolder, "parents" | "name">) {
  return [...(folder.parents ?? []), folder.name];
}

const fanqieArchiveAudioAttributionSchema = z.strictObject({
  accountId: z.uuid(),
  artistId: z.uuid().optional(),
  promptEngine: z.string().min(1).optional(),
});
export const FanqieArchiveAudioSchema = fanqieArchiveAudioAttributionSchema.extend({
  audioFile: z.string().min(1).max(32767),
});
export type FanqieArchiveAudio = z.infer<typeof FanqieArchiveAudioSchema>;
export type FanqieArchiveAudioAttribution = z.infer<typeof fanqieArchiveAudioAttributionSchema>;
export type DownloadArchiveSettings = {
  revision: number;
  root: string | null;
  accountId: string | null;
};

export const configuredDownloadKinds = ["workAudio", "workCertificate", "lyricResult", "cover", "coverTask", "coverRequest", "materials"] as const;
export type ConfiguredDownloadKind = (typeof configuredDownloadKinds)[number];

export function isConfiguredDownloadKind(kind: unknown): kind is ConfiguredDownloadKind {
  return configuredDownloadKinds.some(value => value === kind);
}

export const downloadArchiveErrors: Record<string, string> = {
  DOWNLOAD_ACCOUNT_AMBIGUOUS: "多个发布账号使用相同的下载目录名，请区分账号名称。",
  DOWNLOAD_ROOT_REQUIRED: "请先在配置中心设置下载目录。",
  DOWNLOAD_ROOT_INVALID: "请选择电脑上的普通文件夹。",
  DOWNLOAD_ROOT_UNAVAILABLE: "找不到下载目录，请重新选择。",
  DOWNLOAD_ROOT_CHANGED: "下载目录已被替换，请重新选择。",
  DOWNLOAD_WRITE_FAILED: "无法写入下载目录，请检查目录权限和剩余空间。",
  DOWNLOAD_ARCHIVE_BUSY: "这首作品正在归档，请等待当前归档结束后重试。",
  DOWNLOAD_ARCHIVE_CHANGED: "归档期间下载配置或作品材料已变更，请核对后重试。",
  PUBLICATION_PREPARATION_CHANGED: "发布准备期间作品或配置已变更，请核对后重新准备发布。",
  MATERIALS_CHANGED: "录音或发布材料已变更，请核对当前版本后重试。",
  ASSET_IMPORT_TARGET_CHANGED: "导入时作品素材已变更，请核对当前素材后重新导入。",
  ASSET_IMPORT_STAGE_CHANGED: "导入时暂存文件已变更，请重新选择源文件。",
  BACKUP_DESTINATION_INVALID: "请选择作品库文件之外的普通备份路径。",
  BACKUP_DESTINATION_CHANGED: "备份期间保存位置已变更，请重新选择。",
  BACKUP_SNAPSHOT_INCOMPLETE: "工作区数据库快照未完成，请重新导出。",
  BACKUP_ENTRY_INVALID: "备份中的条目无效，请核对作品库。",
  RESTORE_IN_PROGRESS: "工作区正在恢复，请等待当前恢复结束。",
  RESTORE_SOURCE_CHANGED: "恢复期间备份文件已变更，请重新选择备份。",
  RESTORE_STAGE_CHANGED: "恢复期间暂存文件已变更，请重新导入备份。",
  RESTORE_WORKSPACE_CHANGED: "恢复期间工作区有变更，本次恢复已取消，请核对后重试。",
  RESTORE_DATABASE_BUSY: "当前作品库仍有数据库连接，请关闭其他使用该作品库的程序后重试。",
  RESTORE_ROLLBACK_REQUIRED: "作品库恢复中断，已保留可供检查的文件。请核对原库和备份后再操作。",
};

export const DownloadArchiveSchemas = {
  "downloadArchive.read": z.strictObject({}),
  "downloadArchive.chooseDirectory": DownloadArchiveRevisionSchema,
  "downloadArchive.clearDirectory": DownloadArchiveRevisionSchema,
  "downloadArchive.setAccount": DownloadArchiveAccountSchema,
};
