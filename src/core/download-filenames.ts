import fs from "node:fs";
import path from "node:path";

const pathKey = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
const existed = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === "EEXIST";
const invalidFolderCharacter = /[<>:"/\\|?*\u0000-\u001f]/u;
const windowsDeviceName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\.|$)/iu;
export const downloadSupportFolders = { certificate: "原创证书", rights: "授权附件", video: "视频" } as const;
export const fanqieArchiveDirectory = "番茄音乐";
export const neteaseArchiveDirectory = "网易云音乐";
export const miguArchiveDirectory = "咪咕音乐";

export function safeDownloadLabel(value: string, fallback: string, limit = 55) {
  const cleaned = value.normalize("NFC").trim().replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-");
  return cleaned.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "").replace(/[. ]+$/u, "") || fallback;
}

export function publicationDirectoryPart(value: string) {
  const name = safeDownloadLabel(value, "未命名");
  return windowsDeviceName.test(name) ? "_" + name : name;
}

export function fanqieArchiveParts(accountName: string) {
  return [fanqieArchiveDirectory, publicationDirectoryPart(accountName)];
}

export function miguArchiveParts(accountName: string, templateName: string) {
  return [miguArchiveDirectory, publicationDirectoryPart(accountName), publicationDirectoryPart(templateName)];
}

export function isDownloadFolderPart(name: string) {
  return !!name && name !== "." && name !== ".." && !invalidFolderCharacter.test(name);
}

export function songDownloadCollisionStem(folder: string) {
  return /^(.+) \((?:[2-9]|[1-9]\d+)\)$/u.exec(folder)?.[1];
}
function isPhysicalDirectory(directory: string) {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  return info?.isDirectory() && !info.isSymbolicLink() && pathKey(fs.realpathSync.native(directory)) === pathKey(directory);
}

export function ensureDownloadSubfolder(parent: string, name: string) {
  if (!isDownloadFolderPart(name)) throw Error("DOWNLOAD_FOLDER_INVALID");
  const directory = path.join(parent, name);
  if (isPhysicalDirectory(directory)) return directory;
  try { fs.mkdirSync(directory); }
  catch (error) { if (!existed(error)) throw error; }
  if (!isPhysicalDirectory(directory)) throw Error("DOWNLOAD_FOLDER_INVALID");
  return directory;
}

export type DownloadFileSnapshot = { file: string; bytes: number; identity: string };

export function snapshotDownloadFile(file: string): DownloadFileSnapshot {
  const info = fs.lstatSync(file, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink() || pathKey(fs.realpathSync.native(file)) !== pathKey(file))
    throw Error("FANQIE_DOWNLOAD_FILE_INVALID");
  const identity = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":");
  return { file, bytes: Number(info.size), identity };
}
