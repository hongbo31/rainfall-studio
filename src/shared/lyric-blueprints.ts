import { z } from "zod";

const promptId = z.strictObject({ id: z.uuid() });
const referenceCount = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export const lyricBlueprintWindow = 500;

export const lyricBlueprintSchemas = {
  "promptLibrary.blueprints.read": promptId,
  "promptLibrary.blueprints.save": promptId.extend({ count: referenceCount.nullable() }),
};

export type SaveLyricBlueprintConfig = z.infer<typeof lyricBlueprintSchemas["promptLibrary.blueprints.save"]>;
export type LyricBlueprintCount = z.infer<typeof referenceCount>;
export type LyricBlueprintLibraryView = {
  count: LyricBlueprintCount | null;
  effectiveCount: LyricBlueprintCount | null;
  recent: number;
  recentTitles: string[];
};

// Read saved tracks from older executions without using their selection algorithm.
export type LyricBlueprintSelection = {
  requestedCount: Exclude<LyricBlueprintCount, 0>;
  tracks: {
    title: string;
    artist: string;
    trackUrl: string;
    sourceUrl: string;
    sourceName: string;
    observedOn: string;
    rank?: number;
    notes?: string;
  }[];
  selectedAt: string;
};
