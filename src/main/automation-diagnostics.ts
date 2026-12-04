import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { z } from "zod";
import { automationFailureSchema, sunoWavDiagnosticSchema, type AutomationFailure, type AutomationEvidencePlatform, type SunoWavDiagnostic } from "../shared/automation-browser";
import { diagnosticRetentionMs } from "../shared/diagnostic-retention";
import { isMiguLoginStep } from "../shared/migu-login";

const origins: Record<AutomationEvidencePlatform, readonly string[]> = {
  fanqie: ["https://www.novelfm.com", "https://novelfm.com"],
  migu: ["https://poke.migu.cn"],
  yourmusic: ["https://app.yourmusic.fun"],
  suno_cn: ["https://www.suno.cn", "https://suno.cn"],
  qishui: ["https://music.douyin.com"],
  tme: ["https://y.tencentmusic.com"],
};
const privateRoute = /(?:^|[\/#])(?:login|signin|sign-in|oauth|auth|verify|sign|contract)(?:[\/#?_-]|$)/iu;
const privateFields = 'input[type="password"], input[autocomplete="one-time-code"], input[autocomplete="current-password"]';
const screenshotStyle = `iframe, canvas, input, textarea, [contenteditable], [class*="password" i], [class*="qrcode" i],
  [class*="avatar" i], [class*="user-name" i], [class*="phone" i], [class*="token" i] { visibility: hidden !important; }`;
const metadataPattern = /^([0-9a-f-]{36})\.json$/iu;
const safeLabel = (value: string | undefined) => value && /^[a-z0-9_.:-]{1,96}$/iu.test(value) ? value : undefined;

async function evidenceDirectory(root: string, create = false) {
  let directory = root;
  for (const name of ["diagnostics", "automation"]) {
    directory = path.join(directory, name);
    if (create) await fs.mkdir(directory).catch(error => { if (error.code !== "EEXIST") throw error; });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("AUTOMATION_DIAGNOSTICS_UNAVAILABLE");
  }
  return directory;
}

async function capturePage(page: Page | undefined, platform: AutomationEvidencePlatform) {
  if (!page || page.isClosed()) return { reason: "no-page" };
  const before = page.url();
  const url = new URL(before);
  if (!origins[platform].includes(url.origin)) return { reason: "unapproved-page" };
  if (privateRoute.test(url.pathname + url.hash)) return { reason: "private-page" };
  let navigated = false;
  const onNavigation = (frame: ReturnType<Page["mainFrame"]>) => { if (frame === page.mainFrame()) navigated = true; };
  page.on("framenavigated", onNavigation);
  try {
    const privateForm = await page.evaluate(selector =>
      [...document.querySelectorAll(selector)].some(node => node.getClientRects().length > 0) ||
      /(?:数据安全验证|请输入.{0,8}验证码|扫码登录|签署人身份证)/u.test(document.body?.innerText ?? ""), privateFields);
    if (privateForm) return { reason: "private-page" };
    const bytes = await page.screenshot({ type: "png", timeout: 2500, scale: "css", caret: "hide", style: screenshotStyle });
    return navigated || page.url() !== before ? { reason: "page-navigated" } : { bytes };
  } finally {
    page.off("framenavigated", onNavigation);
  }
}

export async function captureAutomationFailure(root: string, platform: AutomationEvidencePlatform, step: string, page: Page | undefined,
  code?: string, runId?: string, error?: unknown) {
  if (platform === "migu" && isMiguLoginStep(step))
    return recordAutomationFailure(root, platform, step, { reason: "private-page" }, code, runId);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<{ reason: string }>(resolve => {
      timeout = setTimeout(() => resolve({ reason: "capture-timeout" }), 3500);
      timeout.unref();
    });
    const snapshot = platform === "qishui" && (step === "contract" || step === "accept") ? { reason: "private-page" }
      : await Promise.race([capturePage(page, platform).catch(() => ({ reason: "capture-unreadable" })), deadline]);
    const sunoWav = platform === "suno_cn" && error instanceof Error && "wav" in error
      ? sunoWavDiagnosticSchema.safeParse(error.wav).data : undefined;
    return await recordAutomationFailure(root, platform, step, snapshot, code, runId, sunoWav);
  } finally {
    clearTimeout(timeout);
  }
}

/** Persist the page bytes only after the platform has applied its screenshot redaction. */
export async function recordAutomationFailure(root: string, platform: AutomationEvidencePlatform, step: string,
  snapshot: { bytes?: Buffer; reason?: string }, code?: string, runId?: string, sunoWav?: SunoWavDiagnostic) {
  try {
    const directory = await evidenceDirectory(root, true);
    const id = randomUUID();
    const screenshotPath = snapshot.bytes ? path.join(directory, id + ".png") : undefined;
    const screenshotReason = snapshot.reason;
    if (screenshotPath && snapshot.bytes) await fs.writeFile(screenshotPath, snapshot.bytes, { flag: "wx" });
    const entry: AutomationFailure = {
      id, platform, at: new Date().toISOString(), step: safeLabel(step) ?? "browser-operation",
      code: safeLabel(code), runId: z.uuid().safeParse(runId).data, hasScreenshot: !!screenshotPath, screenshotReason,
      sunoWav,
    };
    await fs.writeFile(path.join(directory, id + ".json"), JSON.stringify(entry), { flag: "wx" });
    return { screenshotPath, screenshotReason, screenshotId: screenshotPath ? id : undefined };
  } catch {
    return { screenshotReason: "diagnostics-unavailable" };
  }
}

async function listEvidenceFiles(root: string) {
  try {
    const directory = await evidenceDirectory(root);
    return { directory, files: await fs.readdir(directory, { withFileTypes: true }) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export async function listAutomationFailures(root: string) {
  const evidence = await listEvidenceFiles(root);
  if (!evidence) return [];
  const cutoff = Date.now() - diagnosticRetentionMs;
  const rows: AutomationFailure[] = [];
  for (const entry of evidence.files) {
    const id = metadataPattern.exec(entry.name)?.[1];
    if (!id || !entry.isFile()) continue;
    try {
      const row = automationFailureSchema.parse(JSON.parse(await fs.readFile(path.join(evidence.directory, entry.name), "utf8")));
      if (row.id === id && Date.parse(row.at) >= cutoff) rows.push(row);
    } catch { /* A failed or expired capture does not prevent viewing the other captures. */ }
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
}

export async function automationScreenshotFile(root: string, id: string) {
  const file = path.join(await evidenceDirectory(root), z.uuid().parse(id) + ".png");
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error("AUTOMATION_SCREENSHOT_UNAVAILABLE");
  return file;
}
