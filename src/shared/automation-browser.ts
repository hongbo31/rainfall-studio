import { z } from "zod";

export const automationPlatformSchema = z.enum(["fanqie", "migu", "yourmusic", "suno_cn"]);
export const automationBrowserModeSchema = z.enum(["visible", "background"]);
export const defaultAutomationBrowserMode = "background" as const;
export const automationBrowserUpdateSchema = z.strictObject({ mode: automationBrowserModeSchema });
export type AutomationPlatform = z.infer<typeof automationPlatformSchema>;
export type AutomationBrowserMode = z.infer<typeof automationBrowserModeSchema>;
export type AutomationBrowserPreference = z.infer<typeof automationBrowserUpdateSchema>;

export const legacyAutomationBrowserModesSchema = z.partialRecord(automationPlatformSchema, automationBrowserModeSchema);
