import { z } from "zod";

export const automationPlatformNames = {
  fanqie: "番茄音乐",
  migu: "咪咕音乐",
  yourmusic: "谱乐 AI",
  suno_cn: "苏诺之音",
  qishui: "汽水音乐",
  tme: "腾讯音乐",
  doubao_web: "豆包网页",
  tianyin: "网易天音",
  netease: "网易云音乐",
} as const;

export const automationPlatformSchema = z.enum(["fanqie", "migu", "yourmusic", "suno_cn"]);
export const automationBrowserModeSchema = z.enum(["visible", "background"]);
export const defaultAutomationBrowserMode = "background" as const;
export const automationBrowserUpdateSchema = z.strictObject({ mode: automationBrowserModeSchema });
export type AutomationPlatform = z.infer<typeof automationPlatformSchema>;
export type AutomationBrowserMode = z.infer<typeof automationBrowserModeSchema>;
export type AutomationBrowserPreference = z.infer<typeof automationBrowserUpdateSchema>;

export const legacyAutomationBrowserModesSchema = z.partialRecord(automationPlatformSchema, automationBrowserModeSchema);
const automationEvidencePlatformSchema = automationPlatformSchema.or(z.enum(["qishui", "tme", "doubao_web", "tianyin", "netease"]));
export type AutomationEvidencePlatform = z.infer<typeof automationEvidencePlatformSchema>;
export const automationAttemptIdSchema = z.string().min(1).max(300).regex(/^[a-z0-9_.:-]+$/iu);

export const sunoWavDiagnosticSchema = z.object({
  version: z.enum(["A", "B"]),
  phase: z.enum(["menu", "prepare", "receive", "transfer"]),
  elapsedMs: z.number().int().nonnegative(),
  prepareRequests: z.number().int().nonnegative(),
  menuRetries: z.number().int().nonnegative(),
  providerRetries: z.number().int().nonnegative(),
  providerRefreshes: z.number().int().nonnegative().optional(),
  stalledRefreshes: z.number().int().nonnegative(),
  receiveRetries: z.number().int().nonnegative(),
  providerNotice: z.enum(["timeout", "conversion-rejected"]).optional(),
  menuReadyMs: z.number().int().nonnegative().optional(),
  menuStage: z.enum(["identity-check", "more-found", "menu-opened", "legacy-submenu", "open-check-failed", "action-search", "action-missing", "action-found", "clicking-action", "action-clicked"]).optional(),
  firstPreparationSignalMs: z.number().int().nonnegative().optional(),
  network: z.object({
    requests: z.number().int().nonnegative(),
    failedRequests: z.number().int().nonnegative(),
    httpErrorResponses: z.number().int().nonnegative(),
    lastHttpErrorStatus: z.number().int().min(400).max(599).optional(),
    lastBrowserError: z.string().regex(/^ERR_[A-Z0-9_]{1,64}$/u).optional(),
    slowestResponseMs: z.number().int().nonnegative().optional(),
  }).optional(),
});
export type SunoWavDiagnostic = z.infer<typeof sunoWavDiagnosticSchema>;

export const automationFailureSchema = z.object({
  id: z.uuid(),
  platform: automationEvidencePlatformSchema,
  at: z.iso.datetime(),
  step: z.string().max(96),
  code: z.string().max(96).optional(),
  runId: z.uuid().optional(),
  attemptId: automationAttemptIdSchema.optional(),
  hasScreenshot: z.boolean(),
  hasHtml: z.boolean().optional(),
  htmlReason: z.string().max(48).optional(),
  screenshotReason: z.string().max(48).optional(),
  sunoWav: sunoWavDiagnosticSchema.optional(),
});
export type AutomationFailure = z.infer<typeof automationFailureSchema>;

export const automationFailureHistoryRequestSchema = z.strictObject({ date: z.iso.date().optional() });
export type AutomationFailureHistory = {
  date: string;
  days: { date: string; count: number }[];
  failures: AutomationFailure[];
};
