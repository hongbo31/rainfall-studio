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
