import { z } from "zod";
import { PlatformAccountIdSchema } from "./platform-accounts";
import { imageSelectionSchema, type ImageSelection } from "./platform-image";

export const FanqieArtistCreationSchema = PlatformAccountIdSchema.extend({
  artistId: z.uuid(),
  expectedRevision: z.number().int().positive(),
  confirmed: z.literal(true),
  avatarImage: imageSelectionSchema,
});
export const fanqieArtistAvatarMinEdge = 1024;
export const fanqieArtistAvatarDefaultEdge = 1440;
export const fanqieArtistAvatarMaxBytes = 5 * 1024 * 1024;

export type FanqieArtistAvatarType = "male" | "female" | "landscape";

export function fanqieArtistAvatarType(artist: { profile?: { gender?: string } }): FanqieArtistAvatarType {
  const gender = artist.profile?.gender;
  return gender === "male" || gender === "female" ? gender : "landscape";
}

export type FanqieArtistSinger = { version: "A" | "B"; name: string };
export type FanqieArtistCreationScope = {
  singers: FanqieArtistSinger[];
  coverResolution: number;
  avatarType: FanqieArtistAvatarType;
  avatarProfile: Pick<ImageSelection, "profileId" | "expectedRevision" | "modelId">;
};
export type FanqieArtistCreationResult = {
  artists: (FanqieArtistSinger & { status: "existing" | "created" })[];
};
