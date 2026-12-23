import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { hash } from "./database";
import {
  downloadAccountPart, downloadFolderName, downloadPromptFromFolder, downloadSingerPart, fanqieArchiveAudioAttribution,
  readDownloadArchiveRootConfiguration, readFanqieArchiveAudio, resolveConfiguredDownloadArchiveRoot,
} from "./download-archive";
import { downloadSupportFolders, fanqieArchiveParts, publicationDirectoryPart, snapshotDownloadFile as snapshotFile,
  songDownloadCollisionStem, type DownloadFileSnapshot } from "./download-filenames";
import type { Studio } from "./studio";
import { PlatformAccountIdSchema } from "../shared/platform-accounts";
import { artistMusicTypeSchema, artistSongAttributeSchema, artistSongType, type ArtistProfile } from "../shared/local-artist";
import { defaultFanqieDirectoryRelease, fanqieDownloadBatchLimit, fanqieOriginalSingerSchema, fanqieOriginalWorkIdSchema,
  type FanqieDirectoryRelease, type FanqieDownloadSong } from "../shared/fanqie-downloads";
import type { FanqieInput } from "../shared/fanqie";

export type FanqieDownloadFile = DownloadFileSnapshot;
type FanqieDownloadSource = { audio: FanqieDownloadFile; cover: FanqieDownloadFile; lyrics?: FanqieDownloadFile; proof?: FanqieDownloadFile };
export type FanqieDownloadTrack = FanqieDownloadSong & {
  artistId?: string;
  credits?: FanqieInput["authors"];
  instrumental?: true;
  formTitle?: string;
  originalTitle?: string;
  relatedFiles?: string[];
  source?: FanqieDownloadSource;
  coverRepair?: { source: Omit<FanqieDownloadSource, "cover">; filename: string };
};
export type FanqieDownloadScanCounts = {
  configuredArtistCount?: number;
  rootEntryCount?: number;
  accountDirectoryCount?: number;
  matchedArtistDirectoryCount?: number;
  unmatchedArtistDirectoryCount?: number;
  unmatchedArtistFolders?: string[];
  scannedArtistDirectoryCount?: number;
  audioCandidateCount?: number;
  candidateCount?: number;
  readyCount?: number;
  issueCounts?: Record<string, number>;
};
export type FanqieDownloadScanStage = {
  step: "account-settings" | "download-root" | "root-enumeration" | "account-folders" |
    "artist-folders" | "audio-files" | "material-validation" | "result";
  phase: "begin" | "ok" | "error";
  counts?: FanqieDownloadScanCounts;
  code?: string;
};
export type FanqieDownloadScanDiagnostics = { stages: FanqieDownloadScanStage[]; failureCode?: string };
export type FanqieDownloadArchive = {
  fingerprint: string; items: FanqieDownloadTrack[]; root?: string;
  accountDirectory?: string;
  promptEngines?: Record<string, string>;
  scanDiagnostics?: FanqieDownloadScanDiagnostics;
};
const TrackScopeSchema = z.strictObject({ folder: z.string().min(1).max(255), id: z.string().regex(/^[a-f0-9]{64}$/u) });
const ScanScopeSchema = z.union([TrackScopeSchema, z.strictObject({
  tracks: z.array(TrackScopeSchema).min(1).max(fanqieDownloadBatchLimit)
    .refine(tracks => new Set(tracks.map(track => track.id)).size === tracks.length),
})]);
export type FanqieDownloadScope = z.infer<typeof ScanScopeSchema>;
const ArchiveRequest = PlatformAccountIdSchema.extend({ scope: ScanScopeSchema.optional() });
type ScanStudio = Pick<Studio, "repo" | "mode"> & Partial<Pick<Studio, "recordCorePerformancePhase">>;
type RecordPhase = Studio["recordCorePerformancePhase"];

const key = (name: string) => {
  const normalized = name.normalize("NFC");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
};
const byName = new Intl.Collator("zh-CN", { numeric: true }).compare;
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
// Accept common, unencrypted audio sources. Fanqie uploads only WAV/MP3, so
// the preparation stage transcodes other supported sources to a validated WAV.
const audioExtensions = new Set([".wav", ".mp3", ".flac", ".m4a", ".m4b", ".aac", ".ogg", ".opus", ".wma",
  ".aiff", ".aif", ".ape", ".mp2", ".mka", ".ac3", ".amr", ".caf", ".dts", ".wv", ".tta",
  ".tak", ".au", ".snd", ".voc", ".3gp", ".3g2"]);
const encryptedAudioExtensions = new Set([".ncm", ".qmc0", ".qmc3", ".qmcflac", ".kgm", ".kwm"]);
const coverExtensions = [".png", ".jpg", ".jpeg"];
const proofExtensions = [".pdf", ...coverExtensions, ".zip", ".bmp"];
export function assertFanqieDownloadFile(expected: FanqieDownloadFile) {
  try {
    if (snapshotFile(expected.file).identity === expected.identity) return;
  } catch { /* Missing or replaced files use the same scope error. */ }
  throw Error("FANQIE_DOWNLOADS_CHANGED");
}

export function assertFanqieDownloadTrack(track: FanqieDownloadTrack) {
  const source = track.source;
  if (!source) throw Error("FANQIE_DOWNLOAD_FILE_INVALID");
  for (const expected of Object.values(source)) if (expected) assertFanqieDownloadFile(expected);
}

type Singer = { name: string; part: string; artistId: string; profile?: ArtistProfile; instrumental: boolean; folder: string; promptEngine?: string; release: FanqieDirectoryRelease };
type IdentifiedSinger = { name: string; saved?: Singer; issue?: string };
type SingerFolder = { folder: string; singer: IdentifiedSinger; promptEngine?: string; candidates?: Singer[] };
type ReadArchiveEvidence = (files: string[]) => ReturnType<typeof readFanqieArchiveAudio>;
type ScanAttribution = { accountId: string; readEvidence: ReadArchiveEvidence; prompts: Map<string, string> };

function identifySinger(candidates: Singer[]): IdentifiedSinger | undefined {
  const saved = candidates[0];
  if (!saved) return;
  const identities = new Set(candidates.map(singer => singer.name));
  if (identities.size > 1) return { name: saved.part, issue: "FANQIE_DOWNLOAD_SINGER_AMBIGUOUS" };
  // Multiple configurations may share a singer. Use defaults only when their relevant values agree.
  const sameDetails = candidates.every(candidate =>
    candidate.instrumental === saved.instrumental && candidate.profile?.lyricist === saved.profile?.lyricist &&
    candidate.profile?.composer === saved.profile?.composer && hash(candidate.release) === hash(saved.release));
  if (!sameDetails) return { name: saved.name, issue: "FANQIE_DOWNLOAD_SINGER_AMBIGUOUS" };
  return { name: saved.name, saved };
}

function singerForFolder(folder: string, rest: string, singers: Singer[]) {
  // The archive folder contract is `<account>_<singer>_<prompt>`. Prompt names
  // may themselves contain underscores, so match the longest configured singer
  // prefix and require a non-empty prompt suffix instead of splitting by `_`.
  const matching = singers.filter(singer => key(rest).startsWith(key(singer.part) + "_") &&
    rest.slice(singer.part.length + 1).trim());
  const longest = Math.max(0, ...matching.map(singer => singer.part.length));
  const possible = matching.filter(singer => singer.part.length === longest);
  const exact = possible.filter(singer => key(folder) === key(singer.folder) || key(folder) === key(singer.folder + "_B"));
  return identifySinger(exact.length ? exact : possible);
}

function physicalArchiveDirectory(directory: string) {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  return info?.isDirectory() && !info.isSymbolicLink() && samePath(fs.realpathSync.native(directory), directory);
}

function readArchiveDirectory(directory: string) {
  try {
    if (physicalArchiveDirectory(directory)) return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    throw Error("DOWNLOAD_FOLDER_UNAVAILABLE");
  }
}

function scanFolder(root: string, scope: SingerFolder, attribution: ScanAttribution, trackIds?: ReadonlySet<string>) {
  const directory = path.join(root, ...scope.folder.split("/"));
  const entries = readArchiveDirectory(directory) ?? [];
  const tracks = scanRecordings(directory, entries, scope, attribution, trackIds);
  for (const entry of entries.sort((a, b) => byName(a.name, b.name))) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const stem = songDownloadCollisionStem(entry.name);
    if (!stem) continue;
    const child = path.join(directory, entry.name);
    tracks.push(...scanRecordings(child, readArchiveDirectory(child) ?? [], scope, attribution, trackIds, stem));
  }
  return tracks;
}

type ArchiveFilename = { name: string; stem: string; ext: string };

function archiveFilenames(entries: fs.Dirent[]): ArchiveFilename[] {
  return entries.filter(entry => entry.isFile() && !entry.isSymbolicLink()).map(({ name }) => {
    const { name: stem, ext } = path.parse(name);
    return { name, stem, ext: ext.toLowerCase() };
  });
}

function indexFilename(index: Map<string, ArchiveFilename[]>, stem: string, file: ArchiveFilename) {
  const group = index.get(stem);
  if (group) group.push(file);
  else index.set(stem, [file]);
}

function preferredMaterial(files: ArchiveFilename[] | undefined, extensions: string[]) {
  if (!files) return;
  for (const ext of extensions) {
    const matches = files.filter(file => file.ext === ext);
    if (matches.length > 1) throw Error("FANQIE_DOWNLOAD_MATERIALS_AMBIGUOUS");
    if (matches.length) return matches[0].name;
  }
}

function scanRecordings(directory: string, entries: fs.Dirent[], scope: SingerFolder,
  attribution: ScanAttribution, trackIds?: ReadonlySet<string>, expectedStem?: string) {
  const records = archiveFilenames(entries).sort((a, b) => byName(a.name, b.name));
  const expectedKey = expectedStem === undefined ? undefined : key(expectedStem);
  const recordings: (ArchiveFilename & { id: string })[] = [];
  for (const record of records) {
    if (!audioExtensions.has(record.ext) && !encryptedAudioExtensions.has(record.ext)) continue;
    if (expectedKey !== undefined && key(record.stem) !== expectedKey) continue;
    const id = hash([directory, record.name]);
    if (!trackIds || trackIds.has(id)) recordings.push({ ...record, id });
  }
  if (!recordings.length) return [];
  recordings.sort((a, b) => byName(a.stem, b.stem) || Number(b.ext === ".wav") - Number(a.ext === ".wav"));

  // Rebuild material indexes from all names in the directory so scoped reads
  // still detect a new conflicting sidecar for a selected recording.
  const byStem = new Map<string, ArchiveFilename[]>();
  const byArchivePrefix = new Map<string, ArchiveFilename[]>();
  for (const record of records) {
    const stem = key(record.stem);
    indexFilename(byStem, stem, record);
    if (expectedStem !== undefined) continue;
    const suffixStart = record.stem.length - 12;
    if (suffixStart <= 0 || !/^[a-f0-9]{12}$/iu.test(record.stem.slice(suffixStart))) continue;
    // The legacy check matches the normalized prefix, but reads the suffix from
    // the original filename at the length of that prefix.
    const archivePrefix = stem.slice(0, suffixStart);
    if (archivePrefix.length === suffixStart && archivePrefix.endsWith("_"))
      indexFilename(byArchivePrefix, archivePrefix, record);
  }
  const match = (stem: string, extensions: string[], label?: string) => {
    const exact = preferredMaterial(byStem.get(key(stem)), extensions);
    return exact ?? (label ? preferredMaterial(byArchivePrefix.get(key(stem + "_" + label + "_")), extensions) : undefined);
  };
  const savedProofs = new Map<string, ArchiveFilename[]>();
  if (scope.singer.saved?.release.proofRequired || scope.candidates?.some(candidate => candidate.release.proofRequired)) {
    for (const file of archiveFilenames(readArchiveDirectory(path.join(directory, downloadSupportFolders.rights)) ?? []))
      indexFilename(savedProofs, key(file.stem), file);
  }
  const evidence = scope.candidates && attribution.readEvidence(recordings.map(recording => path.join(directory, recording.name)));
  return recordings.map(({ name: audioName, stem, id }): FanqieDownloadTrack => {
    const audioFile = path.join(directory, audioName);
    let archivedAudio: FanqieDownloadFile | undefined;
    let attributionEvidence;
    if (evidence?.has(process.platform === "win32" ? audioFile.toLowerCase() : audioFile)) {
      try {
        archivedAudio = snapshotFile(audioFile);
        attributionEvidence = fanqieArchiveAudioAttribution(evidence, archivedAudio, attribution.accountId);
      } catch { /* The regular material checks report an invalid file. */ }
    }
    const configured = attributionEvidence?.artistId && scope.candidates?.find(singer => singer.artistId === attributionEvidence.artistId);
    const singer = configured ? { name: configured.name, saved: configured } : scope.singer;
    const legacyRecording = expectedStem === undefined && !attributionEvidence
      ? /^(.*)_([AB])_([a-f0-9]{12})$/iu.exec(stem) : null;
    const hasCover = (group?: ArchiveFilename[]) => group?.some(file => coverExtensions.includes(file.ext));
    const exactCover = hasCover(byStem.get(key(stem)));
    // An independent same-stem cover takes precedence over an older shared cover.
    const sharedCover = legacyRecording && (hasCover(byArchivePrefix.get(key(legacyRecording[1] + "_封面_"))) ||
      hasCover(byArchivePrefix.get(key(legacyRecording[1] + "_封面 B_"))));
    const archived = exactCover && sharedCover ? null : legacyRecording;
    const titleStem = archived ? archived[1] + " - " + archived[2].toUpperCase() : stem;
    const formTitle = (/《([^》]+)》/u.exec(titleStem)?.[1] ?? titleStem).trim();
    const baseTitle = (archived?.[1] ?? /^(.*) - [AB](?: \(\d+\))?$/u.exec(formTitle)?.[1])?.trim();
    const profile = singer.saved?.profile;
    const release = singer.saved?.release ?? defaultFanqieDirectoryRelease;
    // The creator site appends the original singer to the catalog name for a cover.
    const catalogTitle = (name: string) => release.originalSinger
      ? name.replace(/\(Cover[^)]*\)/gi, "").trim() + `(Cover ${release.originalSinger})` : name;
    const title = catalogTitle(formTitle);
    const originalTitle = baseTitle && catalogTitle(baseTitle);
    const track: FanqieDownloadTrack = {
      id, folder: scope.folder, audioName, title, singer: singer.name, release,
      ...(formTitle !== title ? { formTitle } : {}),
      ...(originalTitle && originalTitle !== title ? { originalTitle } : {}),
      ...(singer.saved ? { artistId: singer.saved.artistId } : {}),
      ...(profile ? { credits: { lyricist: profile.lyricist, composer: profile.composer, singer: singer.name } } : {}),
      ...(singer.saved?.instrumental ? { instrumental: true as const } : {}),
    };
    const prompt = attributionEvidence?.promptEngine ?? scope.promptEngine;
    if (prompt) attribution.prompts.set(track.id, prompt);
    try {
      const legacyCoverStem = stem + "-封面";
      const legacyCoverIsSong = byStem.get(key(legacyCoverStem))?.some(file =>
        audioExtensions.has(file.ext) || encryptedAudioExtensions.has(file.ext));
      const coverName = match(stem, coverExtensions) ?? (legacyCoverIsSong ? undefined : match(legacyCoverStem, coverExtensions)) ?? (archived &&
        (archived[2].toUpperCase() === "B" ? match(archived[1], coverExtensions, "封面 B") : undefined)) ??
        (archived ? match(archived[1], coverExtensions, "封面") ?? match(stem + "_发布封面", coverExtensions) : undefined);
      // Whether a lyric attachment exists is determined by the matching TXT file, not the artist's local song-type default.
      const lyricsName = match(stem, [".txt"]) ?? (archived ? match(archived[1], [".txt"], "歌词") : undefined);
      const savedProof = release.proofRequired ? preferredMaterial(savedProofs.get(key(stem)), proofExtensions) : undefined;
      const proofName = release.proofRequired ?
        (savedProof ? path.join(downloadSupportFolders.rights, savedProof) : undefined) ??
        match(stem + "_版权证明", proofExtensions) ?? match(stem + " - 版权证明", proofExtensions) ??
        match(stem + "_授权附件", proofExtensions) ?? match(stem, [".pdf"]) ??
        (archived ? match(archived[1], proofExtensions, "授权附件") : undefined) : undefined;
      track.relatedFiles = [audioName, coverName, lyricsName, proofName]
        .filter((file): file is string => typeof file === "string").map(file => path.join(directory, file));
      if (singer.issue) throw Error(singer.issue);
      if (encryptedAudioExtensions.has(path.extname(audioName).toLowerCase())) throw Error("FANQIE_AUDIO_ENCRYPTED_SOURCE");
      if (!formTitle || Array.from(formTitle).length > 50) throw Error("FANQIE_TITLE_INVALID");
      if (release.proofRequired && !proofName)
        throw Error(typeof coverName === "string" ? "FANQIE_DOWNLOAD_PROOF_REQUIRED" : "FANQIE_DOWNLOAD_COVER_REQUIRED");
      if (release.musicType === "cover" && !release.originalSinger) throw Error("FANQIE_DOWNLOAD_ORIGINAL_SINGER_REQUIRED");
      if (release.songAttribute === "multi_version" && !release.originalWorkId) throw Error("FANQIE_DOWNLOAD_ORIGINAL_WORK_REQUIRED");
      const audio = archivedAudio ?? snapshotFile(audioFile);
      const lyrics = lyricsName ? snapshotFile(path.join(directory, lyricsName)) : undefined;
      const proof = proofName ? snapshotFile(path.join(directory, proofName)) : undefined;
      if (audio.bytes < 1 || audio.bytes > 200 * 1024 * 1024) throw Error("FANQIE_AUDIO_FORMAT");
      if (lyrics && lyrics.bytes > 1024 * 1024) throw Error("FANQIE_LYRICS_INVALID");
      if (proof && (proof.bytes < 1 || proof.bytes > 200 * 1024 * 1024)) throw Error("FANQIE_DOWNLOAD_PROOF_INVALID");
      if (typeof coverName !== "string") return { ...track, issue: "FANQIE_DOWNLOAD_COVER_REQUIRED",
        coverRepair: { source: { audio, lyrics, proof }, filename: stem + ".jpg" } };
      const cover = snapshotFile(path.join(directory, coverName));
      if (cover.bytes < 1 || cover.bytes > 10 * 1024 * 1024) throw Error("FANQIE_COVER_FORMAT");
      return { ...track, source: { audio, cover, lyrics, proof } };
    } catch (error) {
      const issue = error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message) ? error.message : "FANQIE_DOWNLOAD_FILE_INVALID";
      return { ...track, issue };
    }
  });
}

export function readFanqieDownloadArchive(
  studio: ScanStudio, raw: unknown,
): FanqieDownloadArchive {
  return scanFanqieDownloadArchive(prepareFanqieDownloadScan(studio, raw), studio.recordCorePerformancePhase?.bind(studio),
    files => readFanqieArchiveAudio(studio.repo, files));
}

function failureCode(error: unknown) {
  return error instanceof Error && /^[A-Z0-9_]{1,100}$/u.test(error.message) ? error.message : "FANQIE_DOWNLOAD_SCAN_FAILED";
}

export function prepareFanqieDownloadScan(studio: ScanStudio, raw: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const request = ArchiveRequest.parse(raw);
  const startedAt = performance.now();
  try {
    const settings = readScanSettings(studio.repo, request.accountId);
    const filename = studio.repo.filename;
    const attributionDatabase = typeof filename === "string" && path.isAbsolute(filename) ? filename : undefined;
    return { request, settings, attributionDatabase, accountSettingsMs: performance.now() - startedAt };
  } catch (error) {
    return { request, settings: { failureCode: failureCode(error) }, accountSettingsMs: performance.now() - startedAt };
  }
}

export type PreparedFanqieDownloadScan = ReturnType<typeof prepareFanqieDownloadScan>;

export function invalidatedFanqieDownloadScan(request: PreparedFanqieDownloadScan["request"],
  code: "FANQIE_DOWNLOADS_CHANGED" | "DOWNLOAD_ROOT_CHANGED"): FanqieDownloadArchive {
  const step = code === "DOWNLOAD_ROOT_CHANGED" ? "download-root" : "account-settings";
  return { items: [], fingerprint: hash({ ...request, failure: code, items: [] }),
    scanDiagnostics: { failureCode: code, stages: [{ step, phase: "error", code }] } };
}

export function scanFanqieDownloadArchive(prepared: PreparedFanqieDownloadScan, reportPhase?: RecordPhase,
  readRegisteredEvidence?: ReadArchiveEvidence): FanqieDownloadArchive {
  const { request: { accountId, scope }, settings, accountSettingsMs } = prepared;
  const targets = scope && ("tracks" in scope ? scope.tracks : [scope]);
  const targetsByFolder = new Map<string, Set<string>>();
  for (const target of targets ?? []) {
    const ids = targetsByFolder.get(target.folder) ?? new Set<string>();
    ids.add(target.id);
    targetsByFolder.set(target.folder, ids);
  }
  const items: FanqieDownloadTrack[] = [];
  const diagnostics: FanqieDownloadScanDiagnostics = { stages: [] };
  const counts: FanqieDownloadScanCounts = {};
  let root: string | undefined, accountDirectory: string | undefined;
  let attributionDb: Database.Database | undefined;
  const readEvidence: ReadArchiveEvidence = readRegisteredEvidence ?? (files => {
    if (!prepared.attributionDatabase || !files.length) return new Map();
    // The worker opens a read-only handle and requests only the paths discovered in this scan.
    attributionDb ??= new Database(prepared.attributionDatabase, { readonly: true, fileMustExist: true, timeout: 2000 });
    const find = attributionDb.prepare('SELECT data FROM settings WHERE id IN (SELECT value FROM json_each(?))');
    return readFanqieArchiveAudio({ settingsByIds: ids => {
      const rows = find.all(JSON.stringify(ids)) as { data: string }[];
      return rows.map(row => JSON.parse(row.data));
    } }, files);
  });
  let activeStep: FanqieDownloadScanStage["step"] = "account-settings";
  let phaseStartedAt: number | undefined;
  const record = (step: FanqieDownloadScanStage["step"], phase: FanqieDownloadScanStage["phase"], code?: string) => {
    if (phase === "begin") {
      phaseStartedAt = performance.now();
    } else if (activeStep === step && phaseStartedAt !== undefined) {
      reportPhase?.(`fanqie.downloadScan.${step}`, phaseStartedAt,
        step === "audio-files" ? counts.audioCandidateCount ?? 0 : undefined);
      phaseStartedAt = undefined;
    }
    activeStep = step;
    diagnostics.stages.push({ step, phase, counts: { ...counts,
      ...(counts.issueCounts ? { issueCounts: { ...counts.issueCounts } } : {}) }, ...(code ? { code } : {}) });
  };
  const summarizeIssues = (rows: FanqieDownloadTrack[]) => rows.reduce<Record<string, number>>((result, item) => {
    if (item.issue) result[item.issue] = (result[item.issue] ?? 0) + 1;
    return result;
  }, {});
  try {
    record("account-settings", "begin");
    phaseStartedAt = performance.now() - accountSettingsMs;
    if ("failureCode" in settings) throw Error(settings.failureCode);
    const { accountName, accountParts, prefix, otherPrefixes, singers, downloadRoot } = settings;
    accountDirectory = accountParts.join("/");
    counts.configuredArtistCount = singers.length;
    record("account-settings", "ok");

    record("download-root", "begin");
    root = resolveConfiguredDownloadArchiveRoot(downloadRoot) ?? undefined;
    if (!root) throw Error("DOWNLOAD_ROOT_REQUIRED");
    record("download-root", "ok");

    record("root-enumeration", "begin");
    let directories: fs.Dirent[];
    try { directories = fs.readdirSync(root, { withFileTypes: true }); }
    catch { throw Error("DOWNLOAD_ROOT_UNAVAILABLE"); }
    counts.rootEntryCount = directories.length;
    record("root-enumeration", "ok");

    record("account-folders", "begin");
    const accountDirectories = directories.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() &&
      key(entry.name).startsWith(key(prefix)) &&
      !otherPrefixes.some(row => row.prefix.length > prefix.length && key(entry.name).startsWith(row.prefix)));
    let stagedEntries;
    try {
      if (physicalArchiveDirectory(path.join(root, accountParts[0])))
        stagedEntries = readArchiveDirectory(path.join(root, ...accountParts));
    } catch { throw Error("DOWNLOAD_FOLDER_UNAVAILABLE"); }
    counts.accountDirectoryCount = accountDirectories.length + Number(stagedEntries !== undefined);
    if (!counts.accountDirectoryCount) throw Error("FANQIE_DOWNLOAD_ACCOUNT_FOLDER_NOT_FOUND");
    record("account-folders", "ok");

    record("artist-folders", "begin");
    const recognizedFolders: SingerFolder[] = [];
    const unmatchedArtistFolders: string[] = [];
    for (const entry of accountDirectories.sort((a, b) => byName(a.name, b.name))) {
      if (targets && !targetsByFolder.has(entry.name)) continue;
      const singer = singerForFolder(entry.name, entry.name.normalize("NFC").slice(prefix.length), singers);
      if (!singer) {
        unmatchedArtistFolders.push(entry.name);
        continue;
      }
      const configured = singer.saved;
      const isConfigured = configured && [configured.folder, configured.folder + "_B"].some(name => key(name) === key(entry.name));
      const promptEngine = isConfigured ? configured.promptEngine :
        downloadPromptFromFolder(entry.name, accountName, singer.name);
      recognizedFolders.push({ folder: entry.name, singer, promptEngine });
    }
    for (const entry of (stagedEntries ?? []).sort((a, b) => byName(a.name, b.name))) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const folder = accountDirectory + "/" + entry.name;
      if (targets && !targetsByFolder.has(folder)) continue;
      const candidates = singers.filter(singer => key(publicationDirectoryPart(singer.name)) === key(entry.name));
      const singer = identifySinger(candidates);
      if (!singer) {
        unmatchedArtistFolders.push(folder);
        continue;
      }
      const lead = candidates[0];
      const promptEngine = candidates.every(candidate => candidate.promptEngine === lead.promptEngine) ? lead.promptEngine : undefined;
      recognizedFolders.push({ folder, singer, candidates, promptEngine });
    }
    counts.matchedArtistDirectoryCount = recognizedFolders.length;
    counts.unmatchedArtistDirectoryCount = unmatchedArtistFolders.length;
    if (unmatchedArtistFolders.length) counts.unmatchedArtistFolders = unmatchedArtistFolders;
    if (!recognizedFolders.length) throw Error(scope ? "FANQIE_DOWNLOADS_CHANGED" : "FANQIE_DOWNLOAD_ARTIST_FOLDER_NOT_RECOGNIZED");
    record("artist-folders", "ok");

    record("audio-files", "begin");
    const prompts = new Map<string, string>();
    for (const folder of recognizedFolders) {
      for (const track of scanFolder(root, folder, { accountId, readEvidence, prompts }, targetsByFolder.get(folder.folder))) {
        counts.audioCandidateCount = (counts.audioCandidateCount ?? 0) + 1;
        items.push(track);
      }
      counts.scannedArtistDirectoryCount = (counts.scannedArtistDirectoryCount ?? 0) + 1;
    }
    counts.candidateCount = items.length;
    if (targets && items.length !== targets.length) throw Error("FANQIE_DOWNLOADS_CHANGED");
    if (!items.length) throw Error("FANQIE_DOWNLOAD_AUDIO_NOT_FOUND");
    record("audio-files", "ok");

    record("material-validation", "begin");
    counts.readyCount = items.filter(item => !item.issue && !!item.source).length;
    counts.issueCounts = summarizeIssues(items);
    record("material-validation", "ok");
    record("result", "ok");
    // The display metadata does not change existing material fingerprints or recovery checks.
    const promptEngines = Object.fromEntries(items.flatMap(item => {
      const name = prompts.get(item.id);
      return name ? [[item.id, name]] : [];
    }));
    return { root, accountDirectory, items, fingerprint: hash({ accountId, root, items }), promptEngines, scanDiagnostics: diagnostics };
  } catch (error) {
    const code = failureCode(error);
    diagnostics.failureCode = code;
    counts.candidateCount = items.length;
    counts.readyCount = items.filter(item => !item.issue && !!item.source).length;
    counts.issueCounts = summarizeIssues(items);
    record(activeStep, "error", code);
    return { root, accountDirectory, items, fingerprint: hash({ accountId, scope, failure: code, items }), scanDiagnostics: diagnostics };
  } finally {
    attributionDb?.close();
  }
}

function readScanSettings(repo: Studio["repo"], accountId: string) {
  const account = repo.maybe("accounts", accountId);
  if (!account || account.provider !== "fanqie" || !account.name?.trim()) throw Error("FANQIE_DOWNLOAD_ACCOUNT_REQUIRED");
  const prefix = downloadAccountPart(account.name) + "_";
  const accountParts = fanqieArchiveParts(account.name);
  const accounts = repo.all("accounts").filter(row => row.id !== accountId && row.name?.trim());
  const otherPrefixes = accounts.map(row => ({ prefix: key(downloadAccountPart(row.name)) + "_", fanqie: row.provider === "fanqie" }));
  if (otherPrefixes.some(row => row.fanqie && row.prefix === key(prefix)) ||
      accounts.some(row => row.provider === "fanqie" && key(publicationDirectoryPart(row.name)) === key(accountParts[1])))
    throw Error("FANQIE_DOWNLOAD_ACCOUNT_AMBIGUOUS");
  const singers: Singer[] = repo.accountLocalArtistsByAccount(accountId).flatMap(row => {
    const profile: ArtistProfile | undefined = row.profile;
    const prompt = row.promptTemplateId ? repo.maybe("promptTemplates", row.promptTemplateId)?.name : undefined;
    const originalSinger = row.musicType === "cover" ? fanqieOriginalSingerSchema.safeParse(row.originalSinger).data : undefined;
    const originalWorkId = row.songAttribute === "multi_version" ? fanqieOriginalWorkIdSchema.safeParse(row.originalWorkId).data : undefined;
    const release: FanqieDirectoryRelease = {
      musicType: artistMusicTypeSchema.safeParse(row.musicType).data ?? defaultFanqieDirectoryRelease.musicType,
      songAttribute: artistSongAttributeSchema.safeParse(row.songAttribute).data ?? defaultFanqieDirectoryRelease.songAttribute,
      ai: typeof row.isAiWork === "boolean" ? row.isAiWork : defaultFanqieDirectoryRelease.ai,
      proofRequired: row.hasCopyrightProof === true,
      ...(originalSinger ? { originalSinger } : {}),
      ...(originalWorkId ? { originalWorkId } : {}),
      ...(profile?.contractMode ? { contractMode: profile.contractMode === "non_exclusive" ? "nonexclusive" as const : "exclusive" as const } : {}),
    };
    const names: string[] = [profile?.singer ?? row.name, row.secondSinger?.name].filter(name => typeof name === "string" && name.trim());
    return [...new Set(names)].map(name => ({
      name: name.trim(), part: downloadSingerPart(name), artistId: row.id, profile,
      instrumental: artistSongType(row.defaults) === "instrumental", folder: downloadFolderName(account.name, name, prompt),
      promptEngine: prompt, release,
    }));
  });
  return { accountName: account.name, accountParts, prefix, otherPrefixes, singers, downloadRoot: readDownloadArchiveRootConfiguration(repo) };
}
