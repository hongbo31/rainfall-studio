import type { BrowserContext, Page } from "playwright-core";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AutomationBrowserMode } from "../shared/automation-browser";
import type { QishuiProjectReleaseInput, QishuiReleaseFailure, QishuiStudioCheckpoint, QishuiStudioInput, QishuiStudioRun, QishuiStudioSettings } from "../shared/qishui";
import { captureAutomationFailure, finishExportPage, saveExportPage } from "./automation-diagnostics";
import { markBrowserStage, recordBrowserStep, traceBrowserOperation, withBrowserStepLog } from "./browser-step-log";
import { navigatePlatformPage } from "./browser-navigation";
import { openBackgroundOfficialPage, openRelatedBrowserWindow } from "./background-page";
import { markQishuiStudioPage, setQishuiWindowMode } from "./qishui-browser-window";
import { readQishuiSessionStorage, restoreQishuiSessionStorage, waitForQishuiLoginRecovery } from "./qishui-session";
import { canRetryQishuiAiRelease, QishuiAiConversationUrlSchema, QishuiProjectUrlSchema, QishuiStudioJumpUrlSchema, qishuiAiStudioUrl, qishuiCreateUrl, qishuiGenerationRetryableRejection, qishuiGenerationRetryableTimeout,
  qishuiOrigin, qishuiProjectIdFromUrl, qishuiReleaseRetryableCutoff, qishuiReleaseWorkInfoFailed,
  QishuiAiExportSchema, qishuiAiExportCanResume, qishuiAiExportReview, type QishuiAiExport } from "../shared/qishui";
import { exportQishuiAiSong, generateQishuiAiSongs, openQishuiAiReleaseEntry, openQishuiProjectReleaseLink, sameQishuiAiSongTitle,
  type QishuiAiSongCandidate } from "./qishui-ai-song-page";
import { authorizeQishuiRelease, deleteQishuiUnlinkedProjects, findAlternateQishuiCandidate, generateQishuiCandidate, openQishuiCandidateRelease,
  exportQishuiCandidate, openQishuiReleaseFromButton, prepareQishuiAuthorization, prepareQishuiCreation, restoreQishuiClassicPair } from "./qishui-studio-page";

type OwnedPages = { accountId: string; tabs: Set<Page>; studio?: Page };
type Task = {
  view: QishuiStudioRun;
  settings: QishuiStudioSettings;
  page?: Page;
  pages: OwnedPages;
  guard: () => void;
  stopped: boolean;
  dispatched: boolean;
  authorizing: boolean;
  generationMode?: QishuiStudioInput["writingMode"];
  timeoutScreenshot?: Awaited<ReturnType<typeof captureAutomationFailure>>;
  finishedWithEditor?: true;
  planRunId?: string;
  attemptId?: string;
  exportVariant?: "A" | "B";
  exportPage?: { screenshotId?: string; screenshotReason?: string };
  lastErrorPage?: { code: string; at: number; screenshotId: string };
  windowMode?: AutomationBrowserMode;
  applyWindowMode?: (page: Page, mode: AutomationBrowserMode) => Promise<void>;
  promptEngine?: string;
  checkPlan?: () => Promise<void>;
  releaseLyrics?: string;
  releaseSource?: QishuiPlanExecution["releaseSource"];
  officialReleaseTitle?: string;
  manualProject?: true;
  releaseParameters?: Pick<QishuiReleaseFailure, "publicationAccountId" | "writingMode">;
  publication: QishuiStudioInput["publication"];
  alternateCandidate?: { id: string; title: string; duration?: string };
  cutoffCandidateId?: string;
  prepareAlternate?: (candidate: { id: string; title: string; duration?: string }) => Promise<void>;
  archiveExport?: (file: string, variant: "A" | "B", title: string, lyrics: string) => Promise<unknown>;
  aiExport?: QishuiAiExport;
  originalPair?: { candidateId: string; title: string; alternateTitle: string };
};

async function waitForQishuiCandidate(page: Page, candidate: { id: string }, guard: () => void) {
  const deadline = Date.now() + 120_000;
  do {
    guard();
    const ready = await page.locator("[data-library-material-id]").evaluateAll((nodes, candidateId) =>
      nodes.some(node => node.getAttribute("data-library-material-id") === candidateId &&
        node.getClientRects().length > 0), candidate.id);
    if (ready) {
      guard();
      return;
    }
    await delay(400);
  } while (Date.now() < deadline);
  throw Error("QISHUI_EXPORT_SECOND_CANDIDATE_UNAVAILABLE");
}
type OpenStudio = (guard: () => void) => Promise<Page>;
export type OpenQishuiStudioRelease = (url: string, guard: () => void, editor: Page) => Promise<Page>;
type PreparedStudio = { accountId: string; stopped: boolean; page: Promise<Page | undefined> };
export type QishuiPlanExecution = {
  runId: string; attemptId?: string; check: () => Promise<void>; promptEngine?: string;
  releaseSource?: { field: string } | { value: string };
  releaseLyrics?: string;
  retryOriginalRelease?: true;
  resumeOriginalExport?: true;
  resumeClassicRename?: true;
  classicRenameOnly?: true;
};

const taskKey = (accountId: string, runId?: string) => runId ? `plan:${runId}` : `account:${accountId}`;
const active = (task?: Task) => task?.view.state === "running" || task?.view.state === "authorization";

export class QishuiStudio {
  private readonly tasks = new Map<string, Task>();
  // Page shutdown can finish before the plan worker polls its cancellation.
  private readonly stoppedReceipts = new Map<string, QishuiStudioRun>();
  private readonly cleaningAccounts = new Set<string>();

  isBusy() {
    return this.cleaningAccounts.size > 0 || [...this.tasks.values()].some(active);
  }
  private readonly prepared = new Map<string, PreparedStudio>();
  private readonly planPages = new Map<string, OwnedPages>();

  constructor(private readonly root: string,
    private readonly checkpoint: (record: QishuiStudioCheckpoint) => Promise<void>,
    private readonly linkedProjectIds: (accountId: string) => Promise<string[]> = async () => [],
    private readonly saveReleaseFailure: (failure: QishuiReleaseFailure) => Promise<void> = async () => {},
    private readonly closeIdleStudio: (accountId: string, context: BrowserContext, planRunId?: string) => Promise<void> = async () => {}) {}

  private accountTasks(accountId: string) {
    return [...this.tasks.values()].filter(task => task.settings.accountId === accountId);
  }

  private findTask(accountId: string, requestId?: string) {
    if (!requestId) {
      const manual = this.tasks.get(taskKey(accountId));
      if (active(manual)) return manual;
    }
    return this.accountTasks(accountId).findLast(task => !requestId || task.view.requestId === requestId);
  }

  private checkAdmission(accountId: string, runId?: string, openingGeneration = false) {
    if (active(this.tasks.get(taskKey(accountId, runId))) || !openingGeneration && this.cleaningAccounts.has(accountId))
      throw Error("QISHUI_STUDIO_BUSY");
  }

  private async waitForGenerationTurn(task: Task, generationMode: QishuiStudioInput["writingMode"]) {
    const { accountId } = task.settings;
    const blocked = () => this.cleaningAccounts.has(accountId) || this.accountTasks(accountId).some(other =>
      other !== task && active(other) && other.generationMode &&
      (generationMode === "classic" || other.generationMode === "classic"));
    const waited = blocked();
    if (waited) {
      this.progress(task, "waiting-generation-identity");
      while (blocked()) {
        task.guard();
        await delay(400);
      }
    }
    task.guard();
    task.generationMode = generationMode;
    return waited;
  }

  status(accountId: string, requestId?: string) {
    const task = this.findTask(accountId, requestId);
    if (!task && requestId) return this.stoppedReceipts.get(accountId + ":" + requestId) ?? null;
    if (!task) return null;
    if (task.view.state === "authorization") {
      try {
        task.guard();
        if (!task.page || task.page.isClosed()) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
      } catch {
        task.view = { ...task.view, state: "unknown", terms: undefined, reason: "QISHUI_RELEASE_PAGE_UNVERIFIED",
          screenshotReason: !task.page || task.page.isClosed() ? "no-page" : undefined };
      }
    }
    return task.view;
  }

  preparePlan(accountId: string, runId: string, workspace: () => void, open: OpenStudio) {
    const existing = this.prepared.get(runId);
    if (existing) return existing.accountId === accountId ? existing.page : undefined;
    if (this.planPages.get(runId)?.accountId === accountId) return;
    const entry: PreparedStudio = { accountId, stopped: false, page: Promise.resolve().then(() => open(() => {
      workspace();
      if (entry.stopped) throw Error("QISHUI_STUDIO_STOPPED");
    })).catch(() => undefined) };
    this.prepared.set(runId, entry);
    return entry.page;
  }

  private closePrepared(runId: string, entry: PreparedStudio) {
    entry.stopped = true;
    this.prepared.delete(runId);
    void entry.page.then(page => page?.close()).catch(() => undefined);
  }

  private trackPage(task: Task, page: Page) {
    task.page = page;
    if (task.pages.tabs.has(page) || page.isClosed()) return;
    task.pages.tabs.add(page);
    const runId = task.planRunId;
    if (runId) this.planPages.set(runId, task.pages);
    page.once("close", () => {
      task.pages.tabs.delete(page);
      if (task.pages.studio === page) task.pages.studio = undefined;
      if (runId && !task.pages.tabs.size && this.planPages.get(runId) === task.pages) this.planPages.delete(runId);
    });
  }

  private async closePages(pages: Iterable<Page>) {
    await Promise.allSettled([...pages].map(page => page.close()));
  }

  private async finishEditorSession(task: Task, page: Page, closePlanSession = false, keepConversation = false) {
    const context = page.context();
    const { accountId } = task.settings;
    task.finishedWithEditor = true;
    // Projects belong to the account, so only sweep once no other active task needs the editor.
    const canClean = !this.cleaningAccounts.has(accountId) &&
      !this.accountTasks(accountId).some(other => other !== task && active(other) && !other.finishedWithEditor);
    if (canClean) this.cleaningAccounts.add(accountId);
    let cleanupPage = page;
    try {
      if (!canClean) {
        await recordBrowserStep("wait", "ok", "project-files-cleanup-deferred", { target: "other-account-window-active" });
        return;
      }
      this.progress(task, "cleaning-projects");
      const protectedIds = new Set(await this.linkedProjectIds(accountId));
      const projectId = task.view.projectUrl && qishuiProjectIdFromUrl(task.view.projectUrl);
      if (projectId) protectedIds.add(projectId);
      task.guard();
      if (keepConversation) cleanupPage = await openBackgroundOfficialPage(page);
      await deleteQishuiUnlinkedProjects(cleanupPage, task.guard, protectedIds, () => this.linkedProjectIds(accountId));
    } catch (error) {
      if (!task.stopped) await captureAutomationFailure(this.root, "qishui", "cleaning-projects",
        cleanupPage, error instanceof Error ? error.message : "QISHUI_PROJECT_CLEANUP_UNVERIFIED",
        task.planRunId ?? task.view.requestId, error, task.attemptId);
      await recordBrowserStep("wait", "error", "project-files-cleanup", {
        target: "unlinked-projects", code: error instanceof Error ? error.message : undefined });
      task.view = { ...task.view, warnings: [...(task.view.warnings ?? []), "QISHUI_PROJECT_CLEANUP_UNVERIFIED"] };
    } finally {
      try {
        if (cleanupPage !== page) await this.closePages([cleanupPage]);
        await this.closePages([...task.pages.tabs].filter(tab => !keepConversation || tab !== page || task.stopped));
        if (!keepConversation || task.stopped)
          await this.closeIdleStudio(accountId, context, closePlanSession ? task.planRunId : undefined).catch(() => undefined);
      } finally {
        if (canClean) this.cleaningAccounts.delete(accountId);
      }
    }
  }

  async closePlanPages(runId: string) {
    const pages = this.planPages.get(runId);
    if (pages) await this.closePages(pages.tabs);
    const key = taskKey("", runId);
    const task = this.tasks.get(key);
    if (!task || active(task)) return;
    if (task.view.state === "stopped") {
      // Keep only the final state, never the page, session or task callbacks.
      const receiptKey = task.settings.accountId + ":" + task.view.requestId;
      this.stoppedReceipts.set(receiptKey, task.view);
      if (this.stoppedReceipts.size > 100)
        this.stoppedReceipts.delete(this.stoppedReceipts.keys().next().value!);
    }
    this.tasks.delete(key);
  }

  start(input: QishuiStudioInput, settings: QishuiStudioSettings, workspace: () => void,
    open: OpenStudio, plan?: QishuiPlanExecution, windowMode?: AutomationBrowserMode,
    applyWindowMode?: (page: Page, mode: AutomationBrowserMode) => Promise<void>,
    archiveExport?: (file: string, variant: "A" | "B", title: string, lyrics: string) => Promise<unknown>,
    resumeExport?: QishuiStudioRun) {
    const previous = this.status(input.accountId, input.requestId);
    if (previous && (!resumeExport || previous.state !== "unknown")) return previous;
    if (plan?.classicRenameOnly && !plan.resumeClassicRename) throw Error("QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED");
    let originalPair: Task["originalPair"];
    if (plan?.resumeClassicRename) {
      if (!plan.attemptId || plan.resumeOriginalExport || !resumeExport || resumeExport.requestId !== input.requestId ||
          resumeExport.state !== "unknown" || resumeExport.reason !== "QISHUI_EXPORT_RECEIPT_UNKNOWN" ||
          resumeExport.step !== "exporting-first" || resumeExport.aiExport || resumeExport.conversationUrl ||
          !resumeExport.candidateId || !resumeExport.title || !resumeExport.alternateTitle || resumeExport.screenshotId ||
          input.writingMode !== "classic" || input.publication.platform !== "fanqie" || !archiveExport ||
          !input.titleA?.trim() || !input.titleB?.trim()) throw Error("QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED");
      originalPair = { candidateId: resumeExport.candidateId, title: resumeExport.title, alternateTitle: resumeExport.alternateTitle };
    }
    if (resumeExport && !originalPair && (resumeExport.requestId !== input.requestId || input.publication.platform !== "fanqie" ||
        !resumeExport.conversationUrl || !resumeExport.candidateId || !qishuiAiExportCanResume(resumeExport.aiExport)))
      throw Error("QISHUI_AI_EXPORT_REVIEW_REQUIRED");
    this.checkAdmission(input.accountId, plan?.runId, true);
    if (input.writingMode === "ai" && !input.aiSong) throw Error("QISHUI_AI_INPUT_REQUIRED");
    if (input.writingMode !== "ai" && input.creationMode === "inspiration" && !input.inspiration)
      throw Error("QISHUI_INSPIRATION_REQUIRED");
    if (input.writingMode !== "ai" && input.creationMode === "professional" && !input.style)
      throw Error("QISHUI_STYLE_REQUIRED");
    if (input.writingMode !== "ai" && input.creationMode === "professional" && settings.songType === "vocal" && !input.lyrics.trim())
      throw Error("QISHUI_LYRICS_REQUIRED");
    const pages = plan && this.planPages.get(plan.runId);
    if (pages && pages.accountId !== input.accountId) throw Error("QISHUI_ACCOUNT_REQUIRED");
    const task: Task = {
      view: resumeExport ? { ...resumeExport, aiExport: undefined, state: "running", step: "opening-studio",
        reason: undefined, exportIssue: undefined, exportCanResume: false } : { requestId: input.requestId, state: "running", step: "opening-studio" },
      settings,
      pages: pages ?? { accountId: input.accountId, tabs: new Set<Page>() },
      guard: () => {
        workspace();
        if (task.stopped) throw Error("QISHUI_STUDIO_STOPPED");
      },
      stopped: false, dispatched: !!resumeExport, authorizing: false,
      originalPair, aiExport: resumeExport?.aiExport,
      planRunId: plan?.runId, attemptId: plan?.attemptId, windowMode, applyWindowMode, checkPlan: plan?.check, promptEngine: plan?.promptEngine, releaseLyrics: plan?.releaseLyrics,
      releaseSource: plan?.releaseSource, publication: input.publication, archiveExport,
    };
    this.tasks.set(taskKey(input.accountId, plan?.runId), task);
    void this.run(task, input, settings, open);
    return task.view;
  }

  private withTaskLog(task: Task, action: () => Promise<void>) {
    return withBrowserStepLog(this.root, "qishui", task.view.requestId, action, async row => {
      // Final task errors use fail(), including the pre-refresh timeout frame.
      if (row.operation === "stage" || row.step === "project-files-cleanup" || !row.code ||
          task.stopped || !task.page || task.page.isClosed()) return;
      const previous = task.lastErrorPage;
      if (row.step !== "editor-export-failure-observed" && previous?.code === row.code && performance.now() - previous.at < 1_000) return;
      // The receipt wait uses its timeout code as a trace label, even for an explicit site rejection.
      const step = row.step === "QISHUI_RELEASE_RECEIPT_UNKNOWN" ? task.view.step : row.step;
      const shot = await captureAutomationFailure(this.root, "qishui", step, task.page, row.code,
        task.planRunId ?? task.view.requestId, undefined, task.attemptId,
        /authorization|submitting-release|waiting-review/u.test(task.view.step) ? "layout" : undefined);
      if (shot.screenshotId) task.lastErrorPage = { code: row.code, at: performance.now(), screenshotId: shot.screenshotId };
    });
  }

  private async classicCandidates(task: Task, input: QishuiStudioInput, settings: QishuiStudioSettings,
    page: Page, classicInstrumental: boolean) {
    if (task.originalPair) {
      await this.waitForGenerationTurn(task, "classic");
      await task.checkPlan?.();
      task.guard();
      this.progress(task, "returning-to-create", input.titleA);
      await navigatePlatformPage(page, qishuiCreateUrl, 20_000,
        { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
      const studioGuard = () => {
        task.guard();
        const url = new URL(page.url());
        if (url.origin !== qishuiOrigin || !/^\/studio(?:\/|$)/u.test(url.pathname))
          throw Error("QISHUI_STUDIO_PAGE_CHANGED");
      };
      const generated = await restoreQishuiClassicPair(page, task.originalPair, studioGuard);
      task.generationMode = undefined;
      await task.checkPlan?.();
      studioGuard();
      return { studioGuard, generated };
    }
    this.progress(task, "filling-creation");
    const studioGuard = await prepareQishuiCreation(page, input, settings, task.guard);
    if (await this.waitForGenerationTurn(task, "classic")) {
      this.progress(task, "filling-creation");
      await prepareQishuiCreation(page, input, settings, task.guard);
    }
    this.progress(task, "generating");
    const generated = await generateQishuiCandidate(page, studioGuard, () => this.dispatch(task, "generating"),
      true, () => { task.dispatched = true; },
      async waiting => {
        if (waiting) {
          this.progress(task, "waiting-existing-generation");
          return;
        }
        this.progress(task, "filling-creation");
        // An earlier batch completing can rerender and reset the shared composer.
        await prepareQishuiCreation(page, input, settings, task.guard);
        this.progress(task, "generating");
      }, classicInstrumental, () => { task.generationMode = undefined; }, {
        refreshAfterTimeout: task.planRunId ? async () => {
          task.timeoutScreenshot = await captureAutomationFailure(this.root, "qishui", task.view.step,
            page, "QISHUI_GENERATION_TIMEOUT", task.planRunId ?? task.view.requestId, undefined, task.attemptId);
          try {
            await this.refreshGenerationPage(task, "rechecking-generation-timeout");
          } catch (error) {
            task.guard();
            if (error instanceof Error && error.message === "QISHUI_STUDIO_STOPPED") throw error;
            throw Error("QISHUI_GENERATION_TIMEOUT_RECHECK_FAILED", { cause: error });
          }
        } : undefined,
      });
    studioGuard();
    if (!Array.isArray(generated)) throw Error("QISHUI_GENERATION_AMBIGUOUS");
    task.generationMode = undefined;
    return { studioGuard, generated };
  }

  private async run(task: Task, input: QishuiStudioInput, settings: QishuiStudioSettings,
    open: OpenStudio) {
    await this.withTaskLog(task, async () => {
    try {
      if (task.aiExport?.every(entry => entry.state === "downloaded" || entry.state === "archived")) {
        await this.finishFanqieAiExports(task, input);
        return;
      }
      const planRunId = task.planRunId;
      const entry = planRunId ? this.prepared.get(planRunId) : undefined;
      let page: Page | undefined;
      const studio = task.pages.studio;
      if (studio && !studio.isClosed() && new URL(studio.url()).origin === qishuiOrigin) {
        page = studio;
        task.page = page;
        task.guard();
        // Reset the previous round's form and details in the same owned tab.
        try {
          if (!task.aiExport && !task.originalPair) await navigatePlatformPage(page, input.writingMode === "ai" ? qishuiAiStudioUrl : qishuiCreateUrl, 20_000,
            { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
        } catch (error) {
          task.guard();
          if (!studio.isClosed()) throw error;
          page = undefined;
        }
      } else if (planRunId && entry?.accountId === input.accountId) {
        const ready = await entry.page;
        task.guard();
        if (this.prepared.get(planRunId) === entry) {
          this.prepared.delete(planRunId);
          if (ready && !ready.isClosed()) page = ready;
        }
      }
      page ??= await open(task.guard);
      this.trackPage(task, page);
      task.pages.studio = page;
      if (task.windowMode && task.applyWindowMode) {
        await task.applyWindowMode(page, task.windowMode);
        task.guard();
        if (task.windowMode === "visible") await page.bringToFront();
      }
      if (task.aiExport && task.view.conversationUrl) {
        await navigatePlatformPage(page, task.view.conversationUrl, 20_000,
          { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
        await this.finishFanqieAiExports(task, input, page);
        return;
      }
      if (input.writingMode === "ai") {
        await this.runAi(task, input, page);
        return;
      }
      const classicInstrumental = settings.songType === "instrumental" && input.publication.platform === "qishui";
      const { studioGuard, generated } = await this.classicCandidates(task, input, settings, page, classicInstrumental);
      if (classicInstrumental) {
        const candidate = generated[0];
        task.view = { ...task.view, title: candidate.title, candidateId: candidate.id, alternateTitle: generated[1]?.title,
          alternateCandidateId: generated[1]?.id, sourcePromptTemplateId: settings.promptTemplateId };
        await this.record(task, "classic-instrumental-ready", candidate);
        await this.finishEditorSession(task, page);
        task.guard();
        task.view = { ...task.view, state: "completed", step: "classic-instrumental-ready" };
        return;
      }
      // The library can expose both completed rows before their detail actions are ready.
      await delay(5_000);
      studioGuard();
      if (input.publication.platform === "qishui") {
        const candidate = generated[0];
        const title = input.titleA?.trim() || candidate.title;
        const checkpointCandidate = { id: candidate.id, title };
        this.progress(task, "exporting-for-release", title);
        task.view = { ...task.view, candidateId: candidate.id, alternateTitle: generated[1]?.title };
        await this.record(task, "exporting", checkpointCandidate);
        const exported = await exportQishuiCandidate(page, candidate, title, input, studioGuard,
          step => this.progress(task, step, title));
        if (!exported.projectUrl) throw Error("QISHUI_PROJECT_URL_UNVERIFIED");
        await this.finishProjectLink(task, page, checkpointCandidate, exported.projectUrl);
      } else {
        if (!task.archiveExport || !input.titleA?.trim() || !input.titleB?.trim()) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
        task.view = { ...task.view, title: input.titleA, alternateTitle: input.titleB, step: "exporting-first" };
        task.exportVariant = "A";
        if (!task.originalPair) await this.record(task, "exporting", generated[0]);
        const downloaded: Array<{ file: string; lyrics: string; variant: "A" | "B"; title: string }> = [];
        const warnings: string[] = [];
        try {
          for (let index = 0; index < generated.length; index++) {
            task.guard();
            const candidate = generated[index];
            const title = index === 0 ? input.titleA : input.titleB;
            if (index > 0) {
              this.progress(task, "returning-to-create", title);
              try {
                await navigatePlatformPage(page, qishuiCreateUrl, 20_000,
                  { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
                await waitForQishuiCandidate(page, candidate, studioGuard);
              } catch (error) {
                if (error instanceof Error && /^QISHUI_[A-Z0-9_]{1,70}$/u.test(error.message)) throw error;
                throw Error("QISHUI_EXPORT_RETURN_TO_CREATE_FAILED");
              }
            }
            if (index === 1) {
              task.exportVariant = "B";
              const first = task.exportPage;
              task.exportPage = undefined;
              // The immutable identity is the original pair. Never carry A's image into B.
              await this.record(task, "exporting", generated[0]);
              await finishExportPage(this.root, first?.screenshotId, task.view.requestId);
            }
            this.progress(task, index === 0 ? "exporting-first" : "exporting-second", title);
            const exported = await exportQishuiCandidate(page, candidate, title!, input, studioGuard,
              step => {
                this.progress(task, step, title);
                if (step === "export-in-progress" && !task.exportPage)
                  return this.rememberExportPage(task, page!, generated[0]);
              }, task.guard);
            if (!exported.file) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
            downloaded.push({ file: exported.file, lyrics: exported.lyrics, variant: index === 0 ? "A" : "B", title: title! });
          }
          let archiveFailure: { error: unknown; variant: "A" | "B" } | undefined;
          for (const item of downloaded) {
            task.guard();
            this.progress(task, item.variant === "A" ? "archiving-first" : "archiving-second", item.title);
            try {
              const archived = await task.archiveExport(item.file, item.variant, item.title, item.lyrics);
              if (archived && typeof archived === "object" && "coverWarning" in archived &&
                typeof archived.coverWarning === "string") warnings.push(`${item.variant}:${archived.coverWarning}`);
            }
            catch (error) { archiveFailure ??= { error, variant: item.variant }; }
          }
          if (archiveFailure) {
            const { error, variant } = archiveFailure;
            if (error instanceof Error && /^[A-Z][A-Z0-9_]{1,70}$/u.test(error.message)) throw error;
            throw Error(variant === "A" ? "QISHUI_EXPORT_ARCHIVE_FIRST_FAILED" : "QISHUI_EXPORT_ARCHIVE_SECOND_FAILED");
          }
        } finally {
          await Promise.all(downloaded.map(item => rm(item.file, { force: true }).catch(() => undefined)));
        }
        task.view = { ...task.view, title: input.titleA,
          ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}) };
        // Once both files are safely archived, a metadata checkpoint must not turn a
        // completed download into a failed run. Plan Center receives this completed
        // status immediately after start() returns and can reconcile its own record.
        try {
          await this.record(task, "exported", generated[0]);
          await finishExportPage(this.root, task.exportPage?.screenshotId, task.view.requestId);
          task.exportPage = undefined;
        } catch {
          task.view = { ...task.view, warnings: [...new Set([...(task.view.warnings ?? []), "QISHUI_EXPORT_CHECKPOINT_FAILED"])] };
        }
        await this.finishEditorSession(task, page);
        task.view = { ...task.view, state: "completed", step: "export-complete" };
        return;
      }
    } catch (error) {
      await recordBrowserStep("stage", "error", task.view.step, {
        code: error instanceof Error ? error.message : undefined });
      await this.fail(task, error);
    }
    });
  }

  private aiCheckpointCandidate(candidate: QishuiAiSongCandidate) {
    const digits = BigInt("0x" + createHash("sha256")
      .update(candidate.messageId + ":" + candidate.ordinal).digest("hex").slice(0, 20)).toString();
    return { id: `${candidate.ordinal}_${digits}`, title: candidate.title };
  }

  private async finishProjectLink(task: Task, page: Page, candidate: { id: string; title: string }, projectUrl: string) {
    task.guard();
    task.view = { ...task.view, title: candidate.title, candidateId: candidate.id, projectUrl,
      sourcePromptTemplateId: task.settings.promptTemplateId };
    try { await this.record(task, "exported", candidate); }
    catch {
      task.guard();
      task.view = { ...task.view, warnings: [...new Set([...(task.view.warnings ?? []), "QISHUI_EXPORT_CHECKPOINT_FAILED"])] };
    }
    await this.finishEditorSession(task, page);
    task.guard();
    task.view = { ...task.view, state: "completed", step: "project-link-ready" };
  }

  private async runAi(task: Task, input: QishuiStudioInput, page: Page) {
    if (!input.aiSong || !input.titleA?.trim() || !input.titleB?.trim()) throw Error("QISHUI_AI_INPUT_REQUIRED");
    await navigatePlatformPage(page, qishuiAiStudioUrl, 20_000,
      { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
    this.progress(task, "ai-preparing");
    const candidates = await generateQishuiAiSongs(page, {
      ...input, songType: input.publication.platform === "qishui" ? task.settings.songType : undefined,
    }, task.guard, async () => {
      await this.waitForGenerationTurn(task, "ai");
      await this.dispatch(task, "generating");
      task.dispatched = true;
      this.progress(task, "ai-awaiting-send");
    }, conversationUrl => {
      task.view = { ...task.view, conversationUrl };
    }, () => {
      task.view = { ...task.view, warnings: [...(task.view.warnings ?? []), "QISHUI_AI_MODEL_FALLBACK_AUTO"] };
    }, () => this.progress(task, "ai-generating"));
    task.generationMode = undefined;
    if (input.publication.platform === "qishui") {
      const candidate = this.aiCheckpointCandidate(candidates[0]);
      const conversationAddress = QishuiAiConversationUrlSchema.refine(value =>
        new URL(value).searchParams.get("locate_type") !== "music_project");
      const conversationUrl = await traceBrowserOperation("wait", "ai-read-conversation-url", "current-studio-address", 20_000, async () => {
        try {
          await page.waitForURL(url => conversationAddress.safeParse(url.href).success,
            { waitUntil: "commit", timeout: 20_000 });
        } catch {
          task.guard();
          throw Error("QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
        }
        task.guard();
        const current = conversationAddress.safeParse(page.url());
        if (!current.success) throw Error("QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
        return current.data;
      });
      const [first, second] = candidates;
      task.view = { ...task.view, title: candidate.title, candidateId: candidate.id, alternateTitle: candidates[1].title,
        ...(first.duration && second.duration ? { aiCandidateDurations: [first.duration, second.duration] } : {}),
        conversationUrl, sourcePromptTemplateId: task.settings.promptTemplateId };
      await this.record(task, "conversation-ready", candidate);
      const instrumental = task.settings.songType === "instrumental";
      const source = task.releaseSource;
      const keepConversation = !instrumental && !!source && ("value" in source
        ? source.value.trim() === conversationUrl : ["conversationUrl", "projectUrl"].includes(source.field));
      await this.finishEditorSession(task, page, instrumental, keepConversation);
      task.guard();
      task.view = { ...task.view, state: "completed", step: "ai-conversation-ready" };
      return;
    }
    if (!task.archiveExport) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
    const checkpointCandidate = { ...this.aiCheckpointCandidate(candidates[0]), title: input.titleA.trim() };
    task.view = { ...task.view, title: checkpointCandidate.title, candidateId: checkpointCandidate.id, alternateTitle: candidates[1].title };
    if (input.publication.platform === "fanqie") {
      if (!task.view.conversationUrl) throw Error("QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
      task.aiExport = QishuiAiExportSchema.parse([
        { candidate: candidates[0], title: input.titleA.trim(), state: "missing" },
        { candidate: candidates[1], title: input.titleB.trim(), state: "missing" },
      ]);
      try { await this.record(task, "exporting", checkpointCandidate); }
      catch (error) { task.aiExport = undefined; throw error; }
      await this.finishFanqieAiExports(task, input, page);
      return;
    }
    await this.record(task, "exporting", checkpointCandidate);
    const downloaded: { file: string; lyrics: string; title: string; variant: "A" | "B" }[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        task.guard();
        const title = index === 0 ? input.titleA.trim() : input.titleB.trim();
        this.progress(task, index === 0 ? "ai-exporting-first" : "ai-exporting-second", title);
        const result = await exportQishuiAiSong(page, candidates[index]!, {
          title, exportMode: input.exportMode, masteringStyle: input.masteringStyle, destination: "download",
          ...(task.view.conversationUrl ? { conversationUrl: task.view.conversationUrl } : {}),
        }, task.guard);
        if (!result.file) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
        downloaded.push({ file: result.file, lyrics: result.lyrics, title, variant: index === 0 ? "A" : "B" });
        if (!result.lyrics.trim()) throw Error("QISHUI_ARCHIVE_LYRICS_REQUIRED");
      }
      for (const { file, title, lyrics, variant } of downloaded) {
        this.progress(task, variant === "A" ? "archiving-first" : "archiving-second", title);
        const archived = await task.archiveExport(file, variant, title, lyrics);
        if (archived && typeof archived === "object" && "coverWarning" in archived &&
          typeof archived.coverWarning === "string") throw Error(archived.coverWarning);
      }
      task.view = { ...task.view, title: checkpointCandidate.title };
      try { await this.record(task, "exported", checkpointCandidate); }
      catch { task.view = { ...task.view, warnings: [...new Set([...(task.view.warnings ?? []), "QISHUI_EXPORT_CHECKPOINT_FAILED"])] }; }
      await this.finishEditorSession(task, page);
      task.view = { ...task.view, state: "completed", step: "export-complete" };
    } finally {
      await Promise.all(downloaded.map(({ file }) => rm(file, { force: true }).catch(() => undefined)));
    }
  }

  private async exportFile(task: Task, token: string, extension: string) {
    let folder = this.root;
    for (const name of ["staging", "qishui-exports", task.settings.accountId, task.view.requestId]) {
      folder = path.join(folder, name);
      await mkdir(folder).catch(error => { if (error?.code !== "EEXIST") throw error; });
      const stat = await lstat(folder);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("QISHUI_AI_EXPORT_STAGING_INVALID");
    }
    return path.join(folder, `${token}.${extension}`);
  }

  private async exportDigest(file: string) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > 250 * 1024 * 1024)
      throw Error("QISHUI_AI_EXPORT_STAGING_INVALID");
    const hash = createHash("sha256");
    for await (const part of createReadStream(file)) hash.update(part);
    return hash.digest("hex");
  }

  private async finishFanqieAiExports(task: Task, input: QishuiStudioInput, page?: Page) {
    const batch = task.aiExport;
    if (!batch || !task.archiveExport) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
    const snapshot = () => { task.view = { ...task.view, exportProgress: [batch[0].state, batch[1].state] }; };
    const checkpoint = { id: this.aiCheckpointCandidate(batch[0].candidate).id, title: batch[0].title };
    const save = async () => { await this.record(task, "exporting", checkpoint); snapshot(); };
    const verifiedFile = async (entry: QishuiAiExport[number]) => {
      if (entry.state !== "downloaded" || !entry.artifact) throw Error("QISHUI_AI_EXPORT_STAGING_INVALID");
      const file = await this.exportFile(task, entry.artifact.token, entry.artifact.extension);
      if (await this.exportDigest(file) !== entry.artifact.sha256) throw Error("QISHUI_AI_EXPORT_STAGING_INVALID");
      return file;
    };
    snapshot();
    for (const entry of batch) if (entry.state === "downloaded") await verifiedFile(entry);
    for (const [index, entry] of batch.entries()) {
      task.guard();
      if (entry.state !== "missing") continue;
      if (!page) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
      this.progress(task, index === 0 ? "ai-exporting-first" : "ai-exporting-second", entry.title);
      const result = await exportQishuiAiSong(page, entry.candidate, {
        title: entry.title, exportMode: input.exportMode, masteringStyle: input.masteringStyle, destination: "download",
        originalTitles: [batch[0].candidate.title, batch[1].candidate.title],
        ...(batch[0].candidate.duration && batch[1].candidate.duration
          ? { originalDurations: [batch[0].candidate.duration, batch[1].candidate.duration] as const } : {}),
        ...(task.view.conversationUrl ? { conversationUrl: task.view.conversationUrl } : {}),
      }, task.guard, async () => {
        await task.checkPlan?.();
        entry.state = "requested";
        await save();
      });
      if (!result.file) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
      try {
        if (!result.lyrics.trim()) throw Error("QISHUI_ARCHIVE_LYRICS_REQUIRED");
        const extension = path.extname(result.file).slice(1).toLowerCase();
        if (!["mp3", "wav", "m4a", "flac", "aac", "ogg"].includes(extension)) throw Error("QISHUI_AI_EXPORT_STAGING_INVALID");
        const token = randomUUID();
        const file = await this.exportFile(task, token, extension);
        await copyFile(result.file, file, constants.COPYFILE_EXCL);
        entry.artifact = { token, extension: extension as NonNullable<typeof entry.artifact>["extension"],
          sha256: await this.exportDigest(file), lyrics: result.lyrics };
        entry.state = "downloaded";
        try { await save(); }
        catch (error) { entry.state = "requested"; delete entry.artifact; throw error; }
      } finally { await rm(result.file, { force: true }).catch(() => undefined); }
    }
    // Validate both files before handing either version to the destination.
    const files = await Promise.all(batch.map(entry => entry.state === "archived" ? undefined : verifiedFile(entry)));
    for (const [index, entry] of batch.entries()) {
      const file = files[index];
      if (!file || !entry.artifact) continue;
      await task.checkPlan?.();
      this.progress(task, index === 0 ? "archiving-first" : "archiving-second", entry.title);
      entry.state = "archiving";
      await save();
      const archived = await task.archiveExport(file, index === 0 ? "A" : "B", entry.title, entry.artifact.lyrics);
      if (archived && typeof archived === "object" && "coverWarning" in archived &&
        typeof archived.coverWarning === "string") throw Error(archived.coverWarning);
      entry.state = "archived";
      try { await save(); } catch (error) { entry.state = "archiving"; throw error; }
      await rm(file, { force: true }).catch(() => undefined);
    }
    await this.record(task, "exported", checkpoint);
    if (page) await this.finishEditorSession(task, page);
    task.view = { ...task.view, title: checkpoint.title, state: "completed", step: "export-complete" };
  }

  releaseConversation(source: QishuiStudioRun, conversationUrl: string, settings: QishuiStudioSettings,
    workspace: () => void, open: OpenStudio, openRelease?: OpenQishuiStudioRelease, plan?: QishuiPlanExecution,
    releaseLyrics = plan?.releaseLyrics, publicationAccountId?: string, confirmAuthorization?: true) {
    const link = QishuiStudioJumpUrlSchema.parse(conversationUrl);
    const project = QishuiProjectUrlSchema.safeParse(link).success;
    const ready = source.step === (project ? "project-link-ready" : "ai-conversation-ready") && source.state === "completed";
    const resume = !plan && !project && source.releaseCanResume === true;
    if ((!ready && !resume) || (project ? source.projectUrl !== link : source.conversationUrl !== link) ||
      !source.title || !source.candidateId)
      throw Error("QISHUI_CANDIDATE_UNAVAILABLE");
    return this.startRelease(source, link, settings, workspace, open, openRelease, {
      plan, releaseLyrics, publicationAccountId, resume, confirmAuthorization, writingMode: project ? "classic" : "ai",
    });
  }

  releaseProject(input: QishuiProjectReleaseInput, settings: QishuiStudioSettings, workspace: () => void,
    open: OpenStudio, openRelease?: OpenQishuiStudioRelease) {
    return this.startRelease({ requestId: randomUUID(), state: "running", step: "opening-release", projectUrl: input.projectUrl },
      input.projectUrl, settings, workspace, open, openRelease, { ...input, manualProject: true });
  }

  releaseClassicInstrumental(source: QishuiStudioRun, settings: QishuiStudioSettings, workspace: () => void,
    open: OpenStudio, openRelease: OpenQishuiStudioRelease | undefined,
    options: { plan?: QishuiPlanExecution; publicationAccountId?: string; confirmAuthorization?: true; releaseLyrics?: string }) {
    if (source.state !== "completed" || source.step !== "classic-instrumental-ready" || !source.title || !source.candidateId)
      throw Error("QISHUI_CANDIDATE_UNAVAILABLE");
    return this.startRelease(source, qishuiCreateUrl, settings, workspace, open, openRelease, {
      ...options, writingMode: "classic", releaseLyrics: options.releaseLyrics ?? options.plan?.releaseLyrics,
    });
  }

  private startRelease(source: QishuiStudioRun, link: string, settings: QishuiStudioSettings,
    workspace: () => void, open: OpenStudio, openRelease: OpenQishuiStudioRelease | undefined, options: {
      plan?: QishuiPlanExecution; manualProject?: true; resume?: boolean; releaseLyrics?: string; confirmAuthorization?: true;
      publicationAccountId?: string; writingMode: "classic" | "ai";
    }) {
    const { requestId, candidateId } = source;
    const { plan, manualProject, resume, releaseLyrics, publicationAccountId, writingMode } = options;
    const project = QishuiProjectUrlSchema.safeParse(link).success;
    const classicInstrumental = source.step === "classic-instrumental-ready";
    const key = taskKey(settings.accountId, plan?.runId);
    const previous = this.tasks.get(key);
    const owner = this.findTask(settings.accountId, requestId);
    if (owner && owner !== previous) throw Error("QISHUI_STUDIO_BUSY");
    this.checkAdmission(settings.accountId, plan?.runId);
    const studio = previous?.view.requestId === requestId && previous.planRunId === plan?.runId ? previous.pages.studio : undefined;
    const task: Task = {
      view: { ...source, state: "running", step: "opening-release" },
      settings: { ...settings, promptTemplateId: source.sourcePromptTemplateId ?? null },
      pages: { accountId: settings.accountId, tabs: new Set() },
      guard: () => {
        workspace();
        if (task.stopped) throw Error("QISHUI_STUDIO_STOPPED");
      },
      stopped: false, dispatched: false, authorizing: false,
      publication: { platform: "qishui", ...(publicationAccountId ? { accountId: publicationAccountId } : {}) },
      planRunId: plan?.runId, attemptId: plan?.attemptId, checkPlan: plan?.check, promptEngine: plan?.promptEngine, releaseLyrics, manualProject,
      releaseParameters: { publicationAccountId, writingMode },
    };
    this.tasks.set(key, task);
    const prepare = async (alternate?: Task["alternateCandidate"]) => {
      this.progress(task, "opening-release");
      await task.checkPlan?.();
      const editor = task.pages.studio ?? studio;
      const page = editor && !editor.isClosed() ? editor : await open(task.guard);
      this.trackPage(task, page);
      task.pages.studio = page;
      if (!alternate && writingMode === "ai" && page === studio && page.url() === link) {
        await recordBrowserStep("wait", "ok", "release-reuse-live-conversation", { target: "original-conversation-tab" });
      } else {
        await traceBrowserOperation("wait", "release-open-jump-link", "saved-studio-jump-link", 90_000, async () => {
          await navigatePlatformPage(page, link, 20_000, { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
          if (project || classicInstrumental || task.settings.songType === "instrumental")
            await page.waitForLoadState("load", { timeout: 70_000 });
        });
      }
      await waitForQishuiLoginRecovery(page, task.guard, "QISHUI_STUDIO_LOGIN_REQUIRED");
      const requested = new URL(link);
      const projectId = qishuiProjectIdFromUrl(link);
      const conversationGuard = () => {
        task.guard();
        const current = new URL(page.url());
        if (classicInstrumental && current.origin === requested.origin &&
            current.pathname.replace(/\/$/u, "") === requested.pathname) return;
        const currentLink = project ? QishuiProjectUrlSchema : QishuiAiConversationUrlSchema;
        if (!currentLink.safeParse(current.href).success ||
            current.pathname.replace(/\/$/u, "") !== requested.pathname.replace(/\/$/u, "") ||
            current.searchParams.get("session_id") !== requested.searchParams.get("session_id") ||
            project && qishuiProjectIdFromUrl(current.href) !== projectId)
          throw Error(project ? "QISHUI_PROJECT_URL_UNVERIFIED" : "QISHUI_AI_CONVERSATION_URL_UNVERIFIED");
      };
      const beforeRequest = async (title: string) => {
        await task.checkPlan?.();
        conversationGuard();
        if (manualProject) {
          this.progress(task, "export-requesting-release-link", title);
          await this.record(task, "exported");
        }
        if (!resume && !alternate) await this.record(task, "releasing");
        task.dispatched = true;
      };
      let entry = page;
      let directReleaseUrl: string | undefined;
      let title = source.title ?? "";
      if (classicInstrumental) {
        if (!candidateId) throw Error("QISHUI_CANDIDATE_UNAVAILABLE");
        if (alternate) {
          const [, second] = await restoreQishuiClassicPair(page, {
            candidateId, title, alternateTitle: alternate.title,
          }, conversationGuard);
          if (second.id !== alternate.id) throw Error("QISHUI_RELEASE_ALTERNATE_CANDIDATE_UNAVAILABLE");
          title = second.title;
        } else if (source.alternateCandidateId && source.alternateTitle) {
          task.alternateCandidate = { id: source.alternateCandidateId, title: source.alternateTitle };
        } else if (source.alternateTitle) {
          const sibling = await findAlternateQishuiCandidate(page, { id: candidateId, title }, conversationGuard);
          if (sibling && sibling.title === source.alternateTitle && sibling.id !== candidateId)
            task.alternateCandidate = sibling;
        }
        entry = await openQishuiCandidateRelease(page, { id: alternate?.id ?? candidateId, title }, conversationGuard, task.guard,
          popup => this.trackPage(task, popup), () => beforeRequest(title));
      } else if (project) {
        const result = await openQishuiProjectReleaseLink(page, source.title, conversationGuard, async title => {
          this.progress(task, "export-requesting-release-link");
          await beforeRequest(title);
        });
        title = result.title;
        task.view = { ...task.view, releaseUrl: result.url };
        await this.record(task, "releasing");
        if (openRelease) {
          // The completed project reply already supplies the verified address.
          conversationGuard();
          directReleaseUrl = result.url;
        } else {
          entry = await openQishuiReleaseFromButton(page, result.link, title, conversationGuard, task.guard,
            popup => this.trackPage(task, popup), result.url);
        }
      } else {
        const savedPair = !alternate && candidateId?.startsWith("0_") && source.alternateTitle
          ? [title, source.alternateTitle] as const : undefined;
        if (alternate) title = alternate.title;
        this.progress(task, "ai-locating-release-song");
        const releaseEntry = await openQishuiAiReleaseEntry(page, candidate =>
          this.aiCheckpointCandidate(candidate).id === (alternate?.id ?? candidateId) && sameQishuiAiSongTitle(candidate.title, title) &&
          (!alternate?.duration || candidate.duration === alternate.duration), conversationGuard,
          { savedPair, savedDurations: source.aiCandidateDurations,
            onCandidateLocated: () => this.progress(task, "ai-waiting-release-detail") });
        if (releaseEntry.alternate) task.alternateCandidate = {
          ...this.aiCheckpointCandidate(releaseEntry.alternate), duration: releaseEntry.alternate.duration,
        };
        title = releaseEntry.title;
        task.officialReleaseTitle = title;
        entry = await openQishuiReleaseFromButton(page, releaseEntry.button, title,
          conversationGuard, task.guard, popup => this.trackPage(task, popup), undefined, {
            verifyAiDetail: releaseEntry.verifyTarget,
            beforeClick: async () => {
              this.progress(task, "opening-release");
              await beforeRequest(title);
            },
          });
      }
      const releaseUrl = directReleaseUrl ?? entry.url();
      const release = openRelease ? await traceBrowserOperation("wait", "release-open-publisher-window", "editor-owned-browser",
        30_000, () => openRelease(releaseUrl, task.guard, page))
        : entry === page ? await openRelatedBrowserWindow(page) : entry;
      markQishuiStudioPage(release);
      this.trackPage(task, release);
      if (release !== entry && !directReleaseUrl) {
        if (!openRelease) {
          if (release.context() === entry.context() && release.url() === "about:blank")
            await restoreQishuiSessionStorage(release, await readQishuiSessionStorage(entry));
          await navigatePlatformPage(release, releaseUrl, 20_000, { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
        }
        if (entry === page) {
          await navigatePlatformPage(page, link, 20_000, { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard })
            .catch(() => task.guard());
        } else if (!entry.isClosed()) await entry.close();
      }
      const terms = await prepareQishuiAuthorization(release, title, task.settings, task.guard,
        step => this.progress(task, step), !!task.planRunId && !alternate, task.releaseLyrics);
      task.view = { ...task.view, state: "authorization", step: "reviewing-authorization", terms };
    };
    if (!project && source.alternateTitle) task.prepareAlternate = prepare;
    void this.withTaskLog(task, async () => {
      try {
        await prepare();
        if (plan?.releaseSource || options.confirmAuthorization === true) this.authorize(task.settings.accountId, requestId);
      } catch (error) {
        await this.fail(task, error);
      }
    });
    return task.view;
  }

  async releaseCandidate(accountId: string, requestId: string, candidate: { id: string; title: string },
    settings: QishuiStudioSettings, workspace: () => void, open: OpenStudio,
    windowMode?: AutomationBrowserMode,
    applyWindowMode?: (page: Page, mode: AutomationBrowserMode) => Promise<void>, plan?: QishuiPlanExecution,
    releaseLyrics = plan?.releaseLyrics) {
    const key = taskKey(accountId, plan?.runId);
    let task = this.tasks.get(key);
    const owner = this.findTask(accountId, requestId);
    if (owner && owner !== task) throw Error("QISHUI_STUDIO_BUSY");
    this.checkAdmission(accountId, plan?.runId);
    if (task?.view.requestId === requestId) {
      if (task.view.state !== "candidate_ready" || task.view.candidateId !== candidate.id || task.view.title !== candidate.title)
        throw Error("QISHUI_STUDIO_RUN_CHANGED");
    } else {
      task = {
        view: { requestId, state: "candidate_ready", step: "candidate-ready", title: candidate.title, candidateId: candidate.id },
        settings, pages: { accountId, tabs: new Set<Page>() }, guard: () => {
          workspace();
          if (task?.stopped) throw Error("QISHUI_STUDIO_STOPPED");
        },
        stopped: false, dispatched: true, authorizing: false, windowMode, applyWindowMode,
        planRunId: plan?.runId, attemptId: plan?.attemptId, checkPlan: plan?.check, promptEngine: plan?.promptEngine,
        publication: { platform: "qishui" },
      };
      this.tasks.set(key, task);
    }
    if (task.view.state !== "candidate_ready") throw Error("QISHUI_STUDIO_RUN_CHANGED");
    task.releaseLyrics = releaseLyrics ?? task.releaseLyrics;
    task.view = { ...task.view, state: "running", step: "opening-release" };
    void this.withTaskLog(task, () => this.resumeCandidateRelease(task, candidate, open));
    return task.view;
  }

  private async resumeCandidateRelease(task: Task, candidate: { id: string; title: string }, open: OpenStudio) {
    try {
      if (!task.page || task.page.isClosed()) {
        const page = await open(task.guard);
        this.trackPage(task, page);
        task.pages.studio = page;
        if (task.windowMode && task.applyWindowMode) {
          await task.applyWindowMode(page, task.windowMode);
          task.guard();
          if (task.windowMode === "visible") await page.bringToFront();
        }
      }
      task.prepareAlternate = async alternate => {
        const studio = task.pages.studio;
        if (!studio || studio.isClosed()) throw Error("QISHUI_WINDOW_REQUIRED");
        await navigatePlatformPage(studio, qishuiCreateUrl, 20_000,
          { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
        await waitForQishuiCandidate(studio, alternate, task.guard);
        this.trackPage(task, studio);
        await this.continueRelease(task, alternate);
      };
      await this.continueRelease(task, candidate);
      if (task.planRunId) this.authorize(task.settings.accountId, task.view.requestId);
    } catch (error) {
      await this.fail(task, error);
    }
  }

  private async continueRelease(task: Task, candidate: { id: string; title: string }) {
    const studio = task.pages.studio;
    if (!studio || studio.isClosed()) throw Error("QISHUI_WINDOW_REQUIRED");
    if (!task.cutoffCandidateId) task.alternateCandidate ??= await findAlternateQishuiCandidate(studio, candidate, task.guard);
    let selected = candidate;
    for (let attempt = 0; attempt < 2; attempt++) {
      task.guard();
      if (!task.cutoffCandidateId) await this.record(task, "releasing");
      this.progress(task, "opening-release", selected.title);
      task.view = { ...task.view, title: selected.title, candidateId: selected.id };
      const release = await openQishuiCandidateRelease(studio, selected, task.guard, task.guard,
        popup => this.trackPage(task, popup));
      this.trackPage(task, release);
      try {
        const terms = await prepareQishuiAuthorization(release, selected.title, task.settings, task.guard,
          step => this.progress(task, step), !!task.planRunId && !task.cutoffCandidateId, task.releaseLyrics);
        task.view = { ...task.view, state: "authorization", step: "reviewing-authorization", terms,
          title: selected.title, candidateId: selected.id };
        return;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "QISHUI_RELEASE_AUDIO_CUTOFF" || attempt > 0 || task.cutoffCandidateId)
          throw error;
        const alternate = task.alternateCandidate ?? await findAlternateQishuiCandidate(studio, selected, task.guard);
        if (!alternate || alternate.id === selected.id) throw Error("QISHUI_RELEASE_ALTERNATE_CANDIDATE_UNAVAILABLE");
        if (release !== studio && !release.isClosed()) await release.close();
        task.prepareAlternate = undefined;
        task.alternateCandidate = undefined;
        this.progress(task, "returning-to-create", alternate.title);
        await navigatePlatformPage(studio, qishuiCreateUrl, 20_000,
          { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
        await waitForQishuiCandidate(studio, alternate, task.guard);
        this.trackPage(task, studio);
        selected = alternate;
      }
    }
  }

  stop(accountId: string, requestId: string) {
    const task = this.requireTask(accountId, requestId);
    if (task.authorizing) throw Error("QISHUI_STUDIO_BUSY");
    if (task.view.state === "running" || task.view.state === "authorization") {
      task.stopped = true;
      if (task.view.state === "authorization") this.stopped(task);
    }
    return task.view;
  }

  stopPlan(runId: string) {
    const prepared = this.prepared.get(runId);
    if (prepared) this.closePrepared(runId, prepared);
    for (const task of this.tasks.values()) {
      if (task.planRunId !== runId) continue;
      if (task.authorizing) return false;
      this.stop(task.settings.accountId, task.view.requestId);
    }
    return true;
  }

  invalidate() {
    for (const [runId, entry] of this.prepared) this.closePrepared(runId, entry);
    for (const task of this.tasks.values()) task.stopped = true;
    this.tasks.clear();
    this.stoppedReceipts.clear();
    this.planPages.clear();
  }

  async openRun(accountId: string, requestId: string) {
    const { page } = this.requireTask(accountId, requestId);
    if (!page || page.isClosed() || new URL(page.url()).origin !== qishuiOrigin)
      throw Error("QISHUI_WINDOW_REQUIRED");
    await setQishuiWindowMode(page, "visible");
    await page.bringToFront();
  }

  authorize(accountId: string, requestId: string) {
    const task = this.requireTask(accountId, requestId);
    const { terms } = task.view;
    const title = task.officialReleaseTitle ?? task.view.title;
    const { page } = task;
    if (task.view.state !== "authorization" || !title || !terms || !page || page.isClosed())
      throw Error("QISHUI_AUTHORIZATION_UNVERIFIED");
    task.guard();
    task.authorizing = true;
    task.view = { ...task.view, state: "running", step: "submitting-release", terms: undefined };
    void this.withTaskLog(task, async () => {
      try {
        markBrowserStage("submitting-release");
        await task.checkPlan?.();
        await authorizeQishuiRelease(page, title, terms, task.settings, task.guard, async () => {
          await this.dispatch(task, "submitting");
          task.dispatched = true;
          this.progress(task, "waiting-review");
        });
        await this.record(task, "reviewing");
        if (task.view.releaseUrl && !task.view.projectUrl) {
          const studio = task.pages.studio;
          await this.finishEditorSession(task, studio && !studio.isClosed() ? studio : page);
        } else if (task.planRunId && page !== task.pages.studio) {
          await this.closePages([page]);
          task.page = task.pages.studio;
        }
        task.view = { ...task.view, state: "completed", step: "in-review" };
        markBrowserStage("in-review");
        if (!task.planRunId && (!task.view.releaseUrl || task.view.projectUrl)) await this.closePages(task.pages.tabs);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "QISHUI_RELEASE_SUBMITTED_AUDIO_CUTOFF" ||
            !task.prepareAlternate || task.cutoffCandidateId) {
          await this.fail(task, error);
          return;
        }
        try {
          // The traced receipt wait has captured the rejected form before we leave it.
          const first = task.view.candidateId;
          const second = task.alternateCandidate;
          if (!first || !second || first === second.id) throw Error("QISHUI_RELEASE_ALTERNATE_CANDIDATE_UNAVAILABLE");
          await task.checkPlan?.();
          task.guard();
          task.cutoffCandidateId = first;
          task.dispatched = false;
          task.officialReleaseTitle = undefined;
          task.view = { ...task.view, title: second.title, candidateId: second.id, alternateTitle: undefined, alternateCandidateId: undefined,
            aiCandidateDurations: undefined, releaseUrl: undefined, releaseCanResume: undefined };
          // Persist the handoff before navigating. Recovery must never offer the rejected A again.
          await this.record(task, "releasing");
          this.progress(task, "returning-to-create");
          if (page !== task.pages.studio) await this.closePages([page]);
          await task.prepareAlternate(second);
        } catch (switchError) {
          await this.fail(task, switchError);
          return;
        }
      } finally {
        task.authorizing = false;
      }
      if (task.planRunId && task.view.state === "authorization") this.authorize(accountId, requestId);
    });
    return task.view;
  }

  private requireTask(accountId: string, requestId: string) {
    const task = this.findTask(accountId, requestId);
    if (!task) throw Error("QISHUI_STUDIO_RUN_CHANGED");
    return task;
  }

  private record(task: Task, phase: QishuiStudioCheckpoint["phase"], candidate?: { id: string; title: string }) {
    task.guard();
    return this.checkpoint({ accountId: task.settings.accountId, requestId: task.view.requestId,
      promptTemplateId: task.settings.promptTemplateId, promptEngine: task.promptEngine,
      phase, title: candidate?.title ?? task.view.title, candidateId: candidate?.id ?? task.view.candidateId,
      releaseUrl: task.view.releaseUrl, projectUrl: task.view.projectUrl,
      conversationUrl: task.view.conversationUrl, alternateTitle: task.view.alternateTitle,
      ...(phase === "classic-instrumental-ready" && task.view.alternateCandidateId
        ? { alternateCandidateId: task.view.alternateCandidateId } : {}),
      ...(phase === "submitting" && task.prepareAlternate && !task.cutoffCandidateId && task.alternateCandidate
        ? { alternateCandidateId: task.alternateCandidate.id, alternateTitle: task.alternateCandidate.title } : {}),
      ...(task.cutoffCandidateId ? { cutoffCandidateId: task.cutoffCandidateId } : {}),
      ...(phase === "exporting" && task.exportVariant ? { exportVariant: task.exportVariant,
        exportScreenshotId: task.exportPage?.screenshotId, exportScreenshotReason: task.exportPage?.screenshotReason } : {}),
      ...(task.aiExport ? { aiExport: task.aiExport } : {}),
      ...(task.view.aiCandidateDurations ? { aiCandidateDurations: [...task.view.aiCandidateDurations] } : {}),
      publication: task.publication,
      ...(task.manualProject ? { manualProject: true } : {}),
      at: new Date().toISOString() });
  }

  private async rememberExportPage(task: Task, page: Page, pair: { id: string; title: string }) {
    const evidence = await saveExportPage(this.root, page, task.view.requestId, task.view.step);
    task.exportPage = evidence;
    try {
      await this.record(task, "exporting", pair);
    } catch {
      // The export is already dispatched. A diagnostics write cannot justify resubmission.
      await recordBrowserStep("wait", "error", "export-page-checkpoint", { code: "QISHUI_EXPORT_CHECKPOINT_FAILED" });
    }
    task.guard();
  }

  private async dispatch(task: Task, phase: "generating" | "submitting") {
    task.guard();
    await task.checkPlan?.();
    task.guard();
    await this.record(task, phase);
    task.guard();
  }

  private progress(task: Task, step: string, title = task.view.title) {
    task.guard();
    task.view = { ...task.view, state: "running", step, title };
    markBrowserStage(step);
  }

  private stopped(task: Task) {
    task.pages.studio = undefined;
    task.view = { ...task.view, state: "stopped", terms: undefined };
  }

  private async refreshGenerationPage(task: Task, step: string) {
    await task.checkPlan?.();
    this.progress(task, step);
    const page = task.pages.studio;
    if (!page || page.isClosed()) throw Error("QISHUI_WINDOW_REQUIRED");
    const original = new URL(page.url());
    if (original.origin !== qishuiOrigin || !/^\/studio(?:\/|$)/u.test(original.pathname))
      throw Error("QISHUI_STUDIO_PAGE_CHANGED");
    const response = await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
    task.guard();
    const current = new URL(page.url());
    if (!response?.ok() || current.origin !== original.origin || current.pathname !== original.pathname)
      throw Error("QISHUI_STUDIO_PAGE_CHANGED");
  }

  private async fail(task: Task, error: unknown) {
    if (task.stopped) {
      this.stopped(task);
      return;
    }
    const errorMessage = error instanceof Error ? error.message : "";
    const message = /^export-download(?:ing|-retrying-\d+)$/u.test(task.view.step) && errorMessage === "QISHUI_STUDIO_PAGE_CHANGED"
      ? "QISHUI_EXPORT_DOWNLOAD_SOURCE_UNVERIFIED" : errorMessage;
    const reason = /^(?:QISHUI_[A-Z0-9_]{1,70}|WORKSPACE_CHANGED|FFPROBE_MISSING|DOWNLOAD_[A-Z0-9_]{1,70}|IMAGE_[A-Z0-9_]{1,70}|HTTP_[A-Z0-9_]{1,70}|PUBLICATION_[A-Z0-9_]{1,70})$/u.test(message)
      ? message
      : task.view.step === "archiving-first" ? "QISHUI_EXPORT_ARCHIVE_FIRST_FAILED"
        : task.view.step === "archiving-second" ? "QISHUI_EXPORT_ARCHIVE_SECOND_FAILED"
          : "QISHUI_STUDIO_CONTROL_CHANGED";
    const recent = task.lastErrorPage;
    const captured = recent?.code === reason && performance.now() - recent.at < 1_000 ? recent : undefined;
    const originalTimeout = reason === qishuiGenerationRetryableTimeout || reason === "QISHUI_GENERATION_TIMEOUT_RECHECK_FAILED";
    let { screenshotId, screenshotReason }: Pick<QishuiStudioRun, "screenshotId" | "screenshotReason"> = (originalTimeout ? task.timeoutScreenshot : captured) ??
      await captureAutomationFailure(this.root, "qishui", task.view.step,
        task.page && !task.page.isClosed() ? task.page : task.pages.studio, reason,
        task.planRunId ?? task.view.requestId, error, task.attemptId,
        /authorization|submitting-release|waiting-review/u.test(task.view.step) ? "layout" : undefined);
    if (task.exportPage?.screenshotId) {
      const useProgress = !screenshotId && screenshotReason !== "private-page";
      await finishExportPage(this.root, task.exportPage.screenshotId, task.view.requestId, useProgress
        ? { code: reason, runId: task.planRunId, attemptId: task.attemptId } : undefined);
      if (useProgress) {
        screenshotId = task.exportPage.screenshotId;
        screenshotReason = undefined;
      }
    }
    let retryReason = reason;
    let refreshed = false;
    if (task.planRunId && reason === qishuiGenerationRetryableRejection) {
      try {
        await this.refreshGenerationPage(task, "refreshing-after-rejection");
        refreshed = true;
      } catch {
        retryReason = "QISHUI_GENERATION_RETRY_REFRESH_FAILED";
      }
    }
    if (task.stopped) {
      this.stopped(task);
      return;
    }
    // Retain the original studio tab for retries that can continue from it.
    if (!refreshed && reason !== qishuiReleaseRetryableCutoff && reason !== qishuiGenerationRetryableTimeout &&
        (task.dispatched || !canRetryQishuiAiRelease(reason, task.view.step))) task.pages.studio = undefined;
    const definitiveRejection = reason === "QISHUI_RELEASE_SUBMITTED_AUDIO_CUTOFF" ||
      reason === "QISHUI_RELEASE_ALTERNATE_CANDIDATE_UNAVAILABLE" ||
      reason === qishuiGenerationRetryableRejection || reason === qishuiReleaseRetryableCutoff ||
      reason === qishuiReleaseWorkInfoFailed && !task.authorizing ||
      reason === "QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED" || reason === "QISHUI_GENERATION_REJECTED" ||
      reason === "QISHUI_EXPORT_RETRY_EXHAUSTED" || reason === "QISHUI_AI_CONVERSATION_QUOTA_REACHED";
    const archiveFailed = ["archiving-first", "archiving-second"].includes(task.view.step) || reason === "QISHUI_ARCHIVE_LYRICS_REQUIRED";
    const downloadFailed = reason.startsWith("QISHUI_EXPORT_DOWNLOAD_");
    if (task.aiExport) {
      task.view = { ...task.view, state: "unknown", step: "ai-export-review", reason: qishuiAiExportReview,
        exportIssue: retryReason, exportProgress: [task.aiExport[0].state, task.aiExport[1].state],
        exportCanResume: qishuiAiExportCanResume(task.aiExport), screenshotId, screenshotReason };
      return;
    }
    task.view = { ...task.view, state: task.dispatched && !definitiveRejection && !archiveFailed && !downloadFailed ? "unknown" : "failed",
      terms: undefined, reason: retryReason, screenshotId, screenshotReason };
    if (task.releaseParameters) try {
      task.guard();
      const { requestId, title, step, projectUrl, conversationUrl } = task.view;
      await this.saveReleaseFailure({ ...task.releaseParameters, requestId, title, step, projectUrl, conversationUrl,
        accountId: task.settings.accountId, releaseLyrics: task.releaseLyrics, reason: retryReason, screenshotId, screenshotReason,
        at: new Date().toISOString() });
    } catch { /* The original run and diagnostic remain visible if history cannot be saved. */ }
  }
}
