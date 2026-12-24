export type AppUpdateState =
  | "unsupported"
  | "not-configured"
  | "initializing"
  | "idle"
  | "checking"
  | "downloading"
  | "downloaded"
  | "up-to-date"
  | "error";

export type AppUpdateFailure = "check-failed" | "check-timeout" | "download-failed" | "download-timeout" | "install-failed";

export interface AppUpdateDownloadProgress {
  kind: "delta" | "full";
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  idleSeconds: number;
}

export interface AppUpdateStatus {
  supported: boolean;
  state: AppUpdateState;
  currentVersion: string;
  automatic?: true;
  autoInstall?: "waiting" | "scheduled" | "installing";
  releaseName?: string;
  failure?: AppUpdateFailure;
  pending?: true;
  download?: AppUpdateDownloadProgress;
}
