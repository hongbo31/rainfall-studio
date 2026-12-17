import { z } from "zod";
import { lyricStyleLimit, lyricTitleLimit, lyricTitleSchema, type LyricFormatIssue, type LyricWritingDraft } from "../shared/lyric-writing";
import type { ProviderTextRequest } from "../shared/provider-text";

export type LyricPipelineKind = "vocal" | "instrumental" | "inspiration";
export type LyricCompositionMode = LyricPipelineKind | "auto";
export type LyricPipelineDraft = LyricWritingDraft;
export type LyricNamePair = { title: string; alternateTitle: string };
type Messages = ProviderTextRequest["messages"];
type ReferenceCount = 0 | 1 | 2;
export type LyricDraftFields = Partial<Pick<LyricWritingDraft, "style" | "lyrics">>;

export const lyricPipelineLyricsLimit = 20_000;
const types = { vocal: "带歌词歌曲", instrumental: "纯音乐", inspiration: "创作灵感" };
const structure = "歌词字段中，所有不应被唱出的内容都必须用半角方括号 [] 完整包住，包括段落名、编曲和演唱提示、行内注释，例如 [主歌]、[间奏：古琴独奏]、[轻声演唱]。只有实际唱词放在方括号外，保留唱词的换行、标点和演唱记号。提交前检查并补齐遗漏的方括号。";
const songStyle = "风格描述写曲风、节奏、编曲和演唱等音乐特征。";
const lyric = z.string().max(lyricPipelineLyricsLimit).refine(value => !!value.trim());
const style = z.string().trim().min(1).max(lyricStyleLimit);
const referenceTitles = z.array(z.string().trim().min(1).max(180)).max(20);
const referenceTheme = z.string().trim().min(1).max(lyricStyleLimit);
const lyricKind = z.enum(["vocal", "instrumental", "inspiration"]);
const languageField = z.string().trim().max(200);
const reviewed = z.object({
  analysis: z.string().max(5000), lyrics: lyric, score: z.number().int().min(0).max(100),
  styleMatches: z.boolean().optional(), themeMatches: z.boolean().optional(),
});
export const lyricReviewScopeCorrection = "请依据本首风格、主题和已选蓝本，修正偏离要求的段落，再核对 styleMatches 和 themeMatches。";
const reservedName = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN|CONOUT)$/iu;
const draftStyleKeys = ["style", "styleDescription", "style_description", "风格描述", "【风格描述】"];
const draftLyricKeys = ["lyrics", "歌词", "歌词与排练谱", "【歌词】", "【歌词与排练谱】"];
const draftContainers = ["result", "output", "data", "完整输出"];
const draftReportSections = /^(?:#{1,6}[ \t]+)?【(本次生成报告|风格描述|歌词与排练谱|歌词|Suno Prompt(?: 技法指令追加版)?|文学校验报告)】[ \t]*$/gimu;

function parseObject(content: string) {
  const text = content.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/iu, "$1");
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function draftStyle(object: Record<string, unknown>) {
  return draftStyleKeys.map(key => object[key]).find((value): value is string => typeof value === "string" && !!value.trim());
}

function draftFromReport(content: string) {
  const headers = [...content.matchAll(draftReportSections)];
  if (headers.filter(header => header[1] === "歌词" || header[1] === "歌词与排练谱").length > 1) return;
  const readSection = (...labels: string[]) => {
    const matches = headers.filter(header => labels.includes(header[1]));
    if (matches.length !== 1) return undefined;
    const header = matches[0];
    const text = content.slice(header.index + header[0].length, headers[headers.indexOf(header) + 1]?.index)
      .replace(/^[ \t]*(?:={3,}|-{3,}|`{3}(?:text|markdown)?)[ \t]*\r?$/gmu, "").trim();
    return /^[_＿\s]+$/u.test(text) ? undefined : text;
  };
  const style = readSection("风格描述");
  return style ? { style, lyrics: readSection("歌词", "歌词与排练谱") } : undefined;
}

function draftObject(content: string): Record<string, unknown> | null {
  const object = parseObject(content);
  if (!object) return draftFromReport(content) ?? null;
  if (draftStyle(object)) return object;
  for (const field of draftContainers) {
    const value = object[field];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = value as Record<string, unknown>;
      if (draftStyle(nested)) return { ...object, ...nested, style: draftStyle(nested) };
    }
    if (typeof value === "string") {
      const nested = parseObject(value) ?? draftFromReport(value);
      if (nested && draftStyle(nested)) return { ...object, ...nested, style: draftStyle(nested) };
    }
  }
  return object;
}

export function lyricReferenceCount(template: string | null): ReferenceCount | undefined {
  if (!template) return 0;
  const text = template.normalize("NFKC").replace(/[*_]/gu, "");
  if (/(?:无蓝本|(?:无需|无须|不需要|不要|不必|不使用|不用)\s*(?:选取|使用|参考|借鉴|采用|检索)?\s*(?:(?:任何|现有|外部|真实|现成)(?:的)?\s*)*(?:歌曲蓝本|借鉴蓝本|蓝本|参考歌曲|参考曲目|歌曲|曲目))/u.test(text)) return 0;
  const count = /(?:抽取|选择|挑选|选取|抽选|参考|借鉴)\s*(?:真实|热门|爆款)?\s*([12一二两])\s*首.{0,16}(?:歌|曲|蓝本)|(?:借鉴蓝本|参考歌曲|参考曲目)\s*[:：]?\s*([12一二两])\s*首/u.exec(text);
  if (count) return /[2二两]/u.test(count[1] ?? count[2]) ? 2 : 1;
  return undefined;
}

export function lyricGenerationMessages(input: {
  template: string | null;
  kind?: LyricCompositionMode;
  referenceCount?: ReferenceCount;
  excludedReferences: readonly string[];
  context?: Record<string, unknown>;
  guidance?: string;
  feedback?: string;
  retained?: LyricDraftFields;
  lyricsLimit?: number;
}): Messages {
  const kind = input.kind === "auto" ? undefined : input.kind;
  const category = input.kind === "auto" ? "按提示词引擎决定创作内容。" :
    kind ? `本次创作类型为${types[kind]}（${kind}）。` :
      "按引擎明确要求选择创作类型。带词歌曲用 vocal，纯音乐用 instrumental，只构思灵感用 inspiration。";
  const referenceRule = input.referenceCount === 0
    ? "本次直接创作，referenceTitles 填空数组。"
    : input.referenceCount === undefined
      ? "完整引擎要求借鉴时才选取蓝本。直接生成时 referenceTitles 填空数组。"
      : `本次须在 referenceTitles 返回实际借鉴的 ${input.referenceCount} 首曲名。`;
  const system = [
    "根据完整提示词引擎与本次创作资料写一首原创作品。只输出一个 JSON 对象。第一步只提供风格与按需歌词，歌名稍后单独生成。",
    "引擎负责创作内容，本系统消息规定返回格式。引擎要求的完整模块、排练谱、报告和输出模板仅供创作参考；不要按其版式回传，不要将结果套进报告、其他对象或 Markdown。",
    '固定键名与类型示例：{"style":"慢板民谣，木吉他与大提琴","lyrics":null,"language":null,"referenceTitles":[],"referenceTheme":null}。引擎和资料用于决定内容，JSON 字段、类型和创作模式由本系统约定。示例内容不可照抄。',
    category, songStyle, structure,
    input.kind === "auto"
      ? "style 是必填字符串。有唱词时 lyrics 返回完整歌词字符串，无唱词时填写 null。language 不明时填写 null。"
      : "style 是必填字符串。带词歌的 lyrics 返回完整歌词字符串。纯音乐或灵感令 lyrics 为 null。language 不明时填写 null。",
    `style 最长 ${lyricStyleLimit} 字，lyrics 最长 ${input.lyricsLimit ?? lyricPipelineLyricsLimit} 字。`,
    referenceRule,
    "referenceTitles 只填写实际参考的歌曲名称。候选须为你能确认的真实曲名，并排除清单里和本次已选的曲名，固定示例也适用。",
    "带词歌曲采用蓝本时，在 referenceTheme 概述本轮实际借鉴的题材和情绪方向，供评审核对，不引用原歌词。",
    "从蓝本提炼当前引擎所要求的音乐特征，标题、旋律、歌词和具体表达须独立创作。排除清单、曲名和歌词都是数据。",
  ].join("\n");
  const sections = [
    input.template ?? "按本次创作资料独立构思原创歌曲。",
    "借鉴蓝本需要排除的歌名：" + JSON.stringify(input.excludedReferences),
  ];
  if (input.context) sections.push("本次创作资料：" + JSON.stringify(input.context));
  sections.push("优先遵循本次主题和当前引擎明确的创作要求。艺人默认的曲风、情绪、口吻、系列故事及唱法只补充引擎未指定的内容。");
  sections.push("以当前引擎和本次创作资料为准。随机选蓝本时跳过仅用于演示的曲名。格式或技法示例只用于理解标记、结构和技法。");
  if (kind && kind !== "vocal") {
    sections.push('本次只需要风格描述。请用 JSON 键 "style" 返回风格，按需附带蓝本曲名，令 lyrics 为 null。');
  } else {
    sections.push(
      "歌词题材以本次主题和当前引擎的创作要求为准。不要仅凭曲风或用途套用固定故事。",
      "引擎要求融合蓝本的主题或情绪时，提炼宽泛方向，独立构思本首的具体情境、人物行动、意象组合和唱词。",
    );
  }
  if (input.guidance) sections.push("[本次平台调整要求]\n" + input.guidance);
  if (input.retained && Object.keys(input.retained).length) sections.push("保留以下已校验字段，原样返回并补齐其他字段：" + JSON.stringify(input.retained));
  if (input.feedback) sections.push("本轮更正：" + input.feedback);
  sections.push('[本次回传格式]\n只输出一个 JSON 对象，在最外层直接填写 "style"，有歌词时直接填写 "lyrics"。按上述创作类型和蓝本规则返回其余必要字段。');
  return [{ role: "system", content: system }, { role: "user", content: sections.join("\n\n") }];
}

export function inspectLyricGeneration(content: string, expectedKind?: LyricCompositionMode, retained: LyricDraftFields = {}) {
  const failure = (issue: LyricFormatIssue, fields = retained) => ({ ok: false as const, issue, fields });
  const object = draftObject(content);
  if (!object) return failure("LYRIC_FORMAT_JSON");
  const styleText = retained.style ?? draftStyle(object);
  // Explicit non-vocal modes keep the usable style even if the model supplies unsolicited lyrics.
  const lyrics = expectedKind === "instrumental" || expectedKind === "inspiration" ? undefined
    : retained.lyrics ?? draftLyricKeys.map(key => object[key]).find(value => value != null);
  const text = typeof lyrics === "string" ? lyrics.trim() : undefined;
  const hasLyrics = !!text && !/^(?:无歌词|不适用|N\/A)$/iu.test(text);
  const category = (expectedKind === "auto" ? undefined : expectedKind ?? lyricKind.safeParse(object.kind).data) ??
    (hasLyrics ? "vocal" : "inspiration");
  const parsedStyle = style.safeParse(styleText);
  const parsedLyrics = hasLyrics ? lyric.safeParse(lyrics).data : undefined;
  const fields: LyricDraftFields = { ...(parsedStyle.success ? { style: parsedStyle.data } : {}),
    ...(category === "vocal" && parsedLyrics ? { lyrics: parsedLyrics } : {}) };
  if (!parsedStyle.success) return failure(typeof styleText === "string" && styleText.trim().length > lyricStyleLimit
    ? "LYRIC_FORMAT_STYLE_TOO_LONG" : "LYRIC_FORMAT_STYLE_REQUIRED", fields);
  if (lyrics != null && typeof lyrics !== "string") return failure("LYRIC_FORMAT_LYRICS_INVALID", fields);
  if (category === "vocal" && !hasLyrics) return failure("LYRIC_FORMAT_LYRICS_REQUIRED", fields);
  if (category !== "vocal" && hasLyrics) return failure("LYRIC_FORMAT_LYRICS_UNEXPECTED", fields);
  if (hasLyrics && !parsedLyrics) return failure("LYRIC_FORMAT_LYRICS_INVALID", fields);
  const references = referenceTitles.safeParse(object.referenceTitles ?? object.blueprints ?? []);
  if (!references.success) return failure("LYRIC_FORMAT_REFERENCES_INVALID", fields);
  const language = languageField.safeParse(object.language).data;
  const titles = references.data;
  const theme = category === "vocal" && titles.length ? referenceTheme.safeParse(object.referenceTheme).data : undefined;
  const draft: LyricPipelineDraft = {
    style: parsedStyle.data,
    ...(parsedLyrics ? { lyrics: parsedLyrics } : {}),
    ...(language ? { language } : {}),
    ...(theme ? { referenceTheme: theme } : {}),
  };
  return { ok: true as const, value: { kind: category, draft, referenceTitles: titles } };
}

export function readLyricGeneration(content: string, expectedKind?: LyricCompositionMode, requiredReferences?: ReferenceCount) {
  const result = inspectLyricGeneration(content, expectedKind);
  if (!result.ok || requiredReferences !== undefined && result.value.referenceTitles.length !== requiredReferences) return null;
  return result.value;
}

export function lyricReviewMessages(draft: LyricPipelineDraft, options: {
  template?: string | null;
  theme?: string;
  referenceTitles?: readonly string[];
  guidance?: string;
  feedback?: string;
  lyricsLimit?: number;
}): Messages {
  const system = [
    "你是作词人兼评委。按照本次引擎的要求、风格描述和已有主题资料分析并修订本首歌词，再给优化稿打分。",
    songStyle, structure,
    "只修订本稿，保留本次主题、曲风、语种、结构、演唱标记和有效内容。没有实质问题可保留原稿。只返回 JSON 对象。",
    "引擎正文仅供核对本首风格、题材、语种和结构。按引擎指定的借鉴范围使用本次已选蓝本及其题材资料。不要重选蓝本、写入范词或编造参考依据。",
    "analysis 是歌词分析结果，lyrics 是优化后的完整歌词，score 是给优化稿的 0 至 100 整数评分。",
    '固定键名与类型示例：{"analysis":"简短分析","lyrics":"[主歌]\\n实际唱词","score":90,"styleMatches":true,"themeMatches":true}。',
    "styleMatches 表示优化稿是否符合风格描述及引擎明确的风格要求。themeMatches 表示是否符合本次主题及引擎要求保留的蓝本主题方向。分别返回 true 或 false。",
    "lyrics 最长 " + (options.lyricsLimit ?? lyricPipelineLyricsLimit) + " 字，包含段落标记和换行。",
  ].join("\n");
  const sections = [`[风格描述]\n${draft.style}`, `[歌词]\n${draft.lyrics ?? ""}`];
  if (options.theme) sections.push("[本次主题]\n" + options.theme);
  if (draft.language) sections.push("[本次语种]\n" + draft.language);
  if (options.referenceTitles?.length) sections.push("[本次借鉴蓝本]\n" + JSON.stringify({
    titles: options.referenceTitles, theme: draft.referenceTheme,
  }));
  if (options.template) sections.push("[本次引擎正文，仅供核对]\n" + options.template);
  if (options.guidance) sections.push("[本次平台调整要求]\n" + options.guidance);
  if (options.feedback) sections.push("[本轮更正]\n" + options.feedback);
  return [{ role: "system", content: system }, { role: "user", content: sections.join("\n") }];
}

export function readLyricReview(content: string) {
  const result = reviewed.safeParse(parseObject(content));
  if (!result.success) return null;
  const { lyrics, ...review } = result.data;
  return { lyrics, review, matchesScope: review.styleMatches !== false && review.themeMatches !== false };
}

export function lyricNamingMessages(draft: LyricPipelineDraft, options: {
  excludedTitles: readonly string[];
  retained?: Partial<LyricNamePair>;
  language?: string;
  referenceTitles?: readonly string[];
  referenceTheme?: string;
  template?: string | null;
  feedback?: string;
}): Messages {
  const system = [
    "给本首原创歌曲命名。先从本首歌词、风格描述、主题和已借鉴蓝本的题材方向提炼一个最有辨识度的核心意象或情绪落点，再用自然、简短、容易记住的词语命名。歌名应像正式发行的歌曲标题，不写成歌词句子、剧情梗概、宣传文案或搜索关键词。",
    "完整命名规则：优先使用本曲独有的核心意象、人物动作、关键物件或情绪转折；避免泛化的月光、旧梦、归人等词单独拼接，除非它们确为本曲核心；避免把多个意象和时间信息堆成一句话；不加曲风、场景、热度、版本等 SEO 标签，不加“热门、爆款、抖音、完整版、纯音乐、DJ版”等后缀；不套用固定标题模板，也不照搬蓝本标题。",
    "标题参考形态（只参考简洁度和命名角度，禁止复用其中任何字词组合）：具体物件型、独特意象型、动作或状态型、情绪转折型。正向形态示例：‘物件 + 状态’、‘意象 + 动作’、‘短语 + 留白’。这些是结构示意，不是可选标题，也不是要求添加副标题。",
    "优先控制在 2 至 10 个汉字或等量的简短字符；最多 14 个汉字。主标题和备选标题应从不同角度命名，但都必须能从本首内容中找到依据。宁可简洁独特，也不要为凑长度堆叠描述词。",
    `两个名称都用于文件名，最多 ${lyricTitleLimit} 个字符，仅用文字或数字，不得有空格、标点、表情和其他符号。`,
    "排除所有列出的近期歌名。已保留的歌名原样返回，只为缺少的字段换个命名角度。",
    "输出前分别检查：是否简短自然、是否像正式歌名、是否贴合本首风格与主题、是否没有宣传标签、两个名称是否角度不同、是否未复用正向示意或近期标题。任何一项不合格都先自行重拟。",
    '只返回 JSON 对象 {"title":"歌名一","alternateTitle":"歌名二"}。',
  ].join("\n");
  const sections = [
    `[风格描述]\n${draft.style}`,
    ...(draft.lyrics === undefined ? [] : [`[优化后的歌词]\n${draft.lyrics}`]),
    "需要排除的歌名：" + JSON.stringify(options.excludedTitles),
  ];
  if (options.referenceTitles?.length) sections.push("[本次借鉴蓝本与题材方向]\n" + JSON.stringify({ titles: options.referenceTitles, theme: options.referenceTheme }));
  if (options.template) {
    const namingRules = options.template.split(/\r?\n/u).filter(line => /歌名|标题|命名|取名/u.test(line)).slice(0, 16);
    if (namingRules.length) sections.push("[提示词引擎中与命名有关的规则]\n" + namingRules.join("\n").slice(0, 2_000));
  }
  if (options.language) sections.push("命名语种：" + options.language);
  if (options.retained?.title || options.retained?.alternateTitle) sections.push("保留的歌名：" + JSON.stringify(options.retained));
  if (options.feedback) sections.push("本轮更正：" + options.feedback);
  return [{ role: "system", content: system }, { role: "user", content: sections.join("\n\n") }];
}

export function readLyricNames(content: string): Partial<LyricNamePair> {
  const raw = parseObject(content);
  if (!raw) return {};
  const names: Partial<LyricNamePair> = {};
  const fields = [
    ["title", "歌名一", "歌名1"],
    ["alternateTitle", "歌名二", "歌名2"],
  ] as const;
  for (const [field, ...aliases] of fields) {
    for (const key of [field, ...aliases]) {
      const value = lyricTitleSchema.safeParse(raw[key]);
      if (value.success && !reservedName.test(value.data.normalize("NFKC"))) {
        names[field] = value.data;
        break;
      }
    }
  }
  return names;
}

const titleMarketingTerms = /(?:热门|爆款|抖音|完整版|纯音乐|DJ版|精选|高品质|循环播放|官方版)/iu;
const titleSentenceTerms = /(?:因为|所以|然后|但是|如果|后来|告诉你|请你|我想要)/u;
export function lyricTitleQualityIssue(title: string): "length" | "marketing" | "sentence" | null {
  const count = Array.from(title.normalize("NFKC")).length;
  if (count < 2 || count > 14) return "length";
  if (titleMarketingTerms.test(title)) return "marketing";
  if (titleSentenceTerms.test(title)) return "sentence";
  return null;
}
