import fs from "node:fs";
import * as files from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import { assertInboxPath } from "./receiver";
import { renameExclusive, renameExclusiveAsync } from "./dot-rename-exclusive";
import { acceptableLinkCount, acceptableLinkCountAsync } from "./dot-volume-policy";
export const sha = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
export function directory(folder: string) {
  assertInboxPath(folder);
  fs.mkdirSync(folder, { recursive: true });
  assertInboxPath(folder);
  if (!fs.lstatSync(folder).isDirectory())
    throw Error("DELIVERY_DIRECTORY_REQUIRED");
}
/** Pin and bound every read. Hashes, not the arrival of READY, establish that sync completed. */
export function read(file: string, max: number) {
  assertInboxPath(file);
  const before = fs.lstatSync(file);
  if (!before.isFile() || !acceptableLinkCount(before, file))
    throw Error("DELIVERY_FILE_REJECTED");
  if (before.size > max) throw Error("DELIVERY_FILE_LIMIT");
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
  );
  try {
    const pinned = fs.fstatSync(fd);
    if (
      !pinned.isFile() ||
      !acceptableLinkCount(pinned, file) ||
      pinned.ino !== before.ino ||
      pinned.dev !== before.dev ||
      pinned.size !== before.size
    )
      throw Error("DELIVERY_FILE_CHANGED");
    const bytes = Buffer.alloc(pinned.size + 1),
      length = fs.readSync(fd, bytes, 0, bytes.length, 0),
      after = fs.fstatSync(fd);
    if (
      length !== pinned.size ||
      after.size !== pinned.size ||
      after.mtimeMs !== pinned.mtimeMs ||
      after.ctimeMs !== pinned.ctimeMs ||
      after.nlink !== pinned.nlink
    )
      throw Error("DELIVERY_FILE_CHANGED");
    assertInboxPath(file);
    return bytes.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}
export function json(bytes: Buffer) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw Error("DELIVERY_JSON_INVALID");
  }
}
export function writeJson(
  root: string,
  name: string,
  value: unknown,
  exclusive = false,
) {
  directory(root);
  const dest = path.join(root, name);
  assertInboxPath(dest);
  if (fs.existsSync(dest)) {
    const stat = fs.lstatSync(dest);
    if (!stat.isFile() || stat.nlink !== 1)
      throw Error("DELIVERY_FILE_REJECTED");
  }
  const temporary = path.join(root, randomUUID() + ".partial"),
    fd = fs.openSync(temporary, "wx");
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    assertInboxPath(dest);
    if (exclusive) renameExclusive(temporary, dest);
    else fs.renameSync(temporary, dest);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
export async function statDeliveryPath(file: string) {
  try { return await files.lstat(file); }
  catch (error) { if (!missing(error)) throw error; }
}

export async function assertDeliveryPath(target: string) {
  const absolute = path.resolve(target), root = path.parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    if ((await statDeliveryPath(current))?.isSymbolicLink()) throw Error("INBOX_LINK_REJECTED");
  }
}

export async function directoryAsync(folder: string) {
  await assertDeliveryPath(folder);
  await files.mkdir(folder, { recursive: true });
  await assertDeliveryPath(folder);
  if (!(await files.lstat(folder)).isDirectory()) throw Error("DELIVERY_DIRECTORY_REQUIRED");
}

const sameDataIdentity = (first: fs.Stats, next: fs.Stats) =>
  next.isFile() && first.dev === next.dev && first.ino === next.ino &&
  first.birthtimeMs === next.birthtimeMs && first.size === next.size &&
  first.mtimeMs === next.mtimeMs && first.ctimeMs === next.ctimeMs && first.nlink === next.nlink;

export async function readAsync(file: string, max: number) {
  await assertDeliveryPath(file);
  const before = await files.lstat(file);
  if (!before.isFile() || !await acceptableLinkCountAsync(before, file))
    throw Error("DELIVERY_FILE_REJECTED");
  if (before.size > max) throw Error("DELIVERY_FILE_LIMIT");
  const handle = await files.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const pinned = await handle.stat();
    if (!sameDataIdentity(before, pinned)) throw Error("DELIVERY_FILE_CHANGED");
    const bytes = Buffer.alloc(pinned.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== pinned.size || !sameDataIdentity(pinned, await handle.stat()))
      throw Error("DELIVERY_FILE_CHANGED");
    await assertDeliveryPath(file);
    if (!sameDataIdentity(pinned, await files.lstat(file))) throw Error("DELIVERY_FILE_CHANGED");
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

const sameEntry = (first: fs.Stats, current: fs.Stats) =>
  first.dev === current.dev && first.ino === current.ino && first.birthtimeMs === current.birthtimeMs;

/** Remove only the temporary file created by this attempt. */
export async function removeOwnedFile(file: string, original: fs.Stats) {
  await assertDeliveryPath(path.dirname(file));
  const current = await statDeliveryPath(file);
  if (current?.isFile() && sameEntry(original, current)) {
    try { await files.unlink(file); } catch (error) { if (!missing(error)) throw error; }
  }
}

export async function writeFileDurably(file: string, bytes: Buffer, check = () => {}) {
  const parent = path.dirname(file);
  await assertDeliveryPath(file);
  const directory = await files.lstat(parent);
  if (!directory.isDirectory()) throw Error("DELIVERY_DIRECTORY_REQUIRED");
  check();
  const handle = await files.open(file, "wx", 0o600);
  let created: fs.Stats | undefined;
  try {
    created = await handle.stat();
    await assertDeliveryPath(file);
    if (!sameEntry(directory, await files.lstat(parent)) ||
        !sameEntry(created, await files.lstat(file))) throw Error("DELIVERY_FILE_CHANGED");
    check();
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    await handle.close();
    if (created) await removeOwnedFile(file, created).catch(() => {});
    throw error;
  }
  await handle.close();
  return created;
}

export async function publishBytesAsync(root: string, name: string, bytes: Buffer,
  { exclusive = false, check = () => {} }: { exclusive?: boolean; check?: () => void } = {},
) {
  check();
  await directoryAsync(root);
  const dest = path.join(root, name), temporary = path.join(root, randomUUID() + ".partial");
  await assertDeliveryPath(dest);
  const before = await statDeliveryPath(dest);
  if (before && (!before.isFile() || before.nlink !== 1)) throw Error("DELIVERY_FILE_REJECTED");
  const rootIdentity = await files.lstat(root);
  const staged = await writeFileDurably(temporary, bytes, check);
  try {
    await assertDeliveryPath(dest);
    await assertDeliveryPath(temporary);
    if (!sameEntry(rootIdentity, await files.lstat(root)) ||
        !sameEntry(staged, await files.lstat(temporary))) throw Error("DELIVERY_FILE_CHANGED");
    if (!exclusive) {
      const current = await statDeliveryPath(dest);
      if (current && (!current.isFile() || current.nlink !== 1)) throw Error("DELIVERY_FILE_REJECTED");
    }
    check();
    if (exclusive) await renameExclusiveAsync(temporary, dest);
    else await files.rename(temporary, dest);
  } finally { await removeOwnedFile(temporary, staged); }
}

export const writeJsonAsync = (root: string, name: string, value: unknown,
  options?: Parameters<typeof publishBytesAsync>[3]) =>
  publishBytesAsync(root, name, Buffer.from(JSON.stringify(value, null, 2), "utf8"), options);
