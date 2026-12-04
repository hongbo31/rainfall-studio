import { z } from "zod";

const account = z.strictObject({ accountId: z.uuid() });
const creatorId = z.string().regex(/^[1-9][0-9]*$/u);

export const miguLoginSchemas = {
  "migu.credentials.status": account,
  "migu.credentials.read": account,
  "migu.credentials.save": account.extend({
    username: z.string().trim().min(1).max(320),
    password: z.string().min(1).max(1024),
    consent: z.literal(true),
  }),
  "migu.credentials.clear": account,
  "migu.identity.read": account,
  "migu.identity.confirm": account.extend({ creatorId }),
  "migu.run.confirmIdentity": account.extend({ confirmationId: z.uuid() }),
};

export type MiguLoginCredentialStatus = { configured: boolean; available: boolean; maskedUsername?: string };
export type MiguLoginCredentialValues = { username: string; password: string };
export type MiguLoginCredentialInput = z.infer<typeof miguLoginSchemas["migu.credentials.save"]>;
export type MiguCreatorIdentity = { creatorId: string; confirmed: boolean; maskedAccount?: string };
export const MiguIdentityConfirmationSchema = z.strictObject({
  confirmationId: z.uuid(),
  creatorId,
  maskedAccount: z.string().regex(/^[^\s\p{C}]\*\*$/u).optional(),
});
export type MiguIdentityConfirmation = z.infer<typeof MiguIdentityConfirmationSchema>;
export type MiguPasswordLogin = () => Promise<{ username: string; password: string; check: () => Promise<void> }>;

const miguLoginSteps = new Set(["checking-login", "logging-in", "waiting-login", "confirming-identity"]);
export function isMiguLoginStep(step: string): boolean {
  return miguLoginSteps.has(step);
}

export const miguLoginTerms = Object.freeze({
  service: "https://passport.migu.cn/portal/protocol?sourceid=220029",
  privacy: "https://passport.migu.cn/portal/privacy/protocol?sourceid=220029",
});

export const miguLoginErrors = {
  MIGU_LOGIN_UNVERIFIED: "无法确认咪咕官网登录状态，请打开该账号的专属窗口核对。",
  MIGU_LOGIN_FORM_UNVERIFIED: "无法识别咪咕密码登录页面，请打开该账号的专属窗口核对。",
  MIGU_LOGIN_CREDENTIALS_REQUIRED: "请为该咪咕账号配置账号密码，或在专属窗口登录。",
  MIGU_LOGIN_CREDENTIALS_UNAVAILABLE: "无法使用该咪咕账号的登录配置，请重新配置或在专属窗口登录。",
  MIGU_LOGIN_CONFIG_CHANGED: "咪咕登录配置已变化，请重新扫描并确认发布。",
  MIGU_LOGIN_REJECTED: "咪咕拒绝登录，请核对账号密码。",
  MIGU_LOGIN_CHALLENGE_REQUIRED: "咪咕需要人工验证，请打开该账号的专属窗口处理。",
  MIGU_LOGIN_TERMS_REQUIRED: "咪咕需要确认登录条款，请打开该账号的专属窗口处理。",
  MIGU_LOGIN_OUTCOME_UNKNOWN: "登录结果待核对，请打开该账号的专属窗口查看。",
  MIGU_IDENTITY_LOADING_TIMEOUT: "咪咕官网页面加载超时，请等页面加载完成后重试。",
  MIGU_IDENTITY_UNVERIFIED: "无法核对咪咕发布账号，请打开该账号的专属窗口核对达人 ID。",
  MIGU_IDENTITY_CONFIRMATION_REQUIRED: "请在账号管理打开咪咕专属登录窗口，并通过「核对发布后台」确认达人 ID 后再运行计划。",
  MIGU_IDENTITY_CONFIRMATION_EXPIRED: "咪咕发布账号核对已失效，请重新扫描并确认发布。",
};
