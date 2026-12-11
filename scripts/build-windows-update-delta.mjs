import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fingerprintSquirrelPayload } from "../src/shared/squirrel-update-payload.mjs";

const applicationId = "RainfallStudioClient";
const buildRecordPattern = /^rsb-[0-9a-f]{8}\.json$/u;
const appVersionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-preview\.(0|[1-9]\d{0,8}))?$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;
const releaseAssetHosts = new Set(["github.com", "release-assets.githubusercontent.com",
  "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);

export const deltaIndexName = "rainfall-update-delta.json";

function parseVersion(version) {
  if (typeof version !== "string") return undefined;
  const match = appVersionPattern.exec(version);
  if (!match) return undefined;
  const [, major, minor, patch, preview] = match;
  const core = major + "." + minor + "." + patch;
  return {
    core: [Number(major), Number(minor), Number(patch)],
    preview: preview === undefined ? Infinity : Number(preview),
    packageVersion: preview === undefined ? core : core + "-preview" + preview,
  };
}

function compareVersion(first, second) {
  for (let index = 0; index < first.core.length; index++) {
    if (first.core[index] !== second.core[index]) return first.core[index] - second.core[index];
  }
  return first.preview === second.preview ? 0 : first.preview < second.preview ? -1 : 1;
}

function fullPackageName(version) {
  return applicationId + "-" + version.packageVersion + "-full.nupkg";
}

async function streamHash(stream, algorithm) {
  const hash = createHash(algorithm);
  for await (const bytes of stream) hash.update(bytes);
  return hash.digest("hex");
}

export function fileHash(file, algorithm = "sha256") {
  return streamHash(createReadStream(file), algorithm);
}

async function physicalFile(file) {
  const actual = await fs.realpath(file);
  const stat = await fs.lstat(file);
  if (path.relative(file, actual) !== "" || !stat.isFile()) throw new Error("Expected a physical update file");
  return stat;
}

async function loadCandidate(recordsDirectory, entry, targetVersion) {
  if (!entry.isFile() || !buildRecordPattern.test(entry.name)) return undefined;
  const recordFile = path.join(recordsDirectory, entry.name);
  const stat = await physicalFile(recordFile);
  if (stat.size > 64 * 1024) return undefined;
  const record = JSON.parse((await fs.readFile(recordFile, "utf8")).replace(/^\uFEFF/u, ""));
  if (!record || record.kind !== "rainfall-studio-verified-build" ||
      record.id + ".json" !== entry.name || !/^[0-9a-f]{40}$/u.test(record.sourceCommit) ||
      !Number.isSafeInteger(record.installerVerifiedFiles) || record.installerVerifiedFiles <= 0 ||
      !sha256Pattern.test(record.updatePackageSha256) || !sha256Pattern.test(record.updateReleasesSha256) ||
      typeof record.outputDirectory !== "string" || !path.isAbsolute(record.outputDirectory) ||
      typeof record.updateFeedDirectory !== "string") {
    return undefined;
  }
  const feedPrefix = "update-feed/";
  const runSuffix = "-" + record.id.slice("rsb-".length);
  if (!record.updateFeedDirectory.startsWith(feedPrefix) || !record.updateFeedDirectory.endsWith(runSuffix)) return undefined;
  const version = record.updateFeedDirectory.slice(feedPrefix.length, -runSuffix.length);
  const parsed = parseVersion(version);
  if (!parsed || compareVersion(parsed, targetVersion) >= 0 || record.updatePackageName !== fullPackageName(parsed)) return undefined;
  const directory = path.join(record.outputDirectory, record.updateFeedDirectory);
  return {
    version, parsed, record, timestamp: stat.mtimeMs,
    file: path.join(directory, record.updatePackageName),
    releases: path.join(directory, "RELEASES"),
  };
}

async function verifyCandidate(candidate) {
  const { file, releases, record } = candidate;
  const stat = await physicalFile(file);
  const metadata = await physicalFile(releases);
  if (stat.size <= 0 || metadata.size > 16 * 1024) return undefined;
  const index = await fs.readFile(releases);
  if (createHash("sha256").update(index).digest("hex") !== record.updateReleasesSha256) return undefined;
  const line = index.toString("utf8").trim().split(/\s+/u);
  if (line.length !== 3 || !/^[0-9a-f]{40}$/iu.test(line[0]) ||
      line[1] !== record.updatePackageName || line[2] !== String(stat.size)) return undefined;
  const hashes = await Promise.all([fileHash(file), fileHash(file, "sha1")]);
  if (hashes[0] !== record.updatePackageSha256 || hashes[1] !== line[0].toLowerCase()) return undefined;
  return { version: candidate.version, file, name: record.updatePackageName, size: stat.size, sha256: hashes[0], sha1: hashes[1] };
}

export async function selectVerifiedSquirrelBase(recordsDirectory, targetVersion, expectedBaseSha256) {
  const target = parseVersion(targetVersion);
  if (!recordsDirectory || !target || !path.isAbsolute(recordsDirectory) ||
      (expectedBaseSha256 && !sha256Pattern.test(expectedBaseSha256))) return undefined;
  const entries = await fs.readdir(recordsDirectory, { withFileTypes: true });
  const candidates = [];
  for (const entry of entries) {
    try {
      const candidate = await loadCandidate(recordsDirectory, entry, target);
      if (candidate && (!expectedBaseSha256 || candidate.record.updatePackageSha256 === expectedBaseSha256)) candidates.push(candidate);
    } catch {
      // Old, malformed or incomplete records do not qualify as bases.
    }
  }
  candidates.sort((first, second) => compareVersion(second.parsed, first.parsed) || second.timestamp - first.timestamp);
  for (const candidate of candidates) {
    try {
      const verified = await verifyCandidate(candidate);
      if (verified) return verified;
    } catch {
      // The build receipt can outlive the artifact or the volume that held it.
    }
  }
  return undefined;
}

function githubLatestFeed(value) {
  if (!value) return undefined;
  const url = new URL(value);
  const repository = /^\/([\w.-]+\/[\w.-]+)\/releases\/latest\/download\/$/u.exec(url.pathname);
  if (!repository || url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash) return undefined;
  return { url, repository: repository[1] };
}

async function fetchPublishedAsset(url, fetch, signal) {
  for (let hops = 0; hops <= 5; hops++) {
    if (url.protocol !== "https:" || url.port || url.username || url.password || !releaseAssetHosts.has(url.hostname)) break;
    const response = await fetch(url.href, { redirect: "manual", credentials: "omit", cache: "no-store", signal });
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location || location.length > 8192) {
      throw new Error("Published update asset unavailable (HTTP " + response.status + "): " + url.pathname);
    }
    url = new URL(location, url);
  }
  throw new Error("Unexpected redirect for the published update asset");
}

async function readPublishedMetadata(feed, name, fetch) {
  const body = await fetchPublishedAsset(new URL(name, feed), fetch, AbortSignal.timeout(15_000));
  const chunks = [];
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(body)) {
    bytes += chunk.length;
    if (bytes > 64 * 1024) throw new Error("Published update metadata is too large");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)).trim();
}

export async function resolvePublishedSquirrelBase({ feedUrl, recordsDirectory, workspace, targetVersion, fetch = globalThis.fetch }) {
  const source = githubLatestFeed(feedUrl);
  const target = parseVersion(targetVersion);
  if (!source || !target) return undefined;
  const manifest = await readPublishedMetadata(source.url, "RELEASES", fetch);
  const entry = /^([0-9a-f]{40})[ \t]+(RainfallStudioClient-(\d+\.\d+\.\d+(?:-preview\d+)?)-full\.nupkg)[ \t]+([1-9]\d*)$/iu.exec(manifest);
  if (!entry) throw new Error("Published update manifest must identify a single full package");
  const [, sha1Text, name, nativeVersion, sizeText] = entry;
  const version = nativeVersion.replace("-preview", "-preview.");
  const parsed = parseVersion(version);
  const size = Number(sizeText);
  if (!parsed || fullPackageName(parsed) !== name || !Number.isSafeInteger(size)) throw new Error("Invalid published package identity");
  if (compareVersion(parsed, target) >= 0) return undefined;
  // Squirrel compares non-dotted preview suffixes as text.
  if (parsed.core.join(".") === target.core.join(".") && Number.isFinite(target.preview) &&
      String(parsed.preview) >= String(target.preview)) return undefined;

  const sha1 = sha1Text.toLowerCase();
  const tagged = new URL("/" + source.repository + "/releases/download/v" + version + "/", source.url);
  const checksum = await readPublishedMetadata(tagged, name + ".sha256", fetch);
  const [digest, checksumName, extra] = checksum.split(/\s+/u);
  const sha256 = digest?.toLowerCase();
  if (!sha256Pattern.test(sha256) || checksumName !== name || extra) throw new Error("Invalid published SHA-256 checksum");
  const cached = await selectVerifiedSquirrelBase(recordsDirectory, targetVersion, sha256);
  if (cached?.name === name && cached.size === size && cached.sha1 === sha1) return cached;

  const directory = await fs.mkdtemp(path.join(workspace, "update-base-"));
  const file = path.join(directory, name);
  try {
    const signal = AbortSignal.timeout(60 * 60_000);
    const body = await fetchPublishedAsset(new URL(name, tagged), fetch, signal);
    const packageSha1 = createHash("sha1");
    const packageSha256 = createHash("sha256");
    let received = 0;
    const measure = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > size) return callback(new Error("Published update package exceeds its declared size"));
        packageSha1.update(chunk);
        packageSha256.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body), measure, (await fs.open(file, "wx")).createWriteStream(), { signal });
    if (received !== size || packageSha1.digest("hex") !== sha1 || packageSha256.digest("hex") !== sha256) {
      throw new Error("Published update package checksum mismatch");
    }
    return { version, file, name, size, sha1, sha256 };
  } catch (error) {
    await fs.unlink(file).catch(() => undefined);
    await fs.rmdir(directory).catch(() => undefined);
    throw error;
  }
}

export async function verifyDeltaPayload(expectedPackage, rebuiltPackage) {
  const expected = await fingerprintSquirrelPayload(expectedPackage);
  const rebuilt = await fingerprintSquirrelPayload(rebuiltPackage);
  if (rebuilt.files !== expected.files || rebuilt.size !== expected.size || rebuilt.sha256 !== expected.sha256) {
    throw new Error("Reconstructed Squirrel payload differs from the verified installer");
  }
  // The fingerprint also binds the NuGet manifest and package relationships.
  return expected.files - 2;
}

export async function buildVerifiedSquirrelDelta({
  recordsDirectory, expectedBaseSha256, feedUrl, targetVersion, targetPackage, targetSize, targetSha1, workspace, vendor, verifiedFiles,
}) {
  const base = !expectedBaseSha256 && githubLatestFeed(feedUrl)
    ? await resolvePublishedSquirrelBase({ feedUrl, recordsDirectory, workspace, targetVersion })
    : await selectVerifiedSquirrelBase(recordsDirectory, targetVersion, expectedBaseSha256);
  if (!base) return undefined;
  const target = parseVersion(targetVersion);
  const targetName = fullPackageName(target);
  const deltaName = applicationId + "-" + target.packageVersion + "-delta.nupkg";
  if (path.basename(targetPackage) !== targetName || !/^[0-9a-f]{40}$/u.test(targetSha1) ||
      (await physicalFile(targetPackage)).size !== targetSize) {
    throw new Error("Target update package differs from the verified full release");
  }

  const directory = await fs.mkdtemp(path.join(workspace, "update-delta-"));
  const compiler = path.join(process.env.SystemRoot || process.env.windir || "", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  if (!path.isAbsolute(compiler)) throw new Error("Windows .NET Framework compiler path unavailable");
  const runner = path.join(directory, "BuildWindowsDelta.exe");
  const rebuiltPackage = path.join(directory, "rebuilt.nupkg");
  const deltaPackage = path.join(directory, deltaName);
  const deltaIndex = path.join(directory, deltaIndexName);
  // Squirrel expands the payload with its original relative paths. Keep this prefix short.
  const temp = path.join(workspace, "d");
  await fs.mkdir(temp);
  execFileSync(compiler, ["/nologo", "/target:exe", "/out:" + runner, path.join(import.meta.dirname, "BuildWindowsDelta.cs")], {
    windowsHide: true, stdio: "pipe", timeout: 30_000,
  });
  execFileSync(runner, [path.join(vendor, "Squirrel.exe"), base.file, targetPackage, deltaPackage, rebuiltPackage], {
    windowsHide: true, stdio: "pipe", timeout: 240_000, cwd: directory,
    env: { ...process.env, SQUIRREL_TEMP: temp },
  });
  const deltaStat = await physicalFile(deltaPackage);
  if (deltaStat.size <= 0 || deltaStat.size >= targetSize) return undefined;
  const deltaVerifiedFiles = await verifyDeltaPayload(targetPackage, rebuiltPackage);
  const basePayload = await fingerprintSquirrelPayload(base.file);
  if (deltaVerifiedFiles < verifiedFiles) throw new Error("Delta payload is missing verified installer files");

  const [deltaSha1, deltaSha256] = await Promise.all([fileHash(deltaPackage, "sha1"), fileHash(deltaPackage)]);
  const index = {
    schemaVersion: 1,
    baseVersion: base.version,
    targetVersion,
    base: { name: base.name, size: base.size, sha1: base.sha1, sha256: base.sha256, payload: basePayload },
    full: { name: targetName, size: targetSize, sha1: targetSha1 },
    delta: { name: deltaName, size: deltaStat.size, sha1: deltaSha1, sha256: deltaSha256 },
  };
  const contents = JSON.stringify(index, null, 2) + "\n";
  await fs.writeFile(deltaIndex, contents, { flag: "wx" });
  return {
    baseVersion: base.version, deltaPackage, deltaIndex, deltaPackageName: deltaName, deltaBytes: deltaStat.size, deltaVerifiedFiles,
    deltaPackageSha256: deltaSha256, deltaIndexSha256: createHash("sha256").update(contents).digest("hex"),
  };
}
