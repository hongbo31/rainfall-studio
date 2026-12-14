import fs from "node:fs";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Repository } from "./database";

const pathKey = (file: string) => process.platform === "win32" ? file.toLowerCase() : file;
export const structuredLyricArchiveKey = (audioFile: string) =>
  "download-archive:structured-lyrics-v1:" + createHash("sha256").update(pathKey(audioFile)).digest("hex");

export const structuredLyricArchiveEvidence = z.strictObject({
  audioFile: z.string().min(1).max(32767),
  lyricsFile: z.string().min(1).max(32767),
  audioSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  lyricsSha256: z.string().regex(/^[a-f0-9]{64}$/u),
});
export type StructuredLyricArchiveEvidence = z.infer<typeof structuredLyricArchiveEvidence>;
export type StructuredLyricArchiveHashes = Pick<StructuredLyricArchiveEvidence, "audioSha256" | "lyricsSha256"> & {
  lyricsPathChanged?: true;
  bothFilesReplaced?: true;
};
const storedEvidence = structuredLyricArchiveEvidence.extend({
  audioIdentity: z.string(),
  lyricsIdentity: z.string(),
});
export type ArchiveFileSnapshot = { file: string; bytes: number; identity: string };

export function snapshotArchiveFile(file: string): ArchiveFileSnapshot {
  const info = fs.lstatSync(file, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink() || pathKey(fs.realpathSync.native(file)) !== pathKey(file))
    throw Error("FANQIE_DOWNLOAD_FILE_INVALID");
  return { file, bytes: Number(info.size), identity: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":") };
}

export function rememberStructuredLyricArchive(repo: Pick<Repository, "save">, evidence: StructuredLyricArchiveEvidence) {
  const audio = snapshotArchiveFile(evidence.audioFile);
  const lyrics = snapshotArchiveFile(evidence.lyricsFile);
  repo.save("settings", { id: structuredLyricArchiveKey(evidence.audioFile),
    value: { ...evidence, audioIdentity: audio.identity, lyricsIdentity: lyrics.identity } });
}

export function readStructuredLyricArchives(repo: Pick<Repository, "settingsByIds">, keys: string[]) {
  const entries = repo.settingsByIds(keys).flatMap(({ id, value }) => {
    const record = storedEvidence.safeParse(value);
    return record.success ? [[id as string, record.data] as const] : [];
  });
  return new Map(entries);
}

export function structuredLyricHashesForPaths(
  evidence: z.infer<typeof storedEvidence> | undefined, audio: ArchiveFileSnapshot, lyrics?: ArchiveFileSnapshot,
): StructuredLyricArchiveHashes | undefined {
  if (!evidence || pathKey(audio.file) !== pathKey(evidence.audioFile)) return;
  // Ignore timestamps here. Verify content in Main, where the audio digest is already needed for submission.
  const fileId = (identity: string) => identity.split(":", 2).join(":");
  const bothFilesReplaced = lyrics && fileId(audio.identity) !== fileId(evidence.audioIdentity) &&
    fileId(lyrics.identity) !== fileId(evidence.lyricsIdentity);
  const lyricsPathChanged = lyrics && pathKey(lyrics.file) !== pathKey(evidence.lyricsFile);
  return { audioSha256: evidence.audioSha256, lyricsSha256: evidence.lyricsSha256,
    ...(lyricsPathChanged ? { lyricsPathChanged: true } : {}),
    ...(bothFilesReplaced ? { bothFilesReplaced: true } : {}) };
}
