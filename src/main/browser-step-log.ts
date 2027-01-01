import { AsyncLocalStorage } from "node:async_hooks";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const browserStepQuery = z.strictObject({
  requestId: z.uuid().optional(),
  platform: z.enum(["qishui", "yourmusic", "suno_cn", "migu", "fanqie", "doubao_web", "text_api", "image_api"]).optional(),
  limit: z.number().int().min(1).max(500).default(100),
});
const label = z.string().regex(/^[a-z0-9_.:-]{1,96}$/iu);
const rowSchema = z.strictObject({
  at: z.iso.datetime(), platform: browserStepQuery.shape.platform.unwrap(), requestId: z.uuid(),
  step: label, phase: z.enum(["begin", "ok", "error"]), operation: z.enum(["stage", "click", "wait", "fill"]),
  target: label.optional(), timeoutMs: z.number().int().min(0).max(3_600_000).optional(),
  elapsedMs: z.number().int().min(0).max(86_400_000).optional(), code: label.optional(),
  reason: z.enum(["等待超时", "目标元素不存在或未就绪", "目标元素不可点击", "页面已改变或加载失败", "本轮歌曲身份未核对通过", "平台拒绝或返回错误", "操作已停止", "凭据未配置或失效", "模型或参数不支持", "额度不足或请求受限", "请求结果未确认", "音轨完整名称未核对通过", "原因未知"]).optional(),
});
export type BrowserStepRow = z.infer<typeof rowSchema>;
type ErrorObserver = (row: BrowserStepRow) => Promise<void>;
type Context = { observeError?: ErrorObserver; root: string; platform: BrowserStepRow["platform"]; requestId: string;
  stage?: string; stageStarted?: number; events: number; failed?: boolean; pending: Promise<void> };
const scope = new AsyncLocalStorage<Context>();
const writes = new Map<string, Promise<void>>();
const maxEvents = 2_000;
const safe = (value: string | undefined) => value && label.safeParse(value).success ? value : undefined;
const errorCode = (value: string | undefined) => safe(value) ?? "ERROR_UNCLASSIFIED";
const errorName = (error: unknown) => error instanceof Error && error.name === "TimeoutError"
  ? "ERROR_TIMEOUT" : error instanceof Error ? error.message : undefined;
function reasonFor(code: string) {
  if (code === "DOUBAO_NEW_CHAT_FAILED") return "新对话未就绪，尚未发送";
  if (code === "DOUBAO_NEW_CHAT_NOT_EMPTY") return "当前对话仍有历史消息，尚未发送";
  if (code === "DOUBAO_ACTIVE_GENERATION") return "上一轮仍在生成，尚未发送";
  if (code === "QISHUI_EXPORT_RENAME_UNVERIFIED") return "音轨完整名称未核对通过";
  if (code === "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED" || code === "QISHUI_AI_CANDIDATE_IDENTITY_CHANGED" || code === "QISHUI_AI_SONG_DETAIL_MISMATCH") return "本轮歌曲身份未核对通过";
  if (/TIMEOUT|TIMED_OUT/iu.test(code)) return "等待超时";
  if (/CREDENTIAL|SECURE_STORAGE|HTTP_401|API_KEY/iu.test(code)) return "凭据未配置或失效";
  if (/MODEL|PROFILE|CONFIGURATION|HTTP_400/iu.test(code)) return "模型或参数不支持";
  if (/HTTP_402|HTTP_403|HTTP_429|QUOTA|RATE_LIMIT/iu.test(code)) return "额度不足或请求受限";
  if (/OUTCOME_UNKNOWN|UNCONFIRMED/iu.test(code)) return "请求结果未确认";
  if (/UNAVAILABLE|NOT_FOUND|MISSING|NOT_READY/iu.test(code)) return "目标元素不存在或未就绪";
  if (/BLOCKED|DISABLED|NOT_CLICKABLE/iu.test(code)) return "目标元素不可点击";
  if (/PAGE_CHANGED|NAVIGATION|WINDOW_CLOSED|CONNECTION|NETWORK/iu.test(code)) return "页面已改变或加载失败";
  if (/REJECTED|FAILED|PROVIDER|RETRY_EXHAUSTED/iu.test(code)) return "平台拒绝或返回错误";
  if (/STOPPED|ABORT|CANCEL/iu.test(code)) return "操作已停止";
  return "原因未知";
}
const elapsed = (started: number) => Math.max(0, Math.round(performance.now() - started));

async function directory(root: string, create: boolean) {
  let current = root;
  for (const part of ["diagnostics", "automation", "steps"]) {
    current = path.join(current, part);
    if (create) await fs.mkdir(current).catch(error => { if (error.code !== "EEXIST") throw error; });
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("AUTOMATION_STEP_LOG_UNAVAILABLE");
  }
  return current;
}

function fileName(platform: BrowserStepRow["platform"], requestId: string) { return `${platform}--${requestId}.jsonl`; }
async function write(row: BrowserStepRow, root: string) {
  const file = path.join(await directory(root, true), fileName(row.platform, row.requestId));
  const previous = writes.get(file) ?? Promise.resolve();
  const operation = previous.then(async () => {
    const existing = await fs.lstat(file).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.size > 2_000_000)) return;
    await fs.appendFile(file, JSON.stringify(row) + "\n", { encoding: "utf8" });
  });
  const settled = operation.then(() => undefined, () => undefined);
  writes.set(file, settled);
  await settled;
  if (writes.get(file) === settled) writes.delete(file);
}

export async function recordBrowserStep(operation: BrowserStepRow["operation"], phase: BrowserStepRow["phase"],
  step: string, options: { target?: string; timeoutMs?: number; elapsedMs?: number; code?: string } = {}) {
  const context = scope.getStore();
  if (!context || context.events++ >= maxEvents) return;
  if (operation === "stage" && phase === "error") context.failed = true;
  const cleanStep = safe(step);
  if (!cleanStep) return;
  const row = rowSchema.safeParse({ at: new Date().toISOString(), platform: context.platform,
    requestId: context.requestId, step: cleanStep, phase,
    operation, target: safe(options.target), code: phase === "error" ? errorCode(options.code) : undefined,
    reason: phase === "error" ? reasonFor(options.code ?? "") : undefined,
    timeoutMs: options.timeoutMs, elapsedMs: options.elapsedMs });
  if (row.success) {
    const pending = context.pending.then(() => write(row.data, context.root));
    context.pending = pending.then(() => undefined, () => undefined);
    await context.pending;
    // Capture recoverable failures before the next click, refresh or tab teardown.
    if (phase === "error" && context.observeError) {
      try { await context.observeError(row.data); } catch { /* Keep the original operation error. */ }
    }
  }
}

export function markBrowserStage(step: string) {
  const context = scope.getStore();
  if (!context) return;
  if (context.stage && context.stageStarted !== undefined)
    void recordBrowserStep("stage", "ok", context.stage, { elapsedMs: elapsed(context.stageStarted) });
  context.stage = step;
  context.stageStarted = performance.now();
  void recordBrowserStep("stage", "begin", step);
}

export async function traceBrowserOperation<T>(operation: "click" | "wait" | "fill", step: string, target: string,
  timeoutMs: number | undefined, action: () => Promise<T>): Promise<T> {
  const started = performance.now();
  await recordBrowserStep(operation, "begin", step, { target, timeoutMs });
  try {
    const result = await action();
    await recordBrowserStep(operation, "ok", step, { target, timeoutMs, elapsedMs: elapsed(started) });
    return result;
  } catch (error) {
    await recordBrowserStep(operation, "error", step, { target, timeoutMs, elapsedMs: elapsed(started),
      code: errorName(error) });
    throw error;
  }
}

export async function withBrowserStepLog<T>(root: string, platform: BrowserStepRow["platform"], requestId: string,
  action: () => Promise<T>, observeError?: ErrorObserver): Promise<T> {
  if (!z.uuid().safeParse(requestId).success) return action();
  return scope.run({ root, platform, requestId, observeError, events: 0, pending: Promise.resolve() }, async () => {
    try {
      const result = await action();
      const context = scope.getStore();
      if (context?.stage && context.stageStarted !== undefined && !context.failed)
        await recordBrowserStep("stage", "ok", context.stage, { elapsedMs: elapsed(context.stageStarted) });
      await context?.pending;
      return result;
    } catch (error) {
      const context = scope.getStore();
      await recordBrowserStep("stage", "error", context?.stage ?? "browser-operation", {
        elapsedMs: context?.stageStarted === undefined ? undefined : elapsed(context.stageStarted),
        code: errorName(error) });
      await context?.pending;
      throw error;
    }
  });
}

export async function readBrowserStepLogs(root: string, query: z.input<typeof browserStepQuery>) {
  const parsed = browserStepQuery.parse(query);
  let dir: string;
  try { dir = await directory(root, false); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const names = (await fs.readdir(dir)).filter(name => /^(qishui|yourmusic|suno_cn|migu|fanqie|doubao_web|text_api|image_api)--[0-9a-f-]{36}\.jsonl$/iu.test(name))
    .filter(name => (!parsed.requestId || name.endsWith(`--${parsed.requestId}.jsonl`)) &&
      (!parsed.platform || name.startsWith(`${parsed.platform}--`)));
  const files = (await Promise.all(names.map(async name => ({ name, stat: await fs.lstat(path.join(dir, name)) }))))
    .filter(({ stat }) => stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2_000_000)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(0, 20);
  const rows: BrowserStepRow[] = [];
  for (const { name } of files) {
    const contents = await fs.readFile(path.join(dir, name), "utf8");
    for (const line of contents.split(/\r?\n/u)) {
      if (!line) continue;
      try { const row = rowSchema.safeParse(JSON.parse(line)); if (row.success) rows.push(row.data); } catch { /* Ignore partial final lines. */ }
    }
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, parsed.limit);
}
