import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "../..");
export const qaBuildRoot = path.resolve(projectRoot, "..", path.basename(projectRoot) + "-build");
export const qaPerformanceRoot = path.join(qaBuildRoot, "performance-fixtures");

// Call only for fresh synthetic QA fixtures. This is the marker read by Build-QaArtifactRetention.ps1.
export function createQaArtifactDirectory(prefix, root = qaBuildRoot) {
  if (![qaBuildRoot, qaPerformanceRoot].includes(root) || !/^[a-z][a-z0-9-]+-$/u.test(prefix)) {
    throw Error("QA_ARTIFACT_LOCATION_REJECTED");
  }
  fs.mkdirSync(root, { recursive: true });
  if (fs.realpathSync(root).toLowerCase() !== root.toLowerCase()) throw Error("QA_ARTIFACT_ROOT_IS_LINKED");
  const directory = fs.mkdtempSync(path.join(root, prefix));
  const kind = "rainfall-studio-qa-artifact";
  const version = 1;
  const id = randomUUID();
  const createdAtUtc = new Date().toISOString().replace(/Z$/u, "0000Z");
  const sha256 = createHash("sha256").update([kind, version, directory.toLowerCase(), id, createdAtUtc].join("\n")).digest("hex");
  fs.writeFileSync(path.join(directory, ".rainfall-qa-artifact.json"), JSON.stringify({
    kind, version, directory, id, createdAtUtc, sha256,
  }), { flag: "wx" });
  return directory;
}
