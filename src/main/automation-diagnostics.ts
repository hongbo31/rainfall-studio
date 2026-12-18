import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { z } from "zod";
import { automationAttemptIdSchema, automationFailureSchema, sunoWavDiagnosticSchema, type AutomationFailure, type AutomationFailureHistory, type AutomationEvidencePlatform, type SunoWavDiagnostic } from "../shared/automation-browser";
import { isMiguLoginStep } from "../shared/migu-login";
import { isQishuiLoginPage } from "./qishui-session";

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
const artifactPattern = /^([0-9a-f-]{36})\.(json|png)$/iu;
const captureIdSchema = z.uuid();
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
  const pageChanged = () => navigated || page.url() !== before;
  try {
    const hasPrivateForm = async () => (platform === "qishui" && await isQishuiLoginPage(page)) || await page.evaluate(selector =>
      [...document.querySelectorAll(selector)].some(node => node.getClientRects().length > 0) ||
      /(?:数据安全验证|请输入.{0,8}验证码|扫码登录|签署人身份证)/u.test(document.body?.innerText ?? ""), privateFields);
    if (await hasPrivateForm()) return { reason: "private-page" };
    const bytes = await page.screenshot({ type: "png", timeout: 2500, scale: "css", caret: "hide", style: screenshotStyle });
    if (pageChanged()) return { reason: "page-navigated" };
    if (await hasPrivateForm()) return { reason: "private-page" };
    return pageChanged() ? { reason: "page-navigated" } : { bytes };
  } catch (error) {
    if (!page.isClosed() && pageChanged()) return { reason: "page-navigated" };
    throw error;
  } finally {
    page.off("framenavigated", onNavigation);
  }
}

async function captureStablePage(page: Page | undefined, platform: AutomationEvidencePlatform) {
  const snapshot = await capturePage(page, platform);
  return snapshot.reason === "page-navigated" ? capturePage(page, platform) : snapshot;
}

export async function captureAutomationFailure(root: string, platform: AutomationEvidencePlatform, step: string, page: Page | undefined,
  code?: string, runId?: string, error?: unknown, attemptId?: string) {
  if (platform === "migu" && isMiguLoginStep(step))
    return recordAutomationFailure(root, platform, step, { reason: "private-page" }, code, runId);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<{ reason: string }>(resolve => {
      timeout = setTimeout(() => resolve({ reason: "capture-timeout" }), 3500);
      timeout.unref();
    });
    const snapshot = platform === "qishui" && (step === "contract" || step === "accept") ? { reason: "private-page" }
      : await Promise.race([captureStablePage(page, platform).catch(error => ({
        reason: page?.isClosed() ? "no-page" : error instanceof Error && error.name === "TimeoutError"
          ? "capture-timeout" : "capture-unreadable",
      })), deadline]);
    const sunoWav = platform === "suno_cn" && error instanceof Error && "wav" in error
      ? sunoWavDiagnosticSchema.safeParse(error.wav).data : undefined;
    return await recordAutomationFailure(root, platform, step, snapshot, code, runId, sunoWav, attemptId);
  } finally {
    clearTimeout(timeout);
  }
}

/** Persist the page bytes only after the platform has applied its screenshot redaction. */
export async function recordAutomationFailure(root: string, platform: AutomationEvidencePlatform, step: string,
  snapshot: { bytes?: Buffer; reason?: string }, code?: string, runId?: string, sunoWav?: SunoWavDiagnostic, attemptId?: string) {
  try {
    const directory = await evidenceDirectory(root, true);
    const id = randomUUID();
    const screenshotPath = snapshot.bytes ? path.join(directory, id + ".png") : undefined;
    const screenshotReason = snapshot.reason;
    if (screenshotPath && snapshot.bytes) await fs.writeFile(screenshotPath, snapshot.bytes, { flag: "wx" });
    const entry: AutomationFailure = {
      id, platform, at: new Date().toISOString(), step: safeLabel(step) ?? "browser-operation",
      code: safeLabel(code), runId: z.uuid().safeParse(runId).data, hasScreenshot: !!screenshotPath, screenshotReason,
      sunoWav, attemptId: automationAttemptIdSchema.safeParse(attemptId).data,
    };
    await fs.writeFile(path.join(directory, id + ".json"), JSON.stringify(entry), { flag: "wx" });
    return { screenshotPath, screenshotReason, screenshotId: screenshotPath ? id : undefined };
  } catch {
    return { screenshotReason: "diagnostics-unavailable" };
  }
}

type EvidenceFiles = { metadata?: string; screenshot?: string };
const dayMs = 24 * 60 * 60 * 1000;
const beijingOffsetMs = 8 * 60 * 60 * 1000;
const retentionDays = 7;

function beijingDate(at: number) {
  return new Date(at + beijingOffsetMs).toISOString().slice(0, 10);
}

function evidenceCalendar(now: number) {
  const midnight = Math.floor((now + beijingOffsetMs) / dayMs) * dayMs - beijingOffsetMs;
  return {
    days: Array.from({ length: retentionDays }, (_, offset) => beijingDate(midnight - offset * dayMs)),
    start: midnight - (retentionDays - 1) * dayMs,
    end: midnight + dayMs,
  };
}

function missingFile(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function listEvidenceFiles(root: string) {
  const captures = new Map<string, EvidenceFiles>();
  try {
    const directory = await evidenceDirectory(root);
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const match = artifactPattern.exec(entry.name);
      if (!entry.isFile() || !match || !captureIdSchema.safeParse(match[1]).success) continue;
      const [, id, extension] = match;
      const capture = captures.get(id) ?? {};
      capture[extension.toLowerCase() === "json" ? "metadata" : "screenshot"] = path.join(directory, entry.name);
      captures.set(id, capture);
    }
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  return captures;
}

async function regularEvidenceFile(file: string) {
  try {
    const stat = await fs.lstat(file);
    if (stat.isFile() && !stat.isSymbolicLink()) return stat;
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
}

async function readFailureMetadata(file: string, id: string) {
  if (!await regularEvidenceFile(file)) return;
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if (missingFile(error)) return;
    throw error;
  }
  try {
    const row = automationFailureSchema.safeParse(JSON.parse(text)).data;
    if (row?.id === id) return row;
  } catch { /* Incomplete or invalid metadata has no usable capture time. */ }
}

function isRetained(at: string, calendar: ReturnType<typeof evidenceCalendar>) {
  const captureTime = Date.parse(at);
  return captureTime >= calendar.start && captureTime < calendar.end;
}

async function readRetainedFailures(root: string, calendar: ReturnType<typeof evidenceCalendar>) {
  const captures = [...await listEvidenceFiles(root)];
  const failures: AutomationFailure[] = [];
  const batchSize = 24;
  for (let offset = 0; offset < captures.length; offset += batchSize) {
    const batch = await Promise.all(captures.slice(offset, offset + batchSize).map(([id, capture]) =>
      capture.metadata ? readFailureMetadata(capture.metadata, id).catch(() => undefined) : undefined));
    for (const row of batch) if (row && isRetained(row.at, calendar)) failures.push(row);
  }
  return failures.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export async function listAutomationFailures(root: string, runId?: string, now = Date.now(), platform?: AutomationEvidencePlatform) {
  const retained = await readRetainedFailures(root, evidenceCalendar(now));
  const rows = platform ? retained.filter(row => row.platform === platform) : retained;
  return runId ? rows.filter(row => row.runId === runId) : rows.slice(0, 50);
}

export async function readAutomationFailureHistory(root: string, requestedDate?: string, now = Date.now()): Promise<AutomationFailureHistory> {
  const calendar = evidenceCalendar(now);
  const days = calendar.days.map(date => ({ date, count: 0 }));
  const byDate = new Map(days.map(day => [day.date, day]));
  const date = (requestedDate && byDate.has(requestedDate)) ? requestedDate : days[0].date;
  const failures: AutomationFailure[] = [];
  for (const row of await readRetainedFailures(root, calendar)) {
    const day = byDate.get(beijingDate(Date.parse(row.at)))!;
    day.count++;
    if (day.date === date) failures.push(row);
  }
  return { date, days, failures };
}

export async function pruneExpiredAutomationFailures(root: string, now = Date.now()) {
  const report = { deleted: 0, failures: 0 };
  let captures: Awaited<ReturnType<typeof listEvidenceFiles>>;
  try {
    captures = await listEvidenceFiles(root);
  } catch (error) {
    if (!(error instanceof Error && error.message === "AUTOMATION_DIAGNOSTICS_UNAVAILABLE")) report.failures++;
    return report;
  }
  const cutoff = evidenceCalendar(now).start;
  for (const [id, capture] of captures) {
    try {
      const row = capture.metadata ? await readFailureMetadata(capture.metadata, id) : undefined;
      const capturedAt = row ? Date.parse(row.at) : undefined;
      // Leave metadata available for the next sweep if removing its image fails.
      for (const file of [capture.screenshot, capture.metadata]) {
        if (!file) continue;
        const stat = await regularEvidenceFile(file);
        if (!stat || (capturedAt ?? stat.mtimeMs) >= cutoff) continue;
        try {
          await fs.unlink(file);
          report.deleted++;
        } catch (error) {
          if (!missingFile(error)) throw error;
        }
      }
    } catch {
      report.failures++;
    }
  }
  return report;
}

export async function automationScreenshotFile(root: string, id: string, now = Date.now()) {
  const captureId = captureIdSchema.parse(id);
  const directory = await evidenceDirectory(root);
  const row = await readFailureMetadata(path.join(directory, captureId + ".json"), captureId);
  const file = path.join(directory, captureId + ".png");
  if (!row?.hasScreenshot || !isRetained(row.at, evidenceCalendar(now)) || !await regularEvidenceFile(file))
    throw Error("AUTOMATION_SCREENSHOT_UNAVAILABLE");
  return file;
}
