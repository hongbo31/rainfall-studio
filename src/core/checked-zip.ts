import { once } from "node:events";
import { Readable, type Writable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { ZipArchive } from "archiver";

export type CheckedZipEntry = { name: string; date: Date; chunks?: AsyncIterable<Buffer>; text?: string };

/** Finish each input before reading the next one. An invalid/premature input never completes the archive. */
export async function writeCheckedZip(output: Writable,
  entries: (signal: AbortSignal) => Iterable<CheckedZipEntry> | AsyncIterable<CheckedZipEntry>,
  invalidEntry: string, signal?: AbortSignal,
) {
  const zip = new ZipArchive({ zlib: { level: 6 } });
  const cancelled = new AbortController();
  const writing = signal ? AbortSignal.any([signal, cancelled.signal]) : cancelled.signal;
  const emitted = new Set<string>();
  let failure: unknown;
  zip.on("warning", error => zip.destroy(error));
  const completed = pipeline(zip, output, { signal: writing }).catch(error => {
    failure = error;
    cancelled.abort(error);
  });
  try {
    for await (const { name, date, chunks, text } of entries(writing)) {
      writing.throwIfAborted();
      if (emitted.has(name) || name.split("/").some(part => !part || part === "." || part === ".." || /[\\:\0]/u.test(part)))
        throw Error(invalidEntry);
      const source = chunks && Readable.from(chunks, { objectMode: false });
      const closed = source && finished(source, { cleanup: true }).catch(error => { zip.destroy(error); });
      const entryWritten = once(zip, "entry", { signal: writing });
      try {
        zip.append(source || text || "", { name, date });
        const [entry] = await entryWritten;
        if (entry.name !== name || entry.type !== "file") throw Error(invalidEntry);
        emitted.add(name);
      } finally {
        source?.destroy();
        await closed;
      }
    }
    void zip.finalize().catch(error => zip.destroy(error));
    await completed;
    if (failure) throw failure;
  } catch (error) {
    zip.destroy();
    await completed;
    throw failure ?? error;
  }
}
