import type {
  PerformanceTelemetryEvent,
  PerformanceTelemetryKind,
  PerformanceTelemetryName,
} from "../shared/contracts";

const BATCH_SIZE = 20;
const MAX_BUFFERED_EVENTS = 100;
const FLUSH_INTERVAL_MS = 5_000;
const SEND_TIMEOUT_MS = 5_000;

const allowedNames: Readonly<Record<PerformanceTelemetryKind, ReadonlySet<PerformanceTelemetryName>>> = {
  navigation: new Set(["response-start", "dom-interactive", "dom-content-loaded", "load"]),
  render: new Set(["page-commit"]),
  "long-task": new Set(["long-task"]),
  query: new Set(["snapshot", "snapshot-revision", "center-query", "scheduler-state"]),
};

const pending: PerformanceTelemetryEvent[] = [];
let installed = false;
let flushing = false;
let longTaskObserver: PerformanceObserver | undefined;

function push(
  kind: PerformanceTelemetryKind,
  name: PerformanceTelemetryName,
  durationMs?: number,
  metrics: Partial<Pick<PerformanceTelemetryEvent, "running" | "queued" | "automaticQueued" | "automaticCompleted" | "automaticSkipped">> = {},
) {
  if (!allowedNames[kind].has(name) || (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs < 0))) return;
  if (pending.length >= MAX_BUFFERED_EVENTS) pending.shift();
  pending.push({
    kind,
    name,
    ...(durationMs !== undefined ? { durationMs: Math.round(Math.min(durationMs, 3_600_000) * 10) / 10 } : {}),
    ...metrics,
    at: new Date().toISOString(),
  });
}

async function flush() {
  if (flushing || pending.length === 0) return;
  const recordTelemetry = window.rainfall?.performance?.recordTelemetry;
  if (typeof recordTelemetry !== "function") return;

  flushing = true;
  const batch = pending.splice(0, BATCH_SIZE);
  let timeout: number | undefined;
  try {
    await Promise.race([
      recordTelemetry({ events: batch }),
      new Promise<never>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error("PERFORMANCE_TELEMETRY_TIMEOUT")), SEND_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Metrics are best-effort. Avoid retrying an invoke whose main-process result timed out,
    // because it may already have been persisted and a retry would skew latency percentiles.
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout);
    flushing = false;
  }
}

function observeNavigation() {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!entry) return;
    push("navigation", "response-start", entry.responseStart - entry.startTime);
    push("navigation", "dom-interactive", entry.domInteractive - entry.startTime);
    push("navigation", "dom-content-loaded", entry.domContentLoadedEventEnd - entry.startTime);
    push("navigation", "load", entry.loadEventEnd - entry.startTime);
  } catch {
    // Performance APIs are optional in older embedded browser versions.
  }
}

function observeLongTasks() {
  if (typeof PerformanceObserver === "undefined") return;
  try {
    longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) push("long-task", "long-task", entry.duration);
    });
    longTaskObserver.observe({ type: "longtask", buffered: true });
  } catch {
    // The long-task entry type is not supported in every browser version.
  }
}

/** Start anonymous renderer metrics without adding synchronous work to the first paint. */
export function installPerformanceObserver() {
  if (installed || typeof window === "undefined" || typeof document === "undefined") return;
  installed = true;

  window.requestAnimationFrame(() => {
    observeLongTasks();
    if (document.readyState === "complete") observeNavigation();
    else window.addEventListener("load", observeNavigation, { once: true });
  });
  const flushTimer = window.setInterval(() => void flush(), FLUSH_INTERVAL_MS);
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") void flush();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", () => {
    void flush();
    longTaskObserver?.disconnect();
    window.clearInterval(flushTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }, { once: true });
}

export function recordPageCommit(durationMs: number) {
  push("render", "page-commit", durationMs);
}

export function recordRendererQuery(name: "snapshot" | "snapshot-revision" | "center-query", durationMs: number) {
  push("query", name, durationMs);
}

export function recordRendererSchedulerState(metrics: Partial<Pick<PerformanceTelemetryEvent, "running" | "queued" | "automaticQueued" | "automaticCompleted" | "automaticSkipped">>) {
  push("query", "scheduler-state", undefined, metrics);
}
