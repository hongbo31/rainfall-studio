import { constants, type BigIntStats } from "node:fs";

export const mediaReadFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
export const mediaBlockBytes = 256 * 1024;

export function mediaFileIdentity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

export type MediaFile = { file: string; mime: string; bytes: number; identity: string };
export type VerifiedMedia = MediaFile & { blockHashes: string[] };

export function matchesMediaFile(stat: BigIntStats, media: MediaFile): boolean {
  return stat.isFile() && mediaFileIdentity(stat) === media.identity;
}
