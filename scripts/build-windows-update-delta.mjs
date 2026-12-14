import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { fingerprintSquirrelPayload } from "../src/shared/squirrel-update-payload.mjs";

const applicationId = "RainfallStudioClient";
const buildRecordPattern = /^rsb-[0-9a-f]{8}\.json$/u;
const appVersionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-preview\.(0|[1-9]\d{0,8}))?$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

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
  return { version: candidate.version, file, name: record.updatePackageName, size: stat.size, sha256: hashes[0] };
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
  recordsDirectory, expectedBaseSha256, targetVersion, targetPackage, targetSize, targetSha1, workspace, vendor, verifiedFiles,
}) {
  const base = await selectVerifiedSquirrelBase(recordsDirectory, targetVersion, expectedBaseSha256);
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
    base: { name: base.name, size: base.size, sha256: base.sha256, payload: basePayload },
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
