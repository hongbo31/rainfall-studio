import { z } from "zod";
import { imageChoiceSchema } from "./platform-image";
import type { DoubaoLyricResult } from "./doubao-lyrics";
import type { LyricVersion } from "./lyric-writing";
import type { PlanCenterPlan } from "./plan-center";
import type { SongType } from "./local-artist";
import { tianyinLyricUpstream } from "./plan-workflow-graph";
import type { QishuiStudioInput } from "./qishui";

export const browserMusicProviders = {
  yourmusic: { label: "谱乐 AI", route: "pule_browser" },
  suno_cn: { label: "苏诺之音", route: "suno_cn_browser" },
} as const;
export type BrowserMusicProvider = keyof typeof browserMusicProviders;
export function browserMusicProvider(value: string | undefined): BrowserMusicProvider | undefined {
  return value && Object.hasOwn(browserMusicProviders, value) ? value as BrowserMusicProvider : undefined;
}

export function planLyricPromptEngine(plan: PlanCenterPlan) {
  return plan.workflow?.qishuiStudioSnapshot?.prompt ?? plan.workflowSnapshot?.miguCreation?.prompt ?? plan.workflowSnapshot?.template;
}

const lyricField = z.enum(["title", "alternateTitle", "style", "lyrics"]);
export const workflowLyricFields: Record<z.infer<typeof lyricField>, string> = {
  title: "歌名一",
  alternateTitle: "歌名二",
  style: "风格描述",
  lyrics: "歌词",
};

const workflowOutputKey = z.string().trim().min(1).max(200);
const musicOutputKey = z.union([lyricField, z.string().max(200).regex(/^(?:lyrics|tianyin_lyrics|text:[a-z][a-z0-9_-]{0,79})\.(?:title|alternateTitle|style|lyrics)$/u)]);

export const WorkflowPuleSchema = z.strictObject({
  accountId: z.uuid().optional(),
  inputs: z.strictObject({
    title: musicOutputKey.optional(),
    alternateTitle: musicOutputKey.optional(),
    style: musicOutputKey.optional(),
    lyrics: musicOutputKey.optional(),
  }),
});
export type WorkflowPule = z.infer<typeof WorkflowPuleSchema>;

// Reading a saved plan drops the former writingMode field and keeps its link.
export const WorkflowQishuiReleaseSchema = z.object({
  link: z.strictObject({
    nodeId: workflowOutputKey, field: workflowOutputKey,
  }).optional(),
  // The publisher accepts a text description; older plans used lyrics only.
  // Keep the persisted property name for compatibility while allowing style text.
  lyrics: z.strictObject({ nodeId: workflowOutputKey, field: z.enum(["lyrics", "style"]) }).optional(),
});
export type WorkflowQishuiRelease = z.infer<typeof WorkflowQishuiReleaseSchema>;
export const qishuiDefaultReleaseLink = { nodeId: "music:qishui_studio", field: "conversationUrl" } as const;
export const WorkflowQishuiInputsSchema = z.strictObject({
  title: workflowOutputKey.optional(),
  alternateTitle: workflowOutputKey.optional(),
  style: workflowOutputKey.optional(),
  lyrics: workflowOutputKey.optional(),
  inspiration: workflowOutputKey.optional(),
});
export type WorkflowQishuiInputs = z.infer<typeof WorkflowQishuiInputsSchema>;
export const defaultWorkflowQishuiInputs = { title: "title", alternateTitle: "alternateTitle", inspiration: "style", style: "style", lyrics: "lyrics" } as const satisfies WorkflowQishuiInputs;

export const WorkflowQishuiAiInputsSchema = z.strictObject({
  titleA: workflowOutputKey.optional(),
  titleB: workflowOutputKey.optional(),
  inspiration: z.array(workflowOutputKey).max(64),
});
export type WorkflowQishuiAiInputs = z.infer<typeof WorkflowQishuiAiInputsSchema>;
// Keep AI-writing plans created before source selectors compatible with their original behavior.
export const defaultWorkflowQishuiAiInputs = {
  titleA: "title", titleB: "alternateTitle", inspiration: ["style", "lyrics"],
} as const satisfies WorkflowQishuiAiInputs;

export type WorkflowNodeOutput = { key: string; label: string };
export const workflowLyricNodeOutputs: readonly WorkflowNodeOutput[] = Object.entries(workflowLyricFields)
  .map(([key, label]) => ({ key, label }));
// Saved plans can still contain references to the old catalog.
const lyricNodeOutputLabels = {
  ...workflowLyricFields,
  id: "版本标识",
  language: "语种", referenceTheme: "参考主题", creativeSummary: "创作摘要", rewriteNumber: "改写轮次",
  review: "评分结果", reviewIssue: "评分问题",
} satisfies Record<keyof LyricVersion, string>;
const doubaoNodeOutputLabels = {
  title: "歌名一", alternateTitle: "歌名二", style: "风格描述", lyrics: "歌词", blueprints: "参考蓝本",
} satisfies Record<keyof DoubaoLyricResult, string>;
export const workflowDoubaoNodeOutputs: readonly WorkflowNodeOutput[] = Object.entries(doubaoNodeOutputLabels)
  .map(([key, label]) => ({ key, label }));
const qishuiInspirationLabels = new Map([
  ...Object.entries(lyricNodeOutputLabels),
  ...Object.entries(doubaoNodeOutputLabels),
]);

export function workflowSourceIsLyrics(source?: string) {
  return source?.split(".").at(-1) === "lyrics";
}

export function tianyinNeedsUpstream(workflow?: Pick<NonNullable<PlanCenterPlan["workflow"]>, "titleOnly" | "tianyinLyrics" | "graph" | "qishuiStudio" | "browserMusic" | "pule">) {
  if (!workflow?.tianyinLyrics) return false;
  if (workflow.titleOnly) return true;
  const node = tianyinLyricUpstream(workflow.graph);
  if (!node) return false;
  if (workflow.tianyinLyrics.promptSource?.kind === "upstream") return true;
  const qishui = workflow.qishuiStudio;
  const sources = qishui?.writingMode === "ai"
    ? [qishui.aiInputs?.titleA, qishui.aiInputs?.titleB, ...(qishui.aiInputs?.inspiration ?? [])]
    : Object.values(qishui?.inputs ?? workflowBrowserMusic(workflow)?.inputs ?? {});
  return sources.some(source => source?.startsWith(node + "."));
}

export function workflowOutputText(outputs: Readonly<Record<string, unknown>> | undefined, key: string | undefined): string {
  if (!outputs || !key) return "";
  const path = key.split(".");
  const first = path[0];
  const isNodeOutput = path.length > 1 && (first === "lyrics" || first === "tianyin_lyrics" || first.startsWith("text:"));
  let value: unknown = isNodeOutput ? outputs.nodeOutputs : outputs;
  for (const part of path) {
    if (!part || part === "__proto__" || part === "prototype" || part === "constructor" ||
        !value || typeof value !== "object" || !Object.hasOwn(value, part)) return "";
    value = (value as Record<string, unknown>)[part];
  }
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(entry => workflowOutputText({ value: entry }, "value")).filter(Boolean).join("\n");
  try { return JSON.stringify(value) ?? ""; } catch { return ""; }
}

export function resolveQishuiAiSongInputs(input: {
  outputs?: Readonly<Record<string, unknown>>;
  customInspiration: string;
  sources?: WorkflowQishuiAiInputs;
  styleReference?: string;
  manualTitleA?: string;
  manualTitleB?: string;
}) {
  const outputs = input.outputs ?? {};
  const mapped = (source: string | undefined) => workflowOutputText(outputs, source);
  const titleA = input.sources?.titleA ? mapped(input.sources.titleA) : input.manualTitleA ?? "";
  const titleB = input.sources?.titleB ? mapped(input.sources.titleB) : input.manualTitleB ?? "";
  const references = [...new Set(input.sources?.inspiration)].flatMap(source => {
    const value = mapped(source).trim();
    const label = qishuiInspirationLabels.get(source.split(".").at(-1) ?? "") ?? source;
    return value ? [`【${label}】\n${value}`] : [];
  });
  const combined = [input.customInspiration.trim(), ...references, input.styleReference].filter(Boolean).join("\n\n");
  if (input.styleReference && combined.length > 50_000) throw Error("QISHUI_STYLE_REFERENCE_TOO_LONG");
  const inspiration = combined.slice(0, 50_000);
  return { titleA: Array.from(titleA).slice(0, 80).join(""), titleB: Array.from(titleB).slice(0, 80).join(""), inspiration };
}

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
    return !!source && (!instrumental || !workflowSourceIsLyrics(source));
  });
}

export const WorkflowBrowserMusicSchema = WorkflowPuleSchema.extend({
  provider: z.enum(Object.keys(browserMusicProviders) as BrowserMusicProvider[]),
  creationMode: z.enum(["custom", "text"]).default("custom"),
  inputs: WorkflowPuleSchema.shape.inputs.extend({ inspiration: musicOutputKey.optional() }),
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
  qishuiStudio?: Pick<QishuiStudioInput, "creationMode" | "writingMode"> & {
    inputs?: WorkflowQishuiInputs;
    aiInputs?: WorkflowQishuiAiInputs;
  };
}): "vocal" | "instrumental" | "inspiration" | "auto" {
  if (songType === "instrumental") return "instrumental";
  const qishui = workflow?.qishuiStudio;
  if (qishui?.writingMode === "ai") {
    const { titleA, titleB, inspiration } = qishui.aiInputs ?? defaultWorkflowQishuiAiInputs;
    if ([titleA, titleB].some(workflowSourceIsLyrics)) return "vocal";
    if (!inspiration.some(workflowSourceIsLyrics)) return "inspiration";
    return inspiration.every(workflowSourceIsLyrics) ? "vocal" : "auto";
  }
  if (qishui?.creationMode === "inspiration") {
    const inputs = qishui.inputs ?? defaultWorkflowQishuiInputs;
    return [inputs.title, inputs.alternateTitle, inputs.inspiration].some(workflowSourceIsLyrics) ? "vocal" : "inspiration";
  }
  const music = workflowBrowserMusic(workflow);
  if (music?.creationMode === "text") {
    const { title, alternateTitle, style, inspiration } = music.inputs;
    if (![title, alternateTitle, style, inspiration].some(workflowSourceIsLyrics)) return "inspiration";
  }
  return "vocal";
}

export function workflowPuleInputsComplete(inputs: WorkflowPule["inputs"], instrumental: boolean, requireLyrics = true) {
  if (!inputs.title || !inputs.style) return false;
  if (!requireLyrics) return true;
  const mappedFields = [inputs.title, inputs.alternateTitle, inputs.style, inputs.lyrics];
  return instrumental ? !inputs.lyrics && !mappedFields.some(workflowSourceIsLyrics) : !!inputs.lyrics;
}

export function withoutWorkflowLyrics<T extends WorkflowPule["inputs"] | WorkflowQishuiInputs>(inputs: T): T {
  const entries = Object.entries(inputs);
  const instrumental = entries.filter(([field, source]) => field !== "lyrics" && !workflowSourceIsLyrics(source));
  return instrumental.length === entries.length ? inputs : Object.fromEntries(instrumental) as T;
}
