import { z } from "zod";
import { comparableLyricTitle, lyricTitleSchema } from "../shared/lyric-writing";

export const lyricTitleSlots = ["title", "alternateTitle"] as const;
export type LyricTitleSlot = typeof lyricTitleSlots[number];
export type LyricTitles = Record<LyricTitleSlot, string>;
export type LyricTitleCandidates = Partial<Record<LyricTitleSlot, readonly string[]>>;

export const lyricTitleRepairLimit = 2;
export const lyricTitleCandidateLimit = 6;
export const lyricTitleRepairOutputTokens = 1024;
const titleCandidates = z.array(z.string().max(160)).max(lyricTitleCandidateLimit).optional();
export const LyricTitleCandidatesSchema = z.strictObject({
  title: titleCandidates,
  alternateTitle: titleCandidates,
});

// Only compare these optional trailing descriptors while choosing replacement names.
const titleYearSuffix = /(?:19|20)\d{2}(?:年版|年|版)?$/u;
const titleVersionSuffix = /(?<=\p{L})(?:第\d{1,3}(?:轮|版|首|号)|\d{1,3}(?:版|号)?)$/u;
const titleGenreSuffix = /(?:爆款|热门|纯音乐|助眠(?:音乐)?|催眠(?:音乐|曲)?|民谣|国风|流行|慢摇|舞曲|爵士|摇滚|dj|edm|lofi|remix)(?:版)?$/u;
function titleCoreKey(title: string) {
  let core = comparableLyricTitle(title);
  for (;;) {
    const stem = core.replace(titleYearSuffix, "").replace(titleVersionSuffix, "").replace(titleGenreSuffix, "");
    if (stem === core || !/\p{L}/u.test(stem)) return core;
    core = stem;
  }
}

export function retainUniqueLyricTitles(
  titles: Partial<LyricTitles>, history: readonly string[], rejected: readonly string[] = [],
) {
  const retained: Partial<LyricTitles> = {};
  const rejectedTitles = new Map(rejected.map(title => [comparableLyricTitle(title), title]));
  const used = new Set([...history.map(comparableLyricTitle), ...rejectedTitles.keys()]);
  for (const slot of lyricTitleSlots) {
    const title = titles[slot];
    if (!title) continue;
    const key = comparableLyricTitle(title);
    if (!key || used.has(key)) {
      // A repeated A/B name can still be legitimate in the first slot.
      if (!Object.values(retained).some(value => comparableLyricTitle(value) === key))
        rejectedTitles.set(key, title);
      continue;
    }
    retained[slot] = title;
    used.add(key);
  }
  return { retained, rejected: [...rejectedTitles.values()] };
}

export function selectLyricTitleCandidates(
  titles: Partial<LyricTitles>, candidates: LyricTitleCandidates, history: readonly string[], rejected: readonly string[] = [],
): Partial<LyricTitles> {
  const checked = retainUniqueLyricTitles(titles, history, rejected);
  const { retained } = checked;
  const used = new Set([...history, ...checked.rejected, ...Object.values(retained)].map(titleCoreKey));
  const available = (slot: LyricTitleSlot) => {
    const fixed = retained[slot];
    if (fixed) return [{ title: fixed, key: titleCoreKey(fixed) }];
    const options = new Map<string, string>();
    for (const value of candidates[slot] ?? []) {
      const parsed = lyricTitleSchema.safeParse(value);
      if (!parsed.success || !/\p{L}/u.test(parsed.data)) continue;
      const key = titleCoreKey(parsed.data);
      if (!used.has(key) && !options.has(key)) options.set(key, parsed.data);
    }
    return [...options].map(([key, title]) => ({ title, key }));
  };
  const main = available("title");
  const alternate = available("alternateTitle");
  if (retained.title && retained.alternateTitle) return retained;
  for (const first of main) {
    const second = alternate.find(candidate => candidate.key !== first.key);
    if (second) return { title: first.title, alternateTitle: second.title };
  }
  // Keep a usable result if just one field can be filled for now.
  if (retained.title || retained.alternateTitle) return retained;
  if (main[0]) return { title: main[0].title };
  return alternate[0] ? { alternateTitle: alternate[0].title } : {};
}

type TitleDraftContext = { lyrics?: string; style?: string; inspiration?: string; language?: string };
const titleLanguageScripts = [
  { language: /英语|英文|english|^en(?:[-_]|$)/iu, script: /\p{Script=Latin}/u },
  { language: /中文|华语|国语|普通话|粤语|汉语|chinese|^zh(?:[-_]|$)/iu, script: /\p{Script=Han}/u },
  { language: /日语|日文|日本語|japanese|^ja(?:[-_]|$)/iu, script: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u },
  { language: /韩语|韩文|한국어|korean|^ko(?:[-_]|$)/iu, script: /\p{Script=Hangul}/u },
];
const musicProduction = /(?:\b(?:bpm|synth|drums?|guitar|mastering|mixing|reverb|compressor|arrangement|tempo)\b|编曲|主旋律|和声|乐器|音色|音头|合成器|打击乐|钢琴|钢舌鼓|吉他|手碟|中阮|板鼓|古琴|古筝|二胡|唢呐|骨笛|弦乐|鼓点|节拍|节奏|混音|混响|调式|和弦|垫音|分贝|每分钟|分钟|收声)/iu;
const sceneCue = /^(?:仿佛|宛如|犹如|如同|像是|让人想起|让人仿佛看见|灵感来自|主题是|描绘|evokes?\s+|like\s+|inspired by\s+)/iu;
const descriptionLead = /^(?:这是一首|这首|全曲|曲目|作品以|以.{0,12}为|适合|用于|营造|采用|融合|整体|背景是|音乐|the (?:track|song)|a piece|suitable for)/iu;

export function deriveLyricTitleCandidates(
  context: TitleDraftContext, retained: Partial<LyricTitles>, history: readonly string[], rejected: readonly string[] = [],
): Partial<LyricTitles> {
  const lyrics = context.lyrics?.trim();
  const text = lyrics || [context.inspiration, context.style].filter(Boolean).join("\n");
  const script = titleLanguageScripts.find(entry => entry.language.test(context.language ?? ""))?.script;
  const options = new Set<string>();
  for (const line of text.split(/\r?\n/u)) {
    // Strip performance markers only from the copy used to extract a possible title.
    const words = line.replace(/\[[^\]]*\]|【[^】]*】|（[^）]*）|\([^)]*\)/gu, "");
    for (const fragment of words.split(/[，、；。！？：,;.!?:|]/u)) {
      const phrase = fragment.trim().replace(sceneCue, "");
      if (!phrase || musicProduction.test(phrase) || !lyrics && descriptionLead.test(phrase)) continue;
      const parsed = lyricTitleSchema.safeParse(phrase);
      if (parsed.success && Array.from(parsed.data).length >= 2 && /\p{L}/u.test(parsed.data) &&
          (!script || script.test(parsed.data)))
        options.add(parsed.data);
    }
  }
  const names = [...options];
  return selectLyricTitleCandidates(retained, { title: names, alternateTitle: names }, history, rejected);
}

