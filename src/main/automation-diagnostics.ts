import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { z } from "zod";
import { automationAttemptIdSchema, automationFailureSchema, sunoWavDiagnosticSchema, type AutomationFailure, type AutomationFailureHistory, type AutomationEvidencePlatform, type SunoWavDiagnostic } from "../shared/automation-browser";
import { readBrowserStepLogs } from "./browser-step-log";
import type { QishuiStudioRun } from "../shared/qishui";
import { isMiguLoginStep } from "../shared/migu-login";
import { isQishuiLoginPage } from "./qishui-session";

const origins: Record<AutomationEvidencePlatform, readonly string[]> = {
  fanqie: ["https://www.novelfm.com", "https://novelfm.com"],
  migu: ["https://poke.migu.cn"],
  yourmusic: ["https://app.yourmusic.fun"],
  suno_cn: ["https://www.suno.cn", "https://suno.cn"],
  qishui: ["https://music.douyin.com"],
  tme: ["https://y.tencentmusic.com"],
  doubao_web: ["https://www.doubao.com"],
  tianyin: ["https://music.163.com"],
  netease: ["https://music.163.com"],
};
const privateRoute = /(?:^|[\/#])(?:login|signin|sign-in|oauth|auth|verify|sign|contract)(?:[\/#?_-]|$)/iu;
const privateFields = 'input[type="password"], input[autocomplete="one-time-code"], input[autocomplete="current-password"]';
const screenshotStyle = `iframe, canvas, input, textarea, [contenteditable], [class*="password" i], [class*="qrcode" i],
  [class*="avatar" i], [class*="user-name" i], [class*="phone" i], [class*="token" i] { visibility: hidden !important; }`;
const artifactPattern = /^([0-9a-f-]{36})\.(json|png|html)$/iu;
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

async function capturePage(page: Page | undefined, platform: AutomationEvidencePlatform, layoutOnly: boolean) {
  if (!page || page.isClosed()) return { reason: "no-page" };
  const before = page.url();
  const url = new URL(before);
  if (!origins[platform].includes(url.origin)) return { reason: "unapproved-page" };
  if (layoutOnly || privateRoute.test(url.pathname + url.hash)) {
    const result = await redactedLayout(page);
    return before === page.url() ? result : { reason: "page-navigated" };
  }
  let navigated = false;
  const onNavigation = (frame: ReturnType<Page["mainFrame"]>) => { if (frame === page.mainFrame()) navigated = true; };
  page.on("framenavigated", onNavigation);
  const pageChanged = () => navigated || page.url() !== before;
  try {
    const hasPrivateForm = async () => (platform === "qishui" && await isQishuiLoginPage(page)) || await page.evaluate(selector =>
      [...document.querySelectorAll(selector)].some(node => node.getClientRects().length > 0) ||
      /(?:数据安全验证|请输入.{0,8}验证码|扫码登录|签署人身份证)/u.test(document.body?.innerText ?? ""), privateFields);
    if (await hasPrivateForm()) {
      const result = await redactedLayout(page);
      return pageChanged() ? { reason: "page-navigated" } : result;
    }
    const bytes = await page.screenshot({ type: "png", timeout: 2500, scale: "css", caret: "hide", style: screenshotStyle });
    if (pageChanged()) return { reason: "page-navigated" };
    if (await hasPrivateForm()) return { reason: "page-navigated" };
    return pageChanged() ? { reason: "page-navigated" } : { bytes };
  } catch (error) {
    if (!page.isClosed() && pageChanged()) return { reason: "page-navigated" };
    throw error;
  } finally {
    page.off("framenavigated", onNavigation);
  }
}

// Sensitive screens contribute only control geometry. Never read the pixels,
// page text or form values when rendering the masked diagnostic.
async function redactedLayout(page: Page): Promise<{ bytes?: Buffer; reason?: string }> {
  const layout = await page.evaluate(() => {
    const controls = document.querySelectorAll("button,input,select,textarea,form,main,nav,header,aside,iframe,canvas,img,body," +
      "[role=dialog],[role=button],[role=alert],[role=status],[aria-invalid=true],[contenteditable],.semi-toast,.ant-message");
    return { width: innerWidth, height: innerHeight, boxes: Array.from(controls).slice(0, 600).flatMap(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      if (width < 1 || height < 1 || x >= innerWidth || y >= innerHeight || x + width < 1 || y + height < 1) return [];
      return [{ x, y, width, height, alert: node.matches('[role=alert],[aria-invalid=true],.semi-toast,.ant-message'),
        action: node.matches('button,[role=button]') }];
    }) };
  });
  if (!layout?.boxes) return { reason: "private-page" };
  const dim = (n: number) => Number.isFinite(n) ? Math.max(-4096, Math.min(4096, Math.round(n))) : 0;
  const width = dim(layout.width), height = dim(layout.height);
  if (width < 1 || height < 1) return { reason: "private-page" };
  const blocks = layout.boxes.map(box => {
    const fill = box.alert ? "#fe8494" : box.action ? "#8bb8e5" : "#e1e6eb";
    return '<rect x="' + dim(box.x) + '" y="' + dim(box.y) + '" width="' + dim(box.width) +
      '" height="' + dim(box.height) + '" fill="' + fill + '" stroke="#8696a5"/>';
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
    '<rect width="100%" height="100%" fill="#f5f7fa"/>' + blocks.join("") + '</svg>';
  const { default: sharp } = await import("sharp");
  return { bytes: await sharp(Buffer.from(svg)).png().toBuffer() };
}

async function captureStablePage(page: Page | undefined, platform: AutomationEvidencePlatform, layoutOnly: boolean) {
  let snapshot: Awaited<ReturnType<typeof capturePage>>;
  try {
    snapshot = await capturePage(page, platform, layoutOnly);
  } catch (error) {
    if (!page || page.isClosed() || layoutOnly) throw error;
    // A stalled compositor can still expose a DOM. Never retry a raw shot of a sensitive form.
    const fallback = await capturePage(page, platform, true).catch(() => undefined);
    if (!fallback?.bytes) throw error;
    return fallback;
  }
  return snapshot.reason === "page-navigated" ? capturePage(page, platform, layoutOnly) : snapshot;
}

// Keep the structure needed to repair selectors without persisting the site's executable page or form data.
async function capturePageHtml(page: Page, platform: AutomationEvidencePlatform, layoutOnly: boolean, signingUrl?: string) {
  if (page.isClosed()) return;
  const before = page.url();
  const url = new URL(before);
  const verifiedSigning = platform === "fanqie" && signingUrl === before && url.protocol === "https:";
  if (url.username || url.password || (!verifiedSigning && !origins[platform].includes(url.origin))) return;
  const restricted = verifiedSigning || layoutOnly || privateRoute.test(url.pathname + url.hash) ||
    (platform === "qishui" && await isQishuiLoginPage(page));
  const html = await page.evaluate(({ before, fields, restricted }) => {
    if (!document.body || location.href !== before) return;
    const structureOnly = restricted || !!document.querySelector(fields) ||
      /数据安全验证|验证码登录|请输入.{0,8}验证码|扫码登录|微信登录|短信登录|签署人身份证/u.test(document.body.innerText);
    const doc = document.implementation.createHTMLDocument("自动化报错页面");
    const policy = doc.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "default-src 'none'; form-action 'none'; base-uri 'none'";
    const charset = doc.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    doc.head.prepend(charset, policy);
    const tags = new Set("main nav header footer aside section div article span p b strong em i small label form button input textarea select option a ul ol li table tbody tr th td h1 h2 h3 h4 dialog progress img audio br".split(" "));
    const label = /^(?:提示|会员权益|请稍后重试|关闭此对话框|关闭弹窗|关闭|[×✕✖]|前往续费|确认|取消|确定|重试|下载(?:\s*WAV)?|更多操作|我的歌曲|创作|正在生成|下载失败|操作失败|生成失败|上传失败|提交失败|导出失败|导出中|请勿频繁操作|积分不足|人声设定冲突|获取\s*WAV\s*文件超时[，,]请稍后重试)[。！!]?$/iu;
    const token = /^[a-z][a-z0-9_-]{0,63}$/iu;
    const selectorToken = (value: string) => token.test(value) && !/secret|token|session|credential|auth[-_]|[0-9]{7}/iu.test(value);
    const skip = "script,style,noscript,template,iframe,object,embed,link,meta,canvas,svg,video,source,[contenteditable]," +
      "[class*=password i],[class*=qrcode i],[class*=avatar i],[class*=user-name i],[class*=phone i],[class*=token i]";
    let remaining = 12000;
    function visit(source: Element, parent: Element, depth: number) {
      if (--remaining < 0 || depth > 70 || source.matches(skip)) return;
      const target = doc.createElement(tags.has(source.localName) ? source.localName : "div");
      parent.appendChild(target);
      if (!structureOnly) {
        const classes = Array.from(source.classList).filter(selectorToken).slice(0, 8);
        if (classes.length) target.className = classes.join(" ");
        if (selectorToken(source.id)) target.id = source.id;
        for (const key of ["role", "type", "aria-modal", "aria-expanded", "aria-checked", "aria-hidden", "aria-disabled"]) {
          const value = source.getAttribute(key);
          if (value && selectorToken(value)) target.setAttribute(key, value);
        }
        const aria = source.getAttribute("aria-label");
        if (aria && label.test(aria)) target.setAttribute("aria-label", aria);
      }
      if (source.hasAttribute("disabled")) target.setAttribute("disabled", "");
      if (!source.getClientRects().length) target.setAttribute("data-layout", "hidden");
      if (source.matches("input,textarea,select,option,audio,img")) return;
      for (const child of source.childNodes) {
        if (remaining <= 0) break;
        if (child instanceof Element) visit(child, target, depth + 1);
        else if (!structureOnly && child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent?.trim();
          if (text) target.append(label.test(text) ? text : "…");
        }
      }
    }
    visit(document.body, doc.body, 0);
    return "<!doctype html>\n" + doc.documentElement.outerHTML;
  }, { before, fields: privateFields, restricted });
  if (page.url() === before && typeof html === "string" && Buffer.byteLength(html) <= 2 * 1024 * 1024) return html;
}

// Directory tracing already has a marked screenshot. Pair it with that same document.
export async function captureFanqieTraceHtml(page: Page, restricted: boolean, signingUrl?: string) {
  return Promise.race([
    capturePageHtml(page, "fanqie", restricted, signingUrl).catch(() => undefined),
    new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 3500).unref()),
  ]);
}

const progressCode = "QISHUI_EXPORT_PAGE_PENDING";

// An interrupted process cannot take a screenshot after restart. Keep one redacted
// progress frame per active export, hidden from failure history until recovery.
export async function saveExportPage(root: string, page: Page, requestId: string, step: string) {
  return captureAutomationFailure(root, "qishui", step, page, progressCode, requestId);
}

export async function finishExportPage(root: string, id: string | undefined, requestId: string,
  interruption?: { code: string; runId?: string; attemptId?: string }) {
  if (!id || !captureIdSchema.safeParse(id).success) return;
  try {
    const dir = await evidenceDirectory(root);
    const metadata = path.join(dir, id + ".json");
    const record = await readFailureMetadata(metadata, id);
    if (record?.platform !== "qishui" || record.runId !== requestId || record.code !== progressCode) return;
    if (interruption) {
      const updated = automationFailureSchema.parse({ ...record, code: interruption.code,
        runId: interruption.runId ?? requestId, attemptId: interruption.attemptId });
      // Preserve the original image timestamp and retention window across restart.
      const temporary = path.join(dir, randomUUID() + ".json");
      await fs.writeFile(temporary, JSON.stringify(updated), { flag: "wx" });
      await fs.rename(temporary, metadata);
    } else {
      await fs.unlink(path.join(dir, id + ".png"));
      await fs.rm(path.join(dir, id + ".html"), { force: true });
      await fs.unlink(metadata);
    }
  } catch { /* The existing retention sweep also removes abandoned progress files. */ }
}

export async function interruptedExportStatus(root: string, run: QishuiStudioRun,
  plan?: { runId: string; attemptId?: string }): Promise<QishuiStudioRun> {
  if (run.state !== "unknown" || run.reason !== "QISHUI_EXPORT_RECEIPT_UNKNOWN") return run;
  await finishExportPage(root, run.screenshotId, run.requestId, {
    code: run.reason, runId: plan?.runId, attemptId: plan?.attemptId });
  // Older installations stored only the first title. Infer B only from this
  // exact request's recorded stage. Diagnostics never authorize another click.
  if (run.screenshotReason === "interrupted" && run.step === "exporting-first") {
    const recent = await readBrowserStepLogs(root, { requestId: run.requestId, platform: "qishui", limit: 500 })
      .catch(() => []);
    const last = recent.find(row => row.requestId === run.requestId && row.platform === "qishui" &&
      row.operation === "stage" && row.phase === "begin" && ["exporting-first", "exporting-second"].includes(row.step));
    if (last?.step === "exporting-second") return { ...run, step: last.step, title: run.alternateTitle };
  }
  return run;
}

export async function captureAutomationFailure(root: string, platform: AutomationEvidencePlatform, step: string, page: Page | undefined,
  code?: string, runId?: string, error?: unknown, attemptId?: string, mode?: "layout") {
  const layoutOnly = mode === "layout" || ["doubao_web", "tianyin", "netease"].includes(platform) ||
    /(?:^|[.:_-])(?:login|verify|verification|auth|contract)(?:[.:_-]|$)/iu.test(step) ||
    (platform === "migu" && isMiguLoginStep(step)) ||
    (platform === "qishui" && (step === "contract" || step === "accept" || step === "authorization"));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<{ reason: string }>(resolve => {
      timeout = setTimeout(() => resolve({ reason: "capture-timeout" }), 3500);
      timeout.unref();
    });
    // Read the DOM before the screenshot injects its temporary masking styles. Both share the capture deadline.
    const readHtml = (target: Page) => Promise.race([
      capturePageHtml(target, platform, layoutOnly).catch(() => undefined), deadline.then(() => undefined),
    ]);
    const before = page?.url();
    const html = page && readHtml(page);
    const snapshot = await Promise.race([captureStablePage(page, platform, layoutOnly).catch(error => ({
      reason: page?.isClosed() ? "no-page" : error instanceof Error && error.name === "TimeoutError"
        ? "capture-timeout" : "capture-unreadable",
    })), deadline]);
    const sunoWav = platform === "suno_cn" && error instanceof Error && "wav" in error
      ? sunoWavDiagnosticSchema.safeParse(error.wav).data : undefined;
    if (code === progressCode && !("bytes" in snapshot && snapshot.bytes))
      return { screenshotId: undefined, screenshotReason: snapshot.reason };
    // If the screenshot had to retry after navigation, do not pair it with the previous document.
    const source = page && !page.isClosed() && page.url() !== before ? await readHtml(page) : await html;
    return await recordAutomationFailure(root, platform, step, { ...snapshot, html: source }, code, runId, sunoWav, attemptId);
  } finally {
    clearTimeout(timeout);
  }
}

/** Persist the page bytes only after the platform has applied its screenshot redaction. */
export async function recordAutomationFailure(root: string, platform: AutomationEvidencePlatform, step: string,
  snapshot: { bytes?: Buffer; reason?: string; html?: string }, code?: string, runId?: string, sunoWav?: SunoWavDiagnostic, attemptId?: string) {
  try {
    const directory = await evidenceDirectory(root, true);
    const id = randomUUID();
    const png = path.join(directory, id + ".png");
    const screenshotPath = snapshot.bytes && await fs.writeFile(png, snapshot.bytes, { flag: "wx" }).then(() => png, () => undefined);
    const screenshotReason = snapshot.bytes && !screenshotPath ? "diagnostics-unavailable" : snapshot.reason;
    const hasHtml = !!snapshot.html &&
      await fs.writeFile(path.join(directory, id + ".html"), snapshot.html, { flag: "wx" }).then(() => true, () => false);
    const htmlReason = hasHtml ? undefined : snapshot.html ? "diagnostics-unavailable" : snapshot.reason ?? "dom-unavailable";
    const entry: AutomationFailure = {
      id, platform, at: new Date().toISOString(), step: safeLabel(step) ?? "browser-operation",
      code: safeLabel(code), runId: z.uuid().safeParse(runId).data, hasScreenshot: !!screenshotPath, screenshotReason,
      ...(hasHtml ? { hasHtml } : { htmlReason }), sunoWav, attemptId: automationAttemptIdSchema.safeParse(attemptId).data,
    };
    await fs.writeFile(path.join(directory, id + ".json"), JSON.stringify(entry), { flag: "wx" });
    return { screenshotPath, screenshotReason, screenshotId: screenshotPath ? id : undefined };
  } catch {
    return { screenshotReason: "diagnostics-unavailable" };
  }
}

type EvidenceFiles = { metadata?: string; screenshot?: string; html?: string };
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
      capture[extension.toLowerCase() === "json" ? "metadata" : extension.toLowerCase() === "html" ? "html" : "screenshot"] = path.join(directory, entry.name);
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
    for (const row of batch) if (row && row.code !== progressCode && isRetained(row.at, calendar)) failures.push(row);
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
      for (const file of [capture.screenshot, capture.html, capture.metadata]) {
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

export async function automationScreenshotFile(root: string, id: string, now = Date.now(), artifact: "png" | "html" = "png") {
  const captureId = captureIdSchema.parse(id);
  const directory = await evidenceDirectory(root);
  const row = await readFailureMetadata(path.join(directory, captureId + ".json"), captureId);
  const html = artifact === "html";
  const file = path.join(directory, captureId + (html ? ".html" : ".png"));
  const available = html ? row?.hasHtml : row?.hasScreenshot;
  if (!row || !available || !isRetained(row.at, evidenceCalendar(now)) || !await regularEvidenceFile(file))
    throw Error("AUTOMATION_SCREENSHOT_UNAVAILABLE");
  return file;
}
