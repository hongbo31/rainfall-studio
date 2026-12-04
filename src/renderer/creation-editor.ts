import type { GenerationRouting } from "../shared/generation-config";
import type { SongType } from "../shared/local-artist";

export type CreationEditor = {
  title: string;
  alternateTitle?: string;
  lyrics: string;
  style: string;
  artistId: string | null;
  songType: SongType | null;
  vocalGender: "" | "male" | "female" | null;
  cover: boolean;
  music: boolean;
  routing: GenerationRouting;
  musicConsent: string;
};

export const emptyCreationEditor: CreationEditor = {
  title: "",
  lyrics: "",
  style: "",
  artistId: null,
  songType: null,
  vocalGender: null,
  cover: true,
  music: true,
  routing: {
    text: { source: "default" },
    image: { source: "default" },
    music: { source: "default" },
  },
  musicConsent: "",
};
