import { lyricBlueprintTrackSchema, type LyricBlueprintTrack } from "../shared/lyric-blueprints";

function csvFields(line: string) {
  const fields: string[] = [];
  const field = /(?:"((?:[^"]|"")*)"|([^,"]*))(,|$)/gy;
  for (let offset = 0;;) {
    field.lastIndex = offset;
    const match = field.exec(line);
    if (!match) throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID");
    fields.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    if (!match[3]) return fields;
    offset = field.lastIndex;
  }
}

export function parseLyricBlueprintImport(text: string, observedOn: string): LyricBlueprintTrack[] {
  const lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u).filter(line => line.trim());
  if (!lines.length || lines.length > 5_001) throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID");
  const tsv = lines[0].includes("\t");
  const result: LyricBlueprintTrack[] = [];
  for (const [index, line] of lines.entries()) {
    const fields = (tsv ? line.split("\t") : csvFields(line)).map(value => value.trim());
    if (index === 0 && /^(歌名|曲名|歌曲名|title)$/iu.test(fields[0]) &&
        /^(歌手|原唱|artist)$/iu.test(fields[1])) continue;
    if (fields.length < 5 || fields.length > 6) throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID");
    const [title, artist, trackUrl, sourceUrl, sourceName, notes] = fields;
    const track = lyricBlueprintTrackSchema.safeParse({
      title, artist, trackUrl, sourceUrl, sourceName, observedOn, ...(notes ? { notes } : {}),
    });
    if (!track.success) throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID");
    result.push(track.data);
  }
  if (!result.length || result.length > 5_000) throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID");
  return result;
}
