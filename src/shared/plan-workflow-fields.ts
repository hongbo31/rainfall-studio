import { z } from "zod";
import { imageChoiceSchema } from "./platform-image";
import type { SongType } from "./local-artist";
import type { QishuiStudioInput } from "./qishui";

export const browserMusicProviders = {
  yourmusic: { label: "谱乐 AI", route: "pule_browser" },
  suno_cn: { label: "苏诺之音", route: "suno_cn_browser" },
} as const;
export type BrowserMusicProvider = keyof typeof browserMusicProviders;
export function browserMusicProvider(value: string | undefined): BrowserMusicProvider | undefined {
  return value && Object.hasOwn(browserMusicProviders, value) ? value as BrowserMusicProvider : undefined;
}

const lyricField = z.enum(["title", "alternateTitle", "style", "lyrics"]);
export const workflowLyricFields: Record<z.infer<typeof lyricField>, string> = {
  title: "歌名一",
  alternateTitle: "歌名二",
  style: "风格描述",
  lyrics: "歌词",
};

export const WorkflowPuleSchema = z.strictObject({
  accountId: z.uuid().optional(),
  inputs: z.strictObject({
    title: lyricField.optional(),
    alternateTitle: lyricField.optional(),
    style: lyricField.optional(),
    lyrics: lyricField.optional(),
  }),
});
export type WorkflowPule = z.infer<typeof WorkflowPuleSchema>;

export const WorkflowQishuiInputsSchema = WorkflowPuleSchema.shape.inputs.pick({ title: true, alternateTitle: true, style: true, lyrics: true })
  .extend({ inspiration: lyricField.optional() });
export type WorkflowQishuiInputs = z.infer<typeof WorkflowQishuiInputsSchema>;
export const defaultWorkflowQishuiInputs = { title: "title", alternateTitle: "alternateTitle", inspiration: "style", style: "style", lyrics: "lyrics" } as const satisfies WorkflowQishuiInputs;

export function workflowQishuiInputFields(creationMode: QishuiStudioInput["creationMode"],
  instrumental: boolean): readonly (keyof WorkflowQishuiInputs)[] {
  const titles = ["title", "alternateTitle"] as const;
  if (creationMode === "inspiration") return [...titles, "inspiration"];
  return instrumental ? [...titles, "style"] : [...titles, "lyrics", "style"];
}

export function workflowQishuiInputsComplete(inputs: WorkflowQishuiInputs | undefined,
  creationMode: QishuiStudioInput["creationMode"], instrumental: boolean) {
  return workflowQishuiInputFields(creationMode, instrumental).every(field => {
    const source = inputs?.[field];
    return !!source && (!instrumental || source !== "lyrics");
  });
}

export const WorkflowBrowserMusicSchema = WorkflowPuleSchema.extend({
  provider: z.enum(Object.keys(browserMusicProviders) as BrowserMusicProvider[]),
  creationMode: z.enum(["custom", "text"]).default("custom"),
  inputs: WorkflowPuleSchema.shape.inputs.extend({ inspiration: lyricField.optional() }),
  coverImage: imageChoiceSchema.partial({ profileId: true, modelId: true }).optional(),
}).superRefine((value, ctx) => {
  if (value.creationMode === "text" && value.provider !== "suno_cn")
    ctx.addIssue({ code: "custom", path: ["creationMode"], message: "只有苏诺之音支持文生音乐" });
  // `style` is the canonical source for both music style and text-to-music
  // inspiration. Keep `inspiration` readable for plans saved by older builds.
  if (value.creationMode === "text" && !(value.inputs.style ?? value.inputs.inspiration))
    ctx.addIssue({ code: "custom", path: ["inputs", "style"], message: "请选择文生音乐的灵感来源" });
});
export type WorkflowBrowserMusic = z.infer<typeof WorkflowBrowserMusicSchema>;

export function workflowBrowserMusic(workflow?: { browserMusic?: WorkflowBrowserMusic; pule?: WorkflowPule }): WorkflowBrowserMusic | undefined {
  return workflow?.browserMusic ?? (workflow?.pule && { ...workflow.pule, provider: "yourmusic", creationMode: "custom" });
}

export function workflowLyricComposition(songType?: SongType, workflow?: {
  browserMusic?: WorkflowBrowserMusic;
  pule?: WorkflowPule;
  qishuiStudio?: { creationMode: QishuiStudioInput["creationMode"]; inputs?: WorkflowQishuiInputs };
}): "vocal" | "instrumental" | "inspiration" {
  if (songType === "instrumental") return "instrumental";
  const qishui = workflow?.qishuiStudio;
  if (qishui?.creationMode === "inspiration") {
    const inputs = qishui.inputs ?? defaultWorkflowQishuiInputs;
    return inputs.inspiration === "lyrics" ? "vocal" : "inspiration";
  }
  const music = workflowBrowserMusic(workflow);
  if (music?.creationMode === "text") {
    const { title, alternateTitle, style, inspiration } = music.inputs;
    if (![title, alternateTitle, style ?? inspiration].includes("lyrics")) return "inspiration";
  }
  return "vocal";
}

export function workflowPuleInputsComplete(inputs: WorkflowPule["inputs"], instrumental: boolean, requireLyrics = true) {
  if (!inputs.title || !inputs.style) return false;
  if (!requireLyrics) return true;
  const mappedFields = [inputs.title, inputs.alternateTitle, inputs.style, inputs.lyrics];
  return instrumental ? !inputs.lyrics && !mappedFields.includes("lyrics") : !!inputs.lyrics;
}

export function withoutWorkflowLyrics<T extends WorkflowPule["inputs"]>(inputs: T): T {
  const entries = Object.entries(inputs);
  const instrumental = entries.filter(([field, source]) => field !== "lyrics" && source !== "lyrics");
  return instrumental.length === entries.length ? inputs : Object.fromEntries(instrumental) as T;
}
