import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import type { Studio } from "./studio";
import type { Row } from "./database";
import { isCoverAssetRole } from "../shared/cover-handoff";
import { readMiguWorkScope } from "./migu-creation-work";
import { linuxMediaToolPath } from "../shared/host-executable-paths";
// Packaged tools take precedence. Linux also supports an explicitly configured directory or system binaries.
export function mediaToolPath(tool: "ffmpeg" | "ffprobe", platform = process.platform,
  bundledRoot = path.resolve(__dirname, '..', 'tools', 'media'), exists = fs.existsSync,
  linuxToolsRoot = process.env.RAINFALL_MEDIA_TOOLS) {
  if (tool !== "ffmpeg" && tool !== "ffprobe") throw Error("MEDIA_TOOL_UNSUPPORTED");
  const bundled = path.join(bundledRoot, platform === 'win32' ? `${tool}.exe` : tool);
  if (platform === "win32" || exists(bundled)) return bundled;
  if (platform === "linux") return linuxMediaToolPath(tool, linuxToolsRoot);
  throw Error("MEDIA_TOOL_PLATFORM_UNSUPPORTED");
}
export const ffmpeg = mediaToolPath("ffmpeg");
export const ffprobe = mediaToolPath("ffprobe");
export function digest(file: string) {
  const h = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const b = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, b, 0, b.length, null)) > 0)
      h.update(b.subarray(0, n));
    return h.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}
export async function digestAsync(file: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024, signal }))
    hash.update(chunk);
  return hash.digest("hex");
}
export function assetPath(s: Studio, a: any) {
  if (!/^[a-f0-9]{64}$/.test(a.sha256) || !/^[a-z0-9]+$/.test(a.ext))
    throw Error("PATH_INVALID");
  const media = path.join(s.root, "media");
  const parent = path.join(media, "sha256", a.sha256.slice(0, 2));
  for (const folder of [media, path.join(media, "sha256"), parent]) {
    if (fs.existsSync(folder) && fs.lstatSync(folder).isSymbolicLink())
      throw Error("ASSET_PATH_REJECTED");
  }
  return path.join(parent, `${a.sha256}.${a.ext}`);
}
const probeOptions = { encoding: "utf8", timeout: 15000, maxBuffer: 2 * 1024 * 1024, windowsHide: true } as const;
const probeArguments = (file: string) => [
  "-v", "error", "-protocol_whitelist", "file,pipe", "-format_whitelist",
  "wav,mp3,flac,ogg,mov,matroska,webm,aac,aiff,ape,asf,ac3,amr,caf,dts,wv,tta,tak,au,voc",
  "-show_format", "-show_streams", "-of", "json", file,
];
export function probe(file: string) {
  if (!fs.existsSync(ffprobe)) throw Error("FFPROBE_MISSING");
  return JSON.parse(execFileSync(ffprobe, probeArguments(file), probeOptions));
}
const runProbe = promisify(execFile);
export async function probeAsync(file: string, signal?: AbortSignal) {
  if (!fs.existsSync(ffprobe)) throw Error("FFPROBE_MISSING");
  const { stdout } = await runProbe(ffprobe, probeArguments(file), { ...probeOptions, signal });
  return JSON.parse(stdout);
}
export async function inspectImportImage(file: string) {
  const metadata = await sharp(path.toNamespacedPath(file), { limitInputPixels: 100000000 }).metadata();
  if (!metadata.format || !["png", "jpeg", "webp"].includes(metadata.format)) throw Error("IMAGE_FORMAT");
  return { metadata, ext: metadata.format === "jpeg" ? "jpg" : metadata.format, mime: "image/" + metadata.format };
}
export function importAudioVideoMetadata(metadata: any, kind: "audio" | "video") {
  const audio = metadata.streams?.find((x: any) => x.codec_type === "audio");
  const video = metadata.streams?.find((x: any) => x.codec_type === "video" && !x.disposition?.attached_pic);
  if (!audio || !Number.isFinite(Number(metadata.format?.duration))) throw Error("AUDIO_INVALID");
  if (kind === "video" && !video) throw Error("VIDEO_INVALID");
  const format = metadata.format.format_name;
  const ext = kind === "video" ? "mp4"
    : (["wav", "mp3", "flac", "ogg", "mp4"].find(type => format.includes(type)) ?? "");
  if (!ext) throw Error("UNSUPPORTED_AUDIO");
  const extension = kind === "audio" && ext === "mp4" ? "m4a" : ext;
  const mime = kind === "video" ? "video/mp4" : "audio/" + ext;
  return { metadata, ext: extension, mime };
}
export function assertVersionCover(s: Studio, work: Row, role: "cover" | "cover_B", sha256: string) {
  if (role === "cover_B" && !work.assets?.audio_B) throw Error("COVER_VERSION_AUDIO_REQUIRED");
  const other = work.assets?.[role === "cover" ? "cover_B" : "cover"];
  if (other && s.repo.maybe("assets", other)?.sha256 === sha256)
    throw Error("COVER_VERSION_DUPLICATE_IMAGE");
}
export async function importFile(
  s: Studio,
  source: string,
  role: string,
  workId?: string,
  beforePersist?:()=>void,
) {
  if (
    source.startsWith("\\\\") ||
    !path.isAbsolute(source) ||
    fs.lstatSync(source).isSymbolicLink()
  )
    throw Error("SOURCE_REJECTED");
  const real = fs.realpathSync(source);
  if (!fs.statSync(real).isFile()) throw Error("FILE_REQUIRED");
  const kind = role.startsWith("audio")
    ? "audio"
    : isCoverAssetRole(role)
      ? "image"
      : role === "video"
        ? "video"
        : "document";
  const max =
    kind === "audio"
      ? 2 * 1024 ** 3
      : kind === "image"
        ? 50 * 1024 ** 2
        : kind === "video"
          ? 4 * 1024 ** 3
          : 50 * 1024 ** 2;
  const size = fs.statSync(real).size;
  if (!size || size > max) throw Error("FILE_SIZE_LIMIT");
  let metadata: any = {},
    ext = "bin",
    mime = "application/octet-stream";
  if (role === "certificate" && path.extname(real).toLowerCase() === ".pdf") {
    const header = Buffer.alloc(5);
    const fd = fs.openSync(real, "r");
    try {
      if (fs.readSync(fd, header, 0, 5, 0) !== 5 || header.toString("ascii") !== "%PDF-")
        throw Error("CERTIFICATE_FORMAT");
    } finally { fs.closeSync(fd); }
    ext = "pdf";
    mime = "application/pdf";
  } else if (kind === "image" || role === "certificate") {
    ({ metadata, ext, mime } = await inspectImportImage(real));
  } else if (kind === "audio" || kind === "video") {
    ({ metadata, ext, mime } = importAudioVideoMetadata(probe(real), kind));
  }
  const persist=()=>{
  const sha256 = digest(real);
  const w = workId ? s.get("works", workId) : null;
  if (w && isCoverAssetRole(role)) assertVersionCover(s, w, role, sha256);
  const matchingAssets = s.repo.assetsBySha256(sha256);
  let asset = kind === "audio" || kind === "image"
    ? matchingAssets.find(previous => previous.kind === kind) ?? matchingAssets[0]
    : matchingAssets[0];
  if (!asset) {
    asset = {
      id: randomUUID(),
      sha256,
      kind,
      ext,
      mime,
      bytes: size,
      metadata,
      createdAt: s.now().toISOString(),
      source: "import",
      label: path.basename(real),
    };
    const dest = assetPath(s, asset);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const space = fs.statfsSync(s.root);
    if (Number(space.bavail) * Number(space.bsize) < size + 50 * 1024 ** 2)
      throw Error("DISK_SPACE");
    const stage = path.join(s.root, "staging", randomUUID());
    fs.mkdirSync(path.dirname(stage), { recursive: true });
    try {
      fs.copyFileSync(real, stage);
      if (digest(stage) !== sha256) throw Error("SOURCE_CHANGED");
      const fd = fs.openSync(stage, "r+");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      if (!fs.existsSync(dest)) fs.renameSync(stage, dest);
      else fs.unlinkSync(stage);
      s.save("assets", asset);
    } finally {
      if (fs.existsSync(stage)) fs.unlinkSync(stage);
    }
  }
  if (w && workId) {
    if (isCoverAssetRole(role) && asset.kind !== "image") throw Error("ASSET_ROLE");
    w.assets = { ...w.assets, [role]: asset.id };
    if (role === 'audio_A') w.lyricsConfirmation = null;
    w.assetHistory = [...new Set([...(w.assetHistory || []), asset.id])];
    s.save("works", w);
    s.repo.audit("asset.import", workId, { assetId: asset.id, role });
    s.refreshRunForWork(workId);
  }
  return asset;
  };
  // Guarded plan-cover imports recheck under the write lock after all image awaits.
  return beforePersist?s.repo.transaction(()=>{beforePersist();return persist();}):persist();
}
function locateAssetFile(s: Studio, id: string) {
  const a = s.get("assets", id);
  const file = assetPath(s, a);
  if (
    !fs.existsSync(file) ||
    fs.lstatSync(file).isSymbolicLink() ||
    fs.statSync(file).size !== a.bytes
  )
    throw Error("ASSET_MISSING_OR_CORRUPT");
  return { file, mime: a.mime, bytes: a.bytes, sha256: a.sha256 };
}

export function locate(s: Studio, id: string) {
  const { file, mime, bytes, sha256 } = locateAssetFile(s, id);
  if (digest(file) !== sha256) throw Error("ASSET_MISSING_OR_CORRUPT");
  return { file, mime, bytes };
}

export async function locateAsync(s: Studio, id: string, signal?: AbortSignal) {
  const expected = locateAssetFile(s, id);
  if (await digestAsync(expected.file, signal) !== expected.sha256) throw Error("ASSET_MISSING_OR_CORRUPT");
  const { file, mime, bytes, sha256 } = locateAssetFile(s, id);
  if (file !== expected.file || sha256 !== expected.sha256) throw Error("ASSET_MISSING_OR_CORRUPT");
  return { file, mime, bytes };
}

/** Cheap identity for a request-local verification. A successful digest is still required. */
export function assetVerificationIdentity(s: Studio, id: string) {
  const asset = s.repo.maybe("assets", id);
  if (!asset) return null;
  let identity: string[] | undefined;
  try {
    const state = fs.lstatSync(assetPath(s, asset), { bigint: true });
    if (state.isFile() && !state.isSymbolicLink())
      identity = [state.dev, state.ino, state.size, state.mtimeNs, state.ctimeNs].map(String);
  } catch { /* Missing assets are still represented in the preparation scope. */ }
  return { asset, identity };
}

export async function exportManagedAsset(s: Studio, assetId: string, sha256: string, destination: string) {
  if (!path.isAbsolute(destination)) throw Error("SHARE_DESTINATION_INVALID");
  const directory = fs.realpathSync.native(path.dirname(destination));
  const target = path.join(directory, path.basename(destination));
  const relative = path.relative(fs.realpathSync.native(s.root), target);
  if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
    throw Error("SHARE_DESTINATION_IN_LIBRARY");

  const { file } = s.locate(assetId);
  const staging = await fs.promises.mkdtemp(path.join(directory, ".rainfall-export-"));
  const temporary = path.join(staging, "asset");
  try {
    await fs.promises.copyFile(file, temporary);
    if (digest(temporary) !== sha256) throw Error("ASSET_MISSING_OR_CORRUPT");
    await fs.promises.rename(temporary, target);
  } finally {
    await fs.promises.rm(temporary, { force: true });
    await fs.promises.rmdir(staging);
  }
  return target;
}

export async function prepareVideo(s: Studio, workId: string, recordingSlot: 'audio_A'|'audio_B' = 'audio_A') {
  const w = s.get("works", workId);
  if (!w.assets[recordingSlot] || !w.assets.cover) throw Error("AUDIO_COVER_REQUIRED");
  if (!fs.existsSync(ffmpeg)) throw Error("FFMPEG_MISSING");
  const audio = locate(s, w.assets[recordingSlot]),
    cover = locate(s, w.assets.cover);
  const key = `${w.assets[recordingSlot]}:${w.assets.cover}:vertical-v1`;
  const found = s.repo.assetByDerivedKey(key) ?? undefined;
  if (found) {
    w.assets.video = found.id;
    s.save("works", w);
    return found;
  }
  const dest = path.join(s.root, "staging", randomUUID() + ".mp4");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    execFileSync(
      ffmpeg,
      [
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        "image2,image2pipe,png_pipe,jpeg_pipe,webp_pipe",
        "-loop",
        "1",
        "-i",
        cover.file,
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        "wav,mp3,flac,ogg,mov,matroska,webm",
        "-i",
        audio.file,
        "-vf",
        "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x211b2b,setsar=1",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-tune",
        "stillimage",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-shortest",
        "-movflags",
        "+faststart",
        dest,
      ],
      { timeout: 150000, maxBuffer: 1024 * 1024, windowsHide: true },
    );
    const a = await importFile(s, dest, "video", workId);
    a.derivedKey = key;
    s.save("assets", a);
    return a;
  } finally {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  }
}
const escape = (v: string) =>
  v.replace(
    /[<>&"']/g,
    (c) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
export async function exportCover(
  s: Studio,
  workId: string,
  dest: string,
  options: any,
) {
  const w = s.get("works", workId);
  if (!w.assets.cover) throw Error("COVER_REQUIRED");
  const a = locate(s, w.assets.cover);
  const artistName: string | undefined = readMiguWorkScope(s.repo, w) ? undefined : s.get("artists", w.artistId).name;
  const size = [1400, 3000].includes(options?.size) ? options.size : 3000;
  const characters = Array.from(w.title);
  const lines =
    characters.length <= 16
      ? [w.title]
      : Array.from({ length: characters.length <= 40 ? 2 : 3 }, (_, i) => {
          const count = characters.length <= 40 ? 2 : 3;
          const per = Math.ceil(characters.length / count);
          return characters.slice(i * per, (i + 1) * per).join("");
        });
  const font = Math.min(
    size * 0.055,
    (size * 0.84) /
      (Math.max(...lines.map((x) => Array.from(x).length)) * 1.05),
  );
  const text = lines
    .map(
      (line, i) =>
        '<text x="' +
        size * 0.08 +
        '" y="' +
        (size * 0.79 + i * font * 1.25) +
        '" font-family="Microsoft YaHei" font-size="' +
        font +
        '" fill="white">' +
        escape(line) +
        "</text>",
    )
    .join("");
  const artistFont = Math.min(size * 0.025, (size * 0.84) / Math.max(1, Array.from(artistName ?? "").length * 1.05));
  const artistText = artistName ? `<text x="${size * 0.08}" y="${size * 0.94}" font-family="Microsoft YaHei" font-size="${artistFont}" fill="#d8c6e4">${escape(artistName)}</text>` : "";
  const svg = `<svg width="${size}" height="${size}"><rect y="${size * 0.7}" width="${size}" height="${size * 0.3}" fill="#15101a" fill-opacity=".65"/>${text}${artistText}</svg>`;
  const bytes = await sharp(path.toNamespacedPath(a.file))
    .resize(size, size, { fit: "cover" })
    .composite(options?.noText ? [] : [{ input: Buffer.from(svg) }])
    .png()
    .toBuffer();
  fs.writeFileSync(dest, bytes);
  const result = await importFile(s, dest, "cover");
  result.parentId = w.assets.cover;
  result.derivedKey = `cover:${w.id}:${w.revision}:${size}:${!!options?.noText}`;
  s.save("assets", result);
  w.assetHistory = [...new Set([...(w.assetHistory || []), result.id])];
  s.save("works", w);
  return {
    path: dest,
    assetId: result.id,
    width: size,
    height: size,
    notice: "本地工作预设，平台规则待核实",
  };
}
