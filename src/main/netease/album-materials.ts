import fs from "node:fs/promises";
import { lyricBody, sungText } from "./album-lyrics";
import { createHash } from "node:crypto";
import path from "node:path";
import { publicationDirectoryPart } from "../../core/download-filenames";
import { TextDecoder } from "node:util";

export type NeteaseTrack = { version?: "B"; title: string; path: string; lyrics: string; stamp: string; description?:string; companion?:{ file:string; stamp:string } };
const key = (name: string) => name.normalize("NFC").trim().toLowerCase();
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

export async function neteaseAudioDirectory(raw: string, protectedRoot: string) {
  if (!path.isAbsolute(raw) || raw.startsWith("\\\\")) throw Error("NETEASE_ALBUM_DIRECTORY");
  const absolute = path.resolve(raw);
  const info = await fs.lstat(absolute);
  const relative = path.relative(protectedRoot, absolute);
  if (path.dirname(absolute) === absolute || !info.isDirectory() || info.isSymbolicLink() ||
      !samePath(await fs.realpath(absolute), absolute) ||
      (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)))
    throw Error("NETEASE_ALBUM_DIRECTORY");
  return absolute;
}

async function fileStamp(file: string, limit: number) {
  const info = await fs.lstat(file, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink() || !samePath(await fs.realpath(file), file) ||
      info.size <= 0n || info.size >= limit) throw Error("NETEASE_ALBUM_FILE");
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

function decodeLyrics(bytes: Buffer) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  let content: string;
  try { content = new TextDecoder(encoding, { fatal:true }).decode(bytes); }
  catch { throw Error("NETEASE_ALBUM_LYRICS"); }
  const text = content.replace(/\r\n?/gu, "\n").trim();
  const section = /^(?:【歌词】|\[歌词\]|歌词[：:])[ \t]*/mu.exec(text);
  const lyrics = (section ? text.slice(section.index + section[0].length).split(/\n(?:【(?:风格描述|歌曲风格|创作说明)】|(?:风格描述|歌曲风格|创作说明)[：:])/u)[0] : text).trim();
  if (!lyrics || lyrics.includes("\0")) throw Error("NETEASE_ALBUM_LYRICS");
  // Strip standalone production cues only from recording scripts. Preserve ordinary TXT and LRC.
  if (!section && /^（最终录[^\n）]*）[ \t]*$/mu.test(text) && /^\[(?:主歌|副歌)\s*\d*\][ \t]*$/mu.test(text)) {
    const body = lyrics.split("\n").map(line => line.trim())
      .filter(line => line && !/^(?:（[^（）]*）|\[[^\]]*\])$/u.test(line)).join("\n");
    if (!body) throw Error("NETEASE_ALBUM_LYRICS");
    return body;
  }
  return lyrics;
}

export type PlanAsset = { file:string; sha256:string };
const pathKey = (file: string) => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
const audioLimit = 200 * 1024 * 1024;
const textLimit = 1024 * 1024;

async function scanFolder(directory: string, instrumental: boolean, expected: Map<string,string> | undefined,
  skip: (title:string) => boolean) {
  const files = await fs.readdir(directory, { withFileTypes:true });
  const audio = new Map<string, string>(), text = new Map<string, string>();
  for (const entry of files) {
    const { name, ext } = path.parse(entry.name);
    const bucket = /^\.(?:mp3|wav)$/iu.test(ext) ? audio : /^\.txt$/iu.test(ext) ? text : null;
    const file = path.join(directory, entry.name);
    if (!bucket || entry.isDirectory() || expected && !expected.has(pathKey(file))) continue;
    if (entry.isSymbolicLink() || !entry.isFile()) throw Error("NETEASE_ALBUM_FILE");
    if (!key(name) || bucket.has(key(name))) throw Error("NETEASE_ALBUM_DUPLICATE");
    bucket.set(key(name), file);
  }
  const tracks: NeteaseTrack[] = [];
  for (const [name, file] of audio) {
    const title = path.parse(file).name.trim().normalize("NFC");
    // A previous cleanup may have removed only the TXT. A confirmed title must not block the next batch.
    if (!expected && skip(title)) continue;
    const stamp = await fileStamp(file, audioLimit);
    const lyricFile = text.get(name);
    if (!instrumental && !lyricFile) throw Error("NETEASE_ALBUM_TXT");
    const track: NeteaseTrack = { title, path:file, lyrics:"", stamp };
    if (lyricFile) {
      const identity = await fileStamp(lyricFile, textLimit);
      const bytes = await fs.readFile(lyricFile);
      if (expected && createHash("sha256").update(bytes).digest("hex") !== expected.get(pathKey(lyricFile)))
        throw Error("NETEASE_ALBUM_CHANGED");
      const content = decodeLyrics(bytes);
      if (instrumental) track.description = content;
      else {
        const sung = sungText(content);
        if (!lyricBody(sung)) throw Error("NETEASE_ALBUM_LYRICS");
        // The Quill placeholder specifies a limit but this editor has no native maxLength.
        if (Array.from(sung).length > 1000) throw Error("NETEASE_ALBUM_LYRICS_LIMIT");
        track.lyrics = content;
      }
      track.companion = { file:lyricFile, stamp:identity };
    }
    if (expected) {
      const hash = createHash("sha256");
      const input = await fs.open(file, "r");
      try {
        for await (const bytes of input.createReadStream({ autoClose:false })) hash.update(bytes);
      }
      finally { await input.close(); }
      if (hash.digest("hex") !== expected.get(pathKey(file))) throw Error("NETEASE_ALBUM_CHANGED");
    }
    tracks.push(track);
  }
  return tracks;
}

export async function scanNeteaseTracks(directory: string, instrumental: boolean,
  subfolders: string[], protectedRoot: string, generatedFiles?: PlanAsset[], submitted:(title:string)=>boolean = () => false) {
  const dirs = [directory];
  for (const name of new Set(subfolders.filter(Boolean).map(publicationDirectoryPart))) {
    if (name === "." || name === ".." || path.basename(name) !== name) throw Error("NETEASE_ALBUM_DIRECTORY");
    const sub = path.join(directory, name);
    try { dirs.push(await neteaseAudioDirectory(sub, protectedRoot)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const expected = generatedFiles && new Map(generatedFiles.map(asset => [pathKey(asset.file), asset.sha256]));
  const tracks: NeteaseTrack[] = [];
  let skipped = false;
  const skip = (title: string) => {
    if (!submitted(title)) return false;
    skipped = true;
    return true;
  };
  const bFolder = subfolders[1] && publicationDirectoryPart(subfolders[1]);
  for (const dir of dirs) {
    const group = await scanFolder(dir, instrumental, expected, skip);
    if (dir !== directory && path.basename(dir) === bFolder)
      for (const track of group) track.version = "B";
    tracks.push(...group);
  }
  if (expected) {
    const audio = [...expected.keys()].filter(file => /\.(?:mp3|wav)$/iu.test(file));
    const captured = new Set(tracks.flatMap(track => usedFiles(track).map(asset => pathKey(asset.file))));
    if (!audio.length || audio.length !== tracks.length || expected.size !== generatedFiles!.length ||
        captured.size !== expected.size || [...expected.keys()].some(file => !captured.has(file)))
      throw Error("NETEASE_ALBUM_CHANGED");
  }
  if (!tracks.length && !skipped) throw Error("NETEASE_ALBUM_EMPTY");
  const material = expected ? tracks.filter(track => !submitted(track.title)) : tracks;
  if (!material.length) throw Error("NETEASE_ALBUM_RECEIPT");
  if (new Set(material.map(track => key(track.title))).size !== material.length) throw Error("NETEASE_ALBUM_DUPLICATE");
  return material.sort((a,b) => a.title.localeCompare(b.title, "zh-CN", { numeric:true }) || a.title.localeCompare(b.title));
}

export function albumFingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function usedFiles(track: NeteaseTrack) {
  return [{ file:track.path, stamp:track.stamp, limit:audioLimit },
    ...(track.companion ? [{ ...track.companion, limit:textLimit }] : [])];
}

export async function assertNeteaseTracks(tracks: NeteaseTrack[]) {
  for (const track of tracks) {
    for (const item of usedFiles(track))
      if (await fileStamp(item.file, item.limit) !== item.stamp) throw Error("NETEASE_ALBUM_CHANGED");
  }
}

// Only the exact submitted inputs are eligible. Never enumerate a directory again for deletion.
export async function cleanupNeteaseBatch(tracks: NeteaseTrack[], guard: () => void) {
  let removed = 0, skipped = 0;
  for (const track of tracks) {
    const files = usedFiles(track);
    try { await assertNeteaseTracks([track]); }
    catch { skipped += files.length; continue; }
    for (const item of files) {
      guard();
      try {
        if (await fileStamp(item.file, item.limit) !== item.stamp) { skipped++; continue; }
        guard();
        await fs.unlink(item.file);
        removed++;
      } catch { skipped++; }
    }
  }
  return { removed, skipped };
}
