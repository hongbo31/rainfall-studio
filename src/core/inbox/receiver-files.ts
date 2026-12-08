import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const maxPackageBytes = 1024 * 1024;
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

function ancestors(target: string) {
  const absolute = path.resolve(target), root = path.parse(absolute).root;
  let current = root;
  return absolute.slice(root.length).split(path.sep).filter(Boolean).map(part => current = path.join(current, part));
}

export function assertInboxPath(target: string) {
  for (const current of ancestors(target)) {
    const info = fs.lstatSync(current, { throwIfNoEntry: false });
    if (info?.isSymbolicLink()) throw Error("INBOX_LINK_REJECTED");
  }
}

async function lstat(file: string) {
  try { return await fs.promises.lstat(file, { bigint: true }); }
  catch (error) { if (!isMissing(error)) throw error; }
}

const directoryIdentity = (info: fs.BigIntStats) => `${info.dev}:${info.ino}:${info.birthtimeNs}`;
const fileIdentity = (info: fs.BigIntStats) => `${directoryIdentity(info)}:${info.size}:${info.nlink}:${info.mtimeNs}:${info.ctimeNs}`;
const stamp = (info: fs.BigIntStats | undefined) => info && fileIdentity(info);
type Directory = { path: string; identity: string };
type PinnedFile = { bytes: Buffer; identity: string };
type AssertCurrent = () => void;

export async function openInboxDirectory(folder: string): Promise<Directory> {
  assertInboxPath(folder);
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })) fs.mkdirSync(folder, { recursive: true });
  assertInboxPath(folder);
  const info = fs.lstatSync(folder, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error("INBOX_DIRECTORY_REJECTED");
  return { path: folder, identity: directoryIdentity(info) };
}

async function checkReadFolder(directory: Directory) {
  const info = await Promise.all(ancestors(directory.path).map(lstat));
  if (info.some(row => row?.isSymbolicLink())) throw Error("INBOX_LINK_REJECTED");
  const leaf = info.at(-1);
  if (!leaf?.isDirectory() || directoryIdentity(leaf) !== directory.identity) throw Error("INBOX_DIRECTORY_CHANGED");
}

function assertFolder(directory: Directory) {
  assertInboxPath(directory.path);
  const info = fs.lstatSync(directory.path, { bigint: true, throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink() || directoryIdentity(info) !== directory.identity)
    throw Error("INBOX_DIRECTORY_CHANGED");
}

// File handles pin the bytes while asynchronous reads run. The same identity
// is checked again immediately before the writer commits and before archival.
async function readPinned(directory: Directory, file: string, before: fs.BigIntStats, maxBytes: number): Promise<PinnedFile> {
  if (before.isSymbolicLink()) throw Error("INBOX_LINK_REJECTED");
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(maxBytes)) throw Error("INBOX_FILE_REJECTED");
  const fd = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    await checkReadFolder(directory);
    const pinned = await fd.stat({ bigint: true });
    if (!pinned.isFile() || fileIdentity(pinned) !== fileIdentity(before)) throw Error("INBOX_FILE_CHANGED");
    const bytes = Buffer.alloc(Number(pinned.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw Error("INBOX_FILE_CHANGED");
      offset += bytesRead;
    }
    const after = await fd.stat({ bigint: true });
    if (fileIdentity(after) !== fileIdentity(pinned)) throw Error("INBOX_FILE_CHANGED");
    return { bytes, identity: fileIdentity(after) };
  } finally { await fd.close(); }
}

export async function readInboxPackage(directory: Directory, file: string) {
  const info = await lstat(file);
  if (!info) throw Error("INBOX_FILE_CHANGED");
  return readPinned(directory, file, info, maxPackageBytes);
}

export function assertPackageCurrent(directory: Directory, file: string, expected: PinnedFile) {
  assertFolder(directory);
  const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!info?.isFile() || info.isSymbolicLink() || fileIdentity(info) !== expected.identity)
    throw Error("INBOX_FILE_CHANGED");
}

export async function writeInboxJson(directory: Directory, name: string, value: unknown, assertCurrent: AssertCurrent) {
  const target = path.join(directory.path, name);
  const expected = Buffer.from(JSON.stringify(value, null, 2));
  const before = await lstat(target);
  if (before) {
    if (before.isSymbolicLink()) throw Error("INBOX_LINK_REJECTED");
    if (!before.isFile() || before.nlink !== 1n) throw Error("INBOX_FILE_REJECTED");
    if (before.size === BigInt(expected.length)) {
      const disk = await readPinned(directory, target, before, expected.length);
      assertCurrent();
      if (disk.bytes.equals(expected)) return;
    }
  }

  const temporary = path.join(directory.path, `${randomUUID()}.partial`);
  assertCurrent();
  assertFolder(directory);
  const fd = await fs.promises.open(temporary, "wx", 0o600);
  let owned: string | undefined;
  let prepared: string;
  try {
    try {
      owned = directoryIdentity(await fd.stat({ bigint: true }));
      assertCurrent();
      assertFolder(directory);
      await fd.writeFile(expected);
      await fd.sync();
      prepared = fileIdentity(await fd.stat({ bigint: true }));
    } finally { await fd.close(); }
    assertCurrent();
    assertFolder(directory);
    const current = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (stamp(current) !== stamp(before)) throw Error("INBOX_FILE_CHANGED");
    const staged = fs.lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
    if (!staged?.isFile() || staged.nlink !== 1n || fileIdentity(staged) !== prepared)
      throw Error("INBOX_FILE_CHANGED");
    fs.renameSync(temporary, target);
    owned = undefined;
  } finally {
    if (owned) {
      // Only remove the inode created by this call in a still-owned directory.
      try {
        assertFolder(directory);
        const staged = fs.lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
        if (staged?.isFile() && staged.nlink === 1n && directoryIdentity(staged) === owned)
          fs.unlinkSync(temporary);
      } catch { /* The directory or staging file changed after it was opened. */ }
    }
  }
}

export async function archiveInboxPackage(incoming: Directory, file: string, archive: Directory,
  digest: string, source: PinnedFile, assertCurrent: AssertCurrent) {
  const target = path.join(archive.path, digest + "-" + path.basename(file));
  const before = await lstat(target);
  if (before) {
    const prior = await readPinned(archive, target, before, maxPackageBytes);
    if (!prior.bytes.equals(source.bytes)) throw Error("INBOX_ARCHIVE_CONFLICT");
  }
  assertCurrent();
  assertPackageCurrent(incoming, file, source);
  assertFolder(archive);
  if (stamp(fs.lstatSync(target, { bigint: true, throwIfNoEntry: false })) !== stamp(before))
    throw Error("INBOX_ARCHIVE_CONFLICT");
  if (before) fs.unlinkSync(file);
  else fs.renameSync(file, target);
}

export function quarantineInboxEntry(incoming: Directory, file: string, rejected: Directory, id: string, assertCurrent: AssertCurrent) {
  assertCurrent();
  assertFolder(incoming);
  assertFolder(rejected);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry || (!entry.isFile() && !entry.isSymbolicLink())) return false;
  // The leaf may itself be a junction. Move its directory entry without opening it.
  fs.renameSync(file, path.join(rejected.path, id + "-" + path.basename(file)));
  return true;
}
