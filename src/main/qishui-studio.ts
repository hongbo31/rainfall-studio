import type { Page } from "playwright-core";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { AutomationBrowserMode } from "../shared/automation-browser";
import type { QishuiStudioCheckpoint, QishuiStudioInput, QishuiStudioRun, QishuiStudioSettings } from "../shared/qishui";
import { captureAutomationFailure } from "./automation-diagnostics";
import { markBrowserStage, recordBrowserStep, withBrowserStepLog } from "./browser-step-log";
import { navigatePlatformPage } from "./browser-navigation";
import { setQishuiWindowMode } from "./qishui-browser-window";
import { qishuiAiStudioUrl, qishuiCanvasRetryReasons, qishuiCreateUrl, qishuiGenerationRetryableRejection,
  qishuiOrigin, qishuiReleaseRetryableCutoff } from "../shared/qishui";
import { exportQishuiAiSong, generateQishuiAiSongs, readQishuiAiSongLyrics,
  type QishuiAiSongCandidate } from "./qishui-ai-song-page";
import { authorizeQishuiRelease, deleteQishuiUntitledProjects, findAlternateQishuiCandidate, generateQishuiCandidate, openQishuiCandidateRelease,
  exportQishuiCandidate, prepareQishuiAuthorization, prepareQishuiCreation } from "./qishui-studio-page";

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
  planRunId?: string;
  windowMode?: AutomationBrowserMode;
  applyWindowMode?: (page: Page, mode: AutomationBrowserMode) => Promise<void>;
  promptEngine?: string;
  checkPlan?: () => Promise<void>;
  publication: QishuiStudioInput["publication"];
  alternateCandidate?: { id: string; title: string };
  archiveExport?: (file: string, variant: "A" | "B", title: string, lyrics: string) => Promise<unknown>;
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
type PreparedStudio = { runId: string; stopped: boolean; page: Promise<Page | undefined> };
export type QishuiPlanExecution = { runId: string; check: () => Promise<void>; promptEngine?: string };

export class QishuiStudio {
  private readonly tasks = new Map<string, Task>();
  private readonly prepared = new Map<string, PreparedStudio>();
  private readonly planPages = new Map<string, OwnedPages>();

  constructor(private readonly root: string,
    private readonly checkpoint: (record: QishuiStudioCheckpoint) => Promise<void>) {}

  status(accountId: string) {
    const task = this.tasks.get(accountId);
    if (!task) return null;
    if (task.view.state === "authorization") {
      try {
        task.guard();
        if (!task.page || task.page.isClosed()) throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
      } catch {
        task.view = { ...task.view, state: "unknown", terms: undefined, reason: "QISHUI_RELEASE_PAGE_UNVERIFIED" };
      }
    }
    return task.view;
  }

  preparePlan(accountId: string, runId: string, workspace: () => void, open: OpenStudio) {
    const existing = this.prepared.get(accountId);
    if (existing?.runId === runId) return existing.page;
    if (this.planPages.get(runId)?.accountId === accountId) return;
    if (["running", "authorization"].includes(this.status(accountId)?.state ?? "")) return;
    if (existing) this.closePrepared(accountId, existing);
    const entry: PreparedStudio = { runId, stopped: false, page: Promise.resolve().then(() => open(() => {
      workspace();
      if (entry.stopped) throw Error("QISHUI_STUDIO_STOPPED");
    })).catch(() => undefined) };
    this.prepared.set(accountId, entry);
    return entry.page;
  }

  private closePrepared(accountId: string, entry: PreparedStudio) {
    entry.stopped = true;
    this.prepared.delete(accountId);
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

  private async finishEditorSession(task: Task, page: Page) {
    try {
      this.progress(task, "cleaning-projects");
      await deleteQishuiUntitledProjects(page, task.guard);
    } catch {
      task.view = { ...task.view, warnings: [...(task.view.warnings ?? []), "QISHUI_PROJECT_CLEANUP_UNVERIFIED"] };
    } finally {
      await this.closePages(task.pages.tabs);
    }
  }

  async closePlanPages(runId: string) {
    const pages = this.planPages.get(runId);
    if (pages) await this.closePages(pages.tabs);
  }

  start(input: QishuiStudioInput, settings: QishuiStudioSettings, workspace: () => void,
    open: OpenStudio, plan?: QishuiPlanExecution, windowMode?: AutomationBrowserMode,
    applyWindowMode?: (page: Page, mode: AutomationBrowserMode) => Promise<void>,
    archiveExport?: (file: string, variant: "A" | "B", title: string, lyrics: string) => Promise<unknown>) {
    const previous = this.status(input.accountId);
    if (previous?.requestId === input.requestId) return previous;
    if (previous && ["running", "authorization"].includes(previous.state)) throw Error("QISHUI_STUDIO_BUSY");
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
      view: { requestId: input.requestId, state: "running", step: "opening-studio" },
      settings,
      pages: pages ?? { accountId: input.accountId, tabs: new Set<Page>() },
      guard: () => {
        workspace();
        if (task.stopped) throw Error("QISHUI_STUDIO_STOPPED");
      },
      stopped: false, dispatched: false, authorizing: false,
      planRunId: plan?.runId, windowMode, applyWindowMode, checkPlan: plan?.check, promptEngine: plan?.promptEngine,
      publication: input.publication, archiveExport,
    };
    this.tasks.set(input.accountId, task);
    void this.run(task, input, settings, open);
    return task.view;
  }

  private async run(task: Task, input: QishuiStudioInput, settings: QishuiStudioSettings,
    open: OpenStudio) {
    await withBrowserStepLog(this.root, "qishui", task.view.requestId, async () => {
    try {
      const entry = this.prepared.get(input.accountId);
      let page: Page | undefined;
      const studio = task.pages.studio;
      if (studio && !studio.isClosed() && new URL(studio.url()).origin === qishuiOrigin) {
        page = studio;
        task.page = page;
        task.guard();
        // Reset the previous round's form and details in the same owned tab.
        try {
          await navigatePlatformPage(page, input.writingMode === "ai" ? qishuiAiStudioUrl : qishuiCreateUrl, 20_000,
            { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
        } catch (error) {
          task.guard();
          if (!studio.isClosed()) throw error;
          page = undefined;
        }
      } else if (entry && entry.runId === task.planRunId) {
        const ready = await entry.page;
        task.guard();
        if (this.prepared.get(input.accountId) === entry) {
          this.prepared.delete(input.accountId);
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
      if (input.writingMode === "ai") {
        await this.runAi(task, input, page);
        return;
      }
      this.progress(task, "filling-creation");
      const studioGuard = await prepareQishuiCreation(page, input, settings, task.guard);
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
        });
      // The library can expose both completed rows before their detail actions are ready.
      await delay(5_000);
      studioGuard();
      if (!Array.isArray(generated)) throw Error("QISHUI_GENERATION_AMBIGUOUS");
      if (input.publication.platform === "qishui") {
        const candidate = generated[0];
        const title = input.titleA?.trim() || candidate.title;
        const checkpointCandidate = { id: candidate.id, title };
        this.progress(task, "exporting-for-release", title);
        task.view = { ...task.view, candidateId: candidate.id, alternateTitle: generated[1]?.title };
        await this.record(task, "exporting", checkpointCandidate);
        const exported = await exportQishuiCandidate(page, candidate, title, input, studioGuard,
          step => this.progress(task, step, title));
        if (!exported.releaseUrl) throw Error("QISHUI_AI_RELEASE_LINK_UNVERIFIED");
        await this.finishReleaseLink(task, page, checkpointCandidate, exported.releaseUrl);
      } else {
        if (!task.archiveExport || !input.titleA?.trim() || !input.titleB?.trim()) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
        task.view = { ...task.view, title: input.titleA, step: "exporting-first" };
        await this.record(task, "exporting", generated[0]);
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
            this.progress(task, index === 0 ? "exporting-first" : "exporting-second", title);
            const exported = await exportQishuiCandidate(page, candidate, title!, input, studioGuard,
              step => this.progress(task, step, title));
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
        try { await this.record(task, "exported", generated[0]); }
        catch {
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

  private async finishReleaseLink(task: Task, page: Page, candidate: { id: string; title: string }, releaseUrl: string) {
    task.guard();
    task.view = { ...task.view, title: candidate.title, candidateId: candidate.id, releaseUrl };
    try { await this.record(task, "exported", candidate); }
    catch {
      task.guard();
      task.view = { ...task.view, warnings: [...new Set([...(task.view.warnings ?? []), "QISHUI_EXPORT_CHECKPOINT_FAILED"])] };
    }
    await this.finishEditorSession(task, page);
    task.view = { ...task.view, state: "completed", step: "ai-release-link-ready" };
  }

  private async runAi(task: Task, input: QishuiStudioInput, page: Page) {
    if (!input.aiSong || !input.titleA?.trim() || !input.titleB?.trim()) throw Error("QISHUI_AI_INPUT_REQUIRED");
    await navigatePlatformPage(page, qishuiAiStudioUrl, 20_000,
      { platform: "ACCOUNT", origin: qishuiOrigin, guard: task.guard });
    this.progress(task, "ai-preparing");
    const candidates = await generateQishuiAiSongs(page, input, task.guard, async () => {
      await this.dispatch(task, "generating");
      task.dispatched = true;
      this.progress(task, "ai-generating");
    });
    const checkpointCandidate = { ...this.aiCheckpointCandidate(candidates[0]), title: input.titleA.trim() };
    task.view = { ...task.view, title: input.titleA.trim(), candidateId: checkpointCandidate.id,
      alternateTitle: candidates[1].title };
    await this.record(task, "exporting", checkpointCandidate);
    if (input.publication.platform === "qishui") {
      this.progress(task, "exporting-for-release", checkpointCandidate.title);
      const result = await exportQishuiAiSong(page, candidates[0], {
        title: checkpointCandidate.title, exportMode: input.exportMode, masteringStyle: input.masteringStyle, destination: "qishui",
      }, task.guard);
      if (!result.releaseUrl) throw Error("QISHUI_AI_RELEASE_LINK_UNVERIFIED");
      await this.finishReleaseLink(task, page, checkpointCandidate, result.releaseUrl);
      return;
    }
    const downloaded: string[] = [];
    const warnings: string[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        task.guard();
        const title = index === 0 ? input.titleA.trim() : input.titleB.trim();
        this.progress(task, index === 0 ? "ai-exporting-first" : "ai-exporting-second", title);
        const result = await exportQishuiAiSong(page, candidates[index]!, {
          title, exportMode: input.exportMode, masteringStyle: input.masteringStyle, destination: "download",
        }, task.guard);
        if (!result.file || !task.archiveExport) throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
        downloaded.push(result.file);
        const lyrics = await readQishuiAiSongLyrics(page, candidates[index]!);
        if (!lyrics.trim()) warnings.push(`AI_LYRICS_UNAVAILABLE_${index === 0 ? "A" : "B"}`);
        this.progress(task, index === 0 ? "archiving-first" : "archiving-second", title);
        const archived = await task.archiveExport(result.file, index === 0 ? "A" : "B", title, lyrics);
        if (archived && typeof archived === "object" && "coverWarning" in archived &&
          typeof archived.coverWarning === "string") warnings.push(`${index === 0 ? "A" : "B"}:${archived.coverWarning}`);
      }
      task.view = { ...task.view,
        title: input.titleA.trim(), ...(warnings.length ? { warnings } : {}) };
      try { await this.record(task, "exported", checkpointCandidate); }
      catch { task.view = { ...task.view, warnings: [...new Set([...(task.view.warnings ?? []), "QISHUI_EXPORT_CHECKPOINT_FAILED"])] }; }
      await this.finishEditorSession(task, page);
      task.view = { ...task.view, state: "completed", step: "export-complete" };
    } finally {
      await Promise.all(downloaded.map(file => rm(file, { force: true }).catch(() => undefined)));
    }
  }

  async releaseCandidate(accountId: string, requestId: string, candidate: { id: string; title: string },
    settings: QishuiStudioSettings, workspace: () => void, open: OpenStudio,
    windowMode?: AutomationBrowserMode,
    applyWindowMode?: (page: Page, mode: AutomationBrowserMode) => Promise<void>, plan?: QishuiPlanExecution) {
    let task = this.tasks.get(accountId);
    if (task?.view.requestId === requestId) {
      if (task.view.state !== "candidate_ready" || task.view.candidateId !== candidate.id || task.view.title !== candidate.title)
        throw Error("QISHUI_STUDIO_RUN_CHANGED");
    } else {
      if (task && ["running", "authorization"].includes(task.view.state)) throw Error("QISHUI_STUDIO_BUSY");
      task = {
        view: { requestId, state: "candidate_ready", step: "candidate-ready", title: candidate.title, candidateId: candidate.id },
        settings, pages: { accountId, tabs: new Set<Page>() }, guard: workspace,
        stopped: false, dispatched: true, authorizing: false, windowMode, applyWindowMode,
        planRunId: plan?.runId, checkPlan: plan?.check, promptEngine: plan?.promptEngine,
        publication: { platform: "qishui" },
      };
      this.tasks.set(accountId, task);
    }
    if (task.view.state !== "candidate_ready") throw Error("QISHUI_STUDIO_RUN_CHANGED");
    void this.resumeCandidateRelease(task, candidate, open);
    return task.view;
  }

  private async resumeCandidateRelease(task: Task, candidate: { id: string; title: string }, open: OpenStudio) {
    try {
      if (!task.page || task.page.isClosed()) {
        const page = await open(task.guard);
        this.trackPage(task, page);
        task.pages.studio = page;
        task.pages.studio = page;
        if (task.windowMode && task.applyWindowMode) {
          await task.applyWindowMode(page, task.windowMode);
          task.guard();
          if (task.windowMode === "visible") await page.bringToFront();
        }
      }
      await this.continueRelease(task, candidate);
    } catch (error) {
      await this.fail(task, error);
    }
  }

  private async continueRelease(task: Task, candidate: { id: string; title: string }) {
    const studio = task.pages.studio;
    if (!studio || studio.isClosed()) throw Error("QISHUI_WINDOW_REQUIRED");
    task.alternateCandidate ??= await findAlternateQishuiCandidate(studio, candidate, task.guard);
    let selected = candidate;
    for (let attempt = 0; attempt < 2; attempt++) {
      task.guard();
      await this.record(task, "releasing");
      this.progress(task, "opening-release", selected.title);
      task.view = { ...task.view, title: selected.title, candidateId: selected.id };
      const release = await openQishuiCandidateRelease(studio, selected, task.guard, task.guard,
        popup => this.trackPage(task, popup));
      this.trackPage(task, release);
      try {
        const terms = await prepareQishuiAuthorization(release, selected.title, task.settings, task.guard,
          step => this.progress(task, step), !!task.planRunId);
        task.view = { ...task.view, state: "authorization", step: "reviewing-authorization", terms,
          title: selected.title, candidateId: selected.id };
        if (task.planRunId) this.authorize(task.settings.accountId, task.view.requestId);
        return;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "QISHUI_RELEASE_AUDIO_CUTOFF" || attempt > 0)
          throw error;
        const alternate = task.alternateCandidate ?? await findAlternateQishuiCandidate(studio, selected, task.guard);
        if (!alternate || alternate.id === selected.id) throw Error("QISHUI_RELEASE_ALTERNATE_CANDIDATE_UNAVAILABLE");
        if (release !== studio && !release.isClosed()) await release.close();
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
    for (const [accountId, entry] of this.prepared) {
      if (entry.runId === runId) this.closePrepared(accountId, entry);
    }
    for (const [accountId, task] of this.tasks) {
      if (task.planRunId === runId && !task.authorizing) this.stop(accountId, task.view.requestId);
    }
  }

  invalidate() {
    for (const [accountId, entry] of this.prepared) this.closePrepared(accountId, entry);
    for (const task of this.tasks.values()) task.stopped = true;
    this.tasks.clear();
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
    const { title, terms } = task.view;
    const { page } = task;
    if (task.view.state !== "authorization" || !title || !terms || !page || page.isClosed())
      throw Error("QISHUI_AUTHORIZATION_UNVERIFIED");
    task.guard();
    task.authorizing = true;
    this.progress(task, "submitting-release");
    task.view = { ...task.view, terms: undefined };
    void (async () => {
      try {
        await authorizeQishuiRelease(page, title, terms, task.settings, task.guard, async () => {
          await this.dispatch(task, "submitting");
          this.progress(task, "waiting-review");
        });
        await this.record(task, "reviewing");
        if (task.view.releaseUrl) {
          const studio = task.pages.studio;
          await this.finishEditorSession(task, studio && !studio.isClosed() ? studio : page);
        } else if (task.planRunId && page !== task.pages.studio) {
          await this.closePages([page]);
          task.page = task.pages.studio;
        }
        task.view = { ...task.view, state: "completed", step: "in-review" };
        if (!task.planRunId && !task.view.releaseUrl) await this.closePages(task.pages.tabs);
      } catch (error) {
        await this.fail(task, error);
      } finally {
        task.authorizing = false;
      }
    })();
    return task.view;
  }

  private requireTask(accountId: string, requestId: string) {
    const task = this.tasks.get(accountId);
    if (!task || task.view.requestId !== requestId) throw Error("QISHUI_STUDIO_RUN_CHANGED");
    return task;
  }

  private record(task: Task, phase: QishuiStudioCheckpoint["phase"], candidate?: { id: string; title: string }) {
    task.guard();
    return this.checkpoint({ accountId: task.settings.accountId, requestId: task.view.requestId,
      promptTemplateId: task.settings.promptTemplateId, promptEngine: task.promptEngine,
      phase, title: candidate?.title ?? task.view.title, candidateId: candidate?.id ?? task.view.candidateId,
      releaseUrl: task.view.releaseUrl, alternateTitle: task.view.alternateTitle,
      publication: task.publication,
      at: new Date().toISOString() });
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

  private async fail(task: Task, error: unknown) {
    if (task.stopped) {
      this.stopped(task);
      return;
    }
    const message = error instanceof Error ? error.message : "";
    const reason = /^(?:QISHUI_[A-Z0-9_]{1,70}|WORKSPACE_CHANGED|DOWNLOAD_[A-Z0-9_]{1,70}|IMAGE_[A-Z0-9_]{1,70}|HTTP_[A-Z0-9_]{1,70}|PUBLICATION_[A-Z0-9_]{1,70})$/u.test(message)
      ? message
      : task.view.step === "archiving-first" ? "QISHUI_EXPORT_ARCHIVE_FIRST_FAILED"
        : task.view.step === "archiving-second" ? "QISHUI_EXPORT_ARCHIVE_SECOND_FAILED"
          : "QISHUI_STUDIO_CONTROL_CHANGED";
    const { screenshotId } = await captureAutomationFailure(this.root, "qishui", task.authorizing ? "accept" : task.view.step,
      task.page, reason, task.view.requestId);
    let retryReason = reason;
    let refreshed = false;
    if (task.planRunId && reason === qishuiGenerationRetryableRejection) {
      try {
        await task.checkPlan?.();
        this.progress(task, "refreshing-after-rejection");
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
        refreshed = true;
      } catch {
        retryReason = "QISHUI_GENERATION_RETRY_REFRESH_FAILED";
      }
    }
    if (task.stopped) {
      this.stopped(task);
      return;
    }
    // Keep the original studio tab for the next canvas attempt. The release
    // page is left available for diagnostics until the run's pages are closed.
    if (!refreshed && reason !== qishuiReleaseRetryableCutoff) task.pages.studio = undefined;
    const definitiveRejection = qishuiCanvasRetryReasons.has(reason) ||
      reason === "QISHUI_GENERATION_DESCRIPTION_UNSUPPORTED" || reason === "QISHUI_GENERATION_REJECTED";
    task.view = { ...task.view, state: task.dispatched && !definitiveRejection ? "unknown" : "failed",
      terms: undefined, reason: retryReason, screenshotId };
  }
}
