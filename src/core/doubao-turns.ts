import { lyricTitleLimit, lyricTitleSchema } from "../shared/lyric-writing";
import { lyricPipelineLyricsLimit, readLyricGeneration, readLyricNames } from "./lyric-pipeline";

function unwrap(raw: string) {
  return raw.replace(/^\s*\x60{3}(?:json|text|plaintext|markdown)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}\s*$/iu, "$1");
}

function objectReply(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(unwrap(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* The web chat also returns headings and plain text. */ }
}

function emptyLyrics(value: unknown) {
  return typeof value === "string" && /^(?:无|无歌词|不需要歌词|不适用|N\/A)$/iu.test(value.trim());
}

export function readDoubaoGeneration(raw: string, kind: Parameters<typeof readLyricGeneration>[1],
  count: Parameters<typeof readLyricGeneration>[2], template: string) {
  const object = objectReply(raw);
  const automatic = !kind || kind === "auto";
  const styleOnly = kind === "instrumental" || kind === "inspiration";
  if (object) {
    const style = object.style ?? object.styleDescription ?? object.style_description ?? object["风格描述"] ?? object["风格描述词"];
    const source = object.lyrics ?? object["歌词"];
    const noLyrics = styleOnly || (automatic && (object.kind === "inspiration" || object.kind === "instrumental"));
    const lyrics = noLyrics || emptyLyrics(source) ? undefined : source;
    return readLyricGeneration(JSON.stringify({ ...object, style, lyrics, 歌词: undefined }), kind, count);
  }
  const body = unwrap(raw).trim();
  if (/^[{\[]\s*"/u.test(body)) return null;
  const heading = /^(?:#{1,4}\s*)?(?:\*\*)?[【[]?(风格描述词|风格描述|歌词)[】\]]?(?:\*\*)?\s*[:：]?\s*(?:\*\*)?/gmu;
  const markers = [...body.matchAll(heading)];
  const fields: Record<string, string> = {};
  for (const [i, match] of markers.entries()) {
    const key = match[1] === "歌词" ? "lyrics" : "style";
    if (key in fields) return null;
    fields[key] = body.slice(match.index + match[0].length, markers[i + 1]?.index).trim();
  }
  const plainStyle = automatic && /(?:只|仅)(?:要|需|需要)?(?:返回|生成|输出|提供)?(?:音乐)?风格描述/u.test(template);
  if (!markers.length && (styleOnly || plainStyle) && !body.startsWith("{")) fields.style = body;
  if (styleOnly || emptyLyrics(fields.lyrics)) delete fields.lyrics;
  return readLyricGeneration(JSON.stringify(fields), kind, count);
}

type Draft = { style: string; lyrics?: string };
function material(draft: Draft) {
  return "风格描述：" + draft.style + (draft.lyrics ? "\n歌词：\n" + draft.lyrics : "");
}

export function doubaoScorePrompt(draft: Draft) {
  return [
    "你是资深专业作词人，依据给定风格描述与待评歌词，逐条辨析歌词短板、和风格不匹配的问题，给出综合评分。严格使用固定模板输出，不额外增加解释、歌词修改稿、多余文字。",
    "【需要优化内容】\n逐条列出简洁客观的问题，若无则写无。\n[评分]：0～100 的整数",
    "以本轮所附最新歌词为基准，未优化时使用引擎原稿，已优化时只评估最新版本。逐项评估意境契合度、韵律流畅度、和风格描述匹配度、记忆点、用词质量、赛道禁词合规性、段落逻辑。",
    "保持语种和原歌词一致，不改动歌词本身，只做问题诊断打分。",
    material(draft),
  ].join("\n\n");
}

export function readDoubaoScore(raw: string) {
  const object = objectReply(raw);
  const text = unwrap(raw).trim().replace(/\*\*/gu, "").replace(/\n\s*\[(\d{1,3})\s*分?\]$/u, "\n[评分]：$1");
  const parts = object ? null : /^(?:#{1,4}\s*)?(?:【需要优化的?内容】|\[需要优化的?内容\]|需要优化的?内容)\s*[:：]?\s*([\s\S]+?)\s*(?:#{1,4}\s*)?(?:【评分】|\[评分\]|评分|综合评分)\s*[:：]?\s*([\s\S]+)$/u.exec(text);
  const analysis = object ? object.analysis ?? object["需要优化内容"] ?? object["需要优化的内容"] : parts?.[1];
  const scoreText = object ? object.score ?? object["评分"] : parts?.[2];
  if (typeof analysis !== "string" || !analysis.trim() || analysis.length > 5000 ||
    (typeof scoreText !== "number" && typeof scoreText !== "string")) return null;
  const match = /^(?:\[(\d{1,3})\s*分?\]|(\d{1,3}))\s*(?:分|\/\s*100)?[。.]?$/u.exec(String(scoreText).trim());
  if (!match) return null;
  const score = Number(match[1] ?? match[2]);
  return score <= 100 ? { score, analysis: analysis.trim() } : null;
}

export function doubaoRewritePrompt(draft: Draft, analysis: string) {
  return [
    "请基于待优化文本、风格描述、原歌词产出优化完成的完整歌词，仅返回成品歌词，不附带解释、备注、改动说明。",
    "语种与原歌词保持一致；保留原有叙事主线、核心意象、段落结构、段落数量不变，补全所有段落，不得遗漏。",
    "贴合给定风格描述里的声学、情绪、调性、配器气质，润色词句，提升语感与韵律。",
    "所有不演唱的内容均用半角方括号 [] 包住。结构标签单独成行，标签文字不嵌入歌词句子内部，标签禁止演唱。",
    "严格遵守赛道专属禁词：广场舞不得出现舞曲、跳舞、健身等品类词；国风、治愈动漫、日系纯音乐、睡眠纯音乐沿用对应赛道词库约束。",
    "不注水、不重复、不碎片化，副歌保持记忆点，韵脚顺滑自然，生僻字控制符合赛道要求。",
    "若原歌词已经经过一轮优化，则以该版本作为基底继续打磨；无优化记录时，直接以引擎原生歌词为基底优化。沿用引擎指定的赛道规则。",
    "需要优化的内容：\n" + analysis, material(draft),
  ].join("\n\n");
}

export function readDoubaoRewrite(raw: string) {
  const object = objectReply(raw);
  const lyrics = object ? object.lyrics ?? object["歌词"] : unwrap(raw).replace(/^\s*(?:【歌词】|歌词[:：])\s*/u, "");
  if (typeof lyrics !== "string" || !lyrics.trim() || lyrics.length > lyricPipelineLyricsLimit ||
      /^\s*(?:[\[{]\s*"|[{]|【需要优化|需要优化的?内容|风格描述[:：]|\[评分\]|评分[:：]|以下是|优化说明)/u.test(lyrics) ||
      !lyrics.replace(/\[[^\]]*\]/gu, "").trim()) return null;
  return lyrics;
}

export function doubaoNamePrompt(draft: Draft, excludedTitles: string[], retained: ReturnType<typeof readLyricNames>) {
  return [
    "### 优化后歌曲命名提示词规则",
    "依据风格描述判定歌曲赛道，识别歌词主语种，歌名使用对应语种创作。中文歌词用中文歌名，英文歌词用英文歌名，其他语种使用对应语种；无歌词时仅根据风格描述和引擎语言命名。",
    "赛道判定优先匹配：国风 / 广场舞 / 睡眠纯音乐 / 治愈动漫 / 日系动漫纯音乐。对标该赛道爆款流行歌名用词习惯，从风格描述提取适配的凝练修饰词作为后缀标签，结合最终稿意境生成两组不同歌名。",
    "歌名主体抓记忆点，贴合歌词主旨，不堆砌；广场舞类禁止出现舞曲、跳舞等品类词。后缀标签简短精准，和歌名保持同一语种，只允许文字、数字，禁止空格、标点、特殊符号。",
    "输出格式：歌名1｜标签，歌名2｜标签。只返回两组结果，不写序号、说明或结尾标点。",
    "需要排除的歌名：" + JSON.stringify(excludedTitles),
    ...(Object.keys(retained).length ? ["保留已有名称，仅补齐缺失位置：" + JSON.stringify(retained)] : []),
    material(draft),
  ].join("\n\n");
}

export function readDoubaoNames(raw: string) {
  const object = objectReply(raw);
  const text = unwrap(raw).trim().replace(/\*\*/gu, "");
  const pair = object ? [object.title ?? object["歌名1"], object.alternateTitle ?? object["歌名2"]]
    : text.replace(/[。.]$/u, "").split(/[，,\n]+/u).map(name => name.trim()).filter(Boolean);
  if (pair.length !== 2) return {};
  const names: ReturnType<typeof readLyricNames> = {};
  for (const [index, field] of (["title", "alternateTitle"] as const).entries()) {
    const value = pair[index];
    if (typeof value !== "string") continue;
    if (object && !/[｜|]/u.test(value)) {
      names[field] = readLyricNames(JSON.stringify({ [field]: value }))[field];
      continue;
    }
    const match = /^([^｜|]+)[｜|]([\p{L}\p{M}\p{Nd}]+)$/u.exec(value.trim());
    if (!match) continue;
    const title = lyricTitleSchema.safeParse(match[1]);
    if (!title.success || !readLyricNames(JSON.stringify({ title: title.data })).title) continue;
    const words = match[1].trim().split(/\s+/gu).map(part => lyricTitleSchema.safeParse(part).data).filter(Boolean);
    const tagged = words.join(" ") + "｜" + match[2];
    if (tagged.length <= lyricTitleLimit) names[field] = tagged;
  }
  if (names.title && names.alternateTitle && names.title.split("｜")[0] === names.alternateTitle.split("｜")[0]) delete names.alternateTitle;
  return names;
}
