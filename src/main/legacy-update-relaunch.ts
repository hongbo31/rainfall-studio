import fs from "node:fs";
import path from "node:path";

const previousDirectory = "app-0.12.0-preview48";
const targetDirectory = "app-0.12.0-preview57";

function receiptPath(executable: string) {
  const target = path.dirname(executable);
  if (path.basename(target).toLowerCase() !== targetDirectory) return;
  return path.join(target, ".rainfall-preview48-update");
}

export function recordLegacyUpdate(executable: string, args: readonly string[]) {
  if (args[0] !== "--squirrel-updated") return;
  const receipt = receiptPath(executable);
  if (!receipt) return;
  const oldExecutable = path.join(path.dirname(path.dirname(executable)), previousDirectory, path.basename(executable));
  if (!fs.existsSync(oldExecutable)) return;
  try {
    fs.writeFileSync(receipt, "", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") console.warn("LEGACY_UPDATE_RECEIPT_UNAVAILABLE");
  }
}

export function consumeLegacyUpdate(executable: string, args: readonly string[], workspace: string) {
  const receipt = receiptPath(executable);
  if (!receipt) return false;
  try {
    fs.unlinkSync(receipt);
  } catch {
    return false;
  }
  // The old updater relaunches through Squirrel with this exact argument
  // shape. Squirrel's shortcuts open the app with no workspace arguments.
  const [rootFlag, requestedRoot, backgroundFlag] = args;
  return rootFlag === "--rainfall-data-root" && !!requestedRoot &&
    path.isAbsolute(requestedRoot) && path.resolve(requestedRoot).toLowerCase() === path.resolve(workspace).toLowerCase() &&
    (args.length === 2 || (args.length === 3 && backgroundFlag === "--rainfall-background"));
}
