import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { windowsPowerShellExecutable } from "../../shared/host-executable-paths";
import { physicalInboxHelperPath } from "./dot-rename-exclusive";
const known = new Map<string, number>();
const argumentsFor = (root: string) => [
  "-NoLogo", "-NoProfile", "-NonInteractive", "-File",
  physicalInboxHelperPath("dot-volume-facts.ps1"), "-Root", root,
];
const validFacts = (facts: any, dev: number) =>
  Number.isInteger(facts?.serial) && facts.serial === dev &&
  Number.isInteger(facts.flags) && facts.flags >= 0 && facts.flags <= 0xffffffff &&
  (facts.flags & 0x00400000) === 0;
/** Some virtual volumes report nlink=0. Accept only if native volume flags prove hardlinks unsupported. */
export function acceptableLinkCount(
  stat: { nlink: number; dev: number },
  file: string,
) {
  if (stat.nlink === 1) return true;
  if (stat.nlink !== 0 || process.platform !== "win32") return false;
  const root = path.parse(path.resolve(file)).root,
    key = root.toLowerCase() + "|" + stat.dev;
  if ((known.get(key) ?? 0) > Date.now()) return true;
  let facts;
  try {
    facts = JSON.parse(
      execFileSync(
        windowsPowerShellExecutable(),
        argumentsFor(root),
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
          maxBuffer: 4096,
        },
      ).trim(),
    );
  } catch {
    throw Error("DELIVERY_VOLUME_FACTS_UNAVAILABLE");
  }
  const valid = validFacts(facts, stat.dev);
  if (valid) known.set(key, Date.now() + 30000);
  return valid;
}

export async function acceptableLinkCountAsync(stat: { nlink: number; dev: number }, file: string) {
  if (stat.nlink === 1) return true;
  if (stat.nlink !== 0 || process.platform !== "win32") return false;
  const root = path.parse(path.resolve(file)).root, key = `${root.toLowerCase()}|${stat.dev}`;
  if ((known.get(key) ?? 0) > Date.now()) return true;
  let facts;
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(windowsPowerShellExecutable(), argumentsFor(root),
        { encoding: "utf8", windowsHide: true, timeout: 15_000, maxBuffer: 4_096 }, (error, value) => {
          if (error) reject(error);
          else resolve(value);
        });
    });
    facts = JSON.parse(stdout.trim());
  } catch { throw Error("DELIVERY_VOLUME_FACTS_UNAVAILABLE"); }
  const valid = validFacts(facts, stat.dev);
  if (valid) known.set(key, Date.now() + 30_000);
  return valid;
}
