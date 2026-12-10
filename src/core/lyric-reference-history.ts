import { comparableLyricTitle } from "../shared/lyric-writing";
import { lyricBlueprintWindow } from "../shared/lyric-blueprints";
import { hash, type Repository } from "./database";

type Reference = { title: string; receipt?: { jobId: string; digest: string } };
export type LyricReferenceConflict = "recent" | "same_response" | "invalid";

function engineKey(id: string) {
  return id.startsWith("template:") || id.startsWith("builtin:") ? id : "template:" + id;
}

function windowId(engineId: string) {
  return "lyric-reference-window:" + engineId;
}

export class LyricReferenceHistory {
  constructor(private readonly repo: Repository) {}

  recent(engineId: string): string[] {
    return this.window(engineKey(engineId)).entries.map(entry => entry.title);
  }

  accept(engineId: string, jobId: string, references: readonly string[]): boolean {
    return this.conflict(engineId, jobId, references) === null;
  }

  /** Persist usage while returning overlap as a soft diagnostic instead of rejecting it. */
  record(engineId: string, jobId: string, references: readonly string[]): LyricReferenceConflict | null {
    if (references.length === 0) return null;
    const titles = references.map(title => title.trim());
    const keys = titles.map(comparableLyricTitle);
    if (titles.length > 20 || titles.some(title => title.length > 180) || keys.some(key => !key)) return "invalid";
    const repeatedInResponse = new Set(keys).size !== keys.length;
    const engine = engineKey(engineId);
    const digest = hash(keys);
    return this.repo.transaction(() => {
      const { entries, classicSequence } = this.window(engine);
      const prior = entries.find(entry => entry.receipt?.jobId === jobId)?.receipt;
      if (prior) return prior.digest === digest ? null : "recent";

      const used = new Set(entries.map(({ title }) => comparableLyricTitle(title)));
      const overlapsRecent = keys.some(key => used.has(key));
      const accepted: Reference[] = titles.map(title => ({ title }));
      accepted[accepted.length - 1]!.receipt = { jobId, digest };
      this.repo.save("settings", {
        id: windowId(engine), classicSequence,
        entries: [...entries, ...accepted].slice(-lyricBlueprintWindow),
      });
      return repeatedInResponse ? "same_response" : overlapsRecent ? "recent" : null;
    });
  }

  conflict(engineId: string, jobId: string, references: readonly string[]): LyricReferenceConflict | null {
    if (references.length === 0) return null;
    const titles = references.map(title => title.trim());
    const keys = titles.map(comparableLyricTitle);
    if (titles.length > 20 || titles.some(title => title.length > 180) || keys.some(key => !key)) return "invalid";
    if (new Set(keys).size !== keys.length) return "same_response";

    const engine = engineKey(engineId);
    const digest = hash(keys);
    return this.repo.transaction(() => {
      const { entries, classicSequence } = this.window(engine);
      const prior = entries.find(entry => entry.receipt?.jobId === jobId)?.receipt;
      if (prior) return prior.digest === digest ? null : "recent";

      const used = new Set(entries.map(({ title }) => comparableLyricTitle(title)));
      if (keys.some(key => used.has(key))) return "recent";
      const accepted: Reference[] = titles.map(title => ({ title }));
      accepted[accepted.length - 1]!.receipt = { jobId, digest };
      this.repo.save("settings", {
        id: windowId(engine), classicSequence,
        entries: [...entries, ...accepted].slice(-lyricBlueprintWindow),
      });
      return null;
    });
  }

  private window(engineId: string): { entries: Reference[]; classicSequence: number } {
    const stored = this.repo.maybe("settings", windowId(engineId));
    const saved: Reference[] = Array.isArray(stored?.entries) ? stored.entries : [];
    const receipts = new Map<string, Reference["receipt"]>();
    for (const entry of saved) {
      if (typeof entry?.title === "string" && entry.receipt)
        receipts.set(comparableLyricTitle(entry.title), entry.receipt);
    }
    const entries = new Map<string, Reference>();
    const take = (raw: unknown) => {
      if (typeof raw !== "string") return;
      const title = raw.trim();
      const key = comparableLyricTitle(title);
      if (!key || title.length > 180 || entries.has(key)) return;
      const receipt = receipts.get(key);
      entries.set(key, receipt ? { title, receipt } : { title });
    };

    let classicSequence = 0;
    if (engineId.startsWith("template:")) {
      const templateId = engineId.slice("template:".length);
      const legacy = this.repo.maybe("settings", "doubao-lyrics:blueprints:" + templateId);
      const previousSequence = stored?.classicSequence ?? legacy?.sequence;
      classicSequence = Number.isSafeInteger(previousSequence) && previousSequence >= 0 ? previousSequence : 0;
      // Allow a still running older version to append selections. Import only picks
      // actually recorded in its usage journal, in newest to oldest order.
      const journal = this.repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
      if (journal.get("lyric_blueprint_usage") && journal.get("lyric_blueprint_evidence")) {
        const rows = this.repo.db.prepare(`
          SELECT u.sequence, (
            SELECT CASE WHEN json_valid(e.data) THEN json_extract(e.data, '$.title') END
            FROM lyric_blueprint_evidence AS e WHERE e.trackId = u.trackId
            ORDER BY e.imported DESC, e.rowid DESC LIMIT 1
          ) AS title FROM lyric_blueprint_usage AS u
          WHERE u.engineId = ? AND u.sequence > ? ORDER BY u.sequence DESC
        `).iterate(templateId, classicSequence) as Iterable<{ sequence: number; title: unknown }>;
        for (const row of rows) {
          classicSequence = Math.max(classicSequence, row.sequence);
          take(row.title);
          if (entries.size === lyricBlueprintWindow) break;
        }
      }
      if (!stored && Array.isArray(legacy?.names)) {
        for (let i = legacy.names.length - 1; i >= 0 && entries.size < lyricBlueprintWindow; i--) take(legacy.names[i]);
      }
    }
    for (let i = saved.length - 1; i >= 0 && entries.size < lyricBlueprintWindow; i--) take(saved[i]?.title);
    return { entries: [...entries.values()].reverse(), classicSequence };
  }
}
