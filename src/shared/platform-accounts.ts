import { z } from "zod";
import { platformTargets, type PlatformTarget } from "./platform-config";

export const accountProviders = [...platformTargets, "miaoxiang", "tme", "suno", "suno_cn", "yourmusic", "doubao_web", "netease_tianyin"] as const;
export const AccountProviderSchema = z.enum(accountProviders);
export const PlatformAccountSaveSchema = z.object({
  id: z.uuid().optional(),
  requestId: z.uuid().optional(),
  provider: AccountProviderSchema,
  name: z.string().trim().min(1).max(100),
  dailyLimit: z.number().int().min(0).max(10000),
});
export const PlatformAccountIdSchema = z.strictObject({ accountId: z.uuid() });
export const AccountWorkWindowSchema = PlatformAccountIdSchema.extend({artistId:z.uuid().optional()});
export const defaultFanqieAccountId = "ea76a486-a79d-4ee7-aa4d-c68e4577f975";

export type AccountProvider = z.infer<typeof AccountProviderSchema>;
export type AccountLoginState = "valid" | "expired" | "unknown";
export type PlatformAccount = {
  id: string;
  provider: AccountProvider;
  name: string;
  dailyLimit: number;
  authStatus?: string;
};

export function accountSupportsTarget(provider: string, target: PlatformTarget) {
  return provider === target || (provider === "tme" && (target === "qqmusic" || target === "kugou"));
}

export function usesLocalStyleTemplates(provider: AccountProvider) {
  return provider === "fanqie" || provider === "netease";
}

export function fanqieStyleTemplateName(promptId: string | null | undefined,
  prompts: readonly { id: string; name: string }[] | undefined, readFailed: boolean) {
  if (!promptId) return "未关联提示词引擎";
  return prompts?.find(prompt => prompt.id === promptId)?.name
    ?? (readFailed ? "提示词引擎读取失败" : prompts ? "提示词引擎不可用" : "正在读取提示词引擎…");
}
