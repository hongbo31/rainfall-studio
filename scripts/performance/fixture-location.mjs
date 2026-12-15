import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

const source = path.resolve(import.meta.dirname, "../..");
const SCRATCH_PREFIXES = Object.freeze(["rainfall-perf-fixture-", "rainfall-core-perf-fixture-", "rainfall-renderer-perf-fixture-"]);

export function performanceFixtureRoot() {
  const configured = process.env.RAINFALL_PERF_FIXTURE_ROOT;
  const root = path.resolve(configured || path.join(path.dirname(source), path.basename(source) + "-build", "performance-fixtures"));
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function createPerformanceFixture(prefix) {
  if (!SCRATCH_PREFIXES.includes(prefix)) throw Error("PERFORMANCE_FIXTURE_PREFIX_REJECTED");
  const root = performanceFixtureRoot();
  const canonicalRoot = fs.realpathSync.native(root);
  if (root.toLowerCase() !== canonicalRoot.toLowerCase()) throw Error("PERFORMANCE_FIXTURE_LINKED_ROOT");
  const directory = fs.mkdtempSync(path.join(canonicalRoot, prefix));
  const id = randomUUID();
  const ownerPid = process.pid;
  const createdAtUtc = new Date().toISOString().replace(/(\.\d{3})Z$/u, (_, millis) => millis + "0000Z");
  const kind = "rainfall-studio-qa-artifact";
  const version = 2;
  const digest = [kind, version, directory.toLowerCase(), id, createdAtUtc, ownerPid].join("\n");
  const sha256 = createHash("sha256").update(digest).digest("hex");
  const marker = { kind, version, directory, id, createdAtUtc, ownerPid, sha256 };
  fs.writeFileSync(path.join(directory, ".rainfall-qa-artifact.json"), JSON.stringify(marker) + "\n", { flag: "wx", flush: true });
  return directory;
}

export function removePerformanceFixture(folder, prefix) {
  if (!SCRATCH_PREFIXES.includes(prefix)) return false;
  const root = performanceFixtureRoot();
  const resolved = path.resolve(folder);
  if (!path.basename(resolved).startsWith(prefix) || path.dirname(resolved) !== root) return false;
  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}
