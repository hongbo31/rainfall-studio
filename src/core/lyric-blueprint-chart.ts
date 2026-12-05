import { z } from "zod";
import { lyricBlueprintTrackSchema, normalizeLyricBlueprintSource, type LyricBlueprintTrack } from "../shared/lyric-blueprints";
import { nodeHttpsTransport, type HttpTransport } from "./workflow/yourmusic";

const chartTrack = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  artists: z.array(z.object({ name: z.string() })),
});
const observationDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const htmlEntities: Record<string, string> = {
  amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"',
};

function decodeHtml(value: string) {
  return value.replace(/&(amp|apos|gt|lt|nbsp|quot|#\d+|#x[0-9a-f]+);/gi, (encoded, marker: string) => {
    const name = marker.toLowerCase();
    if (name[0] !== "#") return htmlEntities[name];
    const codePoint = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : encoded;
  });
}

function label(value: string) {
  return decodeHtml(value).replace(/\s+/gu, " ").trim();
}

function readChartHtml(html: string, url: URL, observedOn: string): LyricBlueprintTrack[] {
  const id = url.searchParams.get("id");
  const container = html.match(/<div\b[^>]*\sid\s*=\s*(["'])song-list-pre-cache\1[^>]*>/i)?.[0];
  const chartId = container?.match(/\sdata-key\s*=\s*(["'])song_toplist-(\d+)\1/i)?.[2];
  const pageTitle = html.match(/<title>([^<]+)\s*-\s*排行榜\s*-\s*网易云音乐\s*<\/title>/i)?.[1];
  const embedded = html.match(/<textarea\b[^>]*\sid\s*=\s*(["'])song-list-pre-data\1[^>]*>([\s\S]*?)<\/textarea>/i)?.[2];
  if (chartId !== id || !pageTitle || !embedded) throw Error("LYRIC_BLUEPRINT_SOURCE_INVALID");
  const sourceName = label(pageTitle);

  let raw: unknown;
  try { raw = JSON.parse(embedded); }
  catch {
    try { raw = JSON.parse(decodeHtml(embedded)); }
    catch { throw Error("LYRIC_BLUEPRINT_SOURCE_INVALID"); }
  }
  if (!Array.isArray(raw)) throw Error("LYRIC_BLUEPRINT_SOURCE_INVALID");
  const tracks: LyricBlueprintTrack[] = [];
  const ids = new Set<number>();
  for (const [index, item] of raw.entries()) {
    const parsed = chartTrack.safeParse(item);
    if (!parsed.success || ids.has(parsed.data.id)) continue;
    const { id: trackId, name, artists } = parsed.data;
    const title = label(name);
    const artist = [...new Set(artists.map(entry => label(entry.name)).filter(Boolean))].join(" / ");
    const track = lyricBlueprintTrackSchema.safeParse({
      title, artist, trackUrl: new URL("/song?id=" + trackId, url).href, sourceUrl: url.href,
      sourceName, observedOn, rank: index + 1,
    });
    if (!track.success) continue;
    ids.add(trackId);
    tracks.push(track.data);
  }
  if (!tracks.length) throw Error("LYRIC_BLUEPRINT_SOURCE_INVALID");
  return tracks;
}

export async function fetchLyricBlueprintChart(sourceUrl: string, options: {
  signal?: AbortSignal;
  transport?: HttpTransport;
  now?: Date;
} = {}): Promise<LyricBlueprintTrack[]> {
  const url = new URL(normalizeLyricBlueprintSource(sourceUrl));
  options.signal?.throwIfAborted();
  const response = await (options.transport ?? nodeHttpsTransport)({
    method: "GET", url: url.href, purpose: "lyric_blueprint_chart", signal: options.signal,
  });
  options.signal?.throwIfAborted();
  if (response.status !== 200) throw Error("LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED");
  const contentType = response.headers?.["content-type"]?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "text/html" || typeof response.body !== "string") throw Error("LYRIC_BLUEPRINT_SOURCE_INVALID");
  return readChartHtml(response.body, url, observationDate.format(options.now ?? new Date()));
}
