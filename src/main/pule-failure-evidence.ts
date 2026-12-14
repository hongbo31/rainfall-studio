import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export type PuleFailureEvidenceScope = { runId: string; itemId: string; attemptId: string; stage: string; step: string };

/** Save local-only page evidence while the provider page is still open. */
export async function capturePuleFailureEvidence(directory: string, page: Page | undefined,
  scope: PuleFailureEvidenceScope, error: unknown) {
  if (!page || ![scope.runId, scope.itemId, scope.attemptId].every(value => uuid.test(value))) return undefined;
  const root = path.resolve(directory);
  await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
  const rootStat = await fs.promises.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Error("PULE_FAILURE_EVIDENCE_DIRECTORY_INVALID");
  const artifactId = randomUUID();
  const folder = path.join(root, artifactId);
  await fs.promises.mkdir(folder, { mode: 0o700 });
  const failures: string[] = [];
  let htmlCaptured = false, screenshotCaptured = false;
  let pageLocation: string | undefined;
  if (!page.isClosed()) {
    try {
      const url = new URL(page.url());
      pageLocation = url.origin + url.pathname;
    } catch {}
    try {
      const html = await page.content();
      await fs.promises.writeFile(path.join(folder, "page.html"), html, { encoding: "utf8", flag: "wx", mode: 0o600 });
      htmlCaptured = true;
    } catch { failures.push("html_capture_failed"); }
    try {
      const screenshot = await page.screenshot({ type: "png", fullPage: true, animations: "disabled", timeout: 15_000 });
      await fs.promises.writeFile(path.join(folder, "page.png"), screenshot, { flag: "wx", mode: 0o600 });
      screenshotCaptured = true;
    } catch { failures.push("screenshot_capture_failed"); }
  } else failures.push("page_closed");
  const code = error instanceof Error && /^[A-Z0-9_]{1,160}$/u.test(error.message) ? error.message : undefined;
  const metadata = {
    capturedAt: new Date().toISOString(), ...scope,
    ...(pageLocation ? { pageLocation } : {}),
    errorName: error instanceof Error && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u.test(error.name) ? error.name : "UnknownError",
    ...(code ? { code } : {}), htmlCaptured, screenshotCaptured, failures,
  };
  await fs.promises.writeFile(path.join(folder, "capture.json"), JSON.stringify(metadata, null, 2),
    { encoding: "utf8", flag: "wx", mode: 0o600 });
  return { artifactId, htmlCaptured, screenshotCaptured };
}
