import { z } from "zod";

/** 网易天音 AI作词 的全部作词人（含站点展示的风格，以及计划中心用的曲风描述）。 */
export const tianyinWriters = [
  { name: "叶峰", style: "乐队主唱，擅长写热血励志的摇滚歌词", musicStyle: "华语摇滚 热血励志 乐队" },
  { name: "余声", style: "能够创作各种风格的全能型词人", musicStyle: "流行 Pop 通用" },
  { name: "Seven", style: "说唱rapper，擅长在歌词创作中掌控flow", musicStyle: "说唱 Hip-Hop 中文说唱" },
  { name: "迟游", style: "R&B词人，擅长制造浪漫温柔的氛围感", musicStyle: "R&B 浪漫 温柔" },
  { name: "云疏月", style: "中国风词人，擅长写诗意的国风古韵", musicStyle: "中国风 国风 古韵" },
  { name: "程晚", style: "字字戳心，擅长创作细腻的都市情歌", musicStyle: "都市流行 抒情 情歌" },
  { name: "默然", style: "emo唱作人，擅长描写细腻的青春遗憾", musicStyle: "emo 流行 青春" },
  { name: "荔知", style: "粤语词人，擅长充满哲思的港式情歌", musicStyle: "粤语 港风 港式情歌" },
  { name: "陈路", style: "民谣唱作人，擅长用歌词记录生活感悟", musicStyle: "民谣 吉他 生活" },
] as const;

export type TianyinWriter = (typeof tianyinWriters)[number];

export function tianyinWriter(name: string | undefined) {
  return tianyinWriters.find(writer => writer.name === name) ?? tianyinWriters[0];
}

export const tianyinPromptLimit = 3000;

export const TianyinLyricOptionsSchema = z.strictObject({
  accountId: z.uuid().optional(),
  writer: z.string().trim().min(1).max(20),
  prompt: z.string().trim().min(1).max(tianyinPromptLimit),
});
export type TianyinLyricOptions = z.infer<typeof TianyinLyricOptionsSchema>;

export const defaultTianyinLyricOptions: TianyinLyricOptions = { writer: "叶峰", prompt: "" };

export const tianyinReasonLabels: Record<string, string> = {
  TIANYIN_NODE_CONFIG_REQUIRED: "请为网易天音节点选择作词人并填写作词文案",
  TIANYIN_ACCOUNT_REQUIRED: "请为网易天音节点选择可用的网易云音乐账号",
  TIANYIN_OFFLINE: "离线验收期间无法打开网易天音",
  TIANYIN_ACCOUNT_BUSY: "此账号有正在运行的网易天音作词操作",
  TIANYIN_LOGIN_REQUIRED: "请在该网易云账号的专属窗口完成登录",
  TIANYIN_WRITER_REQUIRED: "请先选择作词人",
  TIANYIN_PROMPT_REQUIRED: "请先填写作词文案",
  TIANYIN_PROMPT_BOX_MISSING: "没找到网易天音的作词输入框，请核对该窗口页面",
  TIANYIN_GENERATE_BUTTON_MISSING: "没找到「生成」按钮，请核对该窗口页面",
  TIANYIN_WRITER_MISSING: "没找到所选作词人，请在网易天音窗口确认下拉内容",
  TIANYIN_RESULT_TIMEOUT: "等待网易天音返回歌词超时，请在该窗口核对结果",
  TIANYIN_BROWSER_UNAVAILABLE: "无法打开网易天音页面，请检查网络",
  TIANYIN_BROWSER_ACTION_FAILED: "网易天音网页操作失败，请在该窗口核对进度后再重试",
  TIANYIN_RUN_MISSING: "找不到该次网易天音作词记录",
};
