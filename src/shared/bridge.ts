import type { Bridge, RpcResult } from "./contracts";

const channels = {
  fanqieCatalog: "rainfall:fanqie-catalog",
  fanqieUpload: "rainfall:fanqie-upload",
  tmeAiSubmission: "rainfall:tme-ai-submission",
  tmeAiPrepare: "rainfall:tme-ai-prepare",
  productionFlow: "rainfall:production-flow",
  liveText: "rainfall:live-text",
  liveMusic: "rainfall:live-music",
  remoteAssistConnection: "rainfall:remote-assist-connection",
  remoteAssist: "rainfall:remote-assist",
  tmeLive: "rainfall:tme:live",
  tmeInspect: "rainfall:tme:inspect",
  tmeSaveDraft: "rainfall:tme:run",
  writeApiCredential: "rainfall:api-credential:write",
  clearApiCredential: "rainfall:api-credential:clear",
  apiCredentialStatus: "rainfall:api-credential:status",
  checkApiConnection: "rainfall:api-credential:check",
  call: "rainfall:call",
  pickImport: "rainfall:import",
  exportFile: "rainfall:export",
  setMode: "rainfall:mode",
  openOfficial: "rainfall:official",
  neteaseSession: "rainfall:netease-session",
  neteaseTianyin: "rainfall:netease-tianyin",
  performance: "rainfall:performance-telemetry",
} as const satisfies Record<keyof Bridge, string>;

export type BridgeChannel = (typeof channels)[keyof Bridge];
const allowedChannels: ReadonlySet<string> = new Set(Object.values(channels));
const maxPendingBridgeCalls = 100;
const bridgeCallBatchSize = 20;

function newTraceId() {
  try { return globalThis.crypto.randomUUID(); }
  catch { return `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`; }
}

export function isBridgeChannel(channel: unknown): channel is BridgeChannel {
  return typeof channel === "string" && allowedChannels.has(channel);
}

export function createBridge(invoke: (channel: BridgeChannel, ...args: unknown[]) => Promise<RpcResult>): Bridge {
  const pendingCallMetrics: Array<{kind:"query";name:"bridge-call";durationMs:number;traceId:string;at:string}> = [];
  let flushingCallMetrics = false;
  const flushCallMetrics = () => {
    if (flushingCallMetrics || pendingCallMetrics.length === 0) return;
    flushingCallMetrics = true;
    const events = pendingCallMetrics.splice(0, bridgeCallBatchSize);
    void invoke(channels.performance, { events }).catch(() => undefined).finally(() => {
      flushingCallMetrics = false;
      if (pendingCallMetrics.length >= bridgeCallBatchSize) flushCallMetrics();
    });
  };
  return Object.freeze({
    fanqieCatalog: (action, input = {}) => invoke(channels.fanqieCatalog, action, input),
    fanqieUpload: (action, input = {}) => invoke(channels.fanqieUpload, action, input),
    tmeAiSubmission: (action, input = {}) => invoke(channels.tmeAiSubmission, action, input),
    tmeAiPrepare: (action, input = {}) => invoke(channels.tmeAiPrepare, action, input),
    productionFlow: (action, input = {}) => invoke(channels.productionFlow, action, input),
    liveText: (action, input = {}) => invoke(channels.liveText, action, input),
    liveMusic: (action, input = {}) => invoke(channels.liveMusic, action, input),
    remoteAssistConnection: (action, input = {}) => invoke(channels.remoteAssistConnection, action, input),
    remoteAssist: (action, input = {}) => invoke(channels.remoteAssist, action, input),
    tmeLive: (action, input) => invoke(channels.tmeLive, { action, input }),
    tmeInspect: (input = {}) => invoke(channels.tmeInspect, input),
    tmeSaveDraft: input => invoke(channels.tmeSaveDraft, input),
    writeApiCredential: input => invoke(channels.writeApiCredential, input),
    clearApiCredential: input => invoke(channels.clearApiCredential, input),
    apiCredentialStatus: input => invoke(channels.apiCredentialStatus, input),
    checkApiConnection: input => invoke(channels.checkApiConnection, input),
    call: (method, input = {}) => {
      const traceId = newTraceId();
      const startedAt = globalThis.performance.now();
      const startedAtIso = new Date().toISOString();
      return invoke(channels.call, method, input, traceId).then(result => {
        if (pendingCallMetrics.length >= maxPendingBridgeCalls) pendingCallMetrics.shift();
        pendingCallMetrics.push({kind:"query",name:"bridge-call",durationMs:Math.round((globalThis.performance.now()-startedAt)*10)/10,traceId,at:startedAtIso});
        if (pendingCallMetrics.length >= bridgeCallBatchSize) flushCallMetrics();
        return result;
      }, error => {
        if (pendingCallMetrics.length >= maxPendingBridgeCalls) pendingCallMetrics.shift();
        pendingCallMetrics.push({kind:"query",name:"bridge-call",durationMs:Math.round((globalThis.performance.now()-startedAt)*10)/10,traceId,at:startedAtIso});
        if (pendingCallMetrics.length >= bridgeCallBatchSize) flushCallMetrics();
        throw error;
      });
    },
    pickImport: (role, workId, requestId) => {
      if (requestId !== undefined) return invoke(channels.pickImport, role, workId, requestId);
      if (workId !== undefined) return invoke(channels.pickImport, role, workId);
      return invoke(channels.pickImport, role);
    },
    exportFile: (kind, input = {}) => invoke(channels.exportFile, kind, input),
    setMode: mode => invoke(channels.setMode, mode),
    openOfficial: provider => invoke(channels.openOfficial, provider),
    neteaseSession: (action, input = {}) => invoke(channels.neteaseSession, action, input),
    neteaseTianyin: (action, input = {}) => invoke(channels.neteaseTianyin, action, input),
    performance: Object.freeze({
      recordTelemetry: batch => {
        flushCallMetrics();
        return invoke(channels.performance, batch);
      },
    }),
  } satisfies Bridge);
}


