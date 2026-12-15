import fs from "node:fs";
import path from "node:path";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";
import { ownedDirectoryIdentity } from "../shared/owned-temp";

type CacheSweepOptions = {
  now?: number;
  dryRun?: boolean;
  protectedRoots?: readonly string[];
  /** Caller must verify that no browser, or process that could open it, owns this profile. */
  confirmProfileIdle: (absoluteProfile: string) => boolean | Promise<boolean>;
};

const cacheNames = ["Cache", "Code Cache", "GPUCache"];
const accountIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
type Entry = { file: string; identity: string; bytes: number; directory: boolean };
const readStat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const fingerprint = (stat: fs.BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(":");

function overlaps(a: string, b: string) {
  return [path.relative(a, b), path.relative(b, a)].some(relative =>
    !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

/** Treat a Chromium cache, including its index, as one disposable unit. */
async function expiredCache(directory: string, now: number) {
  if (!ownedDirectoryIdentity(directory)) return;
  const pending = [directory];
  const contents: Entry[] = [];
  while (pending.length > 0) {
    const file = pending.pop()!;
    const stat = readStat(file);
    if (!stat || stat.isSymbolicLink() || stat.ino === 0n || now - Number(stat.mtimeMs) < diagnosticRetentionMs) return;
    if (stat.isDirectory()) {
      const entries = await fs.promises.readdir(file);
      if (contents.length + pending.length + entries.length > 40_000) return;
      for (const entry of entries.sort().reverse()) pending.push(path.join(file, entry));
    } else if (!stat.isFile() || stat.nlink !== 1n) return;
    contents.push({
      file, identity: fingerprint(stat), bytes: stat.isFile() ? Number(stat.size) : 0, directory: stat.isDirectory(),
    });
    if (contents.length % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve));
  }
  return contents;
}

export async function sweepOfflineAccountBrowserCaches(dataRoot: string, options: CacheSweepOptions) {
  const report = { scanned: 0, eligible: 0, removed: 0, bytesEligible: 0, bytesRemoved: 0, skipped: 0, errors: 0 };
  const now = options.now ?? Date.now();
  const protectedRoots = options.protectedRoots ?? [];
  try {
    if (!Number.isFinite(now) || !path.isAbsolute(dataRoot) || protectedRoots.some(root => !path.isAbsolute(root))) {
      report.skipped++;
      return report;
    }
    const accounts = path.join(path.resolve(dataRoot), "browser-sessions", "accounts");
    const accountsIdentity = ownedDirectoryIdentity(accounts);
    if (!accountsIdentity) return report;
    for (const account of await fs.promises.readdir(accounts)) {
      if (!accountIdPattern.test(account)) continue;
      const profile = path.join(accounts, account);
      if (!ownedDirectoryIdentity(profile) || !await options.confirmProfileIdle(profile)) {
        report.skipped++;
        continue;
      }
      for (const parent of [profile, path.join(profile, "Default")]) {
        if (!ownedDirectoryIdentity(parent)) continue;
        for (const name of cacheNames) {
          const directory = path.join(parent, name);
          if (!readStat(directory)) continue;
          report.scanned++;
          try {
            if (protectedRoots.some(root => overlaps(directory, root))) {
              report.skipped++;
              continue;
            }
            const entries = await expiredCache(directory, now);
            if (!entries) {
              report.skipped++;
              continue;
            }
            const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
            report.eligible++;
            report.bytesEligible += bytes;
            if (options.dryRun) continue;

            if (!await options.confirmProfileIdle(profile) || ownedDirectoryIdentity(accounts) !== accountsIdentity ||
                !ownedDirectoryIdentity(directory) || entries.some(entry => {
                  const current = readStat(entry.file);
                  return !current || current.isSymbolicLink() || fingerprint(current) !== entry.identity;
                })) {
              report.skipped++;
              continue;
            }
            // The snapshot starts at the verified absolute cache directory. Remove only
            // the inspected entries, deepest first, and never follow links or new names.
            for (const entry of entries.slice().reverse()) {
              const current = readStat(entry.file);
              if (!current || current.isSymbolicLink() || !ownedDirectoryIdentity(path.dirname(entry.file)))
                throw Error("OFFLINE_CACHE_CHANGED");
              if (entry.directory) {
                // Removing child files changes a directory's timestamp.
                const stable = entry.identity.split(":").slice(0, 2).join(":");
                if (!current.isDirectory() || [current.dev, current.ino].join(":") !== stable)
                  throw Error("OFFLINE_CACHE_CHANGED");
                fs.rmdirSync(entry.file);
              } else {
                if (!current.isFile() || fingerprint(current) !== entry.identity) throw Error("OFFLINE_CACHE_CHANGED");
                fs.unlinkSync(entry.file);
                report.bytesRemoved += entry.bytes;
              }
            }
            report.removed++;
          } catch {
            report.errors++;
          }
        }
      }
    }
  } catch { report.errors++; }
  return report;
}
