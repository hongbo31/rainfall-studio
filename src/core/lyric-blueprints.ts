import {
  lyricBlueprintTrackSchema, lyricBlueprintWindow, neteaseBlueprintChartUrl, normalizeLyricBlueprintSource,
  type ImportLyricBlueprints, type LyricBlueprintCount, type LyricBlueprintLibraryView,
  type LyricBlueprintSelection, type LyricBlueprintTrack, type SaveLyricBlueprintConfig,
} from "../shared/lyric-blueprints";
import type { Repository } from "./database";
import { parseLyricBlueprintImport } from "./lyric-blueprint-import";

const beijingDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
type ChartReader = (url: string) => Promise<LyricBlueprintTrack[]>;
type Config = {
  content: string;
  count: LyricBlueprintCount | null;
  effectiveCount: LyricBlueprintCount;
  sources: string[];
  lastSyncedAt: string | null;
  failedSources: number;
};

const blueprintsRequested = /蓝本|借鉴歌曲|参考(?:歌曲|曲目)|reference\s+(?:tracks?|songs?)/iu;
const twoBlueprintsRequested = /(?:抽取|选择|挑选|选取|抽选|参考|借鉴)\s*(?:2|两|二)\s*首/iu;
const blueprintsForbidden = /(?:不得|不要|禁止|无需|无须|不需要|不必|不使用)\s*(?:(?:使用|选取|选择|采用|搜索|检索|参考|借鉴)\s*)?(?:(?:任何|现有|外部|现成)(?:的)?\s*)*(?:蓝本(?:歌曲)?|参考歌曲|歌曲|曲目)(?=\s*(?:[，,。；;！!\r\n]|$))/u;
const blueprintBlacklist = /黑名单|(?:禁止|禁用)(?:作为)?蓝本/u;
const songTitle = /《([^》\r\n]+)》/gu;
const suggestedCharts = [
  [/国风/u, "5059642708"],
  [/慢摇.*DJ|DJ.*慢摇/iu, "6886768100"],
  [/动漫|热漫|ACG/iu, "3001835560"],
  [/日语|日系|日文/u, "5059644681"],
  [/民谣/u, "5059661515"],
  [/古典/u, "71384707"],
] as const;

function sourceUrlKey(value: string, song = false) {
  const url = new URL(value);
  if (song && url.hostname === "music.163.com") {
    const route = url.hash.startsWith("#/song?") ? new URL(url.hash.slice(1), url.origin) : url;
    const id = route.searchParams.get("id");
    if (route.pathname === "/song" && id && /^[1-9]\d*$/u.test(id)) return url.origin + "/song?id=" + id;
  }
  return url.href;
}

function matchText(value: string) {
  const normalized = value.normalize("NFKC").toLocaleLowerCase("zh-CN");
  return normalized.replace(/[\p{P}\p{Z}\p{S}\s]/gu, "") || normalized;
}

function automaticCount(content: string): LyricBlueprintCount {
  const instructions = content.normalize("NFKC").replace(/\*/gu, "");
  if (!blueprintsRequested.test(instructions) || blueprintsForbidden.test(instructions)) return 0;
  return twoBlueprintsRequested.test(instructions) ? 2 : 1;
}

function excludedSongs(content: string) {
  const names = new Set<string>();
  for (const line of content.split(/\r?\n/u)) {
    if (!blueprintBlacklist.test(line)) continue;
    const versions = /所有版本|各版本/u.test(line) ? ["dj", "dj版", "慢摇版", "改编版", "翻唱版", "现场版", "live版"] : [];
    for (const [, title] of line.matchAll(songTitle)) {
      const name = matchText(title);
      names.add(name);
      for (const suffix of versions) names.add(name + suffix);
    }
  }
  return JSON.stringify([...names]);
}

export function replaceBlueprintExamples(template: string) {
  const sample = /(?:格式|风格描述)(?:示例|范例|样例)[^《]{0,35}《|(?:蓝本(?:歌曲|曲目|借鉴|一|二)?|参考歌曲)\s*[:：]\s*《|(?:DJ|舞曲|老歌|曲风|类型)[^《]{0,35}(?:例如|如)\s*《/iu;
  const explicitReference = /((?:格式|风格描述)(?:示例|范例|样例)[^《]{0,35}|(?:蓝本(?:歌曲|曲目|借鉴|一|二)?|参考歌曲)\s*[:：]\s*|(?:DJ|舞曲|老歌|曲风|类型)[^《]{0,35}(?:例如|如)\s*)《([^》\r\n]+)》/iu;
  let sourceTable = false;
  return template.split("\n").map(line => {
    if (!/^\s*\|/u.test(line)) sourceTable = false;
    else if (/^\s*\|\s*(?:蓝本歌曲|参考歌曲|参考曲目)\s*\|/u.test(line)) sourceTable = true;
    if (blueprintBlacklist.test(line)) return line;
    return line.split(/([。；;])/u).map(part => {
      if (!sourceTable && !sample.test(part)) return part;
      if (!sourceTable) {
        // Only replace the title directly marked as a reference. Other quoted
        // titles in the same sentence may be user-required lyrics or imagery.
        const match = explicitReference.exec(part);
        explicitReference.lastIndex = 0;
        if (!match || match.index === undefined) return part;
        const afterReference = part.slice(match.index + match[0].length);
        const listedExamples = afterReference.match(/^(?:(?:\s*[（(][^）)]*[）)])?\s*(?:与|和|及|、|\+|＋)\s*《[^》\r\n]+》)+/u)?.[0] ?? "";
        const replacement = `${match[1]}《参考曲名》${listedExamples.replace(songTitle, "〈参考曲名〉")}`;
        return part.slice(0, match.index) + replacement + part.slice(match.index + match[0].length + listedExamples.length);
      }
      return part.replace(songTitle, (match, _title, offset: number) => {
        // Even a reference example may include an independent literary instruction.
        const prefix = part.slice(Math.max(0, offset - 14), offset);
        return /(?:意象|取材|取自|出自|文学|诗词)[^《》]*$/u.test(prefix) ? match : "〈参考曲名〉";
      });
    }).join("");
  }).join("\n");
}

const activeEvidence = "(e.imported = 1 OR e.sourceUrl IN (SELECT value FROM json_each(@sources)))";
const allowedTrack = "NOT EXISTS (SELECT 1 FROM lyric_blueprint_aliases AS a WHERE a.trackId = t.id AND " +
  "json_extract(CASE WHEN substr(a.identityKey, 1, 5) = 'song:' THEN substr(a.identityKey, 6) ELSE '[]' END, '$[0]') " +
  "IN (SELECT value FROM json_each(@excluded)))";

export class LyricBlueprintLibrary {
  private readonly syncing = new Set<string>();
  private readonly lastAttempt = new Map<string, number>();

  constructor(private readonly repo: Repository, private readonly now = () => new Date()) {}

  private configId(id: string) { return "lyric-blueprint-config:" + id; }

  private config(id: string, frozenContent?: string | null): Config {
    const template = this.repo.maybe("promptTemplates", id);
    const saved = this.repo.maybe("settings", this.configId(id));
    const count = saved?.count as LyricBlueprintCount | null | undefined ?? null;
    const content = frozenContent ?? template?.content ?? "";
    const effectiveCount = count ?? automaticCount(content);
    const chart = suggestedCharts.find(([pattern]) => pattern.test(template?.name ?? ""));
    const sources: string[] = saved?.sources ?? (chart ? [neteaseBlueprintChartUrl(chart[1])] : []);
    return { content, count, effectiveCount, sources, lastSyncedAt: saved?.lastSyncedAt ?? null, failedSources: saved?.failedSources ?? 0 };
  }

  requestedCount(id: string, frozenContent?: string | null) {
    const config = this.config(id, frozenContent);
    if (config.effectiveCount) return config.effectiveCount;
    return config.count === 0 && automaticCount(config.content) !== 0 ? 0 : undefined;
  }

  read(id: string): LyricBlueprintLibraryView {
    this.repo.get("promptTemplates", id);
    const { content, count, effectiveCount, sources, lastSyncedAt, failedSources } = this.config(id);
    const sourcesJson = JSON.stringify(sources);
    const { candidates, available } = this.repo.db.prepare(
      "SELECT COUNT(*) AS candidates, COUNT(*) - COUNT((" +
      "SELECT 1 FROM lyric_blueprint_usage AS u WHERE u.engineId = t.engineId AND u.trackId = t.id LIMIT 1)) AS available " +
      "FROM lyric_blueprint_tracks AS t " +
      "WHERE t.engineId = @id AND " + allowedTrack +
      " AND EXISTS (SELECT 1 FROM lyric_blueprint_evidence AS e WHERE e.trackId = t.id AND " + activeEvidence + ")"
    ).get({ id, sources: sourcesJson, excluded: excludedSongs(content) }) as { candidates: number; available: number };
    const { recent } = this.repo.db.prepare("SELECT COUNT(*) AS recent FROM lyric_blueprint_usage WHERE engineId = ?").get(id) as { recent: number };
    return { count, effectiveCount, sources, candidates, recent, available, lastSyncedAt, ...(failedSources ? { failedSources } : {}) };
  }

  save(input: SaveLyricBlueprintConfig) {
    const { id, count } = input;
    const sources = [...new Set(input.sources.map(normalizeLyricBlueprintSource))];
    return this.repo.transaction(() => {
      this.repo.get("promptTemplates", id);
      const previous = this.config(id);
      const sameSources = JSON.stringify(previous.sources) === JSON.stringify(sources);
      this.repo.save("settings", { id: this.configId(id), count, sources,
        lastSyncedAt: sameSources ? previous.lastSyncedAt : null, failedSources: sameSources ? previous.failedSources : 0 });
      if (!sameSources) this.lastAttempt.delete(id);
      return this.read(id);
    });
  }

  import({ id, text }: ImportLyricBlueprints) {
    const tracks = parseLyricBlueprintImport(text, beijingDate.format(this.now()));
    return this.repo.transaction(() => {
      this.repo.get("promptTemplates", id);
      this.addTracks(id, tracks, true);
      return this.read(id);
    });
  }

  private addTracks(engineId: string, tracks: LyricBlueprintTrack[], imported: boolean) {
    const find = this.repo.db.prepare(
      "SELECT DISTINCT trackId FROM lyric_blueprint_aliases WHERE engineId = @engineId " +
      "AND identityKey IN (@urlKey, @songKey) ORDER BY trackId");
    const insertTrack = this.repo.db.prepare("INSERT INTO lyric_blueprint_tracks(engineId) VALUES (?)");
    const addAlias = this.repo.db.prepare("INSERT OR IGNORE INTO lyric_blueprint_aliases(engineId, identityKey, trackId) VALUES (?, ?, ?)");
    const moveAliases = this.repo.db.prepare("UPDATE lyric_blueprint_aliases SET trackId = ? WHERE trackId = ?");
    const moveUses = this.repo.db.prepare("UPDATE lyric_blueprint_usage SET trackId = ? WHERE engineId = ? AND trackId = ?");
    const deleteTrack = this.repo.db.prepare("DELETE FROM lyric_blueprint_tracks WHERE id = ?");
    const updateEvidence =
      " ON CONFLICT(trackId, sourceUrl) DO UPDATE SET imported = MAX(imported, excluded.imported), " +
      "data = CASE WHEN imported > excluded.imported OR (imported = excluded.imported AND " +
      "json_extract(data, '$.observedOn') > json_extract(excluded.data, '$.observedOn')) THEN data ELSE excluded.data END";
    const evidence = this.repo.db.prepare(
      "INSERT INTO lyric_blueprint_evidence(trackId, sourceUrl, imported, data) VALUES (?, ?, ?, ?)" + updateEvidence);
    const moveEvidence = this.repo.db.prepare(
      "INSERT INTO lyric_blueprint_evidence(trackId, sourceUrl, imported, data) " +
      "SELECT ?, sourceUrl, imported, data FROM lyric_blueprint_evidence WHERE trackId = ?" + updateEvidence);
    for (const track of tracks) {
      const trackUrl = sourceUrlKey(track.trackUrl, true);
      const sourceUrl = sourceUrlKey(track.sourceUrl);
      const urlKey = "url:" + trackUrl;
      const songKey = "song:" + JSON.stringify([matchText(track.title), matchText(track.artist)]);
      const [first, ...duplicates] = find.all({ engineId, urlKey, songKey }) as { trackId: number }[];
      const id = first?.trackId ?? insertTrack.run(engineId).lastInsertRowid;
      // A newly seen alias can prove two earlier entries belong to the same song.
      for (const { trackId } of duplicates) {
        moveAliases.run(id, trackId);
        moveEvidence.run(id, trackId);
        moveUses.run(id, engineId, trackId);
        deleteTrack.run(trackId);
      }
      addAlias.run(engineId, urlKey, id);
      addAlias.run(engineId, songKey, id);
      evidence.run(id, sourceUrl, Number(imported), JSON.stringify({ ...track, trackUrl, sourceUrl }));
    }
  }

  async sync(id: string, readChart: ChartReader, assertActive: () => void = () => {}) {
    assertActive();
    this.repo.get("promptTemplates", id);
    const { sources } = this.config(id);
    if (!sources.length) throw Error("LYRIC_BLUEPRINT_SOURCE_REQUIRED");
    if (this.syncing.has(id)) throw Error("LYRIC_BLUEPRINT_SYNC_BUSY");
    this.syncing.add(id);
    this.lastAttempt.set(id, this.now().getTime());
    try {
      const responses = await Promise.allSettled(sources.map(async source => {
        const tracks = (await readChart(source)).map(track => lyricBlueprintTrackSchema.parse(track));
        if (!tracks.length || tracks.some(track => track.sourceUrl !== source))
          throw Error("LYRIC_BLUEPRINT_SOURCE_INVALID");
        return tracks;
      }));
      assertActive();
      return this.repo.transaction(() => {
        this.repo.get("promptTemplates", id);
        const current = this.config(id);
        if (JSON.stringify(sources) !== JSON.stringify(current.sources)) throw Error("LYRIC_BLUEPRINT_CONFIG_CHANGED");
        const tracks = responses.flatMap(result => result.status === "fulfilled" ? result.value : []);
        if (!tracks.length) {
          const failure = responses.find(result => result.status === "rejected");
          throw failure?.reason instanceof Error ? failure.reason : Error("LYRIC_BLUEPRINT_SOURCE_INVALID");
        }
        this.addTracks(id, tracks, false);
        const saved = this.repo.maybe("settings", this.configId(id));
        this.repo.save("settings", { ...saved, id: this.configId(id), sources, lastSyncedAt: this.now().toISOString(),
          failedSources: responses.filter(result => result.status === "rejected").length });
        return this.read(id);
      });
    } finally {
      this.syncing.delete(id);
    }
  }

  async refreshDue(readChart: ChartReader, assertActive: () => void) {
    assertActive();
    const now = this.now().getTime();
    const due = this.repo.all("promptTemplates").find(({ id }) => {
      const config = this.config(id);
      return !!config.effectiveCount && config.sources.length > 0 && !this.syncing.has(id) &&
        now - (this.lastAttempt.get(id) ?? -Infinity) >= 60 * 60_000 &&
        (!config.lastSyncedAt || config.failedSources || now - Date.parse(config.lastSyncedAt) >= 24 * 60 * 60_000);
    });
    if (due) await this.sync(due.id, readChart, assertActive);
  }

  // The claim transaction owns both the window update and the saved request.
  select(engineId: string, requestedCount: LyricBlueprintSelection["requestedCount"], frozenContent?: string | null): LyricBlueprintSelection {
    const config = this.config(engineId, frozenContent);
    const parameters = { engineId, sources: JSON.stringify(config.sources), excluded: excludedSongs(config.content) };
    const next = this.repo.db.prepare(
      "SELECT t.id, (SELECT data FROM lyric_blueprint_evidence AS e WHERE e.trackId = t.id AND " + activeEvidence +
      " ORDER BY e.imported DESC, e.rowid DESC LIMIT 1) AS data " +
      "FROM lyric_blueprint_tracks AS t WHERE t.engineId = @engineId AND data IS NOT NULL AND " + allowedTrack + " " +
      "AND NOT EXISTS (SELECT 1 FROM lyric_blueprint_usage AS u WHERE u.engineId = @engineId AND u.trackId = t.id) " +
      "ORDER BY random() LIMIT 1");
    const use = this.repo.db.prepare("INSERT INTO lyric_blueprint_usage(engineId, trackId) VALUES (?, ?)");
    const trim = this.repo.db.prepare(
      "DELETE FROM lyric_blueprint_usage WHERE engineId = ? AND sequence <= " +
      "(SELECT sequence FROM lyric_blueprint_usage WHERE engineId = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?)");
    const tracks: LyricBlueprintTrack[] = [];
    for (let index = 0; index < requestedCount; index++) {
      const row = next.get(parameters) as { id: number; data: string } | undefined;
      if (!row) break;
      tracks.push(lyricBlueprintTrackSchema.parse(JSON.parse(row.data)));
      use.run(engineId, row.id);
      trim.run(engineId, engineId, lyricBlueprintWindow);
    }
    return { requestedCount, tracks, selectedAt: this.now().toISOString() };
  }
}
