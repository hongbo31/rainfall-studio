import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Studio } from "./studio";
import type { z } from "zod";
import { hash, type Row } from "./database";
import { cleanLyricText } from "../shared/tme-lyrics";
import { LyricConfirmationSchema, LyricPreviewSchema } from "../shared/schemas";
import type { PlanArchiveCheckpoint } from "./download-archive";
import { preparePublicationFileVerification } from "./publication-file-verification";
export type LyricOrigin = {
  kind: "manual" | "generation_input" | "provider_actual" | "legacy_unknown";
  provider?: string;
  providerOutputId?: string;
  version?: string | null;
  audioAssetId?: string;
  fileName?: string;
  purpose?: "publication_edit";
};
type LyricConfirmation = z.infer<typeof LyricConfirmationSchema>;
type LyricFileMethod = "lyrics.preview" | "lyrics.confirm";
export const isLyricFileMethod = (method: string): method is LyricFileMethod => method === "lyrics.preview" || method === "lyrics.confirm";

function recordingSlot(work: Row) {
  return work.selectedAudioVariant === "B" ? "audio_B" : "audio_A";
}

function confirmationScope(work: Row) {
  const slot = recordingSlot(work);
  return hash([work.revision, work.lyricsVersionId, work.lyrics, slot, work.assets?.[slot]]);
}

function assertMatchingConfirmation(lyric: { cleaned: string; versionId: string | null; plainHash: string; audioHash: string | null }, input: LyricConfirmation) {
  if (!lyric.cleaned.trim() || !lyric.audioHash || input.versionId !== lyric.versionId ||
      input.plainHash !== lyric.plainHash || input.audioHash !== lyric.audioHash)
    throw Error("LYRICS_CONFIRMATION_STALE");
}
export function candidateLyricOrigin(candidate: Row, draft: Row) {
  const actual = candidate.actualLyrics;
  return actual
    ? {
        text: actual.text,
        origin: {
          kind: "provider_actual",
          provider: candidate.provider,
          providerOutputId: candidate.providerOutputId,
          version: actual.version ?? null,
          audioAssetId: candidate.assetId,
        } as LyricOrigin,
      }
    : {
        text: candidate.submittedLyrics?.text ?? draft.pair.lyrics,
        origin: {
          kind: "generation_input",
          provider: candidate.provider,
          providerOutputId: candidate.providerOutputId,
          audioAssetId: candidate.assetId,
        } as LyricOrigin,
      };
}
export class LyricService {
  constructor(private s: Studio) {}
  private currentVersion(work: Row) {
    const version = this.s.repo.maybe("settings", "lyrics-version:" + work.lyricsVersionId)?.version;
    return version && version.workId === work.id && version.rawHash === hash(work.lyrics ?? "") ? version : undefined;
  }
  private versionsForWork(workId: string) {
    return this.s.repo.lyricVersionsByWork(workId).map(row => row.version);
  }
  publicationVersion(work: Row, text: string) {
    const parentId = this.currentVersion(work)?.id ?? null;
    const existing = this.versionsForWork(work.id)
      .find(
        version => version.parentId === parentId && version.source?.purpose === "publication_edit" && version.raw === text,
      );
    if (existing) return existing;
    const version = {
      id: randomUUID(),
      workId: work.id,
      raw: text,
      rawHash: hash(text),
      plainHash: hash(text),
      source: { kind: "manual", purpose: "publication_edit" },
      parentId,
      createdAt: this.s.now().toISOString(),
    };
    this.s.save("settings", {
      id: "lyrics-version:" + version.id,
      kind: "lyrics-version",
      version,
    });
    return version;
  }
  record(work: Row, source: LyricOrigin = { kind: "manual" }) {
    const raw = work.lyrics ?? "",
      clean = cleanLyricText(raw),
      id = randomUUID();
    const version = {
      id,
      workId: work.id,
      raw,
      rawHash: hash(raw),
      plainHash: hash(clean.cleaned),
      source,
      parentId: work.lyricsVersionId ?? null,
      createdAt: this.s.now().toISOString(),
    };
    this.s.save("settings", {
      id: "lyrics-version:" + id,
      kind: "lyrics-version",
      version,
    });
    work.lyricsVersionId = id;
    work.lyricsConfirmation = null;
    return version;
  }
  private textForWork(work: Row) {
    const version = this.currentVersion(work);
    const clean = cleanLyricText(work.lyrics ?? "");
    return { ...clean, plainHash: hash(clean.cleaned), versionId: version ? version.id : null,
      source: version ? version.source : { kind: "legacy_unknown" } };
  }
  forWork(work: Row, { includeHistory = true } = {}) {
    const lyric = this.textForWork(work);
    let audioHash: string | null = null;
    try {
      const selected=work.assets[recordingSlot(work)];
      if (selected) {
        this.s.locate(selected);
        audioHash = this.s.get("assets", selected).sha256;
      }
    } catch {}
    const c = work.lyricsConfirmation,
      alignmentConfirmed = !!(
        lyric.cleaned.trim() &&
        audioHash &&
        lyric.versionId &&
        c?.versionId === lyric.versionId &&
        c.audioHash === audioHash &&
        c.plainHash === lyric.plainHash
      );
    return {
      ...lyric,
      audioHash,
      alignmentConfirmed,
      versions: includeHistory ? this.versionsForWork(work.id) : [],
    };
  }
  private workWithLyricVersion(workId: string) {
    const w = this.s.get("works", workId);
    if (!w.lyricsVersionId)
      this.s.repo.transaction(() => {
        this.record(w, { kind: "legacy_unknown" });
        this.s.save("works", w);
      });
    return w;
  }
  preview(workId: string) {
    return this.forWork(this.workWithLyricVersion(workId));
  }
  private persistConfirmation(work: Row, preview: ReturnType<LyricService["forWork"]>, input: LyricConfirmation,
    { includeHistory = true, reuseConfirmed = false } = {}) {
    assertMatchingConfirmation(preview, input);
    if (!reuseConfirmed || !preview.alignmentConfirmed) {
      this.s.save("works", {
        ...work, revision: work.revision + 1,
        lyricsConfirmation: { versionId: preview.versionId, plainHash: preview.plainHash,
          audioHash: preview.audioHash, confirmedAt: this.s.now().toISOString() },
      });
    }
    return { ...preview, alignmentConfirmed: true, versions: includeHistory ? this.versionsForWork(work.id) : [] };
  }
  confirm(input: LyricConfirmation, { includeHistory = true } = {}) {
    return this.s.repo.transaction(() => {
      const work = this.s.get("works", input.workId);
      return this.persistConfirmation(work, this.forWork(work, { includeHistory: false }), input, { includeHistory });
    });
  }
  async fileAction(method: LyricFileMethod, raw: unknown, checkpoint: PlanArchiveCheckpoint = async step => step()) {
    const confirmation = method === "lyrics.confirm" ? LyricConfirmationSchema.parse(raw) : undefined;
    const { workId } = confirmation ?? LyricPreviewSchema.parse(raw);
    const repo = this.s.repo;
    const checked: PlanArchiveCheckpoint = step => checkpoint(() => {
      if (this.s.closing || this.s.repo !== repo) throw Error("WORKSPACE_CHANGED");
      return step();
    });
    const startedAt = performance.now();
    try {
      let scope: string | undefined;
      if (confirmation) scope = await checked(() => {
        const work = this.s.get("works", workId);
        const audioId = work.assets?.[recordingSlot(work)];
        const audioHash = audioId ? repo.maybe("assets", audioId)?.sha256 ?? null : null;
        assertMatchingConfirmation({ ...this.textForWork(work), audioHash }, confirmation);
        return confirmationScope(work);
      });
      else await checked(() => this.workWithLyricVersion(workId));
      const verify = async () => {
        const proof = await preparePublicationFileVerification(this.s, checked, view => {
          const work = view.get("works", workId);
          if (scope !== undefined && confirmationScope(work) !== scope) throw Error("LYRICS_CONFIRMATION_STALE");
          return { work, preview: view.lyricService().forWork(work, { includeHistory: false }) };
        }, { maxRounds: 4 });
        return checked(() => {
          if (confirmation) return repo.transaction(() => {
            const { work, preview } = proof.recheck();
            return this.persistConfirmation(work, preview, confirmation, { reuseConfirmed: true });
          });
          const { preview } = proof.recheck();
          return { ...preview, versions: this.versionsForWork(workId) };
        });
      };
      try { return await verify(); }
      catch (error) {
        if (!(error instanceof Error) || error.message !== "PUBLICATION_PREPARATION_CHANGED") throw error;
        if (confirmation) throw Error("LYRICS_CONFIRMATION_STALE");
        return await verify();
      }
    } finally {
      this.s.recordCorePerformancePhase(`${method}.fileVerification`, startedAt);
    }
  }
  async importText(source: string, workId: string) {
    if (
      !path.isAbsolute(source) ||
      source.startsWith("\\\\") ||
      fs.lstatSync(source).isSymbolicLink() ||
      path.extname(source).toLowerCase() !== ".txt"
    )
      throw Error("LYRICS_SOURCE_REJECTED");
    if (fs.statSync(source).size > 400000) throw Error("LYRICS_SIZE_LIMIT");
    const lyrics = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(fs.readFileSync(source));
    if (lyrics.length > 100000) throw Error("LYRICS_SIZE_LIMIT");
    const w = this.s.get("works", workId);
    this.s.saveWork(
      { ...w, expected: w.revision, lyrics },
      { kind: "manual", fileName: path.basename(source) },
    );
    return this.preview(workId);
  }
}
