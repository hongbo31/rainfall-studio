import { z } from "zod";
import { PlatformAccountIdSchema } from "./platform-accounts";
import { MiguTemplateSchema } from "./migu";

const versions = ["录音室", "混音", "伴奏", "现场", "Demo"] as const;
const yesNo = ["是", "否"] as const;
export const neteaseOptions = {
  songType: ["原创", "翻唱", "remix"],
  songVersion: versions,
  albumVersion: versions,
  language: ["纯音乐", "国语", "英语", "日语", "韩语", "法语", "粤语", "闽南语", "维吾尔语", "藏语", "其他"],
  genres: ["流行","嘻哈说唱","电子","中国传统特色","轻音乐","慢摇DJ","民谣","摇滚","国风","另类/独立","实验","民族歌曲",
    "原声带","世界音乐","二次元","R&B","戏曲","古典","金属","新世纪","儿童","爵士","蓝调","乡村","雷鬼","拉丁音乐","其他","放克"],
  moods: ["狂欢","热血励志","活力","欢快","甜蜜","自信","浪漫","放松","治愈","思念","平静","孤独","悲伤","苦情","抑郁"],
  scenes: ["学习","约会","夜晚","工作","KTV","助眠","小酒馆","运动","驾车","游戏直播","清晨"],
  albumType: ["专辑","EP","Single","精选集","合集","DEMO"],
  ai: yesNo,
  aiTool: ["Suno AI", "Udio AI", "海绵音乐", "启明星AIGC平台", "天工AI音乐", "bgm猫", "Mureka", "网易天音AI写歌", "其他"],
  authorization: ["独家授权3年","非独家歌曲授权","独家音乐人"],
  verification: yesNo,
} as const;
const distinct = (tags: string[]) => new Set(tags).size === tags.length;
export const neteaseCoverMinEdge = 1024;
export const neteaseCoverHint = `封面须为正方形，至少 ${neteaseCoverMinEdge} × ${neteaseCoverMinEdge} 像素。`;
export const neteaseTemplateNameLimit = 30;
export const neteaseTemplateSchema = z.strictObject({
  name: MiguTemplateSchema.shape.name,
  aName: MiguTemplateSchema.shape.aName,
  bName: MiguTemplateSchema.shape.bName,
  album: z.string().trim().min(1).max(100),
  songType: z.enum(neteaseOptions.songType),
  songVersion: z.enum(versions),
  language: z.enum(neteaseOptions.language),
  genres: z.array(z.enum(neteaseOptions.genres)).min(1).max(2).refine(distinct),
  moods: z.array(z.enum(neteaseOptions.moods)).max(3).refine(distinct),
  scenes: z.array(z.enum(neteaseOptions.scenes)).max(3).refine(distinct),
  albumType: z.enum(neteaseOptions.albumType),
  albumVersion: z.enum(versions),
  ai: z.enum(yesNo),
  aiTool: z.enum(neteaseOptions.aiTool).optional(),
  otherAiTool: z.string().trim().min(1).max(100).optional(),
  authorization: z.enum(neteaseOptions.authorization),
  verification: z.enum(yesNo),
  description: z.string().trim().min(1).max(2000),
}).refine(value => value.aName.toLowerCase() !== value.bName.toLowerCase(),
  { path: ["bName"], message: "A名称和B名称须不同。" })
  .refine(value => value.ai === "否"
    ? value.aiTool === undefined && value.otherAiTool === undefined
    : !!value.aiTool && (value.aiTool === "其他" ? !!value.otherAiTool : value.otherAiTool === undefined),
    { path: ["aiTool"], message: "请选择 AI 工具，选择其他时需填写名称。" });
export type NeteaseTemplate = z.infer<typeof neteaseTemplateSchema>;
export type NeteaseCredits = Partial<Record<"lyricist" | "composer" | "arranger" | "singer" | "secondSinger", string>>;
export const defaultNeteaseTemplate: NeteaseTemplate = {
  name: "", aName: "", bName: "", album: "", songType:"原创", songVersion:"录音室", language:"国语",
  genres:[], moods:[], scenes:[], albumType:"专辑", albumVersion:"录音室",
  ai:"是", authorization:"非独家歌曲授权", verification:"否", description:"",
};
export type NeteaseAlbumFailure = {
  artistId:string; directory:string; batchLimit:number; message:string; at:string;
};
export type NeteaseAlbumStatus = {
  lastFailure?: NeteaseAlbumFailure; removedFiles?: number; cleanupSkipped?: number;
  state: "idle" | "running" | "waiting" | "failed" | "stopped" | "done";
  message: string; batch: number; batches: number; completed: number; total: number;
  deadline?: string; verification?: "是" | "否"; album?: string; titles?: string[];
};

export const neteaseAlbumSelection = PlatformAccountIdSchema.extend({ artistId: z.uuid() });
const source = neteaseAlbumSelection.extend({
  directory: z.string().trim().min(1).max(32767).transform(value => value.replace(/^"([^"]+)"$/u, "$1").trim())
    .refine(value => !/[\u0000-\u001f\u007f]/u.test(value) && /^(?:[A-Za-z]:[\\/]|\/(?![\\/]))/u.test(value)),
  batchLimit:z.number().int().min(1).max(50).default(50),
});
export const neteaseAlbumSchemas = {
  "netease.album.choose": PlatformAccountIdSchema,
  "netease.album.preview": source,
  "netease.album.start": source.extend({ allowGenerateCover:z.boolean(), reviewedUnsubmitted:z.boolean().optional() }),
  "netease.album.status": PlatformAccountIdSchema,
  "netease.album.stop": PlatformAccountIdSchema,
  "netease.album.show": PlatformAccountIdSchema,
  "netease.album.check": PlatformAccountIdSchema,
  "netease.album.code": PlatformAccountIdSchema.extend({ code:z.string().regex(/^\d{4,8}$/u) }),
};
