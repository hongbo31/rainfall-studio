import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { publicationCoverMaxBytes, publicationCoverChunkBytes, PublicationCoverUploadChunkSchema } from "../shared/publication-cover";
import { coverResolutionSchema } from "../shared/cover-handoff";
import { importFile, locateAsync } from "./assets";
import type { Repository } from "./database";
import type { Studio } from "./studio";

type Transfer = { next: number; total: number; resolution: number; size: number; chunks: Buffer[]; touched: number };
const transfers = new WeakMap<Studio, Map<string, Transfer>>();
const transferIdleMs = 5 * 60_000;

function assertStillPng(bytes: Buffer) {
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) throw Error("PUBLICATION_COVER_INVALID");
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (type === "acTL") throw Error("PUBLICATION_COVER_ANIMATED");
    if (type === "IEND") return;
    offset = end;
  }
  throw Error("PUBLICATION_COVER_INVALID");
}

export async function verifyPublicationCover(bytes: Buffer, resolution: number) {
  const edge = coverResolutionSchema.parse(resolution);
  if (!bytes.length || bytes.length > publicationCoverMaxBytes) throw Error("PUBLICATION_COVER_SIZE");
  const image = sharp(bytes, { limitInputPixels: edge * edge, failOn: "warning" });
  let metadata: Metadata;
  try { metadata = await image.metadata(); }
  catch { throw Error("PUBLICATION_COVER_INVALID"); }
  if (!metadata.format || !["png", "jpeg", "webp"].includes(metadata.format)) throw Error("PUBLICATION_COVER_FORMAT");
  if ((metadata.pages ?? 1) !== 1 || (metadata.delay?.length ?? 0) > 1) throw Error("PUBLICATION_COVER_ANIMATED");
  if (metadata.format === "png") assertStillPng(bytes);
  if (metadata.width !== edge || metadata.height !== edge) throw Error("PUBLICATION_COVER_RESOLUTION");
  try { await image.stats(); }
  catch { throw Error("PUBLICATION_COVER_INVALID"); }
  return metadata;
}

export function assertPublicationCoverAsset(repo: Repository, assetId: string | null | undefined, resolution: number) {
  if (!assetId) throw Error("PUBLICATION_COVER_REQUIRED");
  const asset = repo.maybe("assets", assetId);
  if (asset?.kind !== "image" || asset.metadata?.width !== resolution || asset.metadata?.height !== resolution)
    throw Error("PUBLICATION_COVER_RESOLUTION");
  return asset;
}

export async function publicationCoverFile(studio: Studio, assetId: string, resolution: number) {
  const asset = assertPublicationCoverAsset(studio.repo, assetId, resolution);
  const located = await locateAsync(studio, assetId);
  const bytes = await fs.promises.readFile(located.file);
  if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) throw Error("ASSET_MISSING_OR_CORRUPT");
  await verifyPublicationCover(bytes, resolution);
  return bytes;
}

export async function uploadPublicationCoverChunk(studio: Studio, raw: unknown) {
  const input = PublicationCoverUploadChunkSchema.parse(raw);
  let sessions = transfers.get(studio);
  if (!sessions) { sessions = new Map(); transfers.set(studio, sessions); }
  const now = Date.now();
  for (const [key, session] of sessions) if (now - session.touched > transferIdleMs) sessions.delete(key);
  let session = sessions.get(input.uploadId);
  if (!session) {
    if (input.index !== 0 || sessions.size >= 4) throw Error("PUBLICATION_COVER_UPLOAD_CHANGED");
    session = { next: 0, total: input.total, resolution: input.resolution, size: 0, chunks: [], touched: now };
    sessions.set(input.uploadId, session);
  }
  try {
    if (session.next !== input.index || session.total !== input.total || session.resolution !== input.resolution)
      throw Error("PUBLICATION_COVER_UPLOAD_CHANGED");
    const bytes = Buffer.from(input.base64, "base64");
    if (!bytes.length || bytes.length > publicationCoverChunkBytes || bytes.toString("base64") !== input.base64)
      throw Error("PUBLICATION_COVER_CHUNK_INVALID");
    session.size += bytes.length;
    if (session.size > publicationCoverMaxBytes) throw Error("PUBLICATION_COVER_SIZE");
    session.chunks.push(bytes);
    session.next++;
    session.touched = now;
    if (session.next < session.total) return { uploaded: session.next, total: session.total };
    const completed = Buffer.concat(session.chunks, session.size);
    await verifyPublicationCover(completed, session.resolution);
    const stage = path.join(studio.root, "staging", `publication-cover-${randomUUID()}`);
    fs.mkdirSync(path.dirname(stage), { recursive: true });
    try {
      fs.writeFileSync(stage, completed, { flag: "wx" });
      const asset = await importFile(studio, stage, "cover");
      return { assetId: asset.id };
    } finally { if (fs.existsSync(stage)) fs.unlinkSync(stage); }
  } catch (error) {
    sessions.delete(input.uploadId);
    throw error;
  } finally {
    if (session.next >= session.total) sessions.delete(input.uploadId);
  }
}
