import { z } from "zod";

export const automationPlatformNames = {
  fanqie: "番茄音乐",
  migu: "咪咕音乐",
  yourmusic: "谱乐 AI",
  suno_cn: "苏诺之音",
  qishui: "汽水音乐",
  tme: "腾讯音乐",
} as const;

export const automationPlatformSchema = z.enum(["fanqie", "migu", "yourmusic", "suno_cn"]);
export const automationBrowserModeSchema = z.enum(["visible", "background"]);
export const defaultAutomationBrowserMode = "background" as const;
export const automationBrowserUpdateSchema = z.strictObject({ mode: automationBrowserModeSchema });
export type AutomationPlatform = z.infer<typeof automationPlatformSchema>;
export type AutomationBrowserMode = z.infer<typeof automationBrowserModeSchema>;
export type AutomationBrowserPreference = z.infer<typeof automationBrowserUpdateSchema>;

export const legacyAutomationBrowserModesSchema = z.partialRecord(automationPlatformSchema, automationBrowserModeSchema);
const automationEvidencePlatformSchema = automationPlatformSchema.or(z.enum(["qishui", "tme"]));
export type AutomationEvidencePlatform = z.infer<typeof automationEvidencePlatformSchema>;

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
});
export type SunoWavDiagnostic = z.infer<typeof sunoWavDiagnosticSchema>;

export const automationFailureSchema = z.object({
  id: z.uuid(),
  platform: automationEvidencePlatformSchema,
  at: z.iso.datetime(),
  step: z.string().max(96),
  code: z.string().max(96).optional(),
  runId: z.uuid().optional(),
  hasScreenshot: z.boolean(),
  screenshotReason: z.string().max(48).optional(),
  sunoWav: sunoWavDiagnosticSchema.optional(),
});
export type AutomationFailure = z.infer<typeof automationFailureSchema>;
