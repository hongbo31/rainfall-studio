import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DownloadArchiveAccountSchema, DownloadArchiveDirectorySchema, DownloadArchiveFolderSchema,
  downloadArchiveFolderParts, FanqieArchiveAudioSchema, type DownloadArchiveFolder, type DownloadArchiveSettings,
  type FanqieArchiveAudio, type FanqieArchiveAudioAttribution,
} from "../shared/download-archive";
import type { PlanCenterPlan, PlanCenterRun } from "../shared/plan-center";
import type { MiguTemplate } from "../shared/migu";
import { defaultFanqieAccountId } from "../shared/platform-accounts";
import { safeWorkFilenameStem } from "../shared/work-analysis";
import { workVersionTitle } from "../shared/work-versions";
import { digest as fileDigest, digestAsync as fileDigestAsync, locateAsync as locateArchiveAssetAsync, probeAsync } from "./assets";
import type { Repository, Row } from "./database";
import { downloadSupportFolders, ensureDownloadSubfolder, fanqieArchiveDirectory, fanqieArchiveParts, isDownloadFolderPart,
  neteaseArchiveDirectory, miguArchiveDirectory, miguArchiveParts, publicationDirectoryPart, safeDownloadLabel as safeName, snapshotDownloadFile, songDownloadCollisionStem, type DownloadFileSnapshot } from "./download-filenames";
import { neteaseTemplateSchema } from "../shared/netease-album";
import { requireMiguTemplate } from "./migu-templates";
import { resolveImageSelection } from "./platform-image";
import { QishuiStudioCheckpointSchema, QishuiStudioCoverSchema, QishuiStudioExportArchiveSchema } from "../shared/qishui";
import { readQishuiStudioRun } from "./qishui-studio";
import { COVER_API_IMAGE_MAX_BYTES } from "../shared/cover-handoff";
import { coverResolutionSchema } from "../shared/cover-handoff";
import sharp from "sharp";
import { publicationCoverFile, verifyPublicationCover } from "./publication-cover";
import { readMiguWorkScope } from "./migu-creation-work";
import { listPlatformConfigurations } from "./platform-config";
import { CenterStore } from "./plan-center/storage";
import type { Studio } from "./studio";

const configurationKey = "download-archive:configuration";
const workKey = (id: string) => "download-archive:work:" + id;
const fanqieArchiveAudioKey = (file: string) => "download-archive:fanqie-audio-v1:" + digest(comparePath(file));
const storedFanqieArchiveAudio = FanqieArchiveAudioSchema.extend({ identity: z.string() });
type Configuration = DownloadArchiveSettings & { rootIdentity: string | null };
type Placement = { subfolder: string; contents: Record<string, string> };
type WorkArchive = {
  folders: DownloadArchiveFolder[];
  fingerprint: string;
  files: string[];
  placements?: Record<string, Placement>;
  legacyFolders?: string[];
};
const initial: Configuration = { revision: 0, root: null, rootIdentity: null, accountId: null };
const archiveRoles = {
  audio_A: "A", audio_B: "B", cover: "封面", cover_B: "封面 B", ...downloadSupportFolders, lyrics: "歌词",
} as const;
type ArchiveRole = keyof typeof archiveRoles;
type ArchiveFile = { ext: string; sha256: string } & ({ assetId: string } | { text: Buffer });
type ArchiveFileOperation =
  | { kind: "digest"; file: string; folder: DownloadArchiveFolder }
  | { kind: "write"; target: string; material: ArchiveFile; folder: DownloadArchiveFolder };
type ArchiveSteps<T> = Generator<ArchiveFileOperation, T, string | undefined>;
export type PlanArchiveCheckpoint = <T>(step: () => T) => Promise<T>;
const activeArchiveWorks = new WeakMap<Studio, Map<string, Promise<void>>>();
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const config = (repo: Repository): Configuration => repo.maybe("settings", configurationKey)?.value ?? initial;
const comparePath = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;

function* archiveTitleForMaterials(directory: string, folder: DownloadArchiveFolder, baseTitle: string,
  materials: { role: ArchiveRole; file: ArchiveFile }[]): ArchiveSteps<string> {
  for (let suffix = 1; suffix < 10_000; suffix++) {
    const title = suffix === 1 ? baseTitle : `${baseTitle} (${suffix})`;
    let conflict = false;
    for (const { role, file } of materials) {
      const support = downloadSupportFolders[role as keyof typeof downloadSupportFolders];
      const target = path.join(support ? path.join(directory, support) : directory, `${title}.${file.ext}`);
      if (fs.existsSync(target) && (yield { kind: "digest", file: target, folder }) !== file.sha256) {
        conflict = true;
        break;
      }
    }
    if (!conflict) return title;
  }
  throw Error("DOWNLOAD_FILENAME_COLLISION_LIMIT");
}

export const downloadAccountPart = (account: string) => safeName(account, "音乐人账号");
export const downloadSingerPart = (musician: string) => safeName(musician, "本地音乐人");

export function downloadFolderName(account: string, musician: string, prompt?: string) {
  return [
    downloadAccountPart(account),
    downloadSingerPart(musician),
    safeName(prompt ?? "", "未关联提示词"),
  ].join("_");
}

export function downloadPromptFromFolder(folder: string, account: string, singer: string) {
  const prefix = downloadAccountPart(account) + "_" + downloadSingerPart(singer) + "_";
  const normalized = folder.normalize("NFC");
  if (!comparePath(normalized).startsWith(comparePath(prefix))) return;
  const prompt = normalized.slice(prefix.length).trim();
  if (prompt && !["未关联提示词", "未关联提示词_B"].includes(prompt)) return prompt;
}

export function workArchivePromptEngine(repo: Repository, workId: string, accountId: string, account: string, singer: string) {
  const archive: WorkArchive | undefined = repo.maybe("settings", workKey(workId))?.value;
  const folders = (archive?.folders ?? []).filter(folder => folder.accountId === accountId);
  const first = folders.find(folder => folder.audioVersion === "A");
  const prompts = new Set(folders.flatMap(folder => {
    if (folder.parents) {
      return folder.parents[0] === fanqieArchiveDirectory && folder.promptEngine &&
        comparePath(folder.name) === comparePath(publicationDirectoryPart(singer)) ? [folder.promptEngine] : [];
    }
    const name = folder.audioVersion === "B" && first && comparePath(folder.name) === comparePath(first.name + "_B")
      ? first.name : folder.name;
    const prompt = downloadPromptFromFolder(name, account, singer);
    return prompt ? [prompt] : [];
  }));
  if (prompts.size === 1) return [...prompts][0];
}

function secondFolderName(first: string, second: string) {
  return comparePath(first) === comparePath(second) ? second + "_B" : second;
}

function checkRoot(input: string, expected?: string) {
  if (!path.isAbsolute(input) || input.startsWith("\\\\")) throw Error("DOWNLOAD_ROOT_INVALID");
  const root = path.resolve(input);
  try {
    const info = fs.lstatSync(root, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || comparePath(fs.realpathSync.native(root)) !== comparePath(root))
      throw Error("DOWNLOAD_ROOT_INVALID");
    const identity = String(info.dev) + ":" + String(info.ino);
    if (expected && identity !== expected) throw Error("DOWNLOAD_ROOT_CHANGED");
    return { root, identity };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("DOWNLOAD_")) throw error;
    throw Error("DOWNLOAD_ROOT_UNAVAILABLE");
  }
}

export function readDownloadArchive(repo: Repository): DownloadArchiveSettings {
  const { revision, root, accountId } = config(repo);
  return { revision, root, accountId };
}

export function resolveDownloadArchiveRoot(repo: Repository) {
  return resolveConfiguredDownloadArchiveRoot(readDownloadArchiveRootConfiguration(repo));
}

const miaoxiangCoverKey = (accountId: string, requestId: string, title: string, variant?: "A" | "B") =>
  `qishui-studio-cover:${accountId}:${requestId}:${variant ?? "both"}:${digest(title).slice(0, 10)}`;
const archivedAudioPath = z.string().min(1).max(32767).optional();

function qishuiCoverFilename(repo: Repository, title: string, folders: string[][], audioPath?: string) {
  const titleStem = safeWorkFilenameStem(title);
  if (!audioPath) return titleStem + ".jpg";
  const root = resolveDownloadArchiveRoot(repo);
  const { dir, name, ext } = path.parse(audioPath);
  if (!root || !path.isAbsolute(audioPath) || dir !== path.resolve(dir) ||
    !folders.some(folder => comparePath(dir) === comparePath(path.join(root, ...folder))) ||
    !Object.hasOwn(qishuiExportAudioFormats, ext.slice(1).toLowerCase()) ||
    (name !== titleStem && !(name.startsWith(titleStem + " ") && /^[a-f0-9]{8}$/u.test(name.slice(titleStem.length + 1)))))
    throw Error("DOWNLOAD_SOURCE_INVALID");
  snapshotDownloadFile(audioPath);
  return name + ".jpg";
}

export function resolveQishuiStudioCoverScope(repo: Repository, raw: unknown) {
  const input = QishuiStudioCoverSchema.parse(raw);
  if (!resolveDownloadArchiveRoot(repo)) throw Error("DOWNLOAD_ROOT_REQUIRED");
  const run = readQishuiStudioRun(repo, input.accountId, input.requestId);
  const checkpoint = repo.maybe("settings", `qishui-studio-run:${input.accountId}:${input.requestId}`)?.value as { phase?: string; title?: string } | undefined;
  const exporting = run?.state === "unknown" && checkpoint?.phase === "exporting";
  if (!run || !(["candidate_ready", "completed"].includes(run.state) || exporting) || !(input.title ?? run.title ?? checkpoint?.title))
    throw Error("QISHUI_STUDIO_RUN_CHANGED");
  resolveImageSelection(repo, input.image);
  const account = publicationAccount(repo, input.target.accountId, input.target.platform);
  let resolution: number;
  if (input.target.platform === "migu") {
    const template = requireMiguTemplate(repo, account.id, input.target.templateId);
    resolution = template.coverResolution;
  } else {
    const artist = repo.maybe("accountLocalArtists", input.target.artistId);
    if (!artist || artist.accountId !== account.id) throw Error("IMAGE_ARTIST_PLATFORM_MISMATCH");
    resolution = coverResolutionSchema.parse(artist.defaults?.coverResolution);
  }
  return { title: input.title ?? run.title!, resolution };
}

export async function saveQishuiStudioCover(repo: Repository, raw: unknown) {
  const { base64, audioPath, ...input } = QishuiStudioCoverSchema.extend({
    base64: z.string().min(1).max(40_000_000), audioPath: archivedAudioPath,
  }).parse(raw);
  const scope = resolveQishuiStudioCoverScope(repo, input);
  const key = miaoxiangCoverKey(input.accountId, input.requestId, scope.title, input.variant);
  const previous = repo.maybe("settings", key)?.value as { title?: string; paths?: string[] } | undefined;
  if (previous?.title === scope.title && previous.paths?.length) return previous.paths;
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.length > COVER_API_IMAGE_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8)
    throw Error("IMAGE_RESPONSE_INVALID");
  let folders: string[][];
  if (input.target.platform === "migu") {
    const account = publicationAccount(repo, input.target.accountId, "migu");
    const template = requireMiguTemplate(repo, account.id, input.target.templateId);
    const { parents, names } = miguRecordingFolders(account.name, template);
    folders = input.variant ? [[...parents, names[input.variant]]] : [[...parents, names.A], [...parents, names.B]];
  } else {
    const artist = repo.maybe("accountLocalArtists", input.target.artistId);
    const account = publicationAccount(repo, input.target.accountId, "fanqie");
    if (!artist || artist.accountId !== account.id) throw Error("IMAGE_ARTIST_PLATFORM_MISMATCH");
    folders = fanqieRecordingFolders(repo, config(repo), account.id, primarySinger(artist),
      artist.secondSinger?.name?.trim() || undefined, undefined, artist.id)
      .filter(folder => !input.variant || folder.audioVersion === input.variant)
      .map(folder => downloadArchiveFolderParts(folder));
  }
  const filename = qishuiCoverFilename(repo, scope.title, folders, audioPath);
  const paths: string[] = [];
  for (const folder of folders) {
    const saved = await saveConfiguredDownload(repo, filename, file => {
      fs.writeFileSync(file, bytes, { flag: "wx" });
      return { path: file };
    }, folder, audioPath ? "exact" : undefined);
    paths.push(saved.path);
  }
  repo.save("settings", { id: key, value: { title: scope.title, paths, at: new Date().toISOString() } });
  return paths;
}

/** Archive the configured static cover after a Miaoxiang audio export. */
export async function saveQishuiStudioStaticCover(studio: Studio, raw: unknown) {
  const input = QishuiStudioCoverSchema.omit({ image: true, prompt: true })
    .extend({ prepareOnly: z.literal(true).optional(), audioPath: archivedAudioPath }).parse(raw);
  const repo = studio.repo;
  const account = publicationAccount(repo, input.target.accountId, input.target.platform);
  const template = input.target.platform === "migu"
    ? requireMiguTemplate(repo, account.id, input.target.templateId) : undefined;
  const artist = input.target.platform === "fanqie"
    ? repo.maybe("accountLocalArtists", input.target.artistId) : undefined;
  if (input.target.platform === "fanqie" && (!artist || artist.accountId !== account.id))
    throw Error("IMAGE_ARTIST_PLATFORM_MISMATCH");
  if ((template?.generateCover ?? artist?.defaults?.generateCover ?? true) !== false) return input.prepareOnly ? null : [];
  const resolution = coverResolutionSchema.parse(template?.coverResolution ?? artist?.defaults?.coverResolution);
  const assetId: string | null | undefined = template?.coverAssetId ?? artist?.defaults?.coverAssetId;
  if (!assetId) throw Error("PUBLICATION_COVER_REQUIRED");
  const run = readQishuiStudioRun(repo, input.accountId, input.requestId);
  const checkpoint = repo.maybe("settings", `qishui-studio-run:${input.accountId}:${input.requestId}`)?.value as
    { phase?: string; title?: string } | undefined;
  const exporting = run?.state === "unknown" && checkpoint?.phase === "exporting";
  const title = input.title ?? run?.title ?? checkpoint?.title;
  if (!run || !(run.state === "candidate_ready" || run.state === "completed" || exporting) || !title)
    throw Error("QISHUI_STUDIO_RUN_CHANGED");
  if (!resolveDownloadArchiveRoot(repo)) throw Error("DOWNLOAD_ROOT_REQUIRED");
  const key = miaoxiangCoverKey(input.accountId, input.requestId, title, input.variant) + `:static:${assetId}`;
  const previous = repo.maybe("settings", key)?.value as { title?: string; paths?: string[]; sha256?: string } | undefined;
  if (!input.prepareOnly && previous?.title === title && previous.paths?.length && previous.sha256 &&
    previous.paths.every(file => fs.existsSync(file) && fileDigest(file) === previous.sha256))
    return previous.paths;
  const source = await publicationCoverFile(studio, assetId, resolution);
  const jpg = await sharp(source, { limitInputPixels: resolution * resolution }).jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  const bytes = jpg.length <= COVER_API_IMAGE_MAX_BYTES ? jpg
    : await sharp(source, { limitInputPixels: resolution * resolution }).jpeg({ quality: 65, mozjpeg: true }).toBuffer();
  if (bytes.length > COVER_API_IMAGE_MAX_BYTES) throw Error("PUBLICATION_COVER_SIZE");
  if (input.prepareOnly) return { base64: bytes.toString("base64") };
  let folders: string[][];
  if (template) {
    const { parents, names } = miguRecordingFolders(account.name, template);
    folders = input.variant ? [[...parents, names[input.variant]]] : [[...parents, names.A], [...parents, names.B]];
  } else {
    folders = fanqieRecordingFolders(repo, config(repo), account.id, primarySinger(artist!),
      artist!.secondSinger?.name?.trim() || undefined, undefined, artist!.id)
      .filter(folder => !input.variant || folder.audioVersion === input.variant)
      .map(folder => downloadArchiveFolderParts(folder));
  }
  const filename = qishuiCoverFilename(repo, title, folders, input.audioPath);
  const paths: string[] = [];
  for (const folder of folders) {
    const saved = await saveConfiguredDownload(repo, filename, file => {
      fs.writeFileSync(file, bytes, { flag: "wx" });
      return { path: file };
    }, folder, input.audioPath ? "exact" : undefined);
    paths.push(saved.path);
  }
  repo.save("settings", { id: key, value: { title, paths, sha256: digest(bytes), at: new Date().toISOString() } });
  return paths;
}

function qishuiExportSource(sourceFile: string, stagedPath?: string) {
  try {
    if (!path.isAbsolute(sourceFile)) throw Error("DOWNLOAD_SOURCE_INVALID");
    const info = fs.lstatSync(sourceFile);
    const source = fs.realpathSync.native(sourceFile);
    const relative = stagedPath ? "" : path.relative(fs.realpathSync.native(os.tmpdir()), source);
    const inScope = stagedPath ? comparePath(path.resolve(sourceFile)) === comparePath(stagedPath) &&
      comparePath(source) === comparePath(stagedPath) : !!relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
    const extension = path.extname(source).slice(1).toLowerCase();
    if (!inScope || !info.isFile() || info.isSymbolicLink() ||
      info.size <= 0 || info.size > 250 * 1024 * 1024 || !Object.hasOwn(qishuiExportAudioFormats, extension))
      throw Error("DOWNLOAD_SOURCE_INVALID");
    return { source, extension: extension as keyof typeof qishuiExportAudioFormats, info };
  } catch { throw Error("DOWNLOAD_SOURCE_INVALID"); }
}

const qishuiExportAudioFormats = { mp3: "mp3", wav: "wav", m4a: "m4a", flac: "flac", aac: "aac", ogg: "ogg" } as const;

async function validateQishuiStudioExportAudio(source: string, extension: keyof typeof qishuiExportAudioFormats) {
  try {
    const metadata: { format?: { duration?: string; format_name?: string };
      streams?: Array<{ codec_type?: string; disposition?: { attached_pic?: number } }> } = await probeAsync(source);
    const duration = Number(metadata.format?.duration);
    const format: string[] = (metadata.format?.format_name ?? "").split(",");
    if (!Number.isFinite(duration) || duration <= 0 || !format.includes(qishuiExportAudioFormats[extension]) ||
      !Array.isArray(metadata.streams) || !metadata.streams.some(stream => stream.codec_type === "audio") ||
      metadata.streams.some(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic))
      throw Error("QISHUI_ARCHIVE_AUDIO_INVALID");
  } catch (error) {
    if (error instanceof Error && error.message === "FFPROBE_MISSING") throw error;
    throw Error("QISHUI_ARCHIVE_AUDIO_INVALID");
  }
}

async function saveQishuiExportPackage(repo: Repository, source: string, extension: string, title: string,
  lyrics: string, cover: Buffer, folders: string[], expectedAudioHash?: string) {
  const audioHash = await fileDigestAsync(source);
  if (expectedAudioHash && audioHash !== expectedAudioHash) throw Error("QISHUI_AI_EXPORT_STAGING_INVALID");
  const outputRoot = resolveDownloadArchiveRoot(repo);
  if (!outputRoot) throw Error("DOWNLOAD_ROOT_REQUIRED");
  const output = folders.reduce(ensureDownloadSubfolder, outputRoot);
  const baseName = safeWorkFilenameStem(title);
  const materials = [
    { extension: "jpg", sha256: digest(cover), write: (file: string) => fs.writeFileSync(file, cover, { flag: "wx" }) },
    { extension: "txt", sha256: digest(lyrics), write: (file: string) => fs.writeFileSync(file, lyrics, { flag: "wx" }) },
    { extension, sha256: audioHash, write: (file: string) => fs.copyFileSync(source, file, fs.constants.COPYFILE_EXCL) },
  ];
  const alternatives = [...Object.keys(qishuiExportAudioFormats).filter(ext => ext !== extension), "jpeg", "png", "webp"];
  const existing = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });
  const matches = (file: string, sha256: string) => {
    const info = existing(file);
    return info?.isFile() && !info.isSymbolicLink() && fileDigest(file) === sha256;
  };
  // Directory publishing resolves each attachment using the audio filename stem.
  for (let suffix = 1; suffix < 10_000; suffix++) {
    const name = suffix === 1 ? baseName : `${baseName} (${suffix})`;
    if (alternatives.some(ext => existing(path.join(output, `${name}.${ext}`)))) continue;
    const items = materials.map(material => ({ ...material, file: path.join(output, `${name}.${material.extension}`) }));
    if (items.some(item => existing(item.file) && !matches(item.file, item.sha256))) continue;
    const created: Array<{ file: string; dev: bigint; ino: bigint }> = [];
    try {
      for (const item of items) {
        if (!matches(item.file, item.sha256)) {
          item.write(item.file);
          const { dev, ino } = fs.lstatSync(item.file, { bigint: true });
          created.push({ file: item.file, dev, ino });
        }
        if (!matches(item.file, item.sha256)) throw Error("DOWNLOAD_FILE_CONFLICT");
      }
      const [coverFile, lyricFile, audioFile] = items;
      return { audioPath: audioFile.file, lyricPath: lyricFile.file, coverPath: coverFile.file };
    } catch (error) {
      for (const { file, dev, ino } of created.reverse()) {
        try {
          const current = fs.lstatSync(file, { bigint: true });
          if (current.isFile() && !current.isSymbolicLink() && current.dev === dev && current.ino === ino) fs.rmSync(file);
        } catch { /* Keep the original archive error. */ }
      }
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw Error(error instanceof Error && error.message === "DOWNLOAD_FILE_CONFLICT" ? error.message : "DOWNLOAD_WRITE_FAILED");
    }
  }
  throw Error("DOWNLOAD_FILENAME_COLLISION_LIMIT");
}

export async function archiveQishuiStudioExport(repo: Repository, raw: unknown, dataRoot?: string) {
  const input = QishuiStudioExportArchiveSchema.parse(raw);
  const targetAccount = publicationAccount(repo, input.target.accountId, input.target.platform);
  let folders: string[];
  let coverResolution: unknown;
  if (input.target.platform === "netease") {
    if (!input.requestId || input.strictRequestId || input.coverBase64) throw Error("QISHUI_STUDIO_RUN_CHANGED");
    const { parents, names } = neteaseRecordingFolders(repo, targetAccount.id, input.target.artistId);
    folders = [...parents, names[input.variant]];
  } else if (input.target.platform === "migu") {
    const template = requireMiguTemplate(repo, targetAccount.id, input.target.templateId);
    coverResolution = template.coverResolution;
    const { parents, names } = miguRecordingFolders(targetAccount.name, template);
    folders = [...parents, names[input.variant]];
  } else {
    const artist = repo.maybe("accountLocalArtists", input.target.artistId);
    if (!artist || artist.accountId !== targetAccount.id) throw Error("IMAGE_ARTIST_PLATFORM_MISMATCH");
    coverResolution = artist.defaults?.coverResolution;
    const recordings = fanqieRecordingFolders(repo, config(repo), targetAccount.id, primarySinger(artist),
      artist.secondSinger?.name?.trim() || undefined, undefined, artist.id);
    const folder = recordings.find(entry => entry.audioVersion === input.variant);
    if (!folder) throw Error("DOWNLOAD_ARTIST_REQUIRED");
    folders = downloadArchiveFolderParts(folder);
  }
  if (input.strictRequestId) {
    const checkpoint = QishuiStudioCheckpointSchema.safeParse(repo.maybe("settings",
      `qishui-studio-run:${input.accountId}:${input.strictRequestId}`)?.value);
    if (!checkpoint.success || checkpoint.data.phase !== "exporting" || checkpoint.data.accountId !== input.accountId ||
      checkpoint.data.requestId !== input.strictRequestId || input.variant === "A" && checkpoint.data.title !== input.title)
      throw Error("QISHUI_STUDIO_RUN_CHANGED");
    const target = checkpoint.data.publication;
    if (target.platform !== input.target.platform || target.accountId !== input.target.accountId ||
      target.platform === "migu" && input.target.platform === "migu" && target.templateId !== input.target.templateId ||
      target.platform === "fanqie" && input.target.platform === "fanqie" && target.artistId !== input.target.artistId)
      throw Error("QISHUI_STUDIO_RUN_CHANGED");
    if (!input.lyrics?.trim()) throw Error("QISHUI_ARCHIVE_LYRICS_REQUIRED");
    const entry = checkpoint.data.aiExport?.[input.variant === "A" ? 0 : 1];
    let stagedPath: string | undefined;
    if (entry) {
      if (!dataRoot || entry.state !== "archiving" || !entry.artifact || entry.title !== input.title ||
        entry.artifact.lyrics !== input.lyrics.trim()) throw Error("QISHUI_STUDIO_RUN_CHANGED");
      stagedPath = path.resolve(dataRoot, "staging", "qishui-exports", input.accountId, input.strictRequestId,
        `${entry.artifact.token}.${entry.artifact.extension}`);
    }
    const { source, extension } = qishuiExportSource(input.sourceFile, stagedPath);
    if (!input.coverBase64) throw Error("QISHUI_ARCHIVE_COVER_REQUIRED");
    const cover = Buffer.from(input.coverBase64, "base64");
    if (!cover.length || cover.length > COVER_API_IMAGE_MAX_BYTES || cover.toString("base64") !== input.coverBase64)
      throw Error("PUBLICATION_COVER_INVALID");
    const metadata = await verifyPublicationCover(cover, coverResolutionSchema.parse(coverResolution));
    if (metadata.format !== "jpeg") throw Error("PUBLICATION_COVER_FORMAT");
    await validateQishuiStudioExportAudio(source, extension);
    return saveQishuiExportPackage(repo, source, extension, input.title, input.lyrics, cover, folders, entry?.artifact?.sha256);
  }
  const { source, extension, info } = qishuiExportSource(input.sourceFile);
  if (input.target.platform === "netease") {
    await validateQishuiStudioExportAudio(source, extension);
    if (targetAccount.id !== input.target.accountId || !input.requestId) throw Error("QISHUI_STUDIO_RUN_CHANGED");
  }
  const filename = safeWorkFilenameStem(input.title) + "." + extension;
  const audio = await saveConfiguredDownload(repo, filename, destination => {
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    return { bytes: info.size };
  }, folders, input.target.platform === "netease" ? "exact" : undefined);
  let lyricPath: string | undefined;
  if (input.lyrics?.trim()) {
    const lyricName = safeWorkFilenameStem(input.title) + ".txt";
    const lyric = await saveConfiguredDownload(repo, lyricName, destination => {
      fs.writeFileSync(destination, input.lyrics!, { flag: "wx" });
      return { bytes: Buffer.byteLength(input.lyrics!) };
    }, folders, input.target.platform === "netease" ? "exact" : undefined);
    lyricPath = lyric.path;
  }
  if (input.target.platform === "netease") {
    const paths = lyricPath ? [audio.path, lyricPath] : [audio.path];
    const files = paths.map(file => ({file, sha256:fileDigest(file)}));
    repo.save("settings", { id: neteaseExportKey(input.accountId, input.requestId!, input.variant),
      value:{ target:input.target, files } });
  }
  return { audioPath: audio.path, lyricPath };
}

export function readDownloadArchiveRootConfiguration(repo: Repository) {
  const { root, rootIdentity, revision } = config(repo);
  return { root, rootIdentity, revision };
}

export function resolveConfiguredDownloadArchiveRoot(settings: Pick<Configuration, "root" | "rootIdentity">) {
  if (!settings.root) return null;
  const folder = configuredRoot(settings);
  return checkRoot(folder.root, folder.rootIdentity).root;
}

export async function saveConfiguredDownload<T extends object>(repo: Repository, filename: string, prepare: (file: string) => T | Promise<T>,
  folderName?: string | readonly string[], collision?: "exact") {
  const requireRoot = () => {
    const root = resolveDownloadArchiveRoot(repo);
    if (!root) throw Error("DOWNLOAD_ROOT_REQUIRED");
    return root;
  };
  const root = requireRoot();
  let staging: string;
  try { staging = fs.mkdtempSync(path.join(root, ".rainfall-download-")); }
  catch { throw Error("DOWNLOAD_WRITE_FAILED"); }
  const temporary = path.join(staging, filename);
  const { name, ext } = path.parse(filename);
  try {
    const result = await prepare(temporary);
    const destinationRoot = requireRoot();
    const parts = typeof folderName === "string" ? [folderName].filter(Boolean) : folderName ?? [];
    const outputRoot = parts.reduce(ensureDownloadSubfolder, destinationRoot);
    let target = path.join(outputRoot, filename);
    try { fs.copyFileSync(temporary, target, fs.constants.COPYFILE_EXCL); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw Error("DOWNLOAD_WRITE_FAILED");
      if (collision === "exact" && !fs.lstatSync(target, { throwIfNoEntry: false })?.isFile())
        throw Error("DOWNLOAD_FILE_CONFLICT");
      const hash = fileDigest(temporary);
      if (hash === fileDigest(target)) return { ...result, path: target };
      if (collision === "exact") throw Error("DOWNLOAD_FILE_CONFLICT");
      target = path.join(outputRoot, `${name} ${hash.slice(0, 8)}${ext}`);
      try { fs.copyFileSync(temporary, target, fs.constants.COPYFILE_EXCL); }
      catch (suffixError) {
        if ((suffixError as NodeJS.ErrnoException).code !== "EEXIST" || fileDigest(target) !== hash)
          throw Error("DOWNLOAD_FILE_CONFLICT");
      }
    }
    return { ...result, path: target };
  } finally {
    fs.rmSync(temporary, { force: true });
    if (fs.existsSync(staging)) fs.rmdirSync(staging);
  }
}

export function setDownloadDirectory(repo: Repository, raw: unknown) {
  const input = DownloadArchiveDirectorySchema.parse(raw);
  const folder = input.root ? checkRoot(input.root) : null;
  return repo.transaction(() => {
    const old = config(repo);
    if (old.revision !== input.expectedRevision) throw Error("REVISION_CONFLICT");
    repo.save("settings", { id: configurationKey, value: {
      ...old, revision: old.revision + 1, root: folder?.root ?? null, rootIdentity: folder?.identity ?? null,
    } });
    return readDownloadArchive(repo);
  });
}

export function setDownloadAccount(repo: Repository, raw: unknown) {
  const input = DownloadArchiveAccountSchema.parse(raw);
  return repo.transaction(() => {
    const old = config(repo);
    if (old.revision !== input.expectedRevision) throw Error("REVISION_CONFLICT");
    if (input.accountId && !repo.maybe("accounts", input.accountId)) throw Error("DOWNLOAD_ACCOUNT_REQUIRED");
    repo.save("settings", { id: configurationKey, value: {
      ...old, revision: old.revision + 1, accountId: input.accountId,
    } });
    return readDownloadArchive(repo);
  });
}

function accountFallback(repo: Repository, settings: Configuration) {
  if (settings.accountId && repo.maybe("accounts", settings.accountId)) return settings.accountId;
  const candidates = [...new Set(listPlatformConfigurations(repo).flatMap(platform =>
    platform.accountId && repo.maybe("accounts", platform.accountId) ? [platform.accountId] : [],
  ))];
  return candidates.length === 1 ? candidates[0] : undefined;
}

const primarySinger = (artist: Row) => (artist.profile?.singer?.trim() || artist.name || "").normalize("NFC").trim();

function puleArchiveArtist(repo: Repository, accountId: string, selectedArtist: Row) {
  if (selectedArtist.accountId === accountId) return selectedArtist;
  const singer = primarySinger(selectedArtist);
  if (!singer) return selectedArtist;
  // The archive account can have its own B singer and prompt engine for the same performer.
  const matches = repo.accountLocalArtistsByAccount(accountId).filter(artist => primarySinger(artist) === singer);
  if (matches.length < 2) return matches[0] ?? selectedArtist;
  const sameEngine = selectedArtist.promptTemplateId
    ? matches.filter(artist => artist.promptTemplateId === selectedArtist.promptTemplateId) : [];
  const candidates = sameEngine.length ? sameEngine : matches;
  if (candidates.length === 1) return candidates[0];
  const sameName = candidates.filter(artist => artist.name === selectedArtist.name);
  return sameName.length === 1 ? sameName[0] : selectedArtist;
}

function recordingArchiveFolders(repo: Repository, accountName: string, artist: Row) {
  const template = artist.promptTemplateId ? repo.maybe("promptTemplates", artist.promptTemplateId) : undefined;
  const firstSinger = primarySinger(artist);
  const secondSinger = artist.secondSinger?.name?.trim() || firstSinger;
  return {
    A: downloadFolderName(accountName, firstSinger, template?.name),
    B: secondFolderName(downloadFolderName(accountName, firstSinger, template?.name), downloadFolderName(accountName, secondSinger, template?.name)),
  };
}

export const neteaseExportKey = (accountId:string, requestId:string, variant:"A"|"B") =>
  "netease-plan-exports:" + accountId + ":" + requestId + ":" + variant;

function publicationAccount(repo: Repository, accountId: string, provider: "fanqie" | "migu" | "netease") {
  const account = repo.maybe("accounts", accountId);
  if (account?.provider !== provider || !account.name?.trim()) throw Error("DOWNLOAD_ACCOUNT_REQUIRED");
  const label = comparePath(publicationDirectoryPart(account.name));
  if (repo.all("accounts").some(other => other.id !== accountId && other.provider === provider &&
      other.name?.trim() && comparePath(publicationDirectoryPart(other.name)) === label))
    throw Error(provider === "migu" ? "MIGU_ACCOUNT_FOLDER_AMBIGUOUS" : "DOWNLOAD_ACCOUNT_AMBIGUOUS");
  return account;
}

function fanqieRecordingNames(first: string, second = first) {
  const names = { A: publicationDirectoryPart(first), B: publicationDirectoryPart(second) };
  if (comparePath(names.A) === comparePath(names.B) && first.normalize("NFC").trim() !== second.normalize("NFC").trim())
    throw Error("DOWNLOAD_FOLDER_INVALID");
  return names;
}

function versionFolders(base: Omit<DownloadArchiveFolder, "name" | "audioVersion">, names: { A: string; B: string }): DownloadArchiveFolder[] {
  return [
    { ...base, name: names.A, audioVersion: "A" },
    { ...base, name: names.B, audioVersion: "B" },
  ];
}

function neteaseRecordingFolders(repo: Repository, accountId: string, artistId: string) {
  const account = publicationAccount(repo, accountId, "netease");
  const artist = repo.maybe("accountLocalArtists", artistId);
  const parsed = neteaseTemplateSchema.safeParse(artist?.defaults?.neteaseAlbum);
  if (!parsed.success || artist?.accountId !== accountId) throw Error("NETEASE_ALBUM_TEMPLATE_REQUIRED");
  const { name, aName, bName } = parsed.data;
  const parents = [neteaseArchiveDirectory, publicationDirectoryPart(account.name), publicationDirectoryPart(name)];
  const names = { A:publicationDirectoryPart(aName), B:publicationDirectoryPart(bName) };
  if (comparePath(names.A) === comparePath(names.B)) throw Error("DOWNLOAD_FOLDER_INVALID");
  return { parents, names };
}

function miguRecordingFolders(accountName: string, template: Pick<MiguTemplate, "name" | "aName" | "bName">) {
  return { parents: miguArchiveParts(accountName, template.name),
    names: { A: publicationDirectoryPart(template.aName), B: publicationDirectoryPart(template.bName) } };
}

function frozenMiguFolders(settings: Configuration, plan: PlanCenterPlan) {
  const snapshot = plan.workflowSnapshot;
  const template = snapshot?.miguCreation;
  if (!template) return;
  const { parents, names } = miguRecordingFolders(snapshot.accountName, { ...template, name: template.templateName });
  return versionFolders({ accountId: template.accountId, ...configuredRoot(settings), parents }, names);
}

function fanqieRecordingFolders(repo: Repository, settings: Configuration, accountId: string,
  first: string, second?: string, promptEngine?: string, artistId?: string) {
  const account = publicationAccount(repo, accountId, "fanqie");
  return versionFolders({
    accountId, ...configuredRoot(settings), parents: fanqieArchiveParts(account.name),
    ...(promptEngine ? { promptEngine } : {}), ...(artistId ? { artistId } : {}),
  }, fanqieRecordingNames(first, second));
}

function recordingFolders(repo: Repository, settings: Configuration, accountId: string, artist: Row): DownloadArchiveFolder[] {
  const account = repo.maybe("accounts", accountId);
  if (!account?.name?.trim()) throw Error("DOWNLOAD_ACCOUNT_REQUIRED");
  if (account.provider === "fanqie") {
    const prompt = artist.promptTemplateId ? repo.maybe("promptTemplates", artist.promptTemplateId)?.name : undefined;
    return fanqieRecordingFolders(repo, settings, accountId, primarySinger(artist), artist.secondSinger?.name?.trim() || undefined,
      prompt, artist.accountId === accountId ? artist.id : undefined);
  }
  return versionFolders({ accountId, ...configuredRoot(settings) }, recordingArchiveFolders(repo, account.name, artist));
}

export function resolveWorkDownloadFolder(repo: Repository, workId: string, version: "A" | "B" = "A") {
  const settings = config(repo);
  if (!settings.root) return undefined;
  const work = repo.maybe("works", workId);
  if (!work) return undefined;
  const migu = readMiguWorkScope(repo, work);
  const archive: WorkArchive | undefined = repo.maybe("settings", workKey(workId))?.value;
  const saved = archive?.folders.findLast(folder => folder.audioVersion === version || !folder.audioVersion);
  if (saved) return downloadArchiveFolderParts(saved);
  if (migu) {
    const folder = migu.run.downloadFolders?.find(entry => entry.audioVersion === version) ??
      frozenMiguFolders(settings, migu.run.snapshot)?.find(entry => entry.audioVersion === version);
    return folder && downloadArchiveFolderParts(folder);
  }
  const artist = repo.maybe("accountLocalArtists", work.artistId) ?? repo.maybe("artists", work.artistId);
  if (!artist) return undefined;
  const accountId = artist.accountId && repo.maybe("accounts", artist.accountId)
    ? artist.accountId : accountFallback(repo, settings);
  if (!accountId) return undefined;
  const folder = recordingFolders(repo, settings, accountId, artist).find(folder => folder.audioVersion === version);
  return folder && downloadArchiveFolderParts(folder);
}

export function resolveNamedDownloadFolder(repo: Repository, musicianName: string | null, templateName: string | null) {
  if (!musicianName?.trim()) return undefined;
  const settings = config(repo);
  if (!settings.root) return undefined;
  const accountId = accountFallback(repo, settings);
  if (!accountId) return undefined;
  const matches = repo.accountLocalArtistsByAccount(accountId).filter(artist => {
    const singer = primarySinger(artist);
    const template = artist.promptTemplateId ? repo.maybe("promptTemplates", artist.promptTemplateId) : undefined;
    return singer === musicianName.trim().normalize("NFC") && (template?.name ?? null) === templateName;
  });
  if (matches.length !== 1) return undefined;
  const [folder] = recordingFolders(repo, settings, accountId, matches[0]);
  return folder && downloadArchiveFolderParts(folder);
}

function rememberFanqieArchiveAudio(repo: Repository, value: FanqieArchiveAudio) {
  if (!value.promptEngine && !value.artistId) return;
  const audio = snapshotDownloadFile(value.audioFile);
  const id = fanqieArchiveAudioKey(audio.file);
  const prior = storedFanqieArchiveAudio.safeParse(repo.maybe("settings", id)?.value).data;
  if (prior?.identity === audio.identity && prior.accountId === value.accountId) {
    if (prior.promptEngine || !value.promptEngine) return;
    value = { ...prior, promptEngine: value.promptEngine };
  }
  repo.save("settings", { id, value: { ...value, identity: audio.identity } });
}

export function readFanqieArchiveAudio(repo: Pick<Repository, "settingsByIds">, files: string[]) {
  return new Map(repo.settingsByIds(files.map(fanqieArchiveAudioKey)).flatMap(row => {
    const proof = storedFanqieArchiveAudio.safeParse(row.value).data;
    return proof ? [[comparePath(proof.audioFile), proof] as const] : [];
  }));
}

export function fanqieArchiveAudioAttribution(evidence: ReturnType<typeof readFanqieArchiveAudio>, audio: DownloadFileSnapshot, accountId: string) {
  const proof = evidence.get(comparePath(audio.file));
  return proof?.accountId === accountId && proof.identity === audio.identity ? proof : undefined;
}

export function recordFanqieArchiveAudio(studio: Pick<Studio, "mode" | "repo">, raw: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const evidence = FanqieArchiveAudioSchema.parse(raw);
  const { audioFile, accountId } = evidence;
  const root = resolveDownloadArchiveRoot(studio.repo);
  if (!root) throw Error("DOWNLOAD_ROOT_REQUIRED");
  const account = publicationAccount(studio.repo, accountId, "fanqie");
  const recording = path.parse(audioFile);
  const [platform, accountPart, singerPart, collisionPart, ...extra] = path.relative(root, recording.dir).split(path.sep);
  if (!path.isAbsolute(audioFile) || comparePath(audioFile) !== comparePath(path.resolve(audioFile)) ||
      comparePath(platform) !== comparePath(fanqieArchiveDirectory) ||
      comparePath(accountPart ?? "") !== comparePath(publicationDirectoryPart(account.name)) ||
      !singerPart || !isDownloadFolderPart(singerPart) || extra.length ||
      (collisionPart && songDownloadCollisionStem(collisionPart) !== recording.name) || recording.ext.toLowerCase() !== ".wav")
    throw Error("DOWNLOAD_FOLDER_INVALID");
  rememberFanqieArchiveAudio(studio.repo, evidence);
}

export function findRecordingArchiveArtist(repo: Repository, folders: { A: string; B: string }) {
  const matches = repo.all("accountLocalArtists").filter(artist => {
    const account = typeof artist.accountId === "string" ? repo.maybe("accounts", artist.accountId) : undefined;
    if (!account?.name?.trim()) return false;
    const names = recordingArchiveFolders(repo, account.name, artist);
    return comparePath(names.A) === comparePath(folders.A) && comparePath(names.B) === comparePath(folders.B);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolvePuleDownloadArchive(repo: Repository, puleAccount: Row, selectedArtist: Row, publishingAccount?: Row,
  miguTemplate?: MiguTemplate) {
  let account = publishingAccount;
  let artist = selectedArtist;
  if (!account) {
    const accountId = accountFallback(repo, config(repo))
      ?? listPlatformConfigurations(repo).find(platform => platform.target === "fanqie")?.accountId;
    account = (accountId ? repo.maybe("accounts", accountId) : undefined) ?? puleAccount;
    artist = puleArchiveArtist(repo, account.id, selectedArtist);
  }
  const accountName = account.name?.trim() || puleAccount.name;
  const archive = {
    archiveRoot: resolveDownloadArchiveRoot(repo),
    archiveFolderNames: recordingArchiveFolders(repo, accountName, artist),
  };
  if (miguTemplate) {
    if (miguTemplate.accountId !== account.id) throw Error("MIGU_TEMPLATE_REQUIRED");
    const { parents, names } = miguRecordingFolders(publicationAccount(repo, account.id, "migu").name, miguTemplate);
    return { ...archive, archiveFolderParts: { A: [...parents, names.A], B: [...parents, names.B] } };
  }
  if (account.provider !== "fanqie") return archive;
  const parents = fanqieArchiveParts(publicationAccount(repo, account.id, "fanqie").name);
  const names = fanqieRecordingNames(primarySinger(artist), artist.secondSinger?.name?.trim() || undefined);
  const prompt = artist.promptTemplateId ? repo.maybe("promptTemplates", artist.promptTemplateId)?.name : undefined;
  const archiveAttribution: FanqieArchiveAudioAttribution = { accountId: account.id,
    ...(artist.accountId === account.id ? { artistId: artist.id } : {}), ...(prompt ? { promptEngine: prompt } : {}),
  };
  return { ...archive, archiveAttribution, archiveFolderParts: {
    A: [...parents, names.A], B: [...parents, names.B],
  } };
}

function configuredRoot(settings: Pick<Configuration, "root" | "rootIdentity">) {
  if (!settings.root || !settings.rootIdentity) throw Error("DOWNLOAD_ROOT_UNAVAILABLE");
  return { root: settings.root, rootIdentity: settings.rootIdentity };
}

function workflowFolders(settings: Configuration, accountId: string, snapshot: PlanCenterPlan["workflowSnapshot"]): DownloadArchiveFolder[] {
  if (!snapshot?.artist) throw Error("DOWNLOAD_ARTIST_REQUIRED");
  const { accountName, artist, secondSinger, template } = snapshot;
  const primaryName = downloadFolderName(accountName, artist.singer, template?.name);
  const primary = { accountId, ...configuredRoot(settings), name: primaryName };
  if (!secondSinger) return [primary];
  const secondaryName = secondFolderName(primaryName, downloadFolderName(accountName, secondSinger.name, template?.name));
  return [
    { ...primary, audioVersion: "A" },
    { ...primary, audioVersion: "B", name: secondFolderName(primary.name, secondaryName) },
  ];
}

function ensureFolderRoot(raw: DownloadArchiveFolder) {
  const folder = DownloadArchiveFolderSchema.parse(raw);
  const { root } = checkRoot(folder.root, folder.rootIdentity);
  if (!downloadArchiveFolderParts(folder).every(isDownloadFolderPart))
    throw Error("DOWNLOAD_FOLDER_INVALID");
  try {
    const info = fs.lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink() || comparePath(fs.realpathSync.native(root)) !== comparePath(root))
      throw Error("DOWNLOAD_FOLDER_INVALID");
    fs.accessSync(root, fs.constants.W_OK);
    return root;
  } catch (error) {
    if (error instanceof Error && error.message === "DOWNLOAD_FOLDER_INVALID") throw error;
    throw Error("DOWNLOAD_FOLDER_UNAVAILABLE");
  }
}

function ensureFolder(folder: DownloadArchiveFolder) {
  const root = ensureFolderRoot(folder);
  try { return downloadArchiveFolderParts(folder).reduce(ensureDownloadSubfolder, root); }
  catch (error) {
    if (error instanceof Error && error.message === "DOWNLOAD_FOLDER_INVALID") throw error;
    throw Error("DOWNLOAD_FOLDER_UNAVAILABLE");
  }
}

export function preparePlanDownloads(repo: Repository, plan: PlanCenterPlan): DownloadArchiveFolder[] {
  const settings = config(repo);
  if (!settings.root) {
    if (plan.workflow?.downloadTarget || plan.workflow?.graph || plan.material.source === "pule_prompt" ||
        (plan.material.source === "creation" && (plan.outputs.music || plan.outputs.cover)))
      throw Error("DOWNLOAD_ROOT_REQUIRED");
    return [];
  }
  const workflow = plan.workflow;
  const target = workflow?.downloadTarget;
  const netease = workflow?.publications?.find(publication => publication.platform === "netease");
  if (netease?.neteaseTemplateId || workflow?.platform === "netease" && plan.artistId && !target) {
    const accountId = netease?.accountId ?? workflow!.accountId;
    const { parents, names } = neteaseRecordingFolders(repo, accountId, netease?.neteaseTemplateId ?? plan.artistId);
    const folders = versionFolders({ accountId, ...configuredRoot(settings), parents }, names);
    for (const folder of folders) ensureFolder(folder);
    return folders;
  }
  if (target?.platform === "migu") {
    const account = publicationAccount(repo, target.accountId, "migu");
    const frozen = frozenMiguFolders(settings, plan);
    if (frozen) {
      for (const folder of frozen) ensureFolder(folder);
      return frozen;
    }
    const template = requireMiguTemplate(repo, target.accountId, target.templateId);
    const { parents, names } = miguRecordingFolders(account.name, template);
    const folders = versionFolders({ accountId: account.id, ...configuredRoot(settings),
      parents }, names);
    for (const folder of folders) ensureFolder(folder);
    return folders;
  }
  const fanqieAccountId = target?.platform === "fanqie" ? target.accountId :
    workflow?.publications?.find(publication => publication.platform === "fanqie")?.accountId ??
    (workflow?.graph && repo.maybe("accounts", workflow.accountId)?.provider === "fanqie" ? workflow.accountId : undefined);
  if (fanqieAccountId) {
    const snapshot = plan.workflowSnapshot;
    if (!snapshot?.artist) throw Error("DOWNLOAD_ARTIST_REQUIRED");
    const artist = repo.maybe("accountLocalArtists", plan.artistId);
    const folders = fanqieRecordingFolders(repo, settings, fanqieAccountId, snapshot.artist.singer, snapshot.secondSinger?.name,
      snapshot.template?.name, artist?.accountId === fanqieAccountId ? artist.id : undefined);
    for (const folder of folders) ensureFolder(folder);
    return folders;
  }
  if (workflow?.graph) {
    const folders = workflowFolders(settings, workflow.accountId, plan.workflowSnapshot);
    for (const folder of folders) ensureFolderRoot(folder);
    return folders;
  }
  const accountIds = new Set(plan.publishTargets.filter(target => target.enabled).map(target => target.accountId));
  if (workflow) accountIds.add(workflow.accountId);
  if (plan.fanqie) accountIds.add(plan.fanqie.accountId ?? defaultFanqieAccountId);
  if (!accountIds.size) {
    const artistAccountId = repo.maybe("accountLocalArtists", plan.artistId)?.accountId;
    const fallback = accountFallback(repo, settings) ??
      (artistAccountId && repo.maybe("accounts", artistAccountId) ? artistAccountId : undefined);
    if (!fallback) throw Error("DOWNLOAD_ACCOUNT_REQUIRED");
    accountIds.add(fallback);
  }
  const folders = [...accountIds].flatMap(accountId => {
    const artist = repo.maybe("accountLocalArtists", plan.artistId) ?? repo.maybe("artists", plan.artistId);
    if (!artist) throw Error("DOWNLOAD_ARTIST_REQUIRED");
    return recordingFolders(repo, settings, accountId, artist);
  });
  for (const folder of folders) {
    if (folder.parents) ensureFolder(folder);
    else ensureFolderRoot(folder);
  }
  return folders;
}

function* writeOnce(target: string, material: ArchiveFile, folder: DownloadArchiveFolder): ArchiveSteps<void> {
  try { yield { kind: "write", target, material, folder }; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw Error("DOWNLOAD_WRITE_FAILED"); }
  const info = fs.lstatSync(target);
  if (!info.isFile() || info.isSymbolicLink() ||
    (yield { kind: "digest", file: target, folder }) !== material.sha256) throw Error("DOWNLOAD_FILE_CONFLICT");
}

// The writer keeps ownership of archive checkpoints. Only file effects yield,
// so both the transactional callers and async RPCs share the same recovery logic.
function runArchiveSteps<T>(s: Studio, steps: ArchiveSteps<T>) {
  let next = steps.next();
  while (!next.done) {
    let digest: string | undefined;
    try {
      const operation = next.value;
      if (operation.kind === "digest") digest = fileDigest(operation.file);
      else {
        const { target, material } = operation;
        if ("assetId" in material) fs.copyFileSync(s.locate(material.assetId).file, target, fs.constants.COPYFILE_EXCL);
        else fs.writeFileSync(target, material.text, { flag: "wx" });
      }
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(digest);
  }
  return next.value;
}

async function runArchiveStepsAsync<T>(s: Studio, steps: ArchiveSteps<T>, resume: PlanArchiveCheckpoint, complete?: () => void) {
  const advance = (step: () => IteratorResult<ArchiveFileOperation, T>) => resume(() => {
    const result = step();
    if (result.done) complete?.();
    return result;
  });
  let next = await advance(() => steps.next());
  while (!next.done) {
    let digest: string | undefined;
    try {
      const operation = next.value;
      if (operation.kind === "digest") {
        const { file, folder } = operation;
        assertArchiveParent(file, folder);
        const before = fs.lstatSync(file, { bigint: true });
        if (!before.isFile() || before.isSymbolicLink()) throw Error("DOWNLOAD_FILE_CONFLICT");
        digest = await fileDigestAsync(file);
        assertArchiveParent(file, folder);
        const after = fs.lstatSync(file, { bigint: true });
        if (!after.isFile() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino ||
          before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs)
          throw Error("DOWNLOAD_FILE_CONFLICT");
      } else {
        const { target, material, folder } = operation;
        const source = "assetId" in material ? await locateArchiveAssetAsync(s, material.assetId) : undefined;
        const { writing } = await resume(() => {
          assertArchiveParent(target, folder);
          // Submit the write under the checked scope and await it outside the Core writer.
          const writing = "text" in material
            ? fs.promises.writeFile(target, material.text, { flag: "wx" })
            : fs.promises.copyFile(source!.file, target, fs.constants.COPYFILE_EXCL);
          return { writing };
        });
        await writing;
        assertArchiveParent(target, folder);
      }
    } catch (error) {
      next = await advance(() => steps.throw(error));
      continue;
    }
    next = await advance(() => steps.next(digest));
  }
  return next.value;
}

function assertArchiveParent(file: string, folder: DownloadArchiveFolder) {
  checkRoot(folder.root, folder.rootIdentity);
  const parent = path.dirname(file);
  const info = fs.lstatSync(parent);
  if (!info.isDirectory() || info.isSymbolicLink() || comparePath(fs.realpathSync.native(parent)) !== comparePath(parent))
    throw Error("DOWNLOAD_FOLDER_INVALID");
}

function archiveFiles(s: Studio, work: Row) {
  const files = new Map<ArchiveRole, ArchiveFile>();
  for (const role of Object.keys(archiveRoles) as ArchiveRole[]) {
    const id = role === "lyrics" ? undefined : work.assets?.[role];
    if (!id) continue;
    const asset = s.get("assets", id);
    if (!/^[a-z0-9]{1,10}$/u.test(asset.ext) || !/^[a-f0-9]{64}$/u.test(asset.sha256)) throw Error("DOWNLOAD_ASSET_INVALID");
    files.set(role, { ext: asset.ext, sha256: asset.sha256, assetId: id });
  }
  const companionText = work.parameters?.voice === "instrumental" ? work.prompt : work.lyrics;
  if (typeof companionText === "string" && companionText.trim()) {
    const text = Buffer.from("\uFEFF" + companionText.replace(/\r\n?|\n/gu, "\r\n"), "utf8");
    files.set("lyrics", { ext: "txt", sha256: digest(text), text });
  }
  return files;
}

const archiveFolderKey = (folder: DownloadArchiveFolder) => digest([
  comparePath(folder.root), folder.rootIdentity, folder.accountId, folder.audioVersion ?? "",
  ...(folder.parents ? [comparePath(downloadArchiveFolderParts(folder).join("/"))] : []),
].join("\0"));

const archiveDestinationKey = (folder: DownloadArchiveFolder) => [
  comparePath(downloadArchiveFolderParts(folder).join("/")), folder.accountId, folder.audioVersion ?? "",
].join("\0");

function archiveVersions(work: Row, specific: DownloadArchiveFolder["audioVersion"]): ("A" | "B")[] {
  if (specific) {
    const audio = work.assets?.["audio_" + specific];
    const cover = specific === "B" ? work.assets?.cover_B : work.assets?.cover;
    return audio || cover ? [specific] : [];
  }
  const versions = (["A", "B"] as const).filter(version => work.assets?.["audio_" + version]
    || (version === "B" ? work.assets?.cover_B : work.assets?.cover && !work.assets?.audio_B));
  return versions.length ? versions : ["A"];
}

function currentFolders(settings: Configuration, folders: DownloadArchiveFolder[]) {
  if (!folders.length) return [];
  if (!settings.root) throw Error("DOWNLOAD_ROOT_REQUIRED");
  const location = configuredRoot(settings);
  return [...new Map(folders.map(folder => [
    archiveDestinationKey(folder), { ...folder, ...location },
  ])).values()];
}

export function archivePlanWorkDownloads(s: Studio, run: PlanCenterRun, workId: string, verifyExisting = false) {
  return runArchiveSteps(s, archivePlanSteps(s, run, workId, verifyExisting));
}

export const miguGeneratedArchive = (s:Studio, run:PlanCenterRun, workId:string) => planGeneratedArchive(s,run,workId,"migu");

/** Only expose the exact recording and sidecars produced for this run's A/B folders. */
export function planGeneratedArchive(s: Studio, run: PlanCenterRun, workId: string,
  platform: "migu" | "netease") {
  const work = s.get("works", workId);
  const archived: WorkArchive | undefined = s.repo.maybe("settings", workKey(workId))?.value;
  const files = archiveFiles(s, work);
  return (run.downloadFolders ?? []).flatMap(folder => {
    if (folder.parents?.[0] !== (platform === "migu" ? miguArchiveDirectory : neteaseArchiveDirectory) || !folder.audioVersion) return [];
    const directory = path.join(folder.root, ...downloadArchiveFolderParts(folder));
    const audio = files.get(folder.audioVersion === "B" ? "audio_B" : "audio_A");
    if (!audio) return [];
    const cover = folder.audioVersion === "B" ? files.get("cover_B") ?? files.get("cover") : files.get("cover");
    const lyrics = work.parameters?.voice === "instrumental" ? undefined : files.get("lyrics");
    const materials = new Map([audio, platform === "migu" ? cover : undefined, lyrics].flatMap(file => file ? [[file.ext, file.sha256] as const] : []));
    const result = (archived?.files ?? []).flatMap(file => {
      if (comparePath(path.dirname(file)) !== comparePath(directory)) return [];
      const sha256 = materials.get(path.extname(file).slice(1).toLowerCase());
      return sha256 ? [{ file, sha256 }] : [];
    });
    if (!result.some(file => file.sha256 === audio.sha256)) throw Error(platform === "migu" ? "MIGU_WORKFLOW_MATERIALS_CHANGED" : "NETEASE_ALBUM_CHANGED");
    return result;
  });
}

async function withArchiveWork<T>(s: Studio, workId: string, run: () => Promise<T>) {
  const active = activeArchiveWorks.get(s) ?? new Map<string, Promise<void>>();
  activeArchiveWorks.set(s, active);
  let occupied: Promise<void> | undefined;
  while ((occupied = active.get(workId))) await occupied;
  if (s.closing) throw Error("DOWNLOAD_ARCHIVE_CHANGED");
  let release!: () => void;
  active.set(workId, new Promise<void>(resolve => { release = resolve; }));
  try { return await run(); }
  finally {
    active.delete(workId);
    release();
  }
}

export async function archivePlanWorkDownloadsAsync(s: Studio, run: PlanCenterRun, workId: string,
  verifyExisting: boolean, checkpoint: PlanArchiveCheckpoint, assertOwner: () => void, complete?: () => void) {
  return withArchiveWork(s, workId, () => {
    const guard = guardArchiveWork(s, workId, checkpoint, assertOwner);
    return runArchiveStepsAsync(s, archivePlanSteps(s, run, workId, verifyExisting, true), guard.resume, complete);
  });
}

function guardArchiveWork(s: Studio, workId: string, checkpoint: PlanArchiveCheckpoint, assertOwner: () => void,
  scope?: (work: Row) => unknown) {
  let expectedInputs: string | undefined;
  let expectedArchive: string | undefined;
  const archiveStamp = () => digest(JSON.stringify(s.repo.maybe("settings", workKey(workId))?.value ?? null));
  const assertCurrent = () => {
    if (s.closing) throw Error("DOWNLOAD_ARCHIVE_CHANGED");
    assertOwner();
    const work = s.get("works", workId);
    const files = [...archiveFiles(s, work)].map(([role, file]) => [role, file.sha256, file.ext, "assetId" in file ? file.assetId : undefined]);
    const inputs = digest(JSON.stringify([config(s.repo), work.artistId, work.title, work.alternateTitle, files, scope?.(work)]));
    if (expectedInputs !== undefined && (inputs !== expectedInputs || archiveStamp() !== expectedArchive))
      throw Error("DOWNLOAD_ARCHIVE_CHANGED");
    expectedInputs ??= inputs;
  };
  const resume: PlanArchiveCheckpoint = step => checkpoint(() => {
    assertCurrent();
    const result = step();
    expectedArchive = archiveStamp();
    return result;
  });
  return { resume, assertCurrent };
}

function* archivePlanSteps(s: Studio, run: PlanCenterRun, workId: string, verifyExisting: boolean, ownsArchive = false): ArchiveSteps<string[]> {
  if (s.mode !== "production") return [];
  if (run.snapshot.workflowSnapshot?.miguCreation) {
    const scope = readMiguWorkScope(s.repo, s.get("works", workId));
    if (scope?.run.id !== run.id) throw Error("PLAN_WORK_SCOPE");
  }
  const settings = config(s.repo);
  const folders = run.downloadFolders?.length
    ? currentFolders(settings, run.downloadFolders)
    : frozenMiguFolders(settings, run.snapshot) ?? preparePlanDownloads(s.repo, run.snapshot);
  if (!folders.length) return [];
  const files = yield* archiveWorkSteps(s, workId, folders, verifyExisting, ownsArchive);
  if (!run.downloadFolders?.length || run.downloadFolders.some(folder => !usesConfiguredRoot(folder, settings))) {
    const store = new CenterStore(s.repo);
    const current = store.get("run", run.id);
    if (current) store.put("run", { ...current, downloadFolders: folders });
  }
  return files;
}

export function archiveWorkDownloads(s: Studio, workId: string, folders: DownloadArchiveFolder[] = [], verifyExisting = false) {
  return runArchiveSteps(s, archiveWorkSteps(s, workId, folders, verifyExisting));
}

function* archiveWorkSteps(s: Studio, workId: string, folders: DownloadArchiveFolder[],
  verifyExisting = false, ownsArchive = false): ArchiveSteps<string[]> {
  if (s.mode !== "production") return [];
  if (!ownsArchive && activeArchiveWorks.get(s)?.has(workId)) throw Error("DOWNLOAD_ARCHIVE_BUSY");
  const previous: WorkArchive | undefined = s.repo.maybe("settings", workKey(workId))?.value;
  const destinations = currentFolders(config(s.repo), folders.length ? folders : previous?.folders ?? []);
  if (!destinations.length) return [];
  const associated = [...new Map(
    [...(previous?.folders ?? []), ...destinations].map(folder => [
      comparePath(folder.root) + "\0" + archiveDestinationKey(folder), folder,
    ]),
  ).values()];
  const work = s.get("works", workId);
  const assets = archiveFiles(s, work);
  const fingerprint = digest(JSON.stringify([destinations, work.title, work.alternateTitle,
    [...assets].map(([role, { ext, sha256 }]) => [role, ext, sha256])]));
  const directories = [...new Map(destinations.map(folder => {
    const directory = ensureFolder(folder);
    return [comparePath(directory) + "\0" + (folder.audioVersion ?? ""), { directory, folder }];
  })).values()];
  if (!verifyExisting && previous?.fingerprint === fingerprint && previous.files.every(file => fs.existsSync(file)))
    return previous.files;
  const legacyFolders = new Set(previous?.legacyFolders ?? (previous?.placements ? [] : previous?.folders.map(archiveFolderKey) ?? []));
  const placements = { ...previous?.placements };
  const files: string[] = [];
  const persist = (mark = "") => s.repo.save("settings", { id: workKey(workId),
    value: { folders: associated, fingerprint: mark, files, placements, legacyFolders: [...legacyFolders] } satisfies WorkArchive });
  function* save(file: ArchiveFile, target: string, folder: DownloadArchiveFolder): ArchiveSteps<string> {
    yield* writeOnce(target, file, folder);
    files.push(target);
    return target;
  }
  const placementKey = (folderKey: string, version: "A" | "B", title: string) =>
    digest(JSON.stringify([folderKey, version, title]));
  function* saveFlatOrReuse(file: ArchiveFile, target: string, folder: DownloadArchiveFolder,
    usesVersionPlacement?: (path: string) => boolean): ArchiveSteps<string> {
    if (fs.existsSync(target) && (yield { kind: "digest", file: target, folder }) === file.sha256) {
      files.push(target);
      return target;
    }
    // A/B singer folders each need their own companion files, even when the content hash matches.
    const targetDirectory = comparePath(path.resolve(path.dirname(target)));
    for (const candidate of previous?.files ?? []) {
      if (comparePath(path.resolve(path.dirname(candidate))) === targetDirectory &&
        path.extname(candidate).slice(1).toLowerCase() === file.ext &&
        (!usesVersionPlacement || usesVersionPlacement(candidate)) &&
        fs.existsSync(candidate) && (yield { kind: "digest", file: candidate, folder }) === file.sha256) {
        files.push(candidate);
        return candidate;
      }
    }
    if (fs.existsSync(target)) {
      const parsed = path.parse(target);
      target = path.join(parsed.dir, `${parsed.name} ${file.sha256.slice(0, 8)}${parsed.ext}`);
    }
    return yield* save(file, target, folder);
  }
  persist();
  for (const { directory, folder } of directories) {
    const folderKey = archiveFolderKey(folder);
    // Migu's lyric intake must not treat a generation style description as the song's lyrics.
    const archiveLyricCompanion = ![miguArchiveDirectory, neteaseArchiveDirectory].includes(folder.parents?.[0] ?? "") || work.parameters?.voice !== "instrumental";
    if (legacyFolders.has(folderKey)) {
      const title = safeName(work.title, "作品", 100);
      const targets: { role: ArchiveRole; file: ArchiveFile; target: string }[] = [];
      for (const [role, file] of assets) {
        if (role === "lyrics" && !archiveLyricCompanion) continue;
        if (folder.audioVersion && (role === "audio_A" || role === "audio_B") && role !== "audio_" + folder.audioVersion) continue;
        const target = path.join(directory, title + "_" + archiveRoles[role] + "_" + file.sha256.slice(0, 12) + "." + file.ext);
        targets.push({ role, file, target });
      }
      const recordings = targets.filter(({ role }) => role === "audio_A" || role === "audio_B");
      const hasLegacyFiles = recordings.length ? recordings.every(({ target }) => fs.existsSync(target))
        : targets.some(({ target }) => fs.existsSync(target));
      // Reuse the paths referenced by existing recordings. Restored downloads use their own song titles.
      if (hasLegacyFiles) {
        for (const { file, target } of targets) yield* save(file, target, folder);
        continue;
      }
      legacyFolders.delete(folderKey);
    }
    for (const version of archiveVersions(work, folder.audioVersion)) {
      const usesVersionPlacement = folder.parents ? (candidate: string) =>
        !!previous?.placements?.[placementKey(folderKey, version, path.parse(candidate).name)] : undefined;
      const audio: ArchiveRole = version === "A" ? "audio_A" : "audio_B";
      const cover: ArchiveRole = version === "B" && assets.has("cover_B") ? "cover_B" : "cover";
      const roles: ArchiveRole[] = [audio, cover, "certificate", "rights", "video", "lyrics"];
      const materials = roles.flatMap(role => {
        if (role === "lyrics" && !archiveLyricCompanion) return [];
        const file = assets.get(role);
        return file ? [{ role, file }] : [];
      });
      if (!materials.length) continue;
      const baseTitle = safeWorkFilenameStem(workVersionTitle({ title: work.title, alternateTitle: work.alternateTitle }, audio));
      const title = yield* archiveTitleForMaterials(directory, folder, baseTitle, materials);
      const key = placementKey(folderKey, version, title);
      const contents = Object.fromEntries(materials.map(({ role, file }) => [role === cover ? "cover" : role, file.ext + ":" + file.sha256]));
      // Each recording version and its companions share their resolved publication directory.
      // writeOnce reuses identical content and fails closed on an unexpected conflict.
      const output = directory;
      placements[key] = { subfolder: "", contents };
      persist();
      let audioFile: string | undefined;
      for (const { role, file } of materials) {
        const support = downloadSupportFolders[role as keyof typeof downloadSupportFolders];
        const target = support ? ensureDownloadSubfolder(output, support) : output;
        const filename = path.join(target, title + "." + file.ext);
        const saved = role === audio || role === cover || role === "lyrics" ? yield* save(file, filename, folder)
          : yield* saveFlatOrReuse(file, filename, folder, usesVersionPlacement);
        if (role === audio) audioFile = saved;
      }
      if (audioFile && folder.parents?.[0] === fanqieArchiveDirectory)
        rememberFanqieArchiveAudio(s.repo, { audioFile, accountId: folder.accountId,
          ...(folder.promptEngine ? { promptEngine: folder.promptEngine } : {}),
          ...(folder.artistId ? { artistId: folder.artistId } : {}) });
    }
  }
  persist(fingerprint);
  return files;
}

function usesConfiguredRoot(folder: DownloadArchiveFolder, settings: Configuration) {
  return settings.root && comparePath(folder.root) === comparePath(settings.root) && folder.rootIdentity === settings.rootIdentity;
}

export function archivePublicationDownloads(s: Studio, selections: { workId: string; accountId: string | null }[]) {
  runArchiveSteps(s, archivePublicationSteps(s, selections));
}

function* archivePublicationSteps(s: Studio, selections: { workId: string; accountId: string | null }[]): ArchiveSteps<void> {
  const settings = config(s.repo);
  if (s.mode !== "production" || !settings.root) return;
  for (const { workId, accountId } of selections) {
    if (!accountId) continue;
    yield* archivePublicationWork(s, settings, workId, accountId);
  }
}

function publicationFolders(s: Studio, settings: Configuration, workId: string, accountId: string) {
  const work = s.get("works", workId);
  const previous: WorkArchive | undefined = s.repo.maybe("settings", workKey(workId))?.value;
  const known = previous?.folders.filter(folder => folder.accountId === accountId) ?? [];
  const current = known.filter(folder => usesConfiguredRoot(folder, settings));
  // Retain the singer names from the plan when the download directory changes.
  const singers = new Map([...known, ...current].flatMap(folder => folder.audioVersion ? [[folder.audioVersion, folder] as const] : []));
  if (singers.size) return [...singers.values()].map(folder => ({ ...folder, ...configuredRoot(settings) }));
  const frozen = current.at(-1) ?? known.at(-1);
  if (frozen) return [{ ...frozen, ...configuredRoot(settings) }];
  const artist = s.repo.maybe("accountLocalArtists", work.artistId) ?? s.repo.maybe("artists", work.artistId);
  if (artist) return recordingFolders(s.repo, settings, accountId, artist);
}

function* archivePublicationWork(s: Studio, settings: Configuration, workId: string, accountId: string, ownsArchive = false): ArchiveSteps<void> {
  const folders = publicationFolders(s, settings, workId, accountId);
  if (folders?.length) yield* archiveWorkSteps(s, workId, folders, false, ownsArchive);
}

export async function archiveFanqieDownloads(s: Studio, raw: unknown, checkpoint: PlanArchiveCheckpoint) {
  const { accountId, workIds } = z.strictObject({ accountId: z.uuid(), workIds: z.array(z.uuid()).min(1).max(50) }).parse(raw);
  const assertCurrent = await archivePublicationDownloadsAsync(s, workIds.map(workId => ({ workId, accountId })), checkpoint);
  await checkpoint(assertCurrent);
  return true;
}

export async function archivePublicationDownloadsAsync(s: Studio, selections: { workId: string; accountId: string | null }[],
  checkpoint: PlanArchiveCheckpoint, guards?: { beforeArchive: () => void; work: (work: Row) => void }) {
  const selected = new Map<string, { workId: string; accountId: string }>();
  for (const { workId, accountId } of selections)
    if (accountId) selected.set(workId + ":" + accountId, { workId, accountId });
  const accountIds = [...new Set([...selected.values()].map(selection => selection.accountId))];
  const getScope = () => {
    if (s.closing) throw Error("DOWNLOAD_ARCHIVE_CHANGED");
    const accounts = accountIds.map(id => {
      const account = s.repo.maybe("accounts", id);
      return { id, name: account?.name, provider: account?.provider };
    });
    return { settings: config(s.repo), accounts };
  };
  const batch = await checkpoint(() => {
    guards?.beforeArchive();
    return getScope();
  });
  const batchStamp = digest(JSON.stringify(batch));
  const assertBatch = () => {
    if (digest(JSON.stringify(getScope())) !== batchStamp) throw Error("DOWNLOAD_ARCHIVE_CHANGED");
  };
  if (s.mode !== "production" || !batch.settings.root) return assertBatch;
  const completed = new Map<string, () => void>();
  for (const { workId, accountId } of selected.values()) {
    await withArchiveWork(s, workId, async () => {
      const accountName = batch.accounts.find(account => account.id === accountId)?.name ?? "";
      const scope = (work: Row) => {
        guards?.work(work);
        const artist = s.repo.maybe("accountLocalArtists", work.artistId) ?? s.repo.maybe("artists", work.artistId);
        return artist && recordingArchiveFolders(s.repo, accountName, artist);
      };
      const guard = guardArchiveWork(s, workId, checkpoint, assertBatch, scope);
      await runArchiveStepsAsync(s, archivePublicationWork(s, batch.settings, workId, accountId, true), guard.resume);
      completed.set(workId, guard.assertCurrent);
    });
  }
  return () => {
    assertBatch();
    for (const assertCurrent of completed.values()) assertCurrent();
  };
}

export function archiveImportedCertificate(s: Studio, workId: string) {
  if (s.mode !== "production") return [];
  const settings = config(s.repo);
  if (!settings.root) return [];
  const previous: WorkArchive | undefined = s.repo.maybe("settings", workKey(workId))?.value;
  const savedFolders = previous?.folders ?? [];
  if (savedFolders.length) return archiveWorkDownloads(s, workId, savedFolders.map(folder => ({ ...folder, ...configuredRoot(settings) })));
  const accountId = accountFallback(s.repo, settings);
  if (!accountId) return [];
  const { artistId } = s.get("works", workId);
  const artist = s.repo.maybe("accountLocalArtists", artistId) ?? s.repo.maybe("artists", artistId);
  if (!artist) throw Error("DOWNLOAD_ARTIST_REQUIRED");
  return archiveWorkDownloads(s, workId, recordingFolders(s.repo, settings, accountId, artist));
}
