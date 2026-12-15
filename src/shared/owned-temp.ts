import fs from "node:fs";
import path from "node:path";

export const ownedTemporaryKinds = {
  "managed-import": { scope: "staging", payload: /^asset$/u },
  "plan-pule": { scope: "staging", payload: /^audio_[AB]\.(?:mp3|wav|flac|ogg|m4a)$/u },
  "app-update-delta": {
    scope: "runtime",
    payload: /^(?:RELEASES|RainfallStudioClient-\d+\.\d+\.\d+(?:-preview\d+)?-delta\.nupkg)$/u,
  },
} as const;

export type OwnedTemporaryKind = keyof typeof ownedTemporaryKinds;
export const ownershipMarker = ".rainfall-owned-temp.json";

type Owner = {
  version: 1;
  kind: OwnedTemporaryKind;
  directory: string;
  parentIdentity: string;
  directoryIdentity: string;
  createdAt: number;
  ownerPid: number;
};

type FileSnapshot = { name: string; identity: string; bytes: number; modifiedAt: number };
type OwnedSnapshot = {
  directory: string;
  parent: string;
  owner: Owner;
  marker: FileSnapshot;
  payload: FileSnapshot[];
  feedIdentity?: string;
  lastModifiedAt: number;
  bytes: number;
};

type Stats = fs.BigIntStats;
const identity = (stat: Stats) => [stat.dev, stat.ino].join(":");
const fileIdentity = (stat: Stats) =>
  [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(":");
const readStat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });

/** Check every path component so even a linked parent cannot escape the managed root. */
export function ownedDirectoryIdentity(directory: string) {
  if (!path.isAbsolute(directory)) return undefined;
  let id: string | undefined;
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    const state = readStat(current);
    if (!state?.isDirectory() || state.isSymbolicLink() || state.ino === 0n) return undefined;
    id ??= identity(state);
    if (current === path.dirname(current)) return id;
  }
}

export function ownedTemporaryProcessIsActive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function plainFile(directory: string, name: string): FileSnapshot | undefined {
  const state = readStat(path.join(directory, name));
  if (!state?.isFile() || state.isSymbolicLink() || state.ino === 0n || state.nlink !== 1n) return;
  return { name, identity: fileIdentity(state), bytes: Number(state.size), modifiedAt: Number(state.mtimeMs) };
}

function namesFor(directory: string, kind: OwnedTemporaryKind) {
  const name = path.basename(directory);
  return name.startsWith(kind + "-") && /^[a-zA-Z0-9]{6}$/u.test(name.slice(kind.length + 1));
}

export function inspectOwnedTemporaryDirectory(directory: string, kind: OwnedTemporaryKind): OwnedSnapshot | undefined {
  if (!namesFor(directory, kind)) return;
  const parent = path.dirname(directory);
  const parentIdentity = ownedDirectoryIdentity(parent);
  const directoryIdentity = ownedDirectoryIdentity(directory);
  if (!parentIdentity || !directoryIdentity) return;
  const marker = plainFile(directory, ownershipMarker);
  if (!marker || marker.bytes > 1024) return;
  let owner: Partial<Owner>;
  try {
    owner = JSON.parse(fs.readFileSync(path.join(directory, ownershipMarker), "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  if (!owner || owner.version !== 1 || owner.kind !== kind || owner.directory !== path.basename(directory) ||
      owner.parentIdentity !== parentIdentity || owner.directoryIdentity !== directoryIdentity ||
      !Number.isSafeInteger(owner.createdAt) || (owner.createdAt ?? 0) <= 0 ||
      !Number.isSafeInteger(owner.ownerPid) || (owner.ownerPid ?? 0) <= 0 || (owner.ownerPid ?? 0) > 0x7fffffff ||
      plainFile(directory, ownershipMarker)?.identity !== marker.identity) return;
  const payload: FileSnapshot[] = [];
  const contents = fs.readdirSync(directory).filter(name => name !== ownershipMarker);
  const hasFeed = kind === "app-update-delta" && contents.includes("feed");
  const feed = path.join(directory, "feed");
  const feedIdentity = hasFeed ? ownedDirectoryIdentity(feed) : undefined;
  if (hasFeed && (!feedIdentity || contents.length !== 1)) return;
  // The sidecar stays outside the update feed; Squirrel expects only its own files there.
  const names = hasFeed ? fs.readdirSync(feed) : contents;
  if (names.length > 32) return;
  for (const name of names.sort()) {
    if (!ownedTemporaryKinds[kind].payload.test(name)) return;
    const file = plainFile(directory, hasFeed ? path.join("feed", name) : name);
    if (!file) return;
    payload.push(file);
  }
  return {
    directory, parent, owner: owner as Owner, marker, payload, feedIdentity,
    lastModifiedAt: Math.max(owner.createdAt!, marker.modifiedAt, ...payload.map(file => file.modifiedAt)),
    bytes: payload.reduce((total, file) => total + file.bytes, 0),
  };
}

export function removeOwnedTemporaryDirectory(snapshot: OwnedSnapshot) {
  const { directory, parent, owner, marker, payload, feedIdentity } = snapshot;
  const current = inspectOwnedTemporaryDirectory(directory, owner.kind);
  if (!current || current.marker.identity !== marker.identity || current.feedIdentity !== feedIdentity ||
      current.payload.length !== payload.length ||
      current.payload.some((file, index) => file.name !== payload[index].name || file.identity !== payload[index].identity)) return false;
  // Do not recursively remove unknown content. Leave the marker until every payload file is gone.
  const stillOwnsDirectories = () => ownedDirectoryIdentity(parent) === owner.parentIdentity &&
    ownedDirectoryIdentity(directory) === owner.directoryIdentity &&
    (!feedIdentity || ownedDirectoryIdentity(path.join(directory, "feed")) === feedIdentity);
  for (const file of payload) {
    if (!stillOwnsDirectories() || plainFile(directory, file.name)?.identity !== file.identity) return false;
    fs.unlinkSync(path.join(directory, file.name));
  }
  if (feedIdentity) {
    if (!stillOwnsDirectories()) return false;
    fs.rmdirSync(path.join(directory, "feed"));
  }
  if (ownedDirectoryIdentity(directory) !== owner.directoryIdentity ||
      plainFile(directory, ownershipMarker)?.identity !== marker.identity ||
      fs.readdirSync(directory).length !== 1) return false;
  fs.unlinkSync(path.join(directory, ownershipMarker));
  fs.rmdirSync(directory);
  return true;
}

export async function createOwnedTemporaryDirectory(parent: string, kind: OwnedTemporaryKind) {
  if (!path.isAbsolute(parent)) throw Error("OWNED_TEMP_INVALID_PATH");
  parent = path.resolve(parent);
  // Check existing ancestors before creating anything beneath them.
  for (let ancestor = parent; ; ancestor = path.dirname(ancestor)) {
    if (!readStat(ancestor)) continue;
    if (!ownedDirectoryIdentity(ancestor)) throw Error("OWNED_TEMP_INVALID_PATH");
    break;
  }
  await fs.promises.mkdir(parent, { recursive: true });
  const parentIdentity = ownedDirectoryIdentity(parent);
  if (!parentIdentity) throw Error("OWNED_TEMP_INVALID_PATH");
  const directory = await fs.promises.mkdtemp(path.join(parent, kind + "-"));
  const directoryIdentity = ownedDirectoryIdentity(directory);
  if (!directoryIdentity || ownedDirectoryIdentity(parent) !== parentIdentity) throw Error("OWNED_TEMP_PATH_CHANGED");
  const owner: Owner = {
    version: 1, kind, directory: path.basename(directory), parentIdentity, directoryIdentity, createdAt: Date.now(), ownerPid: process.pid,
  };
  const markerPath = path.join(directory, ownershipMarker);
  try {
    await fs.promises.writeFile(markerPath, JSON.stringify(owner), { flag: "wx", mode: 0o600, flush: true });
  } catch (error) {
    if (ownedDirectoryIdentity(directory) === directoryIdentity) await fs.promises.rmdir(directory).catch(() => undefined);
    throw error;
  }
  const dispose = async () => {
    const snapshot = inspectOwnedTemporaryDirectory(directory, kind);
    if (!snapshot || snapshot.owner.directoryIdentity !== directoryIdentity ||
        snapshot.owner.parentIdentity !== parentIdentity || snapshot.owner.ownerPid !== owner.ownerPid ||
        snapshot.owner.createdAt !== owner.createdAt) return;
    removeOwnedTemporaryDirectory(snapshot);
  };
  return { directory, dispose };
}
