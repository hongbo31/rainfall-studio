import type { LyricBlueprintCount, LyricBlueprintLibraryView, SaveLyricBlueprintConfig } from "../shared/lyric-blueprints";
import type { Repository } from "./database";
import { lyricReferenceCount } from "./lyric-pipeline";
import { LyricReferenceHistory } from "./lyric-reference-history";

function configId(templateId: string) {
  return "lyric-blueprint-config:" + templateId;
}

function configuredCount(repo: Repository, templateId: string): LyricBlueprintCount | null {
  const count = repo.maybe("settings", configId(templateId))?.count;
  return count === 0 || count === 1 || count === 2 ? count : null;
}

export function requestedLyricReferenceCount(repo: Repository, templateId: string | null, template: string | null) {
  return (templateId ? configuredCount(repo, templateId) : null) ?? lyricReferenceCount(template);
}

export function readLyricBlueprintSettings(repo: Repository, id: string): LyricBlueprintLibraryView {
  const template = repo.get("promptTemplates", id);
  const count = configuredCount(repo, id);
  const recentTitles = new LyricReferenceHistory(repo).recent(id);
  return {
    count,
    effectiveCount: count ?? lyricReferenceCount(template.content ?? null) ?? null,
    recent: recentTitles.length,
    recentTitles,
  };
}

export function saveLyricBlueprintSettings(repo: Repository, input: SaveLyricBlueprintConfig): LyricBlueprintLibraryView {
  return repo.transaction(() => {
    repo.get("promptTemplates", input.id);
    const id = configId(input.id);
    const settings = repo.maybe("settings", id);
    repo.save("settings", { ...settings, id, count: input.count });
    return readLyricBlueprintSettings(repo, input.id);
  });
}
