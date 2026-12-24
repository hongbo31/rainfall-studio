import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { fromBufferPromise, type Entry } from "yauzl";
import { lyricStyleChunkSize, lyricStylePageSize, lyricStyleSchemas, lyricStyleZipLimit, type LyricStyleReference, type LyricStyleSource } from "../shared/lyric-styles";
import type { Repository } from "./database";
import type { Studio } from "./studio";

const key = "lyric-style-references:v1";
const utf8 = new TextDecoder("utf-8", { fatal: true });
const gb = new TextDecoder("gb18030", { fatal: true });
const readLibrary = (repo: Repository): LyricStyleReference[] => repo.maybe("settings", key)?.value ?? [];
const isInstrumental = (category: string) => category.startsWith("纯音乐");

export function assertLyricStyleSource(repo: Repository, source: LyricStyleSource) {
  if (!source.lyricStyleId) return;
  if (source.promptTemplateId) throw Error("LYRIC_STYLE_SOURCE_CONFLICT");
  if (!readLibrary(repo).some(row => row.category === source.lyricStyleId))
    throw Error("LYRIC_STYLE_NOT_FOUND");
}

function decode(bytes: Uint8Array, utf = false) {
  try { return utf8.decode(bytes); }
  catch (error) { if (utf) throw error; return gb.decode(bytes); }
}

function entryName(entry: Entry) {
  try { return decode(entry.fileNameRaw, Boolean(entry.generalPurposeBitFlag & 0x800)).normalize("NFC"); }
  catch { return ""; }
}

type SongMetadata = { singer: string; emotion: string };

function summaryMetadata(text: string) {
  const map = new Map<string, Map<string, SongMetadata>>();
  const records = text.match(/(?:"(?:[^"\r\n]|"")*"|[^\r\n"])+/gu) ?? [];
  for (const record of records.slice(1)) {
    const [title, singer = "", , , , , , , emotion = ""] = [...record.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))(?=,|$)/gu)]
      .map(field => (field[1]?.replace(/""/gu, '"') ?? field[2]).trim());
    // Insert only keyed matches. A title with conflicting metadata is left for manual review.
    if (!title || (!emotion && !singer) || emotion.length > 120 || singer.length > 200) continue;
    const lookup = title.normalize("NFC");
    const values = map.get(lookup) ?? new Map<string, SongMetadata>();
    values.set(JSON.stringify([singer, emotion]), { singer, emotion });
    map.set(lookup, values);
  }
  return map;
}

// Render only original, predefined technique prompts. Reference titles, quotations and raw analyses never enter the rules.
const techniques: readonly [RegExp, string][] = [
  [/第一人称|自述|独白/u, "用第一人称叙事，让感受落在人物自己的行动和观察上。"],
  [/第二人称|对话|呼告/u, "用对话式口吻，把想说的话写得自然，避免空泛说理。"],
  [/倒叙|回忆|今昔/u, "安排一个当下场景，再用回忆补全事情经过。"],
  [/动作|物件|场景|细节/u, "用原创的生活场景、物件和动作表达情绪。"],
  [/副歌|记忆点/u, "副歌集中表达一个原创记忆点，以短句和有节制的重复加强辨识度。"],
  [/反差|递进|转折/u, "让段落逐步推进情绪，转折处用具体事件推动。"],
  [/押韵|韵脚|短句/u, "优先使用顺口的短句，韵脚服务于表达。"],
  [/留白|收束|克制/u, "结尾保留余韵，用细节收束，减少直接解释。"],
];

async function parseZip(bytes: Buffer): Promise<LyricStyleReference[]> {
  const zip = await fromBufferPromise(bytes, { decodeStrings: false, validateEntrySizes: true });
  const pairs = new Map<string, { category: string; analysis?: string; music?: string }>();
  let metadataByTitle = new Map<string, Map<string, SongMetadata>>(), expanded = 0;
  try {
    if (zip.entryCount > 12_000) throw Error("LYRIC_STYLE_LIMIT");
    for await (const entry of zip.eachEntry()) {
      const name = entryName(entry);
      const parts = name.split("/");
      const summary = name === "output/汇总.csv";
      const accepted = parts.length === 5 && parts[0] === "output" && !parts[1].startsWith(".") && parts[1].length <= 120 &&
        parts.every(part => !!part && part !== "." && part !== ".." && !/[\\\u0000-\u001f]/u.test(part)) &&
        ["歌词分析.txt", "风格描述词.txt"].includes(parts[4]);
      if ((!summary && !accepted) || !entry.uncompressedSize || entry.generalPurposeBitFlag & 1 ||
        ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000) continue;
      expanded += entry.uncompressedSize;
      if (entry.uncompressedSize > (summary ? 2_000_000 : 32_768) || expanded > 24 * 1024 * 1024) throw Error("LYRIC_STYLE_LIMIT");
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      const content = Buffer.concat(chunks);
      if (crc32(content) !== entry.crc32) throw Error("LYRIC_STYLE_INVALID");
      const text = decode(content).replace(/\r\n?/gu, "\n").trim();
      if (summary) { metadataByTitle = summaryMetadata(text); continue; }
      const folder = parts.slice(0, 4).join("/");
      const pair = pairs.get(folder) ?? { category: parts[1] };
      if (parts[4] === "歌词分析.txt") pair.analysis = text;
      else pair.music = text.split("\n").slice(1).join("\n").trim().split(/\n\s*\n/u)
        .filter(paragraph => !/^说明\s*[:：]/u.test(paragraph)).join("\n\n");
      pairs.set(folder, pair);
    }
  } finally { zip.close(); }
  const rows: LyricStyleReference[] = [];
  for (const [folder, { category, analysis, music }] of pairs) {
    if (!analysis || music === undefined) continue;
    const title = (analysis.split("\n", 1)[0].replace(/\s*歌词分析\s*$/u, "").trim() || folder.split("/").at(-1)!).slice(0, 200);
    const matches = metadataByTitle.get(title.normalize("NFC"));
    const metadata = matches?.size === 1 ? matches.values().next().value : undefined;
    const constraints = analysis.split(/^\s*[一二三四五六七八九十]+、可复用规则.*$/mu)[1];
    const matchesRules = (text: string) => techniques.filter(([pattern]) => pattern.test(text)).map(([, rule]) => rule);
    const preferred = constraints ? matchesRules(constraints) : [];
    const rules = isInstrumental(category) ? [] : preferred.length ? preferred : matchesRules(analysis);
    rows.push({ id: createHash("sha256").update(folder).digest("hex"), title, category,
      singer: metadata?.singer || undefined, emotion: metadata?.emotion ?? "", rules, music });
  }
  if (!rows.length) throw Error("LYRIC_STYLE_EMPTY");
  return rows;
}

type Transfer = { chunks: Buffer[]; total: number; bytes: number; touched: number };
const transfers = new WeakMap<Studio, Map<string, Transfer>>();

async function upload(studio: Studio, raw: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const { uploadId, index, total, base64 } = lyricStyleSchemas["lyricStyles.uploadChunk"].parse(raw);
  const active = transfers.get(studio) ?? new Map<string, Transfer>();
  transfers.set(studio, active);
  const now = Date.now();
  for (const [id, entry] of active) if (now - entry.touched > 300_000) active.delete(id);
  let part = active.get(uploadId);
  if (!part) {
    if (index !== 0 || active.size >= 2) throw Error("LYRIC_STYLE_UPLOAD_CHANGED");
    part = { chunks: [], total, bytes: 0, touched: now };
    active.set(uploadId, part);
  }
  try {
    if (part.chunks.length !== index || part.total !== total) throw Error("LYRIC_STYLE_UPLOAD_CHANGED");
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length || bytes.length > lyricStyleChunkSize || bytes.toString("base64") !== base64) throw Error("LYRIC_STYLE_INVALID");
    part.bytes += bytes.length;
    if (part.bytes > lyricStyleZipLimit) throw Error("LYRIC_STYLE_LIMIT");
    part.touched = now;
    part.chunks.push(bytes);
    if (part.chunks.length < total) return { uploaded: part.chunks.length };
    const imported = await parseZip(Buffer.concat(part.chunks, part.bytes)).catch((error: unknown) => {
      throw error instanceof Error && /^LYRIC_STYLE_/u.test(error.message) ? error : Error("LYRIC_STYLE_INVALID");
    });
    if (studio.closing) throw Error("WORKSPACE_CHANGED");
    return studio.repo.transaction(() => {
      const combined = new Map(readLibrary(studio.repo).map(row => [row.id, row]));
      for (const row of imported) combined.set(row.id, row);
      if (combined.size > 6000) throw Error("LYRIC_STYLE_LIMIT");
      studio.repo.save("settings", { id: key, value: [...combined.values()] });
      return { count: imported.length };
    });
  } catch (error) {
    active.delete(uploadId);
    throw error;
  } finally { if (part.chunks.length >= total) active.delete(uploadId); }
}

export function lyricStylesAction(studio: Studio, method: string, raw: unknown) {
  if (method === "lyricStyles.uploadChunk") return upload(studio, raw);
  const items = readLibrary(studio.repo);
  const sorted = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  if (method === "lyricStyles.options") {
    lyricStyleSchemas[method].parse(raw);
    return sorted(items.map(row => row.category));
  }
  if (method === "lyricStyles.read") {
    const { ids } = lyricStyleSchemas[method].parse(raw);
    return ids.flatMap(id => items.find(row => row.id === id) ?? []);
  }
  if (method !== "lyricStyles.list") throw Error("METHOD_NOT_ALLOWED");
  const { genre, age, emotion, query, page, includeInstrumental } = lyricStyleSchemas[method].parse(raw);
  const available = items.filter(row => includeInstrumental || !isInstrumental(row.category));
  const facets = available.map(row => {
    const [genre, ...ages] = row.category.split("·");
    return { row, genre, age: ages.join("·") };
  });
  const categoryRows = facets.filter(entry => (!genre || entry.genre === genre) && (!age || entry.age === age)).map(entry => entry.row);
  const matches = categoryRows.filter(row => (!emotion || row.emotion === emotion) &&
    (!query || `${row.title} ${row.singer ?? ""}`.toLowerCase().includes(query.toLowerCase())))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(matches.length / lyricStylePageSize)));
  return { genres: sorted(facets.map(entry => entry.genre)), ages: sorted(facets.map(entry => entry.age)),
    emotions: sorted(categoryRows.map(row => row.emotion)), count: items.length, total: matches.length, page: currentPage,
    rows: matches.slice((currentPage - 1) * lyricStylePageSize, currentPage * lyricStylePageSize)
      .map(({ id, title, category, singer, emotion }) => ({ id, title, category, singer, emotion })) };
}
