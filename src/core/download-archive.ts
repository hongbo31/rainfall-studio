import fs from "node:fs";
import path from "node:path";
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
import { digest as fileDigest } from "./assets";
import type { Repository, Row } from "./database";
import { downloadSupportFolders, ensureDownloadSubfolder, fanqieArchiveDirectory, fanqieArchiveParts, isDownloadFolderPart,
  miguArchiveDirectory, miguArchiveParts, publicationDirectoryPart, safeDownloadLabel as safeName, songDownloadCollisionStem } from "./download-filenames";
import { requireMiguTemplate } from "./migu-templates";
import { listPlatformConfigurations } from "./platform-config";
import { CenterStore } from "./plan-center/storage";
import type { Studio } from "./studio";
import { isStructuredLyricsFormat, structuredLyricsFormat } from "../shared/pule-browser";
import { readStructuredLyricArchives, rememberStructuredLyricArchive, snapshotArchiveFile, structuredLyricArchiveEvidence,
  structuredLyricArchiveKey, type ArchiveFileSnapshot } from "./structured-lyric-archive";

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
type ArchiveFile = { ext: string; sha256: string; write: (target: string) => void };
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const config = (repo: Repository): Configuration => repo.maybe("settings", configurationKey)?.value ?? initial;
const comparePath = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;

function archiveMaterialTarget(directory: string, title: string, role: ArchiveRole, file: ArchiveFile) {
  const support = downloadSupportFolders[role as keyof typeof downloadSupportFolders];
  return path.join(support ? path.join(directory, support) : directory, `${title}.${file.ext}`);
}

function archiveFileState(file: ArchiveFile, target: string) {
  return !fs.existsSync(target) ? "missing" : fileDigest(target) === file.sha256 ? "matches" : "conflict";
}

function archiveTitleForMaterials(directory: string, baseTitle: string,
  materials: { role: ArchiveRole; file: ArchiveFile }[], protectStructuredLyrics: boolean) {
  const recording = protectStructuredLyrics ? materials.find(({ role }) => role === "audio_A" || role === "audio_B") : undefined;
  const lyrics = recording ? materials.find(({ role }) => role === "lyrics") : undefined;
  let existingRecordingWithDifferentLyrics = false;
  for (let suffix = 1; suffix < 10_000; suffix++) {
    const title = suffix === 1 ? baseTitle : `${baseTitle} (${suffix})`;
    const fileState = ({ role, file }: { role: ArchiveRole; file: ArchiveFile }) =>
      archiveFileState(file, archiveMaterialTarget(directory, title, role, file));
    const recordingState = recording && fileState(recording);
    const lyricsState = recordingState === "matches" && lyrics ? fileState(lyrics) : undefined;
    if (lyricsState === "conflict") {
      existingRecordingWithDifferentLyrics = true;
      continue;
    }
    const conflict = materials.some(material => {
      if (material === recording) return recordingState === "conflict";
      if (material === lyrics && lyricsState !== undefined) return false;
      return fileState(material) === "conflict";
    });
    if (conflict) continue;
    // A conflicting TXT beside this audio requires review. Only reuse another existing matching recording.
    if (existingRecordingWithDifferentLyrics && recordingState !== "matches") throw Error("DOWNLOAD_FILE_CONFLICT");
    return title;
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
  const settings = config(repo);
  if (!settings.root) return null;
  const folder = configuredRoot(settings);
  return checkRoot(folder.root, folder.rootIdentity).root;
}

export async function saveConfiguredDownload<T extends object>(repo: Repository, filename: string, prepare: (file: string) => T | Promise<T>, folderName?: string | readonly string[]) {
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
    const folders = typeof folderName === "string" ? [folderName].filter(Boolean) : folderName ?? [];
    const outputRoot = folders.reduce(ensureDownloadSubfolder, destinationRoot);
    let target = path.join(outputRoot, filename);
    try { fs.copyFileSync(temporary, target, fs.constants.COPYFILE_EXCL); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw Error("DOWNLOAD_WRITE_FAILED");
      const hash = fileDigest(temporary);
      if (hash === fileDigest(target)) return { ...result, path: target };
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

function publicationAccount(repo: Repository, accountId: string, provider: "fanqie" | "migu") {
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

function miguRecordingFolders(accountName: string, template: MiguTemplate) {
  return { parents: miguArchiveParts(accountName, template.name),
    names: { A: publicationDirectoryPart(template.aName), B: publicationDirectoryPart(template.bName) } };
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
  const archive: WorkArchive | undefined = repo.maybe("settings", workKey(workId))?.value;
  const saved = archive?.folders.findLast(folder => folder.audioVersion === version || !folder.audioVersion);
  if (saved) return downloadArchiveFolderParts(saved);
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

export function recordStructuredLyricArchive(studio: Pick<Studio, "mode" | "repo">, raw: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const evidence = structuredLyricArchiveEvidence.parse(raw);
  const root = resolveDownloadArchiveRoot(studio.repo);
  if (!root) throw Error("DOWNLOAD_ROOT_REQUIRED");
  const { audioFile, lyricsFile } = evidence;
  const audio = path.parse(audioFile);
  const lyrics = path.parse(lyricsFile);
  const directory = path.relative(root, audio.dir);
  if (!path.isAbsolute(audioFile) || !path.isAbsolute(lyricsFile) || !directory ||
      directory === ".." || directory.startsWith(".." + path.sep) || path.isAbsolute(directory) ||
      comparePath(audio.dir) !== comparePath(lyrics.dir) || comparePath(audio.name) !== comparePath(lyrics.name) ||
      audio.ext.toLowerCase() !== ".wav" || lyrics.ext.toLowerCase() !== ".txt")
    throw Error("DOWNLOAD_FOLDER_INVALID");
  rememberStructuredLyricArchive(studio.repo, evidence);
}

function rememberFanqieArchiveAudio(repo: Repository, value: FanqieArchiveAudio) {
  if (!value.promptEngine && !value.artistId) return;
  const audio = snapshotArchiveFile(value.audioFile);
  const id = fanqieArchiveAudioKey(audio.file);
  const prior = storedFanqieArchiveAudio.safeParse(repo.maybe("settings", id)?.value).data;
  if (prior?.identity === audio.identity && prior.accountId === value.accountId) {
    if (prior.promptEngine || !value.promptEngine) return;
    value = { ...prior, promptEngine: value.promptEngine };
  }
  repo.save("settings", { id, value: { ...value, identity: audio.identity } });
}

export function readFanqieArchiveAudio(repo: Repository, files: string[]) {
  return new Map(repo.settingsByIds(files.map(fanqieArchiveAudioKey)).flatMap(row => {
    const proof = storedFanqieArchiveAudio.safeParse(row.value).data;
    return proof ? [[comparePath(proof.audioFile), proof] as const] : [];
  }));
}

export function fanqieArchiveAudioAttribution(evidence: ReturnType<typeof readFanqieArchiveAudio>, audio: ArchiveFileSnapshot, accountId: string) {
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

function configuredRoot(settings: Configuration) {
  if (!settings.root || !settings.rootIdentity) throw Error("DOWNLOAD_ROOT_UNAVAILABLE");
  return { root: settings.root, rootIdentity: settings.rootIdentity };
}

function workflowFolders(settings: Configuration, accountId: string, snapshot: PlanCenterPlan["workflowSnapshot"]): DownloadArchiveFolder[] {
  if (!snapshot) throw Error("DOWNLOAD_ARTIST_REQUIRED");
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
  if (target?.platform === "migu") {
    const account = publicationAccount(repo, target.accountId, "migu");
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
    if (!snapshot) throw Error("DOWNLOAD_ARTIST_REQUIRED");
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

function writeOnce(file: string, sha256: string, write: () => void) {
  try { write(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw Error("DOWNLOAD_WRITE_FAILED"); }
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || fileDigest(file) !== sha256) throw Error("DOWNLOAD_FILE_CONFLICT");
}

function archiveFiles(s: Studio, work: Row) {
  const files = new Map<ArchiveRole, ArchiveFile>();
  for (const role of Object.keys(archiveRoles) as ArchiveRole[]) {
    const id = role === "lyrics" ? undefined : work.assets?.[role];
    if (!id) continue;
    const asset = s.get("assets", id);
    if (!/^[a-z0-9]{1,10}$/u.test(asset.ext) || !/^[a-f0-9]{64}$/u.test(asset.sha256)) throw Error("DOWNLOAD_ASSET_INVALID");
    files.set(role, { ext: asset.ext, sha256: asset.sha256,
      write: target => fs.copyFileSync(s.locate(id).file, target, fs.constants.COPYFILE_EXCL) });
  }
  const companionText = work.parameters?.voice === "instrumental" ? work.prompt : work.lyrics;
  if (typeof companionText === "string" && companionText.trim()) {
    const lyrics = work.lyricsFormat === structuredLyricsFormat ? companionText : companionText.replace(/\r\n?|\n/gu, "\r\n");
    const text = Buffer.from("\uFEFF" + lyrics, "utf8");
    files.set("lyrics", { ext: "txt", sha256: digest(text),
      write: target => fs.writeFileSync(target, text, { flag: "wx" }) });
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
  if (s.mode !== "production") return [];
  const settings = config(s.repo);
  const folders = run.downloadFolders?.length
    ? currentFolders(settings, run.downloadFolders)
    : preparePlanDownloads(s.repo, run.snapshot);
  if (!folders.length) return [];
  const files = archiveWorkDownloads(s, workId, folders, verifyExisting);
  if (!run.downloadFolders?.length || run.downloadFolders.some(folder => !usesConfiguredRoot(folder, settings))) {
    const store = new CenterStore(s.repo);
    const current = store.get("run", run.id);
    if (current) store.put("run", { ...current, downloadFolders: folders });
  }
  return files;
}

export function archiveWorkDownloads(s: Studio, workId: string, folders: DownloadArchiveFolder[] = [], verifyExisting = false) {
  if (s.mode !== "production") return [];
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
  const structuredLyrics = isStructuredLyricsFormat(work.lyricsFormat) && work.parameters?.voice !== "instrumental";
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
  const save = (file: ArchiveFile, target: string) => {
    writeOnce(target, file.sha256, () => file.write(target));
    files.push(target);
    return target;
  };
  const placementKey = (folderKey: string, version: "A" | "B", title: string) =>
    digest(JSON.stringify([folderKey, version, title]));
  const findPreviouslyArchived = (file: ArchiveFile, directory: string, usesVersionPlacement?: (candidate: string) => boolean) => {
    const targetDirectory = comparePath(path.resolve(directory));
    return previous?.files.find(candidate =>
      comparePath(path.resolve(path.dirname(candidate))) === targetDirectory &&
      path.extname(candidate).slice(1).toLowerCase() === file.ext &&
      (!usesVersionPlacement || usesVersionPlacement(candidate)) &&
      archiveFileState(file, candidate) === "matches");
  };
  const saveFlatOrReuse = (file: ArchiveFile, target: string, usesVersionPlacement?: (candidate: string) => boolean) => {
    if (fs.existsSync(target) && fileDigest(target) === file.sha256) {
      files.push(target);
      return target;
    }
    // A/B singer folders each need their own companion files, even when the content hash matches.
    const old = findPreviouslyArchived(file, path.dirname(target), usesVersionPlacement);
    if (old) {
      files.push(old);
      return old;
    }
    if (fs.existsSync(target)) {
      const parsed = path.parse(target);
      target = path.join(parsed.dir, `${parsed.name} ${file.sha256.slice(0, 8)}${parsed.ext}`);
    }
    return save(file, target);
  };
  for (const { directory, folder } of directories) {
    const folderKey = archiveFolderKey(folder);
    // Migu's lyric intake must not treat a generation style description as the song's lyrics.
    const archiveLyricCompanion = folder.parents?.[0] !== miguArchiveDirectory || work.parameters?.voice !== "instrumental";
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
        persist();
        for (const { file, target } of targets) save(file, target);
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
      let title = archiveTitleForMaterials(directory, baseTitle, materials, structuredLyrics);
      const recording = assets.get(audio);
      const lyrics = assets.get("lyrics");
      const structuredGroup = structuredLyrics && recording && lyrics;
      if (structuredGroup) {
        const targetAudio = archiveMaterialTarget(directory, title, audio, recording);
        const priorAudio = !fs.existsSync(targetAudio) && findPreviouslyArchived(recording, directory, usesVersionPlacement);
        if (priorAudio) {
          // A work title change can reuse an existing group. Keep every companion with that recording's stem.
          title = path.parse(priorAudio).name;
          for (const { role, file } of materials) {
            const state = archiveFileState(file, archiveMaterialTarget(directory, title, role, file));
            if (state === "conflict" || (role === audio || role === "lyrics") && state === "missing")
              throw Error("DOWNLOAD_FILE_CONFLICT");
          }
        }
        const audioPath = priorAudio || targetAudio;
        const proofKey = structuredLyricArchiveKey(audioPath);
        const registered = readStructuredLyricArchives(s.repo, [proofKey]).get(proofKey);
        if (registered?.audioSha256 === recording.sha256 &&
            (registered.lyricsSha256 !== lyrics.sha256 ||
              comparePath(registered.lyricsFile) !== comparePath(archiveMaterialTarget(directory, title, "lyrics", lyrics))))
          throw Error("DOWNLOAD_FILE_CONFLICT");
      }
      const key = placementKey(folderKey, version, title);
      const contents = Object.fromEntries(materials.map(({ role, file }) => [role === cover ? "cover" : role, file.ext + ":" + file.sha256]));
      // Each recording version and its companions share their resolved publication directory.
      // writeOnce reuses identical content and fails closed on an unexpected conflict.
      const output = directory;
      placements[key] = { subfolder: "", contents };
      persist();
      let audioFile: string | undefined, lyricsFile: string | undefined;
      for (const { role, file } of materials) {
        const support = downloadSupportFolders[role as keyof typeof downloadSupportFolders];
        const target = support ? ensureDownloadSubfolder(output, support) : output;
        const destination = path.join(target, title + "." + file.ext);
        const saved = structuredGroup ? save(file, destination) : saveFlatOrReuse(file, destination, usesVersionPlacement);
        if (role === audio) audioFile = saved;
        if (role === "lyrics") lyricsFile = saved;
      }
      if (structuredLyrics && audioFile && lyricsFile)
        rememberStructuredLyricArchive(s.repo, { audioFile, lyricsFile,
          audioSha256: assets.get(audio)!.sha256, lyricsSha256: assets.get("lyrics")!.sha256 });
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
  const settings = config(s.repo);
  if (s.mode !== "production" || !settings.root) return;
  for (const { workId, accountId } of selections) {
    if (!accountId) continue;
    const work = s.get("works", workId);
    const previous: WorkArchive | undefined = s.repo.maybe("settings", workKey(workId))?.value;
    const known = previous?.folders.filter(folder => folder.accountId === accountId) ?? [];
    const current = known.filter(folder => usesConfiguredRoot(folder, settings));
    // Retain the singer names from the plan when the download directory changes.
    const singers = new Map([...known, ...current].flatMap(folder => folder.audioVersion ? [[folder.audioVersion, folder] as const] : []));
    let folders: DownloadArchiveFolder[];
    if (singers.size) folders = [...singers.values()].map(folder => ({ ...folder, ...configuredRoot(settings) }));
    else if (known.length) folders = [(current.at(-1) ?? known.at(-1))!].map(folder => ({ ...folder, ...configuredRoot(settings) }));
    else {
      const artist = s.repo.maybe("accountLocalArtists", work.artistId) ?? s.repo.maybe("artists", work.artistId);
      if (!artist) continue;
      folders = recordingFolders(s.repo, settings, accountId, artist);
    }
    archiveWorkDownloads(s, workId, folders);
  }
}

export function archiveFanqieDownloads(s: Studio, raw: unknown) {
  const { accountId, workIds } = z.strictObject({ accountId: z.uuid(), workIds: z.array(z.uuid()).min(1).max(50) }).parse(raw);
  archivePublicationDownloads(s, workIds.map(workId => ({ workId, accountId })));
  return true;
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
