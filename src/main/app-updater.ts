import type { AutoUpdater } from "electron";
import type { AppUpdateFailure, AppUpdateState, AppUpdateStatus } from "../shared/app-update";

const phaseSettings = {
  checking: { deadline: 60_000, failure: "check-failed", timeout: "check-timeout" },
  downloading: { deadline: 60 * 60_000, failure: "download-failed", timeout: "download-timeout" },
} as const;
type UpdatePhase = keyof typeof phaseSettings;
type PreparedUpdateFeed = { url: string; dispose: () => Promise<void> };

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
  prepareDeltaFeed?: (feedUrl: string) => Promise<PreparedUpdateFeed | undefined>;
}): {
  status(): AppUpdateStatus;
  check(): AppUpdateStatus;
  install(): void;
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
  const checkAvailableAt = options.squirrelFirstRun ? Date.now() + 10_000 : 0;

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
    nativeRunning = false;
    disposeDeltaFeed();
    phase = undefined;
    state = next;
    failure = reason;
  }

  function startNative(url: string) {
    observe("checking");
    nativeRunning = true;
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
    });
    options.updater.on("error", onNativeError);
  }

  const snapshot = (): AppUpdateStatus => {
    if (state === "initializing" && Date.now() >= checkAvailableAt) state = "idle";
    return {
      supported,
      state,
      currentVersion: options.currentVersion,
      ...(releaseName ? { releaseName } : {}),
      ...(failure ? { failure } : {}),
      ...(phase ? { pending: true } : {}),
    };
  };

  return {
    status: snapshot,
    check() {
      if (!supported || !feedUrl || phase || state === "downloaded") return snapshot();
      if (Date.now() < checkAvailableAt) {
        state = "initializing";
        return snapshot();
      }
      const prepareDeltaFeed = options.prepareDeltaFeed;
      if (prepareDeltaFeed) {
        observe("checking");
        void Promise.resolve().then(() => prepareDeltaFeed(feedUrl)).then(prepared => {
          deltaFeed = prepared;
          startNative(prepared?.url ?? feedUrl);
        }, () => startNative(feedUrl));
      } else startNative(feedUrl);
      return snapshot();
    },
    install() {
      if (state !== "downloaded") throw new Error("APP_UPDATE_NOT_READY");
      options.updater.quitAndInstall();
    },
  };
}
