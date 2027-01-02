import { z } from "zod";
import { DoubaoReviewSettingsSchema } from "./doubao-review-settings";
import { lyricStyleGuidanceLimit } from "./lyric-styles";

export const DoubaoLyricOptionsSchema = z.strictObject({
  accountId: z.uuid(),
  mode: z.enum(["fast", "expert"]),
  maxRounds: z.number().int().min(1).max(10),
  targetScore: z.number().int().min(0).max(100),
  // Some saved plan configurations contain this marker.
  reviewPolicy: z.literal("configured").optional(),
  reviewSettings: DoubaoReviewSettingsSchema.optional(),
});
const start = DoubaoLyricOptionsSchema.extend({ requestId: z.uuid(), promptTemplateId: z.uuid(), promptText: z.string().trim().min(1).max(50_000).optional(),
  styleGuidance: z.string().trim().min(1).max(lyricStyleGuidanceLimit).optional() });
export const doubaoLyricSchemas = {
  "doubaoLyrics.start": start,
  "doubaoLyrics.startReviewed": start.extend({ reviewSettings: DoubaoReviewSettingsSchema }),
  "doubaoLyrics.status": z.strictObject({ accountId: z.uuid(), requestId: z.uuid().optional() }),
  "doubaoLyrics.stop": z.strictObject({ accountId: z.uuid(), requestId: z.uuid() }),
};
export type DoubaoLyricOptions = z.infer<typeof DoubaoLyricOptionsSchema>;
export const defaultDoubaoLyricOptions: DoubaoLyricOptions = {
  accountId: "", mode: "fast", maxRounds: 1, targetScore: 90,
};
export const doubaoReasonLabels: Record<string, string> = {
  DOUBAO_ACCOUNT_REQUIRED: "请选择可用的豆包账号",
  DOUBAO_ACCOUNT_BUSY: "此豆包账号正在作词，请等待当前任务结束",
  DOUBAO_ENGINE_REQUIRED: "请为本次创作选择含内容的提示词引擎",
  DOUBAO_LYRIC_CONFIG_REQUIRED: "请配置豆包作词节点",
  DOUBAO_LYRICS_IN_PROGRESS: "豆包网页作词中",
  DOUBAO_LOGIN_REQUIRED: "请在账号管理打开此豆包账号的专属窗口完成登录",
  DOUBAO_SESSION_UNKNOWN: "无法确认豆包登录状态，请核对专属窗口",
  DOUBAO_VERIFICATION_REQUIRED: "豆包要求验证，请在此账号的专属窗口完成验证",
  DOUBAO_MODE_UNAVAILABLE: "豆包网页未提供所选模式，请在专属窗口核对",
  DOUBAO_BROWSER_UNAVAILABLE: "无法打开豆包创作页面，请检查网络和账号窗口",
  DOUBAO_NEW_CHAT_FAILED: "豆包新对话未就绪，提示词尚未发送。请在账号专属窗口检查新对话入口和输入框后重试",
  DOUBAO_NEW_CHAT_NOT_EMPTY: "豆包当前对话仍有历史消息，提示词尚未发送。请在专属窗口新建空白对话后重试",
  DOUBAO_ACTIVE_GENERATION: "豆包仍在生成上一轮内容，提示词尚未发送。请等待生成结束后重试",
  DOUBAO_REPLY_INTERRUPTED: "豆包本轮没有返回完整结果。请先核对该账号专属窗口中的原对话，确认是否已有回复后再重试",
  DOUBAO_BROWSER_ACTION_TIMEOUT: "豆包网页操作等待超时，无法确认提示词是否已送达。请先核对专属窗口中的原对话，再决定是否重试",
  DOUBAO_BROWSER_ACTION_FAILED: "豆包网页操作未完成，无法确认提示词是否已送达。请先核对专属窗口中的原对话，再决定是否重试",
  DOUBAO_WORKFLOW_REPLACED: "旧版作词流程已结束，请核对原对话或历史记录后再开始新任务",
  DOUBAO_REPLY_TIMEOUT: "等待本轮豆包回复超时，请核对原对话",
  DOUBAO_PROMPT_INCOMPLETE: "豆包输入框未接收完整提示词，请核对引擎长度和网页状态",
  DOUBAO_REPLY_INVALID: "豆包连续返回了无法采用的内容，请检查引擎要求及原对话",
  LYRIC_STYLE_OR_THEME_MISMATCH: "优化稿与本次风格或主题不符，请核对引擎与蓝本",
  DOUBAO_LYRIC_SETUP_FAILED: "豆包作词任务创建失败，请检查节点配置",
  DOUBAO_REQUEST_CONFLICT: "此次请求与已保存的豆包任务不一致",
  DOUBAO_RUN_MISSING: "找不到该账号的作词记录",
};
export type DoubaoLyricStart = z.infer<(typeof doubaoLyricSchemas)["doubaoLyrics.start"]>;
export type DoubaoKind = "vocal" | "instrumental" | "inspiration";
export type DoubaoPhase = "generate" | "review" | "rewrite" | "title";
export type DoubaoReview = { round: number; score: number; analysis: string; lyrics: string; styleMatches?: boolean; themeMatches?: boolean };
export type DoubaoLyricResult = {
  title: string; alternateTitle: string; style: string; lyrics?: string; blueprints?: string[];
};
export type DoubaoLyricRun = DoubaoLyricStart & {
  state: "queued" | "running" | "completed" | "failed" | "stopped";
  phase: DoubaoPhase; round: number; score?: number; reason?: string; result?: DoubaoLyricResult;
  reviews?: DoubaoReview[];
  targetMet?: boolean;
  selectedRound?: number;
  owner?: { runId: string; itemId: string; attemptId: string };
};
