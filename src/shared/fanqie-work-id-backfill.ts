import { z } from "zod";
import { fanqieOriginalWorkIdSchema } from "./fanqie-downloads";
import { PlatformAccountIdSchema } from "./platform-accounts";

export const fanqieWorkIdSchemas = {
  "fanqie.workIds.start": PlatformAccountIdSchema,
  "fanqie.workIds.status": PlatformAccountIdSchema,
  "fanqie.workIds.stop": PlatformAccountIdSchema,
  "fanqie.workIds.resume": PlatformAccountIdSchema,
  "fanqie.workIds.openLogin": PlatformAccountIdSchema,
};
export type FanqieWorkIdMethod = keyof typeof fanqieWorkIdSchemas;
export const isFanqieWorkIdMethod = (method: string): method is FanqieWorkIdMethod => Object.hasOwn(fanqieWorkIdSchemas, method);

const hashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
export const FanqieWorkIdCandidateSchema = z.strictObject({
  key: z.string().min(1).max(500), title: z.string().trim().min(1).max(500), fingerprint: hashSchema,
  baselineIds: z.array(fanqieOriginalWorkIdSchema).optional(), submittedAt: z.string().optional(),
  accountKey: hashSchema.optional(), ambiguous: z.boolean().optional(),
});
export type FanqieWorkIdCandidate = z.infer<typeof FanqieWorkIdCandidateSchema>;
export const FanqieWorkIdSaveSchema = PlatformAccountIdSchema.extend({
  accountKey: hashSchema, candidate: FanqieWorkIdCandidateSchema, officialWorkId: fanqieOriginalWorkIdSchema,
});
export type FanqieWorkIdSave = z.infer<typeof FanqieWorkIdSaveSchema>;

export type FanqieWorkIdIssue = {
  title: string;
  outcome: "not_found" | "needs_review" | "failed";
  reason?: string;
};

export type FanqieWorkIdStatus = {
  accountId: string;
  runId: string;
  phase: "loading" | "running" | "login_required" | "completed" | "stopped" | "failed";
  total: number;
  checked: number;
  filled: number;
  notFound: number;
  needsReview: number;
  failed: number;
  currentTitle?: string;
  reason?: string;
  stopRequested?: boolean;
  issues: FanqieWorkIdIssue[];
};
