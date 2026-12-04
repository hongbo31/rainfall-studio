import type { AutoUpdater } from "electron";
import type { AppUpdateFailure, AppUpdateState, AppUpdateStatus } from "../shared/app-update";

const phaseSettings = {
  checking: { deadline: 60_000, failure: "check-failed", timeout: "check-timeout" },
  downloading: { deadline: 10 * 60_000, failure: "download-failed", timeout: "download-timeout" },
} as const;
type UpdatePhase = keyof typeof phaseSettings;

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

  const finish = (next: AppUpdateState, reason?: AppUpdateFailure) => {
    clearObservationTimeout();
    phase = undefined;
    state = next;
    failure = reason;
  };

  if (supported && feedUrl) {
    options.updater.on("update-available", () => {
      if (phase === "checking") observe("downloading");
    });
    options.updater.on("update-not-available", () => {
      if (phase === "checking") finish("up-to-date");
    });
    options.updater.on("update-downloaded", (_event, _notes, name) => {
      if (phase !== "downloading") return;
      releaseName = typeof name === "string" && name.trim() ? name.trim() : undefined;
      finish("downloaded");
    });
    options.updater.on("error", () => {
      if (phase) finish("error", failure ?? phaseSettings[phase].failure);
    });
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
      observe("checking");
      try {
        options.updater.setFeedURL({ url: feedUrl });
        options.updater.checkForUpdates();
      } catch {
        finish("error", phaseSettings.checking.failure);
      }
      return snapshot();
    },
    install() {
      if (state !== "downloaded") throw new Error("APP_UPDATE_NOT_READY");
      options.updater.quitAndInstall();
    },
  };
}
