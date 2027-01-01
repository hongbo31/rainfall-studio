import { z } from "zod";
import { PlatformAccountIdSchema } from "./platform-accounts";

export const neteaseLoginUrl = "https://music.163.com/#/login?targetUrl=https%3A%2F%2Fmusic.163.com%2Fst%2Fmusician";
export const neteaseTerms = {
  neteaseService: "https://st.music.163.com/official-terms/service",
  neteasePrivacy: "https://st.music.163.com/official-terms/privacy",
  neteaseChildren: "https://st.music.163.com/official-terms/children",
} as const;
export const neteaseCredentials = PlatformAccountIdSchema.extend({
  phone: z.string().trim().regex(/^1\d{10}$/u),
  password: z.string().min(1).max(256),
  consent: z.literal(true),
});
export type NeteaseCredentialStatus = { configured: boolean; available: boolean; maskedPhone?: string };
export const neteaseLoginMessages: Record<string, string> = {
  NETEASE_PROFILE_IN_USE: "网易云音乐账号目录被其他浏览器进程占用。请在原窗口继续，或等占用结束后重试。",
  NETEASE_BROWSER_START_FAILED: "网易云音乐专属浏览器启动失败。请检查浏览器安装和账号目录占用情况后重试。",
  NETEASE_WINDOW_CLOSED: "网易云音乐专属窗口已关闭，请重新打开。",
  TIANYIN_PHONE_INVALID: "登录配置不可用，请在账号管理重新保存手机号和密码。",
  TIANYIN_LOGIN_SLIDER: "网易要求滑块验证，已暂停登录。请在专属窗口手动完成拼图。",
  TIANYIN_LOGIN_DEVICE: "网易要求原登录设备扫码，已暂停登录。请用原设备扫码确认。",
  TIANYIN_LOGIN_SECURITY: "网易要求安全验证，已暂停登录。请在专属窗口完成验证。",
  TIANYIN_LOGIN_TERMS: "官网协议已变化，请在专属窗口核对并确认。",
  TIANYIN_LOGIN_REJECTED: "网易未接受本次登录，请核对手机号和密码。",
  TIANYIN_LOGIN_UNKNOWN: "未能确认网易登录结果，请在专属窗口核对登录状态。",
  TIANYIN_LOGIN_BUSY: "该账号正在登录，请稍后刷新登录状态。",
};
