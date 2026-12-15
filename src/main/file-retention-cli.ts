import { lstat } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { cleanupExpiredDiagnostics } from "./diagnostic-retention";
import { sweepOfflineAccountBrowserCaches } from "./offline-account-cache-retention";
import { sweepOwnedTemporaryDirectories } from "./owned-temp-retention";
import { cleanupExpiredCrashReports } from "./runtime-artifact-retention";
import { acquireWorkspaceLease } from "./session-runtime";
import { sweepArchivedSunoWaves } from "./suno-staging-retention";

const runProcessCheck = promisify(execFile);
const windowsProfileCheck = `
$ErrorActionPreference = 'Stop'
$profilePath = $env:RAINFALL_RETENTION_IDLE_PROFILE.Replace('/', '\\')
foreach ($process in Get-CimInstance Win32_Process -Property Name,CommandLine) {
  if ((!$process.CommandLine -and $process.Name -match '^(chrome|msedge|chromium)\\.exe$') -or
      ($process.CommandLine -and $process.CommandLine.Replace('/', '\\').Contains($profilePath, [StringComparison]::OrdinalIgnoreCase))) {
    'busy'
    exit 0
  }
}
'idle'`;

async function isProfileIdle(pwsh: string, directory: string) {
  try {
    const { stdout } = await runProcessCheck(pwsh, ["-NoProfile", "-NonInteractive", "-Command", windowsProfileCheck], {
      env: { ...process.env, RAINFALL_RETENTION_IDLE_PROFILE: directory }, windowsHide: true, timeout: 5_000,
    });
    return stdout.trim() === "idle";
  } catch { return false; }
}

async function run() {
  const [mode, dataRoot, powershell, ...extra] = process.argv.slice(2);
  if (extra.length || (powershell && (process.platform !== "win32" || !path.isAbsolute(powershell))) ||
      !["--dry-run", "--apply"].includes(mode) || !dataRoot || !path.isAbsolute(dataRoot))
    throw Error("RETENTION_EXPLICIT_ABSOLUTE_DATA_ROOT_REQUIRED");
  const root = path.resolve(dataRoot);
  for (let current = root;; current = path.dirname(current)) {
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("RETENTION_UNSAFE_DATA_ROOT");
    if (path.dirname(current) === current) break;
  }
  const dryRun = mode === "--dry-run";
  const caches = () => powershell ? sweepOfflineAccountBrowserCaches(root, {
    dryRun, confirmProfileIdle: profile => isProfileIdle(powershell, profile),
  }) : undefined;
  if (dryRun) return { dryRun, ownedTemporary: await sweepOwnedTemporaryDirectories(root, { dryRun }),
    browserCaches: await caches(), sunoWaves: await sweepArchivedSunoWaves(root, { dryRun }) };

  let lease;
  try { lease = await acquireWorkspaceLease(root); }
  catch (error) {
    if (error instanceof Error && error.message === "WORKSPACE_ALREADY_OWNED") return { skipped: "workspace-active" };
    throw error;
  }
  try {
    const ownedTemporary = await sweepOwnedTemporaryDirectories(root);
    const diagnostics = await cleanupExpiredDiagnostics(root);
    const crashes = await cleanupExpiredCrashReports(root);
    const browserCaches = await caches();
    const sunoWaves = await sweepArchivedSunoWaves(root, { dryRun });
    return { ownedTemporary, diagnostics, crashes, browserCaches, sunoWaves,
      incomplete: !!(ownedTemporary.errors || diagnostics.failures || crashes.errors || browserCaches?.errors || sunoWaves.errors) };
  } finally {
    await lease.release();
  }
}

void run().then(result => console.log(JSON.stringify(result)), error => {
  console.error(error instanceof Error ? error.message : "RETENTION_FAILED");
  process.exitCode = 1;
});
