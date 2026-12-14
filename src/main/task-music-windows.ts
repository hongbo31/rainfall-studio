import type { BrowserContext, Page } from "playwright-core";
import { z } from "zod";
import { puleOrigin } from "../shared/pule-browser";
import { dismissPuleStartupPopups, inspectPuleSession, refreshPulePageForExitPrompt, waitForPulePageLoad } from "./pule-session";

const scopeSchema = z.strictObject({ runId: z.uuid(), accountId: z.uuid(), provider: z.enum(["yourmusic", "suno_cn"]) });
export type TaskMusicWindowScope = z.infer<typeof scopeSchema>;
export type MusicWindowProvider = TaskMusicWindowScope["provider"];
export type TaskMusicWindowOptions = {
  retainOnError?: boolean | (() => boolean);
  retainOnLoginRequired?: boolean;
  retainUntilNextTask?: boolean;
  onFailure?: (page: Page | undefined, error: unknown) => Promise<unknown>;
  onLaunchRetry?: (error: unknown) => void | Promise<void>;
};
export type BrowserLoginState = Awaited<ReturnType<BrowserContext["storageState"]>>;
type TaskLogin = { storageState: BrowserLoginState; sessionStorage: [string, string][] };
export type LaunchTaskMusicWindow = (provider: MusicWindowProvider, state?: BrowserLoginState, headless?: boolean) =>
  Promise<{ context: BrowserContext; close: () => Promise<void> }>;
type TaskWindow = { page: Page; close: () => Promise<void>; reopenPage?: (signal: AbortSignal) => Promise<Page>;
  onRetainedError?: (error: unknown) => void; background?: boolean };
type Opening = {
  scope: TaskMusicWindowScope;
  window: Promise<TaskWindow>;
  busy: boolean;
  retainUntilNextTask?: boolean;
  idle?: ReturnType<typeof setTimeout>;
};

export async function capturePuleTaskLogin(context: BrowserContext): Promise<TaskLogin> {
  const host = new URL(puleOrigin).hostname;
  const pages = context.pages().filter(page => !page.isClosed() && page.url().startsWith(puleOrigin + "/"));
  if (!pages.length) throw Error("PULE_LOGIN_SNAPSHOT_PAGE_UNAVAILABLE");
  await Promise.all(pages.map(async page => {
    // Finish the document load before waiting for the SPA account/session bootstrap.
    await waitForPulePageLoad(page, () => undefined);
    const ready = await page.waitForFunction(expectedOrigin => location.origin !== expectedOrigin ||
      /^\/(?:login|auth|signin)(?:\/|$)/u.test(location.pathname) ||
      [...document.querySelectorAll('aside button[aria-haspopup="dialog"][aria-label$="更多"]')]
        .some(button => /^.+\s*[·•]\s*更多$/u.test(button.getAttribute("aria-label") ?? "") ||
          /^登录\s*[·•]\s*更多$/u.test(button.getAttribute("aria-label") ?? "")),
    puleOrigin, { timeout: 12_000 }).then(() => true, () => false);
    if (!ready) throw Error("PULE_LOGIN_SNAPSHOT_NOT_READY");
    await refreshPulePageForExitPrompt(page, () => undefined);
    await dismissPuleStartupPopups(page, () => undefined, 5_000, true);
  }));
  const states = await Promise.all(pages.map(inspectPuleSession));
  const signedInIndex = states.indexOf("signed_in");
  if (signedInIndex < 0) {
    if (states.includes("login_required")) throw Error("PULE_LOGIN_REQUIRED");
    throw Error("PULE_LOGIN_SNAPSHOT_UNVERIFIED");
  }
  const tab = pages[signedInIndex]!;
  const sessionStorage = tab ? await tab.evaluate(expected => location.origin === expected
    ? Object.entries(window.sessionStorage) : [], puleOrigin).catch(() => []) : [];
  const state = await context.storageState({ indexedDB: true });
  const scopedCookies = state.cookies.filter(cookie => {
    const domain = cookie.domain.replace(/^\./u, "");
    return host === domain || cookie.domain.startsWith(".") && host.endsWith("." + domain);
  });
  return { storageState: { cookies: scopedCookies, origins: state.origins.filter(row => row.origin === puleOrigin) }, sessionStorage };
}

export async function openIsolatedPuleTaskWindow(launch: LaunchTaskMusicWindow, signal: AbortSignal, login?: TaskLogin,
  headless?: boolean, failureOptions: TaskMusicWindowOptions = {}): Promise<TaskWindow> {
  signal.throwIfAborted();
  if (!login) throw Error("PULE_LOGIN_SNAPSHOT_PAGE_UNAVAILABLE");
  const opened = await launch("yourmusic", login.storageState, headless);
  try {
    signal.throwIfAborted();
    const createPage = async (activeSignal: AbortSignal) => {
      activeSignal.throwIfAborted();
      const page = await opened.context.newPage();
      try {
        if (login.sessionStorage.length) {
          await page.addInitScript(({ origin, values }) => {
            if (window !== window.top || location.origin !== origin) return;
            const restored = "__rainfall_task_session_restored__";
            if (sessionStorage.getItem(restored)) return;
            for (const [key, value] of values) if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
            sessionStorage.setItem(restored, "1");
          }, { origin: puleOrigin, values: login.sessionStorage });
        }
        if (!headless) await page.bringToFront();
        activeSignal.throwIfAborted();
        return page;
      } catch (error) {
        await page.close().catch(() => undefined);
        throw error;
      }
    };
    const page = await createPage(signal);
    // Plan tasks use an isolated Chromium process. In visible mode, activate
    // its page before site startup dialogs mount so subsequent pointer input
    // reaches this page instead of waiting for a user click to focus the window.
    await page.goto(puleOrigin, { waitUntil: "domcontentloaded", timeout: 60_000 })
      .catch(error => {
        if (error instanceof Error && error.name === "TimeoutError")
          throw Error("PULE_PAGE_LOAD_TIMEOUT", { cause: error });
        throw Error("PULE_TASK_SESSION_RESTORE_FAILED", { cause: error });
      });
    await waitForPulePageLoad(page, () => signal.throwIfAborted());
    const ready = await page.waitForFunction(expectedOrigin => location.origin !== expectedOrigin ||
      /^\/(?:login|auth|signin)(?:\/|$)/u.test(location.pathname) ||
      [...document.querySelectorAll('aside button[aria-haspopup="dialog"][aria-label$="更多"]')]
        .some(button => /^.+\s*[·•]\s*更多$/u.test(button.getAttribute("aria-label") ?? "") ||
          /^登录\s*[·•]\s*更多$/u.test(button.getAttribute("aria-label") ?? "")),
    puleOrigin, { timeout: 12_000 }).then(() => true, () => false);
    if (!ready) throw Error("PULE_TASK_SESSION_UNVERIFIED");
    await refreshPulePageForExitPrompt(page, () => signal.throwIfAborted());
    await dismissPuleStartupPopups(page, () => signal.throwIfAborted(), 8_000, true);
    const restored = await inspectPuleSession(page);
    if (restored !== "signed_in")
      throw Error(restored === "login_required" ? "PULE_TASK_SESSION_RESTORE_FAILED" : "PULE_TASK_SESSION_UNVERIFIED");
    return { page, close: () => opened.close(), reopenPage: createPage, background: headless };
  } catch (error) {
    await reportMusicWindowFailure(failureOptions, opened.context.pages().find(candidate => !candidate.isClosed()), error);
    await opened.close().catch(() => undefined);
    throw error;
  }
}

/** Each plan execution owns one window and can close it independently. */
export class TaskMusicWindows {
  private readonly windows = new Map<string, Opening>();
  private browserLifecycle: Promise<void> = Promise.resolve();
  constructor(private readonly open: (scope: TaskMusicWindowScope, signal: AbortSignal,
    options?: TaskMusicWindowOptions) => Promise<TaskWindow>) {}

  private async withBrowserLifecycle<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.browserLifecycle;
    let release!: () => void;
    this.browserLifecycle = new Promise<void>(resolve => { release = resolve; });
    await previous.catch(() => undefined);
    try { return await run(); }
    finally { release(); }
  }

  usesAccount(id: string) {
    return [...this.windows.values()].some(entry => entry.scope.accountId === id);
  }

  private async launchWindow(scope: TaskMusicWindowScope, signal: AbortSignal, isCurrent: () => boolean,
    options: TaskMusicWindowOptions): Promise<TaskWindow> {
    const check = () => {
      signal.throwIfAborted();
      if (!isCurrent()) throw Error("STOP_REQUESTED");
    };
    check();
    const launch = () => this.withBrowserLifecycle(() => {
      check();
      return this.open(scope, signal, options);
    });
    let opened: TaskWindow;
    try {
      opened = await launch();
    } catch (firstError) {
      check();
      if (firstError instanceof Error && /^(?:SUNO_CN_BROWSER_MODE_CONFLICT|PULE_[A-Z0-9_]+|STOP_REQUESTED)$/u.test(firstError.message))
        throw firstError;
      try { await options.onLaunchRetry?.(firstError); } catch { /* A diagnostic must not block the relaunch. */ }
      await new Promise(resolve => setTimeout(resolve, 500));
      check();
      try {
        opened = await launch();
      } catch (retryError) {
        check();
        if (retryError instanceof Error && /^(?:SUNO_CN_BROWSER_MODE_CONFLICT|PULE_[A-Z0-9_]+|STOP_REQUESTED)$/u.test(retryError.message))
          throw retryError;
        throw Error("WORKFLOW_MUSIC_WINDOW_UNAVAILABLE", { cause: retryError });
      }
    }
    try {
      check();
      opened.page.once("close", () => {
        if (isCurrent() && !options.retainUntilNextTask)
          void this.closeWindow(scope.runId).catch(() => undefined);
      });
      return opened;
    } catch (error) {
      await this.withBrowserLifecycle(() => opened.close()).catch(() => undefined);
      throw error;
    }
  }

  async withPage<T>(input: TaskMusicWindowScope, signal: AbortSignal, run: (page: Page) => Promise<T>,
    options: TaskMusicWindowOptions = {}) {
    const scope = scopeSchema.parse(input);
    signal.throwIfAborted();
    let owner = this.windows.get(scope.runId);
    if (owner && (owner.scope.accountId !== scope.accountId || owner.scope.provider !== scope.provider))
      throw Error("WORKFLOW_MUSIC_WINDOW_SCOPE_CHANGED");
    if (owner?.busy) throw Error("WORKFLOW_MUSIC_WINDOW_BUSY");
    if (!owner) {
      const current = () => this.windows.get(scope.runId) === owner;
      owner = { scope, window: this.launchWindow(scope, signal, current, options), busy: false };
      this.windows.set(scope.runId, owner);
    }
    const entry = owner;
    if (options.retainUntilNextTask) entry.retainUntilNextTask = true;
    clearTimeout(entry.idle);
    entry.busy = true;
    const abort = () => { void this.closeWindow(scope.runId).catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    let failed = false;
    let retainedAfterFailure = false;
    let background = false;
    let openedWindow: TaskWindow | undefined;
    let page: Page | undefined;
    try {
      const window = await entry.window;
      openedWindow = window;
      page = window.page;
      background = window.background === true;
      signal.throwIfAborted();
      if (this.windows.get(scope.runId) !== entry) throw Error("WORKFLOW_MUSIC_WINDOW_CLOSED");
      if (page.isClosed()) {
        if (!entry.retainUntilNextTask || !window.reopenPage) throw Error("WORKFLOW_MUSIC_WINDOW_CLOSED");
        page = await this.withBrowserLifecycle(() => window.reopenPage!(signal));
        window.page = page;
        page.once("close", () => {
          if (this.windows.get(scope.runId) === entry && !entry.retainUntilNextTask)
            void this.closeWindow(scope.runId).catch(() => undefined);
        });
        signal.throwIfAborted();
        if (this.windows.get(scope.runId) !== entry || page.isClosed()) throw Error("WORKFLOW_MUSIC_WINDOW_CLOSED");
      }
      return await run(page);
    } catch (error) {
      failed = true;
      if (!signal.aborted && this.windows.get(scope.runId) === entry)
        await reportMusicWindowFailure(options, page, error);
      try {
        const loginRequired = error instanceof Error && error.message === "PULE_LOGIN_REQUIRED";
        retainedAfterFailure = !background && (loginRequired && options.retainOnLoginRequired === true ||
          (typeof options.retainOnError === "function" ? options.retainOnError() : options.retainOnError === true));
      } catch { /* A retention check must not hide the original browser error. */ }
      if (retainedAfterFailure) {
        try { openedWindow?.onRetainedError?.(error); } catch { /* Keep the original browser error. */ }
      }
      if (!retainedAfterFailure && this.windows.get(scope.runId) === entry)
        await this.closeWindow(scope.runId).catch(() => undefined);
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      entry.busy = false;
      if (this.windows.get(scope.runId) === entry && !(failed && retainedAfterFailure) && !options.retainUntilNextTask)
        entry.idle = setTimeout(() => void this.closeWindow(scope.runId).catch(() => undefined), 60_000).unref();
    }
  }

  async closeWindow(runId: string) {
    const entry = this.windows.get(runId);
    if (!entry) return;
    this.windows.delete(runId);
    clearTimeout(entry.idle);
    const window = await entry.window.catch(() => undefined);
    if (window) await this.withBrowserLifecycle(() => window.close());
  }

  async close() {
    await Promise.allSettled([...this.windows.keys()].map(id => this.closeWindow(id)));
  }
}

export async function reportMusicWindowFailure(options: TaskMusicWindowOptions, page: Page | undefined, error: unknown) {
  try {
    await options.onFailure?.(page, error);
  } catch {
    // Failure evidence must leave the original result and browser cleanup intact.
  }
}
