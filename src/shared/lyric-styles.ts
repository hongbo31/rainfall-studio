import { z } from "zod";

export const lyricStyleZipLimit = 24 * 1024 * 1024;
export const lyricStyleChunkSize = 400_000;
export const lyricStylePageSize = 20;
export const lyricStyleIdSchema = z.string().trim().min(1).max(120);
export const lyricStyleGuidanceLimit = 1200;

export type LyricStyleSource = { promptTemplateId?: string | null; lyricStyleId?: string | null };
export type LyricStyleReference = {
  id: string; title: string; category: string; singer?: string; emotion: string; rules: string[]; music: string;
};
export type LyricStyleList = {
  genres: string[]; ages: string[]; emotions: string[];
  rows: Omit<LyricStyleReference, "rules" | "music">[];
  count: number; total: number; page: number;
};

export const lyricStyleSchemas = {
  "lyricStyles.uploadChunk": z.strictObject({ uploadId: z.uuid(), index: z.number().int().nonnegative(),
    total: z.number().int().min(1).max(Math.ceil(lyricStyleZipLimit / lyricStyleChunkSize)),
    base64: z.string().min(1).max(Math.ceil(lyricStyleChunkSize / 3) * 4) }),
  "lyricStyles.options": z.strictObject({}),
  "lyricStyles.list": z.strictObject({ genre: z.string().max(120).optional(), age: z.string().max(120).optional(), emotion: z.string().max(120),
    query: z.string().trim().max(120), includeInstrumental: z.boolean(), page: z.number().int().min(1).max(500) }),
  "lyricStyles.read": z.strictObject({ ids: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).min(1).max(2) }),
};
