import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ProviderTextJobSchema, ProviderTextRequestSchema, type ProviderTextResult } from "../shared/provider-text";
import type { ApiCredentials } from "./api-credentials";
import type { PerformanceEvent } from "./performance-telemetry";
import { markBrowserStage, recordBrowserStep, traceBrowserOperation, withBrowserStepLog } from "./browser-step-log";

type Options = {
  credentials: Pick<ApiCredentials, "withProviderTextAdapter" | "apiCredentialStatus">;
  rpc: (method: string, input?: unknown, traceId?: string) => Promise<any>;
  available: () => boolean;
  generation?: () => number;
  queue?: "lyricWriting";
  recordTiming?: (event: PerformanceEvent) => void;
  stepLogRoot?: string;
};
const { id, profileId, profileRevision, state, stopRequested } = ProviderTextJobSchema.shape;
const queueItem = z.object({ id, profileId, profileRevision, state, stopRequested, readyAt: z.string().optional() });
const lyricConcurrency = 2;

export function createProviderTextBroker(options: Options) {
  let busy = false, stopped = false, readingLyricQueue = false;
  let pendingLyricWake: { generation: number | undefined } | undefined;
  const activeLyricJobs = new Set<string>();
  const queue = options.queue ?? "providerText";
  const schema = options.queue ? queueItem : ProviderTextJobSchema;
  const recordTiming = options.queue === "lyricWriting" ? options.recordTiming : undefined;
  const rpc = async (action: string, input: unknown = {}, traceId?: string) => {
    const response = await options.rpc(`internal.${queue}.${action}`, input, traceId);
    if (!response.ok) throw Error(response.error?.code ?? "TEXT_RPC_FAILED");
    return response.value;
  };
  const readyJobs = async () => (await rpc("list") as unknown[]).map(raw => schema.parse(raw))
    .filter(job => job.state === "ready" && !job.stopRequested);

  async function processJob(job: z.infer<typeof queueItem>, guard: () => void): Promise<boolean> {
    const pickedAt = performance.now();
    const queueWaitMs = recordTiming && job.readyAt ? Date.now() - Date.parse(job.readyAt) : NaN;
    const traceId = recordTiming ? randomUUID() : undefined;
    try {
      guard();
      markBrowserStage("credential-check");
      const status = await traceBrowserOperation("wait", "credential-check", "text-credential-status", undefined,
        () => options.credentials.apiCredentialStatus({ profileId: job.profileId }));
      guard();
      if (!status.configured) {
        const reason = status.state === "unavailable" ? "SECURE_STORAGE_UNAVAILABLE" : "CREDENTIAL_REQUIRED";
        await recordBrowserStep("stage", "error", "credential-check", { code: reason });
        await rpc("note", { id: job.id, reason });
        return false;
      }
      return await options.credentials.withProviderTextAdapter({ profileId: job.profileId, expectedRevision: job.profileRevision }, async adapter => {
        guard();
        markBrowserStage("claim-provider-request");
        const claim = await traceBrowserOperation("wait", "claim-provider-request", "text-job-claim", undefined,
          () => rpc("claim", { id: job.id }, traceId));
        const request = ProviderTextRequestSchema.parse(claim.request);
        guard();
        const claimedAt = performance.now();
        const report = (stage: "queue" | "claim" | "connected" | "dispatch_allowed" | "dispatch" | "write_finished" | "response_headers" | "response_complete" | "response" | "unconfirmed" | "unsent", durationMs: number) => {
          if (!recordTiming || !Number.isFinite(durationMs) || durationMs < 0) return;
          try { recordTiming({ kind: "lyric-provider-phase", name: `${request.phase}.${stage}`,
            traceId, operationId: request.operationId, lyricJobId: job.id, durationMs }); }
          catch { /* Performance diagnostics must not affect the request. */ }
        };
        report("queue", queueWaitMs);
        report("claim", claimedAt - pickedAt);
        let dispatchedAt: number | undefined;
        let result: ProviderTextResult;
        try {
          markBrowserStage("provider-request");
          result = await traceBrowserOperation("wait", "provider-request", `text-provider-${request.phase}`, undefined,
            () => adapter.invoke(request, async () => {
            guard();
            const current = await rpc("context", { id: job.id }, traceId);
            guard();
            if (!current.dispatchAllowed || current.job.stopRequested || current.job.operationId !== request.operationId)
              throw Error("TEXT_DISPATCH_BLOCKED");
          }, recordTiming && (() => {
            if (dispatchedAt !== undefined) return;
            dispatchedAt = performance.now();
            report("dispatch", dispatchedAt - claimedAt);
          }), recordTiming && ((phase,elapsedMs) => {
            report(phase,elapsedMs);
          })));
        } catch {
          result = { operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
            status: "unknown", providerRequestId: null, providerModel: null, finishReason: null,
            httpStatus: null, usage: null, content: null, reason: "TEXT_OUTCOME_UNKNOWN" };
        }
        guard();
        const settledAt = performance.now();
        if (dispatchedAt !== undefined) report(result.httpStatus === null ? "unconfirmed" : "response", settledAt - dispatchedAt);
        else if (result.status === "confirmed_unsent") report("unsent", settledAt - claimedAt);
        if (result.status !== "complete") await recordBrowserStep("stage", "error", "provider-response", {
          code: result.reason ?? (result.status === "unknown" ? "TEXT_OUTCOME_UNKNOWN" : "TEXT_RESPONSE_INVALID") });
        markBrowserStage("record-provider-result");
        await traceBrowserOperation("wait", "record-provider-result", "text-result-persist", undefined,
          () => rpc("record", { id: job.id, operationId: request.operationId, result }, traceId));
        return true;
      }, guard);
    } catch (error) {
      guard();
      const message = error instanceof Error ? error.message : "";
      if (queue === "lyricWriting" && message === "LYRIC_STATE_NOT_READY") return false;
      const reason = ["CREDENTIAL_REQUIRED", "SECURE_STORAGE_UNAVAILABLE", "TEXT_TRANSPORT_UNAVAILABLE",
        "TEXT_PROFILE_OR_PRICE_REQUIRED", "REVISION_CONFLICT"].includes(message) ? message : "TEXT_CONFIGURATION_UNAVAILABLE";
      await recordBrowserStep("stage", "error", "text-api-execution", { code: reason });
      await rpc("note", { id: job.id, reason });
      return false;
    }
  }

  const hasLyricSlot = () => !readingLyricQueue && activeLyricJobs.size < lyricConcurrency;

  function resumeLyricWake() {
    if (!pendingLyricWake || !hasLyricSlot()) return;
    const { generation } = pendingLyricWake;
    pendingLyricWake = undefined;
    if (generation === options.generation?.()) void pump(true).catch(() => undefined);
  }

  async function pumpLyrics(guard: () => void, eventDriven: boolean, generation: number | undefined) {
    if (!hasLyricSlot()) return { processed: 0 };
    const started: Promise<boolean>[] = [];
    readingLyricQueue = true;
    try {
      const jobs = await readyJobs();
      guard();
      for (const job of jobs) {
        if (activeLyricJobs.has(job.id)) continue;
        if (activeLyricJobs.size >= lyricConcurrency) {
          if (eventDriven) pendingLyricWake = { generation };
          break;
        }
        activeLyricJobs.add(job.id);
        const execute = () => processJob(job, guard);
        started.push((options.stepLogRoot
          ? withBrowserStepLog(options.stepLogRoot, "text_api", job.id, execute)
          : execute()).finally(() => {
          activeLyricJobs.delete(job.id);
          resumeLyricWake();
        }));
      }
    } finally {
      readingLyricQueue = false;
      resumeLyricWake();
    }
    // A later poll can fill a free slot while an earlier HTTP request is pending.
    const completed = await Promise.all(started);
    return { processed: completed.filter(Boolean).length };
  }

  async function pump(eventDriven = false): Promise<{ processed: number }> {
    if (busy || stopped || !options.available()) return { processed: 0 };
    const epoch = options.generation?.();
    const guard = () => {
      if (stopped || !options.available() || options.generation?.() !== epoch) throw Error("WORKSPACE_CHANGED");
    };
    if (queue === "lyricWriting") return pumpLyrics(guard, eventDriven, epoch);
    busy = true;
    let processed = 0;
    try {
      for (const job of await readyJobs()) {
        if (await processJob(job, guard)) processed++;
      }
      return { processed };
    } finally {
      busy = false;
    }
  }

  return {
    stop() { stopped = true; pendingLyricWake = undefined; },
    wake() {
      if (queue !== "lyricWriting" || stopped || !options.available()) return;
      pendingLyricWake = { generation: options.generation?.() };
      resumeLyricWake();
    },
    pump: () => pump(),
  };
}
