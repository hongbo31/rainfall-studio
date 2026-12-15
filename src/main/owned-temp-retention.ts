import fs from "node:fs";
import path from "node:path";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";
import { inspectOwnedTemporaryDirectory, ownedDirectoryIdentity, ownedTemporaryKinds,
  ownedTemporaryProcessIsActive, removeOwnedTemporaryDirectory, type OwnedTemporaryKind } from "../shared/owned-temp";

type RetentionOptions = { now?: number; dryRun?: boolean; protectedRoots?: readonly string[] };

const lockName = ".rainfall-owned-temp-sweep.lock";
const lockStat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const lockIdentity = (state: fs.BigIntStats) => [state.dev, state.ino, state.ctimeNs, state.size].join(":");

function ownedSweepLock(root: string) {
  const file = path.join(root, lockName);
  const acquire = () => fs.openSync(file, "wx", 0o600);
  let lock: number;
  try { lock = acquire(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const previous = lockStat(file);
    if (!previous?.isFile() || previous.isSymbolicLink() || previous.nlink !== 1n || previous.size > 16) return;
    if (previous.size === 0n) {
      // A terminated process may have acquired the lock before storing its PID.
      if (Date.now() - Number(previous.mtimeMs) < 60_000) return;
    } else {
      const owner = fs.readFileSync(file, "utf8");
      if (!/^[1-9]\d{0,9}$/u.test(owner) || Number(owner) > 0x7fffffff ||
          ownedTemporaryProcessIsActive(Number(owner))) return;
    }
    const latest = lockStat(file);
    if (!latest || lockIdentity(previous) !== lockIdentity(latest)) return;
    fs.unlinkSync(file);
    try { lock = acquire(); }
    catch (retry) {
      if ((retry as NodeJS.ErrnoException).code === "EEXIST") return;
      throw retry;
    }
  }
  let acquired: fs.BigIntStats;
  try {
    fs.writeFileSync(lock, String(process.pid));
    acquired = fs.fstatSync(lock, { bigint: true });
  } finally { fs.closeSync(lock); }
  return () => {
    const latest = lockStat(file);
    if (latest && lockIdentity(acquired) === lockIdentity(latest)) fs.unlinkSync(file);
  };
}

function contains(ancestor: string, directory: string) {
  const relative = path.relative(ancestor, directory);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

export async function sweepOwnedTemporaryDirectories(dataRoot: string, options: RetentionOptions = {}) {
  const startedAt = new Date().toISOString();
  const report = {
    scanned: 0, eligible: 0, removed: 0, bytesEligible: 0, bytesRemoved: 0,
    skipped: {} as Record<string, number>, errors: 0, startedAt, endedAt: startedAt,
  };
  const skip = (reason: string) => { report.skipped[reason] = (report.skipped[reason] ?? 0) + 1; };
  const protectedRoots = options.protectedRoots ?? [];
  const now = options.now ?? Date.now();
  let release: (() => void) | undefined;
  try {
    if (!path.isAbsolute(dataRoot) || protectedRoots.some(root => !path.isAbsolute(root)) ||
        !Number.isFinite(now)) {
      skip("invalidRoot");
      return report;
    }
    const root = path.resolve(dataRoot);
    const rootIdentity = ownedDirectoryIdentity(root);
    if (!rootIdentity) {
      skip("invalidRoot");
      return report;
    }
    if (!options.dryRun) {
      release = ownedSweepLock(root);
      if (!release) {
        skip("sweepBusy");
        return report;
      }
    }

    for (const [kind, rule] of Object.entries(ownedTemporaryKinds)) {
      const parent = path.join(root, rule.scope);
      const parentIdentity = ownedDirectoryIdentity(parent);
      if (!parentIdentity) {
        if (lockStat(parent)) skip("invalidScope");
        continue;
      }
      const directories = await fs.promises.readdir(parent, { withFileTypes: true });
      for (const entry of directories) {
        if (!entry.name.startsWith(kind + "-")) continue;
        report.scanned++;
        try {
          const directory = path.join(parent, entry.name);
          if (protectedRoots.some(protectedRoot =>
            contains(protectedRoot, directory) || contains(directory, protectedRoot))) {
            skip("protected");
            continue;
          }
          const snapshot = inspectOwnedTemporaryDirectory(directory, kind as OwnedTemporaryKind);
          if (!snapshot || snapshot.owner.parentIdentity !== parentIdentity) {
            skip("unverified");
            continue;
          }
          if (now - snapshot.lastModifiedAt < diagnosticRetentionMs) {
            skip("withinRetention");
            continue;
          }
          if (ownedTemporaryProcessIsActive(snapshot.owner.ownerPid)) {
            skip("ownerActive");
            continue;
          }
          report.eligible++;
          report.bytesEligible += snapshot.bytes;
          if (options.dryRun) continue;
          if (ownedDirectoryIdentity(root) !== rootIdentity || !removeOwnedTemporaryDirectory(snapshot)) {
            skip("changed");
            continue;
          }
          report.removed++;
          report.bytesRemoved += snapshot.bytes;
        } catch {
          report.errors++;
        } finally {
          if (report.scanned % 32 === 0) await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
    }
  } catch {
    report.errors++;
  } finally {
    try { release?.(); }
    catch { report.errors++; }
    report.endedAt = new Date().toISOString();
  }
  return report;
}
