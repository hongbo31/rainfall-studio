import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import { spawn } from "node:child_process";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { inspectQishuiSession, readQishuiSessionStorage, restoreQishuiSessionStorage } from "./qishui-session";
import { isQishuiStudioPage, markQishuiStudioPage } from "./qishui-browser-window";
import { dismissPuleStartupPopups, inspectPuleSession, refreshPulePageForExitPrompt, waitForPulePageLoad } from "./pule-session";
import { puleCreateUrl, puleLoginUrl, puleOrigin, type PuleSessionState } from "../shared/pule-browser";
import {QishuiAiPublishUrlSchema,QishuiStudioJumpUrlSchema,qishuiCreateUrl,qishuiOrigin,qishuiPublishUrl} from '../shared/qishui';
import { platformAccountLoginUrl, sunoCnOrigin } from "../shared/platform-directory";
import {
  PlatformAccountIdSchema,
  AccountWorkWindowSchema,
  AccountProviderSchema,
  type AccountLoginState,
  type PlatformAccount,
} from "../shared/platform-accounts";
import { fanqieChromeLaunchOptions } from "./fanqie/chrome-executable";
import { windowsChromiumExecutable } from "../shared/host-executable-paths";
import { capturePuleTaskLogin, openIsolatedPuleTaskWindow, reportMusicWindowFailure, TaskMusicWindows,
  type BrowserLoginState, type LaunchTaskMusicWindow, type MusicWindowProvider, type TaskMusicWindowOptions, type TaskMusicWindowScope } from "./task-music-windows";
import { defaultAutomationBrowserMode, type AutomationBrowserMode } from "../shared/automation-browser";
import { repairPuleEntryDisplay } from "./pule-page-recovery";
import { isBrowserPageClosed, navigatePlatformPage } from "./browser-navigation";
import { captureAutomationFailure } from "./automation-diagnostics";
import { browserMaximizeArgs, browserViewport, observeVisibleBrowserWindows, showBrowserPage } from "./browser-window";
import { automationBrowserLaunchOptions, launchAutomationBrowser, type AutomationStorageState } from "./automation-browser-launch";
import { miguOrigin } from "../shared/migu";
import { inspectMiguPortalLogin } from "./migu/portal";
import { miguPortalLoginMarker } from "./migu/portal-page";
import { doubaoLoginState, doubaoOrigin, prepareDoubaoChat, type DoubaoChat } from "./doubao-browser";
import type { DoubaoLyricOptions } from "../shared/doubao-lyrics";
import { inspectNeteaseSession, neteaseUploadUrl, openNeteaseUploadPage } from "./netease/session";
import type { NeteaseLogin } from "./netease/password-login";
import { neteaseLoginUrl } from "../shared/netease-login";
import { readPlatformLogin, registerPlatformLoginRecovery, restorePlatformLogin, waitForVerifiedPlatformLogin } from "./platform-login-recovery";

type LyricOwner = { runId: string; attemptId: string };

export function scopedDirectory(root: string, ...parts: string[]) {
  let directory = root;
  for (const part of parts) {
    directory = path.join(directory, part);
    if (fs.existsSync(directory) && fs.lstatSync(directory).isSymbolicLink())
      throw Error("ACCOUNT_DIRECTORY_LINK");
  }
  return directory;
}

export function accountBrowserDirectory(root: string, accountId: string) {
  PlatformAccountIdSchema.parse({ accountId });
  return scopedDirectory(root, "browser-sessions", "accounts", accountId);
}

export function isOfficialSignInRoute(url: string, officialUrl: string) {
  const page = new URL(url);
  return page.origin === new URL(officialUrl).origin && /(?:^|\/)(?:login|signin|sign-in)(?:\/|$)/iu.test(page.pathname);
}

function installedBrowser() {
  const executablePath = process.platform === "win32"
    ? windowsChromiumExecutable("chrome") ?? windowsChromiumExecutable("msedge")
    : undefined;
  return executablePath ? { executablePath } : fanqieChromeLaunchOptions();
}

export async function launchAccountBrowser(profile: string, provider?: PlatformAccount["provider"], headless = false) {
  fs.mkdirSync(profile, { recursive: true });
  const chinaLocale = provider === "yourmusic" || provider === "netease" || provider === "netease_tianyin";
  const context = await chromium.launchPersistentContext(profile, {
    ...automationBrowserLaunchOptions(headless ? "background" : "visible"),
    acceptDownloads: chinaLocale || provider === "suno_cn",
    viewport: browserViewport(headless),
    ...(chinaLocale ? { locale: "zh-CN" } : {}),
    timeout: 30_000,
  });
  if (!headless) await observeVisibleBrowserWindows(context);
  return context;
}

type LaunchAccountTaskWindow = (provider: PlatformAccount["provider"], state?: BrowserLoginState,
  headless?: boolean) => ReturnType<LaunchTaskMusicWindow>;

const launchTaskMusicWindow: LaunchAccountTaskWindow = async (provider, storageState, headless = false) => {
  return launchAutomationBrowser(provider, storageState, headless ? "background" : "visible");
};

type QishuiAutomationSession = {
  context: BrowserContext;
  close: () => Promise<void>;
  sessionStorage: [string, string][];
  openingPages: number;
};
type QishuiSessionEntry = {
  mode: AutomationBrowserMode;
  planRunId?: string;
  ready: Promise<QishuiAutomationSession>;
};
type QishuiLogin = { storageState?: AutomationStorageState; sessionStorage: [string, string][] };
type QishuiBrowserScope = { browser: Browser; mode: AutomationBrowserMode; planRunId?: string };

async function openSunoProfileWindow(context: BrowserContext) {
  const anchor = context.pages().find(page => !page.isClosed());
  if (!anchor) return context.newPage();
  const marker = "about:blank#rainfall-suno-" + randomUUID();
  const browser = await context.newCDPSession(anchor);
  try {
    const [page] = await Promise.all([
      context.waitForEvent("page", { predicate: opened => opened.url() === marker, timeout: 5_000 }),
      browser.send("Target.createTarget", { url: marker, newWindow: true }),
    ]);
    return page;
  } finally {
    await browser.detach().catch(() => undefined);
  }
}

async function puleTabs(context?: BrowserContext) {
  const pages = context?.pages().filter(page => !page.isClosed() && page.url().startsWith(puleOrigin + "/")) ?? [];
  return Promise.all(pages.map(async page => ({ page, state: await inspectPuleSession(page) })));
}

/** Browser-owned storage stays in the account directory, outside the library and backups. */
export class PlatformBrowserSessions {
  private readonly contexts = new Map<string, Promise<BrowserContext>>();
  private readonly contextHeadless = new Map<string, boolean>();
  private readonly ownedSunoWindows = new Map<Promise<BrowserContext>, number>();
  private readonly closingSunoProfiles = new Map<string, Promise<void>>();
  private readonly regularMusicTasks = new Set<string>();
  private readonly miguTasks = new Set<string>();
  private readonly miguTaskPages = new WeakSet<Page>();
  private readonly doubaoTasks = new Map<string, { ownsProfile: boolean }>();
  private readonly doubaoTaskPages = new WeakSet<Page>();
  private readonly tianyinPages = new WeakMap<BrowserContext, Page>();
  private readonly tianyinTasks = new Set<string>();
  private readonly puleLoginPages = new WeakSet<Page>();
  private readonly sunoTaskPages = new WeakSet<Page>();
  private readonly qishuiAutomationBrowsers = new Map<AutomationBrowserMode, Promise<Browser>>();
  private readonly qishuiAutomationContexts = new Map<string, Map<string, QishuiSessionEntry>>();
  private readonly qishuiContextScopes = new WeakMap<BrowserContext, QishuiBrowserScope>();
  private readonly qishuiLoginReads = new Map<string, Promise<QishuiLogin>>();
  private readonly taskWindows: TaskMusicWindows;
  private readonly loginReads = new Map<string, ReturnType<typeof capturePuleTaskLogin>>();
  private readonly recoveryWindows = new Map<string, { page: Promise<Page>; users: number; close: () => Promise<void> }>();
  private readonly accountLoginTabs = new Map<string, Page>();

  constructor(private readonly root: string, private readonly launch = launchAccountBrowser,
    private readonly launchTask: LaunchAccountTaskWindow = launchTaskMusicWindow,
    private readonly automationMode: () => AutomationBrowserMode | undefined = () => undefined,
    private readonly canRecoverLogin: () => boolean = () => false,
    private readonly neteaseLogin?: NeteaseLogin) {
    this.taskWindows = new TaskMusicWindows(async (scope, signal) => {
      const mode = this.automationMode();
      if (scope.provider === "suno_cn") return this.openSunoTaskWindow(scope.accountId, signal, mode);
      let login: Awaited<ReturnType<typeof capturePuleTaskLogin>> | undefined;
      try { login = await this.puleTaskLogin(scope.accountId); }
      catch (error) {
        const code = error instanceof Error ? error.message : "";
        const canUseVisibleProfile = ["PULE_LOGIN_REQUIRED", "PULE_LOGIN_SNAPSHOT_PAGE_UNAVAILABLE",
          "PULE_LOGIN_SNAPSHOT_UNVERIFIED"].includes(code);
        if (!canUseVisibleProfile) throw error;
        if (mode !== "background") return this.openVisiblePuleProfileTaskWindow(scope.accountId, signal);
        if (!this.canRecoverLogin() || code !== "PULE_LOGIN_REQUIRED") throw error;
      }
      if (!login && mode !== "background") return this.openVisiblePuleProfileTaskWindow(scope.accountId, signal);
      const currentLogin = login ?? { storageState: { cookies: [], origins: [] }, sessionStorage: [] };
      const opened = await openIsolatedPuleTaskWindow(this.launchTask, signal, currentLogin,
        mode === undefined ? undefined : mode === "background");
      const refresh = (values: [string, string][]) => { currentLogin.sessionStorage = values; };
      this.enableLoginRecovery(opened.page, scope.accountId, "yourmusic", puleCreateUrl, refresh);
      const reopen = opened.reopenPage;
      if (reopen) opened.reopenPage = async signal => {
        const page = await reopen(signal);
        this.enableLoginRecovery(page, scope.accountId, "yourmusic", puleCreateUrl, refresh);
        return page;
      };
      return opened;
    });
  }

  private enableLoginRecovery(page: Page, accountId: string, provider: PlatformAccount["provider"], entry: string,
    refreshed?: (session: [string, string][]) => void) {
    if (!this.canRecoverLogin()) return;
    const origin = new URL(entry).origin;
    registerPlatformLoginRecovery(page, async request => {
      const guard = async () => {
        await request.guard();
        if (!this.canRecoverLogin() || page.isClosed()) throw Error(request.code);
      };
      await guard();
      await request.waiting?.();
      const returnUrl = request.returnUrl ?? (page.url().startsWith(origin + "/") &&
        !isOfficialSignInRoute(page.url(), entry) ? page.url() : entry);
      let recovery = this.recoveryWindows.get(accountId);
      if (!recovery) {
        let temporary: Awaited<ReturnType<LaunchAccountTaskWindow>> | undefined;
        let manual: Page | undefined;
        const pending = (async () => {
          const canonical = await this.openContext(accountId, provider);
          await guard();
          if (this.contextHeadless.get(accountId)) temporary = await this.launchTask(provider, undefined, false);
          const previous = this.accountLoginTabs.get(accountId);
          manual = !temporary && previous && !previous.isClosed() && previous.context() === canonical
            ? previous : await (temporary?.context ?? canonical).newPage();
          if (!temporary && manual !== previous) {
            const tab = manual;
            this.accountLoginTabs.set(accountId, tab);
            tab.once("close", () => {
              if (this.accountLoginTabs.get(accountId) === tab) this.accountLoginTabs.delete(accountId);
            });
          }
          const loginUrl = request.loginUrl && new URL(request.loginUrl).origin === origin ? request.loginUrl : entry;
          await navigatePlatformPage(manual, loginUrl, 20_000, { platform: "ACCOUNT", origin, guard });
          await guard();
          if (!await request.authenticated(manual).catch(() => false)) await showBrowserPage(manual);
          return manual;
        })();
        recovery = { page: pending, users: 0, close: async () => {
          if (temporary) await temporary.close().catch(() => undefined);
          // A persistent login tab retains site-owned session storage for later snapshots.
          else if (manual && !manual.isClosed() && !await request.authenticated(manual).catch(() => false))
            await manual.close().catch(() => undefined);
        } };
        this.recoveryWindows.set(accountId, recovery);
      }
      recovery.users++;
      try {
        const login = await recovery.page;
        await waitForVerifiedPlatformLogin(login, origin, { ...request, guard });
        const state = await readPlatformLogin(login, origin);
        const canonical = await this.contexts.get(accountId);
        if (!canonical) throw Error(request.code);
        if (canonical !== login.context() && canonical !== page.context()) {
          const target = await canonical.newPage();
          try { await restorePlatformLogin(target, origin, state, guard); }
          finally { await target.close().catch(() => undefined); }
        }
        await restorePlatformLogin(page, origin, state, guard, returnUrl);
        await waitForVerifiedPlatformLogin(page, origin, { ...request, guard }, 10_000, 250);
        refreshed?.(state.session);
      } finally {
        if (--recovery.users === 0 && this.recoveryWindows.get(accountId) === recovery) {
          this.recoveryWindows.delete(accountId);
          await recovery.close();
        }
      }
    });
  }

  private async openVisiblePuleProfileTaskWindow(accountId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const context = await this.openMusicContext(accountId, "yourmusic", "visible");
    signal.throwIfAborted();
    const pages = context.pages().filter(page => !page.isClosed());
    const page = pages.find(tab => tab.url().startsWith(puleOrigin + "/")) ??
      pages.find(tab => tab.url() === "about:blank") ?? await context.newPage();
    try {
      if (!page.url().startsWith(puleOrigin + "/"))
        await page.goto(puleOrigin + "/create", { waitUntil: "domcontentloaded", timeout: 20_000 });
      await waitForPulePageLoad(page);
      await refreshPulePageForExitPrompt(page, () => undefined);
      await dismissPuleStartupPopups(page, () => undefined, 8_000, true);
      await page.bringToFront();
      signal.throwIfAborted();
      let preserveForLogin = false;
      this.enableLoginRecovery(page, accountId, "yourmusic", puleCreateUrl);
      return {
        page,
        background: false,
        close: async () => { if (!preserveForLogin) await page.close().catch(() => undefined); },
        onRetainedError: (error: unknown) => {
          if (error instanceof Error && error.message === "PULE_LOGIN_REQUIRED") preserveForLogin = true;
        },
      };
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }
  }

  private async openSunoTaskWindow(accountId: string, signal: AbortSignal, mode?: AutomationBrowserMode) {
    await this.closingSunoProfiles.get(accountId);
    signal.throwIfAborted();
    const alreadyOpen = this.contexts.has(accountId);
    const pending = this.openMusicContext(accountId, "suno_cn", mode);
    const background = this.contextHeadless.get(accountId) === true;
    const tasks = this.ownedSunoWindows.get(pending);
    if (!alreadyOpen || tasks !== undefined) this.ownedSunoWindows.set(pending, (tasks ?? 0) + 1);
    let page: Page | undefined;
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      try { await page?.close(); }
      finally { await this.releaseSunoTaskWindow(accountId, pending); }
    })();
    try {
      const context = await pending;
      signal.throwIfAborted();
      const initial = alreadyOpen ? undefined : context.pages().find(tab => !tab.isClosed() && tab.url() === "about:blank");
      // Suno's login refresh must be saved in the account's browser profile across executions.
      page = initial ?? await (background ? context.newPage() : openSunoProfileWindow(context));
      this.sunoTaskPages.add(page);
      this.enableLoginRecovery(page, accountId, "suno_cn", sunoCnOrigin);
      if (mode === "visible") await showBrowserPage(page);
      return { page, close, background };
    } catch (error) {
      await close().catch(() => undefined);
      throw error;
    }
  }

  private async releaseSunoTaskWindow(accountId: string, pending: Promise<BrowserContext>) {
    const tasks = this.ownedSunoWindows.get(pending);
    if (tasks === undefined) return;
    if (tasks > 1) {
      this.ownedSunoWindows.set(pending, tasks - 1);
      return;
    }
    this.ownedSunoWindows.delete(pending);
    if (this.contexts.get(accountId) !== pending) return;
    const close = pending.then(context => context.close()).catch(() => undefined);
    this.closingSunoProfiles.set(accountId, close);
    try { await close; }
    finally { this.closingSunoProfiles.delete(accountId); }
  }

  private async puleTaskLogin(accountId: string) {
    const pendingRead = this.loginReads.get(accountId);
    if (pendingRead) return pendingRead;
    const canonical = this.contexts.get(accountId);
    const profile = accountBrowserDirectory(this.root, accountId);
    if (!canonical && !fs.existsSync(profile)) return;
    const read = (async () => {
      const source = await (canonical ?? this.launch(profile, "yourmusic", true));
      try {
        if (!canonical) {
          const page = source.pages()[0] ?? await source.newPage();
          await page.goto(puleCreateUrl, { waitUntil: "domcontentloaded", timeout: 8_000 }).catch(() => undefined);
        }
        return await capturePuleTaskLogin(source);
      } finally {
        if (!canonical) await source.close().catch(() => undefined);
      }
    })();
    this.loginReads.set(accountId, read);
    try { return await read; }
    finally { this.loginReads.delete(accountId); }
  }

  async withTaskMusicPage<T>(scope: TaskMusicWindowScope, signal: AbortSignal, run: (page: Page) => Promise<T>,
    options?: TaskMusicWindowOptions) {
    if (this.regularMusicTasks.has(scope.accountId)) throw Error("PULE_ACCOUNT_BUSY");
    return this.taskWindows.withPage(scope, signal, run, options);
  }

  async withPuleHistoryPage<T>(accountId: string, signal: AbortSignal, read: (page: Page) => Promise<T>) {
    signal.throwIfAborted();
    const headless = this.automationMode() !== "visible";
    const login = await this.puleTaskLogin(accountId);
    if (!login) throw Error("PULE_LOGIN_REQUIRED");
    const history = await openIsolatedPuleTaskWindow(this.launchTask, signal, login, headless);
    const close = () => history.close().catch(() => undefined);
    const abort = () => { void close(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      return await read(history.page);
    } finally {
      signal.removeEventListener("abort", abort);
      await close();
    }
  }

  closeTaskWindow(runId: string) { return this.taskWindows.closeWindow(runId); }

  async closeTaskWindows() {
    const browsers = [...this.qishuiAutomationBrowsers.values()];
    this.qishuiAutomationBrowsers.clear();
    await Promise.all([
      this.taskWindows.close(),
      ...[...this.qishuiAutomationContexts.keys()].map(id => this.closeQishuiAutomationSessions(id)),
      Promise.allSettled(browsers.map(async pending => (await pending).close())),
    ]);
  }

  workWindow(account:PlatformAccount,artistId?:string,save=false){
    const file=path.join(scopedDirectory(this.root,'runtime','work-windows'),account.id+'.json');
    const schema=AccountWorkWindowSchema.extend({provider:AccountProviderSchema});
    if(!save){
      if(!fs.existsSync(file))return null;
      try{
        const parsed=schema.safeParse(JSON.parse(fs.readFileSync(file,'utf8')));
        return parsed.success&&parsed.data.accountId===account.id&&parsed.data.provider===account.provider?parsed.data:null;
      }catch{return null;}
    }
    const scope=schema.parse({accountId:account.id,provider:account.provider,artistId});
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const temporary=file+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify(scope),{flag:'wx'});
    fs.renameSync(temporary,file);
    return scope;
  }

  status(accountId: string) {
    const manualLoginPending = fs.existsSync(this.manualLoginMarker(accountId));
    return {
      opened: this.contexts.has(accountId) || manualLoginPending,
      savedProfile: fs.existsSync(
        accountBrowserDirectory(this.root, accountId),
      ),
      manualLoginPending,
      loginRecoveryPending: this.recoveryWindows.has(accountId),
    };
  }

  private manualLoginMarker(accountId: string) {
    PlatformAccountIdSchema.parse({ accountId });
    return path.join(scopedDirectory(this.root, "runtime", "manual-browser-login"), accountId + ".json");
  }

  private setManualLoginPending(accountId: string) {
    const marker = this.manualLoginMarker(accountId);
    if (fs.existsSync(marker)) return;
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    const temporary = marker + "." + randomUUID() + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify({ accountId, provider: "suno" }), { flag: "wx" });
    fs.renameSync(temporary, marker);
  }

  private clearManualLoginPending(accountId: string) {
    fs.rmSync(this.manualLoginMarker(accountId), { force: true });
  }

  private async openSunoManualLogin(account: PlatformAccount, url: string, guard: () => void, artistId?: string) {
    if (process.platform !== "win32") throw Error("SUNO_STANDARD_BROWSER_REQUIRED");
    if (this.regularMusicTasks.has(account.id) || this.taskWindows.usesAccount(account.id))
      throw Error("SUNO_ACCOUNT_BUSY");
    const executablePath = windowsChromiumExecutable("chrome") ?? windowsChromiumExecutable("msedge");
    if (!executablePath) throw Error("SUNO_STANDARD_BROWSER_REQUIRED");
    guard();
    await this.closeAccount(account.id);
    guard();
    const profile = accountBrowserDirectory(this.root, account.id);
    fs.mkdirSync(profile, { recursive: true });
    const child = spawn(executablePath, [`--user-data-dir=${profile}`, ...browserMaximizeArgs, "--new-window", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
    } catch {
      throw Error("SUNO_STANDARD_BROWSER_LAUNCH_FAILED");
    }
    child.unref();
    this.setManualLoginPending(account.id);
    guard();
    return { ...this.status(account.id), workWindow: this.workWindow(account, artistId, true) };
  }

  async webStatus(accountId: string, officialUrl: string) {
    const context = await this.contexts.get(accountId);
    const loginRequired = context?.pages().some(page => !page.isClosed() && isOfficialSignInRoute(page.url(), officialUrl));
    const loginState: AccountLoginState = loginRequired ? "expired" : "unknown";
    return { ...this.status(accountId), loginState };
  }

  async neteaseStatus(accountId: string) {
    const context = await this.contexts.get(accountId);
    const state = await inspectNeteaseSession(context);
    const loginIssue = context && await this.neteaseLogin?.reason(context);
    const loggedIn = state.loggedIn && !loginIssue;
    return {
      ...this.status(accountId), ...state,
      loggedIn, loginIssue,
      loginState: loggedIn ? "valid" as const : "unknown" as const,
      profileVerified: loggedIn,
      profile: loggedIn && state.loginName ? { accountKey: state.loginName, maskedAccount: state.loginName, artists: [] } : null,
    };
  }

  async readTianyinPage(accountId: string) {
    const context = await this.contexts.get(accountId);
    const page = context && this.tianyinPages.get(context);
    return page && !page.isClosed() ? page : undefined;
  }

  async withTianyinPage<T>(account: Pick<PlatformAccount, "id" | "provider">, guard: () => void,
    action: (page: Page) => Promise<T>, options?: { closeAfterSuccess?: boolean; requestId?: string; owner?: LyricOwner }) {
    const accountId = account.id;
    guard();
    if (account.provider !== "netease_tianyin" && account.provider !== "netease") throw Error("TIANYIN_ACCOUNT_REQUIRED");
    if (this.tianyinTasks.has(accountId)) throw Error("TIANYIN_ACCOUNT_BUSY");
    this.tianyinTasks.add(accountId);
    let page: Page | undefined;
    try {
      const context = await this.openContext(accountId, account.provider);
      guard();
      const current = this.tianyinPages.get(context);
      page = current && !current.isClosed() ? current :
        context.pages().find(tab => !tab.isClosed() && tab.url() === "about:blank") ?? await context.newPage();
      this.tianyinPages.set(context, page);
      this.enableLoginRecovery(page, accountId, account.provider, platformAccountLoginUrl("netease_tianyin"));
      guard();
      await this.prepareNeteaseLogin(page, account, guard);
      guard();
      const result = await action(page);
      guard();
      if (options?.closeAfterSuccess) {
        const shared = account.provider === "netease" && context.pages().some(tab =>
          tab !== page && !tab.isClosed() && tab.url() !== "about:blank");
        if (!shared) await context.close().catch(() => undefined);
        if (!page.isClosed()) await page.close().catch(() => undefined);
        this.tianyinPages.delete(context);
      }
      return result;
    } catch (error) {
      guard();
      if (page && !(error instanceof Error && error.message === "TIANYIN_RUN_STOPPED")) {
        const code = error instanceof Error && /^TIANYIN_[A-Z_]{1,80}$/u.test(error.message)
          ? error.message : "TIANYIN_BROWSER_ACTION_FAILED";
        await captureAutomationFailure(this.root, "tianyin", "tianyin-lyrics", page, code,
          options?.owner?.runId ?? options?.requestId, undefined, options?.owner?.attemptId).catch(() => undefined);
      }
      throw error;
    } finally {
      this.tianyinTasks.delete(accountId);
    }
  }

  async doubaoStatus(accountId: string) {
    const context = await this.contexts.get(accountId);
    const page = context?.pages().find(tab => !tab.isClosed() && tab.url().startsWith(doubaoOrigin + "/"));
    return { ...this.status(accountId), loginState: page ? await doubaoLoginState(page) : "unknown" as const };
  }

  async withDoubaoChat<T>(accountId: string, mode: DoubaoLyricOptions["mode"], signal: AbortSignal,
    run: (chat: DoubaoChat, reportFailure: (reason: string) => Promise<void>) => Promise<T>,
    requestId?: string, owner?: LyricOwner) {
    signal.throwIfAborted();
    const headless = (this.automationMode() ?? defaultAutomationBrowserMode) === "background";
    const existing = this.contexts.get(accountId);
    if (this.doubaoTasks.has(accountId)) throw Error("DOUBAO_ACCOUNT_BUSY");
    this.doubaoTasks.set(accountId, { ownsProfile: !existing });
    let isolated: Awaited<ReturnType<LaunchAccountTaskWindow>> | undefined;
    let context: BrowserContext | undefined, page: Page | undefined;
    const close = async () => {
      if (isolated) await isolated.close();
      else if (!existing && context) await context.close();
      else if (page && !page.isClosed()) await page.close();
    };
    const abort = () => { void close().catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      context = await this.openContext(accountId, "doubao_web", headless);
      signal.throwIfAborted();
      if (existing && this.contextHeadless.get(accountId) !== headless) {
        const state = await context.storageState({ indexedDB: true });
        const host = new URL(doubaoOrigin).hostname;
        isolated = await this.launchTask("doubao_web", {
          cookies: state.cookies.filter(c => c.domain === host || c.domain.startsWith(".") && host.endsWith(c.domain)),
          origins: state.origins.filter(entry => entry.origin === doubaoOrigin),
        }, headless);
      }
      signal.throwIfAborted();
      page = (!existing && context.pages().find(tab => tab.url() === "about:blank")) || await (isolated?.context ?? context).newPage();
      this.doubaoTaskPages.add(page);
      this.enableLoginRecovery(page, accountId, "doubao_web", platformAccountLoginUrl("doubao_web"));
      if (!headless) await showBrowserPage(page);
      signal.throwIfAborted();
      const chat = await prepareDoubaoChat(page, mode, signal);
      return await run(chat, async reason => {
        if (!signal.aborted) await captureAutomationFailure(this.root, "doubao_web", "doubao-record-answer", page,
          /^DOUBAO_[A-Z_]{1,80}$/u.test(reason) ? reason : "DOUBAO_REPLY_INVALID",
          owner?.runId ?? requestId, undefined, owner?.attemptId).catch(() => undefined);
      });
    } catch (error) {
      // The task owns the tab only until the finally block closes it.
      if (!signal.aborted && page) {
        const code = error instanceof Error && /^DOUBAO_[A-Z_]{1,80}$/u.test(error.message)
          ? error.message : "DOUBAO_BROWSER_ACTION_FAILED";
        await captureAutomationFailure(this.root, "doubao_web", "doubao-chat", page, code,
          owner?.runId ?? requestId, undefined, owner?.attemptId).catch(() => undefined);
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      await close().catch(() => undefined);
      this.doubaoTasks.delete(accountId);
    }
  }

  async miguStatus(accountId: string, verifyLogin?: (marker: string, page: Page) => void | Promise<void>) {
    const context = await this.contexts.get(accountId);
    const page = context?.pages().find(tab => !tab.isClosed() && !this.miguTaskPages.has(tab) &&
      tab.url().startsWith(miguOrigin + "/"));
    const marker = page && await miguPortalLoginMarker(page).catch(() => undefined);
    if (marker && page) await verifyLogin?.(marker, page);
    const loginState: AccountLoginState = marker ? "valid" : "unknown";
    return { ...this.status(accountId), loginState };
  }

  async qishuiStatus(accountId: string) {
    const status = this.status(accountId);
    const pending = this.contexts.get(accountId);
    const context = pending ? await pending : null;
    const page = context?.pages().find(tab => !tab.isClosed() && tab.url().startsWith(qishuiOrigin+'/'));
    return { ...status, qishuiState: page ? await inspectQishuiSession(page) : "closed" as const };
  }

  async puleStatus(accountId: string) {
    const tabs = await puleTabs(await this.contexts.get(accountId));
    const status = this.status(accountId);
    if (!status.opened) return { ...status, puleState: "closed" as const };
    const puleState: PuleSessionState = tabs.find(tab => tab.state === "signed_in")?.state
      ?? tabs.find(tab => tab.state === "login_required")?.state
      ?? "unverified";
    return { ...status, puleState };
  }

  async qishuiPage(accountId:string, planRunId?: string):Promise<Page>{
    const automated = await Promise.all([...(this.qishuiAutomationContexts.get(accountId)?.values() ?? [])]
      .filter(entry => entry.planRunId === planRunId).map(async entry => (await entry.ready).context));
    const automatedPages=automated.flatMap(context=>context.pages())
      .filter(p=>!p.isClosed()&&!isQishuiStudioPage(p)&&p.url().startsWith(qishuiOrigin+'/console/'));
    const contexts = planRunId || automatedPages.length ? [] : [await this.contexts.get(accountId)];
    const pages=[...automatedPages,...contexts.flatMap(context=>context?.pages()??[])
      .filter(p=>!p.isClosed()&&!isQishuiStudioPage(p)&&p.url().startsWith(qishuiOrigin+'/console/'))];
    if(pages.length!==1)throw Error(pages.length?'QISHUI_MULTIPLE_TABS':'QISHUI_WINDOW_REQUIRED');
    return pages[0];
  }

  private qishuiAutomationBrowser(mode: AutomationBrowserMode) {
    const existing = this.qishuiAutomationBrowsers.get(mode);
    if (existing) return existing;
    const pending = chromium.launch(automationBrowserLaunchOptions(mode));
    const forgetBrowser = () => {
      if (this.qishuiAutomationBrowsers.get(mode) === pending) this.qishuiAutomationBrowsers.delete(mode);
    };
    this.qishuiAutomationBrowsers.set(mode, pending);
    void pending.then(browser => browser.once("disconnected", forgetBrowser), forgetBrowser);
    return pending;
  }

  private readQishuiAutomationLogin(accountId: string) {
    const existing = this.qishuiLoginReads.get(accountId);
    if (existing) return existing;
    const pending = (async (): Promise<QishuiLogin> => {
      const canonical = await this.contexts.get(accountId);
      const profile = accountBrowserDirectory(this.root, accountId);
      const source = canonical ?? (fs.existsSync(profile) ? await this.launch(profile, "qishui", true) : undefined);
      let storageState: AutomationStorageState | undefined;
      let savedSessionStorage: [string, string][] = [];
      if (source) {
        try {
          if (!canonical) {
            const warmup = source.pages()[0] ?? await source.newPage();
            await warmup.goto(qishuiOrigin, { waitUntil: "domcontentloaded", timeout: 8_000 }).catch(() => undefined);
          }
          const state = await source.storageState({ indexedDB: true });
          const host = new URL(qishuiOrigin).hostname;
          storageState = {
            cookies: state.cookies.filter(cookie => {
              const domain = cookie.domain.replace(/^\./u, "");
              return domain === host || cookie.domain.startsWith(".") && host.endsWith("." + domain);
            }),
            origins: state.origins.filter(entry => entry.origin === qishuiOrigin),
          };
          const pages = source.pages().filter(tab => !tab.isClosed() && tab.url().startsWith(qishuiOrigin + "/"));
          const states = await Promise.all(pages.map(inspectQishuiSession));
          const verified = states.findIndex(state => state === "studio_ready" || state === "release_page" || state === "release_form");
          const page = pages[verified >= 0 ? verified : states.findIndex(state => state === "unverified")];
          if (page) savedSessionStorage = await readQishuiSessionStorage(page);
        } finally {
          if (!canonical) await source.close().catch(() => undefined);
        }
      }
      return { storageState, sessionStorage: savedSessionStorage };
    })();
    this.qishuiLoginReads.set(accountId, pending);
    void pending.finally(() => {
      if (this.qishuiLoginReads.get(accountId) === pending) this.qishuiLoginReads.delete(accountId);
    }).catch(() => undefined);
    return pending;
  }

  private async qishuiAutomationSession(accountId: string, mode: AutomationBrowserMode, planRunId?: string, browserOwner?: Browser) {
    let sessions = this.qishuiAutomationContexts.get(accountId);
    if (!sessions) this.qishuiAutomationContexts.set(accountId, sessions = new Map());
    const key = `${mode}:${planRunId ?? ""}`;
    const existing = sessions.get(key);
    if (existing) return existing.ready;
    const forgetSession = () => {
      if (sessions.get(key) === entry) sessions.delete(key);
      if (!sessions.size && this.qishuiAutomationContexts.get(accountId) === sessions)
        this.qishuiAutomationContexts.delete(accountId);
    };
    const ready = (async () => {
      const browser = browserOwner ?? await this.qishuiAutomationBrowser(mode);
      const { storageState, sessionStorage } = await this.readQishuiAutomationLogin(accountId);
      // A plan starts with the account's saved login, then owns its browser state.
      const context = await browser.newContext({ storageState, acceptDownloads: true, viewport: browserViewport(mode === "background") });
      this.qishuiContextScopes.set(context, { browser, mode, planRunId });
      context.once("close", forgetSession);
      if (mode === "visible") await observeVisibleBrowserWindows(context);
      return { context, close: () => context.close(), sessionStorage, openingPages: 0 };
    })();
    const entry = { mode, planRunId, ready };
    sessions.set(key, entry);
    try { return await ready; }
    catch (error) {
      forgetSession();
      throw error;
    }
  }

  private async openQishuiAutomationPage(accountId: string, url: string, guard: () => void,
    mode: AutomationBrowserMode, studio = false, planRunId?: string, browserOwner?: Browser) {
    const session = await this.qishuiAutomationSession(accountId, mode, planRunId, browserOwner);
    guard();
    if (browserOwner && session.context.browser() !== browserOwner) throw Error("QISHUI_RELEASE_BROWSER_SCOPE_CHANGED");
    const existing = studio ? undefined : session.context.pages().find(tab => !tab.isClosed() &&
      !isQishuiStudioPage(tab) && tab.url().startsWith(qishuiOrigin + "/console/"));
    session.openingPages++;
    let page: Page;
    try { page = existing ?? await session.context.newPage(); }
    finally { session.openingPages--; }
    await restoreQishuiSessionStorage(page, session.sessionStorage);
    this.enableLoginRecovery(page, accountId, "qishui", qishuiCreateUrl, values => { session.sessionStorage = values; });
    if (studio) markQishuiStudioPage(page);
    try {
      if (!existing || page.url() !== url)
        await navigatePlatformPage(page, url, 20_000, { platform: "ACCOUNT", origin: qishuiOrigin, guard });
      if (mode === "visible") await showBrowserPage(page);
      return page;
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }
  }

  async openQishuiStudio(account: PlatformAccount, guard: () => void, requestedMode?: AutomationBrowserMode,
    studioUrl?: string, planRunId?: string) {
    guard();
    if (account.provider !== "qishui" && account.provider !== "miaoxiang") throw Error("QISHUI_ACCOUNT_REQUIRED");
    const mode = requestedMode ?? this.automationMode() ?? defaultAutomationBrowserMode;
    return this.openQishuiAutomationPage(account.id, studioUrl ? QishuiStudioJumpUrlSchema.parse(studioUrl) : qishuiCreateUrl,
      guard, mode, true, planRunId);
  }

  async openQishuiStudioRelease(account: PlatformAccount, url: string, guard: () => void, editor: Page, planRunId?: string) {
    guard();
    if (account.provider !== "qishui") throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
    const scope = this.qishuiContextScopes.get(editor.context());
    if (!scope || editor.isClosed() || !isQishuiStudioPage(editor) || scope.planRunId !== planRunId || !scope.browser.isConnected())
      throw Error("QISHUI_RELEASE_BROWSER_SCOPE_CHANGED");
    const expected = new URL(QishuiAiPublishUrlSchema.parse(url));
    const release = await this.openQishuiAutomationPage(account.id, expected.href, guard,
      scope.mode, true, planRunId, scope.browser);
    const current = new URL(release.url());
    const issuedId = expected.searchParams.get("issuedId");
    if (!QishuiAiPublishUrlSchema.safeParse(current.href).success || (issuedId
      ? current.pathname.replace(/\/$/u, "") !== expected.pathname.replace(/\/$/u, "") ||
        current.searchParams.get("issuedId") !== issuedId
      : current.href !== expected.href)) {
      await release.close().catch(() => undefined);
      throw Error("QISHUI_RELEASE_PAGE_UNVERIFIED");
    }
    return release;
  }

  async closeAccount(accountId:string){
    const recovery = this.recoveryWindows.get(accountId);
    if (recovery) {
      this.recoveryWindows.delete(accountId);
      await recovery.page.catch(() => undefined);
      await recovery.close();
    }
    await this.closeQishuiAutomationSessions(accountId);
    const pending=this.contexts.get(accountId);
    if(pending){
      await(await pending).close();
      if(this.contexts.get(accountId)===pending){
        this.contexts.delete(accountId);
        this.contextHeadless.delete(accountId);
      }
    }
  }

  async closeIdleQishuiStudio(accountId: string, context: BrowserContext, planRunId?: string) {
    const sessions = this.qishuiAutomationContexts.get(accountId);
    if (!sessions) return;
    for (const [key, entry] of sessions) {
      if (entry.planRunId !== planRunId) continue;
      const session = await entry.ready.catch(() => undefined);
      if (session?.context !== context) continue;
      if (this.qishuiAutomationContexts.get(accountId) !== sessions || sessions.get(key) !== entry ||
        session.openingPages || context.pages().some(page => !page.isClosed())) return;
      const browser = this.qishuiAutomationBrowsers.get(entry.mode);
      sessions.delete(key);
      if (!sessions.size) this.qishuiAutomationContexts.delete(accountId);
      try { await session.close(); }
      finally { await this.closeUnusedQishuiBrowser(entry.mode, browser); }
      return;
    }
  }

  private async closeUnusedQishuiBrowser(mode: AutomationBrowserMode, browser?: Promise<Browser>) {
    if (!browser || this.qishuiAutomationBrowsers.get(mode) !== browser ||
      [...this.qishuiAutomationContexts.values()].some(sessions => [...sessions.values()].some(entry => entry.mode === mode))) return;
    this.qishuiAutomationBrowsers.delete(mode);
    await (await browser).close();
  }

  private async closeQishuiAutomationSessions(accountId: string) {
    const sessions = this.qishuiAutomationContexts.get(accountId);
    this.qishuiAutomationContexts.delete(accountId);
    if (!sessions) return;
    await this.closeQishuiSessionEntries([...sessions.values()]);
  }

  async closeQishuiPlanSessions(runId: string) {
    const closing: QishuiSessionEntry[] = [];
    for (const [accountId, sessions] of this.qishuiAutomationContexts) {
      for (const [key, entry] of sessions) {
        if (entry.planRunId !== runId) continue;
        closing.push(entry);
        sessions.delete(key);
      }
      if (!sessions.size) this.qishuiAutomationContexts.delete(accountId);
    }
    await this.closeQishuiSessionEntries(closing);
  }

  private async closeQishuiSessionEntries(entries: QishuiSessionEntry[]) {
    const closing = entries.map(({ mode, ready: session }) => ({ mode, session, browser: this.qishuiAutomationBrowsers.get(mode) }));
    await Promise.allSettled(closing.map(async ({ session }) => (await session).close()));
    await Promise.allSettled(closing.map(({ mode, browser }) => this.closeUnusedQishuiBrowser(mode, browser)));
  }

  private openContext(accountId: string, provider: PlatformAccount["provider"], headless = false) {
    const existing = this.contexts.get(accountId);
    if (existing) return existing;
    const profile = accountBrowserDirectory(this.root, accountId);
    const loginRead = this.loginReads.get(accountId);
    const launch = () => this.launch(profile, provider, headless);
    const started = (loginRead ? loginRead.catch(() => undefined).then(launch) : launch())
      .then(context => {
        if (provider === "suno" && fs.existsSync(this.manualLoginMarker(accountId)))
          this.clearManualLoginPending(accountId);
        context.on("close", () => {
          this.ownedSunoWindows.delete(started);
          if (this.contexts.get(accountId) === started) {
            this.contexts.delete(accountId);
            this.contextHeadless.delete(accountId);
          }
        });
        return context;
      })
      .catch(error => {
        if (this.contexts.get(accountId) === started) {
          this.contexts.delete(accountId);
          this.contextHeadless.delete(accountId);
        }
        if (provider === "suno" && fs.existsSync(this.manualLoginMarker(accountId)))
          throw Error("SUNO_STANDARD_BROWSER_CLOSE_REQUIRED", { cause: error });
        if (provider === "netease") {
          // Windows Chromium can exit with RESULT_CODE_PROFILE_IN_USE before printing a lock message.
          const busy = error instanceof Error && (
            /ProcessSingleton|SingletonLock|(?:user data directory|profile) is already in use/i.test(error.message) ||
            /opening in existing browser session|正在现有的浏览器会话中打开|\bexitCode=21\b/i.test(error.message)
          );
          throw Error(busy ? "NETEASE_PROFILE_IN_USE" : "NETEASE_BROWSER_START_FAILED", { cause: error });
        }
        throw error;
      });
    this.contexts.set(accountId, started);
    this.contextHeadless.set(accountId, headless);
    return started;
  }

  private openMusicContext(accountId: string, provider: MusicWindowProvider, mode?: AutomationBrowserMode) {
    const headless = mode === "background";
    if (this.contexts.has(accountId) && this.contextHeadless.get(accountId) !== headless)
      throw Error(provider === "yourmusic" ? "PULE_BROWSER_MODE_CONFLICT" : "SUNO_CN_BROWSER_MODE_CONFLICT");
    return this.openContext(accountId, provider, headless);
  }

  private async prepareNeteaseLogin(page: Page, account: Pick<PlatformAccount, "id" | "provider">, guard: () => void) {
    if (!this.neteaseLogin) return;
    try {
      await this.neteaseLogin.ensure(page, account, guard);
    } catch (error) {
      guard();
      const pending = this.neteaseLogin.pending(page.context());
      if (pending) await showBrowserPage(pending.page).catch(() => undefined);
      throw error;
    }
  }

  async openNeteaseAlbum(accountId: string, guard: () => void, onPage?: (page: Page) => void) {
    guard();
    if (this.tianyinTasks.has(accountId)) throw Error("TIANYIN_ACCOUNT_BUSY");
    const context = await this.openContext(accountId, "netease");
    guard();
    const page = await context.newPage();
    onPage?.(page);
    await this.prepareNeteaseLogin(page, { id: accountId, provider: "netease" }, guard);
    guard();
    return page;
  }

  async open(account: PlatformAccount, url: string, guard: () => void, artistId?: string,
    qishuiMode?: AutomationBrowserMode, qishuiPlanRunId?: string) {
    try {
      return await this.openAccountPage(account, url, guard, artistId, qishuiMode, qishuiPlanRunId);
    } catch (error) {
      if (account.provider === "netease" && isBrowserPageClosed(error))
        throw Error("NETEASE_WINDOW_CLOSED", { cause: error });
      throw error;
    }
  }

  private async openAccountPage(account: PlatformAccount, url: string, guard: () => void, artistId?: string,
    qishuiMode?: AutomationBrowserMode, qishuiPlanRunId?: string) {
    guard();
    const recovering = this.recoveryWindows.get(account.id);
    if (recovering && !qishuiMode) {
      const login = await recovering.page;
      guard();
      await showBrowserPage(login);
      return { ...this.status(account.id), workWindow: this.workWindow(account, artistId) };
    }
    const closing = this.closingSunoProfiles.get(account.id);
    if (closing) await closing;
    guard();
    if (this.miguTasks.has(account.id)) throw Error("MIGU_RUN_BUSY");
    if (this.doubaoTasks.get(account.id)?.ownsProfile) throw Error("DOUBAO_ACCOUNT_BUSY");
    if (this.regularMusicTasks.has(account.id)) throw Error("PULE_ACCOUNT_BUSY");
    if (account.provider === "qishui" && qishuiMode) {
      const page = await this.openQishuiAutomationPage(account.id, url, guard, qishuiMode, false, qishuiPlanRunId);
      return {
        ...this.status(account.id),
        workWindow: this.workWindow(account, artistId, true),
        qishuiState: await inspectQishuiSession(page),
      };
    }
    if (this.contextHeadless.get(account.id)) {
      if (account.provider === "suno_cn") throw Error("SUNO_CN_BROWSER_MODE_CONFLICT");
      if (account.provider === "yourmusic") throw Error("PULE_BROWSER_MODE_CONFLICT");
      if (account.provider === "migu") throw Error("MIGU_RUN_BUSY");
    }
    if (account.provider === "suno") return this.openSunoManualLogin(account, url, guard, artistId);
    const pending = this.openContext(account.id, account.provider);
    if (account.provider === "suno_cn") this.ownedSunoWindows.delete(pending);
    const context = await pending;
    guard();
    const origin = new URL(url).origin + "/";
    const puleLogin = account.provider === "yourmusic" && url === puleLoginUrl;
    const sunoTask = account.provider === "suno_cn" && this.taskWindows.usesAccount(account.id);
    const pages = context.pages().filter(tab => !tab.isClosed() && !this.sunoTaskPages.has(tab) && !this.doubaoTaskPages.has(tab) &&
      this.tianyinPages.get(context) !== tab &&
      !isQishuiStudioPage(tab));
    const matchesRoute = (tab: Page) => {
      if (account.provider === "qishui")
        return tab.url().startsWith(qishuiOrigin + (url === qishuiPublishUrl ? "/console/" : "/studio/"));
      if (account.provider === "netease" && url === neteaseUploadUrl)
        return new URL(tab.url()).pathname === new URL(neteaseUploadUrl).pathname;
      return true;
    };
    const existing =
      pages.find((tab) => (tab.url().startsWith(origin) ||
        account.provider === "suno_cn" && tab.url().startsWith(sunoCnOrigin + "/")) && matchesRoute(tab) &&
        (!puleLogin || tab.url() === url || this.puleLoginPages.has(tab))) ??
      (sunoTask ? undefined : pages.find(tab => tab.url() === "about:blank"));
    const page = existing ?? (sunoTask ? await openSunoProfileWindow(context) : await context.newPage());
    guard();
    const neteaseUpload = account.provider === "netease" && url === neteaseUploadUrl;
    let reuse = !!existing && page.url() !== "about:blank";
    if (account.provider === "netease" && this.neteaseLogin) {
      if (this.tianyinTasks.has(account.id)) throw Error("TIANYIN_ACCOUNT_BUSY");
      const prior = page.url();
      await this.prepareNeteaseLogin(page, account, guard);
      guard();
      if (prior !== page.url()) reuse = false;
      if (!neteaseUpload && !reuse && !(await inspectNeteaseSession(context)).loggedIn)
        url = neteaseLoginUrl;
    }
    const uploadFallback = neteaseUpload ? await openNeteaseUploadPage(page, reuse, guard) : false;
    if (!neteaseUpload && !reuse)
      await navigatePlatformPage(page, url, 20_000, {
        platform: "ACCOUNT", origin: url === platformAccountLoginUrl(account.provider) ? new URL(url).origin : undefined,
        waitUntil: account.provider === "yourmusic" ? "commit" : undefined, guard,
      });
    guard();
    if (puleLogin) this.puleLoginPages.add(page);
    if (account.provider === "yourmusic") await repairPuleEntryDisplay(page, guard);
    guard();
    await showBrowserPage(page);
    return {
      ...this.status(account.id),
      workWindow: this.workWindow(account,artistId,true),
      ...(neteaseUpload ? { uploadFallback } : {}),
      ...(account.provider === "qishui" ? { qishuiState: await inspectQishuiSession(page) } : {}),
      ...(account.provider === "yourmusic" ? { puleState: await inspectPuleSession(page) } : {}),
      ...(account.provider === "migu" ? await this.miguStatus(account.id) : {}),
      ...(account.provider === "netease" ? await this.neteaseStatus(account.id) : {}),
      ...(account.provider === "doubao_web" ? await this.doubaoStatus(account.id) : {}),
    };
  }

  async withMiguPage<T>(accountId: string, signal: AbortSignal, run: (page: Page) => Promise<T>) {
    if (this.miguTasks.has(accountId)) throw Error("MIGU_RUN_BUSY");
    signal.throwIfAborted();
    const visible = this.automationMode() === "visible";
    const canonical = this.contexts.get(accountId);
    if (visible && this.contextHeadless.get(accountId)) throw Error("MIGU_RUN_BUSY");
    this.miguTasks.add(accountId);
    let context: BrowserContext | undefined;
    let page: Page | undefined;
    let closeIsolated: (() => Promise<void>) | undefined;
    let closing: Promise<void> | undefined;
    const close = () => closing ??= closeIsolated ? closeIsolated() : canonical ? page?.close() : context?.close();
    const abort = () => { void close()?.catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      context = await this.openContext(accountId, "migu", !visible).catch(() => { throw Error("MIGU_BROWSER_UNAVAILABLE"); });
      signal.throwIfAborted();
      const opener = canonical && context.pages().find(tab => !tab.isClosed() && tab.url().startsWith(miguOrigin + "/"));
      if (canonical && !visible) {
        try {
          const host = new URL(miguOrigin).hostname;
          const state = await context.storageState({ indexedDB: true });
          const cookies = state.cookies.filter(cookie => {
            const domain = cookie.domain.replace(/^\./u, "");
            return domain === host || cookie.domain.startsWith(".") && host.endsWith("." + domain);
          });
          const origins = state.origins.filter(entry => entry.origin === miguOrigin);
          const values = opener ? await opener.evaluate(origin => location.origin === origin
            ? Object.entries(sessionStorage) : [], miguOrigin).catch(() => []) : [];
          signal.throwIfAborted();
          const isolated = await this.launchTask("migu", { cookies, origins }, true);
          closeIsolated = isolated.close;
          signal.throwIfAborted();
          page = await isolated.context.newPage();
          if (values.length) await page.addInitScript(({ origin, values }) => {
            if (location.origin !== origin || window !== window.top) return;
            const marker = "__rainfall_migu_session_restored__";
            if (sessionStorage.getItem(marker)) return;
            for (const [key, value] of values) if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
            sessionStorage.setItem(marker, "1");
          }, { origin: miguOrigin, values });
        } catch {
          signal.throwIfAborted();
          throw Error("MIGU_BROWSER_UNAVAILABLE");
        }
      } else if (opener && await inspectMiguPortalLogin(opener).catch(() => false)) {
        // A same-profile task tab inherits the login window's session storage.
        const [popup] = await Promise.all([
          opener.waitForEvent("popup", { timeout: 4_000 }),
          opener.evaluate(origin => {
            if (location.origin !== origin) return;
            const opened = window.open("about:blank", "_blank");
            if (opened) opened.opener = null;
          }, miguOrigin),
        ]).catch(() => []);
        page = popup;
      }
      page ??= (!canonical ? context.pages().find(tab => tab.url() === "about:blank") : undefined) ?? await context.newPage();
      this.miguTaskPages.add(page);
      this.enableLoginRecovery(page, accountId, "migu", platformAccountLoginUrl("migu"));
      signal.throwIfAborted();
      if (visible) await showBrowserPage(page);
      return await run(page);
    } finally {
      signal.removeEventListener("abort", abort);
      await close()?.catch(() => undefined);
      this.miguTasks.delete(accountId);
    }
  }

  async withPulePage<T>(accountId: string, signal: AbortSignal, run: (page: Page) => Promise<T>,
    options: TaskMusicWindowOptions = {}) {
    if (this.regularMusicTasks.has(accountId) || this.taskWindows.usesAccount(accountId)) throw Error("PULE_ACCOUNT_BUSY");
    signal.throwIfAborted();
    const ownsWindow = !this.contexts.has(accountId);
    const mode = this.automationMode();
    this.regularMusicTasks.add(accountId);
    let pending: Promise<BrowserContext> | undefined;
    let page: Page | undefined;
    const close = async () => {
      if (ownsWindow && pending) await (await pending).close();
      else if (page && !page.isClosed()) await page.close();
    };
    const abort = () => { void close().catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      let context: BrowserContext;
      try {
        pending = this.openMusicContext(accountId, "yourmusic", mode);
        context = await pending;
      } catch (error) {
        if (error instanceof Error && error.message === "PULE_BROWSER_MODE_CONFLICT") throw error;
        throw Error("PULE_BROWSER_UNAVAILABLE");
      }
      signal.throwIfAborted();
      if (!ownsWindow) {
        const signedIn = (await puleTabs(context)).find(tab => tab.state === "signed_in")?.page;
        signal.throwIfAborted();
        if (signedIn) {
          try {
            [page] = await Promise.all([
              signedIn.waitForEvent("popup", { timeout: 4_000 }),
              signedIn.evaluate(origin => {
                if (location.origin !== origin) return;
                // Chromium gives the new tab its own copy of the opener's session storage.
                const taskTab = window.open("about:blank", "_blank");
                if (taskTab) taskTab.opener = null;
              }, puleOrigin),
            ]);
          } catch {
            signal.throwIfAborted();
          }
        }
      }
      const blank = ownsWindow ? context.pages().find(tab => !tab.isClosed() && tab.url() === "about:blank") : undefined;
      page ??= blank ?? await context.newPage();
      this.enableLoginRecovery(page, accountId, "yourmusic", puleCreateUrl);
      signal.throwIfAborted();
      if (mode !== "background") await showBrowserPage(page);
      signal.throwIfAborted();
      return await run(page);
    } catch (error) {
      if (!signal.aborted) await reportMusicWindowFailure(options, page, error);
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      await close().catch(() => undefined);
      this.regularMusicTasks.delete(accountId);
    }
  }

  async withSunoCnPage<T>(accountId: string, signal: AbortSignal, run: (page: Page) => Promise<T>,
    options: TaskMusicWindowOptions = {}) {
    if (this.regularMusicTasks.has(accountId) || this.taskWindows.usesAccount(accountId)) throw Error("PULE_ACCOUNT_BUSY");
    signal.throwIfAborted();
    const mode = this.automationMode();
    let ownsWindow = false;
    this.regularMusicTasks.add(accountId);
    let context: BrowserContext | undefined;
    let page: Page | undefined;
    const close = () => ownsWindow ? context?.close() : page?.close();
    const abort = () => { void close()?.catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    let completed = false;
    try {
      await this.closingSunoProfiles.get(accountId);
      signal.throwIfAborted();
      ownsWindow = !this.contexts.has(accountId);
      context = await this.openMusicContext(accountId, "suno_cn", mode).catch(() => { throw Error("SUNO_CN_BROWSER_UNAVAILABLE"); });
      signal.throwIfAborted();
      page = (ownsWindow ? context.pages().find(tab => tab.url() === "about:blank") : undefined) ?? await context.newPage();
      this.enableLoginRecovery(page, accountId, "suno_cn", sunoCnOrigin);
      if (mode === "visible") await showBrowserPage(page);
      signal.throwIfAborted();
      const result = await run(page);
      completed = true;
      return result;
    } catch (error) {
      if (!signal.aborted) await reportMusicWindowFailure(options, page, error);
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      let retainOnError = false;
      if (!completed && !signal.aborted && !this.contextHeadless.get(accountId)) {
        try {
          retainOnError = typeof options.retainOnError === "function"
            ? options.retainOnError() : options.retainOnError === true;
        } catch { /* A retention check must not hide the original browser error. */ }
      }
      if (!retainOnError) await close()?.catch(() => undefined);
      this.regularMusicTasks.delete(accountId);
    }
  }

  hasInteractiveWork() {
    return this.regularMusicTasks.size > 0 || this.miguTasks.size > 0 ||
      this.doubaoTasks.size > 0 || this.tianyinTasks.size > 0 ||
      [...this.contextHeadless.values()].some(headless => !headless) ||
      [...this.qishuiAutomationContexts.values()].some(entries =>
        [...entries.values()].some(entry => entry.mode === "visible"));
  }

  async close() {
    await Promise.allSettled(
      [this.closeTaskWindows(), ...[...this.contexts.values()].map(async (pending) => {
        await (await pending).close();
      })],
    );
  }
}
