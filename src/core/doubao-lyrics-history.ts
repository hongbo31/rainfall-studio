import { comparableLyricTitle } from "../shared/lyric-writing";
import type { Repository } from "./database";

export const recentSongLimit = 500;
const titlesKey = (id: string) => "doubao-lyrics:titles:" + id;
type TitlePair = { title: string; alternateTitle: string };
type TitleEntry = TitlePair & { recordedAt: string };

export function recordDoubaoTitles(repo: Repository, engineId: string, pair: TitlePair) {
  const id = titlesKey(engineId);
  const entries: TitleEntry[] = repo.maybe("settings", id)?.entries ?? [];
  entries.push({ ...pair, recordedAt: new Date().toISOString() });
  repo.save("settings", { id, entries: entries.slice(-recentSongLimit) });
}

type TitleRow = { id: string; rowId: number; recordedAt: string; first: string | null; second: string | null; versions: string };
type SongTitles = { recordedAt: string; rowId: number; names: unknown[] };

// Count songs, keeping both names and saved revisions for any of the last 500
// works. Project only the title fields: historic job documents also contain full lyrics.
export function recentEngineTitles(repo: Repository, engineId: string, templateId: string | null, template: string | null, excludeId?: string) {
  const rows = new Map<string, SongTitles>();
  for (const table of ["lyricJobs", "inspirationJobs"] as const) {
    const legacyMatch = templateId ? "json_extract(j.data,'$.template') <> '' AND json_extract(j.data,'$.template') = ?" : "json_extract(j.data,'$.template') IS NULL";
    const bindings = templateId ? [engineId, templateId, template ?? ""] : [engineId, null];
    const selected = repo.db.prepare(`
      SELECT j.id, j.rowid AS rowId, coalesce(json_extract(j.data,'$.titleRecordedAt'),json_extract(j.data,'$.createdAt'),'') AS recordedAt,
        json_extract(j.data,'$.inspirationResult.title') AS first,
        json_extract(j.data,'$.inspirationResult.alternateTitle') AS second,
        (SELECT json_group_array(json_array(json_extract(v.value,'$.title'), json_extract(v.value,'$.alternateTitle')))
         FROM json_each(j.data,'$.versions') AS v WHERE v.type='object') AS versions
      FROM ${table} AS j
      WHERE j.id <> ? AND CASE WHEN json_valid(j.data) THEN (
        (json_extract(j.data,'$.promptEngineId') = ? OR
          (json_extract(j.data,'$.promptEngineId') IS NULL AND (
            json_extract(j.data,'$.promptTemplateId') = ? OR
            (json_extract(j.data,'$.promptTemplateId') IS NULL AND ${legacyMatch})
          )))
        AND (json_type(j.data,'$.inspirationResult.title')='text' OR
          (json_type(j.data,'$.versions')='array' AND json_array_length(j.data,'$.versions')>0))
      ) ELSE 0 END
      ORDER BY recordedAt DESC, j.rowid DESC LIMIT ?
    `).all(excludeId ?? "", ...bindings, recentSongLimit) as TitleRow[];
    for (const row of selected) {
      if (rows.has(row.id)) continue;
      const versions = JSON.parse(row.versions) as unknown[][];
      rows.set(row.id, { ...row, names: [row.first, row.second, ...versions.reverse().flat()] });
    }
  }
  const songs = [...rows.values()];
  if (templateId) {
    const entries: TitleEntry[] = repo.maybe("settings", titlesKey(templateId))?.entries ?? [];
    entries.forEach((entry, index) => songs.push({ recordedAt: entry.recordedAt, rowId: index, names: [entry.title, entry.alternateTitle] }));
  }
  songs.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || b.rowId - a.rowId);
  const names = new Map<string, string>();
  for (const song of songs.slice(0, recentSongLimit)) for (const value of song.names) {
    if (typeof value !== "string") continue;
    const key = comparableLyricTitle(value);
    if (key && !names.has(key)) names.set(key, value.trim());
  }
  return [...names.values()];
}
