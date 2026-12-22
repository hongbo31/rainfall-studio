import type { AutoUpdater } from "electron";
import type { AppUpdateDownloadProgress, AppUpdateFailure, AppUpdateState, AppUpdateStatus } from "../shared/app-update";

const phaseSettings = {
  checking: { deadline: 60_000, failure: "check-failed", timeout: "check-timeout" },
  downloading: { deadline: 60 * 60_000, failure: "download-failed", timeout: "download-timeout" },
} as const;
type UpdatePhase = keyof typeof phaseSettings;
const firstAutomaticCheckDelayMs = 15_000;
const automaticCheckIntervalMs = 15 * 60_000;
const automaticInstallRetryMs = 15_000;
const automaticInstallNoticeMs = 10_000;
type PreparedUpdateFeed = { url: string; dispose: () => Promise<void> };
export type UpdateByteProgress = (receivedBytes: number, totalBytes: number) => void;
type Transfer = Omit<AppUpdateDownloadProgress, "idleSeconds"> & { lastBytesAt: number; sampleAt: number; sampleBytes: number };

function validatedFeedUrl(value: string): string | undefined {
  if (!value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      return undefined;
    }
    const normalized = url.toString();
    return normalized.endsWith("/") ? normalized : normalized + "/";
  } catch {
    return undefined;
  }
}

export function createAppUpdater(options: {
  updater: AutoUpdater;
  currentVersion: string;
  feedUrl: string;
  squirrelInstalled: boolean;
  squirrelFirstRun: boolean;
  canInstallAutomatically?: () => boolean;
  prepareInstall?: (automatic: boolean, shouldContinue: () => boolean) => Promise<boolean>;
  restartForUpdate?: (automatic: boolean) => void;
  prepareDeltaFeed?: (feedUrl: string, report: UpdateByteProgress) => Promise<PreparedUpdateFeed | undefined>;
  watchFullDownload?: (feedUrl: string, signal: AbortSignal, report: UpdateByteProgress) => void | Promise<void>;
}): {
  status(): AppUpdateStatus;
  check(): AppUpdateStatus;
  install(): Promise<boolean>;
  startAutomaticChecks(): void;
  stopAutomaticChecks(): void;
} {
  const supported = options.squirrelInstalled;
  const feedUrl = validatedFeedUrl(options.feedUrl);
  let state: AppUpdateState = !supported
    ? "unsupported"
    : feedUrl
      ? options.squirrelFirstRun ? "initializing" : "idle"
      : "not-configured";
  let releaseName: string | undefined;
  let phase: UpdatePhase | undefined;
  let failure: AppUpdateFailure | undefined;
  let deltaFeed: PreparedUpdateFeed | undefined;
  let nativeRunning = false;
  let observationTimeout: ReturnType<typeof setTimeout> | undefined;
  let transfer: Transfer | undefined;
  let fullObservation: AbortController | undefined;
  const checkAvailableAt = options.squirrelFirstRun ? Date.now() + 10_000 : 0;
  let automaticChecks = false;
  let automaticTimer: ReturnType<typeof setTimeout> | undefined;
  let lastCheckAt = -Infinity;
  let installTimer: ReturnType<typeof setTimeout> | undefined;
  let autoInstall: AppUpdateStatus["autoInstall"];
  let installing = false;

  function reportTransfer(kind: Transfer["kind"], receivedBytes: number, totalBytes: number) {
    if (!Number.isSafeInteger(receivedBytes) || !Number.isSafeInteger(totalBytes) ||
        receivedBytes < 0 || totalBytes <= 0 || receivedBytes > totalBytes) return;
    const now = Date.now();
    if (!transfer || transfer.kind !== kind || transfer.totalBytes !== totalBytes || receivedBytes < transfer.receivedBytes) {
      transfer = { kind, receivedBytes, totalBytes, bytesPerSecond: 0,
        lastBytesAt: now, sampleAt: now, sampleBytes: receivedBytes };
      return;
    }
    if (receivedBytes === transfer.receivedBytes) return;
    transfer.receivedBytes = receivedBytes;
    transfer.lastBytesAt = now;
    const elapsed = now - transfer.sampleAt;
    if (elapsed >= 1_000) {
      transfer.bytesPerSecond = (receivedBytes - transfer.sampleBytes) * 1_000 / elapsed;
      transfer.sampleBytes = receivedBytes;
      transfer.sampleAt = now;
    }
  }

  function clearTransfer() {
    fullObservation?.abort();
    fullObservation = undefined;
    transfer = undefined;
  }

  const clearObservationTimeout = () => {
    if (observationTimeout) clearTimeout(observationTimeout);
    observationTimeout = undefined;
  };

  const observe = (next: UpdatePhase) => {
    clearObservationTimeout();
    phase = next;
    state = next;
    failure = undefined;
    const { deadline, timeout } = phaseSettings[next];
    observationTimeout = setTimeout(() => {
      // Squirrel exposes events only. Keep the same native operation until it returns a terminal event.
      state = "error";
      failure = timeout;
      observationTimeout = undefined;
    }, deadline);
    observationTimeout.unref?.();
  };

  function disposeDeltaFeed() {
    const prepared = deltaFeed;
    deltaFeed = undefined;
    if (prepared) void Promise.resolve().then(() => prepared.dispose()).catch(() => undefined);
  }

  function finish(next: AppUpdateState, reason?: AppUpdateFailure) {
    clearObservationTimeout();
    clearTransfer();
    nativeRunning = false;
    disposeDeltaFeed();
    phase = undefined;
    state = next;
    failure = reason;
  }

  function startNative(url: string) {
    observe("checking");
    nativeRunning = true;
    const watch = options.watchFullDownload;
    if (url === feedUrl && watch) {
      clearTransfer();
      const observation = new AbortController();
      fullObservation = observation;
      try {
        void Promise.resolve(watch(url, observation.signal, (received, total) => {
          if (!observation.signal.aborted && nativeRunning && phase === "downloading")
            reportTransfer("full", received, total);
        })).catch(() => undefined);
      } catch {
        // A missing progress sample cannot block the native update.
      }
    } else if (url === feedUrl) clearTransfer();
    try {
      options.updater.setFeedURL({ url });
      options.updater.checkForUpdates();
    } catch {
      onNativeError();
    }
  }

  function retryFullFeed(): boolean {
    if (!deltaFeed || !feedUrl) return false;
    nativeRunning = false;
    disposeDeltaFeed();
    clearTransfer();
    observe("checking");
    queueMicrotask(() => startNative(feedUrl));
    return true;
  }

  function onNativeError() {
    if (!nativeRunning || !phase) return;
    if (!retryFullFeed()) finish("error", failure ?? phaseSettings[phase].failure);
  }

  if (supported && feedUrl) {
    options.updater.on("update-available", () => {
      if (nativeRunning && phase === "checking") observe("downloading");
    });
    options.updater.on("update-not-available", () => {
      if (nativeRunning && phase === "checking" && !retryFullFeed()) finish("up-to-date");
    });
    options.updater.on("update-downloaded", (_event, _notes, name) => {
      if (!nativeRunning || phase !== "downloading") return;
      releaseName = typeof name === "string" && name.trim() ? name.trim() : undefined;
      finish("downloaded");
      scheduleAutomaticInstall();
    });
    options.updater.on("error", onNativeError);
  }

  const snapshot = (): AppUpdateStatus => {
    if (state === "initializing" && Date.now() >= checkAvailableAt) state = "idle";
    const idleSeconds = transfer ? Math.max(0, Math.floor((Date.now() - transfer.lastBytesAt) / 1_000)) : 0;
    const download = transfer && { kind: transfer.kind, receivedBytes: transfer.receivedBytes, totalBytes: transfer.totalBytes,
      bytesPerSecond: idleSeconds >= 3 || transfer.receivedBytes === transfer.totalBytes ? 0 : transfer.bytesPerSecond,
      idleSeconds };
    return {
      supported,
      state,
      currentVersion: options.currentVersion,
      ...(automaticChecks ? { automatic: true } : {}),
      ...(releaseName ? { releaseName } : {}),
      ...(failure ? { failure } : {}),
      ...(autoInstall ? { autoInstall } : {}),
      ...(phase ? { pending: true } : {}),
      ...(download ? { download } : {}),
    };
  };

  function check(): AppUpdateStatus {
    if (!supported || !feedUrl || phase || state === "downloaded") return snapshot();
    if (Date.now() < checkAvailableAt) {
      state = "initializing";
      return snapshot();
    }
    lastCheckAt = Date.now();
    const prepareDeltaFeed = options.prepareDeltaFeed;
    if (prepareDeltaFeed) {
      observe("checking");
      void Promise.resolve().then(() => prepareDeltaFeed(feedUrl, (received, total) => {
        if (nativeRunning || !phase) return;
        if (phase === "checking") observe("downloading");
        reportTransfer("delta", received, total);
      })).then(prepared => {
        deltaFeed = prepared;
        startNative(prepared?.url ?? feedUrl);
      }, () => startNative(feedUrl));
    } else startNative(feedUrl);
    return snapshot();
  }

  function scheduleAutomaticCheck(delay: number) {
    if (!automaticChecks || state === "downloaded") return;
    automaticTimer = setTimeout(() => {
      automaticTimer = undefined;
      if (state === "downloaded") return;
      const remaining = automaticCheckIntervalMs - (Date.now() - lastCheckAt);
      if (remaining <= 0) check();
      scheduleAutomaticCheck(remaining > 0 ? remaining : automaticCheckIntervalMs);
    }, delay);
    automaticTimer.unref?.();
  }

  function automaticInstallAllowed() {
    return automaticChecks && state === "downloaded" && failure !== "install-failed" &&
      options.canInstallAutomatically?.() === true;
  }

  function scheduleAutomaticInstall(defer = false) {
    if (!automaticChecks || !options.canInstallAutomatically || state !== "downloaded" ||
        failure === "install-failed" || installing || installTimer) return;
    autoInstall = !defer && automaticInstallAllowed() ? "scheduled" : "waiting";
    const scheduled = autoInstall === "scheduled";
    installTimer = setTimeout(() => {
      installTimer = undefined;
      if (scheduled && automaticInstallAllowed()) void install(true).catch(() => undefined);
      else scheduleAutomaticInstall();
    }, scheduled ? automaticInstallNoticeMs : automaticInstallRetryMs);
    installTimer.unref?.();
  }

  async function install(automatic = false): Promise<boolean> {
    if (state !== "downloaded") throw Error("APP_UPDATE_NOT_READY");
    if (installing) return false;
    installing = true;
    clearTimeout(installTimer);
    installTimer = undefined;
    autoInstall = "installing";
    failure = undefined;
    let restarted = false;
    try {
      if (options.prepareInstall && !await options.prepareInstall(automatic, () => !automatic || automaticInstallAllowed()))
        return false;
      if (options.restartForUpdate) options.restartForUpdate(automatic);
      else options.updater.quitAndInstall();
      restarted = true;
      return true;
    } catch (error) {
      failure = "install-failed";
      throw error;
    } finally {
      if (!restarted) {
        installing = false;
        autoInstall = undefined;
        scheduleAutomaticInstall(true);
      }
    }
  }

  return {
    status: snapshot,
    check,
    startAutomaticChecks() {
      if (automaticChecks || !supported || !feedUrl) return;
      automaticChecks = true;
      scheduleAutomaticCheck(Math.max(firstAutomaticCheckDelayMs, checkAvailableAt - Date.now()));
      scheduleAutomaticInstall();
    },
    stopAutomaticChecks() {
      automaticChecks = false;
      if (automaticTimer) clearTimeout(automaticTimer);
      automaticTimer = undefined;
      clearTimeout(installTimer);
      installTimer = undefined;
      if (!installing) autoInstall = undefined;
    },
    install: () => install(),
  };
}
