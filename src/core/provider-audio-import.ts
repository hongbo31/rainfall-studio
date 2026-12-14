import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  generatedAudioMaxBytes,
  providerAudioStagingFolder,
  providerAudioStagingFile,
  stagedProviderAudioSchema,
  type StagedProviderAudio,
} from "../shared/music-download";
import type { Studio } from "./studio";

export const providerAudioSourceFields = {
  bytes: z.instanceof(Uint8Array).refine(bytes =>
    bytes.byteLength > 0 && bytes.byteLength <= generatedAudioMaxBytes).optional(),
  stagedAudio: stagedProviderAudioSchema.optional(),
};

export async function importProviderAudio(
  studio: Studio,
  source: { bytes?: Uint8Array; stagedAudio?: StagedProviderAudio },
  verifyScope: () => void,
) {
  verifyScope();
  const staging = path.join(await fs.promises.realpath(studio.root), "staging");
  const { stagedAudio } = source;
  if (stagedAudio && !source.bytes) {
    const file = path.join(staging, providerAudioStagingFolder, stagedAudio.transferId, providerAudioStagingFile);
    if (path.relative(file, await fs.promises.realpath(file)) !== "")
      throw Error("ORIGINAL_ASSET_SCOPE");
    const initial = await fs.promises.lstat(file, { bigint: true });
    if (!initial.isFile() || initial.size !== BigInt(stagedAudio.bytes)) throw Error("ORIGINAL_ASSET_CHANGED");
    const verifyFile = () => {
      verifyScope();
      const current = fs.lstatSync(file, { bigint: true });
      if (!current.isFile() || current.dev !== initial.dev || current.ino !== initial.ino ||
          current.size !== initial.size || current.mtimeNs !== initial.mtimeNs || current.ctimeNs !== initial.ctimeNs)
        throw Error("ORIGINAL_ASSET_CHANGED");
    };
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024, end: stagedAudio.bytes - 1 })) hash.update(chunk);
    if (hash.digest("hex") !== stagedAudio.sha256) throw Error("ORIGINAL_ASSET_CHANGED");
    verifyFile();
    const asset = await studio.importFile(file, "audio_A", undefined, verifyFile);
    if (asset.sha256 !== stagedAudio.sha256) throw Error("ORIGINAL_ASSET_CHANGED");
    return asset;
  }

  if (stagedAudio || !source.bytes) throw Error("ORIGINAL_ASSET_SCOPE");
  const file = path.join(staging, randomUUID() + ".provider-audio");
  await fs.promises.mkdir(staging, { recursive: true });
  const output = await fs.promises.open(file, "wx");
  try {
    await output.writeFile(source.bytes);
    await output.close();
    return await studio.importFile(file, "audio_A", undefined, verifyScope);
  } finally {
    await output.close().catch(() => {});
    await fs.promises.rm(file, { force: true });
  }
}
