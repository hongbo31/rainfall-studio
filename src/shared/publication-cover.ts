import { z } from "zod";
import { coverResolutionSchema } from "./cover-handoff";

export const publicationCoverChunkBytes = 400_000;
export const publicationCoverMaxBytes = 20 * 1024 * 1024;
export const PublicationCoverUploadChunkSchema = z.strictObject({
  uploadId: z.uuid(),
  index: z.number().int().min(0).max(79),
  total: z.number().int().min(1).max(80),
  resolution: coverResolutionSchema,
  base64: z.string().min(4).max(Math.ceil(publicationCoverChunkBytes / 3) * 4 + 8)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/u),
}).refine(value => value.index < value.total, "PUBLICATION_COVER_CHUNK_INVALID");
