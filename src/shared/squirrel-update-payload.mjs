import { createHash } from "node:crypto";
import yauzl from "yauzl";

const runtimeDirectory = "lib/net45/";
const packageManifest = "RainfallStudioClient.nuspec";
const relationships = "_rels/.rels";
const requiredFiles = [runtimeDirectory + "RainfallStudio.exe", packageManifest, relationships];
const containerDirectories = new Set(["lib/", "_rels/", "package/", "package/services/",
  "package/services/metadata/", "package/services/metadata/core-properties/"]);
const containerProperties = /^package\/services\/metadata\/core-properties\/[0-9a-f]{32}\.psmdcp$/iu;
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;
const emptyHash = createHash("sha256").digest("hex");

function requireSafeEntry(entry, name, directory) {
  const segments = name.split("/");
  const unixType = (entry.externalFileAttributes >>> 16) & 0xf000;
  if (/[\u0000-\u001f<>:"|?*\\]/u.test(name) ||
      segments.some(segment => !segment || /[. ]$/u.test(segment) || deviceName.test(segment)) ||
      (entry.externalFileAttributes & 0x400) ||
      (unixType !== 0 && unixType !== (directory ? 0x4000 : 0x8000)) ||
      (entry.generalPurposeBitFlag & 1) ||
      (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)) {
    throw new Error("Unsafe Squirrel package path or ZIP entry");
  }
}

async function hashEntry(zip, entry, signal) {
  // SharpCompress can encode an empty file as deflate with no compressed bytes.
  if (entry.crc32 === 0 && entry.compressedSize === 0 && entry.uncompressedSize === 0) return emptyHash;
  const stream = await zip.openReadStreamPromise(entry);
  const abort = () => stream.destroy(signal.reason);
  const hash = createHash("sha256");
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    for await (const bytes of stream) hash.update(bytes);
    signal?.throwIfAborted();
    return hash.digest("hex");
  } finally {
    signal?.removeEventListener("abort", abort);
    stream.destroy();
  }
}

export async function fingerprintSquirrelPayload(filename, options = {}) {
  const { signal, maximumFiles = Infinity, maximumSize = Infinity } = options;
  signal?.throwIfAborted();
  const zip = await yauzl.openPromise(filename, { strictFileNames: true, validateEntrySizes: true });
  const paths = new Set();
  const payload = new Map();
  let size = 0;
  let metadataSize = 0;
  try {
    if (zip.entryCount > maximumFiles + 8192) throw new Error("Too many Squirrel archive files");
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      const directory = entry.fileName.endsWith("/");
      const name = directory ? entry.fileName.slice(0, -1) : entry.fileName;
      const windowsName = name.toLowerCase();
      requireSafeEntry(entry, name, directory);
      if (paths.has(windowsName)) throw new Error("Duplicate Windows package path");
      paths.add(windowsName);

      const header = await zip.readLocalFileHeaderPromise(entry);
      if (!header.fileName.equals(entry.fileNameRaw) || header.compressionMethod !== entry.compressionMethod ||
          header.generalPurposeBitFlag !== entry.generalPurposeBitFlag) {
        throw new Error("Inconsistent Squirrel archive entry header");
      }
      if (directory && (entry.fileName.startsWith(runtimeDirectory) || containerDirectories.has(entry.fileName))) {
        if (entry.uncompressedSize !== 0) throw new Error("Unexpected Squirrel archive directory data");
        continue;
      }
      if (!directory && (name === "[Content_Types].xml" || containerProperties.test(name))) {
        metadataSize += entry.uncompressedSize;
        if (metadataSize > 1024 * 1024) throw new Error("Squirrel package metadata exceeds size limit");
        await hashEntry(zip, entry, signal);
        continue;
      }
      if (directory || !(name.startsWith(runtimeDirectory) || name === packageManifest || name === relationships)) {
        throw new Error("Unexpected Squirrel package path");
      }

      size += entry.uncompressedSize;
      if (!Number.isSafeInteger(size) || size > maximumSize) throw new Error("Squirrel payload exceeds size limit");
      if (payload.size >= maximumFiles) throw new Error("Too many Squirrel payload files");
      payload.set(name, [entry.uncompressedSize, await hashEntry(zip, entry, signal)]);
    }
  } finally {
    if (zip.isOpen) zip.close();
  }
  if (requiredFiles.some(name => !payload.has(name))) throw new Error("Squirrel package is missing required files");

  const fingerprint = createHash("sha256").update("RainfallStudio Squirrel payload v1\n");
  for (const name of [...payload.keys()].sort()) {
    const [bytes, sha256] = payload.get(name);
    fingerprint.update(JSON.stringify([name, bytes, sha256]) + "\n");
  }
  return { sha256: fingerprint.digest("hex"), size, files: payload.size };
}
