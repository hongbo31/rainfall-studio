import { z } from "zod";
import { PlatformTargetSchema, type PlatformTarget } from "./platform-config";

const searchText = z.string().trim().max(500).optional();
export const publicationHistoryStatuses = ["contract_pending", "submitted", "reviewing", "published", "rejected", "withdrawn"] as const;
export const PublicationHistoryQuerySchema = z.strictObject({
  day: z.iso.date().optional(),
  platform: PlatformTargetSchema.or(z.literal("tme")).optional(),
  accountId: searchText,
  officialWorkId: searchText,
  status: z.enum(publicationHistoryStatuses).optional(),
  singer: searchText,
  promptEngine: searchText,
  title: searchText,
  page: z.number().int().positive().max(1_000_000).default(1),
  fresh: z.boolean().optional(),
});
export const PublicationHistoryExportQuerySchema = PublicationHistoryQuerySchema.omit({ page: true, fresh: true });
export type PublicationHistoryQuery = z.input<typeof PublicationHistoryQuerySchema>;
export type PublicationHistoryExportQuery = z.input<typeof PublicationHistoryExportQuerySchema>;
export type PublicationHistoryPlatform = NonNullable<PublicationHistoryQuery["platform"]>;
export type PublicationHistoryStatus = (typeof publicationHistoryStatuses)[number];
export const publicationHistoryStatusLabels: Record<PublicationHistoryStatus, string> = {
  contract_pending: "待授权", submitted: "已投稿", reviewing: "审核中", published: "已上架",
  rejected: "审核未通过", withdrawn: "已下架",
};

export const publicationHistoryWorkbookMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export type PublicationHistoryExport = { fileName: string; rowCount: number; contentsBase64: string };

export type PublicationHistoryRow = {
  id: string;
  title: string;
  platform: PublicationHistoryPlatform;
  destinations?: PlatformTarget[];
  singer?: string;
  promptEngine?: string;
  accountName?: string;
  officialWorkId?: string;
  status: PublicationHistoryStatus;
  source: "platform" | "user";
  day: string | null;
  time: string | null;
  timeSource: "official" | "recorded" | "unknown";
};

export type PublicationHistoryPage = {
  today: string;
  total: number;
  pageSize: number;
  rows: PublicationHistoryRow[];
};
