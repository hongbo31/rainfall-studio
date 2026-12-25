import { apiProviders, textProviderBaseUrls } from "./api-profiles";
import type { AccountProvider } from "./platform-accounts";
import { PlatformTargetSchema, publicationPlatforms, type PlatformTarget } from "./platform-config";
import { browserMusicProviders, workflowDoubaoNodeOutputs, workflowLyricNodeOutputs, type WorkflowNodeOutput } from "./plan-workflow-fields";
import { doubaoLyricsNode, qishuiStudioNode, tianyinLyricsNode, workflowAncestors, type PlanWorkflowGraph } from "./plan-workflow-graph";
import { puleCreateUrl, puleLoginUrl } from "./pule-browser";
import { qishuiCreateUrl, qishuiOrigin } from "./qishui";
import { miguPortalUrl } from "./migu";

export const sunoCnOrigin = "https://www.suno.cn";
const arkConsole = "https://ark.volcengine.com/region:cn-beijing/overview";

export const platformPageUrls = {
  fanqie: "https://www.novelfm.com/creator/music/home",
  migu: miguPortalUrl,
  netease: "https://music.163.com/st/musician",
  netease_tianyin: "https://music.163.com/st/tianyin",
  qishui: qishuiCreateUrl,
  qqmusic: "https://y.tencentmusic.com/",
  kugou: "https://y.tencentmusic.com/",
  tme: "https://y.tencentmusic.com/",
  douyin: "https://creator.douyin.com/",
  yourmusic: puleCreateUrl,
  suno: "https://suno.com",
  suno_cn: "https://11619989.share.suno.cn/home/#/?from=invite&invite_id=11619989",
  miaoxiang: qishuiOrigin + "/studio",
  deepseek: "https://platform.deepseek.com/",
  doubao: arkConsole,
  doubao_web: "https://www.doubao.com/chat?channel=YR6cn",
  doubao_image: arkConsole,
  openai_image: "https://platform.openai.com/api-keys",
  zhipu_image: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
  codex_cli: "https://chatgpt.com/codex",
  claude_code: "https://claude.ai/code",
} as const;

export function platformAccountLoginUrl(provider: AccountProvider) {
  return provider === "yourmusic" ? puleLoginUrl : platformPageUrls[provider];
}

export type WorkflowNodeDefinition = {
  id: string;
  label: string;
  kind: "lyrics" | "creation" | "text" | "music" | "publish";
  available: boolean;
  reason?: string;
  /** Named plan form adapter; the adapter persists the same contract as the platform module. */
  planSettings?: "qishuiStudio" | "browserMusic" | "publication";
  /** Complete user-facing values this node makes available to downstream plan nodes. */
  outputs?: readonly WorkflowNodeOutput[];
};

export const workflowCategoryLabels = {
  creation: "创作工具",
  text: "文本模型",
  music: "歌曲生成",
  publish: "发布平台",
} as const;

export type PublicationWorkflowHandler = NonNullable<(typeof publicationPlatforms)[number]["handler"]>;

export function publicationWorkflowHandler(target: string): PublicationWorkflowHandler | undefined {
  return publicationPlatforms.find(platform => platform.id === target)?.handler;
}

const providerNodes = apiProviders.flatMap<WorkflowNodeDefinition>(provider => {
  if (provider.kind === "image" || provider.id === "miaoxiang") return [];
  const available = provider.kind === "text"
    ? Object.hasOwn(textProviderBaseUrls, provider.id)
    : "musicApiChannel" in provider;
  return [{
    id: `${provider.kind}:${provider.id}`,
    label: provider.name,
    kind: provider.kind,
    available,
    ...(provider.kind === "text" ? { outputs: workflowLyricNodeOutputs } : {}),
    ...(available ? {} : { reason: provider.state }),
  }];
});

export const workflowNodesCatalog: readonly WorkflowNodeDefinition[] = [
  { id: "lyrics", label: "AI作词", kind: "lyrics", available: true, outputs: workflowLyricNodeOutputs },
  { id: doubaoLyricsNode, label: "豆包网页版", kind: "lyrics", available: true, outputs: workflowDoubaoNodeOutputs },
  { id: tianyinLyricsNode, label: "网易天音", kind: "lyrics", available: true,
    outputs: [{ key: "title", label: "网易天音-歌名" }, { key: "lyrics", label: "网易天音-歌词" }] },
  { id: "creation", label: "创作中心", kind: "creation", available: true },
  ...providerNodes,
  { id: "music:suno_cn", label: browserMusicProviders.suno_cn.label, kind: "music", available: true },
  ...publicationPlatforms.map(({ id, label, handler }): WorkflowNodeDefinition => ({
    id: `publish:${id}`,
    label,
    kind: "publish",
    available: !!handler,
    ...(handler ? {} : { reason: "暂不支持工作流发布" }),
  })),
  { id: qishuiStudioNode, label: "妙响 · 生成歌曲", kind: "music", available: true, planSettings: "qishuiStudio",
    outputs: [{ key: "writingMode", label: "写歌模式" }, { key: "title", label: "歌名一" },
      { key: "alternateTitle", label: "歌名二" }, { key: "conversationUrl", label: "汽水作曲对话地址" },
      { key: "projectUrl", label: "汽水工程跳转链接" }] },
];

export function musicUpstreamOutputs(graph: PlanWorkflowGraph | undefined, nodeId: string, catalog = workflowNodesCatalog, titleOnly = false) {
  const nodes = workflowAncestors(graph, nodeId).flatMap(id => {
    const node = catalog.find(entry => entry.id === id);
    return node?.outputs?.length && (node.kind === "text" || node.kind === "lyrics") ? [node] : [];
  });
  return nodes.flatMap((node, index) => {
    if (titleOnly && index > 0 && node.id === "lyrics")
      return node.outputs!.filter(output => output.key === "title" || output.key === "alternateTitle")
        .map(output => ({ key: "lyrics." + output.key, label: node.label + "-" + output.label }));
    const outputs = index === 0 ? node.outputs! : node.outputs!.filter(output =>
      workflowLyricNodeOutputs.some(field => field.key === output.key));
    if (titleOnly && !index && node.id === tianyinLyricsNode)
      return workflowLyricNodeOutputs.map(output => ({ ...output, label: output.key === "title" || output.key === "alternateTitle"
        ? "AI作词-" + output.label : "网易天音-" + output.label }));
    const options = outputs.map(output => index === 0 ? output
      : { key: `${node.id}.${output.key}`, label: `${node.label}-${output.label}` });
    if (index === 0 && node.id === tianyinLyricsNode) options.push(
      { key: "alternateTitle", label: "默认 · 网易天音歌名（B 版）" },
      { key: "style", label: "默认 · 网易天音作词人曲风" },
    );
    return options;
  });
}

export function qishuiReleaseSources(graph?: PlanWorkflowGraph, catalog = workflowNodesCatalog) {
  const sources: { nodeId: string; field: string; label: string }[] = [];
  const visited = new Set(["publish:qishui"]);
  let next = "publish:qishui";
  while (graph) {
    const upstream = graph.edges.find(edge => edge.to === next)?.from;
    if (!upstream || visited.has(upstream)) break;
    visited.add(upstream);
    const node = catalog.find(entry => entry.id === upstream);
    if (node) {
      const outputs = node.id === tianyinLyricsNode ? [...(node.outputs ?? []),
        { key: "style", label: "网易天音作词人曲风" }] : node.outputs ?? [];
      for (const output of outputs)
        sources.push({ nodeId: upstream, field: output.key, label: node.label + " · " + output.label });
    }
    next = upstream;
  }
  return sources;
}

export function publicationPlatformOptions(nodes: readonly WorkflowNodeDefinition[] = workflowNodesCatalog) {
  const platforms = new Map<PlatformTarget, { id: PlatformTarget; label: string; node: WorkflowNodeDefinition }>();
  for (const node of nodes) {
    if (node.kind !== "publish" || !node.id.startsWith("publish:")) continue;
    const { data: id } = PlatformTargetSchema.safeParse(node.id.slice("publish:".length));
    if (id && !platforms.has(id)) platforms.set(id, { id, label: node.label, node });
  }
  return [...platforms.values()];
}
