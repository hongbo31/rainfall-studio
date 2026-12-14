import { z } from "zod";

export const DoubaoReviewSettingsSchema = z.strictObject({
  maxRounds: z.number().int().min(1).max(10),
  targetScore: z.number().int().min(1).max(100),
});
export type DoubaoReviewSettings = z.infer<typeof DoubaoReviewSettingsSchema>;
