export type Mode = "production" | "simulation";
export type RpcResult =
  | { ok: true; value: any }
  | { ok: false; error: { code: string; message: string; activeRunId?: string } };
export type PerformanceTelemetryKind = "navigation" | "render" | "long-task" | "query";
export type PerformanceTelemetryName =
  | "response-start"
  | "dom-interactive"
  | "dom-content-loaded"
  | "load"
  | "page-commit"
  | "long-task"
  | "snapshot"
  | "snapshot-revision"
  | "center-query"
  | "bridge-call"
  | "scheduler-state";
export interface PerformanceTelemetryEvent {
  kind: PerformanceTelemetryKind;
  name: PerformanceTelemetryName;
  durationMs?: number;
  queueWaitMs?: number;
  sqlMs?: number;
  jsonMs?: number;
  rows?: number;
  bytes?: number;
  count?: number;
  running?: number;
  queued?: number;
  automaticQueued?: number;
  automaticCompleted?: number;
  automaticSkipped?: number;
  at?: string;
  traceId?: string;
}
export interface PerformanceTelemetryBatch {
  events: PerformanceTelemetryEvent[];
}
export interface Bridge {
  fanqieCatalog(action:'open'|'read'|'status'|'syncProfile',input?:unknown):Promise<RpcResult>;
  fanqieUpload(action:'configuration'|'saveConfiguration'|'publishBatch'|'authorizeExisting'|'publishConfigured'|'publishWork'|'status'|'pick'|'selectWork'|'check'|'prepare'|'upload'|'reconcile'|'recoverOpening'|'previewDownloads'|'publishDownloads'|'reconcileDownloads'|'openDownloadSigning'|'downloadStatus'|'openDownloadDiagnostics',input?:unknown):Promise<RpcResult>;
  tmeAiSubmission(action:'preflight'|'status'|'authorizeAndSubmit'|'reconcile',input?:unknown):Promise<RpcResult>;
  tmeAiPrepare(action:'inspect'|'register'|'list'|'context'|'start'|'run'|'reconcile'|'resumePicker'|'resumeCrop'|'connectBrowser'|'browserStatus'|'disconnectBrowser',input?:unknown):Promise<RpcResult>;
  productionFlow(action:'savePlan'|'enable'|'disable'|'trigger'|'list'|'context'|'next'|'approve'|'retry'|'capability'|'useManualAssets',input?:unknown):Promise<RpcResult>;
  liveText(action:'prepare'|'run'|'list'|'context',input?:unknown):Promise<RpcResult>;
  liveMusic(action:'stage'|'submit'|'status'|'import'|'recover'|'retryDownloads',input?:unknown):Promise<RpcResult>;
  remoteAssistConnection(action: import("./remote-assist").RemoteAssistConnectionAction, input?: unknown): Promise<RpcResult>;
  remoteAssist(action: import("./remote-assist").RemoteAssistAction, input?: unknown): Promise<RpcResult>;
  tmeLive(action:'inspect'|'run'|'review'|'act'|'cancel'|'sync'|'reconcile',input:unknown):Promise<RpcResult>;
  tmeInspect(input?: unknown): Promise<RpcResult>;
  tmeSaveDraft(input: unknown): Promise<RpcResult>;
  writeApiCredential(input: import("./api-profiles").CredentialInput): Promise<RpcResult>;
  clearApiCredential(input: import("./api-profiles").CredentialIdentity): Promise<RpcResult>;
  apiCredentialStatus(input: import("./api-profiles").CredentialStatusInput): Promise<RpcResult>;
  checkApiConnection(input: import("./api-profiles").CredentialIdentity): Promise<RpcResult>;
  call(method: string, input?: unknown): Promise<RpcResult>;
  pickImport(role: string, workId?: string, requestId?:string): Promise<RpcResult>;
  exportFile(kind: string, input?: unknown): Promise<RpcResult>;
  setMode(mode: Mode): Promise<RpcResult>;
  openOfficial(provider: string): Promise<RpcResult>;
  neteaseSession(action:'status'|'open'|'uploadPage'|'close',input:{accountId:string}):Promise<RpcResult>;
  neteaseTianyin(action:'status'|'open'|'writers'|'generate',input:{accountId:string;writer?:string;prompt?:string}):Promise<RpcResult>;
  performance: {
    recordTelemetry(batch: PerformanceTelemetryBatch): Promise<RpcResult>;
  };
}
declare global {
  interface Window {
    rainfall: Bridge;
  }
}

