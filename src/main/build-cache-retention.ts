import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { executableOnPath, isExecutableFile, windowsPowerShellExecutable, windowsProgramDirectories } from "../shared/host-executable-paths";
import { schedulePreparedRetention } from "./fanqie/prepared-retention-schedule";

const runFile = promisify(execFile);
const retryMs = 60_000;

export function scheduleBuildCacheRetention(dataRoot: string, canRun: () => boolean) {
  const local = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !local || !path.isAbsolute(local)) return;
  const registration = path.join(local, "RainfallStudioLauncher", "build-cache-source.json");
  const script = path.join(__dirname.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2"),
    "build-cache-retention", "Build-CacheRetention.ps1");
  const pwsh = [process.env.RAINFALL_BUILD_CACHE_PWSH, windowsPowerShellExecutable(),
    ...windowsProgramDirectories().map(dir => path.join(dir, "PowerShell", "7", "pwsh.exe"))]
    .find(file => file && path.isAbsolute(file) && isExecutableFile(file)) ?? executableOnPath(["pwsh.exe"]);
  if (!pwsh || !isExecutableFile(script)) return;

  let running = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const sweep = async () => {
    if (retry) clearTimeout(retry);
    retry = undefined;
    if (running || !canRun() || !isExecutableFile(registration)) return;
    running = true;
    try {
      const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", script, "-DataRoot", dataRoot];
      const fingerprint = process.env.RAINFALL_BROWSER_BUILD_FINGERPRINT;
      if (fingerprint && /^[a-f0-9]{64}$/u.test(fingerprint)) args.push("-CurrentBrowserFingerprint", fingerprint);
      const workspace = process.env.RAINFALL_BROWSER_RETENTION_WORKSPACE;
      const snapshot = process.env.RAINFALL_BROWSER_RETENTION_SNAPSHOT;
      if (workspace && snapshot && path.isAbsolute(workspace) && path.isAbsolute(snapshot)) {
        args.push("-BrowserWorkspace", workspace, "-BrowserSnapshot", snapshot);
      }
      const { stdout } = await runFile(pwsh, args, { windowsHide: true, maxBuffer: 64 * 1024 });
      if (!stdout.trim()) return;
      const report = JSON.parse(stdout);
      if (report.status === "busy" && canRun()) retry = setTimeout(() => void sweep(), retryMs).unref();
      else if (report.status === "done") console.info("BUILD_CACHE_RETENTION", report);
    } catch {
      console.warn("BUILD_CACHE_RETENTION_INCOMPLETE");
    } finally {
      running = false;
    }
  };
  schedulePreparedRetention(sweep);
}
