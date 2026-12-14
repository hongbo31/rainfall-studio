import { z } from "zod";

export const generatedAudioMaxBytes = 250_000_000;
export const generatedAudioTransferTimeoutMs = 20 * 60_000;
export const generatedAudioSizeError = "MUSIC_DOWNLOAD_SIZE_LIMIT";

export const generatedAudioFileSchema = z.strictObject({
  bytes: z.number().int().min(1).max(generatedAudioMaxBytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

export type GeneratedAudioFile = z.infer<typeof generatedAudioFileSchema>;

export const providerAudioStagingFolder = "provider-audio-downloads";
export const providerAudioStagingFile = "original.audio";
export const stagedProviderAudioSchema = generatedAudioFileSchema.extend({ transferId: z.uuid() });
export type StagedProviderAudio = z.infer<typeof stagedProviderAudioSchema>;
