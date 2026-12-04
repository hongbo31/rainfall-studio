import { createHash } from "node:crypto";
import { open, type FileHandle } from "node:fs/promises";
import { matchesMediaFile, mediaBlockBytes, mediaReadFlags, type VerifiedMedia } from "../shared/media-file-identity";

function requestedRange(range: string, bytes: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, bytes - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(bytes - 1, Number(match[2])) : bytes - 1;
  if (start <= end && start < bytes) return { start, end };
}

async function readVerifiedBlock(handle: FileHandle, media: VerifiedMedia, offset: number, isCurrent: () => boolean) {
  const index = Math.floor(offset / mediaBlockBytes);
  const start = index * mediaBlockBytes;
  const bytes = Buffer.allocUnsafe(Math.min(mediaBlockBytes, media.bytes - start));
  for (let filled = 0; filled < bytes.length;) {
    const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, start + filled);
    if (bytesRead === 0) throw Error("MEDIA_FILE_CHANGED");
    filled += bytesRead;
  }
  const state = await handle.stat({ bigint: true });
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (!isCurrent() || !matchesMediaFile(state, media) || digest !== media.blockHashes[index])
    throw Error("MEDIA_FILE_CHANGED");
  return { start, bytes };
}

function streamRange(
  handle: FileHandle, start: number, end: number, media: VerifiedMedia, isCurrent: () => boolean,
  firstBlock: Awaited<ReturnType<typeof readVerifiedBlock>>,
) {
  let offset = start;
  let first: typeof firstBlock | undefined = firstBlock;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= handle.close();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!isCurrent()) throw Error("MEDIA_FILE_CHANGED");
        const block = first ?? await readVerifiedBlock(handle, media, offset, isCurrent);
        first = undefined;
        const slice = block.bytes.subarray(offset - block.start, end - block.start + 1);
        offset += slice.length;
        controller.enqueue(slice);
        if (offset > end) {
          await close();
          controller.close();
        }
      } catch (error) {
        await close().catch(() => undefined);
        controller.error(error);
      }
    },
    cancel: () => close(),
  }, { highWaterMark: 0 });
}

export async function createManagedMediaResponse(request: Request, media: VerifiedMedia, isCurrent: () => boolean) {
  let handle: FileHandle | undefined;
  try {
    if (!isCurrent()) return new Response("Missing asset", { status: 404 });
    const rangeHeader = request.headers.get("range");
    const range = rangeHeader ? requestedRange(rangeHeader, media.bytes) : { start: 0, end: media.bytes - 1 };
    if (!range) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${media.bytes}` } });
    const { start, end } = range;
    const headers: Record<string, string> = {
      "Content-Type": media.mime,
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Cache-Control": "no-store",
    };
    if (rangeHeader) headers["Content-Range"] = `bytes ${start}-${end}/${media.bytes}`;
    handle = await open(media.file, mediaReadFlags);
    const state = await handle.stat({ bigint: true });
    if (!isCurrent() || !matchesMediaFile(state, media)) return new Response("Missing asset", { status: 404 });

    const status = rangeHeader ? 206 : 200;
    if (request.method === "HEAD" || media.bytes === 0) return new Response(null, { status, headers });
    const firstBlock = await readVerifiedBlock(handle, media, start, isCurrent);
    const response = new Response(streamRange(handle, start, end, media, isCurrent, firstBlock), { status, headers });
    handle = undefined;
    return response;
  } catch {
    return new Response("Media unavailable", { status: 404 });
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
