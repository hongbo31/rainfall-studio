import { z } from "zod";
import { maxPublicationWorks } from "./platform-config";

export const qishuiOrigin = "https://music.douyin.com";
export const qishuiCreateUrl = qishuiOrigin + "/studio/create";
export const qishuiPublishUrl = qishuiOrigin + "/console/publish?source=nav";
export const qishuiModels = ["Sodance v3.0", "MiniMax v2.6", "TemPolor v4.1a", "音潮 v3.0",
  "SeedMusic v1.0 preview", "TemPolor v4.0", "Sway v5.5"] as const;
export const qishuiRegions = { global: "全球", china: "中国（含港澳台）", mainland: "中国大陆" } as const;
export const qishuiPromptLimit = 1000;
export const qishuiInstrumentalStyleSuffix = "\n纯音乐，无人声、无歌词。";
const account = z.strictObject({ accountId: z.uuid() });
export const QishuiStudioSettingsSchema = account.extend({
  promptTemplateId: z.uuid().nullable(),
  songType: z.enum(["vocal", "instrumental"]),
  region: z.enum(["global", "china", "mainland"]),
  artistLink: z.literal("none"),
  voice: z.enum(["male", "female"]),
});
export type QishuiStudioSettings = z.infer<typeof QishuiStudioSettingsSchema>;
const styleName = z.string().trim().min(1).max(60).normalize();
export const QishuiStyleInputSchema = QishuiStudioSettingsSchema.extend({
  templateId: z.uuid().optional(), name: styleName,
});
export type QishuiStyleTemplate = { id: string; name: string; isDefault: boolean; settings: QishuiStudioSettings };

export function resolveQishuiPlanStyle(styles: readonly QishuiStyleTemplate[], selection: {
  styleTemplateId?: string;
  promptTemplateId?: string;
}) {
  if (selection.styleTemplateId) return styles.find(style => style.id === selection.styleTemplateId);
  const defaultStyle = styles.find(style => style.isDefault);
  const legacyPromptId = selection.promptTemplateId;
  if (!legacyPromptId || defaultStyle?.settings.promptTemplateId === legacyPromptId) return defaultStyle;
  const matches = styles.filter(style => style.settings.promptTemplateId === legacyPromptId);
  if (matches.length === 1) return matches[0];
}

const studioInput = account.extend({
  requestId: z.uuid(),
  creationMode: z.enum(["inspiration", "professional"]),
  model: z.enum(qishuiModels).optional(),
  inspiration: z.string().trim().max(qishuiPromptLimit),
  style: z.string().trim().max(qishuiPromptLimit),
  lyrics: z.string().max(2000),
});
export type QishuiStudioInput = z.infer<typeof studioInput>;
export const qishuiStudioSchemas = {
  "qishui.studio.settings": account,
  "qishui.studio.save": QishuiStudioSettingsSchema,
  "qishui.studio.styles.list": account,
  "qishui.studio.styles.save": QishuiStyleInputSchema,
  "qishui.studio.start": studioInput,
  "qishui.studio.status": account,
  "qishui.studio.stop": account.extend({ requestId: z.uuid() }),
  "qishui.studio.openRun": account.extend({ requestId: z.uuid() }),
  "qishui.studio.authorize": account.extend({ requestId: z.uuid(), confirmed: z.literal(true) }),
};
export type QishuiStudioRun = {
  requestId: string;
  state: "running" | "authorization" | "completed" | "failed" | "stopped" | "unknown";
  step: string;
  title?: string;
  reason?: string;
  terms?: string;
  screenshotId?: string;
};
export const QishuiStudioCheckpointSchema = account.extend({
  requestId: z.uuid(),
  phase: z.enum(["generating", "submitting", "reviewing"]),
  title: z.string().trim().min(1).max(200).optional(),
  promptTemplateId: z.uuid().nullable(),
  promptEngine: z.string().optional(),
  at: z.iso.datetime(),
});
export type QishuiStudioCheckpoint = z.infer<typeof QishuiStudioCheckpointSchema>;

export const qishuiStudioCreationErrors = {
  QISHUI_GENERATE_UNAVAILABLE: "汽水官网没有显示可用的生成按钮；请核对创作模式、模型、输入内容和页面提示。",
  QISHUI_GENERATE_BUTTON_OBSCURED: "汽水生成按钮滚动到视口后，按钮内部仍未找到安全点击位置；可能被页面浮层遮挡。本次未提交，请关闭遮挡内容后重试。",
  QISHUI_GENERATE_BUTTON_NOT_ACTIONABLE: "汽水生成按钮可见，但页面变化期间未能通过安全点击检查；可能有悬停动画、位置变化或浮层拦截。本次未提交，请查看失败截图后重试。",
  QISHUI_STUDIO_LOGIN_REQUIRED: "汽水页面显示当前账号未登录或需要登录后创作；请先在该账号的汽水专属窗口完成登录，再重新运行。",
  QISHUI_STUDIO_PAGE_LOADING_TIMEOUT: "汽水创作页在 25 秒内仍未完成加载；请检查官网窗口和网络连接后重试。",
  QISHUI_STUDIO_CREATION_ENTRY_MISSING: "已打开汽水官网，但没有找到创作入口；页面结构可能已变化，请查看本次失败截图。",
  QISHUI_STUDIO_CREATION_ENTRY_CLICK_FAILED: "找到汽水创作入口，但入口不可点击；可能被弹窗遮挡或官网控件已变化，请查看失败截图。",
  QISHUI_STUDIO_CREATION_ENTRY_AMBIGUOUS: "汽水页面出现多个创作入口，无法安全确定操作目标；请查看本次失败截图。",
  QISHUI_STUDIO_CREATION_PANEL_TIMEOUT: "汽水创作入口已识别，但创作模式面板在 25 秒内没有打开；请查看官网窗口和失败截图。",
  QISHUI_STUDIO_CREATION_PANEL_AMBIGUOUS: "汽水页面出现多个创作模式面板，无法安全确定操作目标；请查看本次失败截图。",
  QISHUI_STUDIO_PAGE_CHANGED: "自动化页面已离开汽水创作台，操作已停止；请确认汽水专属窗口仍停留在创作页后重试。",
  // Keep this message for older saved runs; new executions use the specific reasons above.
  QISHUI_STUDIO_LOGIN_OR_PAGE_REQUIRED: "未能识别汽水登录状态或创作入口；请查看历史执行截图和日志。",
  QISHUI_STUDIO_MODE_UNAVAILABLE: "未能在汽水官网切换到所选创作模式",
  QISHUI_STUDIO_INSPIRATION_UNVERIFIED: "未能确认汽水官网已写入完整的灵感内容",
  QISHUI_STUDIO_PURE_MUSIC_UNVERIFIED: "未能确认汽水官网的纯音乐开关已切换",
  QISHUI_STUDIO_LYRICS_UNVERIFIED: "未能确认汽水官网已写入完整的歌词",
  QISHUI_STUDIO_STYLE_UNVERIFIED: "未能确认汽水官网已写入完整的风格描述",
  QISHUI_STUDIO_VOICE_UNVERIFIED: "未能确认汽水官网已选中配置的人声性别",
};

export const qishuiStudioStepLabels: Record<string, string> = {
  "opening-studio": "正在打开汽水创作台",
  "filling-creation": "正在设置创作参数",
  generating: "正在等待两首候选歌曲",
  "opening-release": "正在打开全曲发行",
  "waiting-release-data": "正在等待完整版音频和抖音音频片段加载",
  "opening-release-settings": "正在确认汽水发布设置已打开",
  "filling-release": "正在填写发行选项",
  "waiting-authorization": "正在等待官网弹出歌曲授权确认",
  "reviewing-authorization": "等待确认歌曲授权",
  "submitting-release": "正在提交授权",
  "waiting-review": "正在等待审核回执",
  "in-review": "已完成作品上传，审核中",
};
export const QishuiReleaseSchema = z.strictObject({
  accountId: z.uuid(),
  workIds: z.array(z.uuid()).min(1).max(maxPublicationWorks),
});
export type QishuiSessionState = "closed" | "login_required" | "studio_ready" | "release_page" | "release_form" | "unverified";

export const QishuiFillSchema = z.strictObject({
  accountId:z.uuid(), workId:z.uuid(), planRunId:z.uuid().optional(), variant:z.enum(['A','B']),
  useVersionMetadata:z.literal(true).optional(),
  performer:z.string().trim().min(1).max(100),
  lyricist:z.string().trim().min(1).max(100),
  composer:z.string().trim().min(1).max(100),
  ai:z.boolean(), aiTool:z.enum(['Suno','Udio','天音','海绵音乐','腾讯启明星','天工AI','Mureka','其他']),
});
export type QishuiFillInput=z.infer<typeof QishuiFillSchema>;
export const QishuiJobSchema=z.strictObject({accountId:z.uuid(),workId:z.uuid(),planRunId:z.uuid().optional()});
export const QishuiAuthorizationSchema=QishuiJobSchema.extend({mode:z.enum(['exclusive_agency','exclusive','nonexclusive'])});
export const QishuiAcceptSchema=QishuiJobSchema.extend({reviewToken:z.uuid(),contractHash:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)});
export type QishuiJobStage='prepared'|'running'|'form_ready'|'authorization'|'contract_review'|'verification_required'|'unknown';
export type QishuiMaterial={file:string;sha256:string;bytes:number};
export type QishuiWorkSource={workId:string;artistId:string;title:string;lyrics:string;instrumental:boolean;audio:QishuiMaterial;cover:QishuiMaterial;fingerprint:string};
