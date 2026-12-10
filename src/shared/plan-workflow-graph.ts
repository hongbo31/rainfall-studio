import { z } from "zod";

export const doubaoLyricsNode = "doubao_lyrics";
export function isDoubaoLyricWorkflow(graph?: { nodes: readonly string[] }) {
  return !!graph?.nodes.includes(doubaoLyricsNode);
}
const nodeId = z.string().regex(/^(lyrics|doubao_lyrics|creation|(text|music|publish):[a-z][a-z0-9_-]{0,79})$/);
const edge = z.strictObject({ from: nodeId, to: nodeId });
const coordinate = z.number().int().min(0).max(2000);
type Edge = z.infer<typeof edge>;

function nodeKind(id: string) {
  return id === "lyrics" || id === doubaoLyricsNode ? "text" : id.split(":", 1)[0];
}

function isWorkflowEdgeCompatible(edges: readonly Edge[], from: string, to: string) {
  const start = nodeKind(from), end = nodeKind(to);
  if (edges.some(link => link.to === to)) return false;
  const outgoing = edges.filter(link => link.from === from);
  if (start === "text") return outgoing.length === 0 && (end === "creation" || end === "music");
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
    const textNodes = graph.nodes.filter(id => nodeKind(id) === "text");
    const publicationNodes = graph.nodes.filter(id => nodeKind(id) === "publish");
    if (textNodes.length > 1 || publicationNodes.length > 1 || graph.nodes.length > 3) return false;
    const expected: Edge[] = [];
    if (textNodes[0]) expected.push({ from: textNodes[0], to: qishuiStudioNode });
    if (publicationNodes[0]) expected.push({ from: qishuiStudioNode, to: publicationNodes[0] });
    return graph.nodes.length === expected.length + 1 && graph.edges.length === expected.length &&
      expected.every(link => graph.edges.some(edge => edge.from === link.from && edge.to === link.to));
  }
  const kinds = graph.nodes.map(nodeKind);
  if (nodes.size !== graph.nodes.length || graph.edges.length !== nodes.size - 1 ||
    kinds.filter(kind => kind === "text").length !== 1 || kinds.filter(kind => kind === "music").length > 1 ||
    (!kinds.includes("creation") && !kinds.includes("music"))) return false;
  // Keep previously saved unavailable-node drafts readable. Save and execution validate their platform support.
  const accepted: Edge[] = [];
  for (const link of graph.edges) {
    if (!nodes.has(link.from) || !nodes.has(link.to) || !isWorkflowEdgeCompatible(accepted, link.from, link.to)) return false;
    accepted.push(link);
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
