import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { Net } from "electron";
import { fingerprintSquirrelPayload } from "../shared/squirrel-update-payload.mjs";
import type { UpdateByteProgress } from "./app-updater";

const INDEX_FILE = "rainfall-update-delta.json";
const RELEASES_FILE = "RELEASES";
const MAX_INDEX_BYTES = 16 * 1024;
const MAX_RELEASES_BYTES = 64 * 1024;
const MAIN_GITHUB_ORIGIN = "https://github.com";
const GITHUB_ASSET_HOSTS = new Set([
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const MAX_REDIRECT_LOCATION_LENGTH = 8192;
const PREPARATION_TIMEOUT_MS = 55_000;
const DELTA_DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
const INDEX_TIMEOUT_MS = 5_000;
const RELEASES_TIMEOUT_MS = 8_000;
const MAX_DELTA_CHAIN = 32;

export interface PrepareAppUpdateDeltaOptions {
  feedUrl: string;
  currentVersion: string;
  packagesDirectory: string;
  temporaryRoot: string;
  fetch: typeof globalThis.fetch;
  onDownloadProgress?: UpdateByteProgress;
}

export interface PreparedAppUpdateDelta {
  url: string;
  dispose(): Promise<void>;
}

type Version = {
  text: string;
  major: number;
  minor: number;
  patch: number;
  preview?: number;
  packageStem: string;
};

type PackageFile = { name: string; size: number };
type FullRelease = PackageFile & { sha1: string };
type PayloadFingerprint = { sha256: string; size: number; files: number };
type DeltaIndex = {
  baseVersion: Version;
  targetVersion: Version;
  base: PackageFile & { sha1?: string; sha256: string; payload?: PayloadFingerprint };
  full: FullRelease;
  delta: FullRelease & { sha256: string };
};
type DeltaStep = { feed: URL; index: DeltaIndex };

function invalidDelta(): never {
  throw new Error("Invalid Windows differential update");
}

function parseVersion(value: unknown): Version {
  if (typeof value !== "string" || value.length > 48) invalidDelta();
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-preview\.(0|[1-9]\d*))?$/u.exec(value);
  if (!match) invalidDelta();
  const [, majorText, minorText, patchText, previewText] = match;
  const [major, minor, patch] = [majorText, minorText, patchText].map(Number);
  const preview = previewText === undefined ? undefined : Number(previewText);
  if ([major, minor, patch, preview ?? 0].some(component => component > 0x7fffffff)) invalidDelta();
  const packageStem = "RainfallStudioClient-" + majorText + "." + minorText + "." + patchText +
    (previewText === undefined ? "" : "-preview" + previewText);
  return { text: value, major, minor, patch, preview, packageStem };
}

function compareVersions(left: Version, right: Version, nativeSquirrelOrder = false): number {
  const significant = left.major - right.major || left.minor - right.minor || left.patch - right.patch;
  if (significant !== 0) return significant;
  if (left.preview === right.preview) return 0;
  if (left.preview === undefined) return 1;
  if (right.preview === undefined) return -1;
  // Native NuGet compares the preview suffix as text, while app SemVer compares numeric preview identifiers.
  return nativeSquirrelOrder ? (String(left.preview) < String(right.preview) ? -1 : 1) : left.preview - right.preview;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalidDelta();
  return value as Record<string, unknown>;
}

function positiveSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) invalidDelta();
  return value;
}

function hash(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) invalidDelta();
  return value.toLowerCase();
}

function packageFile(value: Record<string, unknown>, name: string): PackageFile {
  if (value.name !== name) invalidDelta();
  return { name, size: positiveSize(value.size) };
}

function parseIndex(contents: string): DeltaIndex {
  const data = record(JSON.parse(contents));
  if (data.schemaVersion !== 1) invalidDelta();
  const baseVersion = parseVersion(data.baseVersion);
  const targetVersion = parseVersion(data.targetVersion);
  if (compareVersions(targetVersion, baseVersion) <= 0 ||
      compareVersions(targetVersion, baseVersion, true) <= 0) invalidDelta();

  const baseData = record(data.base);
  const fullData = record(data.full);
  const deltaData = record(data.delta);
  const base: DeltaIndex["base"] = {
    ...packageFile(baseData, baseVersion.packageStem + "-full.nupkg"),
    sha256: hash(baseData.sha256, /^[0-9a-f]{64}$/iu),
  };
  if (baseData.sha1 !== undefined) base.sha1 = hash(baseData.sha1, /^[0-9a-f]{40}$/iu);
  if (baseData.payload !== undefined) {
    const payload = record(baseData.payload);
    base.payload = {
      sha256: hash(payload.sha256, /^[0-9a-f]{64}$/iu),
      size: positiveSize(payload.size),
      files: positiveSize(payload.files),
    };
  }
  const full = {
    ...packageFile(fullData, targetVersion.packageStem + "-full.nupkg"),
    sha1: hash(fullData.sha1, /^[0-9a-f]{40}$/iu),
  };
  const delta = {
    ...packageFile(deltaData, targetVersion.packageStem + "-delta.nupkg"),
    sha1: hash(deltaData.sha1, /^[0-9a-f]{40}$/iu),
    sha256: hash(deltaData.sha256, /^[0-9a-f]{64}$/iu),
  };
  if (delta.size >= full.size) invalidDelta();
  return { baseVersion, targetVersion, base, full, delta };
}

function latestFullRelease(contents: string): FullRelease {
  const names = new Set<string>();
  let latest: Version | undefined;
  let full: (FullRelease & { version: Version }) | undefined;
  for (const rawLine of contents.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = /^([0-9a-f]{40})[ \t]+(\S+)[ \t]+([1-9]\d*)$/iu.exec(line);
    if (!fields || names.has(fields[2])) invalidDelta();
    const [, sha1, name, sizeText] = fields;
    const filename = /^RainfallStudioClient-(\d+\.\d+\.\d+(?:-preview\d+)?)-(full|delta)\.nupkg$/u.exec(name);
    if (!filename) invalidDelta();
    const [, nativeVersion, kind] = filename;
    const version = parseVersion(nativeVersion.replace("-preview", "-preview."));
    if (name !== version.packageStem + "-" + kind + ".nupkg") invalidDelta();
    const size = positiveSize(Number(sizeText));
    names.add(name);
    if (!latest || compareVersions(version, latest, true) > 0) latest = version;
    if (kind === "full" && (!full || compareVersions(version, full.version, true) > 0)) {
      full = { name, size, sha1: sha1.toLowerCase(), version };
    }
  }
  if (!full || !latest || compareVersions(full.version, latest, true) !== 0) invalidDelta();
  return { name: full.name, size: full.size, sha1: full.sha1 };
}

function samePackage(left: PackageFile, right: PackageFile): boolean {
  return left.name === right.name && left.size === right.size;
}

function sameFile(left: Stats, right: Stats): boolean {
  return right.isFile() && left.dev === right.dev && left.ino === right.ino &&
    left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function validatedFeedUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) invalidDelta();
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

function permittedDestination(url: URL, feed: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password) return false;
  return url.origin === feed.origin ||
    (feed.origin === MAIN_GITHUB_ORIGIN && !url.port && GITHUB_ASSET_HOSTS.has(url.hostname));
}

function cancelBody(response: Response) {
  if (response.body) void response.body.cancel().catch(() => undefined);
}

async function fetchAsset(fetch: typeof globalThis.fetch, feed: URL, name: string, signal: AbortSignal): Promise<Response> {
  let url = new URL(name, feed);
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    if (!permittedDestination(url, feed)) invalidDelta();
    const response = await fetch(url.href, { redirect: "manual", credentials: "omit", cache: "no-store", signal });
    if (response.status === 200) return response;
    const location = response.headers.get("location");
    cancelBody(response);
    if (!REDIRECT_CODES.has(response.status) || !location || location.length > MAX_REDIRECT_LOCATION_LENGTH) invalidDelta();
    url = new URL(location, url);
  }
  return invalidDelta();
}

async function* responseChunks(response: Response, maximum: number, signal: AbortSignal, exact?: number) {
  if (!response.body) invalidDelta();
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > maximum ||
      (exact !== undefined && Number(declared) !== exact))) {
    cancelBody(response);
    invalidDelta();
  }

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  let total = 0;
  let ended = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) {
        ended = true;
        break;
      }
      total += chunk.value.byteLength;
      if (total > maximum) invalidDelta();
      yield chunk.value;
    }
    signal.throwIfAborted();
    if (exact !== undefined && total !== exact) invalidDelta();
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

async function readAsset(fetch: typeof globalThis.fetch, feed: URL, name: string, maximum: number, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  const response = await fetchAsset(fetch, feed, name, signal);
  for await (const chunk of responseChunks(response, maximum, signal)) chunks.push(Buffer.from(chunk));
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

function githubReleaseFeed(feed: URL, version: Version): URL {
  const repository = /^\/([\w.-]+\/[\w.-]+)\/releases\/latest\/download\/$/u.exec(feed.pathname);
  if (feed.origin !== MAIN_GITHUB_ORIGIN || !repository) invalidDelta();
  return new URL("/" + repository[1] + "/releases/download/v" + version.text + "/", feed);
}

async function verifyAdjacentRelease(fetch: typeof globalThis.fetch, feed: URL, previous: FullRelease,
  nextBase: DeltaIndex["base"], signal: AbortSignal) {
  if (!samePackage(previous, nextBase)) invalidDelta();
  if (nextBase.sha1) {
    if (previous.sha1 !== nextBase.sha1) invalidDelta();
    return;
  }
  // Earlier indexes recorded only the base SHA-256. Confirm it against the tagged assets.
  const lookup = new AbortController();
  const metadataSignal = AbortSignal.any([signal, lookup.signal, AbortSignal.timeout(RELEASES_TIMEOUT_MS)]);
  try {
    const [manifest, checksum] = await Promise.all([
      readAsset(fetch, feed, RELEASES_FILE, MAX_RELEASES_BYTES, metadataSignal),
      readAsset(fetch, feed, previous.name + ".sha256", 1024, metadataSignal),
    ]);
    const release = latestFullRelease(manifest);
    const [digest, filename, extra] = checksum.trim().split(/\s+/u);
    if (!samePackage(release, previous) || release.sha1 !== previous.sha1 ||
        hash(digest, /^[0-9a-f]{64}$/iu) !== nextBase.sha256 || filename !== previous.name || extra) invalidDelta();
  } finally {
    lookup.abort();
  }
}

async function readDeltaChain(options: PrepareAppUpdateDeltaOptions, feed: URL, signal: AbortSignal): Promise<DeltaStep[]> {
  async function readIndex(source: URL) {
    const indexSignal = AbortSignal.any([signal, AbortSignal.timeout(INDEX_TIMEOUT_MS)]);
    return parseIndex(await readAsset(options.fetch, source, INDEX_FILE, MAX_INDEX_BYTES, indexSignal));
  }

  const installed = parseVersion(options.currentVersion);
  let next = await readIndex(feed);
  const chain: DeltaStep[] = [{ feed, index: next }];
  while (next.baseVersion.text !== installed.text) {
    if (chain.length >= MAX_DELTA_CHAIN || compareVersions(next.baseVersion, installed) <= 0 ||
        compareVersions(next.baseVersion, installed, true) <= 0) invalidDelta();
    const previousFeed = githubReleaseFeed(feed, next.baseVersion);
    const previous = await readIndex(previousFeed);
    if (previous.targetVersion.text !== next.baseVersion.text) invalidDelta();
    await verifyAdjacentRelease(options.fetch, previousFeed, previous.full, next.base, signal);
    chain.push({ feed: previousFeed, index: previous });
    next = previous;
  }
  return chain.reverse();
}

async function readLocalReleases(packagesDirectory: string, signal: AbortSignal): Promise<FullRelease> {
  const filename = path.join(packagesDirectory, RELEASES_FILE);
  const stat = await lstat(filename);
  if (!stat.isFile() || stat.size > MAX_RELEASES_BYTES) invalidDelta();
  const chunks: Buffer[] = [];
  // readStream's inclusive end permits one extra byte to detect a file growing after lstat.
  let total = 0;
  for await (const chunk of createReadStream(filename, { end: MAX_RELEASES_BYTES, signal })) {
    total += chunk.length;
    if (total > MAX_RELEASES_BYTES) invalidDelta();
    chunks.push(chunk);
  }
  return latestFullRelease(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

async function verifyBasePackage(filename: string, base: DeltaIndex["base"], local: FullRelease, signal: AbortSignal) {
  const before = await lstat(filename);
  const sameSizeAsPublished = before.size === base.size;
  if (!before.isFile() || before.size !== local.size ||
      (!sameSizeAsPublished && (!base.payload || before.size - base.size > base.size))) invalidDelta();

  const sha1 = createHash("sha1");
  const sha256 = sameSizeAsPublished ? createHash("sha256") : undefined;
  let total = 0;
  for await (const chunk of createReadStream(filename, { end: before.size, signal })) {
    total += chunk.length;
    if (total > local.size) invalidDelta();
    sha1.update(chunk);
    sha256?.update(chunk);
  }
  if (total !== local.size || sha1.digest("hex") !== local.sha1) invalidDelta();

  if (sha256?.digest("hex") !== base.sha256) {
    // Applying a Squirrel delta can re-compress the verified baseline ZIP with identical application files.
    const expected = base.payload;
    if (!expected) invalidDelta();
    const actual = await fingerprintSquirrelPayload(filename, {
      signal, maximumSize: expected.size, maximumFiles: expected.files,
    });
    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size || actual.files !== expected.files) invalidDelta();
  }

  if (!sameFile(before, await lstat(filename))) invalidDelta();
  return before;
}

async function verifyPublishedFull(options: PrepareAppUpdateDeltaOptions, feed: URL, full: FullRelease, signal: AbortSignal) {
  const release = latestFullRelease(await readAsset(options.fetch, feed, RELEASES_FILE, MAX_RELEASES_BYTES, signal));
  if (!samePackage(release, full) || release.sha1 !== full.sha1) invalidDelta();
}

async function downloadDelta(fetch: typeof globalThis.fetch, feed: URL, target: string, delta: DeltaIndex["delta"],
  signal: AbortSignal, onBytes: (bytes: number) => void) {
  const output = await open(target, "wx");
  try {
    const sha1 = createHash("sha1");
    const sha256 = createHash("sha256");
    const response = await fetchAsset(fetch, feed, delta.name, signal);
    for await (const chunk of responseChunks(response, delta.size, signal, delta.size)) {
      sha1.update(chunk);
      sha256.update(chunk);
      await output.writeFile(chunk);
      onBytes(chunk.byteLength);
    }
    if (sha1.digest("hex") !== delta.sha1 || sha256.digest("hex") !== delta.sha256) invalidDelta();
  } finally {
    await output.close();
  }
}

/** Squirrel writes its full package to disk during transfer, but Electron exposes only lifecycle events. */
export async function watchNativeAppUpdate(options: Pick<PrepareAppUpdateDeltaOptions, "feedUrl" | "packagesDirectory" | "fetch">,
  signal: AbortSignal, report: UpdateByteProgress) {
  if (!path.isAbsolute(options.packagesDirectory)) return;
  const startedAt = Date.now();
  const feed = validatedFeedUrl(options.feedUrl);
  const manifestSignal = AbortSignal.any([signal, AbortSignal.timeout(RELEASES_TIMEOUT_MS)]);
  const release = latestFullRelease(await readAsset(options.fetch, feed, RELEASES_FILE, MAX_RELEASES_BYTES, manifestSignal));
  const filename = path.join(options.packagesDirectory, release.name);
  let previous: Stats | undefined;
  let sawMissingFile = false;
  let currentTransfer = false;
  while (!signal.aborted) {
    const stat = await lstat(filename).catch(() => undefined);
    if (signal.aborted) return;
    const file = stat?.isFile() && stat.size <= release.size ? stat : undefined;
    if (file) {
      // Windows may defer updating the write time until Squirrel closes the file.
      const sizeChanged = previous && (previous.ino !== file.ino || previous.size !== file.size);
      currentTransfer ||= sawMissingFile || !!sizeChanged || Math.max(file.birthtimeMs, file.mtimeMs) > startedAt;
    }
    sawMissingFile ||= !stat;
    previous = file;
    report(currentTransfer && file ? file.size : 0, release.size);
    await delay(500, undefined, { signal, ref: false }).catch(error => {
      if (!signal.aborted) throw error;
    });
  }
}

function line(release: FullRelease) {
  return release.sha1.toUpperCase() + " " + release.name + " " + release.size + "\n";
}

export async function prepareAppUpdateDelta(options: PrepareAppUpdateDeltaOptions): Promise<PreparedAppUpdateDelta | undefined> {
  if (!path.isAbsolute(options.packagesDirectory) || !path.isAbsolute(options.temporaryRoot)) return undefined;

  const preparation = AbortSignal.timeout(PREPARATION_TIMEOUT_MS);
  let dispose: (() => Promise<void>) | undefined;
  try {
    const feed = validatedFeedUrl(options.feedUrl);
    const chain = await readDeltaChain(options, feed, preparation);
    const base = chain[0].index.base;
    const full = chain[chain.length - 1].index.full;
    const total = chain.reduce((sum, { index }) => sum + index.delta.size, 0);
    if (!Number.isSafeInteger(total) || total >= full.size) invalidDelta();
    const local = await readLocalReleases(options.packagesDirectory, preparation);
    if (local.name !== base.name) invalidDelta();

    const baseFilename = path.join(options.packagesDirectory, base.name);
    const verification = new AbortController();
    const verificationSignal = AbortSignal.any([preparation, verification.signal]);
    const releasesSignal = AbortSignal.any([verificationSignal, AbortSignal.timeout(RELEASES_TIMEOUT_MS)]);
    let checkedBase: Stats;
    try {
      [checkedBase] = await Promise.all([
        verifyBasePackage(baseFilename, base, local, verificationSignal),
        verifyPublishedFull(options, feed, full, releasesSignal),
      ]);
    } finally {
      verification.abort();
    }

    await mkdir(options.temporaryRoot, { recursive: true });
    const directory = await mkdtemp(path.join(options.temporaryRoot, "app-update-delta-"));
    const downloads = chain.map(step => ({ ...step, filename: path.join(directory, step.index.delta.name) }));
    const releasesFilename = path.join(directory, RELEASES_FILE);
    let disposal: Promise<void> | undefined;
    dispose = () => disposal ??= (async () => {
      await Promise.allSettled([...downloads.map(item => unlink(item.filename)), unlink(releasesFilename)]);
      await rmdir(directory).catch(() => undefined);
    })();

    const download = AbortSignal.timeout(DELTA_DOWNLOAD_TIMEOUT_MS);
    let received = 0;
    options.onDownloadProgress?.(received, total);
    for (const item of downloads) {
      await downloadDelta(options.fetch, item.feed, item.filename, item.index.delta, download, bytes => {
        received += bytes;
        options.onDownloadProgress?.(received, total);
      });
    }
    const currentLocal = await readLocalReleases(options.packagesDirectory, download);
    if (!samePackage(currentLocal, local) || currentLocal.sha1 !== local.sha1 ||
        !sameFile(checkedBase, await lstat(baseFilename))) invalidDelta();
    download.throwIfAborted();
    await writeFile(releasesFilename, line(full) + chain.map(step => line(step.index.delta)).join(""), { flag: "wx" });
    return { url: directory, dispose };
  } catch {
    await dispose?.();
    return undefined;
  }
}


export function createElectronDeltaFetcher(request: Net["request"]): typeof globalThis.fetch {
  return async (input, init) => {
    const incoming = typeof input === "object" && "url" in input ? input : undefined;
    const url = new URL(incoming?.url ?? String(input));
    const method = init?.method ?? incoming?.method ?? "GET";
    if (url.protocol !== "https:" || url.username || url.password || method.toUpperCase() !== "GET") invalidDelta();
    const signal = init?.signal ?? incoming?.signal;
    signal?.throwIfAborted();

    return new Promise<Response>((resolve, reject) => {
      const native = request({
        url: url.href, method: "GET", redirect: "manual", credentials: "omit", cache: "no-store",
        bypassCustomProtocolHandlers: true,
      });
      const detach = () => signal?.removeEventListener("abort", abort);
      const fail = (error: unknown) => {
        detach();
        reject(error);
      };
      const stop = (error: unknown) => {
        fail(error);
        native.abort();
      };
      const abort = () => stop(signal?.reason);
      const finishWithoutBody = (response: Response) => {
        detach();
        resolve(response);
        native.abort();
      };

      native.once("error", fail);
      native.once("abort", () => fail(signal?.reason ?? new Error("Windows update request aborted")));
      native.once("redirect", (status, _method, location) => {
        // Electron net.fetch cancels manual redirects without exposing their headers.
        // Return the redirect as data so fetchAsset can verify the next destination.
        try {
          finishWithoutBody(new Response(null, { status, headers: { location } }));
        } catch (error) {
          stop(error);
        }
      });
      native.once("response", incoming => {
        try {
          const status = incoming.statusCode;
          const headers = new Headers();
          for (const name of ["content-length", "location"]) {
            const value = incoming.headers[name];
            if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
          }
          if (status !== 200) {
            finishWithoutBody(new Response(null, { status, headers }));
            return;
          }

          const readable = incoming as unknown as Readable;
          readable.once("end", detach);
          readable.once("close", detach);
          readable.once("error", detach);
          const body = Readable.toWeb(readable) as unknown as ReadableStream<Uint8Array>;
          resolve(new Response(body, { status, headers }));
        } catch (error) {
          stop(error);
        }
      });

      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      try {
        native.end();
      } catch (error) {
        stop(error);
      }
    });
  };
}
