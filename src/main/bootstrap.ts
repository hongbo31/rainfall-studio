import {createPlanAlbumBroker} from './plan-albums';
import {createTmeAlbumBrowserTransport} from './tme/album-browser';
import {createPlanModelBroker} from './plan-center-models';
import {createPlanPublicationBrokers} from './tme/plan-center-publication';
import {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  dialog,
  clipboard,
  shell,
  utilityProcess,
  net,
  safeStorage,
  Tray,
  Menu,
  crashReporter,
  autoUpdater,
  powerMonitor,
} from "electron";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import {createHash} from 'node:crypto';
import { validate } from "../shared/schemas";
import { generatedAudioSizeError } from "../shared/music-download";
import type { Mode, RpcResult } from "../shared/contracts";
import { startBrowserStudio } from "./browser-studio";
import { createManagedMediaResponse } from "./managed-media-response";
import { createInternetRemoteAssist, resolveInternetRemoteSettings } from "./internet-remote-assist";
import { isBridgeChannel, type BridgeChannel } from "../shared/bridge";
import { CredentialVault } from "./credentials";
import {
  ApiCredentials,
  registerApiCredentialHandlers,
} from "./api-credentials";
import { acquireWorkspaceLease, SessionRuntime } from "./session-runtime";
import { resolveDataRoot } from "./data-root";
import { neteaseUploadUrl } from "./netease/session";
import { NeteaseAlbumPublisher, albumErrors } from "./netease/album-publisher";
import { listTianyinWriters, openTianyin, tianyinStatus, writeTianyinLyrics } from "./netease/tianyin";
import {TmeBrowserManager} from './tme/manager';
import {registerTmeBrowserHandlers} from './tme/ipc';
import {TmeLiveManager} from './tme/live';
import {WindowsUiaTransport} from './tme/uia-transport';
import {registerTmeLiveHandlers} from './tme/live-ipc';
import os from 'node:os';
import { nodeHttpsTransport } from '../core/workflow/yourmusic';
import {createLiveMusicBroker} from './live-music';
import {createLiveTextBroker} from './live-text';
import {createProductionFlowBroker,blockedTmePublicationPort} from './production-flow';
import {createTmeAiPrepareBroker,TmeAiNativePort,nativeSnapshot} from './tme/ai-prepare';
import {createTmeAiSubmissionBroker} from './tme/ai-submission';
import {TmeAiCloudSessionManager} from './tme/ai-cloud-session';
import {createAccountIdentityBroker,accountIdentityUiResponse} from './account-identity-broker';
import {fanqieCatalogError} from './fanqie/catalog-session';
import { FanqieDirectoryTrace } from './fanqie/directory-trace';
import { openFanqieWorkIdLogin, withFanqieWorkIdPage } from './fanqie/work-id-page';
import { createFanqieWorkIdRunner } from './fanqie/work-id-runner';
import { isFanqieWorkIdMethod, type FanqieWorkIdCandidate, type FanqieWorkIdMethod, type FanqieWorkIdSave } from '../shared/fanqie-work-id-backfill';
import {createFanqieArtists} from './fanqie/artist-creation';
import {FanqieArtistCreationSchema, type FanqieArtistCreationScope} from '../shared/fanqie-artist';
import {FanqieAccountSessions, splitFanqieAccountInput} from './fanqie/account-sessions';
import {contractSmsRouter} from './fanqie/contract-sms-router';
import {PlatformBrowserSessions, scopedDirectory} from './browser-accounts';
import { MiguPublication, miguPublicationFailure } from "./migu/publication";
import { isMiguLoginMethod, MiguLoginControls } from "./migu/login-controls";
import { miguPortalCreatorId } from "./migu/portal-page";
import { MiguLoginCredentials } from "./migu/login-credentials";
import { NeteaseLoginCredentials } from "./netease/login-credentials";
import { NeteaseLogin } from "./netease/password-login";
import { neteaseTerms } from "../shared/netease-login";
import { miguLoginTerms } from "../shared/migu-login";
import { createPlanMiguDirectoryPublisher } from "./migu/plan-directory-publisher";
import { createPlanNeteaseDirectoryPublisher } from "./netease/plan-directory-publisher";
import { runMiguPortal } from "./migu/portal";
import { MiguPublishSelectionSchema, MiguPublishSourceSchema, MiguPublishStartSchema } from "../shared/migu";
import { createPuleBrowserJobs } from "./pule-browser";
import { puleAudioExtensions, pulePageErrors } from "../shared/pule-browser";
import { platformAccountLoginUrl, platformPageUrls } from "../shared/platform-directory";
import { DoubaoLyricRunner } from "./doubao-lyric-runner";
import { TianyinLyricRunner } from "./tianyin-lyric-runner";
import { tianyinReasonLabels } from "../shared/tianyin-lyrics";
import {AccountWorkWindowSchema, PlatformAccountIdSchema, type PlatformAccount} from '../shared/platform-accounts';
import {createPlanFanqiePublisher} from './fanqie/plan-publisher';
import {createPlanFanqieDirectoryPublisher} from './fanqie/plan-directory-publisher';
import {createPlanPuleRunner} from './plan-pule';
import {importPlanBrowserSteps} from './plan-browser-step-import';
import {createUnifiedPublishBroker,createTmeAiTransportProvider} from './tme/unified-publish';
import {externalReceiptBarrier,persistExternalReceiptBarrier,persistExternalReceiptStop} from './tme/external-receipt-barrier';
import {installNativeDiagnostics} from './native-diagnostics';
import {createAppUpdater} from './app-updater';
import {canRelaunchUpdateInBackground, showDesktopWindowOnStartup, updateRelaunchArguments} from './app-update-relaunch';
import {consumeLegacyUpdate} from './legacy-update-relaunch';
import {createElectronDeltaFetcher, prepareAppUpdateDelta, watchNativeAppUpdate} from './app-update-delta';
import type {AppUpdateStatus} from '../shared/app-update';
import {cleanupExpiredDiagnostics} from './diagnostic-retention';
import { createAutomationBrowserSettings } from './automation-browser-settings';
import { automationScreenshotFile, captureAutomationFailure, interruptedExportStatus, listAutomationFailures, readAutomationFailureHistory } from './automation-diagnostics';
import { browserStepQuery, markBrowserStage, readBrowserStepLogs, recordBrowserStep, traceBrowserOperation, withBrowserStepLog } from './browser-step-log';
import {cleanupExpiredCrashReports} from './runtime-artifact-retention';
import {scheduleBuildCacheRetention} from './build-cache-retention';
import {sweepPreparedRetention} from './fanqie/prepared-retention';
import {confirmedPreparedCleanup} from './fanqie/completed-prepared';
import {schedulePreparedRetention} from './fanqie/prepared-retention-schedule';
import {PerformanceTelemetry} from './performance-telemetry';
import {chooseInboxBridgeProject} from './inbox-bridge';
import {chooseDirectoryTaskSource} from './directory-tasks';
import { DownloadArchiveRevisionSchema, downloadArchiveErrors, isConfiguredDownloadKind } from '../shared/download-archive';
import { defaultFanqieAccountId } from '../shared/platform-accounts';
import {createProviderTextBroker} from './provider-text';
import {createMaterialWorkbenchBroker} from './material-workbench';
import {createPlanCoverImageRunner, resizeCover} from './plan-cover-image';
import {createPlatformImageGenerator} from './platform-image';
import {platformImageFailure} from '../shared/platform-image';
import {pathToFileURL} from 'node:url';
import {offlineAcceptanceEnabled,offlineAcceptanceInvocationAllowed,offlineAudioSelectionScope,offlineBackupExportDestination,offlineBackupRestoreScope,offlineConfiguredExportRoot,offlineLyricPreviewWorkId,offlineMaterialsExportBatchId,offlinePlanDetailRunId,offlinePlanMaterialItemId,offlineTaskControlIds,offlineWorkAssetSelectionScope,offlineWorkAudioExportScope} from '../shared/offline-acceptance';
import {startPublishWorkbench,type WorkbenchRequest} from './publish-workbench';
import {QishuiStudioJumpUrlSchema,qishuiPublishUrl,QishuiReleaseSchema} from '../shared/qishui';
import {QishuiFillSchema,QishuiJobSchema,QishuiAuthorizationSchema,QishuiAcceptSchema} from '../shared/qishui';
import {PlanWorkflowQishuiSubmittedSchema,type PlanWorkflowQishuiJob} from '../shared/plan-workflow-publication';
import {QishuiFlow,isQishuiCatalogFailure} from './qishui-flow';
import { QishuiStudio, type OpenQishuiStudioRelease, type QishuiPlanExecution } from "./qishui-studio";
import { canRetryQishuiAiRelease, qishuiAiOriginalReleaseRetry, qishuiAiExportResume, qishuiAiExportReview, qishuiClassicRenameResume, qishuiStudioSchemas, resolveQishuiPlanStyle,
  type QishuiStudioInput, type QishuiStudioRun, type QishuiStudioSettings } from "../shared/qishui";
import type { PlanCenterRun } from "../shared/plan-center";
import { isQishuiStudioWorkflow } from "../shared/plan-workflow-graph";
import { createMembershipAccess } from "./membership";
import { createMembershipDiscovery } from "./membership-discovery";
import { createMembershipLoginStore } from "./membership-login-store";
import { membershipServiceConfigPath, readMembershipServiceEndpoint } from "./membership-endpoint";
import { membershipInvitationFromArguments, membershipInvitationHandler, membershipInvitationScheme } from "./membership-invite";
import { createManagedAccountSlots } from "./membership-account-slots";
import { membershipDevicePath, readMembershipDeviceId } from "./membership-device";
const offlineAcceptance=offlineAcceptanceEnabled();
const membershipOverride = offlineAcceptance ? "" : process.env.RAINFALL_MEMBERSHIP_URL?.trim() ||
  readMembershipServiceEndpoint(membershipServiceConfigPath()) || "";
const membershipServiceEndpoint = offlineAcceptance ? "" : membershipOverride || process.env.RAINFALL_MEMBERSHIP_RELEASE_URL || "";
const membershipAccess = createMembershipAccess(
  membershipServiceEndpoint,
  {
    openExternal: url => shell.openExternal(url),
    membershipEnabled: process.env.RAINFALL_MEMBERSHIP_ENABLED === "1",
    resolveEndpoint: offlineAcceptance || membershipOverride ? undefined : createMembershipDiscovery(
      process.env.RAINFALL_MEMBERSHIP_DISCOVERY_URL || "", process.env.RAINFALL_MEMBERSHIP_DISCOVERY_KEY || ""),
    getDeviceId: () => readMembershipDeviceId(membershipDevicePath(app.getPath("appData"))),
    loginStore: createMembershipLoginStore(
      path.join(path.dirname(membershipDevicePath(app.getPath("appData"))), "membership-login.bin"), safeStorage),
  },
);
const internetRemoteAssist = createInternetRemoteAssist({
  settings: () => resolveInternetRemoteSettings(),
  tokenForOrigin: membershipAccess.tokenForOrigin,
  available: () => mode === "production" && !switching && !closing && !offlineAcceptance && membershipAccess.canUse(),
  openExternal: url => shell.openExternal(url),
  writeClipboard: text => clipboard.writeText(text),
  onContractSms: snapshot => contractSmsRouter.update(snapshot),
});
const startingInvitation = membershipInvitationFromArguments(process.argv);
if (startingInvitation) membershipAccess.acceptInvitation(startingInvitation);
const managedAccountSlots = createManagedAccountSlots(membershipAccess, (method, input) => rpc(method, input), () => coreGeneration);

async function syncMembershipPolicy(allowed = membershipAccess.canUse()) {
  if (!membershipAccess.entitlementsEnabled) return allowed;
  const member = membershipAccess.memberId();
  const policy = allowed ? await membershipAccess.readPolicy() : null;
  const fresh = Boolean(policy) && allowed && membershipAccess.canUse() && member === membershipAccess.memberId();
  if (member !== membershipAccess.memberId()) return false;
  try {
    child?.postMessage({ kind: "membership-access", allowed: fresh, policy });
  } catch { /* Core can be restarting. */ }
  return fresh;
}

async function requirePlatform(platformKeys: string[], moduleKey = "platform-management", operation = "open", opening = false) {
  if (!membershipAccess.required) return;
  if (!membershipAccess.entitlementsEnabled) {
    if (!await membershipAccess.authorizeWorkspace()) return membershipAccess.denied();
    return;
  }
  const result = await membershipAccess.checkOperation({ operation, moduleKey, platformKeys });
  if (result.ok) return;
  if (opening && result.error.code === "MODULE_NOT_OPEN") return {
    ok: false as const, error: { ...result.error, message: "该功能还未开发完成" },
  };
  return result;
}

function workbenchPlatform(method: string, input: any) {
  if (method.startsWith("netease.album.")) return ["netease"];
  if (method.startsWith("migu.")) return ["migu"];
  if (method.startsWith("qishui.studio.")) return ["miaoxiang"];
  if (method.startsWith("publish.qishui.")) return ["qishui"];
  if (method.startsWith("puleBrowser.")) return ["yourmusic"];
  if (method.startsWith("sunoCnBrowser.")) return ["suno_cn"];
  if (method === "fanqie.artistCreate") return ["fanqie"];
  if (method === "publish.simple" && Array.isArray(input?.targets)) return input.targets as string[];
  if (method === "platformImage.generate" && typeof input?.providerId === "string") {
    return typeof input.platform === "string" ? [input.providerId, input.platform] : [input.providerId];
  }
  return [];
}

async function checkDirectPlatform(method: string, input: unknown) {
  if (!membershipAccess.required || /\.(status|history|historyPage|stop|cancel|reconcile|checkReceipt)$/u.test(method)) return;
  const keys = workbenchPlatform(method, input);
  if (keys.length) return requirePlatform(keys, method === "publish.simple" ? "publish" : "platform-management", method);
}
const performanceHeadless=offlineAcceptance&&process.argv.includes('--rainfall-perf-headless');
const browserOnly = process.argv.includes("--rainfall-browser");
const browserNoOpen = browserOnly && process.argv.includes("--rainfall-browser-no-open");
const browserFresh = browserOnly && process.argv.includes("--rainfall-browser-fresh");
const performanceFixture=performanceHeadless||offlineAcceptance&&browserNoOpen&&browserFresh;
const taskControlIds=performanceFixture?offlineTaskControlIds():[];
const planDetailRunId=performanceFixture?offlinePlanDetailRunId():undefined;
const planMaterialItemId=performanceFixture?offlinePlanMaterialItemId():undefined;
const lyricPreviewWorkId=performanceFixture?offlineLyricPreviewWorkId():undefined;
const audioSelectionScope=performanceFixture?offlineAudioSelectionScope()??null:undefined;
const workAssetSelectionScope=performanceFixture?offlineWorkAssetSelectionScope():undefined;
const workAudioExportScope=performanceFixture?offlineWorkAudioExportScope():undefined;
const materialsExportBatchId=performanceFixture?offlineMaterialsExportBatchId():undefined;
const backupExportDestination=performanceFixture?offlineBackupExportDestination():undefined;
const backupRestoreScope=performanceFixture?offlineBackupRestoreScope():undefined;
let restoringWorkspace=false;
let browserStudio: ReturnType<typeof startBrowserStudio> | undefined;
let appUpdater: ReturnType<typeof createAppUpdater> | undefined;
let liveManagerForUpdate: TmeLiveManager | undefined;
let tmeWorkInProgress = () => false;
let mainOperationsInProgress = 0;
function trackMainOperation<T>(run: () => T | Promise<T>): Promise<T> {
  mainOperationsInProgress++;
  return Promise.resolve().then(run).finally(() => { mainOperationsInProgress--; });
}
const browserCaller = Symbol("authenticated browser session");
type Invocation = Electron.IpcMainInvokeEvent | typeof browserCaller;
type Handler = (event: Invocation, ...args: any[]) => Promise<RpcResult> | RpcResult;
const browserHandlers = new Map<BridgeChannel, Handler>();
const performanceTraceContext = new AsyncLocalStorage<string>();
const performanceTraceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function registerHandler(channel: string, handler: Handler) {
  const invoke:Handler=(event,...args)=>{
    if(channel!=='rainfall:call')return handler(event,...args);
    const supplied=args[2],traceId=typeof supplied==='string'&&performanceTraceIdPattern.test(supplied)?supplied:randomUUID();
    return performanceTraceContext.run(traceId,()=>handler(event,...args));
  };
  const tracedHandler: Handler = (event, ...args) => {
    const method = args[0];
    if (channel === "rainfall:call" && typeof method === "string" && method.startsWith("membership.")) {
      return safe(async () => {
        trusted(event);
        const result = await membershipAccess.handle(method.slice("membership.".length), args[1]);
        if (method === "membership.logout") await syncMembershipPolicy(false);
        return result;
      });
    }
    if (!membershipAccess.required || channel === "rainfall:performance-telemetry") return invoke(event, ...args);
    return safe(async () => {
      trusted(event);
      if (!await membershipAccess.authorizeWorkspace()) {
        await syncMembershipPolicy(false);
        return membershipAccess.denied();
      }
      if (!membershipAccess.entitlementsEnabled) return invoke(event, ...args);
      if (channel === "rainfall:call" && typeof method === "string") {
        const failure = await checkDirectPlatform(method, args[1]);
        if (failure) return failure;
      }
      if (typeof method === "string" && !/^(status|history|close|stop|reconcile|cancel|disconnect)/i.test(method)) {
        const keys = channel === "rainfall:fanqie-upload" || channel === "rainfall:fanqie-catalog" ? ["fanqie"]
          : channel === "rainfall:tme-ai-prepare" || channel === "rainfall:tme-ai-submission" ? ["tme"]
          : channel === "rainfall:netease-tianyin" ? ["netease_tianyin"]
          : channel === "rainfall:netease-session" ? ["netease"] : [];
        if (keys.length) {
          const failure = await requirePlatform(keys, "platform-management", channel, method === "open");
          if (failure) return failure;
        }
      }
      return invoke(event, ...args);
    });
  };
  const guardedHandler: Handler = (event, ...args) => {
    if (channel === "rainfall:performance-telemetry" ||
        channel === "rainfall:call" && typeof args[0] === "string" && args[0].startsWith("appUpdate."))
      return tracedHandler(event, ...args);
    if (closing) return { ok: false, error: { code: "WORKSPACE_UNAVAILABLE", message: "工作区暂不可用。" } };
    return trackMainOperation(() => tracedHandler(event, ...args));
  };
  if (isBridgeChannel(channel)) browserHandlers.set(channel, guardedHandler);
  ipcMain.handle(channel, guardedHandler);
}

async function browserDispatch(channel: BridgeChannel, args: unknown[]): Promise<RpcResult> {
  const handler = browserHandlers.get(channel);
  const restoreStatusRead = restoringWorkspace && channel === "rainfall:call" && (args[0] === "snapshot" || args[0] === "snapshot.workspace" || args[0] === "snapshot.revision");
  if (!handler || closing || (switching && !restoreStatusRead)) return { ok: false, error: { code: "WORKSPACE_UNAVAILABLE", message: "工作区暂不可用。" } };
  if (offlineAcceptance && !offlineAcceptanceInvocationAllowed(channel, args, taskControlIds, planDetailRunId, planMaterialItemId, lyricPreviewWorkId, audioSelectionScope, workAssetSelectionScope, workAudioExportScope, materialsExportBatchId, !!backupExportDestination, !!backupRestoreScope)) {
    return { ok: false, error: { code: "OFFLINE_ACCEPTANCE_ACTION_DISABLED", message: "离线验收仅允许本地素材操作与发布预检" } };
  }
  return handler(browserCaller, ...args);
}

async function openBrowserStudio(open = true) {
  if (closing) throw Error("WORKSPACE_UNAVAILABLE");
  const studio = browserStudio ??= startBrowserStudio(path.join(__dirname, "ui"), {
    dispatch: browserDispatch,
    media: request => request.url.startsWith("media:") ? readMedia(request) : readMaterialCover(request),
    membershipRequired: membershipAccess.required,
  });
  const url = await studio.ready.catch(error => {
    if (browserStudio === studio) browserStudio = undefined;
    throw error;
  });
  if (open) await shell.openExternal(url);
  return url;
}
let publishWorkbench:ReturnType<typeof startPublishWorkbench>|undefined;
let offlineNetworkBlocks=0;
const offlineInvocationCounts:Record<string,number>={};
if(offlineAcceptance){
 const registerHandle=ipcMain.handle.bind(ipcMain);
 ipcMain.handle=(channel,listener)=>registerHandle(channel,(event,...args)=>{
  if(!offlineAcceptanceInvocationAllowed(channel,args,taskControlIds,planDetailRunId,planMaterialItemId,lyricPreviewWorkId,audioSelectionScope,workAssetSelectionScope,workAudioExportScope,materialsExportBatchId,!!backupExportDestination,!!backupRestoreScope))return{ok:false,error:{code:'OFFLINE_ACCEPTANCE_ACTION_DISABLED',message:'离线验收仅允许本地素材操作与发布预检'}};
  const method=args[0] as string;offlineInvocationCounts[method]=(offlineInvocationCounts[method]??0)+1;
  return listener(event,...args);
 });
 app.on('web-contents-created',(_event,contents)=>{
  contents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_details,callback)=>{offlineNetworkBlocks++;callback({cancel:true});});
 });
}
protocol.registerSchemesAsPrivileged([
  {scheme:'material-cover',privileges:{standard:true,secure:true,supportFetchAPI:true}},
  {
    scheme: "app",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "media",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);
const rootArgIndex=process.argv.indexOf('--rainfall-data-root');
const startupRoot=rootArgIndex>=0?process.argv[rootArgIndex+1]:undefined;
if(rootArgIndex>=0&&(!startupRoot||!path.isAbsolute(startupRoot)))throw Error('ABSOLUTE_DATA_ROOT_REQUIRED');
const root = resolveDataRoot(process.env.RAINFALL_DATA_ROOT??startupRoot,
  process.env.RAINFALL_PREVIEW_DATA_ROOT, app.getPath("appData"));
const performanceTelemetry = new PerformanceTelemetry(root);
fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
app.setPath("userData", path.join(root, "runtime"));
app.setPath("crashDumps", path.join(root, "runtime", "crashes"));
installNativeDiagnostics({root,app,processEvents:process,crashReporter,metadata:{pid:process.pid,appVersion:app.getVersion(),electronVersion:process.versions.electron}});
app.disableHardwareAcceleration();
let switching = false;
let restarts = 0;
let mode: Mode =
  process.env.RAINFALL_MODE === "simulation" ? "simulation" : "production";
let child: ReturnType<typeof utilityProcess.fork>;
let window: BrowserWindow | undefined;
const showOpenDialog = (options: Electron.OpenDialogOptions) =>
  window?.isVisible() ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options);
const showSaveDialog = (options: Electron.SaveDialogOptions) =>
  window?.isVisible() ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options);
const showMessageBox = (options: Electron.MessageBoxOptions) =>
  window?.isVisible() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
let lease: Awaited<ReturnType<typeof acquireWorkspaceLease>> | undefined;
let tray: Tray | undefined;
const sessionRuntime = new SessionRuntime({
  show: () => {
    if (browserOnly && !window?.isVisible()) {
      if (!browserNoOpen) void openBrowserStudio().catch(() => undefined);
      return;
    }
    window?.show();
    window?.focus();
  },
  hide: () => window?.hide(),
  tray: enabled => setTrayEnabled(enabled || (browserOnly && !browserNoOpen)),
  login: enabled => {
    const args = [
      ...(process.defaultApp ? [app.getAppPath()] : []),
      "--rainfall-data-root", root, "--rainfall-background",
      ...(browserOnly ? ["--rainfall-browser"] : []),
    ];
    app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args });
  },
  pause: () => {
    invalidateMusicBrowserJobs("PULE_STOPPED");
    void rpc("internal.pauseAutomation").catch(() => undefined);
  },
  quit: () => app.quit(),
});
function setTrayEnabled(enabled: boolean) {
    if (!enabled) {
      tray?.destroy();
      tray = undefined;
      return;
    }
    if (!tray) {
      tray = new Tray(path.join(app.getAppPath(), "assets", "rainfall.ico"));
      tray.setToolTip("Rainfall Studio · 后台运行；关机和注销时不执行");
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "打开工作台", click: () => sessionRuntime.open() },
          { label: "暂停自动创作", click: () => sessionRuntime.pause() },
          { label: "退出应用", click: () => sessionRuntime.quit() },
        ]),
      );
      tray.on("double-click", () => sessionRuntime.open());
    }
}
// Only saved user runtime preferences activate background execution or login registration.
let ready: Promise<void>;
let coreGeneration = 0;
let interruptTme:()=>void=()=>{};
let importEpoch = 0;
const apiCredentials = new ApiCredentials({
  recordLockTiming: (name, queueWaitMs, durationMs) => performanceTelemetry.record('main', {
    kind: 'credential-lock', name, queueWaitMs, durationMs,
  }),
  invalidateMusicModelEvidence: async (identity) => {
    const result=await rpc('internal.planCenter.invalidateModelEvidence',identity);
    if(!result.ok)throw Error(result.error.code);
  },
  connectionRequest: nodeHttpsTransport,
  textRequest: nodeHttpsTransport,
  vault: new CredentialVault(path.join(root, "credentials"), safeStorage),
  context: () => ({
    mode: switching || closing ? "unavailable" : mode,
    generation: coreGeneration,
  }),
  getProfile: async (id) => {
    const result = await rpc("apiProfile.list");
    if (!result.ok) throw Error("PROFILE_LOOKUP_FAILED");
    return result.value.find((profile: { id: string }) => profile.id === id);
  },
});
const generatePlatformImage = createPlatformImageGenerator({
  stepLogRoot: root,
  rpc,
  credentials: apiCredentials,
  captureWorkspace: () => {
    const generation = coreGeneration;
    const epoch = importEpoch;
    return () => {
      if (offlineAcceptance || mode !== "production") throw Error("PRODUCTION_REQUIRED");
      if (switching || closing || generation !== coreGeneration || epoch !== importEpoch) throw Error("WORKSPACE_CHANGED");
    };
  },
});
const planModels=createPlanModelBroker({credentials:apiCredentials,rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration});
const liveMusic=createLiveMusicBroker({root,credentials:apiCredentials,rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing});
const liveText=createLiveTextBroker({credentials:apiCredentials,rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration});
const productionTransport=new WindowsUiaTransport(path.join(__dirname,'tme-uia-host.ps1'));
const productionFlow=createProductionFlowBroker({stagingDirectory:path.join(root,"staging"),credentials:apiCredentials,rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,publication:blockedTmePublicationPort(productionTransport)});
const tmeAiNative=new TmeAiNativePort(path.join(__dirname,'tme-ai-uia-host.ps1'));
const tmeAiCloud=new TmeAiCloudSessionManager({diagnosticsRoot:root,enableExistingAlbum:true,available:()=>mode==='production'&&!switching&&!closing});
const accountIdentity=createAccountIdentityBroker({session:tmeAiCloud,rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration});
const automationBrowsers = createAutomationBrowserSettings(root);
const neteasePasswords = new NeteaseLoginCredentials(root, safeStorage);
const accountBrowsers = new PlatformBrowserSessions(root, undefined, undefined, automationBrowsers.get,
  () => mode === "production" && !offlineAcceptance && !switching && !closing, new NeteaseLogin(neteasePasswords));
async function checkBrowserLyricDispatch(kind: "doubaoLyrics" | "tianyinLyrics", requestId: string) {
  if (!membershipAccess.required) return;
  if (!membershipAccess.entitlementsEnabled) {
    if (!await membershipAccess.authorizeWorkspace()) throw Error("SIGN_IN_REQUIRED");
    return;
  }
  const permission = await rpc(`internal.${kind}.canDispatch`, { requestId });
  if (!permission.ok || permission.value !== true) throw Error("MODULE_NOT_OPEN");
}
const doubaoRunner = new DoubaoLyricRunner({
  stepLogRoot: root,
  available: () => mode === "production" && !offlineAcceptance && !switching && !closing,
  generation: () => coreGeneration, rpc,
  beforeSubmit: requestId => checkBrowserLyricDispatch("doubaoLyrics", requestId),
  withChat: (accountId, mode, signal, run, requestId, owner) => accountBrowsers.withDoubaoChat(accountId, mode, signal, run, requestId, owner),
});
const tianyinRunner = new TianyinLyricRunner({
  available: () => mode === "production" && !offlineAcceptance && !switching && !closing,
  rpc,
  generate: async ({ requestId, accountId, writer, prompt, owner }, accept) => {
    const { account, guard } = await tianyinAccountScope(accountId, true);
    let checkedAt = 0;
    const checkRun = async () => {
      guard();
      if (performance.now() < checkedAt + 500 && checkedAt) return;
      const status = await rpc("tianyinLyrics.status", { requestId });
      guard();
      if (!status.ok || status.value?.state !== "running") throw Error("TIANYIN_RUN_STOPPED");
      checkedAt = performance.now();
    };
    return accountBrowsers.withTianyinPage(account, guard, async page => accept(await writeTianyinLyrics(page, { writer, prompt }, async () => {
      checkedAt = 0;
      await checkRun();
      await checkBrowserLyricDispatch("tianyinLyrics", requestId);
      guard();
    }, checkRun)),
      { closeAfterSuccess: true, requestId, owner });
  },
});
const miguPublication = new MiguPublication({
  stepLogRoot: root,
  stateDirectory: path.join(root, "production", "migu-publication"),
  recordUploadHistory: async receipt => {
    const result = await rpc("internal.migu.recordUploadHistory", receipt);
    if (!result.ok) throw Error(result.error.code);
  },
  diagnosticsDirectory: path.join(root, "diagnostics"),
  protectedDirectory: root,
  available: () => !offlineAcceptance && mode === "production" && !switching && !closing,
  resolveScope: async (selection, configuredDirectory) => {
    const generation = coreGeneration, epoch = importEpoch;
    const result = await rpc("internal.migu.publishScope", { ...selection, configuredDirectory });
    if (generation !== coreGeneration || epoch !== importEpoch || switching || closing) throw Error("WORKSPACE_CHANGED");
    if (!result.ok) throw Error(result.error.code);
    return result.value;
  },
  captureFailure: (step, page, code, runId) => captureAutomationFailure(root, 'migu', step, page, code, runId),
  passwordLogin: (accountId, signal) => miguLogin.passwordLogin(accountId, signal),
  openPortal: job => accountBrowsers.withMiguPage(job.accountId, job.signal, page => runMiguPortal(page, job)),
});
const miguLogin = new MiguLoginControls({
  credentials: new MiguLoginCredentials(root, safeStorage),
  publication: miguPublication,
  workspace: () => {
    if (offlineAcceptance || mode !== "production" || switching || closing) throw Error("PRODUCTION_REQUIRED");
    return coreGeneration + ":" + importEpoch;
  },
  account: id => browserAccount(id),
  readCreator: async id => {
    let creatorId: string | undefined;
    await accountBrowsers.miguStatus(id, async (_marker, page) => { creatorId = await miguPortalCreatorId(page); });
    return creatorId ? { creatorId } : null;
  },
});
const neteaseAlbums = new NeteaseAlbumPublisher({
  protectedRoot: root,
  workspace: () => {
    if (offlineAcceptance || mode !== "production" || switching || closing) throw Error("PRODUCTION_REQUIRED");
    return coreGeneration + ":" + importEpoch;
  },
  choose: async () => {
    const result = await showOpenDialog({ title:"选择网易云歌曲目录", properties:["openDirectory"] });
    return result.canceled ? undefined : result.filePaths[0];
  },
  scope: async selection => {
    const result = await rpc("internal.netease.albumScope", selection);
    if (!result.ok) throw Error(result.error.code);
    return result.value;
  },
  history: id => scopedDirectory(root, "production", "netease-albums", "accounts", id),
  preparePage: (id, guard, onPage) => accountBrowsers.openNeteaseAlbum(id, guard, onPage),
  generate: async ({template,coverStyle,coverResolution = 1440}, check, guard) => {
    const result = await rpc("internal.netease.coverProfile");
    if (!result.ok || !result.value) throw Error("NETEASE_ALBUM_COVER");
    const profile = result.value;
    const status = await apiCredentials.apiCredentialStatus({ profileId:profile.profileId });
    guard();
    if (!status.configured) throw Error("NETEASE_ALBUM_COVER");
    const prompt = `创作一张正方形的音乐专辑封面。专辑名《${template.album}》。风格：${coverStyle || template.description}。避免文字、水印和商标。`;
    try {
      const image = await apiCredentials.generatePlanCover(profile, prompt, check, guard, coverResolution);
      guard();
      return await resizeCover(image, coverResolution, "jpeg");
    } catch {
      guard();
      throw Error("NETEASE_ALBUM_IMAGE");
    }
  },
});
const planMiguDirectoryPublisher = createPlanMiguDirectoryPublisher({
  publication: miguPublication, rpc,
  available: () => !offlineAcceptance && mode === "production" && !switching && !closing,
  generation: () => `${coreGeneration}:${importEpoch}`,
});
const planNeteaseDirectoryPublisher = createPlanNeteaseDirectoryPublisher({
  publisher: neteaseAlbums, rpc,
  available: () => !offlineAcceptance && mode === "production" && !switching && !closing,
  generation: () => `${coreGeneration}:${importEpoch}`,
});
const createMusicBrowserJobs = (suno: boolean) => createPuleBrowserJobs({
  root,
  ...(suno ? { provider: "suno_cn" as const } : {}),
  credentials: apiCredentials,
  captureWorkspace: () => {
    const generation = coreGeneration, epoch = importEpoch;
    return () => {
      if (offlineAcceptance || mode !== "production") throw Error("PULE_PRODUCTION_REQUIRED");
      if (switching || closing || generation !== coreGeneration || epoch !== importEpoch)
        throw Error("WORKSPACE_CHANGED");
    };
  },
  chooseAudio: async () => {
    const result = await showOpenDialog({
      title: "选择谱乐 AI 翻唱音频", properties: ["openFile"],
      filters: [{ name: "音频文件", extensions: puleAudioExtensions }],
    });
    if (result.canceled) return null;
    if (result.filePaths.length !== 1) throw Error("PULE_AUDIO_REQUIRED");
    return result.filePaths[0];
  },
  scope: async (accountId, artistId, publication, coverImage) => {
    const result = await rpc(suno ? "internal.sunoCnBrowser.scope" : "internal.puleBrowser.scope", { accountId, artistId, publication, coverImage });
    if (!result.ok) throw Error(result.error.code);
    return result.value;
  },
  recordFanqieAudio: async evidence => {
    const result = await rpc("internal.downloadArchive.recordFanqieAudio", evidence);
    if (!result.ok) throw Error(result.error.code);
  },
  coverScope: async (folders, coverImage) => {
    const result = await rpc("internal.sunoCnBrowser.coverScope", { folders, coverImage });
    if (!result.ok) throw Error(result.error.code);
    return result.value;
  },
  withPage: (id, signal, run, windowOptions) => suno
    ? accountBrowsers.withSunoCnPage(id, signal, run, windowOptions)
    : accountBrowsers.withPulePage(id, signal, run, windowOptions),
});
const puleJobs = createMusicBrowserJobs(false);
const sunoCnJobs = createMusicBrowserJobs(true);
function invalidateMusicBrowserJobs(code?: string) {
  neteaseAlbums.close();
  doubaoRunner.close();
  puleJobs.invalidate(code);
  sunoCnJobs.invalidate(code);
  planPuleRunner.invalidate();
  qishuiStudio.invalidate();
  void accountBrowsers.closeTaskWindows().catch(()=>undefined);
}
async function miguAction(method: string, input: any): Promise<RpcResult> {
  if (method.startsWith("migu.templates.")) return rpc(method, input);
  if (offlineAcceptance || mode !== "production" || switching || closing) throw Error("PRODUCTION_REQUIRED");
  if (isMiguLoginMethod(method)) return { ok: true, value: await miguLogin.action(method, input) };
  if (method === "migu.path") return { ok: true, value: await miguPublication.path(MiguPublishSelectionSchema.parse(input)) };
  if (method === "migu.planPath") return { ok: true, value: await miguPublication.planPath(MiguPublishSelectionSchema.parse(input)) };
  if (method === "migu.preview") return { ok: true, value: await miguPublication.preview(MiguPublishSourceSchema.parse(input)) };
  if (method === "migu.run") return { ok: true, value: await miguPublication.start(MiguPublishStartSchema.parse(input)) };
  if (method === "migu.status") return { ok: true, value: miguPublication.status(input.accountId) };
  if (method === "migu.stop") return { ok: true, value: miguPublication.stop(input.accountId) };
  throw Error("METHOD_NOT_ALLOWED");
}
const qishuiFlow = new QishuiFlow(root);
const qishuiStudio = new QishuiStudio(root, async checkpoint => {
  const result = await rpc("internal.qishui.studio.checkpoint", checkpoint);
  if (!result.ok) throw Error(result.error.code);
}, async accountId => {
  const result = await rpc("internal.qishui.studio.linkedProjectIds", { accountId });
  if (!result.ok) throw Error(result.error.code);
  return z.array(z.string()).parse(result.value);
}, async failure => {
  qishuiStudioWorkspaceGuard()();
  const result = await rpc("internal.qishui.studio.releaseFailure", failure);
  if (!result.ok) throw Error(result.error.code);
}, (accountId, context, planRunId) => accountBrowsers.closeIdleQishuiStudio(accountId, context, planRunId));

function qishuiStudioWorkspaceGuard() {
  const generation = coreGeneration;
  return () => {
    if (offlineAcceptance || mode !== "production" || switching || closing || generation !== coreGeneration)
      throw Error("WORKSPACE_CHANGED");
  };
}

async function startQishuiStudio(input: QishuiStudioInput, settings: QishuiStudioSettings, guard: () => void,
  plan?: QishuiPlanExecution): Promise<QishuiStudioRun> {
  input = qishuiStudioSchemas["qishui.studio.start"].parse(input);
  const { accountId, requestId } = input;
  guard();
  const account = await browserAccount(accountId);
  guard();
  if (!["qishui", "miaoxiang"].includes(account.provider) || settings.accountId !== accountId) throw Error("QISHUI_ACCOUNT_REQUIRED");
  const browserMode = automationBrowsers.get();
  const openStudio = (check: () => void) => accountBrowsers.openQishuiStudio(account, check, browserMode, undefined, plan?.runId);
  const releaseSource = plan?.releaseSource;
  const classicInstrumental = input.writingMode !== "ai" && settings.songType === "instrumental";
  if (!classicInstrumental && releaseSource && "value" in releaseSource &&
      !QishuiStudioJumpUrlSchema.safeParse(releaseSource.value.trim()).success)
    throw Error("QISHUI_RELEASE_LINK_INVALID");
  const continueJumpRelease = async (source: QishuiStudioRun) => {
    if (!releaseSource || !["classic-instrumental-ready", "project-link-ready", "ai-conversation-ready"].includes(source.step) ||
        source.state !== "completed") return;
    if (input.publication.platform !== "qishui") throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
    const publicationAccountId = input.publication.accountId ?? accountId;
    const publisher = publicationAccountId === accountId ? undefined : await browserAccount(publicationAccountId);
    guard();
    if (publisher && publisher.provider !== "qishui") throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
    const openRelease: OpenQishuiStudioRelease | undefined = publisher
      ? (url, check, editor) => accountBrowsers.openQishuiStudioRelease(publisher, url, check, editor, plan?.runId) : undefined;
    if (source.step === "classic-instrumental-ready")
      return qishuiStudio.releaseClassicInstrumental(source, settings, guard, openStudio, openRelease, { plan, publicationAccountId });
    const upstream = { writingMode: input.writingMode, title: source.title,
      alternateTitle: source.alternateTitle, conversationUrl: source.conversationUrl ?? source.projectUrl,
      projectUrl: source.projectUrl ?? source.conversationUrl };
    const url = "value" in releaseSource ? releaseSource.value : upstream[releaseSource.field as keyof typeof upstream];
    const parsed = QishuiStudioJumpUrlSchema.safeParse(url?.trim());
    if (!parsed.success) throw Error("QISHUI_RELEASE_LINK_INVALID");
    return qishuiStudio.releaseConversation(source, parsed.data, settings, guard, openStudio, openRelease,
      plan, plan?.releaseLyrics, publicationAccountId);
  };
  const current = qishuiStudio.status(accountId, requestId);
  if (plan?.retryOriginalRelease) {
    if (current && (current.state !== "failed" || !canRetryQishuiAiRelease(current.reason, current.step))) return current;
    const original = await rpc("internal.qishui.studio.readRun", { accountId, requestId });
    guard();
    if (!original.ok) throw Error(original.error.code);
    const source = original.value as QishuiStudioRun | null;
    if (source?.state !== "completed" || source.step !== "ai-conversation-ready")
      throw Error("QISHUI_AI_ORIGINAL_RELEASE_MISSING");
    const resumed = await continueJumpRelease(source);
    if (!resumed) throw Error("QISHUI_AI_ORIGINAL_RELEASE_MISSING");
    return resumed;
  }
  const resumeOriginalExport = plan?.resumeOriginalExport && (!current || current.state === "unknown");
  const resumeClassicRename = plan?.resumeClassicRename && (!current || current.state === "unknown");
  const unverifiedPair = (): QishuiStudioRun => ({ requestId, state: "unknown", step: "exporting-first",
    reason: "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED" });
  if (plan?.classicRenameOnly && !resumeClassicRename) return current ?? unverifiedPair();
  if (current?.requestId === requestId && !resumeOriginalExport && !resumeClassicRename) {
    if (plan && current.state === "candidate_ready" && current.title && current.candidateId)
      return qishuiStudio.releaseCandidate(accountId, requestId, { id: current.candidateId, title: current.title },
        settings, guard, openStudio, browserMode, undefined, plan);
    return await continueJumpRelease(current) ?? current;
  }
  const previous = await rpc("internal.qishui.studio.readRun", { accountId, requestId });
  guard();
  if (!previous.ok) throw Error(previous.error.code);
  const resumedExport = resumeOriginalExport || resumeClassicRename ? previous.value as QishuiStudioRun | null : undefined;
  if (resumeClassicRename && (!resumedExport || resumedExport.state !== "unknown" ||
      resumedExport.step !== "exporting-first" || resumedExport.reason !== "QISHUI_EXPORT_RECEIPT_UNKNOWN"))
    return unverifiedPair();
  if (resumeOriginalExport && (!resumedExport?.exportCanResume || resumedExport.reason !== qishuiAiExportReview))
    return resumedExport ?? { requestId, state: "unknown", step: "ai-export-review", reason: qishuiAiExportReview };
  if (previous.value && !resumedExport) {
    if (plan && previous.value.state === "candidate_ready" && previous.value.title && previous.value.candidateId)
      return qishuiStudio.releaseCandidate(accountId, requestId,
        { id: previous.value.candidateId, title: previous.value.title }, settings, guard,
        openStudio, browserMode, undefined, plan);
    if (previous.value.state === "unknown") return interruptedExportStatus(root, previous.value, plan);
    return await continueJumpRelease(previous.value) ?? previous.value;
  }
  return qishuiStudio.start(input, settings, guard, openStudio, plan, browserMode, undefined,
    async (file, variant, title, lyrics) => {
      guard();
      if (input.publication.platform === "qishui") throw Error("QISHUI_EXPORT_ARCHIVE_UNAVAILABLE");
      const requireCompleteArchive = input.writingMode === "ai";
      const archiveInput = { accountId, target: input.publication, variant, title, sourceFile: file, lyrics };
      if (input.publication.platform === "netease") {
        const result = await rpc("internal.qishui.studio.archiveExport", { ...archiveInput, requestId: input.requestId });
        guard();
        if (!result.ok) throw Error(result.error.code);
        return result.value;
      }
      if (requireCompleteArchive && !lyrics.trim()) throw Error("QISHUI_ARCHIVE_LYRICS_REQUIRED");
      const archived = requireCompleteArchive ? undefined : await rpc("internal.qishui.studio.archiveExport", archiveInput);
      guard();
      if (archived && !archived.ok) throw Error(archived.error.code);
      const audioPath = archived?.value?.audioPath;
      const staticCover = await rpc("internal.qishui.studio.saveStaticCover", {
        accountId, requestId: input.requestId, target: input.publication, variant, title,
        ...(requireCompleteArchive ? { prepareOnly: true } : { audioPath }),
      });
      guard();
      if (!staticCover.ok) throw Error(staticCover.error.code);
      let coverBase64: string | undefined;
      if (requireCompleteArchive && staticCover.value !== null) {
        if (typeof staticCover.value?.base64 !== "string" || !staticCover.value.base64)
          throw Error("QISHUI_ARCHIVE_COVER_REQUIRED");
        coverBase64 = staticCover.value.base64;
      }
      const generateCover = requireCompleteArchive ? staticCover.value === null : Array.isArray(staticCover.value) && !staticCover.value.length;
      if (requireCompleteArchive && generateCover && !input.coverImage) throw Error("QISHUI_ARCHIVE_COVER_PROFILE_REQUIRED");
      if (generateCover && input.coverImage) {
        try {
          const style = (input.aiSong?.inspiration || input.style || input.inspiration).trim().slice(0, 600);
          const coverInput = qishuiStudioSchemas["qishui.studio.cover.generate"].parse({ accountId,
            requestId: input.requestId, target: input.publication, title, variant, image: input.coverImage,
            prompt: `生成适合${input.publication.platform === "migu" ? "咪咕音乐" : "番茄音乐"}发布的正方形封面。歌曲名：${title}。风格：${style}。画面不要文字、标志或水印。` });
          const readScope = async () => {
            guard();
            const result = await rpc("internal.qishui.studio.coverScope", coverInput);
            guard();
            if (!result.ok) throw Error(result.error?.code ?? "IMAGE_OPERATION_FAILED");
            return result.value as { title: string; resolution: number };
          };
          const scope = await readScope();
          const selection = coverInput.image;
          const bytes = await apiCredentials.generatePlanCover({ profileId: selection.profileId,
            expectedRevision: selection.expectedRevision, modelId: selection.modelId }, coverInput.prompt,
            async () => { await readScope(); }, guard, scope.resolution);
          guard();
          const cover = await resizeCover(bytes, scope.resolution, "jpeg");
          guard();
          const base64 = cover.toString("base64");
          if (requireCompleteArchive) coverBase64 = base64;
          else {
            const saved = await rpc("internal.qishui.studio.saveCover", { ...coverInput, base64, audioPath });
            guard();
            if (!saved.ok) throw Error(saved.error?.code ?? "DOWNLOAD_WRITE_FAILED");
          }
        } catch (error) {
          // Audio and lyrics are already archived. Keep the music generation successful
          // when its optional cover fails, but still surface the cover issue to the user.
          guard();
          const code = error instanceof Error ? error.message.trim() : "";
          const coverWarning = error instanceof z.ZodError ? "QISHUI_COVER_CONFIGURATION_INVALID"
            : /^[A-Z][A-Z0-9_]{1,100}$/u.test(code) ? code : "QISHUI_COVER_STEP_FAILED";
          if (requireCompleteArchive) throw Error(coverWarning);
          return { archive: archived?.value, coverWarning };
        }
      }
      if (!requireCompleteArchive) return archived?.value;
      if (!coverBase64) throw Error("QISHUI_ARCHIVE_COVER_REQUIRED");
      const completed = await rpc("internal.qishui.studio.archiveExport", { ...archiveInput, coverBase64, strictRequestId: requestId });
      guard();
      if (!completed.ok) throw Error(completed.error.code);
      return completed.value;
    }, resumedExport ?? undefined);
}

async function qishuiStudioAction(method: string, raw: unknown): Promise<RpcResult> {
  if (method === "qishui.studio.settings" || method === "qishui.studio.save" ||
    method === "qishui.studio.styles.list" || method === "qishui.studio.styles.save" ||
    method === "qishui.studio.generated.list") return rpc(method, raw);
  const guard = qishuiStudioWorkspaceGuard();
  guard();
  if (method === "qishui.studio.releaseFailures") {
    const evidence = (await listAutomationFailures(root, undefined, undefined, "qishui")).filter(row => row.runId && row.code)
      .map(row => ({ requestId: row.runId, at: row.at, step: row.step, reason: row.code,
        screenshotId: row.hasScreenshot ? row.id : undefined }));
    guard();
    return rpc("internal.qishui.studio.releaseFailures", evidence);
  }
  const { accountId } = qishuiStudioSchemas["qishui.studio.status"].parse({ accountId: (raw as { accountId: string }).accountId });
  const account = await browserAccount(accountId);
  guard();
  if (account.provider !== "qishui" && account.provider !== "miaoxiang") throw Error("QISHUI_ACCOUNT_REQUIRED");
  switch (method) {
    case "qishui.studio.status": {
      const { requestId } = qishuiStudioSchemas[method].parse(raw);
      const current = qishuiStudio.status(accountId, requestId);
      if (current && (!requestId || current.requestId === requestId)) return { ok: true, value: current };
      const result = await rpc("internal.qishui.studio.readRun", { accountId, ...(requestId ? { requestId } : {}) });
      guard();
      if (result.ok && result.value?.state === "unknown")
        return { ok: true, value: await interruptedExportStatus(root, result.value) };
      return result;
    }
    case "qishui.studio.stop":
      return { ok: true, value: qishuiStudio.stop(accountId, qishuiStudioSchemas[method].parse(raw).requestId) };
    case "qishui.studio.openRun": {
      const { requestId } = qishuiStudioSchemas[method].parse(raw);
      try {
        await qishuiStudio.openRun(accountId, requestId);
      } catch (error) {
        if (!(error instanceof Error) || !["QISHUI_WINDOW_REQUIRED", "QISHUI_STUDIO_RUN_CHANGED"].includes(error.message)) throw error;
        const previous = await rpc("internal.qishui.studio.readRun", { accountId, requestId });
        guard();
        if (!previous.ok || !previous.value) throw error;
        const page = await accountBrowsers.openQishuiStudio(account, guard, "visible",
          previous.value.projectUrl ?? previous.value.conversationUrl);
        await page.bringToFront();
      }
      return { ok: true, value: null };
    }
    case "qishui.studio.authorize":
      return { ok: true, value: qishuiStudio.authorize(accountId, qishuiStudioSchemas[method].parse(raw).requestId) };
    case "qishui.studio.cover.generate": {
      const input = qishuiStudioSchemas[method].parse(raw);
      const current = qishuiStudio.status(accountId, input.requestId);
      if (!current || current.requestId !== input.requestId || !["candidate_ready", "completed"].includes(current.state))
        throw Error("QISHUI_STUDIO_RUN_CHANGED");
      const readScope = async () => {
        guard();
        const result = await rpc("internal.qishui.studio.coverScope", input);
        guard();
        if (!result.ok) throw Error(result.error?.code ?? "IMAGE_OPERATION_FAILED");
        return result.value as { title: string; resolution: number };
      };
      const scope = await readScope();
      const selection = input.image;
      const bytes = await apiCredentials.generatePlanCover({ profileId: selection.profileId,
        expectedRevision: selection.expectedRevision, modelId: selection.modelId }, input.prompt,
        async () => { await readScope(); }, guard, scope.resolution);
      guard();
      const cover = await resizeCover(bytes, scope.resolution, "jpeg");
      guard();
      const saved = await rpc("internal.qishui.studio.saveCover", { ...input, base64: cover.toString("base64") });
      guard();
      if (!saved.ok) throw Error(saved.error?.code ?? "DOWNLOAD_WRITE_FAILED");
      return { ok: true, value: saved.value };
    }
    case "qishui.studio.releaseCandidate": {
      const { requestId, releaseLyrics, publicationAccountId, confirmAuthorization } = qishuiStudioSchemas[method].parse(raw);
      const previous = await rpc("internal.qishui.studio.readRun", { accountId, requestId });
      guard();
      if (previous.ok && previous.value?.step === "classic-instrumental-ready") {
        if (!publicationAccountId) throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
        const publisher = await browserAccount(publicationAccountId);
        guard();
        if (publisher.provider !== "qishui") throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
        const stored = await rpc("qishui.studio.settings", { accountId: publicationAccountId });
        guard();
        if (!stored.ok) return stored;
        if (!stored.value) throw Error("QISHUI_STUDIO_SETTINGS_REQUIRED");
        const browserMode = automationBrowsers.get();
        return { ok: true, value: qishuiStudio.releaseClassicInstrumental(previous.value,
          { ...stored.value as QishuiStudioSettings, accountId }, guard,
          check => accountBrowsers.openQishuiStudio(account, check, browserMode),
          publisher.id === account.id ? undefined
            : (url, check, editor) => accountBrowsers.openQishuiStudioRelease(publisher, url, check, editor),
          { publicationAccountId, confirmAuthorization, releaseLyrics }) };
      }
      if (!previous.ok || !previous.value || previous.value.state !== "candidate_ready" ||
        !previous.value.title || !previous.value.candidateId) throw Error("QISHUI_CANDIDATE_UNAVAILABLE");
      const result = await rpc("qishui.studio.settings", { accountId });
      guard();
      if (!result.ok) return result;
      if (!result.value) throw Error("QISHUI_STUDIO_SETTINGS_REQUIRED");
      const browserMode = automationBrowsers.get();
      return { ok: true, value: await qishuiStudio.releaseCandidate(accountId, requestId,
        { id: previous.value.candidateId, title: previous.value.title }, result.value as QishuiStudioSettings,
        guard, check => accountBrowsers.openQishuiStudio(account, check, browserMode), browserMode, undefined, undefined,
        releaseLyrics) };
    }
    case "qishui.studio.releaseProject":
    case "qishui.studio.releaseConversation": {
      const input = qishuiStudioSchemas[method].parse(raw);
      const { publicationAccountId } = input;
      const publisher = await browserAccount(publicationAccountId);
      guard();
      if (publisher.provider !== "qishui") throw Error("QISHUI_PUBLICATION_ACCOUNT_REQUIRED");
      const result = await rpc("qishui.studio.settings", { accountId: publicationAccountId });
      guard();
      if (!result.ok) return result;
      if (!result.value) throw Error("QISHUI_STUDIO_SETTINGS_REQUIRED");
      const browserMode = automationBrowsers.get();
      const settings = { ...result.value as QishuiStudioSettings, accountId };
      const openStudio = (check: () => void) => accountBrowsers.openQishuiStudio(account, check, browserMode);
      const openRelease: OpenQishuiStudioRelease | undefined = publisher.id === account.id ? undefined : (url, check, editor) =>
        accountBrowsers.openQishuiStudioRelease(publisher, url, check, editor);
      if ("projectUrl" in input)
        return { ok: true, value: qishuiStudio.releaseProject(input, settings, guard, openStudio, openRelease) };
      const { requestId, conversationUrl, releaseLyrics, confirmAuthorization } = input;
      const saved = await rpc("internal.qishui.studio.readRun", { accountId, requestId });
      guard();
      if (!saved.ok || !saved.value) throw Error("QISHUI_CANDIDATE_UNAVAILABLE");
      return { ok: true, value: qishuiStudio.releaseConversation(saved.value, conversationUrl, settings, guard,
        openStudio, openRelease, undefined, releaseLyrics, publicationAccountId, confirmAuthorization) };
    }
    case "qishui.studio.start": {
      const input = qishuiStudioSchemas[method].parse(raw);
      const target = input.publication;
      const result = await rpc("qishui.studio.settings", { accountId: target.platform === "qishui" ? target.accountId ?? accountId : accountId });
      guard();
      if (!result.ok) return result;
      let stored = result.value as QishuiStudioSettings | null;
      if (target.platform === "qishui" && target.styleTemplateId) {
        const styles = await rpc("qishui.studio.styles.list", { accountId: target.accountId ?? accountId });
        guard();
        if (!styles.ok) return styles;
        stored = resolveQishuiPlanStyle(styles.value, { styleTemplateId: target.styleTemplateId })?.settings ?? null;
        if (!stored) throw Error("QISHUI_STYLE_REQUIRED");
      }
      if (!stored && target.platform === "qishui") throw Error("QISHUI_STUDIO_SETTINGS_REQUIRED");
      const generationSettings: QishuiStudioSettings = {
        ...(stored ?? {
          promptTemplateId: null,
          songType: input.songType ?? "vocal",
          region: "global",
          artistLink: "none",
          voice: input.voice ?? "female",
        }),
        accountId,
        ...(input.songType && !(target.platform === "qishui" && target.styleTemplateId) ? { songType: input.songType } : {}),
        ...(input.voice ? { voice: input.voice } : {}),
      };
      return { ok: true, value: await startQishuiStudio(input, generationSettings, guard) };
    }
    default: throw Error("METHOD_NOT_ALLOWED");
  }
}

let qishuiPlansPumping = false;
async function startPlanExecution(input: unknown) {
  const generation = coreGeneration;
  const result = await rpc("planCenter.run", input);
  const run = result.ok ? result.value as PlanCenterRun : undefined;
  if (generation === coreGeneration && isQishuiStudioWorkflow(run?.snapshot.workflow?.graph))
    void pumpQishuiPlans().catch(() => undefined);
  return result;
}

async function pumpQishuiPlans() {
  if (qishuiPlansPumping || offlineAcceptance || mode !== "production" || switching || closing || !membershipAccess.canUse()) return;
  qishuiPlansPumping = true;
  const guard = qishuiStudioWorkspaceGuard();
  try {
    const jobs = await rpc("internal.planWorkflow.qishuiStudioJobs");
    guard();
    if (!jobs.ok) throw Error(jobs.error.code);
    const plans: Array<Omit<QishuiPlanExecution, "check"> & {
      attemptId: string; input: QishuiStudioInput; settings: QishuiStudioSettings; resume?: QishuiStudioRun;
    }> = jobs.value;
    const advance = async (job: typeof plans[number]) => {
      const { runId, attemptId, input, settings, promptEngine, releaseSource, releaseLyrics, retryOriginalRelease, resumeOriginalExport, resumeClassicRename, classicRenameOnly } = job;
      const recordWaiting = async () => {
        guard();
        await rpc("internal.planWorkflow.qishuiStudioRecord", { runId, status: {
          ...job.resume, requestId: input.requestId, state: "running", step: "waiting-account",
          reason: resumeClassicRename ? qishuiClassicRenameResume : resumeOriginalExport ? qishuiAiExportResume : retryOriginalRelease ? qishuiAiOriginalReleaseRetry : job.resume ? "QISHUI_RELEASE_WAITING_ACCOUNT" : "QISHUI_STUDIO_WAITING_ACCOUNT",
        } });
      };
      const check = async () => {
        guard();
        const result = await rpc("internal.planWorkflow.qishuiStudioCheck", { runId, requestId: input.requestId });
        guard();
        if (!result.ok || result.value !== true) throw Error("QISHUI_STUDIO_STOPPED");
        const failure = await requirePlatform(["miaoxiang"], "plans", "qishui.studio.run");
        if (failure) throw Error("QISHUI_STUDIO_STOPPED");
      };
      await check();
      let status: QishuiStudioRun;
      try {
        status = await startQishuiStudio(input, settings, guard, { runId, attemptId, check, promptEngine, releaseSource, releaseLyrics, retryOriginalRelease, resumeOriginalExport, resumeClassicRename, classicRenameOnly });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        if (reason === "QISHUI_STUDIO_BUSY") return recordWaiting();
        if (["QISHUI_STUDIO_STOPPED", "WORKSPACE_CHANGED"].includes(reason)) return;
        status = { requestId: input.requestId, state: classicRenameOnly || resumeClassicRename ? "unknown" : "failed", step: "opening-studio",
          reason: /^QISHUI_[A-Z0-9_]{1,70}$/u.test(reason) ? reason : "QISHUI_STUDIO_CONTROL_CHANGED" };
      }
      await importPlanBrowserSteps(rpc, root, attemptId, "qishui", input.requestId).catch(() => undefined);
      guard();
      const { terms: _terms, ...progress } = status;
      const recorded = await rpc("internal.planWorkflow.qishuiStudioRecord", { runId, status: progress });
      guard();
      if (recorded.ok && recorded.value?.planCompleted === true) {
        void Promise.allSettled([
          qishuiStudio.closePlanPages(runId),
          accountBrowsers.closeQishuiPlanSessions(runId),
        ]);
      }
    };
    const started = plans.filter(job => job.resume || qishuiStudio.status(job.input.accountId, job.input.requestId));
    const priority = new Set(started);
    await Promise.allSettled(started.map(advance));
    await Promise.allSettled(plans.filter(job => !priority.has(job)).map(advance));
  } finally {
    qishuiPlansPumping = false;
  }
}

async function qishuiAction(method:string,raw:unknown){
 const value=raw as {accountId:string;workId:string;planRunId?:string};
 const {accountId,workId,planRunId}=QishuiJobSchema.parse({accountId:value.accountId,workId:value.workId,planRunId:value.planRunId});
 const generation=coreGeneration;
 const workspaceGuard=()=>{if(offlineAcceptance||mode!=='production'||switching||closing||generation!==coreGeneration)throw Error('WORKSPACE_CHANGED');};
 const statusOnly=method==='publish.qishui.status';
 const readScope=async()=>{
  workspaceGuard();
  if(!planRunId)return;
  const scope=await rpc('internal.planWorkflow.qishuiScope',{runId:planRunId,accountId,workId,readOnly:statusOnly});
  workspaceGuard();
  if(!scope.ok)throw Error(scope.error.code);
  return scope.value as PlanWorkflowQishuiJob;
 };
 const guard=async()=>{await readScope();};
 const scope=await readScope(),account=await browserAccount(accountId);workspaceGuard();
 if(account.provider!=='qishui')throw Error('ACCOUNT_PROVIDER_MISMATCH');
 const job=qishuiFlow.status(accountId,workId);
 if(job&&job.planRunId!==planRunId)throw Error('QISHUI_EXISTING_JOB_REVIEW_REQUIRED');
 if(statusOnly)return {ok:true,value:job};
 const browserMode=automationBrowsers.get();
 let page: Awaited<ReturnType<typeof accountBrowsers.qishuiPage>> | undefined;
 try {
 if(method==='publish.qishui.fill'){
  const input=QishuiFillSchema.parse(raw);
  if(scope&&(input.variant!==scope.variant||input.performer!==scope.credits.performer||
    input.composer!==scope.credits.composer||input.lyricist!==scope.credits.lyricist||!input.ai))throw Error('WORKFLOW_QISHUI_SCOPE');
  if(input.writingMode==='ai'){
   if(!input.publishUrl)throw Error('QISHUI_AI_PUBLISH_URL_REQUIRED');
   await accountBrowsers.open(account,input.publishUrl,workspaceGuard,undefined,browserMode,planRunId);
   page=await accountBrowsers.qishuiPage(accountId,planRunId);
   await guard();
   return {ok:true,value:await qishuiFlow.fillAiUrl(page,input,guard,browserMode)};
  }
  const source=await rpc('internal.qishui.work',input);await guard();
  if(!source.ok)return source;
  await accountBrowsers.open(account,qishuiPublishUrl,workspaceGuard,source.value.artistId,browserMode,planRunId);
  page=await accountBrowsers.qishuiPage(accountId,planRunId);
  return {ok:true,value:await qishuiFlow.fill(page,input,source.value,guard,browserMode)};
 }
 page=await accountBrowsers.qishuiPage(accountId,planRunId);
 await guard();
 if(browserMode==='visible')await page.bringToFront();
 await guard();
 if(method==='publish.qishui.authorization'){
  const input=QishuiAuthorizationSchema.parse(raw);
  return {ok:true,value:await qishuiFlow.authorization(page,input,guard)};
 }
 if(method==='publish.qishui.contract'){
  return {ok:true,value:await qishuiFlow.contract(page,{accountId,workId},guard)};
 }
 if(method==='publish.qishui.accept'){
  const input=QishuiAcceptSchema.parse(raw);
  return {ok:true,value:await qishuiFlow.accept(page,input,guard)};
 }
 throw Error('METHOD_NOT_ALLOWED');
 } catch (error) {
  if (generation===coreGeneration&&!switching&&!closing) {
   const operation=method.slice('publish.qishui.'.length);
   let step=operation;
   if(operation==='fill')try{step=qishuiFlow.status(accountId,workId)?.step??operation;}catch{/* Keep the original error. */}
   // Legal and SMS content can appear in the same document as the authorization form.
   if (!isQishuiCatalogFailure(error)) await captureAutomationFailure(root,'qishui',step,
    page,
    error instanceof Error ? error.message : undefined,planRunId, error, undefined, operation==="fill" ? undefined : "layout");
  }
  throw error;
 }
}
function qishuiSubmission(raw:unknown){
 const input=PlanWorkflowQishuiSubmittedSchema.parse(raw);
 if(offlineAcceptance||mode!=='production'||switching||closing)throw Error('WORKSPACE_CHANGED');
 const job=qishuiFlow.status(input.accountId,input.workId);
 if(!job||job.planRunId!==input.runId||job.stage!=='verification_required')throw Error('WORKFLOW_QISHUI_VERIFICATION_REQUIRED');
 return rpc('internal.planWorkflow.qishuiSubmitted',input);
}
const fanqieAccounts = new FanqieAccountSessions({root,available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,
  getBrowserMode: automationBrowsers.get,
  work:async selection=>{const result=await rpc('internal.fanqie.work',selection);if(!result.ok)throw Error(result.error.code);return result.value;},
  downloads:async (accountId,scope)=>{
    const result=await rpc('internal.fanqie.downloads',{accountId,scope});
    if(!result.ok)throw Error(result.error.code);
    return result.value;
  },
  generateMissingCover:async (title,check)=>{
    const generation=coreGeneration,epoch=importEpoch;
    const guard=()=>{
      if(offlineAcceptance||mode!=='production'||switching||closing||generation!==coreGeneration||epoch!==importEpoch)
        throw Error('WORKSPACE_CHANGED');
    };
    guard();
    const result=await rpc('internal.fanqie.coverProfile');
    if(!result.ok)throw Error(result.error.code);
    const profile=result.value;
    if(!profile)throw Error('FANQIE_DOWNLOAD_COVER_API_REQUIRED');
    const status=await apiCredentials.apiCredentialStatus({profileId:profile.profileId});
    guard();
    if(!status.configured)throw Error('FANQIE_DOWNLOAD_COVER_API_REQUIRED');
    const prompt=`给歌曲《${title}》创作一张正方形的发行封面。围绕歌名营造画面氛围，避免文字、水印、商标和可识别的名人肖像。`;
    try {
      return await resizeCover(await apiCredentials.generatePlanCover(profile,prompt,check,guard,1440),1440,'jpeg');
    } catch(error) {
      guard();
      if(error instanceof Error&&/^(?:FANQIE_|STOP_REQUESTED|WORKSPACE_CHANGED)/u.test(error.message))throw error;
      throw Error('FANQIE_DOWNLOAD_COVER_GENERATION_FAILED',{cause:error});
    }
  },
  trashDownload:file=>shell.trashItem(file),
  openDiagnostics:async file=>{if(await shell.openPath(file))throw Error('FANQIE_DIAGNOSTICS_OPEN_FAILED');},
  pickBundle:async()=>{const result=await showOpenDialog({title:'选择番茄发布材料清单',properties:['openFile'],filters:[{name:'番茄发布材料清单',extensions:['json']}]});return result.canceled?null:result.filePaths[0];}});
async function browserAccount(accountId:string,artistId?:string):Promise<PlatformAccount>{
  if(mode!=='production'||switching||closing)throw Error('PRODUCTION_REQUIRED');
  const generation=coreGeneration;
  const result=await rpc('internal.accountSession.get',{accountId,artistId});
  if(generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
  if(!result.ok)throw Error(result.error.code);
  return result.value;
}
async function tianyinAccountScope(accountId: string, allowLegacy = false) {
  if (offlineAcceptance) throw Error("TIANYIN_OFFLINE");
  const generation = coreGeneration, epoch = importEpoch;
  const account = await browserAccount(accountId);
  if (account.provider !== "netease_tianyin" && !(allowLegacy && account.provider === "netease"))
    throw Error("TIANYIN_ACCOUNT_REQUIRED");
  const guard = () => {
    if (switching || closing || mode !== "production" || generation !== coreGeneration || epoch !== importEpoch)
      throw Error("WORKSPACE_CHANGED");
  };
  guard();
  return { account, guard };
}
async function fanqieAccount(accountId: string){
  if((await browserAccount(accountId)).provider!=='fanqie')throw Error('ACCOUNT_PROVIDER_MISMATCH');
  return fanqieAccounts.get(accountId);
}
const fanqieWorkIdAvailable = () => !offlineAcceptance && mode === 'production' && !switching && !closing;
async function fanqieWorkIdCore(method: 'list' | 'save', input: { accountId: string; runId: string; offset: number } | FanqieWorkIdSave) {
  const result = await rpc(`internal.fanqie.workIds.${method}`, input);
  if (!result.ok) throw Error(result.error.code);
  return result.value;
}
const fanqieWorkIds = createFanqieWorkIdRunner({
  available: fanqieWorkIdAvailable, generation: () => `${coreGeneration}:${importEpoch}`,
  list: async (accountId, runId, check) => {
    const candidates: FanqieWorkIdCandidate[] = [];
    let offset: number | null = 0;
    do {
      check();
      const page: { items: FanqieWorkIdCandidate[]; next: number | null } = await fanqieWorkIdCore('list', { accountId, runId, offset });
      candidates.push(...page.items);
      offset = page.next;
    } while (offset !== null);
    return candidates;
  },
  save: input => fanqieWorkIdCore('save', input),
  withPage: async (accountId, runId, check, action) => {
    const { catalog } = await fanqieAccount(accountId);
    check();
    const owner = accountId === defaultFanqieAccountId ? scopedDirectory(root, 'production', 'fanqie')
      : scopedDirectory(root, 'production', 'fanqie', 'accounts', accountId);
    const trace = new FanqieDirectoryTrace(scopedDirectory(owner, 'download-runs', runId), () => {}, { root, runId }).round(1);
    return withFanqieWorkIdPage(catalog, { check, trace, expectedAccountKey: fanqieAccounts.pinnedAccountKey(accountId) }, action);
  },
});
async function fanqieWorkIdAction(method: FanqieWorkIdMethod, { accountId }: { accountId: string }): Promise<RpcResult> {
  try {
    if (!fanqieWorkIdAvailable()) throw Error('PRODUCTION_REQUIRED');
    if (method === 'fanqie.workIds.status') return { ok: true, value: fanqieWorkIds.status(accountId) };
    if (method === 'fanqie.workIds.stop') return { ok: true, value: fanqieWorkIds.stop(accountId) };
    if ((await browserAccount(accountId)).provider !== 'fanqie') throw Error('ACCOUNT_PROVIDER_MISMATCH');
    if (!fanqieWorkIdAvailable()) throw Error('WORKSPACE_CHANGED');
    switch (method) {
      case 'fanqie.workIds.start': return { ok: true, value: fanqieWorkIds.start(accountId) };
      case 'fanqie.workIds.resume': return { ok: true, value: fanqieWorkIds.resume(accountId) };
      case 'fanqie.workIds.openLogin':
        if (fanqieWorkIds.status(accountId)?.phase !== 'login_required') throw Error('FANQIE_WORK_ID_RUN_NOT_WAITING_FOR_LOGIN');
        await openFanqieWorkIdLogin(fanqieAccounts.get(accountId).catalog);
        return { ok: true, value: null };
    }
  } catch (error) { return { ok: false, error: fanqieCatalogError(error) }; }
}
async function fanqieArtistCreation(raw:unknown) {
  try {
    const input=FanqieArtistCreationSchema.parse(raw), generation=coreGeneration;
    if(offlineAcceptance||mode!=='production'||switching||closing)throw Error('PRODUCTION_REQUIRED');
    const resolve=async():Promise<FanqieArtistCreationScope>=>{
      if(generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
      const result=await rpc('internal.fanqie.artistScope',input);
      if(generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
      if(!result.ok)throw Error(result.error.code);
      return result.value;
    };
    const scope=await resolve();
    const {upload}=await fanqieAccount(input.accountId);
    if(generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
    const value=await upload.withArtistCreation(page=>createFanqieArtists(scope,{
      ...page,credentials:apiCredentials,assertSelection:async()=>{
        const current=await resolve();
        if(JSON.stringify(current)!==JSON.stringify(scope))throw Error('FANQIE_ARTIST_SCOPE_CHANGED');
      },
    }));
    return {ok:true as const,value};
  } catch(error) { return {ok:false as const,error:fanqieCatalogError(error)}; }
}
function platformSessionError(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (Object.hasOwn(tianyinReasonLabels, code)) return { code, message: tianyinReasonLabels[code] };
  if (Object.hasOwn(pulePageErrors, code)) return { code, message: pulePageErrors[code as keyof typeof pulePageErrors] };
  return code.startsWith("MIGU_") ? miguPublicationFailure(error) : fanqieCatalogError(error);
}
async function openManagedPlatformSession(input: unknown): Promise<RpcResult> {
  try {
    if (membershipAccess.entitlementsEnabled) {
      const { accountId, artistId } = AccountWorkWindowSchema.parse(input);
      const account = await browserAccount(accountId, artistId);
      const permission = await managedAccountSlots.authorize(accountId, account.provider);
      if (!permission.ok) return permission.error.code === "MODULE_NOT_OPEN"
        ? { ok: false, error: { ...permission.error, message: "该功能还未开发完成" } }
        : permission;
    }
    return { ok: true, value: await platformSession("accountSession.open", input) };
  } catch (error) {
    return { ok: false, error: platformSessionError(error) };
  }
}
async function platformSession(method:string,input:unknown){
  const {accountId,artistId}=AccountWorkWindowSchema.parse(input);
  const generation=coreGeneration,account=await browserAccount(accountId,artistId);
  const guard=()=>{
    if(mode!=='production'||switching||closing||generation!==coreGeneration)throw Error('WORKSPACE_CHANGED');
  };
  guard();
  if(account.provider==='fanqie'){
    const catalog=fanqieAccounts.get(accountId).catalog,opening=method.endsWith('.open');
    const initial=await catalog.ui(opening?'open':'status');
    const loginState=await catalog.loginState();
    guard();
    const value=opening&&loginState==='valid'&&initial?.profile&&!catalog.status().busy
      ?await catalog.verifyRestoredAccount():catalog.status();
    guard();
    const workWindow=accountBrowsers.workWindow(account,artistId,opening);
    return {...value,opened:value.connected,workWindow,loginState};
  }
  if (account.provider === "doubao_web" && method === "accountSession.status") {
    const status = await accountBrowsers.doubaoStatus(accountId);
    guard();
    return { ...status, workWindow: accountBrowsers.workWindow(account) };
  }
  if (account.provider === "yourmusic" && method === "accountSession.status") {
    const status = await accountBrowsers.puleStatus(accountId);
    guard();
    return { ...status, workWindow: accountBrowsers.workWindow(account) };
  }
  if (account.provider === "netease_tianyin") {
    const opening = method === "accountSession.open";
    if (opening) {
      if (offlineAcceptance) throw Error("TIANYIN_OFFLINE");
      if (accountBrowsers.status(accountId).loginRecoveryPending)
        return accountBrowsers.open(account, platformAccountLoginUrl(account.provider), guard, artistId);
      await accountBrowsers.withTianyinPage(account, guard, openTianyin);
    }
    const status = await accountBrowsers.neteaseStatus(accountId);
    guard();
    return { ...status, workWindow: accountBrowsers.workWindow(account, artistId, opening) };
  }
  if (account.provider === "netease" && method === "accountSession.status") {
    const status = await accountBrowsers.neteaseStatus(accountId);
    guard();
    return { ...status, workWindow: accountBrowsers.workWindow(account, artistId) };
  }
  if (account.provider === "migu" && method === "accountSession.status") {
    const status = await accountBrowsers.miguStatus(accountId);
    guard();
    return { ...status, workWindow: accountBrowsers.workWindow(account) };
  }
  return method.endsWith('.open')
    ?accountBrowsers.open(account,platformAccountLoginUrl(account.provider),guard,artistId)
    :{...(account.provider==='qishui'||account.provider==='miaoxiang'?await accountBrowsers.qishuiStatus(accountId):await accountBrowsers.webStatus(accountId,official[account.provider])),workWindow:accountBrowsers.workWindow(account)};
}
async function prepareQishuiRelease(input:unknown){
  const selection=QishuiReleaseSchema.parse(input);
  const generation=coreGeneration, account=await browserAccount(selection.accountId);
  if(account.provider!=='qishui')throw Error('ACCOUNT_PROVIDER_MISMATCH');
  const result=await rpc('internal.qishui.prepare',selection);
  if(!result.ok)return result;
  if(generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
 const browserMode=automationBrowsers.get();
  const session=await accountBrowsers.open(account,qishuiPublishUrl,()=>{
    if(mode!=='production'||generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
 },undefined,browserMode);
  if(generation!==coreGeneration||switching||closing)throw Error('WORKSPACE_CHANGED');
  return {ok:true,value:{...result.value,session}};
}
async function publishRequest(method:string,input:unknown){
  const result=await rpc(method,input);
  if(result.ok&&!offlineAcceptance)void unifiedPublish.pump();
  return result;
}
async function stopPlanWindows(method:string,input:unknown){
  const result=await rpc(method,input);
  if(result.ok){
    const stop=(runId:string)=>{
      planPuleRunner.stop(runId);
      planMiguDirectoryPublisher.stop(runId);
      planNeteaseDirectoryPublisher.stop(runId);
      if (qishuiStudio.stopPlan(runId)) void accountBrowsers.closeQishuiPlanSessions(runId).catch(() => undefined);
    };
    if(method==='planCenter.stop')stop(result.value.id);
    else for(const link of result.value.linked)if(link.owned)stop(link.id);
  }
  return result;
}
async function fanqieUploadAction(action: string, accountId: string, input: Record<string, unknown>) {
  const session = await fanqieAccount(accountId);
  const generation = coreGeneration;
  const workIds = action === 'publishBatch' && input.resume !== true && Array.isArray(input.items)
    ? input.items.map(item => (item as {workId?: string} | null)?.workId)
    : ['publishWork','publishConfigured'].includes(action) && typeof input.workId === 'string' ? [input.workId] : [];
  if (workIds.length) {
    const archived = await rpc('internal.downloadArchive.fanqie', {accountId,workIds});
    if (!archived.ok) return archived;
    if (generation !== coreGeneration || switching || closing) throw Error('WORKSPACE_CHANGED');
  }
  return {ok:true as const,value:await session.upload.ui(action,input)};
}
async function workbenchDispatch({channel,method,input}:WorkbenchRequest){
  try{
    if(offlineAcceptance||mode!=='production'||switching||closing)throw Error('PRODUCTION_REQUIRED');
    if (membershipAccess.required && !await membershipAccess.authorizeWorkspace()) return membershipAccess.denied();
    if(channel!=='call'){
      const failure = await requirePlatform(["fanqie"], "platform-management", method, method === "open");
      if (failure) return failure;
      const {accountId,actionInput}=splitFanqieAccountInput(input);
      if(channel==='fanqieUpload')return await fanqieUploadAction(method,accountId,actionInput);
      const session=await fanqieAccount(accountId);
      return {ok:true,value:await session.catalog.ui(method,actionInput)};
    }
    const parsed=validate(method,input);
    const failure = await checkDirectPlatform(method, parsed);
    if (failure) return failure;
    if(method==='publicationTasks.stop'||method==='planCenter.stop')return stopPlanWindows(method,parsed);
    if(method==='accountSession.open')return openManagedPlatformSession(parsed);
    if(method==='publish.qishui.prepare')return prepareQishuiRelease(parsed);
    if(method.startsWith('publish.qishui.'))return qishuiAction(method,parsed);
    if(method==='publish.simple')return publishRequest(method,parsed);
    if(method==='publish.reconcile')return {ok:true,value:await unifiedPublish.reconcile((parsed as {id:string}).id)};
    return rpc(method,parsed);
  }catch(error){return {ok:false,error:method==='accountSession.open'?platformSessionError(error):fanqieCatalogError(error)};}
}
const planFanqiePublisher=createPlanFanqiePublisher({
  rpc,upload:fanqieAccounts.get().upload,forAccount:async id=>(await fanqieAccount(id)).upload,
  assertAccount:async id=>{await fanqieAccount(id);},
  resolveWorkflowAccount:async id=>(await fanqieAccount(id)).upload.resolveWorkflowAccount(),
  readAuthorization:async (id,queries)=>{
    const {catalog,upload}=await fanqieAccount(id);
    if(!catalog.status().connected||upload.isBusy())return;
    return catalog.run(async(context,guard)=>(await catalog.inspect(context,guard,false,undefined,queries)).report);
  },
  available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,
});
const planFanqieDirectoryPublisher=createPlanFanqieDirectoryPublisher({
  rpc,forAccount:async id=>(await fanqieAccount(id)).upload,
  available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,
});
const planPuleRunner=createPlanPuleRunner({rpc,credentials:apiCredentials,
  available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,
  browser:{stagingDirectory:path.join(root,'staging'),diagnosticsRoot:root,
    withTaskPage:(scope,signal,operation,windowOptions)=>accountBrowsers.withTaskMusicPage(scope,signal,operation,windowOptions),
    withHistoryPage:(accountId,signal,read)=>accountBrowsers.withPuleHistoryPage(accountId,signal,read),
    closeTaskWindow:id=>accountBrowsers.closeTaskWindow(id)},
});
const planCoverImageRunner=createPlanCoverImageRunner({rpc,credentials:apiCredentials,
  available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,
});
tmeAiCloud.onIdentityInvalidated(()=>{try{child?.postMessage({kind:'account-identity-invalidated'})}catch{/* Old worker already stopped. */}});
// Cloud sessions and calibrated browser contracts must be supplied by Main, never renderer flags.
const tmeAiTransport=createTmeAiTransportProvider({diagnosticsRoot:root,platform:process.platform,cloudSession:()=>tmeAiCloud.submissionSession(),cloudExistingAlbumSession:()=>tmeAiCloud.existingAlbumSession(),readExternalReceipt:async(context)=>{const receipt=await tmeAiCloud.readExternalReceipt(context);persistExternalReceiptBarrier(root,receipt);return receipt},cloudPreparationSession:()=>tmeAiCloud.preparationSession(),native:tmeAiNative,nativeObserve:async(context)=>{
  const g=context.grant.input;
  return nativeSnapshot((await tmeAiNative.request('observe',{binding:g.binding,artistName:g.metadata.artistName})).snapshot);
}});
async function checkExternalReceiptBarrier(scope:any){const result=await rpc('internal.tmeAiSubmission.externalRecords',{});if(!result.ok)throw Error('EXTERNAL_RECEIPT_SCAN_REQUIRED');for(const receipt of result.value)persistExternalReceiptStop(root,receipt);return externalReceiptBarrier(root,scope)}
const planPublications=createPlanPublicationBrokers({prepare:{publicationBarrier:checkExternalReceiptBarrier,root,rpc:(method,input)=>rpc(method,input),port:tmeAiTransport.prepare,resolveScope:async(workId,createDerivative)=>{const result=await rpc('internal.tmeAiPrepare.resolveScope',{workId,createDerivative});if(!result.ok)throw Error(result.error.code);return result.value},available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,nativeHostHash:()=>createHash('sha256').update(fs.readFileSync(tmeAiNative.script)).digest('hex')},submission:{root,rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,observe:tmeAiTransport.observe,executor:tmeAiTransport.executor}});
const tmeAiPrepare=planPublications.prepare,tmeAiSubmission=planPublications.submission;
const unifiedPublish=createUnifiedPublishBroker({rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,publicationBarrier:checkExternalReceiptBarrier,preparationCapability:tmeAiTransport.preparationCapability,prepare:tmeAiPrepare,submission:tmeAiSubmission});
// Catalog and creation share the exact native lock with preparation/submission.
const albumSessions=new WeakMap<object,ReturnType<typeof createTmeAlbumBrowserTransport>>();
const planAlbums=createPlanAlbumBroker({rpc:(method,input)=>rpc(method,input),available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,getSession:()=>{
 const session=tmeAiCloud.existingAlbumSession();if(!session)return undefined;
 let transport=albumSessions.get(session);
 if(!transport){
  const rawTransport=createTmeAlbumBrowserTransport(session);
  transport={...rawTransport,catalog:input=>planPublications.native(()=>rawTransport.catalog(input)),select:input=>planPublications.native(()=>rawTransport.select(input)),create:input=>planPublications.native(()=>rawTransport.create(input)),reconcile:input=>planPublications.native(()=>rawTransport.reconcile(input))};
  albumSessions.set(session,transport);
 }
 return{transport,account:()=>planPublications.native(()=>session.account())};
},onAppend:()=>unifiedPublish.pump(),reconcileAppend:taskId=>unifiedPublish.reconcile(taskId)});
const providerText=createProviderTextBroker({credentials:apiCredentials,rpc,available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration});
const lyricWriting=createProviderTextBroker({queue:'lyricWriting',credentials:apiCredentials,rpc,
  stepLogRoot: root,
  available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,
  recordTiming:event=>performanceTelemetry.record('main',event)});
const materialWorkbench=createMaterialWorkbenchBroker({stagingDirectory:path.join(root,"staging"),credentials:apiCredentials,rpc,available:()=>mode==='production'&&!switching&&!closing,generation:()=>coreGeneration,chooseDirectory:()=>showOpenDialog({title:'选择只读素材目录',properties:['openDirectory']})});
app.on('before-quit',()=>providerText.stop());
app.on('before-quit',()=>lyricWriting.stop());
app.on('before-quit',()=>doubaoRunner.close());
app.on('before-quit',()=>tianyinRunner.close());
let scheduledMembershipCheck: Promise<boolean> | undefined;
function checkScheduledMembership(task: (allowed: boolean) => void) {
  let checking = false;
  return () => {
    if (closing || checking) return;
    if (!membershipAccess.required) return task(true);
    checking = true;
    scheduledMembershipCheck ??= membershipAccess.authorizeWorkspace().then(syncMembershipPolicy)
      .finally(() => { scheduledMembershipCheck = undefined; });
    void scheduledMembershipCheck.then(allowed => { if (!closing) task(allowed); })
      .catch(() => undefined).finally(() => { checking = false; });
  };
}
setInterval(checkScheduledMembership(allowed => {
  if (!allowed) return;
  if (!offlineAcceptance) {
    void trackMainOperation(() => Promise.allSettled([
      lyricWriting.pump(), productionFlow.pump(), unifiedPublish.pump(), providerText.pump(), materialWorkbench.pump(),
      planPuleRunner.pump(), planCoverImageRunner.pump(), planFanqiePublisher.pump(), planFanqieDirectoryPublisher.pump(),
      pumpQishuiPlans(),
    ])).catch(() => undefined);
  } else void pumpQishuiPlans().catch(() => undefined);
}), 2000).unref();
setInterval(checkScheduledMembership(allowed => {
  if (allowed) void trackMainOperation(() => planMiguDirectoryPublisher.pump()).catch(() => undefined);
  if (allowed) void trackMainOperation(() => planNeteaseDirectoryPublisher.pump()).catch(() => undefined);
}), 1000).unref();
setInterval(checkScheduledMembership(allowed => {
  if (!allowed) return;
  doubaoRunner.wake();
  tianyinRunner.wake();
  if(offlineAcceptance)return;
  void trackMainOperation(() => fanqieAccounts.pumpDownloadCleanup()
    .then(() => planFanqieDirectoryPublisher.recoverLegacyCleanup())).catch(() => undefined);
}),15_000).unref();
const pending = new Map<
  string,
  { resolve: (v: any) => void; reject: (e: any) => void; timer?: NodeJS.Timeout; startedAt: number; queueWaitMs: number; name: string; traceId: string }
>();
function startCore() {
  void tmeAiCloud.disconnect().catch(()=>{});
  coreGeneration++;
  invalidateMusicBrowserJobs();
  ready = new Promise((resolve, reject) => {
    const coreForkStartedAt = performance.now();
    child = utilityProcess.fork(
      path.join(__dirname, "core.cjs"),
      [root, mode, ...(membershipAccess.entitlementsEnabled ? ["--rainfall-membership-gated"] : [])],
      { stdio: "pipe", serviceName: "Rainfall Core" },
    );
    const worker = child;
    worker.once('spawn', () => {
      if (child === worker) performanceTelemetry.record('main', {kind:'main-startup',name:'core-process-spawn',
        durationMs:performance.now()-coreForkStartedAt});
    });
    child.stdout?.on("data", (b) => console.log(b.toString()));
    child.stderr?.on("data", (b) => console.error(b.toString()));
    child.on("message", (m) => {
      if (m?.kind === 'core-module-loaded') {
        if (child === worker) performanceTelemetry.record('main', {kind:'main-startup',name:'core-module-loaded',
          durationMs:performance.now()-coreForkStartedAt});
        return;
      }
      if (m?.kind === "doubao-work-changed") {
        if (child === worker && membershipAccess.canUse()) doubaoRunner.wake();
        return;
      }
      if (m?.kind === "tianyin-work-changed") {
        if (child === worker && membershipAccess.canUse()) tianyinRunner.wake();
        return;
      }
      if (m?.kind === "lyric-work-ready") {
        if (child === worker && !offlineAcceptance && membershipAccess.canUse()) lyricWriting.wake();
        return;
      }
      if (m?.kind === 'core-performance') {
        const event = m.event;
        if (event && typeof event === 'object') performanceTelemetry.record('core', event);
        return;
      }
      if(m.kind==='account-identity-request'){
        const generation=coreGeneration,assertCurrent=()=>{if(child!==worker||generation!==coreGeneration)throw Error('STALE_CORE_GENERATION')};
        void accountIdentity.provider(m,assertCurrent).then(value=>{if(child===worker&&generation===coreGeneration)worker.postMessage({kind:'account-identity-result',id:m.id,ok:true,value})},error=>{if(child===worker&&generation===coreGeneration){const code=error instanceof Error&&/^[A-Z0-9_]{1,100}$/.test(error.message)?error.message:'IDENTITY_READ_FAILED';worker.postMessage({kind:'account-identity-result',id:m.id,ok:false,error:{code}})}});return;
      }
      if(m.kind==='music-provider'){
        const generation=coreGeneration;
        const assertCurrent=()=>{if(child!==worker||generation!==coreGeneration)throw Error('STALE_CORE_GENERATION')};
        void liveMusic.provider(m,assertCurrent).then(value=>{
          if(child===worker&&generation===coreGeneration)worker.postMessage({kind:'music-provider-result',id:m.id,ok:true,value});
        },error=>{
          if(child!==worker||generation!==coreGeneration)return;
          const reason=error instanceof Error?error.message:'';
          const code=[generatedAudioSizeError,'PULE_DOWNLOAD_TIMEOUT','PULE_WAV_TRANSFER_FAILED','DOWNLOAD_URL_REJECTED','DOWNLOAD_REJECTED'].includes(reason)
            ?reason:'PROVIDER_OPERATION_FAILED';
          worker.postMessage({kind:'music-provider-result',id:m.id,ok:false,error:{code}});
        });return;
      }
      if (m.ready) {
        resolve();
        if (child === worker && membershipAccess.canUse()) doubaoRunner.wake();
        return;
      }
      const p = pending.get(m.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(m.id);
        performanceTelemetry.record('main', {
          kind: 'main-rpc', name: p.name, traceId: p.traceId,
          durationMs: performance.now() - p.startedAt, queueWaitMs: p.queueWaitMs, count: pending.size,
        });
        p.resolve(m.result);
      }
    });
    child.on("exit", (code) => {
      if (child !== worker) return;
      interruptTme();
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        performanceTelemetry.record('main', {
          kind: 'main-rpc-error', name: p.name, traceId: p.traceId, durationMs: performance.now() - p.startedAt,
          count: pending.size,
        });
        p.reject(new Error("CORE_EXITED"));
      }
      pending.clear();
      if (code) reject(new Error("CORE_START_FAILED"));
      if ((window || browserStudio) && !closing && !switching && restarts++ < 3) {
        startCore();
        ready.catch(() => undefined);
      }
    });
  });
}
async function rpc(method: string, input: any = {}, traceId = performanceTraceContext.getStore()) {
  const id = randomUUID();
  const requestTraceId = typeof traceId==='string'&&performanceTraceIdPattern.test(traceId)?traceId:id;
  const startedAt = performance.now();
  const name = typeof method === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/u.test(method) ? method : 'unknown';
  try { await ready; }
  catch (error) {
    performanceTelemetry.record('main', {
      kind: 'main-rpc-error', name, traceId: requestTraceId, durationMs: performance.now() - startedAt,
    });
    throw error;
  }
  const worker = child;
  if (membershipAccess.entitlementsEnabled && (
    method === "account.save" || method === "internal.membershipAccount.create" ||
    /^(internal\.(providerText|lyricWriting)\.context|internal\.(doubaoLyrics|tianyinLyrics)\.canDispatch)$/u.test(method) ||
    /^(planCenter|publicationTasks|creationTasks)\.(save|start|run|retry|resume|enable|toggle)/u.test(method) ||
    /^internal\..*(claim|ready|pending|jobs|check|dispatch|next)/iu.test(method)
  )) await syncMembershipPolicy();
  if (child !== worker) throw Error("WORKSPACE_CHANGED");
  const queueWaitMs = performance.now() - startedAt;
  return new Promise<any>((resolve, reject) => {
    // Large managed file transfers remain pending until Core completes or the workspace closes.
    const archiveTransfer = (method === "internal.export" && input?.kind === "backup") ||
      (method === "internal.import" && input?.role === "backup") ||
      (["internal.productionFlow.importAudio", "internal.materials.importAudio"].includes(method) && !!input?.stagedAudio) ||
      (method === "internal.planPule.assets" && Array.isArray(input?.songs) && input.songs.some((song: any) => song?.file));
    const timer = archiveTransfer ? undefined : setTimeout(() => {
      pending.delete(id);
      performanceTelemetry.record('main', {
        kind: 'main-rpc-timeout', name, traceId: requestTraceId,
        durationMs: performance.now() - startedAt, queueWaitMs, count: pending.size,
      });
      reject(new Error("OPERATION_TIMEOUT"));
    }, 180000);
    pending.set(id, { resolve, reject, timer, startedAt, queueWaitMs, name, traceId: requestTraceId });
    worker.postMessage({ id, traceId: requestTraceId, method, input });
  });
}
function scheduleDiagnosticRetention(){
  let running=false;
  const sweep=async()=>{
    if(running)return;
    running=true;
    try{
      const report=await cleanupExpiredDiagnostics(root);
      if(report.failures)console.warn('DIAGNOSTIC_RETENTION_INCOMPLETE',report.failures);
      const crashes=await cleanupExpiredCrashReports(root);
      if(crashes.errors)console.warn('CRASH_REPORT_RETENTION_INCOMPLETE',crashes.errors);
      const miguPlans=await planMiguDirectoryPublisher.prune();
      if(miguPlans.errors)console.warn('MIGU_PLAN_STATUS_RETENTION_INCOMPLETE',miguPlans.errors);
      console.info('RUNTIME_ARTIFACT_RETENTION',{diagnosticsDeleted:report.deleted,
        diagnosticsTrimmed:report.trimmed,crashReportsRemoved:crashes.removed,miguPlanStatusesRemoved:miguPlans.removed});
    }catch{console.warn('DIAGNOSTIC_RETENTION_INCOMPLETE');}
    finally{running=false;}
  };
  schedulePreparedRetention(sweep);
}
function scheduleLocalAudioRetention(){
  const sweep=async()=>{
    if(mode!=='production'||switching||closing)return;
    const result=await rpc('internal.localAudio.retention');
    if(result.ok&&result.value.deferred){
      setTimeout(()=>void sweep().catch(()=>console.warn('LOCAL_AUDIO_RETENTION_INCOMPLETE')),60_000).unref();
      return;
    }
    if(!result.ok){console.warn('LOCAL_AUDIO_RETENTION_INCOMPLETE',result.error.code);return;}
    console.info('LOCAL_AUDIO_RETENTION',result.value);
  };
  schedulePreparedRetention(sweep);
}
function scheduleFanqiePreparedRetention(){
  let running=false;
  const sweep=async()=>{
    if(running||mode!=='production'||switching||closing)return;
    running=true;
    const generation=coreGeneration;
    try{
      console.info('FANQIE_PREPARED_RETENTION_START');
      const snapshot=fanqieAccounts.preparedRetentionSnapshot();
      if(snapshot.unreadableJobs||snapshot.active){
        console.warn('FANQIE_PREPARED_RETENTION_DEFERRED',snapshot.unreadableJobs?'unreadable-job':'active-upload');
        return;
      }
      const confirmed=confirmedPreparedCleanup(root);
      if(confirmed.uploading)return;
      let cursor:string|undefined,scanned=0,eligible=0,removed=0,bytesRemoved=0;
      let fresh=0,active=0,unapproved=0,unsafe=0,errors=0;
      do{
        if(closing||switching||mode!=='production'||generation!==coreGeneration)return;
        const report=await sweepPreparedRetention(root,{limit:50,afterId:cursor,immediate:true,
          isActive:()=>fanqieAccounts.hasActivePreparedMaterials()||closing||switching||generation!==coreGeneration,
          canDelete:candidate=>{
            if(closing||switching||generation!==coreGeneration||fanqieAccounts.hasActivePreparedMaterials())return false;
            const key=process.platform==='win32'?path.resolve(candidate.folder).toLowerCase():path.resolve(candidate.folder);
            const reference=snapshot.folders.get(key);
            if(reference?.state!=='receipt'||reference.refs.length!==1)return false;
            const {upload,reference:job}=reference.refs[0];
            return upload.canExpirePreparedFolder(candidate.folder,job)&&confirmed.canDelete(candidate);
          },
          beforeDelete:candidate=>{
            if(closing||switching||generation!==coreGeneration||fanqieAccounts.hasActivePreparedMaterials())return false;
            const key=process.platform==='win32'?path.resolve(candidate.folder).toLowerCase():path.resolve(candidate.folder);
            const reference=snapshot.folders.get(key);
            if(reference?.state!=='receipt'||reference.refs.length!==1||!confirmed.beforeDelete(candidate))return false;
            const {upload,reference:job}=reference.refs[0];
            return upload.markPreparedFolderExpired(candidate.folder,new Date().toISOString(),job);
          }});
        scanned+=report.scanned;eligible+=report.eligible;removed+=report.removed;
        bytesRemoved+=report.bytesRemoved;fresh+=report.fresh;active+=report.active;
        unapproved+=report.unapproved;unsafe+=report.unsafe;errors+=report.errors;
        if(report.done)break;
        cursor=report.nextCursor;
        await new Promise(resolve=>setTimeout(resolve,100));
      }while(true);
      console.info('FANQIE_PREPARED_RETENTION',{scanned,eligible,removed,logicalBytesRemoved:bytesRemoved,
        fresh,active,unapproved,unsafe,errors});
    }catch{console.warn('FANQIE_PREPARED_RETENTION_INCOMPLETE');}
    finally{running=false;}
  };
  schedulePreparedRetention(sweep);
}
function trusted(event: Invocation) {
  if (event === browserCaller) return;
  if (
    !window || !event.senderFrame ||
    event.senderFrame !== window.webContents.mainFrame ||
    !event.senderFrame.url.startsWith("app://ui/")
  )
    throw Error("IPC_SOURCE_REJECTED");
}
function desktopReadyForUpdate() {
  const nativeWindow = window;
  return !!nativeWindow && !nativeWindow.isDestroyed() && !closing && !switching && !restoringWorkspace &&
    !browserStudio && !publishWorkbench && !mainOperationsInProgress && !pending.size &&
    !puleJobs.isBusy() && !sunoCnJobs.isBusy() && !miguPublication.isBusy() && !qishuiStudio.isBusy() &&
    !neteaseAlbums.isBusy() && !accountBrowsers.hasInteractiveWork() && !fanqieAccounts.hasActivePreparedMaterials() && !tmeWorkInProgress() &&
    !nativeWindow.webContents.isCurrentlyAudible() &&
    BrowserWindow.getAllWindows().every(candidate => candidate === nativeWindow || !candidate.isVisible());
}

function desktopReadyForAutomaticUpdate() {
  const nativeWindow = window;
  return !!nativeWindow && desktopReadyForUpdate() &&
    canRelaunchUpdateInBackground(nativeWindow, sessionRuntime.status().backgroundEnabled) &&
    powerMonitor.getSystemIdleTime() >= 60;
}

async function prepareWorkspaceUpdate(automatic: boolean, shouldContinue: () => boolean) {
  const nativeWindow = window;
  const safeToLeave = () => desktopReadyForUpdate() && (!automatic || shouldContinue());
  if (!nativeWindow || !safeToLeave() || !nativeWindow.webContents.getURL().startsWith("app://ui/")) return false;
  // Be conservative with local drafts while the renderer has an editor or prompt open,
  // even if the workspace window has been minimized.
  const hasInteractiveContent = await nativeWindow.webContents.executeJavaScript(
    "(" + (() => {
      const visible = (element: Element) => element.getClientRects().length > 0;
      const editors = document.querySelectorAll(
        "dialog[open], [role=dialog], [class*=editor-drawer], textarea:not([readonly]), [contenteditable=true]"
      );
      const filledInputs = document.querySelectorAll<HTMLInputElement>("form input:not([readonly])");
      return [...editors].some(visible) ||
        [...filledInputs].some(input => visible(input) && input.value !== "" && !["checkbox", "radio"].includes(input.type)) ||
        [...document.querySelectorAll("video")].some(video => !!video.srcObject && !video.ended);
    }).toString() + ")()"
  ).catch(() => true);
  if (hasInteractiveContent || !safeToLeave()) return false;
  let leaving = false;
  try {
    const reservation = await rpc("internal.update.prepare").catch(() => undefined);
    if (!reservation?.ok || reservation.value !== true || !safeToLeave()) return false;
    leaving = true;
    await shutdownWorkspaceForUpdate();
    return true;
  } finally {
    if (!leaving) await rpc("internal.update.resume").catch(() => undefined);
  }
}

function recoverWorkspaceAfterUpdateFailure() {
  closing = false;
  shutdownComplete = false;
  startCore();
  ready.catch(() => undefined);
}

async function shutdownWorkspaceForUpdate() {
  if (closing) throw Error("APP_CLOSING");
  closing = true;
  browserStudio?.close();
  publishWorkbench?.close();
  tmeAiNative.interrupt();
  const [coreClosed] = await Promise.allSettled([
    rpc("internal.close"),
    miguPublication.close(),
    puleJobs.close(),
    sunoCnJobs.close(),
    accountBrowsers.close(),
    fanqieAccounts.close(),
    tmeAiCloud.disconnect(),
    liveManagerForUpdate?.dispose(),
  ]);
  child?.kill();
  await performanceTelemetry.close().catch(() => undefined);
  shutdownComplete = true;
  if (coreClosed.status !== "fulfilled" || !coreClosed.value.ok) {
    recoverWorkspaceAfterUpdateFailure();
    throw Error("APP_UPDATE_CORE_CLOSE_FAILED");
  }
}
async function safe(fn: () => any, messages?: Record<string, string>) {
  try {
    return await fn();
  } catch (e: any) {
    if (messages && Object.hasOwn(messages, e?.message))
      return { ok: false, error: { code: e.message, message: messages[e.message] } };
    return {
      ok: false,
      error: {
        code:
          e.message === 'WORKSPACE_CHANGED' ? 'WORKSPACE_CHANGED' : e.message === "METHOD_NOT_ALLOWED"
            ? "METHOD_NOT_ALLOWED"
            : "REQUEST_REJECTED",
        message:
          e.message === 'WORKSPACE_CHANGED' ? '工作区已切换或恢复，请重新选择文件。' : e.message === "METHOD_NOT_ALLOWED"
            ? "不允许的操作"
            : "操作失败，请检查输入或本地文件。",
      },
    };
  }
}
const official: Record<string, string> = {
  ...neteaseTerms,
  miguLoginService: miguLoginTerms.service,
  miguLoginPrivacy: miguLoginTerms.privacy,
  ...platformPageUrls,
  yourmusicWorks: "https://app.yourmusic.fun/personal",
};
function handlers() {
  registerHandler("rainfall:internet-remote-assist", (event, action, input) => safe(async () => {
    trusted(event);
    return internetRemoteAssist(action, input);
  }));
  registerHandler('rainfall:performance-telemetry', (event, batch) => safe(async () => {
    trusted(event);
    const accepted = performanceTelemetry.recordBatch('renderer', batch);
    return { ok: true, value: { accepted, ...performanceTelemetry.stats() } };
  }));
  registerHandler('rainfall:fanqie-upload',(event,action,input)=>safe(async()=>{
    trusted(event);
    try {
      const {accountId,actionInput}=splitFanqieAccountInput(input);
      return await fanqieUploadAction(action,accountId,actionInput);
    }
    catch (error) {return {ok:false,error:fanqieCatalogError(error)}}
  }));
  registerHandler('rainfall:fanqie-catalog',(event,action,input)=>safe(async()=>{
    trusted(event);
    try {
      const {accountId,actionInput}=splitFanqieAccountInput(input);
      return {ok:true,value:await (await fanqieAccount(accountId)).catalog.ui(action,actionInput)};
    }
    catch (error) {return {ok:false,error:fanqieCatalogError(error)}}
  }));
    registerHandler('rainfall:tme-ai-submission',(event,action,input)=>safe(async()=>{
      trusted(event);
      try{return{ok:true,value:await tmeAiSubmission.ui(action,input)}}catch(e){
        const code=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'REQUEST_REJECTED';
        return{ok:false,error:{code,message:'腾讯 AI 检查未完成：'+code+'。'}};
      }
    }));
  registerHandler('rainfall:tme-ai-prepare',(event,action,input)=>safe(async()=>{
    trusted(event);
    try{if(action==='connectBrowser')return{ok:true,value:await tmeAiCloud.connect(input)};if(action==='inspectBrowserAccount')return{ok:true,value:await tmeAiCloud.inspectAccount(input)};if(action==='fillIntakeFields')return{ok:true,value:await tmeAiCloud.fillIntakeFields(input)};if(action==='browserStatus')return{ok:true,value:tmeAiCloud.status()};if(action==='disconnectBrowser')return{ok:true,value:await tmeAiCloud.disconnect()};const value=await tmeAiPrepare.ui(action,input);if(['register','start','run','reconcile','resumePicker','resumeCrop'].includes(action))void unifiedPublish.pump();return{ok:true,value}}catch(e){
      const code=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'REQUEST_REJECTED';
      return{ok:false,error:{code,message:'腾讯AI准备未完成：'+code+'。未知结果须只读核对，禁止重复上传；尚未接受条款或正式提交。'}};
    }
  }));
  registerHandler('rainfall:production-flow',(event,action,input)=>safe(async()=>{
    trusted(event);
    try{return{ok:true,value:await productionFlow.ui(action,input)}}catch(e){
      const code=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'REQUEST_REJECTED';
      return{ok:false,error:{code,message:'生产流程操作未完成：'+code+'。请查看本轮状态、配置和授权。'}};
    }
  }));
  registerHandler('rainfall:live-music',(event,action,input)=>safe(async()=>{trusted(event);return{ok:true,value:await liveMusic.ui(action,input)}}));
  registerHandler('rainfall:live-text',(event,action,input)=>safe(async()=>{
    trusted(event);
    try{return{ok:true,value:await liveText.ui(action,input)}}catch(e){
      const messages:Record<string,string>={CREDENTIAL_REQUIRED:'请先在账号设置保存 DeepSeek Key。未发起文本调用。',BUDGET_INSUFFICIENT:'本轮剩余预算不足以覆盖保守预留，未发起请求。',TEXT_TASK_BUSY:'原文本请求仍在处理中，请读取原任务结果。',TEXT_PROVIDER_BUSY:'此文本配置仍有进行中的请求，请等待原任务。',OUTCOME_UNKNOWN:'原请求结果或费用未知，禁止自动重发。',PROVIDER_RISK_FROZEN:'此配置存在费用或结果未核实的请求，请先核对原单。',REVISION_LIMIT:'已达到本轮确认的改写次数上限。',REVISION_CONFLICT:'任务或配置版本已变化，请刷新后查看。',REVISION_FEEDBACK_REQUIRED:'请填写本次改写反馈。',TEXT_PROFILE_REQUIRED:'请选择有效的 DeepSeek 文本配置。',WORKSPACE_CHANGED:'工作区已切换，请重新读取原任务。',PRODUCTION_REQUIRED:'真实文本调用仅在真实工作区开放。'};
      const code=e instanceof Error&&messages[e.message]?e.message:'REQUEST_REJECTED';
      return{ok:false,error:{code,message:messages[code]??'文本操作未完成，请核对配置、预算和任务状态。'}};
    }
  }));
  let checkTmeScope:()=>void = () => { throw Error('BROWSER_AUTHORIZATION_REQUIRED'); };
  const tme = new TmeBrowserManager({
    get: async id => { const r=await rpc('internal.tme.get',{id});if(!r.ok)throw Error(r.error.code);return r.value; },
    list: async () => { const r=await rpc('internal.tme.list');if(!r.ok)throw Error(r.error.code);return r.value; },
    update: async (id,revision,patch) => {const r=await rpc('internal.tme.update',{id,revision,patch});if(!r.ok)throw Error(r.error.code);return r.value;},
    bind: async (id,revision,identity) => {const r=await rpc('internal.tme.bind',{id,revision,identity});if(!r.ok)throw Error(r.error.code);return r.value;},
    assertCurrent: async draft => {checkTmeScope();const r=await rpc('internal.tme.current',{id:draft.id});if(!r.ok)throw Error(r.error.code);},
  }, root);
  const tmeScope=registerTmeBrowserHandlers((name,fn)=>registerHandler(name,fn),trusted,tme,{mode:()=>mode,generation:()=>coreGeneration,unavailable:()=>switching||closing});
  checkTmeScope = tmeScope.assertScope;
  let checkLiveScope:()=>void=()=>{throw Error('WINDOW_BINDING_REQUIRED');};
  const liveRpc=async(action:string,input:Record<string,unknown>={})=>{checkLiveScope();const r=await rpc('internal.tme.live',{action,...input});if(!r.ok)throw Error(r.error.code);return r.value;};
  const liveManager=new TmeLiveManager({
    units:id=>liveRpc('units',{id}),batches:()=>liveRpc('batches'),
    get:async id=>{checkLiveScope();const r=await rpc('internal.tme.get',{id});if(!r.ok)throw Error(r.error.code);return r.value;},
    assertCurrent:async d=>{checkLiveScope();const r=await rpc('internal.tme.current',{id:d.id});if(!r.ok)throw Error(r.error.code);},
    updateUnit:(id,patch)=>liveRpc('updateUnit',{id,patch}),updateBatch:(id,patch)=>liveRpc('updateBatch',{id,patch}),claim:(id,identity)=>liveRpc('claim',{id,identity}),start:id=>liveRpc('start',{id}),
  },new WindowsUiaTransport(path.join(__dirname,'tme-uia-host.ps1')),os.hostname());
  liveManagerForUpdate = liveManager;
  const liveScope=registerTmeLiveHandlers((name,fn)=>registerHandler(name,fn),trusted,liveManager,{mode:()=>mode,generation:()=>coreGeneration,unavailable:()=>switching||closing});
  checkLiveScope=liveScope.assertScope;
  tmeWorkInProgress = () => tmeScope.isBusy() || liveScope.isBusy();
  interruptTme=()=>{void tmeAiCloud.disconnect().catch(()=>{});tmeScope.invalidate();liveScope.invalidate();tmeAiNative.interrupt();};
  app.on('before-quit',()=>liveManager.dispose());
  registerApiCredentialHandlers(
    (channel, handler) => registerHandler(channel, handler),
    trusted,
    apiCredentials,
  );
  registerHandler("rainfall:call", (e, method, input) =>
    safe(async () => {
      trusted(e);
      if (method === "appUpdate.status" || method === "appUpdate.check" || method === "appUpdate.install") {
        const updater = appUpdater;
        if (!updater) {
          const value: AppUpdateStatus = { supported: false, state: "unsupported", currentVersion: app.getVersion() };
          return { ok: true, value };
        }
        if (method === "appUpdate.status") return { ok: true, value: updater.status() };
        if (method === "appUpdate.check") return { ok: true, value: updater.check() };
        if (updater.status().state !== "downloaded") {
          return { ok: false, error: { code: "APP_UPDATE_NOT_READY", message: "新版尚未下载完成。" } };
        }
        if (!await updater.install())
          return { ok: false, error: { code: "APP_UPDATE_BUSY", message: "工作台仍有操作进行中，请结束操作后再更新。" } };
        return { ok: true, value: null };
      }
      if (method === "automation.stepLogs")
        return { ok: true, value: await readBrowserStepLogs(root, browserStepQuery.parse(input)) };
      if (typeof method === "string" && method.startsWith("netease.album.")) {
        return safe(async () => {
          const value = validate(method, input) as { accountId: string };
          const { account, guard } = await tianyinAccountScope(value.accountId, true);
          if (account.provider !== "netease") throw Error("ACCOUNT_PROVIDER_MISMATCH");
          if (membershipAccess.entitlementsEnabled && !["netease.album.stop","netease.album.status"].includes(method)) {
            const permission = await managedAccountSlots.authorize(account.id, "netease");
            if (!permission.ok) return permission;
          }
          guard();
          return { ok:true, value:await neteaseAlbums.run(method, value) };
        }, albumErrors);
      }
      if (typeof method === "string" && method.startsWith("netease.credentials.")) {
        if (offlineAcceptance || mode !== "production" || switching || closing) throw Error("PRODUCTION_REQUIRED");
        const value = validate(method, input) as { accountId: string };
        const { account, guard } = await tianyinAccountScope(value.accountId, true);
        if (membershipAccess.entitlementsEnabled) {
          const permission = await managedAccountSlots.authorize(account.id, account.provider);
          if (!permission.ok) return permission;
        }
        guard();
        if (method === "netease.credentials.save") return { ok: true, value: neteasePasswords.save(account, value) };
        if (method === "netease.credentials.clear") neteasePasswords.clear(account.id);
        return { ok: true, value: neteasePasswords.status(account) };
      }
      if (typeof method === "string" && method.startsWith("migu.")) {
        try { return await miguAction(method, validate(method, input)); }
        catch (error) { return { ok: false, error: miguPublicationFailure(error) }; }
      }
      if (typeof method === "string" && method.startsWith("qishui.studio.")) {
        try { return await qishuiStudioAction(method, validate(method, input)); }
        catch (error) {
          const message = error instanceof Error ? error.message : "";
          const code = /^(QISHUI_[A-Z0-9_]{1,70}|WORKSPACE_CHANGED)$/u.test(message) ? message : "REQUEST_REJECTED";
          return { ok: false, error: { code, message: code } };
        }
      }
      if (typeof method === 'string' && isFanqieWorkIdMethod(method)) {
        const parsed = PlatformAccountIdSchema.parse(input);
        return withBrowserStepLog(root, "fanqie", randomUUID(), async () => {
          markBrowserStage(method);
          return fanqieWorkIdAction(method, parsed);
        });
      }
      const parsed = validate(method, input);
      if (method === 'publish.history.export') {
        const generation = coreGeneration, epoch = importEpoch;
        const result = await rpc(method, parsed);
        if (switching || closing || generation !== coreGeneration || epoch !== importEpoch) throw Error('WORKSPACE_CHANGED');
        return result;
      }
      if (method === 'automation.browser.settings') return { ok:true, value:automationBrowsers.list() };
      if (method === 'automation.browser.configure') return { ok:true, value:automationBrowsers.set(parsed) };
      if (method === 'automation.screenshot.history')
        return { ok:true, value:await readAutomationFailureHistory(root,(parsed as {date?:string}).date) };
      if (method === 'automation.screenshot.list')
        return { ok:true, value:await listAutomationFailures(root,(parsed as {runId?:string}).runId) };
      if (method === 'automation.screenshot.open') {
        if (offlineAcceptance) throw Error('METHOD_NOT_ALLOWED');
        const { id, artifact } = parsed as { id: string; artifact?: "html" };
        const file = await automationScreenshotFile(root, id, Date.now(), artifact);
        if (artifact === "html") shell.showItemInFolder(file);
        else if (await shell.openPath(file)) throw Error('AUTOMATION_SCREENSHOT_UNAVAILABLE');
        return { ok:true, value:null };
      }
      if (method === "planCenter.retryFanqieCleanup") {
        try {
          return { ok: true, value: await planFanqieDirectoryPublisher.retryCleanup(parsed) };
        } catch (error) {
          return { ok: false, error: fanqieCatalogError(error) };
        }
      }
      if (method === "planCenter.releaseFanqiePending") {
        try {
          return { ok: true, value: await planFanqieDirectoryPublisher.releasePending(parsed) };
        } catch (error) {
          return { ok: false, error: fanqieCatalogError(error) };
        }
      }
      if (method === "planCenter.importSunoWav") {
        try {
          if (offlineAcceptance) throw Error("PRODUCTION_REQUIRED");
          const imported = await planPuleRunner.importOriginalSunoWav((parsed as {attemptId:string}).attemptId, async (version, title) => {
            const choice = await showOpenDialog({ title: `补录 ${version} 版原 WAV · ${title}`, properties: ["openFile"],
              filters: [{ name: "原 WAV 音频", extensions: ["wav"] }] });
            return choice.canceled ? null : choice.filePaths[0];
          });
          return { ok: true, value: imported };
        } catch (error) {
          const code = error instanceof Error && /^[A-Z][A-Z0-9_]{2,120}$/u.test(error.message)
            ? error.message : "SUNO_CN_WAV_IMPORT_FAILED";
          return { ok: false, error: { code, message: code } };
        }
      }
      if (method === "planCenter.openFanqieDiagnostics") {
        const generation = coreGeneration;
        const result = await rpc("internal.planFanqieDirectory.diagnostics", parsed);
        if (!result.ok) return result;
        if (generation !== coreGeneration || switching || closing) throw Error("WORKSPACE_CHANGED");
        if (await shell.openPath(result.value.file)) return { ok: false, error: fanqieCatalogError(Error("FANQIE_DIAGNOSTICS_OPEN_FAILED")) };
        return { ok: true, value: null };
      }
      if (method === "platformImage.generate") {
        try {
          return { ok: true, value: await generatePlatformImage(parsed) };
        } catch (error) {
          return { ok: false, error: platformImageFailure(error) };
        }
      }
      if(method==='fanqie.artistCreate')return fanqieArtistCreation(parsed);
      if (method.startsWith("puleBrowser.") || method.startsWith("sunoCnBrowser.")) {
        const jobs = method.startsWith("sunoCnBrowser.") ? sunoCnJobs : puleJobs;
        try {
          switch (method.split(".")[1]) {
            case "status":
              return { ok: true, value: mode === "production" && !offlineAcceptance ? jobs.status((parsed as { force?: boolean }).force) : [] };
            case "history":
              return { ok: true, value: mode === "production" && !offlineAcceptance ? jobs.history() : [] };
            case "historyPage":
              return { ok: true, value: mode === "production" && !offlineAcceptance
                ? jobs.historyPage(parsed) : { rows: [], total: 0 } };
            case "chooseAudio": return { ok: true, value: await jobs.chooseAudio() };
            case "start": return { ok: true, value: await jobs.start(parsed) };
            case "retryCovers": return { ok: true, value: await jobs.retryCovers(parsed) };
            case "confirm": return { ok: true, value: jobs.confirm(parsed) };
            case "stop": return { ok: true, value: jobs.stop(parsed) };
          }
        } catch (error) {
          const code = error instanceof Error && /^(?:PULE_[A-Z_]+|SUNO_CN_[A-Z_]+|MIGU_[A-Z_]+|DOWNLOAD_ROOT_[A-Z_]+|WORKSPACE_CHANGED|IMAGE_PROFILE_REQUIRED|IMAGE_MODEL_REQUIRED|REVISION_CONFLICT)$/u.test(error.message)
            ? error.message : "PULE_REQUEST_FAILED";
          return { ok: false, error: { code, message: code } };
        }
      }
      if(method==='publish.qishui.prepare')return prepareQishuiRelease(parsed);
      if(method.startsWith('publish.qishui.'))return qishuiAction(method,parsed);
      if(method==='planCenter.qishuiSubmitted')return qishuiSubmission(parsed);
      if(method==="accountSession.open")return openManagedPlatformSession(parsed);
      if(method==="accountSession.status"){
        try {
          return {ok:true,value:await platformSession(method,parsed)};
        } catch(error){return {ok:false,error:platformSessionError(error)};}
      }
      if (membershipAccess.entitlementsEnabled && method === "account.save") {
        return managedAccountSlots.save(parsed as Parameters<typeof managedAccountSlots.save>[0]);
      }
      if (method === "account.delete" && neteaseAlbums.isBusy((parsed as { accountId:string }).accountId))
        return { ok:false, error:{ code:"NETEASE_ALBUM_BUSY", message:albumErrors.NETEASE_ALBUM_BUSY } };
      if (membershipAccess.entitlementsEnabled && method === "account.delete") {
        const removed = await managedAccountSlots.remove(parsed as Parameters<typeof managedAccountSlots.remove>[0]);
        if (removed.ok && mode === "production" && !offlineAcceptance)
          neteasePasswords.clear((parsed as { accountId: string }).accountId);
        return removed;
      }
      if (membershipAccess.entitlementsEnabled && method === "binding.save") {
        const { accountId } = parsed as { accountId: string };
        const local = await rpc("internal.membershipAccount.get", { id: accountId });
        if (!local.ok) return local;
        if (!local.value) return { ok: false, error: { code: "ACCOUNT_NOT_FOUND", message: "平台账号不存在。" } };
        const permission = await managedAccountSlots.authorize(accountId, local.value.provider);
        if (!permission.ok) return permission;
      }
        if(method.startsWith('materials.'))return{ok:true,value:await materialWorkbench.ui(method.slice('materials.'.length),parsed)};
      if(method.startsWith('accountIdentity.'))return accountIdentityUiResponse(()=>accountIdentity.ui(method.slice('accountIdentity.'.length),parsed));
      if(method==='directoryTasks.chooseDirectory')return chooseDirectoryTaskSource(parsed,{
        capture:()=>({mode,generation:coreGeneration,epoch:importEpoch,available:!switching&&!closing}),
        choose:()=>showOpenDialog({title:'选择任务请求目录',properties:['openDirectory']}),rpc,
      });
      if(method==='downloadArchive.chooseDirectory'){
        const selection=DownloadArchiveRevisionSchema.parse(parsed),generation=coreGeneration,epoch=importEpoch;
        const result=await showOpenDialog({title:'选择歌曲和发布材料的下载目录',properties:['openDirectory']});
        if(generation!==coreGeneration||epoch!==importEpoch||switching||closing)throw Error('WORKSPACE_CHANGED');
        if(result.canceled)return {ok:true,value:null};
        if(result.filePaths.length!==1)throw Error('DIRECTORY_SELECTION_REQUIRED');
        return rpc('internal.downloadArchive.configureDirectory',{...selection,root:result.filePaths[0]});
      }
      if(method==='inbox.bridge.chooseDirectory')return chooseInboxBridgeProject({
        capture:()=>({mode,generation:coreGeneration,epoch:importEpoch,available:!switching&&!closing}),
        choose:()=>showOpenDialog({title:'选择专用 dot-delivery 项目目录（包含 incoming 和 receipts）',properties:['openDirectory']}),rpc,
      });
      if(method==='runtime.settings')return{ok:true,value:sessionRuntime.status()};
      if(method==='runtime.configure'){
        const settings=sessionRuntime.configure(parsed as {backgroundEnabled:boolean;loginAtStartup:boolean},true);
        const file=path.join(root,'runtime-preferences.json');fs.writeFileSync(file+'.tmp',JSON.stringify(settings));fs.renameSync(file+'.tmp',file);
        return{ok:true,value:settings};
      }
      if (method === "runtime")
        return {
          ok: true,
          value: {
            mode,
            root,
            versions: process.versions,
            packaged: app.isPackaged,
              offlineAcceptance,
              offlineNetworkBlocks,
              offlineInvocationCounts:{...offlineInvocationCounts},
            appVersion: app.getVersion(),
            externalConnections: null,
            networkObservationScope: 'not_measured_by_runtime',
          },
        };
      if(method==="planCenter.refreshModels")return{ok:true,value:await planModels.ui("refresh",parsed)};
      if(['planAlbums.refresh','planAlbums.capabilities','planAlbums.confirm','planAlbums.reconcile'].includes(method))return{ok:true,value:await planAlbums.ui(method.slice('planAlbums.'.length),parsed)};

      if (method === "publish.reconcile") return {ok:true,value:await unifiedPublish.reconcile((parsed as {id:string}).id)};
      if (method === "publish.simple" && mode === 'production') {
        return publishRequest(method,parsed);
      }
      if (method === 'creationTasks.start'||method === 'creationTasks.checkReceipt') {
        const result = await rpc(method,parsed);
        if (result.ok && !offlineAcceptance && (method === 'creationTasks.checkReceipt'||(parsed as {outputs:{music:boolean}}).outputs.music))
          void planPuleRunner.pump().catch(() => undefined);
        return result;
      }
      if(method==='planCenter.checkPuleBrowserReceipt'){
        const {attemptId}=z.strictObject({attemptId:z.string().min(1).max(500)}).parse(parsed);
        return {ok:true,value:await planPuleRunner.checkStoppedBrowserReceipt(attemptId)};
      }
      if (method.startsWith("lyricWriting.start")) {
        const jobId = (parsed as { id: string }).id;
        return withBrowserStepLog(root, "text_api", jobId, async () => {
          markBrowserStage("text-job-create");
          const result = await traceBrowserOperation("wait", "text-job-create", "core-lyric-job", undefined,
            () => rpc(method, parsed));
          if (!result.ok) await recordBrowserStep("stage", "error", "text-job-create", { code: result.error.code });
          return result;
        });
      }
      if (method === "lyricWriting.read") {
        const started = performance.now();
        const result = await rpc(method, parsed);
        const jobId = (parsed as { id: string }).id;
        await withBrowserStepLog(root, "text_api", jobId, () => recordBrowserStep("wait", result.ok ? "ok" : "error",
          "text-job-read", { target: "core-lyric-job", elapsedMs: Math.round(performance.now() - started),
            code: result.ok ? undefined : result.error.code }));
        return result;
      }
      if(method==='publicationTasks.stop'||method==='planCenter.stop')return stopPlanWindows(method,parsed);
      if(method==='planCenter.run')return startPlanExecution(parsed);
      if (method === "account.delete" && mode === "production" && !offlineAcceptance) {
        const id = (parsed as { accountId: string }).accountId;
        const removed = await miguLogin.deleteAccount(id, () => rpc(method, parsed));
        if (removed.ok) neteasePasswords.clear(id);
        return removed;
      }
      return ["apiProfile.save", "platformImage.prepareCredential", "platformImage.setDefault"].includes(method)
        ? apiCredentials.runExclusive(() => rpc(method, parsed))
        : rpc(method, parsed);
    }),
  );
  registerHandler("rainfall:import", (e, role, workId, requestId) =>
    safe(async () => {
      trusted(e);
      if (
        ![
          "audio_A",
          "audio_B",
          "cover",
          "cover_B",
          "rights",
          "certificate",
          "legacy",
          "backup",
          "lyrics",
          "coverResultImage",
          "coverResultManifest",
        ].includes(role)
      )
        throw Error("ROLE");
      if (workId && !/^[a-f0-9-]{36}$/.test(workId)) throw Error("WORK_ID");
      if((role==='certificate'||role==='cover_B')&&!workId)throw Error('WORK_ID_REQUIRED');
      const importGeneration=coreGeneration;
      const dialogEpoch=importEpoch;
      if(role.startsWith('coverResult')&&(!workId||typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId)))throw Error('COVER_REQUEST_REQUIRED');
      const offlineImport = offlineAcceptance && role === "backup";
      const scopedRestore = () => {
        const current = backupRestoreScope && offlineBackupRestoreScope();
        return current && current.source === backupRestoreScope?.source && current.stamp === backupRestoreScope.stamp ? current : undefined;
      };
      const restoreScope = offlineImport ? scopedRestore() : undefined;
      const restoreDisabled = { ok: false as const, error: { code: "OFFLINE_ACCEPTANCE_ACTION_DISABLED", message: "离线验收的备份来源不可用。" } };
      if (offlineImport && !restoreScope) return restoreDisabled;
      const r = restoreScope ? { canceled: false, filePaths: [restoreScope.source] } : await showOpenDialog({
        title: role === "backup" ? "选择备份恢复" : role === 'certificate' ? '选择原创证书' : "导入本地文件",
        properties: ["openFile"],
        ...(role === 'certificate' ? {filters:[{name:'原创证书',extensions:['pdf','png','jpg','jpeg','webp']}]} : {}),
      });
      if (r.canceled) return { ok: true, value: null };
      if(importGeneration!==coreGeneration||dialogEpoch!==importEpoch||switching||closing)throw Error('WORKSPACE_CHANGED');
      if (role === "legacy") {
        const preview = await rpc("internal.previewLegacy", {
          source: r.filePaths[0],
        });
        if (!preview.ok) return preview;
        const confirmation = await showMessageBox({
          type: "question",
          title: "原型迁移预览",
          message: "将导入 " + preview.value.works + " 首作品到隔离模拟库。",
          detail:
            "旧音频blob无法迁移；需要重新导入 " +
            preview.value.missingAudio +
            " 首音频。原型数据保留，不恢复真实发布状态。",
          buttons: ["确认导入", "取消"],
          defaultId: 1,
          cancelId: 1,
        });
        if (confirmation.response !== 0) return { ok: true, value: null };
      }
      const performImport = () =>
        rpc("internal.import", { role, workId, requestId, source: r.filePaths[0] });
      return role === "backup"
        ? apiCredentials.runExclusive(async () => {
            if (tmeScope.isBusy() || liveScope.isBusy()) throw Error("TME_BUSY");
            if (closing || switching || importGeneration !== coreGeneration || dialogEpoch !== importEpoch)
              throw Error("WORKSPACE_CHANGED");
            if (offlineImport && !scopedRestore()) return restoreDisabled;
            tmeScope.invalidate();
            liveScope.invalidate();
            importEpoch++;
            switching = true;
            restoringWorkspace = true;
            try {
              invalidateMusicBrowserJobs();
              await miguPublication.close();
              await tmeAiCloud.disconnect();
              if (closing || importGeneration !== coreGeneration) throw Error("WORKSPACE_CHANGED");
              if (offlineImport && !scopedRestore()) return restoreDisabled;
              return await performImport();
            } finally {
              restoringWorkspace = false;
              switching = false;
            }
          })
        : performImport();
    }),
  );
  registerHandler("rainfall:export", (e, kind, input) =>
    safe(async () => {
      trusted(e);
      if (switching || closing) throw Error("WORKSPACE_CHANGED");
      if (isConfiguredDownloadKind(kind)) {
        let expectedDownloadRoot: string | undefined;
        if (offlineAcceptance) {
          const scoped = kind === "workAudio" ? workAudioExportScope : kind === "materials" ? materialsExportBatchId : undefined;
          expectedDownloadRoot = scoped && offlineConfiguredExportRoot();
          if (!expectedDownloadRoot) throw Error("OFFLINE_ACCEPTANCE_ACTION_DISABLED");
          const generation = coreGeneration;
          const config = await rpc("downloadArchive.read", {});
          if (!config.ok || config.value.root !== expectedDownloadRoot || generation !== coreGeneration || switching || closing)
            throw Error("OFFLINE_ACCEPTANCE_ACTION_DISABLED");
        }
        const result = await rpc("internal.export", { kind, input, ...(expectedDownloadRoot ? { expectedDownloadRoot } : {}) });
        if (!result.ok) {
          const message = downloadArchiveErrors[result.error.code];
          if (message) return { ok: false, error: { ...result.error, message } };
        }
        return result;
      }
      if (kind !== "backup" && kind !== "diagnostics") throw Error("KIND");
      if (offlineAcceptance) {
        const destination = kind === "backup" && offlineBackupExportDestination();
        if (!destination || destination !== backupExportDestination)
          return { ok: false, error: { code: "OFFLINE_ACCEPTANCE_ACTION_DISABLED", message: "离线验收的备份目标不可用。" } };
        return rpc("internal.export", { kind, destination });
      }
      const generation = coreGeneration, epoch = importEpoch;
      const ext = kind === "backup" ? "rainfall-backup.zip" : "txt";
      const r = await showSaveDialog({
        defaultPath: `Rainfall-${kind}-${Date.now()}.${ext}`,
      });
      if (r.canceled) return { ok: true, value: null };
      if (generation !== coreGeneration || epoch !== importEpoch || switching || closing) throw Error("WORKSPACE_CHANGED");
      return rpc("internal.export", { kind, input, destination: r.filePath });
    }),
  );
  registerHandler("rainfall:mode", (e, next) =>
    safe(() =>
      apiCredentials.runExclusive(async () => {
        trusted(e);
        if (!["production", "simulation"].includes(next)) throw Error("MODE");
          if(tmeScope.isBusy()||liveScope.isBusy())throw Error('TME_BUSY');
          tmeScope.invalidate();
          liveScope.invalidate();
        switching = true;
        invalidateMusicBrowserJobs();
        tmeAiNative.interrupt();
        await miguPublication.close();
        await tmeAiCloud.disconnect();
        try {
          await rpc("internal.close");
          child.kill();
          mode = next;
          startCore();
          await ready;
          return { ok: true, value: { mode } };
        } finally {
          switching = false;
        }
      }),
    ),
  );
  registerHandler("rainfall:official", (e, provider) =>
    safe(async () => {
      trusted(e);
      if (provider === 'browserStudio') {
        if (offlineAcceptance) throw Error('OFFLINE_ACCEPTANCE_ACTION_DISABLED');
        await openBrowserStudio();
        return { ok: true, value: true };
      }
      if(provider==='publishWorkbench'){
        if(offlineAcceptance||mode!=='production'||switching||closing)throw Error('PRODUCTION_REQUIRED');
        publishWorkbench??=startPublishWorkbench(path.join(__dirname,'ui'),workbenchDispatch);
        const current=publishWorkbench;
        const url=await current.ready.catch(error=>{if(publishWorkbench===current)publishWorkbench=undefined;throw error;});
        await shell.openExternal(url);
        return {ok:true,value:true};
      }
      if (typeof provider !== "string" || !Object.hasOwn(official, provider)) throw Error("PROVIDER");
      const key = provider === "yourmusicWorks" ? "yourmusic" : provider.startsWith("miguLogin") ? "migu" : provider;
      const failure = Object.hasOwn(neteaseTerms, provider) ? undefined :
        await requirePlatform([key], "platform-management", "open", true);
      if (failure) return failure;
      await shell.openExternal(official[provider]);
      return { ok: true, value: true };
    }),
  );
  registerHandler("rainfall:netease-session", (e, action, input) =>
    safe(async () => {
      trusted(e);
      const { accountId } = PlatformAccountIdSchema.parse(input);
      const generation = coreGeneration;
      const account = await browserAccount(accountId);
      if (account.provider !== "netease") throw Error("ACCOUNT_PROVIDER_MISMATCH");
      const guard = () => {
        if (closing || switching || generation !== coreGeneration || mode !== "production") throw Error("WORKSPACE_CHANGED");
      };
      guard();
      if (action === "close") {
        await accountBrowsers.closeAccount(accountId);
        guard();
        return { ok: true, value: true };
      }
      if (action === "status") {
        const value = await accountBrowsers.neteaseStatus(accountId);
        guard();
        return { ok: true, value };
      }
      if (action === "open" || action === "uploadPage") {
        if (membershipAccess.entitlementsEnabled) {
          const permission = await managedAccountSlots.authorize(accountId, "netease");
          if (!permission.ok) return permission;
        }
        const value = await accountBrowsers.open(account,
          action === "open" ? platformAccountLoginUrl("netease") : neteaseUploadUrl, guard);
        guard();
        return { ok: true, value };
      }
      throw Error("NETEASE_ACTION");
    }, tianyinReasonLabels),
  );
  registerHandler("rainfall:netease-tianyin", (e, action, input) =>
    safe(async () => {
      trusted(e);
      const payload = (input ?? {}) as { accountId?: unknown; writer?: unknown; prompt?: unknown };
      const selection = PlatformAccountIdSchema.safeParse({ accountId: payload.accountId });
      if (!selection.success) throw Error("TIANYIN_ACCOUNT_REQUIRED");
      const { accountId } = selection.data;
      const { account, guard } = await tianyinAccountScope(accountId);
      if (membershipAccess.entitlementsEnabled && ["open", "writers", "generate"].includes(action)) {
        const permission = await managedAccountSlots.authorize(accountId, "netease_tianyin");
        if (!permission.ok) return permission;
      }
      if (action === "status") {
        const value = await tianyinStatus(await accountBrowsers.readTianyinPage(accountId));
        guard();
        return { ok: true, value };
      }
      if (action === "open" || action === "writers") {
        const value = await accountBrowsers.withTianyinPage(account, guard,
          page => action === "open" ? openTianyin(page) : listTianyinWriters(page));
        return { ok: true, value };
      }
      if (action === "generate") {
        const writer = typeof payload.writer === "string" ? payload.writer.trim() : "";
        const prompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
        if (!writer) throw Error("TIANYIN_WRITER_REQUIRED");
        if (!prompt) throw Error("TIANYIN_PROMPT_REQUIRED");
        const value = await accountBrowsers.withTianyinPage(account, guard, page => writeTianyinLyrics(page, { writer, prompt }, async () => {
          const denied = await requirePlatform(["netease_tianyin"], "platform-management", "generate");
          if (denied && !denied.ok) throw Error(denied.error.code);
          guard();
        }, guard));
        return { ok: true, value };
      }
      throw Error("TIANYIN_ACTION");
    }, tianyinReasonLabels),
  );
}

async function readMaterialCover(request: Request): Promise<Response> {
      try{
        const url=new URL(request.url),generation=coreGeneration,parts=url.pathname.slice(1).split('/'),uuid=/^[a-f0-9-]{36}$/;
        if(switching||closing||(membershipAccess.required&&!await membershipAccess.authorizeWorkspace()))return new Response('Not found',{status:404});
        let result;
        if(url.host==='preview'&&parts.length===2&&parts.every(part=>uuid.test(part))){const sha256=url.searchParams.get('sha256');if(!sha256||!/^[a-f0-9]{64}$/.test(sha256))return new Response('Not found',{status:404});result=await rpc('internal.materials.previewCoverPath',{previewId:parts[0],rowId:parts[1],sha256});}
        else{const materialId=parts[0],revision=Number(url.searchParams.get('revision'));if(url.host!=='cover'||parts.length!==1||!uuid.test(materialId)||!Number.isSafeInteger(revision)||revision<1)return new Response('Not found',{status:404});result=await rpc('internal.materials.coverPath',{materialId,revision});}
        if(!result.ok||generation!==coreGeneration||switching||closing||!membershipAccess.canUse())return new Response('Not found',{status:404});
        const response=await net.fetch(pathToFileURL(result.value).href);
        if(url.host==='preview'){const bytes=Buffer.from(await response.arrayBuffer());if(createHash('sha256').update(bytes).digest('hex')!==url.searchParams.get('sha256'))return new Response('Changed source',{status:404});return new Response(bytes,{headers:{'Content-Type':response.headers.get('content-type')??'application/octet-stream','Cache-Control':'no-store'}});}
        return response;
      }catch{return new Response('Not found',{status:404});}
}
async function readMedia(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    const generation = coreGeneration;
    const epoch = importEpoch;
    const isCurrent = () => !switching && !closing && generation === coreGeneration && epoch === importEpoch;
    if (!isCurrent() || url.host !== "asset" || !/^[a-f0-9-]{36}$/.test(id))
      return new Response("Not found", { status: 404 });
    if (membershipAccess.required && !await membershipAccess.authorizeWorkspace())
      return new Response("Not found", { status: 404 });
    const result = await rpc("internal.locate", { id });
    if (!result.ok || !isCurrent() || !membershipAccess.canUse()) return new Response("Missing asset", { status: 404 });
    return await createManagedMediaResponse(request, result.value, isCurrent);
  } catch {
    return new Response("Media unavailable", { status: 404 });
  }
}
async function createDesktopWindow() {
    if (window) return window;
    const nativeWindow = new BrowserWindow({
      width: 1440,
      height: 1000,
      minWidth: 1000,
      minHeight: 700,
      title: "Rainfall Studio",
      backgroundColor: "#101015",
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    window = nativeWindow;
    nativeWindow.removeMenu();
    nativeWindow.once('closed', () => { if (window === nativeWindow) window = undefined; });
    nativeWindow.on("close", (event) => {
      if (!closing && sessionRuntime.closeRequested()) event.preventDefault();
    });
    nativeWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    nativeWindow.webContents.on("will-navigate", (e, url) => {
      if (!url.startsWith("app://ui/")) e.preventDefault();
    });
    nativeWindow.webContents.session.setPermissionRequestHandler(
      (_wc, _permission, callback) => callback(false),
    );
    await nativeWindow.loadURL("app://ui/index.html");
    return nativeWindow;
}
app
  .whenReady()
  .then(async () => {
    const startupStartedAt = performance.now();
    // The source launcher must serve its own build. The workspace lease still protects the shared library.
    if (!browserFresh && !app.requestSingleInstanceLock()) {
      app.quit();
      return;
    }
    lease = await acquireWorkspaceLease(root);
    const legacyUpdate = process.platform === "win32" && app.isPackaged && !browserOnly && !offlineAcceptance &&
      consumeLegacyUpdate(process.execPath, process.argv.slice(1), root);
    if (process.platform === "win32" && app.isPackaged && !browserOnly && !offlineAcceptance &&
        mode === "production" && membershipAccess.required) {
      const handler = membershipInvitationHandler(root, app.getPath("appData"));
      if (handler) app.setAsDefaultProtocolClient(membershipInvitationScheme, handler.executable, handler.args);
    }
    performanceTelemetry.record('main', {kind:'main-startup',name:'workspace-lease',durationMs:performance.now()-startupStartedAt});
    if(!offlineAcceptance)scheduleDiagnosticRetention();
    const coreStartedAt = performance.now();
    startCore();
    const coreReady = ready.then(() => {
      performanceTelemetry.record('main', {kind:'main-startup',name:'core-ready',durationMs:performance.now()-coreStartedAt});
      if (!offlineAcceptance) scheduleBuildCacheRetention(root, () => mode === "production" && !switching && !closing);
    });
    const updateExe = path.resolve(path.dirname(app.getPath("exe")), "..", "Update.exe");
    const currentVersion = app.getVersion();
    // This is Squirrel's version-selecting launcher, outside the current version directory.
    const installedLauncher = path.join(path.dirname(updateExe), path.basename(app.getPath("exe")));
    const hasInstalledLauncher = () => {
      try { return fs.statSync(installedLauncher, { throwIfNoEntry: false })?.isFile() === true; }
      catch { return false; }
    };
    const packagesDirectory = path.join(path.dirname(updateExe), "packages");
    const fetchUpdate = createElectronDeltaFetcher(net.request);
    appUpdater = createAppUpdater({
      updater: autoUpdater,
      currentVersion,
      feedUrl: process.env.RAINFALL_UPDATE_FEED_URL ?? "",
      squirrelInstalled: !browserOnly && process.platform === "win32" && app.isPackaged && fs.existsSync(updateExe),
      squirrelFirstRun: process.argv.includes("--squirrel-firstrun"),
      canInstallAutomatically: () => desktopReadyForAutomaticUpdate() && hasInstalledLauncher(),
      prepareInstall: prepareWorkspaceUpdate,
      restartForUpdate(automatic) {
        try {
          if (!hasInstalledLauncher()) {
            if (automatic) throw Error("APP_UPDATE_LAUNCHER_UNAVAILABLE");
            process.env.RAINFALL_DATA_ROOT = root;
            autoUpdater.quitAndInstall();
            return;
          }
          const background = !!window && canRelaunchUpdateInBackground(window, sessionRuntime.status().backgroundEnabled);
          const args = updateRelaunchArguments(root, automatic, background);
          app.relaunch({ execPath: installedLauncher, args });
          app.quit();
        } catch (error) {
          // Keep an actionable workspace if Windows could not schedule the replacement process.
          recoverWorkspaceAfterUpdateFailure();
          throw error;
        }
      },
      prepareDeltaFeed: offlineAcceptance ? undefined : (feedUrl, onDownloadProgress) => prepareAppUpdateDelta({
        feedUrl,
        currentVersion,
        packagesDirectory,
        temporaryRoot: path.join(root, "runtime"),
        fetch: fetchUpdate,
        onDownloadProgress,
      }),
      watchFullDownload: offlineAcceptance ? undefined : (feedUrl, signal, report) =>
        watchNativeAppUpdate({ feedUrl, packagesDirectory, fetch: fetchUpdate }, signal, report),
    });
    if (!offlineAcceptance) appUpdater.startAutomaticChecks();
    protocol.handle("app", async (request) => {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname);
      const target = path.resolve(__dirname, "ui", "." + rel);
      const allowed = path.resolve(__dirname, "ui");
      if (url.host !== "ui" || !target.startsWith(allowed + path.sep))
        return new Response("Forbidden", { status: 403 });
      const response = await net.fetch("file:///" + target.replace(/\\/g, "/"));
      if (!membershipAccess.required || url.pathname !== "/index.html" || !response.ok) return response;
      return new Response((await response.text()).replace("</head>", '<meta name="rainfall-membership" content="1" /></head>'),
        { headers: { "Content-Type": "text/html; charset=utf-8" } });
    });
    protocol.handle("material-cover", readMaterialCover);
    protocol.handle("media", readMedia);
    handlers();
    const runtimePreferences=path.join(root,'runtime-preferences.json');
    if(fs.existsSync(runtimePreferences)){
      try {
        const saved=JSON.parse(fs.readFileSync(runtimePreferences,'utf8'));
        if(typeof saved.backgroundEnabled==='boolean'&&typeof saved.loginAtStartup==='boolean')sessionRuntime.configure({backgroundEnabled:saved.backgroundEnabled,loginAtStartup:saved.loginAtStartup},true,!browserOnly);
      } catch { /* Preserve malformed preferences; open normally so the user can repair them. */ }
    }
    if (browserOnly) {
      await coreReady;
      if(!offlineAcceptance){scheduleFanqiePreparedRetention();scheduleLocalAudioRetention();}
      const url = await openBrowserStudio(!browserNoOpen);
      performanceTelemetry.record('main', {kind:'main-startup',name:'browser-ready',durationMs:performance.now()-startupStartedAt});
      if (browserNoOpen) console.log("RAINFALL_BROWSER_URL=" + url);
      else setTrayEnabled(true);
      // The source launcher gives each process its own snapshot. Never persist the browser session URL.
      if (browserFresh && process.defaultApp && process.argv.includes("--rainfall-browser-launch-check"))
        fs.writeFileSync(path.join(app.getAppPath(), ".browser-ready-" + process.pid), "", { flag: "wx" });
    } else {
      // Load the shell while Core opens the library; keep the window hidden until both are ready.
      const windowLoadStartedAt = performance.now();
      const windowReady = createDesktopWindow().then(nativeWindow => {
        performanceTelemetry.record('main', {kind:'main-startup',name:'desktop-window-load',durationMs:performance.now()-windowLoadStartedAt});
        return nativeWindow;
      });
      const [, nativeWindow] = await Promise.all([coreReady, windowReady]);
      performanceTelemetry.record('main', {kind:'main-startup',name:'desktop-ready',durationMs:performance.now()-startupStartedAt});
      if(!offlineAcceptance){scheduleFanqiePreparedRetention();scheduleLocalAudioRetention();}
      const backgroundEnabled = sessionRuntime.status().backgroundEnabled;
      if (legacyUpdate && !backgroundEnabled) {
        setTrayEnabled(true);
        nativeWindow.once("show", () => {
          if (!sessionRuntime.status().backgroundEnabled) setTrayEnabled(false);
        });
      }
      if (!performanceHeadless && !legacyUpdate && showDesktopWindowOnStartup(process.argv, backgroundEnabled))
        nativeWindow.show();
    }
  })
  .catch((err) => {
    console.error(err);
    app.exit(browserFresh && err instanceof Error && err.message === "WORKSPACE_ALREADY_OWNED" ? 73 : 1);
  });
let closing = false;
let shutdownComplete = false;
app.on("before-quit", (e) => {
  appUpdater?.stopAutomaticChecks();
  if (shutdownComplete) return;
  e.preventDefault();
  if (closing) return;
  closing = true;
  browserStudio?.close();
  publishWorkbench?.close();
  void tmeAiCloud.disconnect().catch(()=>{});
  tmeAiNative.interrupt();
  const cleanup = child
    ? [rpc("internal.close"), miguPublication.close(), puleJobs.close(), sunoCnJobs.close(), accountBrowsers.close(), fanqieAccounts.close()]
    : [];
  void Promise.allSettled(cleanup).then(async () => {
    child?.kill();
    await performanceTelemetry.close();
  }).finally(() => {
    shutdownComplete = true;
    app.quit();
  });
});
app.on("window-all-closed", () => { if (!browserOnly) app.quit(); });
app.on("will-quit", () => {
  tray?.destroy();
  void lease?.release();
});
app.on("second-instance", (_event, commandLine) => {
  const invitation = membershipInvitationFromArguments(commandLine);
  if (invitation) membershipAccess.acceptInvitation(invitation);
  if (!lease || !browserHandlers.size || closing) return;
  if (invitation && browserOnly) {
    if (!browserNoOpen && !offlineAcceptance) void openBrowserStudio().catch(() => undefined);
    return;
  }
  if (commandLine.includes("--rainfall-browser")) {
    if (!offlineAcceptance) void openBrowserStudio().catch(() => undefined);
    return;
  }
  void createDesktopWindow().then(nativeWindow => {
    nativeWindow.show();
    nativeWindow.focus();
  }).catch(() => undefined);
});
