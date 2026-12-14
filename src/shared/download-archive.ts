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
};

export const DownloadArchiveSchemas = {
  "downloadArchive.read": z.strictObject({}),
  "downloadArchive.chooseDirectory": DownloadArchiveRevisionSchema,
  "downloadArchive.clearDirectory": DownloadArchiveRevisionSchema,
  "downloadArchive.setAccount": DownloadArchiveAccountSchema,
};
