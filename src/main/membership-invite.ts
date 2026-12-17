import fs from "node:fs";
import path from "node:path";
import { executableOnPath, isExecutableFile, windowsProgramDirectories } from "../shared/host-executable-paths";
import { normalizeInvitationCode } from "../shared/membership";

export const membershipInvitationScheme = "rainfall-studio";

export function membershipInvitationFromArguments(args: readonly string[]) {
  for (const argument of args) {
    const match = /^rainfall-studio:\/\/invite\/([A-Za-z0-9]{8})\/?$/i.exec(argument);
    if (match?.[0] === argument) return normalizeInvitationCode(match[1]);
  }
  return null;
}

export function membershipInvitationHandler(root: string, appData: string) {
  const local = process.env.LOCALAPPDATA;
  if (!local || !path.isAbsolute(local)) return null;
  const launcherRoot = path.join(local, "RainfallStudioLauncher");
  const pointerPath = path.join(launcherRoot, "verified-desktop.json");
  const samePath = (left: unknown, right: string) => typeof left === "string" && path.isAbsolute(left) &&
    path.normalize(left).toLowerCase() === path.normalize(right).toLowerCase();
  if (fs.existsSync(pointerPath)) {
    try {
      const pointer = JSON.parse(fs.readFileSync(pointerPath, "utf8").replace(/^\ufeff/, ""));
      if (pointer.format !== 1 || pointer.validation !== "accepted" ||
          !samePath(pointer.executable, process.execPath) || !samePath(pointer.dataRoot, root)) return null;
      const script = path.join(launcherRoot, "Launch-Verified.ps1");
      const executable = windowsProgramDirectories().map(folder => path.join(folder, "PowerShell", "7", "pwsh.exe"))
        .find(isExecutableFile) ?? executableOnPath(["pwsh.exe"]);
      if (!executable || !/\[string\]\s*\$InviteUrl\b/i.test(fs.readFileSync(script, "utf8"))) return null;
      return { executable, args: ["-NoProfile", "-WindowStyle", "Hidden", "-File", script, "-InviteUrl"] };
    } catch {
      return null;
    }
  }
  if (!samePath(root, path.join(appData, "RainfallStudio"))) return null;
  return { executable: process.execPath, args: ["--rainfall-data-root", root] };
}
