import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { z } from "zod";
import { miguArchiveParts, publicationDirectoryPart } from "../../core/download-filenames";
import { isMiguLoginStep, type MiguPasswordLogin } from "../../shared/migu-login";
import { PlatformAccountIdSchema } from "../../shared/platform-accounts";
import { cleanMiguUploadDirectory, MiguBatchLimitSchema, miguBatchLimit, MiguFailureScreenshotSchema, MiguPlanExecutionSourceSchema, miguErrors, type MiguPlanExecutionSource, type MiguPreview,
  type MiguPublishSelection, type MiguPublishSource, type MiguRunStatus, type MiguTemplate } from "../../shared/migu";
import { diagnosticRetentionMs } from "../../shared/diagnostic-retention";
import { MiguPortalError } from "./portal-page";
import { markBrowserStage, recordBrowserStep, withBrowserStepLog } from "../browser-step-log";
import {
  checkMiguDirectory, miguAudioHash, miguFingerprint, miguMaterialFiles, miguPathKey,
  originalMiguFile, scanMiguMaterials, type MiguMaterial,
} from "./materials";

type MiguScope = { accountId: string; accountName: string; template: MiguTemplate; root: string | null };
type MiguPortalJob = {
  accountId: string;
  accountName: string;
  template: Omit<MiguTemplate, "language" | "copyrightProofPath"> & { language: MiguTemplate["language"] | "纯音乐" };
  songs: { title: string; audioPath: string; lyricsPath: string | null; coverPath: string }[];
  signal: AbortSignal;
  onStep: (step: string, detail?: string) => Promise<void>;
  onFailure: (page: Page, error: Error) => Promise<void>;
  passwordLogin?: MiguPasswordLogin;
  verifyLogin: (marker: string, checkPage?: () => Promise<void>, maskedAccount?: string, creatorId?: string) => void | Promise<void>;
  beforeFileUpload: (paths: readonly string[]) => void;
  onAudioHandoff: () => void;
};
type MiguPortalResult = { publishedTitles: string[]; failedTitles: string[]; warning?: string };
type Options = {
  stateDirectory: string;
  stepLogRoot?: string;
  diagnosticsDirectory?: string;
  protectedDirectory?: string;
  available?: () => boolean;
  resolveScope: (selection: MiguPublishSelection, configuredDirectory: boolean) => Promise<MiguScope>;
  openPortal: (job: MiguPortalJob) => Promise<MiguPortalResult>;
  recordUploadHistory?: (receipt: { accountId: string; startedAt: string; uploadedAt: string; titles: string[] }) => Promise<void>;
  passwordLogin?: (accountId: string, signal: AbortSignal) => MiguPasswordLogin | undefined;
  captureFailure?: (step: string, page: Page | undefined, code: string, runId?: string) =>
    Promise<{ screenshotId?: string; screenshotReason?: string }>;
};
export type MiguPlanRunScope = MiguPlanExecutionSource & { runId: string };
type BatchStatus = MiguRunStatus & { reason?: string; remainingCount?: number };
type PlanBatch = { runId: string; isActive: () => Promise<boolean> };
type ActiveBatch = { controller: AbortController; status: BatchStatus; task: Promise<void>; plan?: MiguPlanRunScope };
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const planRunId = z.uuid();
const guardSchema = z.array(z.tuple([hashSchema, z.number().int().positive()]));
const statusSchema = z.object({
  state: z.enum(["running", "completed", "partial_failed", "failed", "stopped"]),
  step: z.string(), message: z.string().optional(), startedAt: z.iso.datetime(), finishedAt: z.iso.datetime().optional(),
  publishedTitles: z.array(z.string()), failedTitles: z.array(z.string()), removedFiles: z.number().int().nonnegative(),
  cleanupErrors: z.array(z.string()).optional(), diagnosticsPath: z.string().optional(),
  screenshot: MiguFailureScreenshotSchema.optional(),
  reason: z.string().regex(/^[A-Z][A-Z0-9_]{2,119}$/u).optional(),
});
const planStatusSchema = MiguPlanExecutionSourceSchema.extend({ status: statusSchema.extend({ remainingCount: z.number().int().min(0).max(200).optional() }) });
const defaultPath = ({ root, accountName, template }: MiguScope) => root
  ? path.join(root, ...miguArchiveParts(accountName, template.name)) : null;
const samePlanSource = (a: MiguPlanExecutionSource, b: MiguPlanExecutionSource) =>
  a.accountId === b.accountId && a.templateId === b.templateId &&
  a.directory === b.directory && a.batchLimit === b.batchLimit && a.templateRevision === b.templateRevision &&
  miguFingerprint(a.generatedFiles ?? null) === miguFingerprint(b.generatedFiles ?? null);
const unavailableDefaultDirectory = new Set([
  "DOWNLOAD_ROOT_INVALID", "DOWNLOAD_ROOT_CHANGED", "DOWNLOAD_ROOT_UNAVAILABLE", "MIGU_ACCOUNT_FOLDER_AMBIGUOUS",
]);
const startReason = (error: unknown) => error instanceof Error && /^[A-Z][A-Z0-9_]{2,90}$/u.test(error.message)
  ? error.message : "MIGU_OPERATION_FAILED";
export function miguPublicationFailure(error: unknown) {
  const code = startReason(error);
  if (error instanceof z.ZodError && error.issues.some(issue => issue.path[0] === "directory"))
    return { code: "MIGU_PATH_INVALID", message: miguErrors.MIGU_PATH_INVALID };
  if (error instanceof Error && error.message === "MIGU_LOGIN_REQUIRED")
    return { code: "MIGU_LOGIN_REQUIRED", message: miguErrors.MIGU_LOGIN_REQUIRED };
  if (error instanceof Error && /^咪咕平台账号[\s\S]{1,100}未登录，请先在账号管理登录缓存登录状态。?$/u.test(error.message))
    return { code: "MIGU_LOGIN_REQUIRED", message: error.message };
  if (error instanceof MiguPortalError && agreementRequired(error.message))
    return { code: "MIGU_AGREEMENT_REQUIRED", message: error.message };
  if (error instanceof MiguPortalError) return { code: "MIGU_PORTAL_FAILED", message: error.message };
  return { code, message: miguErrors[code] ?? miguErrors.MIGU_OPERATION_FAILED };
}

const agreementRequired = (message?: string) => message?.startsWith("咪咕要求确认发布协议") ?? false;

function readState<T>(file: string, schema: z.ZodType<T>): T | undefined {
  try {
    if (!fs.lstatSync(file).isFile() || miguPathKey(fs.realpathSync.native(file)) !== miguPathKey(file))
      throw Error("MIGU_STATE_UNAVAILABLE");
    return schema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw Error("MIGU_STATE_UNAVAILABLE");
  }
}

function writeState(file: string, value: unknown, exclusive = false) {
  const directory = path.dirname(file);
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    fs.mkdirSync(directory, { recursive: true });
    checkMiguDirectory(directory);
    if (exclusive) {
      fs.writeFileSync(file, JSON.stringify(value), { flag: "wx", flush: true });
      return true;
    }
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: "wx", flush: true });
    fs.renameSync(temporary, file);
    return true;
  } catch (error) {
    if (exclusive && (error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw Error("MIGU_STATE_UNAVAILABLE");
  } finally {
    if (!exclusive) try { fs.unlinkSync(temporary); } catch { /* Temporary file never holds the committed receipt. */ }
  }
}

export class MiguPublication {
  private readonly starting = new Set<string>();
  private readonly loginRuns = new Map<string, { controller: AbortController; confirm?: () => void }>();
  private readonly jobs = new Map<string, ActiveBatch>();
  private readonly activeFiles = new Set<string>();
  private readonly activeAccounts = new Set<string>();

  constructor(private readonly options: Options) {}

  private assertAvailable() {
    if (this.options.available?.() === false) throw Error("WORKSPACE_CHANGED");
  }

  private stateFile(accountId: string, kind: "status" | "identity") {
    PlatformAccountIdSchema.parse({ accountId });
    return path.resolve(this.options.stateDirectory, accountId + "." + kind + ".json");
  }

  private planStatusFile(runId: string) {
    return path.resolve(this.options.stateDirectory, planRunId.parse(runId) + ".plan-status.json");
  }

  private guardFile(accountId: string, identity?: string) {
    PlatformAccountIdSchema.parse({ accountId });
    const key = identity ?? readState(this.stateFile(accountId, "identity"), hashSchema) ?? accountId;
    return path.resolve(this.options.stateDirectory, key + ".guard.json");
  }

  private accountGuardFile(accountId: string) {
    PlatformAccountIdSchema.parse({ accountId });
    return path.resolve(this.options.stateDirectory, accountId + ".guard.json");
  }

  private readGuarded(accountId: string) {
    const files = new Set([this.accountGuardFile(accountId), this.guardFile(accountId)]);
    const guarded = new Map<string, number>();
    for (const file of files) for (const [hash, bytes] of readState(file, guardSchema) ?? []) guarded.set(hash, bytes);
    return guarded;
  }

  private identityBinding(accountId: string, marker: string) {
    this.assertAvailable();
    const identity = miguFingerprint(["migu-account", marker]);
    const file = this.stateFile(accountId, "identity");
    const existing = readState(file, hashSchema);
    if (existing && existing !== identity) throw Error("MIGU_ACCOUNT_CHANGED");
    return { identity, file, existing };
  }

  hasBoundIdentity(accountId: string, marker: string) {
    return !!this.identityBinding(accountId, marker).existing;
  }

  bindLogin(accountId: string, marker: string) {
    const { identity, file, existing } = this.identityBinding(accountId, marker);
    if (!existing) writeState(file, identity);
    return identity;
  }

  cancelPasswordLogin(accountId: string) {
    this.loginRuns.get(accountId)?.controller.abort(Error("MIGU_LOGIN_CONFIG_CHANGED"));
  }

  confirmIdentity(accountId: string, confirmationId: string) {
    this.assertAvailable();
    const login = this.loginRuns.get(accountId);
    const prompt = this.jobs.get(accountId)?.status.identityConfirmation;
    if (!login?.confirm || login.controller.signal.aborted || prompt?.confirmationId !== confirmationId)
      throw Error("MIGU_IDENTITY_CONFIRMATION_EXPIRED");
    const confirm = login.confirm;
    delete login.confirm;
    confirm();
  }

  private async awaitIdentityConfirmation(accountId: string, creatorId: string, status: BatchStatus, persist: () => boolean, maskedAccount?: string) {
    const login = this.loginRuns.get(accountId);
    if (!login) throw Error("MIGU_IDENTITY_CONFIRMATION_EXPIRED");
    const { signal } = login.controller;
    signal.throwIfAborted();
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    status.step = "confirming-identity";
    status.identityConfirmation = { confirmationId: randomUUID(), creatorId,
      ...((typeof maskedAccount === "string" && /^[\p{L}\p{N}]\*\*$/u.test(maskedAccount)) && { maskedAccount }) };
    let onAbort: (() => void) | undefined;
    try {
      this.trace(status);
      persist();
      await new Promise<void>((resolve, reject) => {
        onAbort = () => reject(signal.aborted ? signal.reason : Error("MIGU_IDENTITY_CONFIRMATION_EXPIRED"));
        login.confirm = resolve;
        if (waiting.aborted) onAbort();
        else waiting.addEventListener("abort", onAbort, { once: true });
      });
    } finally {
      if (onAbort) waiting.removeEventListener("abort", onAbort);
      delete login.confirm;
      delete status.identityConfirmation;
    }
  }

  status(accountId: string): MiguRunStatus | null {
    const active = this.jobs.get(accountId);
    if (active && !active.plan) return active.status;
    const persisted = readState(this.stateFile(accountId, "status"), statusSchema);
    if (!persisted || Date.now() - Date.parse(persisted.finishedAt ?? persisted.startedAt) >= diagnosticRetentionMs) return null;
    if (persisted.state === "running" && isMiguLoginStep(persisted.step)) {
      return { ...persisted, state: "failed", reason: "MIGU_LOGIN_OUTCOME_UNKNOWN",
        message: miguErrors.MIGU_LOGIN_OUTCOME_UNKNOWN };
    }
    return persisted.state === "running" ? {
      ...persisted, state: "failed", message: persisted.step === "cleaning-local"
        ? "官网回执已记录。本地文件清理中断，请核对本批文件。"
        : "上次执行中断。请在官网核对本批歌曲。",
    } : persisted;
  }

  stop(accountId: string) {
    const active = this.jobs.get(accountId);
    if (active && !active.plan) active.controller.abort();
    return this.status(accountId);
  }

  planStatus({ runId, ...source }: MiguPlanRunScope): BatchStatus | null {
    const active = this.jobs.get(source.accountId);
    if (active?.plan?.runId === runId) {
      if (!samePlanSource(active.plan, source)) throw Error("MIGU_PLAN_SCOPE_CHANGED");
      return active.status;
    }
    const saved = readState(this.planStatusFile(runId), planStatusSchema);
    if (!saved) return null;
    if (!samePlanSource(saved, source)) throw Error("MIGU_PLAN_SCOPE_CHANGED");
    const status = saved.status;
    if (status.state !== "running") return status;
    if (status.step === "waiting-login") {
      return { ...status, state: "failed", reason: "MIGU_LOGIN_OUTCOME_UNKNOWN", message: miguErrors.MIGU_LOGIN_OUTCOME_UNKNOWN };
    }
    const cleanup = status.step === "cleaning-local";
    const uncertain = status.step === "submitting";
    return { ...status, state: "failed",
      reason: cleanup ? "MIGU_LOCAL_CLEANUP_FAILED" : uncertain ? "MIGU_OUTCOME_UNKNOWN" : "MIGU_PLAN_INTERRUPTED",
      message: cleanup ? "官网回执已记录，本地清理中断，请核对本批文件。" : "上次咪咕计划中断，请在官网核对本批歌曲。" };
  }

  stopPlan(runId: string) {
    for (const batch of this.jobs.values()) if (batch.plan?.runId === runId) batch.controller.abort();
  }

  stopInactivePlans(activeRuns: ReadonlySet<string>) {
    for (const batch of this.jobs.values()) if (batch.plan && !activeRuns.has(batch.plan.runId)) batch.controller.abort();
  }

  async prunePlanStatuses(activeRuns: ReadonlySet<string>, now = Date.now()) {
    const report = { removed: 0, errors: 0 };
    const directory = checkMiguDirectory(this.options.stateDirectory, true);
    if (!directory) return report;
    const cutoff = now - diagnosticRetentionMs;
    const owned = new Set([...this.jobs.values()].flatMap(batch => batch.plan ? [batch.plan.runId] : []));
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const match = /^([0-9a-f-]{36})\.plan-status\.json(?:\.[0-9a-f-]{36}\.tmp)?$/iu.exec(entry.name);
      const runId = match?.[1];
      if (!runId || !entry.isFile() || !planRunId.safeParse(runId).success || activeRuns.has(runId) || owned.has(runId)) continue;
      const file = path.join(directory, entry.name);
      try {
        const first = await fs.promises.lstat(file);
        if (!first.isFile() || first.isSymbolicLink() || first.mtimeMs >= cutoff) continue;
        const last = fs.lstatSync(file);
        if (last.isFile() && last.ino === first.ino && last.mtimeMs === first.mtimeMs &&
            miguPathKey(fs.realpathSync.native(file)) === miguPathKey(file)) {
          fs.unlinkSync(file);
          report.removed++;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") report.errors++;
      }
    }
    return report;
  }

  isBusy() {
    return this.jobs.size > 0 || this.loginRuns.size > 0;
  }

  async close() {
    for (const login of this.loginRuns.values()) login.controller.abort();
    const active = [...this.jobs.values()];
    for (const batch of active) batch.controller.abort();
    await Promise.allSettled(active.map(batch => batch.task));
  }

  private validateManualDirectory(input: string) {
    const directory = cleanMiguUploadDirectory(input);
    if (!directory) throw Error("MIGU_PATH_REQUIRED");
    if (/^[\\/]{2}|[\u0000-\u001f\u007f]/u.test(directory) ||
        (process.platform === "win32" && (!/^[A-Za-z]:[\\/]/u.test(directory) || /[<>:"|?*]/u.test(directory.slice(2)))))
      throw Error("MIGU_PATH_INVALID");
    const userPath = checkMiguDirectory(directory)!;
    this.assertOutsideProtectedDirectory(userPath);
    return userPath;
  }

  private assertOutsideProtectedDirectory(directory: string) {
    const protectedDirectory = this.options.protectedDirectory;
    if (!protectedDirectory) return;
    const relative = path.relative(protectedDirectory, directory);
    if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)))
      throw Error("MIGU_PATH_INVALID");
  }

  private async scope({ directory, accountId, templateId, generatedFiles, templateRevision }: MiguPlanExecutionSource, forPlan = false) {
    this.assertAvailable();
    const selection = { accountId, templateId };
    const explicitPlanDirectory = forPlan && (directory !== undefined || generatedFiles !== undefined);
    const scope = await this.options.resolveScope(selection, !explicitPlanDirectory).catch(error => {
      if (explicitPlanDirectory || directory === undefined || !(error instanceof Error) || !unavailableDefaultDirectory.has(error.message))
        throw error;
      return this.options.resolveScope(selection, false);
    });
    this.assertAvailable();
    if (templateRevision !== undefined && scope.template.revision !== templateRevision) throw Error("MIGU_TEMPLATE_CHANGED");
    const automatic = defaultPath(scope);
    const manual = directory === undefined ? undefined : this.validateManualDirectory(directory);
    const custom = manual && (explicitPlanDirectory || !automatic || miguPathKey(manual) !== miguPathKey(automatic)) ? manual : undefined;
    const { copyrightProofPath, ...template } = scope.template;
    return { scope: { ...scope, root: custom ? null : scope.root, template }, custom,
      selectedPath: generatedFiles?.length ? path.dirname(generatedFiles[0].file) : custom ?? automatic };
  }

  async path(selection: MiguPublishSelection) {
    return { path: (await this.scope(selection)).selectedPath };
  }

  async planPath({ accountId, templateId }: MiguPublishSelection) {
    return { path: (await this.scope({ accountId, templateId })).selectedPath };
  }

  private async prepare(selection: MiguPlanExecutionSource, forPlan = false) {
    const generatedFiles = selection.generatedFiles;
    if (generatedFiles && !generatedFiles.length) throw Error("MIGU_WORKFLOW_MATERIALS_CHANGED");
    const { scope, custom, selectedPath } = await this.scope(selection, forPlan);
    if (!selectedPath) throw Error("MIGU_PATH_REQUIRED");
    const { accountId, template } = scope;
    const batchLimit = MiguBatchLimitSchema.parse(selection.batchLimit ?? template.batchLimit ?? miguBatchLimit);
    const guarded = this.readGuarded(accountId);
    const directories = custom && !forPlan ? [] : [template.aName, template.bName]
      .map(name => path.join(selectedPath, publicationDirectoryPart(name)));
    if (custom) {
      for (const directory of directories) this.assertOutsideProtectedDirectory(directory);
      directories.unshift(checkMiguDirectory(custom)!);
    }
    const expected = generatedFiles && new Map(generatedFiles.map(file => [miguPathKey(file.file), file.sha256]));
    const generatedDirectories = generatedFiles && [...new Set(generatedFiles.map(file => path.dirname(file.file)))];
    for (const directory of generatedDirectories ?? []) this.assertOutsideProtectedDirectory(directory);
    const { songs, skipped, blocked, missingLyrics, total } = await scanMiguMaterials(generatedDirectories ?? directories, guarded, batchLimit,
      expected && new Set(expected.keys()));
    if (expected) {
      const audioCount = generatedFiles!.filter(({ file }) => /\.(wav|mp3|flac|ape)$/iu.test(file)).length;
      if (total !== audioCount) throw Error("MIGU_WORKFLOW_MATERIALS_CHANGED");
      if (songs.length && (skipped || blocked)) throw Error(blocked ? "MIGU_ALREADY_SUBMITTED" : "MIGU_MATERIALS_INCOMPLETE");
      for (const song of songs) for (const file of miguMaterialFiles(song))
        if (await miguAudioHash(file) !== expected.get(miguPathKey(file.file))) throw Error("MIGU_WORKFLOW_MATERIALS_CHANGED");
    }
    const signature = miguFingerprint([scope, selectedPath]);
    const batchKey = songs.length ? miguFingerprint([signature, batchLimit, songs]) : null;
    return { scope, signature, guarded, selectedPath, songs, skipped, blocked, missingLyrics, batchLimit, batchKey,
      remainingCount: expected ? Math.max(0, total - songs.length) : undefined };
  }

  async preview(selection: MiguPublishSource): Promise<MiguPreview> {
    const { selectedPath, batchKey, songs, skipped, blocked, missingLyrics } = await this.prepare(selection);
    return { path: selectedPath, batchKey, songs: songs.map(song => song.title), skipped, blocked, missingLyrics };
  }

  async start({ batchKey, ...selection }: MiguPublishSource & { batchKey: string }) {
    return (await this.startBatch(selection, batchKey))!;
  }

  async startPlan({ runId, ...input }: MiguPlanRunScope, isActive: PlanBatch["isActive"]) {
    this.assertAvailable();
    const source = MiguPlanExecutionSourceSchema.parse(input);
    return this.planStatus({ ...source, runId }) ?? await this.startBatch(source, undefined, { runId, isActive });
  }

  private async startBatch(selection: MiguPlanExecutionSource, batchKey: string | undefined, plan?: PlanBatch) {
    this.assertAvailable();
    const { accountId } = selection;
    if (this.jobs.has(accountId) || this.starting.has(accountId)) throw Error("MIGU_RUN_BUSY");
    const controller = new AbortController();
    const passwordLogin = this.options.passwordLogin?.(accountId, controller.signal);
    this.starting.add(accountId);
    if (passwordLogin) this.loginRuns.set(accountId, { controller });
    try {
      const batch = await this.prepare(selection, !!plan);
      controller.signal.throwIfAborted();
      if (!plan && (!batch.batchKey || batch.batchKey !== batchKey)) throw Error("MIGU_BATCH_CHANGED");
      if (plan && !await plan.isActive()) return null;
      const sources = batch.songs.flatMap(song => miguMaterialFiles(song).map(file => miguPathKey(file.file)));
      if (sources.some(file => this.activeFiles.has(file))) throw Error("MIGU_SOURCE_BUSY");
      this.assertAvailable();
      const status: BatchStatus = {
        state: "running", step: "preparing", startedAt: new Date().toISOString(),
        publishedTitles: [], failedTitles: [], removedFiles: 0,
        ...(batch.remainingCount !== undefined && { remainingCount: batch.remainingCount }),
      };
      const diagnostics = this.options.diagnosticsDirectory;
      if (diagnostics && batch.songs.length) {
        status.diagnosticsPath = path.resolve(diagnostics, "migu-run-" + randomUUID() + ".jsonl");
      }
      const persist = (exclusive = false) => plan
        ? writeState(this.planStatusFile(plan.runId), { ...selection, status }, exclusive)
        : writeState(this.stateFile(accountId, "status"), { ...status, identityConfirmation: undefined });
      if (plan && !batch.songs.length) {
        status.state = batch.blocked || batch.skipped ? "failed" : "completed";
        status.step = "finished";
        status.finishedAt = status.startedAt;
        status.reason = batch.blocked ? "MIGU_OUTCOME_UNKNOWN" : batch.skipped ? "MIGU_MATERIALS_INCOMPLETE" : "MIGU_DOWNLOADS_EMPTY";
        status.message = batch.blocked ? miguErrors.MIGU_ALREADY_SUBMITTED : batch.skipped
          ? `咪咕目录有 ${batch.skipped} 首歌曲的素材不完整或不可用。` : "咪咕发布目录没有待发布歌曲。";
      }
      if (plan) {
        if (!persist(true)) return this.planStatus({ ...selection, runId: plan.runId });
      } else persist();
      if (status.state !== "running") return status;
      for (const file of sources) this.activeFiles.add(file);
      const stepLogRequestId = plan?.runId ?? randomUUID();
      const task = Promise.resolve().then(() => this.options.stepLogRoot
        ? withBrowserStepLog(this.options.stepLogRoot, "migu", stepLogRequestId,
          () => this.execute(selection, batch, status, controller, persist, plan, passwordLogin))
        : this.execute(selection, batch, status, controller, persist, plan, passwordLogin))
        .finally(() => {
          this.loginRuns.delete(accountId);
          this.jobs.delete(accountId);
          for (const file of sources) this.activeFiles.delete(file);
        });
      this.jobs.set(accountId, { controller, status, task, ...(plan && { plan: { ...selection, runId: plan.runId } }) });
      return { ...status };
    } finally {
      this.starting.delete(accountId);
      if (!this.jobs.has(accountId)) this.loginRuns.delete(accountId);
    }
  }

  private trace(status: MiguRunStatus, fields: Record<string, unknown> = {}) {
    if (!status.diagnosticsPath) return;
    try {
      const directory = path.dirname(status.diagnosticsPath);
      fs.mkdirSync(directory, { recursive: true });
      checkMiguDirectory(directory);
      fs.appendFileSync(status.diagnosticsPath, JSON.stringify({
        at: new Date().toISOString(), step: status.step, state: status.state, ...fields,
      }) + "\n");
    } catch { /* Diagnostic writes can never change the official result. */ }
  }

  private async execute(selection: MiguPlanExecutionSource, batch: Awaited<ReturnType<MiguPublication["prepare"]>>,
    status: BatchStatus, controller: AbortController, persist: () => boolean, plan?: PlanBatch, passwordLogin?: MiguPasswordLogin) {
    const { scope, songs } = batch;
    const { signal } = controller;
    const { template } = scope;
    const checkPlanActive = async () => {
      signal.throwIfAborted();
      if (plan && !await plan.isActive()) controller.abort();
      signal.throwIfAborted();
    };
    const portalPasswordLogin: MiguPasswordLogin | undefined = passwordLogin && plan ? async () => {
      await checkPlanActive();
      const credentials = await passwordLogin();
      await checkPlanActive();
      return { ...credentials, check: async () => {
        await credentials.check();
        await checkPlanActive();
      } };
    } : passwordLogin;
    let guarded = batch.guarded;
    let activeAccount: string | undefined;
    const guardFile = this.accountGuardFile(selection.accountId);
    let creatorKey: string | undefined;
    let creatorGuard: Map<string, number> | undefined;
    const guards = () => {
      writeState(guardFile, [...guarded]);
      if (creatorKey && creatorGuard)
        writeState(this.guardFile(selection.accountId, creatorKey), [...creatorGuard]);
    };
    const batchHashes = new Map<MiguMaterial, string>();
    let committing = false;
    const capture = async (code: string, page?: Page) => {
      if (!this.options.captureFailure || status.screenshot || signal.aborted) return;
      const step = status.step;
      try {
        const { screenshotId: id, screenshotReason: reason } = await this.options.captureFailure(step, page, code, plan?.runId);
        status.screenshot = MiguFailureScreenshotSchema.parse({ step, ...(id && { id }), ...(reason && { reason }) });
      } catch {
        status.screenshot = { step, reason: "diagnostics-unavailable" };
      }
      this.trace(status, { code, screenshot: status.screenshot });
    };
    try {
      markBrowserStage("preparing");
      const files = songs.flatMap(miguMaterialFiles);
      const byPath = new Map(files.map(file => [miguPathKey(file.file), file]));
      const verifyFiles = (paths: readonly string[]) => {
        this.assertAvailable();
        signal.throwIfAborted();
        for (const filePath of paths) {
          const snapshot = byPath.get(miguPathKey(filePath));
          if (!snapshot || !originalMiguFile(snapshot)) throw Error("MIGU_BATCH_CHANGED");
        }
      };
      const assertUnchanged = async () => {
        signal.throwIfAborted();
        const current = await this.scope(selection, !!plan);
        signal.throwIfAborted();
        if (miguFingerprint([current.scope, current.selectedPath]) !== batch.signature ||
          songs.some(song => miguMaterialFiles(song).some(file => !originalMiguFile(file))))
          throw Error("MIGU_BATCH_CHANGED");
      };
      await assertUnchanged();
      this.trace(status, { batchLimit: batch.batchLimit, count: songs.length, titles: songs.map(song => song.title) });
      for (const song of songs) {
        signal.throwIfAborted();
        const hash = song.audioHash ?? await miguAudioHash(song.audio);
        if (guarded.has(hash)) throw Error("MIGU_BATCH_CHANGED");
        batchHashes.set(song, hash);
      }
      const claimAccount = (marker: string) => {
        if (activeAccount) return;
        if (this.activeAccounts.has(scope.accountId)) throw Error("MIGU_RUN_BUSY");
        activeAccount = scope.accountId;
        this.activeAccounts.add(scope.accountId);
        guarded = this.readGuarded(scope.accountId);
        // Display names can collide. Only a verified creator marker can
        // extend the local submission barrier to another account profile.
        if (/^creator:[1-9]\d{0,31}$/u.test(marker)) {
          const { identity } = this.identityBinding(scope.accountId, marker);
          if (this.activeAccounts.has(identity)) throw Error("MIGU_RUN_BUSY");
          creatorKey = identity;
          this.activeAccounts.add(identity);
          creatorGuard = new Map(readState(this.guardFile(scope.accountId, identity), guardSchema) ?? []);
        }
        if ([...batchHashes.values()].some(hash => guarded.has(hash) || creatorGuard?.has(hash)))
          throw Error("MIGU_ALREADY_SUBMITTED");
      };
      const result = await this.options.openPortal({
        accountId: scope.accountId, accountName: scope.accountName, signal,
        template: { ...template, language: template.instrumental ? "纯音乐" : template.language },
        songs: songs.map(song => ({ title: song.title, audioPath: song.audio.file, coverPath: song.cover.file,
          lyricsPath: song.lyrics.file })),
        ...(portalPasswordLogin && { passwordLogin: portalPasswordLogin }),
        verifyLogin: passwordLogin ? async (marker, checkPage, _masked, creatorId) => {
          if (!checkPage) throw Error("MIGU_LOGIN_UNVERIFIED");
          await assertUnchanged();
          await checkPage();
          await checkPlanActive();
          claimAccount(creatorId ? "creator:" + creatorId : marker);
        } : (marker, _check, _masked, creatorId) => claimAccount(creatorId ? "creator:" + creatorId : marker),
        beforeFileUpload: verifyFiles,
        onAudioHandoff: () => { this.loginRuns.delete(scope.accountId); },
        onFailure: (page, error) => capture(miguPublicationFailure(error).code, page),
        onStep: async (step, detail) => {
          this.assertAvailable();
          signal.throwIfAborted();
          status.step = step;
          markBrowserStage(step);
          if (isMiguLoginStep(step)) {
            if (passwordLogin) persist();
            this.trace(status, detail === "creator-id-reload" ? { detail } : {});
          } else {
            this.trace(status, detail && /^[a-z0-9_-]{1,80}$/iu.test(detail) ? { detail } : {});
          }
          if (step === "uploading-audio" || step === "submitting") {
            await assertUnchanged();
            await checkPlanActive();
          }
          if (step === "submitting" && !committing) {
            for (const [song, hash] of batchHashes) {
              guarded.set(hash, song.audio.bytes);
              creatorGuard?.set(hash, song.audio.bytes);
            }
            guards();
            committing = true;
            if (plan) persist();
          }
        },
      });
      if (!committing) throw Error("MIGU_OUTCOME_UNKNOWN");
      const published = new Set(result.publishedTitles), failed = new Set(result.failedTitles);
      status.publishedTitles = songs.filter(song => published.has(song.title) && !failed.has(song.title)).map(song => song.title);
      status.failedTitles = songs.filter(song => failed.has(song.title) && !published.has(song.title)).map(song => song.title);
      status.step = "cleaning-local";
      this.trace(status);
      persist();
      if (status.publishedTitles.length && this.options.available?.() !== false) {
        try {
          await this.options.recordUploadHistory?.({ accountId: selection.accountId, startedAt: status.startedAt,
            uploadedAt: new Date().toISOString(), titles: status.publishedTitles });
        } catch { this.trace(status, { code: "MIGU_UPLOAD_HISTORY_WRITE_FAILED" }); }
      }
      if (!signal.aborted && this.options.available?.() !== false) {
        const clean = new Set([...status.publishedTitles, ...(!result.warning ? status.failedTitles : [])]);
        const unpublished = new Set(status.failedTitles);
        const retainGuard = new Set(songs.filter(song => !unpublished.has(song.title)).map(song => batchHashes.get(song)));
        for (const song of songs) {
          if (!clean.has(song.title)) continue;
          const hash = batchHashes.get(song);
          if (this.removeSong(song, status) && hash && !retainGuard.has(hash)) {
            guarded.delete(hash);
            creatorGuard?.delete(hash);
          }
        }
        try { guards(); }
        catch { (status.cleanupErrors ??= []).push(miguErrors.MIGU_STATE_UNAVAILABLE); }
      }
      const unknown = songs.length - status.publishedTitles.length - status.failedTitles.length;
      if (result.warning) status.message = result.warning;
      else if (unknown) status.message = miguErrors.MIGU_OUTCOME_UNKNOWN;
      if (status.cleanupErrors?.length) await capture("MIGU_LOCAL_CLEANUP_FAILED");
      status.state = signal.aborted ? "stopped" : status.publishedTitles.length === songs.length ? "completed"
        : status.publishedTitles.length ? "partial_failed" : "failed";
      if (plan) {
        if (agreementRequired(result.warning)) status.reason = "MIGU_AGREEMENT_REQUIRED";
        else if (unknown) status.reason = "MIGU_OUTCOME_UNKNOWN";
        else if (status.failedTitles.length) status.reason = status.publishedTitles.length ? "MIGU_BATCH_PARTIAL_FAILED" : "MIGU_BATCH_REJECTED";
        else if (status.cleanupErrors?.length) status.reason = "MIGU_LOCAL_CLEANUP_FAILED";
      }
    } catch (error) {
      await recordBrowserStep("stage", "error", status.step, {
        code: error instanceof Error ? error.message : undefined });
      const configurationChanged = signal.aborted && signal.reason instanceof Error &&
        signal.reason.message === "MIGU_LOGIN_CONFIG_CHANGED";
      const reported = miguPublicationFailure(configurationChanged ? signal.reason : error);
      const privateLogin = isMiguLoginStep(status.step);
      const failure = passwordLogin && privateLogin && reported.code === "MIGU_PORTAL_FAILED"
        ? { code: "MIGU_LOGIN_UNVERIFIED", message: miguErrors.MIGU_LOGIN_UNVERIFIED } : reported;
      if (failure.code !== "MIGU_PLAN_STOPPED") await capture(failure.code);
      status.state = signal.aborted || failure.code === "MIGU_PLAN_STOPPED" ? "stopped" : "failed";
      status.message = status.step === "cleaning-local" ? failure.message :
        committing ? miguErrors.MIGU_OUTCOME_UNKNOWN : status.state === "stopped" && !configurationChanged ? "已停止本次执行。" : failure.message;
      if (plan) status.reason = status.step === "cleaning-local" ? "MIGU_LOCAL_CLEANUP_FAILED" :
        committing && failure.code !== "MIGU_AGREEMENT_REQUIRED" ? "MIGU_OUTCOME_UNKNOWN" :
          status.state === "stopped" && !configurationChanged ? "MIGU_PLAN_STOPPED" : failure.code;
      if (!plan && /^(?:MIGU_LOGIN_|MIGU_IDENTITY_|MIGU_ACCOUNT_CHANGED$)/u.test(failure.code)) status.reason = failure.code;
      this.trace(status, { code: failure.code, ...(!privateLogin && error instanceof MiguPortalError ? { detail: failure.message } : {}),
        submitting: committing });
    } finally {
      if (activeAccount) this.activeAccounts.delete(activeAccount);
      if (creatorKey) this.activeAccounts.delete(creatorKey);
      if (status.state === "completed" || status.state === "partial_failed") status.step = "finished";
      status.finishedAt = new Date().toISOString();
      this.trace(status, { published: status.publishedTitles.length, failed: status.failedTitles.length, removed: status.removedFiles });
      try { persist(); }
      catch { this.trace(status, { code: "MIGU_STATE_UNAVAILABLE" }); }
    }
  }

  private removeSong(song: MiguMaterial, status: MiguRunStatus) {
    const files = miguMaterialFiles(song);
    if (!files.every(originalMiguFile)) {
      (status.cleanupErrors ??= []).push(song.title + " · 文件已变化");
      return false;
    }
    // Remove the audio last so a filesystem error keeps the recording recoverable.
    for (const file of [...files.slice(1), files[0]]) {
      try {
        if (!originalMiguFile(file)) throw Error("MIGU_BATCH_CHANGED");
        fs.unlinkSync(file.file);
        status.removedFiles++;
      } catch {
        (status.cleanupErrors ??= []).push(song.title + " · 无法清理 " + path.basename(file.file));
        return false;
      }
    }
    return true;
  }
}
