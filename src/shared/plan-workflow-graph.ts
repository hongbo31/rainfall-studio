import { z } from "zod";

export const doubaoLyricsNode = "doubao_lyrics";
export function isDoubaoLyricWorkflow(graph?: { nodes: readonly string[] }) {
  return !!graph?.nodes.includes(doubaoLyricsNode);
}
export const tianyinLyricsNode = "tianyin_lyrics";
export function isTianyinLyricWorkflow(graph?: { nodes: readonly string[] }) {
  return !!graph?.nodes.includes(tianyinLyricsNode);
}
const nodeId = z.string().regex(/^(lyrics|doubao_lyrics|tianyin_lyrics|creation|(text|music|publish):[a-z][a-z0-9_-]{0,79})$/);
const edge = z.strictObject({ from: nodeId, to: nodeId });
const coordinate = z.number().int().min(0).max(2000);
type Edge = z.infer<typeof edge>;

export function workflowAncestors(graph: { edges: readonly Edge[] } | undefined, nodeId: string) {
  const visited = new Set([nodeId]);
  const ancestors: string[] = [];
  let node = nodeId;
  while (graph) {
    const upstream = graph.edges.find(link => link.to === node)?.from;
    if (!upstream || visited.has(upstream)) break;
    ancestors.push(upstream);
    visited.add(upstream);
    node = upstream;
  }
  return ancestors;
}

export function tianyinBeforeNaming(graph?: { edges: readonly Edge[] }) {
  return !!graph?.edges.some(edge => edge.from === tianyinLyricsNode && edge.to === "lyrics");
}

export function tianyinLyricUpstream(graph?: { edges: readonly Edge[] }) {
  const source = graph?.edges.find(link => link.to === tianyinLyricsNode)?.from;
  return source === "lyrics" || source?.startsWith("text:") ? source : undefined;
}

function nodeKind(id: string) {
  if (id === "lyrics" || id === doubaoLyricsNode || id === tianyinLyricsNode) return "lyrics";
  return id.split(":", 1)[0];
}

function isWorkflowEdgeCompatible(edges: readonly Edge[], from: string, to: string) {
  const start = nodeKind(from), end = nodeKind(to);
  if (edges.some(link => link.to === to)) return false;
  const outgoing = edges.filter(link => link.from === from);
  // 文本模型取提示词交给作词节点（网易天音 / 豆包作词），或者直接交给创作、生成节点。
  if (start === "text") return outgoing.length === 0 && (end === "lyrics" || end === "creation" || end === "music");
  // 作词节点把歌词交给创作中心或声音生成节点。
  if (start === "lyrics") return outgoing.length === 0 && (end === "creation" || end === "music" ||
    (from === "lyrics" && to === tianyinLyricsNode && !tianyinBeforeNaming({ edges })) ||
    (from === tianyinLyricsNode && to === "lyrics" && !tianyinLyricUpstream({ edges })));
  if (start === "creation") return end === "music" ? outgoing.length === 0 : end === "publish" &&
    outgoing.every(link => nodeKind(link.to) === "publish");
  return start === "music" && end === "publish";
}

export function canConnectPlanWorkflowNodes(edges: readonly Edge[], from: string, to: string) {
  return isWorkflowEdgeCompatible(edges, from, to);
}

export function localPublicationPlatform(graph?: { nodes: readonly string[]; edges: readonly Edge[] }) {
  if (!graph || graph.nodes.length !== 1 || graph.edges.length) return;
  const [node] = graph.nodes;
  if (node === "publish:fanqie") return "fanqie";
  if (node === "publish:netease") return "netease";
  if (node === "publish:migu") return "migu";
}

export function isLocalPublicationWorkflow(graph?: Parameters<typeof localPublicationPlatform>[0]) {
  return !!localPublicationPlatform(graph);
}

export const qishuiStudioNode = "music:qishui_studio";
export function isQishuiStudioWorkflow(graph?: Parameters<typeof localPublicationPlatform>[0]) {
  return !!graph?.nodes.includes(qishuiStudioNode);
}

export function qishuiStudioUsesLyrics(graph?: Parameters<typeof localPublicationPlatform>[0]) {
  return !!graph?.edges.some(edge => edge.to === qishuiStudioNode);
}

export const PlanWorkflowGraphSchema = z.strictObject({
  nodes: z.array(nodeId).min(1).max(24),
  edges: z.array(edge).max(23),
  positions: z.record(nodeId, z.strictObject({ x: coordinate, y: coordinate })).optional(),
}).refine(graph => {
  const nodes = new Set(graph.nodes);
  if (Object.keys(graph.positions ?? {}).some(id => !nodes.has(id))) return false;
  if (isLocalPublicationWorkflow(graph)) return true;
  if (isQishuiStudioWorkflow(graph)) {
    if (nodes.size !== graph.nodes.length) return false;
    // Qishui accepts either a text-model node or a dedicated lyric node. Keep
    // legacy `lyrics` graphs readable after lyric nodes gained their own kind.
    const upstreamNodes = graph.nodes.filter(id => ["text", "lyrics"].includes(nodeKind(id)));
    const publicationNodes = graph.nodes.filter(id => nodeKind(id) === "publish");
    const tianyinSource = nodes.has(tianyinLyricsNode) ? tianyinLyricUpstream(graph) : undefined;
    if (tianyinSource && !nodes.has(tianyinSource)) return false;
    const naming = tianyinBeforeNaming(graph);
    if (naming && (tianyinSource || !nodes.has("lyrics") || !nodes.has(tianyinLyricsNode))) return false;
    const musicSources = upstreamNodes.filter(id => id !== (naming ? tianyinLyricsNode : tianyinSource));
    if (musicSources.length > 1 || publicationNodes.length > 1) return false;
    const expected: Edge[] = [];
    if (naming) expected.push({ from: tianyinLyricsNode, to: "lyrics" });
    if (tianyinSource) expected.push({ from: tianyinSource, to: tianyinLyricsNode });
    if (musicSources[0]) expected.push({ from: musicSources[0], to: qishuiStudioNode });
    if (publicationNodes[0]) expected.push({ from: qishuiStudioNode, to: publicationNodes[0] });
    return graph.nodes.length === expected.length + 1 && graph.edges.length === expected.length &&
      expected.every(link => graph.edges.some(edge => edge.from === link.from && edge.to === link.to));
  }
  const kinds = graph.nodes.map(nodeKind);
  const count = (kind: string) => kinds.filter(item => item === kind).length;
  if (nodes.size !== graph.nodes.length || graph.edges.length !== nodes.size - 1 ||
    count("text") > 1 || count("lyrics") > (tianyinLyricUpstream(graph) === "lyrics" || tianyinBeforeNaming(graph) ? 2 : 1) || count("music") > 1 ||
    (!kinds.includes("creation") && !kinds.includes("music"))) return false;
  if (nodes.has(tianyinLyricsNode) && count("text") + count("lyrics") > 2) return false;
  // Keep previously saved unavailable-node drafts readable. Save and execution validate their platform support.
  const accepted: Edge[] = [];
  for (const link of graph.edges) {
    if (!nodes.has(link.from) || !nodes.has(link.to) || !isWorkflowEdgeCompatible(accepted, link.from, link.to)) return false;
    accepted.push(link);
  }
  // 必须是一条从起点串到终点的单链，不允许出现环或游离节点。
  const heads = graph.nodes.filter(id => !graph.edges.some(link => link.to === id));
  if (heads.length !== 1) return false;
  let walked = 1, cursor = heads[0];
  while (walked < graph.nodes.length) {
    const next = graph.edges.find(link => link.from === cursor);
    if (!next) return false;
    cursor = next.to;
    walked += 1;
  }
  return true;
}, "WORKFLOW_CONNECTIONS_REQUIRED");

export type PlanWorkflowGraph = z.infer<typeof PlanWorkflowGraphSchema>;
export const connectedPlanWorkflowGraph: PlanWorkflowGraph = {
  nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }],
};

export function workflowProvider(graph: PlanWorkflowGraph | undefined, role: "text" | "music") {
  const prefix = role + ":";
  return graph?.nodes.find(id => id.startsWith(prefix))?.slice(prefix.length);
}

export function workflowPublicationPlatforms(graph?: PlanWorkflowGraph) {
  return graph?.nodes.filter(id => id.startsWith("publish:")).map(id => id.slice("publish:".length)) ?? [];
}

export function workflowSequence(graph: PlanWorkflowGraph) {
  const steps: string[][] = [];
  let next = graph.nodes.filter(id => !graph.edges.some(edge => edge.to === id));
  while (next.length && steps.length < graph.nodes.length) {
    steps.push(next);
    next = graph.edges.filter(edge => next.includes(edge.from)).map(edge => edge.to);
  }
  return steps;
}
