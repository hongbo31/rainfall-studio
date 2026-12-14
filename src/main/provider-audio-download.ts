import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { MusicAdapter } from "../core/workflow/yourmusic";
import {
  generatedAudioMaxBytes,
  generatedAudioSizeError,
  providerAudioStagingFolder,
  providerAudioStagingFile,
  stagedProviderAudioSchema,
  type StagedProviderAudio,
} from "../shared/music-download";

type DownloadSource =
  | { mime: string; bytes: Uint8Array }
  | { mime: string; stagedAudio: StagedProviderAudio };

export async function withProviderAudioDownload<T>(
  adapter: Pick<MusicAdapter, "download" | "downloadToFile">,
  stagingDirectory: string | undefined,
  url: string,
  guard: () => void,
  consume: (source: DownloadSource) => Promise<T>,
) {
  guard();
  if (!stagingDirectory || !adapter.downloadToFile) {
    const audio = await adapter.download(url, { retry: true });
    if (audio.bytes.byteLength > generatedAudioMaxBytes) throw Error(generatedAudioSizeError);
    guard();
    return consume({
      mime: audio.mime,
      bytes: new Uint8Array(audio.bytes.buffer, audio.bytes.byteOffset, audio.bytes.byteLength),
    });
  }

  const parent = path.join(stagingDirectory, providerAudioStagingFolder);
  await fs.mkdir(parent, { recursive: true });
  if (!(await fs.lstat(stagingDirectory)).isDirectory() || !(await fs.lstat(parent)).isDirectory())
    throw Error("ORIGINAL_ASSET_SCOPE");
  const transferId = randomUUID();
  const directory = path.join(parent, transferId);
  await fs.mkdir(directory);
  const file = path.join(directory, providerAudioStagingFile);
  try {
    guard();
    const { mime, bytes, sha256 } = await adapter.downloadToFile(url, file, { retry: true });
    if (bytes > generatedAudioMaxBytes) throw Error(generatedAudioSizeError);
    guard();
    const stagedAudio = stagedProviderAudioSchema.parse({ transferId, bytes, sha256 });
    return await consume({ mime, stagedAudio });
  } finally {
    await fs.rm(file, { force: true }).catch(() => {});
    await fs.rmdir(directory).catch(() => {});
  }
}
