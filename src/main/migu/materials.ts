import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const audio = new Set([".wav", ".mp3", ".flac", ".ape"]);
const covers = new Set([".jpg", ".jpeg", ".png"]);
const lyrics = new Set([".txt", ".lrc"]);
const maxAudioBytes = 100 * 1024 * 1024;
export const miguPathKey = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
const titleKey = (value: string) => value.trim().normalize("NFC").toLowerCase();
export const miguFingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type ArchiveFileSnapshot = { file: string; bytes: number; identity: string };

export function snapshotMiguFile(file: string): ArchiveFileSnapshot {
  const info = fs.lstatSync(file, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink() || miguPathKey(fs.realpathSync.native(file)) !== miguPathKey(file))
    throw Error("MIGU_BATCH_CHANGED");
  return { file, bytes: Number(info.size), identity: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") };
}

export type MiguMaterial = {
  title: string;
  audio: ArchiveFileSnapshot;
  cover: ArchiveFileSnapshot;
  lyrics: ArchiveFileSnapshot;
  audioHash?: string;
};

export function miguMaterialFiles(song: MiguMaterial) {
  return [song.audio, song.cover, song.lyrics];
}

export function originalMiguFile(file: ArchiveFileSnapshot) {
  try { return snapshotMiguFile(file.file).identity === file.identity; }
  catch { return false; }
}

export async function miguAudioHash(file: ArchiveFileSnapshot) {
  if (!originalMiguFile(file)) throw Error("MIGU_BATCH_CHANGED");
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file.file)) hash.update(chunk);
  if (!originalMiguFile(file)) throw Error("MIGU_BATCH_CHANGED");
  return hash.digest("hex");
}

export function checkMiguDirectory(directory: string, allowMissing = false) {
  if (!path.isAbsolute(directory) || directory.startsWith("\\\\")) throw Error("MIGU_PATH_INVALID");
  const absolute = path.resolve(directory);
  try {
    const stat = fs.lstatSync(absolute);
    if (!stat.isDirectory() || stat.isSymbolicLink() ||
        miguPathKey(fs.realpathSync.native(absolute)) !== miguPathKey(absolute))
      throw Error("MIGU_PATH_INVALID");
    return absolute;
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw Error("MIGU_PATH_INVALID");
  }
}

async function directoryCandidates(directory: string, allowedFiles?: ReadonlySet<string>) {
  const checked = checkMiguDirectory(directory, true);
  if (!checked) return [];
  const entries = await fs.promises.readdir(checked, { withFileTypes: true });
  const files = new Map<string, { audio: string[]; covers: string[]; lyrics: string[] }>();
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const file = path.join(checked, entry.name);
    if (allowedFiles && !allowedFiles.has(miguPathKey(file))) continue;
    const { name, ext } = path.parse(entry.name);
    const extension = ext.toLowerCase();
    const kind = audio.has(extension) ? "audio" : covers.has(extension) ? "covers" : lyrics.has(extension) ? "lyrics" : null;
    if (!kind || !name.trim()) continue;
    const key = titleKey(name);
    const group = files.get(key) ?? { audio: [], covers: [], lyrics: [] };
    group[kind].push(file);
    files.set(key, group);
  }
  return [...files].filter(([, group]) => group.audio.length).map(([key, group]) => {
    const legacy = files.get(key + "-封面");
    const matchedCovers = !group.covers.length && legacy && !legacy.audio.length ? legacy.covers : group.covers;
    return { ...group, covers: matchedCovers,
      title: path.parse(group.audio[0]).name.trim().normalize("NFC"),
      complete: group.audio.length === 1 && matchedCovers.length === 1 && group.lyrics.length === 1 };
  });
}

export async function scanMiguMaterials(directories: string[], guarded: ReadonlyMap<string, number>, batchLimit: number,
  allowedFiles?: ReadonlySet<string>) {
  const groups = (await Promise.all(directories.map(directory => directoryCandidates(directory, allowedFiles)))).flat();
  groups.sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true }) || a.audio[0].localeCompare(b.audio[0]));
  let skipped = 0, blocked = 0, missingLyrics = 0;
  const guardedSizes = new Set(guarded.values());
  const songs: MiguMaterial[] = [], selectedTitles = new Set<string>();
  const sameSize = new Map<number, MiguMaterial[]>();
  for (const group of groups) {
    if (!group.complete) {
      skipped++;
      if (!group.lyrics.length) missingLyrics++;
      continue;
    }
    if (songs.length >= batchLimit) continue;
    const key = titleKey(group.title);
    if (selectedTitles.has(key)) { skipped++; continue; }
    try {
      const recording = snapshotMiguFile(group.audio[0]);
      const cover = snapshotMiguFile(group.covers[0]);
      const lyric = snapshotMiguFile(group.lyrics[0]);
      if (!recording.bytes || recording.bytes > maxAudioBytes || !cover.bytes || !lyric.bytes) {
        skipped++;
        if (!lyric.bytes) missingLyrics++;
        continue;
      }
      const groupOfSize = sameSize.get(recording.bytes) ?? [];
      const audioHash = guardedSizes.has(recording.bytes) || groupOfSize.length ? await miguAudioHash(recording) : undefined;
      if (audioHash && guarded.has(audioHash)) { blocked++; continue; }
      if (audioHash) {
        const selectedHashes = await Promise.all(groupOfSize.map(async song => {
          song.audioHash ??= await miguAudioHash(song.audio);
          return song.audioHash;
        }));
        if (selectedHashes.includes(audioHash)) { skipped++; continue; }
      }
      const song = { title: group.title, audio: recording, cover, lyrics: lyric, audioHash };
      songs.push(song);
      groupOfSize.push(song);
      sameSize.set(recording.bytes, groupOfSize);
      selectedTitles.add(key);
    } catch { skipped++; }
  }
  return { songs, skipped, blocked, missingLyrics, total: groups.length };
}
