import { createHash } from "node:crypto";
import { lstatSync, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { assetPath } from "./assets";
import type { Repository } from "./database";
import type { Studio } from "./studio";
import { matchesMediaFile, mediaBlockBytes, mediaFileIdentity, mediaReadFlags, type MediaFile, type VerifiedMedia } from "../shared/media-file-identity";

const maximumCachedAssets = 256;
const maximumCachedBlocks = 32_768;
const verificationLifetimeMs = 20_000;

function snapshot(studio: Studio, id: string) {
  const asset = studio.get("assets", id);
  const file = assetPath(studio, asset);
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || Number(stat.size) !== asset.bytes) throw Error("ASSET_MISSING_OR_CORRUPT");
  const value: MediaFile = { file, mime: asset.mime, bytes: asset.bytes, identity: mediaFileIdentity(stat) };
  return {
    value,
    sha256: asset.sha256 as string,
    key: JSON.stringify([id, file, asset.sha256, value.mime, value.identity]),
    canReuse: stat.ino !== 0n && stat.ctimeNs !== 0n,
  };
}

async function digestMedia(handle: FileHandle, bytes: number, signal: AbortSignal) {
  const fileHash = createHash("sha256");
  const blockHashes: string[] = [];
  if (bytes === 0) return { sha256: fileHash.digest("hex"), blockHashes };
  let blockHash = createHash("sha256");
  let remaining = mediaBlockBytes;
  const stream = handle.createReadStream({ autoClose: false, start: 0, end: bytes - 1, signal, highWaterMark: mediaBlockBytes });
  for await (const chunk of stream) {
    fileHash.update(chunk);
    for (let offset = 0; offset < chunk.length;) {
      const length = Math.min(remaining, chunk.length - offset);
      blockHash.update(chunk.subarray(offset, offset + length));
      offset += length;
      remaining -= length;
      if (remaining === 0) {
        blockHashes.push(blockHash.digest("hex"));
        blockHash = createHash("sha256");
        remaining = mediaBlockBytes;
      }
    }
  }
  if (remaining !== mediaBlockBytes) blockHashes.push(blockHash.digest("hex"));
  return { sha256: fileHash.digest("hex"), blockHashes };
}

export function createMediaAssetLookup(studio: Studio) {
  type Evidence = { key: string; expiresAt: number; value: VerifiedMedia };
  let repository = studio.repo;
  let verification = new AbortController();
  const verified = new Map<string, Evidence>();
  let verifiedBlocks = 0;
  const verifying = new Map<string, Promise<VerifiedMedia>>();

  function invalidate() {
    verification.abort();
    verification = new AbortController();
    repository = studio.repo;
    verified.clear();
    verifiedBlocks = 0;
    verifying.clear();
  }

  function forget(id: string) {
    const evidence = verified.get(id);
    if (!evidence) return;
    verifiedBlocks -= evidence.value.blockHashes.length;
    verified.delete(id);
  }

  function assertCurrent(repo: Repository, signal?: AbortSignal) {
    if (studio.closing || studio.repo !== repo || signal?.aborted) throw Error("WORKSPACE_CHANGED");
  }

  async function verify(id: string, expected: ReturnType<typeof snapshot>, repo: Repository, signal: AbortSignal) {
    const started = performance.now();
    const handle = await fs.open(expected.value.file, mediaReadFlags);
    let result: Awaited<ReturnType<typeof digestMedia>>;
    try {
      assertCurrent(repo, signal);
      if (!matchesMediaFile(await handle.stat({ bigint: true }), expected.value))
        throw Error("ASSET_MISSING_OR_CORRUPT");
      result = await digestMedia(handle, expected.value.bytes, signal);
      const state = await handle.stat({ bigint: true });
      if (result.sha256 !== expected.sha256 || !matchesMediaFile(state, expected.value))
        throw Error("ASSET_MISSING_OR_CORRUPT");
    } catch (error) {
      assertCurrent(repo, signal);
      throw error;
    } finally {
      await handle.close();
    }
    assertCurrent(repo, signal);
    if (snapshot(studio, id).key !== expected.key) throw Error("ASSET_MISSING_OR_CORRUPT");

    studio.recordCorePerformance({ kind: "query-phase", label: "media.assetVerification",
      durationMs: performance.now() - started, count: 1, bytes: expected.value.bytes });
    const value = { ...expected.value, blockHashes: result.blockHashes };
    if (expected.canReuse && result.blockHashes.length <= maximumCachedBlocks) {
      forget(id);
      verified.set(id, { key: expected.key, expiresAt: performance.now() + verificationLifetimeMs, value });
      verifiedBlocks += value.blockHashes.length;
      while (verifiedBlocks > maximumCachedBlocks || verified.size > maximumCachedAssets)
        forget(verified.keys().next().value!);
    }
    return value;
  }

  async function locate(id: string) {
    const repo = studio.repo;
    assertCurrent(repo);
    if (repository !== repo) invalidate();
    const current = snapshot(studio, id);
    if (!current.canReuse) return verify(id, current, repo, verification.signal);

    const previous = verified.get(id);
    if (previous) {
      if (previous.key === current.key && previous.expiresAt > performance.now()) {
        verified.delete(id);
        verified.set(id, previous);
        return previous.value;
      }
      forget(id);
    }

    const pending = verifying.get(current.key);
    if (pending) return pending;
    const check = verify(id, current, repo, verification.signal);
    verifying.set(current.key, check);
    try {
      return await check;
    } finally {
      if (verifying.get(current.key) === check) verifying.delete(current.key);
    }
  }

  return { locate, invalidate, scope: () => verification.signal };
}
