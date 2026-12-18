import fs from "node:fs";
import path from "node:path";

const SCRATCH_PREFIXES = Object.freeze(["rainfall-perf-fixture-", "rainfall-core-perf-fixture-", "rainfall-renderer-perf-fixture-"]);

export function performanceFixtureRoot() {
  const configured = process.env.RAINFALL_PERF_FIXTURE_ROOT;
  const root = path.resolve(configured || path.resolve(process.cwd(), "..", "rainfall-studio-build", "performance-fixtures"));
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function createPerformanceFixture(prefix) {
  if (!SCRATCH_PREFIXES.includes(prefix)) throw Error("PERFORMANCE_FIXTURE_PREFIX_REJECTED");
  return fs.mkdtempSync(path.join(performanceFixtureRoot(), prefix));
}

export function removePerformanceFixture(folder, prefix) {
  if (!SCRATCH_PREFIXES.includes(prefix)) return false;
  const root = performanceFixtureRoot();
  const resolved = path.resolve(folder);
  if (!path.basename(resolved).startsWith(prefix) || path.dirname(resolved) !== root) return false;
  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}
