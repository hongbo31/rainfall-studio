import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { Studio } from "./studio";
import { hash } from "./database";
import { resolveConfiguredDownloadArchiveRoot } from "./download-archive";
import {
  invalidatedFanqieDownloadScan, prepareFanqieDownloadScan, scanFanqieDownloadArchive,
  type FanqieDownloadArchive, type PreparedFanqieDownloadScan,
} from "./fanqie-downloads";

const task = "rainfall.fanqie.downloadScan";
const maxPendingScans = 16;
const scanTimeoutMs = 150_000;
type Request = { id: number; prepared: PreparedFanqieDownloadScan };
type Phase = { name: string; durationMs: number; count?: number };
type Result = { id: number; archive: FanqieDownloadArchive; phases: Phase[] };
type PendingScan = {
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

// Reuse the Core bundle so browser preview and packaged clients load the
// same scanner entry point without an additional packaged runtime file.
export function startFanqieDownloadWorker() {
  if (isMainThread || workerData?.task !== task || !parentPort) return false;
  const port = parentPort;
  port.on("message", ({ id, prepared }: Request) => {
    const phases: Phase[] = [];
    let archive = scanFanqieDownloadArchive(prepared, (name, startedAt, count) => {
      phases.push({ name, durationMs: performance.now() - startedAt, count });
    });
    if (archive.root && !("failureCode" in prepared.settings)) {
      try { resolveConfiguredDownloadArchiveRoot(prepared.settings.downloadRoot); }
      catch { archive = invalidatedFanqieDownloadScan(prepared.request, "DOWNLOAD_ROOT_CHANGED"); }
    }
    port.postMessage({ id, archive, phases } satisfies Result);
  });
  return true;
}

export function createFanqieDownloadScanner(coreBundle: string) {
  const pending = new Map<number, PendingScan>();
  let worker: Worker | undefined;
  let nextId = 0;
  let closed = false;

  function stop(active: Worker, code: string) {
    if (worker !== active) return;
    worker = undefined;
    for (const scan of pending.values()) {
      clearTimeout(scan.timer);
      scan.reject(Error(code));
    }
    pending.clear();
    void active.terminate().catch(() => undefined);
  }

  function start() {
    const active = new Worker(coreBundle, { workerData: { task } });
    active.on("error", () => stop(active, "FANQIE_DOWNLOAD_SCAN_FAILED"));
    active.on("messageerror", () => stop(active, "FANQIE_DOWNLOAD_SCAN_FAILED"));
    active.on("exit", () => stop(active, "FANQIE_DOWNLOAD_SCAN_FAILED"));
    active.on("message", (result: Result) => {
      if (worker !== active) return;
      const scan = pending.get(result.id);
      if (!scan) return;
      clearTimeout(scan.timer);
      pending.delete(result.id);
      scan.resolve(result);
    });
    active.unref();
    return active;
  }

  async function scan(studio: Studio, input: unknown) {
    if (closed) throw Error("FANQIE_DOWNLOAD_SCAN_FAILED");
    const prepared = prepareFanqieDownloadScan(studio, input);
    if ("failureCode" in prepared.settings || !prepared.settings.downloadRoot.root)
      return scanFanqieDownloadArchive(prepared, studio.recordCorePerformancePhase.bind(studio));
    if (pending.size >= maxPendingScans) throw Error("FANQIE_DOWNLOAD_SCAN_FAILED");

    let active: Worker;
    try { active = worker ??= start(); }
    catch { throw Error("FANQIE_DOWNLOAD_SCAN_FAILED"); }
    const id = ++nextId;
    const result = await new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => stop(active, "OPERATION_TIMEOUT"), scanTimeoutMs);
      timer.unref();
      pending.set(id, { resolve, reject, timer });
      try { active.postMessage({ id, prepared } satisfies Request); }
      catch { stop(active, "FANQIE_DOWNLOAD_SCAN_FAILED"); }
    });
    for (const phase of result.phases)
      studio.recordCorePerformancePhase(phase.name, performance.now() - phase.durationMs, phase.count);

    // A settings write can now complete while the file work is in flight.
    const current = prepareFanqieDownloadScan(studio, input);
    return hash(current.settings) === hash(prepared.settings)
      ? result.archive
      : invalidatedFanqieDownloadScan(prepared.request, "FANQIE_DOWNLOADS_CHANGED");
  }

  return {
    scan,
    close() {
      closed = true;
      if (worker) stop(worker, "FANQIE_DOWNLOAD_SCAN_FAILED");
    },
  };
}
