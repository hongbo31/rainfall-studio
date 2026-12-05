import { z } from "zod";

const promptId = z.strictObject({ id: z.uuid() });
const referenceCount = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export const lyricBlueprintSourceLimit = 8;
export const lyricBlueprintImportLimit = 1_000_000;
export const lyricBlueprintWindow = 500;

export function neteaseBlueprintChartUrl(id: string) {
  return "https://music.163.com/discover/toplist?id=" + id;
}

export function normalizeLyricBlueprintSource(value: string) {
  const match = /^https:\/\/music\.163\.com\/(?:#\/)?discover\/toplist\?id=([1-9]\d{0,15})$/u.exec(value.trim());
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw Error("LYRIC_BLUEPRINT_SOURCE_UNSUPPORTED");
  return neteaseBlueprintChartUrl(match[1]);
}

const publicLink = z.string().trim().min(1).max(600).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port;
  } catch { return false; }
});

export const lyricBlueprintTrackSchema = z.strictObject({
  title: z.string().trim().min(1).max(180),
  artist: z.string().trim().min(1).max(200),
  trackUrl: publicLink,
  sourceUrl: publicLink,
  sourceName: z.string().trim().min(1).max(180),
  observedOn: z.iso.date(),
  rank: z.number().int().positive().max(10_000).optional(),
  notes: z.string().trim().max(400).optional(),
});

export const lyricBlueprintSchemas = {
  "promptLibrary.blueprints.read": promptId,
  "promptLibrary.blueprints.save": promptId.extend({
    count: referenceCount.nullable(),
    sources: z.array(z.string().trim().min(1).max(600)).max(lyricBlueprintSourceLimit),
  }),
  "promptLibrary.blueprints.sync": promptId,
  "promptLibrary.blueprints.import": promptId.extend({ text: z.string().min(1).max(lyricBlueprintImportLimit) }),
};

export type SaveLyricBlueprintConfig = z.infer<typeof lyricBlueprintSchemas["promptLibrary.blueprints.save"]>;
export type ImportLyricBlueprints = z.infer<typeof lyricBlueprintSchemas["promptLibrary.blueprints.import"]>;
export type LyricBlueprintTrack = z.infer<typeof lyricBlueprintTrackSchema>;
export type LyricBlueprintCount = z.infer<typeof referenceCount>;
export type LyricBlueprintSelection = {
  requestedCount: Exclude<LyricBlueprintCount, 0>;
  tracks: LyricBlueprintTrack[];
  selectedAt: string;
};
export type LyricBlueprintLibraryView = {
  count: LyricBlueprintCount | null;
  effectiveCount: LyricBlueprintCount;
  sources: string[];
  candidates: number;
  recent: number;
  available: number;
  lastSyncedAt: string | null;
  failedSources?: number;
};
