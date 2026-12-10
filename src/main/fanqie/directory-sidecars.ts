import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { assertFanqieDownloadFile, type FanqieDownloadTrack } from "../../core/fanqie-downloads";

export type GenerateFanqieDirectoryCover = (title: string, check: () => Promise<void>) => Promise<Buffer>;

export function fanqieDirectoryAudio(track: FanqieDownloadTrack) {
  return (track.source ?? track.coverRepair?.source)?.audio;
}

const repairs = new Map<string, Promise<void>>();

function publishSidecar(file: string, bytes: string | Buffer) {
  const temporary = path.join(path.dirname(file), `.rainfall-${randomUUID()}.tmp`);
  let created = false;
  try {
    const handle = fs.openSync(temporary, "wx");
    created = true;
    try { fs.writeFileSync(handle, bytes); }
    finally { fs.closeSync(handle); }
    // Publish a fully written file without replacing a sidecar supplied while generation ran.
    try { fs.linkSync(temporary, file); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (["ENOSYS", "ENOTSUP", "EPERM"].includes(code ?? "")) fs.copyFileSync(temporary, file, fs.constants.COPYFILE_EXCL);
      else throw error;
    }
  } catch (error) {
    if (!created || (error as NodeJS.ErrnoException).code !== "EEXIST")
      throw Error("FANQIE_DOWNLOAD_SIDECAR_WRITE_FAILED", { cause: error });
  } finally {
    if (created) fs.unlinkSync(temporary);
  }
}

export async function repairFanqieDirectorySidecars(track: FanqieDownloadTrack, read: () => Promise<FanqieDownloadTrack | undefined>,
  check: () => Promise<void>, generateCover: GenerateFanqieDirectoryCover) {
  const original = track.source ?? track.coverRepair?.source;
  if (!original) throw Error("FANQIE_DOWNLOADS_CHANGED");
  const { audio } = original;
  const folder = path.dirname(audio.file);
  const filename = path.parse(audio.file).name;
  const lock = path.join(folder, filename).normalize("NFC");
  const key = process.platform === "win32" ? lock.toLowerCase() : lock;
  const current = async () => {
    await check();
    const candidate = await read();
    const source = candidate?.source ?? candidate?.coverRepair?.source;
    await check();
    if (!candidate || !source || source.audio.identity !== audio.identity || source.audio.file !== audio.file ||
        candidate.title !== track.title || candidate.formTitle !== track.formTitle || candidate.artistId !== track.artistId ||
        candidate.singer !== track.singer || candidate.instrumental !== track.instrumental ||
        JSON.stringify(candidate.release) !== JSON.stringify(track.release) || JSON.stringify(candidate.credits) !== JSON.stringify(track.credits) ||
        source.proof?.identity !== original.proof?.identity ||
        original.lyrics && source.lyrics?.identity !== original.lyrics.identity ||
        track.source && candidate.source?.cover.identity !== track.source.cover.identity)
      throw Error("FANQIE_DOWNLOADS_CHANGED");
    assertFanqieDownloadFile(audio);
    return candidate;
  };

  while (repairs.has(key)) await repairs.get(key);
  let release!: () => void;
  repairs.set(key, new Promise<void>(resolve => { release = resolve; }));
  try {
    let candidate = await current();
    if (!(candidate.source ?? candidate.coverRepair?.source)?.lyrics) {
      publishSidecar(path.join(folder, filename + ".txt"), candidate.instrumental ? "纯音乐，请欣赏\n" : "暂无歌词\n");
      candidate = await current();
    }
    if (candidate.coverRepair) {
      const coverAlreadySupplied = Error("FANQIE_DOWNLOAD_COVER_ALREADY_SUPPLIED");
      const cover = await generateCover(candidate.formTitle ?? candidate.title, async () => {
        if (!(await current()).coverRepair) throw coverAlreadySupplied;
      }).catch(error => {
        if (error !== coverAlreadySupplied) throw error;
      });
      candidate = await current();
      if (cover && candidate.coverRepair) {
        const name = candidate.coverRepair.filename;
        if (path.basename(name) !== name) throw Error("FANQIE_DOWNLOADS_CHANGED");
        publishSidecar(path.join(folder, name), cover);
        candidate = await current();
      }
    }
    if (!candidate.source) throw Error("FANQIE_DOWNLOAD_COVER_REQUIRED");
    if (!candidate.source?.lyrics) throw Error("FANQIE_DOWNLOAD_SIDECAR_WRITE_FAILED");
    return candidate;
  } finally {
    repairs.delete(key);
    release();
  }
}
