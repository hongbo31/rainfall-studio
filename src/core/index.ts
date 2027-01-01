import {recordPlanModelEvidence,invalidatePlanModelEvidence} from './plan-center-models';
import { doubaoLyricSchemas } from "../shared/doubao-lyrics";
import {executeInternalPlanAlbums,executePlanAlbumFileAction,isPlanAlbumFileAction} from './plan-albums-integration';
import {prepareMaterialWork,importMaterialAudio,completeMaterialJob,selectPublicationAudioWithVerifiedAssets} from './material-integration';
export {prepareMaterialWork,importMaterialAudio,completeMaterialJob};
export {materialDraft} from './material-integration';
export {offlineAcceptanceEnabled} from '../shared/offline-acceptance';
import {planCoverImage,recoverCoverImages,scanCoverInbox} from './cover-inbox';
import {exportPlanDotRequestsAsync} from './plan-center-dot';
export {MaterialWorkbenchService} from './material-workbench';
import {executeUnifiedPublication,executeUnifiedPublicationFileAction,isUnifiedPublicationFileAction} from "./unified-publication-integration";
import { materialEntries } from "./materials";
export { materialEntries };
export { probe, ffmpeg, ffprobe } from "./assets";
import { Studio } from "./studio";
import { neteaseAlbumSelection, neteaseCoverMinEdge, neteaseTemplateSchema } from "../shared/netease-album";
import { assertPublicationCoverAsset as verifyAlbumCoverAsset } from "./publication-cover";
import { AsyncResource } from "node:async_hooks";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createCoreRequestQueue, coreTickIntervalMs } from "./request-queue";
import { advancePublicationTasksForPlanOutcomes, createPublicationTaskPlanOutcomeWake } from "./publication-task-integration";
import { captureBackupDestination } from "./backup-export";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { downloadArtifact } from "./download-artifact";
import { downloadArchiveErrors, isConfiguredDownloadKind } from "../shared/download-archive";
import { hash } from "./database";
import { sqliteFailureKind } from "./sqlite-diagnostics";
import {stageLiveMusic,liveMusicContext,materializeLiveMusic} from './live-music';
import {liveMusicDownloadDirectoryName,liveMusicDownloadFilename} from '../shared/live-music';
import {generatedAudioSizeError,generatedAudioTransferTimeoutMs} from '../shared/music-download';
import {downloadedAudioFileSchema} from './workflow/yourmusic';
import type {MusicAdapter} from './workflow/yourmusic';
import {ProductionFlowSchemas} from '../shared/production-flow';
import {importProductionAudio} from './production-integration';
import {executeTmeAiPrepare,readTmeAiPrepareContextAsync,registerTmeAiScopedGrantAsync,startTmeAiPrepareAsync,verifyTmeAiPrepareStepAsync} from './tme-ai-prepare-integration';
import {resolveTmeAiPrepareScopeAsync} from './tme-ai-scope';
import {resolveFanqieWorkAsync} from './fanqie-work';
import {createFanqieDownloadScanner,startFanqieDownloadWorker} from './fanqie-download-worker';
import {resolveFanqieArtistCreation} from './fanqie-artist';
import { resolveMusicBrowserCoverProfile, resolvePlatformImage } from './platform-image';
import { archiveFanqieDownloads, archiveImportedCertificate, archiveQishuiStudioExport, findRecordingArchiveArtist, recordFanqieArchiveAudio, resolveDownloadArchiveRoot, resolvePuleDownloadArchive, resolveQishuiStudioCoverScope, saveQishuiStudioCover, saveQishuiStudioStaticCover, setDownloadDirectory } from './download-archive';
import { requireMiguTemplate, resolveMiguPublishScope } from './migu-templates';
import { recordMiguUploadHistory } from './migu-publication-history';
import { listFanqieWorkIdCandidates, saveFanqieWorkId } from './fanqie-work-id-backfill';
import { FanqieWorkIdSaveSchema, type FanqieWorkIdCandidate } from '../shared/fanqie-work-id-backfill';
import { miguErrors, MiguPublishSelectionSchema } from '../shared/migu';
import {resolveQishuiWork} from './qishui-work';
import { listQishuiReleaseFailures, qishuiStudioLinkedProjectIds, readQishuiStudioRun, recordQishuiReleaseFailure, recordQishuiStudioCheckpoint } from "./qishui-studio";
import {recordWorkflowQishuiSubmission, workflowQishuiScope} from './plan-workflow-publication';
import {PlanWorkflowQishuiScopeSchema} from '../shared/plan-workflow-publication';
import {z} from 'zod';
import {publishSimpleAsync} from './simple-publication';
import {savePublicationMetadataAsync} from './unified-publication-integration';
import {SimplePublishingSchemas} from '../shared/platform-config';
import {QishuiReleaseSchema} from '../shared/qishui';
import { accountSupportsTarget, AccountProviderSchema, AccountWorkWindowSchema } from "../shared/platform-accounts";
import { puleScopeSchema, type PuleScope, type SunoCoverScope } from "../shared/pule-browser";
import { artistRecordingSingers, artistSongType, neteaseArtistProfileSchema } from "../shared/local-artist";
import { coverResolutionSchema } from "../shared/cover-handoff";
import { imageChoiceSchema } from "../shared/platform-image";
import {isPlanFanqieFileAction,planFanqieAction,planFanqieFileActionAsync,recoverPlanFanqie} from './plan-fanqie';
import {planFanqieDirectoryAction} from './plan-fanqie-directory';
import {planMiguDirectoryAction} from './plan-migu-directory';
import {planNeteaseDirectoryAction} from './plan-netease-directory';
import {planQishuiStudioAction} from './plan-qishui-studio';
import {planPuleAction} from './plan-pule';
import {executePlanCenterRunDetail} from './plan-center-integration';
import {executePlanMaterialFileAction,isPlanMaterialFileAction} from './plan-center-assets';
import {selectWorkAsset} from './work-asset-selection';
import {importManagedFile,isManagedImportRole} from './managed-asset-import';
import {createMediaAssetLookup} from './media-asset-lookup';
import {cleanupLocalSongAudioInSlices} from './local-audio-retention';
import {isLyricFileMethod} from './lyrics';
import {executeTmeAiSubmission,executeTmeSubmissionFileAction,inspectTmeAiSubmissionWorkAsync,isTmeSubmissionFileAction} from './tme-ai-submission-integration';
import {createAccountIdentityBridge} from './account-identity-channel';
import { MembershipPolicyError, membershipPolicyFailure, type MembershipPolicySnapshot } from "../shared/membership-policy";
import { membershipAccountAction } from "./membership-accounts";
export { Studio };
export { resolveQuickPublish } from '../shared/quick-publish';
export {stageLiveMusic,liveMusicContext,materializeLiveMusic};
export { TmeDraftService, cleanTmeLyrics } from './tme-drafts';
export { listApiProfiles, saveApiProfile } from "./api-profiles";

export function previewLegacy(file: string) {
  if (fs.statSync(file).size > 50 * 1024 * 1024) throw Error("LEGACY_LIMIT");
  const body = fs.readFileSync(file, "utf8"),
    data = JSON.parse(body),
    rows = data.works || data.state?.works;
  if (!Array.isArray(rows) || rows.length > 10000) throw Error("LEGACY_SCHEMA");
  for (const w of rows) {
    if (
      !w ||
      typeof w.title !== "string" ||
      !w.title.trim() ||
      w.title.length > 200
    )
      throw Error("LEGACY_SCHEMA");
    for (const [field, max] of Object.entries({
      story: 20000,
      lyrics: 100000,
      prompt: 100000,
      rights: 4000,
    }))
      if (
        w[field] !== undefined &&
        (typeof w[field] !== "string" || w[field].length > max)
      )
        throw Error("LEGACY_SCHEMA");
    if (
      typeof w.cover === "string" &&
      w.cover.startsWith("data:image/") &&
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(w.cover)
    )
      throw Error("LEGACY_COVER_FORMAT");
  }
  return {
    rows,
    sourceHash: hash(body),
    works: rows.length,
    missingAudio: rows.length,
  };
}
export async function importLegacy(s: Studio, file: string) {
  if (s.mode !== "simulation") throw Error("LEGACY_USE_SIMULATION");
  const preview = previewLegacy(file);
  if (s.all("imports").some((x) => x.sourceHash === preview.sourceHash))
    return { alreadyImported: true };
  const artist = s.all("artists")[0];
  const prepared: { w: Record<string, any>; coverId?: string }[] = [];
  for (const w of preview.rows) {
    let coverId: string | undefined;
    if (
      typeof w.cover === "string" &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(w.cover)
    ) {
      const f = path.join(s.root, "staging", randomUUID() + ".img");
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, Buffer.from(w.cover.split(",")[1], "base64"));
      try {
        coverId = (await s.importFile(f, "cover")).id;
      } finally {
        fs.unlinkSync(f);
      }
    }
    prepared.push({ w, coverId });
  }
  s.repo.transaction(() => {
    for (const { w, coverId } of prepared) {
      const created = s.saveWork({
        title: w.title,
        artistId: artist.id,
        story: w.story || "",
        lyrics: w.lyrics || "",
        prompt: w.prompt || "",
        parameters: {},
        rights: w.rights || "原型导入，权益待确认",
        ai: "unknown",
      });
      if (coverId)
        s.save("works", {
          ...created,
          assets: { cover: coverId },
          assetHistory: [coverId],
        });
    }
    s.save("imports", {
      id: randomUUID(),
      sourceHash: preview.sourceHash,
      works: preview.works,
      missingAudio: preview.missingAudio,
    });
  });
  const receipts = path.join(s.root, "migration-receipts");
  fs.mkdirSync(receipts, { recursive: true });
  fs.copyFileSync(file, path.join(receipts, preview.sourceHash + ".json"));
  return {
    works: preview.works,
    missingAudio: preview.missingAudio,
    notice: "旧音频blob无法迁移，请重新导入；旧发布状态未导为真实任务。",
  };
}
const port = (process as any).parentPort;
if (!startFanqieDownloadWorker() && port) {
  port.postMessage({kind:'core-module-loaded'});
  const membershipGated = process.argv.includes("--rainfall-membership-gated");
  let membershipAccessUntil = 0;
  let membershipPolicy: MembershipPolicySnapshot | null = null;
  const networkPending=new Map<string,{resolve:(value:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
  const receivedMusicErrors=new Set<string>([generatedAudioSizeError,'PULE_DOWNLOAD_TIMEOUT','PULE_WAV_TRANSFER_FAILED','DOWNLOAD_URL_REJECTED','DOWNLOAD_REJECTED']);
  const network = (action: 'submit'|'query'|'download', operationId: string, audio?: {url:string;downloadId:string}) => new Promise<any>((resolve, reject) => {
    const id = randomUUID();
    const responseTime = 120_000 + (action === 'download' ? generatedAudioTransferTimeoutMs : 0);
    const timer = setTimeout(() => {
      networkPending.delete(id);
      reject(Error('PROVIDER_RESPONSE_TIMEOUT'));
    }, responseTime);
    networkPending.set(id, { resolve, reject, timer });
    port.postMessage({ kind: 'music-provider', id, action, operationId, ...audio });
  });
  const audioOwners=new Map<string,string>();
  const liveAdapter:MusicAdapter={
    source:'external',
    capabilities:{provider:'yourmusic',version:'openapi-1.0.0',maximumOutputs:2,lookupByClientKey:false,automaticPaid:false},
    submit:input=>network('submit',input.operationId),
    query:async ids=>{
      const op=studio.repo.musicOperationsBySongIds(ids)[0];
      if(!op)throw Error('LIVE_OPERATION_REQUIRED');
      const result=await network('query',op.id);
      for(const song of result.songs??[])if(song.audio_url)audioOwners.set(song.audio_url,op.id);
      return result;
    },
    download:async()=>{throw Error('LIVE_AUDIO_DESTINATION_REQUIRED');},
    downloadToFile:async(url,destination,options)=>{
      const operationId=audioOwners.get(url);
      if(!operationId)throw Error('UNVERIFIED_AUDIO_URL');
      const downloadId=path.basename(path.dirname(destination)).slice(-36);
      if(destination!==path.join(studio.root,'staging',liveMusicDownloadDirectoryName(downloadId),liveMusicDownloadFilename))
        throw Error('LIVE_AUDIO_DESTINATION_REQUIRED');
      options?.signal?.throwIfAborted();
      const receipt=await network('download',operationId,{url,downloadId});
      options?.signal?.throwIfAborted();
      return downloadedAudioFileSchema.parse(receipt);
    },
  };
  const coreEventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
  coreEventLoopDelay.enable();
  let coreHealthSamples = 0;
  let databaseSizeSamplePending = false;
  const coreHealthTimer = setInterval(() => {
    const maxDelayMs = coreEventLoopDelay.max / 1_000_000;
    port.postMessage({kind:'core-performance',event:{
      kind:'core-health',name:'event-loop-delay-max',
      durationMs:Number.isFinite(maxDelayMs)?maxDelayMs:0,count:coreEventLoopDelay.count,
    }});
    coreEventLoopDelay.reset();
    if (++coreHealthSamples % 3 !== 0) return;
    const memory = process.memoryUsage();
    port.postMessage({kind:'core-performance',event:{kind:'core-health',name:'memory-rss',bytes:memory.rss}});
    port.postMessage({kind:'core-performance',event:{kind:'core-health',name:'memory-heap-used',bytes:memory.heapUsed}});
    if (databaseSizeSamplePending) return;
    databaseSizeSamplePending = true;
    const databaseFile = studio.repo.filename;
    void Promise.all([
      fs.promises.stat(databaseFile).then(file => port.postMessage({kind:'core-performance',event:{kind:'core-health',name:'database-file-bytes',bytes:file.size}})),
      fs.promises.stat(`${databaseFile}-wal`).then(file => port.postMessage({kind:'core-performance',event:{kind:'core-health',name:'database-wal-bytes',bytes:file.size}})).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          port.postMessage({kind:'core-performance',event:{kind:'core-health',name:'database-wal-bytes',bytes:0}});
      }),
    ]).catch(() => undefined).finally(() => { databaseSizeSamplePending = false; });
  },10_000);
  coreHealthTimer.unref();
  process.once('exit',()=>{clearInterval(coreHealthTimer);coreEventLoopDelay.disable();});
  const identityBridge=createAccountIdentityBridge(port,{invalidated:()=>studio.accountIdentityService().invalidateSessions()});
  let pendingWorkspaceRestore: Promise<void> | undefined;
  let updatePreparedUntil = 0;
  let inFlightRequests = 0;
  const updatePrepared = () => performance.now() < updatePreparedUntil;
  let workspaceRestoreEpoch = 0;
  const queue = createCoreRequestQueue(timing => {
    studio.recordCorePerformance(timing);
  });
  const notifyPlanOutcomePending = createPublicationTaskPlanOutcomeWake(
    advance => queue.enqueue(advance, "publicationTasks.planOutcome"),
    repo => {
      if (!pendingWorkspaceRestore && !updatePrepared()) advancePublicationTasksForPlanOutcomes(studio, repo);
    },
    () => studio.recordCorePerformance({kind:"tick-error", label:"PUBLICATION_TASK_OUTCOME_WAKE_FAILED", durationMs:0}),
  );
  const studio: Studio = new Studio(
    process.argv[2],
    process.argv[3] === "simulation" ? "simulation" : "production",
    {musicAdapter:liveAdapter,accountIdentityAdapter:identityBridge.adapter,
      ...(membershipGated ? { membershipPolicy: () => membershipAccessUntil > performance.now() ? membershipPolicy : null } : {}),
      onLyricWorkReady:()=>port.postMessage({kind:'lyric-work-ready'}),
      onDoubaoWorkChanged:()=>port.postMessage({kind:'doubao-work-changed'}),
      onTianyinWorkChanged:()=>port.postMessage({kind:'tianyin-work-changed'}),
      onPlanOutcomePending:notifyPlanOutcomePending,
      inboxCheckpoint:step=>queue.enqueue(step, 'inbox.checkpoint'),
      onCorePerformance:event=>port.postMessage({kind:'core-performance',event})},
  );
  const runtimeSetupStartedAt = performance.now();
  const publicationArchiveQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const tmeRegistrationQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const publicationMetadataQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const planRunDetailQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const mediaQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const mediaLookup = createMediaAssetLookup(studio);
  const managedImportQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const managedImportAbort = new AbortController();
  const pendingManagedImports = new Set<Promise<void>>();
  const configuredExportQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const backupExportQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const restoreQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const restoreAbort = new AbortController();
  let configuredExportAbort = new AbortController();
  const pendingConfiguredExports = new Set<Promise<void>>();
  const backupDatabaseTransfers = new Set<ReturnType<Studio["db"]["backup"]>>();
  let localAudioSweepRunning = false;
  const publicationCheckpoint = <T>(step: () => T) => queue.enqueue(step, 'publication.preparationCheckpoint');
  const fanqieVerificationQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const unifiedVerificationQueue = createCoreRequestQueue(timing => studio.recordCorePerformance(timing));
  const fanqieCheckpoint = <T>(step: () => T) => queue.enqueue(step, 'fanqie.fileVerificationCheckpoint');
  let pendingInboxScan: Promise<void> | undefined;
  const startInboxScan = () => {
    if (pendingInboxScan || studio.closing || restoreAbort.signal.aborted || pendingWorkspaceRestore ||
        !studio.repo.maybe('settings', 'inbox-channel')?.enabled) return;
    const startedAt = performance.now();
    pendingInboxScan = studio.scanInbox().catch(() => {
      if (!studio.closing && !restoreAbort.signal.aborted && !pendingWorkspaceRestore)
        studio.recordCorePerformance({kind:'tick-error',label:'INBOX_SCAN_FAILED',durationMs:0});
    }).finally(() => {
      studio.recordCorePerformancePhase('inbox.scan.background', startedAt);
      pendingInboxScan = undefined;
    });
  };
  let pendingCoverInboxScan: Promise<void> | undefined;
  const startCoverInboxScan = () => {
    if (pendingCoverInboxScan || studio.closing || restoreAbort.signal.aborted || pendingWorkspaceRestore) return;
    const repo = studio.repo;
    const restoreEpoch = workspaceRestoreEpoch;
    const isCurrent = () => !studio.closing && !restoreAbort.signal.aborted && studio.repo === repo && workspaceRestoreEpoch === restoreEpoch;
    const checkpoint = <T>(step: () => T) => queue.enqueue(() => {
      if (!isCurrent()) throw Error('WORKSPACE_CHANGED');
      return step();
    }, 'coverInbox.checkpoint');
    const startedAt = performance.now();
    pendingCoverInboxScan = scanCoverInbox(studio, checkpoint, isCurrent).catch(() => {
      if (isCurrent()) studio.recordCorePerformance({kind:'tick-error',label:'COVER_INBOX_SCAN_FAILED',durationMs:0});
    }).finally(() => {
      studio.recordCorePerformancePhase('coverInbox.scan.background', startedAt);
      pendingCoverInboxScan = undefined;
    });
  };
  const fanqiePlanPrefix='internal.planFanqie.';
  const unifiedPublishPrefix='internal.unifiedPublish.';
  const tmeSubmissionPrefix='internal.tmeAiSubmission.';
  const fanqieScanner = createFanqieDownloadScanner(__filename);
  const workIdScans = new Map<string, { accountId: string; candidates: FanqieWorkIdCandidate[]; expiresAt: number }>();
  const concurrentReadMethods = new Set(['snapshot.revision', 'planCenter.dashboard', 'planCenter.listPreferences', 'planCenter.history', 'publicationTasks.list', 'publicationTasks.page', 'publicationTasks.plans', 'publicationTasks.progress']);
  concurrentReadMethods.add('series.page');
  concurrentReadMethods.add('planCenter.historyPage');
  concurrentReadMethods.add('promptLibrary.blueprints.read');
  concurrentReadMethods.add('planCenter.legacyHistory');
  concurrentReadMethods.add('publicationTasks.plansPage');
  concurrentReadMethods.add('publicationTasks.plansByIds');
  concurrentReadMethods.add('publicationTasks.historyPage');
  concurrentReadMethods.add('publicationTasks.timelinePage');
  concurrentReadMethods.add('publish.history.export');
  let concurrentReadLaneRepo: typeof studio.repo | undefined;
  startInboxScan();
  if (studio.mode === "production") studio.doubaoLyricsService();
  recoverPlanFanqie(studio);
  recoverCoverImages(studio);
  const execute = async (method: string, input: any, configuredExportSignal?: AbortSignal,
    backupTarget?: ReturnType<typeof captureBackupDestination>) => {
    if (method === 'internal.update.resume') {
      updatePreparedUntil = 0;
      return true;
    }
    if (method === 'internal.update.prepare') {
      if (studio.closing || inFlightRequests > 1 || networkPending.size ||
          pendingWorkspaceRestore || pendingManagedImports.size || pendingConfiguredExports.size ||
          pendingInboxScan || pendingCoverInboxScan || backupDatabaseTransfers.size) return false;
      const repo = studio.repo;
      if (repo.activePlanCenterRuns().some(row => row.value.state !== 'blocked') ||
          repo.activePublicationTaskRuns().some(row => row.value.state !== 'action_required') ||
          repo.lyricWritingJobsByState('dispatching').length || repo.lyricWritingJobsByState('ready').length ||
          repo.unitsNeedingRecovery().length ||
          repo.productionFlowRunnableRuns().some(row => row.value.state === 'waiting') ||
          repo.operationsByKindStates('music', ['dispatching', 'accepted', 'polling']).length ||
          ['production_flow', 'live_text', 'tme_ai_prepare', 'tme_ai_submission']
            .some(kind => repo.operationsByKind(kind, 'dispatching').length)) return false;
      // Main commits to shutdown immediately or releases the reservation. Its absence cannot pause Core indefinitely.
      updatePreparedUntil = performance.now() + 30_000;
      return true;
    }
    if (updatePrepared() && method !== 'internal.close') throw Error('WORKSPACE_CHANGED');
    if (method === 'planCenter.exportDotRequests') {
      z.strictObject({}).parse(input);
      const repo = studio.repo;
      const epoch = workspaceRestoreEpoch;
      const isCurrent = () => !studio.closing && studio.repo === repo && workspaceRestoreEpoch === epoch &&
        !restoreAbort.signal.aborted;
      const checkpoint = <T>(step: () => T) => queue.enqueue(() => {
        if (!isCurrent()) throw Error('WORKSPACE_CHANGED');
        return step();
      }, 'planCenter.exportDotRequests.checkpoint');
      return exportPlanDotRequestsAsync(studio, checkpoint, isCurrent);
    }
    if (method === 'planCenter.runDetail') return executePlanCenterRunDetail(studio, input,
      step => queue.enqueue(AsyncResource.bind(step), 'planCenter.runDetail.checkpoint'));
    if (isPlanMaterialFileAction(method)) return executePlanMaterialFileAction(studio, method, input,
      step => queue.enqueue(AsyncResource.bind(step), `${method}.checkpoint`));
    if (method === 'work.selectAudioVersion') return selectPublicationAudioWithVerifiedAssets(studio, input,
      step => queue.enqueue(AsyncResource.bind(step), `${method}.checkpoint`));
    if (method === 'work.selectAsset') return selectWorkAsset(studio, input,
      step => queue.enqueue(AsyncResource.bind(step), `${method}.checkpoint`));
    if (isLyricFileMethod(method)) return studio.lyricService().fileAction(method, input,
      step => queue.enqueue(AsyncResource.bind(step), `${method}.checkpoint`));
    if(method.startsWith('internal.planFanqieDirectory.'))return planFanqieDirectoryAction(studio,method.slice('internal.planFanqieDirectory.'.length),input);
    if(method.startsWith('internal.planMiguDirectory.'))return planMiguDirectoryAction(studio,method.slice('internal.planMiguDirectory.'.length),input);
    if(method.startsWith('internal.planNeteaseDirectory.'))return planNeteaseDirectoryAction(studio,method.slice('internal.planNeteaseDirectory.'.length),input);
    if(method.startsWith(fanqiePlanPrefix)){
      const action=method.slice(fanqiePlanPrefix.length);
      return isPlanFanqieFileAction(action)?planFanqieFileActionAsync(studio,action,input,fanqieCheckpoint):
        planFanqieAction(studio,action,input,true);
    }
    if(method.startsWith('internal.planPule.'))return planPuleAction(studio,method.slice('internal.planPule.'.length),input);
    if(method.startsWith('internal.planCoverImage.'))return planCoverImage(studio,method.slice('internal.planCoverImage.'.length),input);
    if(method.startsWith('internal.materials.')){
      const action=method.slice('internal.materials.'.length),service=studio.materialWorkbench();
      if(action==='prepareWork')return prepareMaterialWork(studio,input);
      if(action==='importAudio')return importMaterialAudio(studio,input);
      if(action==='completeJob')return completeMaterialJob(studio,input);
      if(action==='configure')return service.configure(input);
      if(action==='coverPath')return service.coverPath(input);
        if(action==='previewCoverPath')return service.previewCoverPath(input);
        if(action==='previewRebind')return service.previewScan(input);
      if(['claimNext','getJobContext','recordSubmitted','recordProgress','recordFailure'].includes(action))return (service as any)[action](input);
      return studio.call('materials.'+action,input);
    }
    if(method.startsWith('internal.accountIdentity.')){if(studio.mode!=='production')throw Error('PRODUCTION_REQUIRED');return studio.accountIdentityService().execute(method.slice('internal.accountIdentity.'.length),input);}
    if(method.startsWith('internal.providerText.')){
      if(studio.mode!=='production')throw Error('PRODUCTION_REQUIRED');
      const action=method.slice('internal.providerText.'.length),service=studio.providerTextService();
      const denied=(job:{runId:string})=>studio.planCenterService().policyFailureForOwner({runId:job.runId});
      if(action==='list')return studio.membershipPolicy()===undefined?service.list():service.list().filter(job=>job.state!=='ready'||!denied(job));
      if(action==='context'){
        const context=service.context(input.id),failure=denied(context.job);
        return failure?{...context,dispatchAllowed:false,dispatchReason:failure.code}:context;
      }
      if(action==='claim'){
        const failure=denied(service.context(input.id).job);
        if(failure)throw new MembershipPolicyError(failure);
        return service.claim(input);
      }
      if(action==='record')return service.record(input);
      if(action==='note')return service.note(input);
      if(action==='stop')return service.stop(input.ownerKey);
      throw Error('METHOD_NOT_ALLOWED');
    }
    if (method.startsWith("doubaoLyrics.") || method.startsWith("internal.doubaoLyrics.")) {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const doubaoLyrics = studio.doubaoLyricsService();
      const platform = ["doubao_web"];
      const allowed=(id:string)=>{
        const context=doubaoLyrics.dispatchContext(id);
        return !!context && !(context.owner ? studio.planCenterService().policyFailureForOwner(context.owner)
          : membershipPolicyFailure(studio.membershipPolicy(),"lyric-writing",platform));
      };
      switch (method) {
        case "doubaoLyrics.start":
        case "doubaoLyrics.startReviewed": {
          const denied=membershipPolicyFailure(studio.membershipPolicy(),"lyric-writing",platform);
          if(denied)throw new MembershipPolicyError(denied);
          return method==="doubaoLyrics.start"?doubaoLyrics.start(input):doubaoLyrics.startReviewed(input);
        }
        case "doubaoLyrics.status": return doubaoLyrics.status(doubaoLyricSchemas["doubaoLyrics.status"].parse(input));
        case "doubaoLyrics.stop": return doubaoLyrics.stop(doubaoLyricSchemas["doubaoLyrics.stop"].parse(input));
        case "internal.doubaoLyrics.ready": return doubaoLyrics.ready();
        case "internal.doubaoLyrics.canDispatch": return allowed(input.requestId);
        case "internal.doubaoLyrics.next": return allowed(input.requestId)?doubaoLyrics.next(input.requestId):null;
        case "internal.doubaoLyrics.answer": return doubaoLyrics.answer(input.requestId, input.reply, input.turnId);
        case "internal.doubaoLyrics.fail": return doubaoLyrics.fail(input.requestId, input.reason, input.turnId);
        default: throw Error("METHOD_NOT_ALLOWED");
      }
    }
    if (method.startsWith("tianyinLyrics.") || method.startsWith("internal.tianyinLyrics.")) {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const tianyinLyrics = studio.tianyinLyricsService();
      const allowed=(id:string)=>{
        const context=tianyinLyrics.dispatchContext(id);
        return !!context && !(context.owner ? studio.planCenterService().policyFailureForOwner(context.owner)
          : membershipPolicyFailure(studio.membershipPolicy(),"lyric-writing",["netease_tianyin"]));
      };
      switch (method) {
        case "tianyinLyrics.status": return tianyinLyrics.status({ requestId: typeof input?.requestId === "string" ? input.requestId : undefined });
        case "tianyinLyrics.stop": return tianyinLyrics.stop(String(input?.requestId ?? ""));
        case "internal.tianyinLyrics.ready": return tianyinLyrics.ready();
        case "internal.tianyinLyrics.canDispatch": return allowed(String(input?.requestId ?? ""));
        case "internal.tianyinLyrics.next": return allowed(String(input?.requestId ?? ""))?tianyinLyrics.next(String(input?.requestId ?? "")):null;
        case "internal.tianyinLyrics.answer": return tianyinLyrics.answer(String(input?.requestId ?? ""), String(input?.lyrics ?? ""), String(input?.turnId ?? ""), String(input?.title ?? ""));
        case "internal.tianyinLyrics.fail": return tianyinLyrics.fail(String(input?.requestId ?? ""), String(input?.reason ?? "TIANYIN_BROWSER_ACTION_FAILED"),
          typeof input?.turnId === "string" ? input.turnId : undefined);
        default: throw Error("METHOD_NOT_ALLOWED");
      }
    }
    if (method.startsWith("internal.lyricWriting.")) {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const service = studio.lyricWritingService();
      const denied=(id:string)=>{
        if(studio.membershipPolicy()===undefined)return;
        const attemptId=studio.repo.maybe("lyricJobs",id)?.planAttemptId;
        return typeof attemptId==="string"?studio.planCenterService().policyFailureForOwner({attemptId}):undefined;
      };
      switch (method.slice("internal.lyricWriting.".length)) {
        case "list": return studio.membershipPolicy()===undefined?service.ready():service.ready().filter(job=>!denied(job.id));
        case "claim": {
          const failure=denied(input.id);
          if(failure)throw new MembershipPolicyError(failure);
          return { request: service.claim(input.id) };
        }
        case "context": {
          const context=service.context(input.id),failure=denied(input.id);
          return failure?{...context,dispatchAllowed:false,dispatchReason:failure.code}:context;
        }
        case "record": return service.record(input);
        case "note": return service.note(input.id, input.reason);
        default: throw Error("METHOD_NOT_ALLOWED");
      }
    }
    if(method==='internal.directoryTasks.configureDirectory')return studio.directoryTasks().configureDirectory(input);
    if(method==='internal.downloadArchive.configureDirectory')return setDownloadDirectory(studio.repo,input);
    if(method==='internal.downloadArchive.recordFanqieAudio')return recordFanqieArchiveAudio(studio,input);
    if(method==='internal.downloadArchive.fanqie')return archiveFanqieDownloads(studio,input,publicationCheckpoint);
    if(method==='publish.simple')return publishSimpleAsync(studio,SimplePublishingSchemas['publish.simple'].parse(input),publicationCheckpoint);
    if(method==='publish.metadata.save')return savePublicationMetadataAsync(studio,SimplePublishingSchemas['publish.metadata.save'].parse(input),publicationCheckpoint);
    if(isPlanAlbumFileAction(method))return executePlanAlbumFileAction(studio,method,input,publicationCheckpoint);
    if(method.startsWith('internal.planAlbums.'))return executeInternalPlanAlbums(studio,method.slice('internal.planAlbums.'.length),input);
    if(method==='internal.planCenter.recordModelEvidence')return recordPlanModelEvidence(studio.repo,input,studio.now().toISOString());
    if(method==='internal.planCenter.stepLog')return studio.planCenterService().appendStepLog(input);
    if(method==='internal.planCenter.stepLogs')return studio.planCenterService().appendStepLogs(input);
    if(method==='internal.planCenter.invalidateModelEvidence')return invalidatePlanModelEvidence(studio.repo,input);
    if(method==='internal.inboxBridge.configure')return studio.inboxController().configureBridge(input);
    if(method.startsWith(unifiedPublishPrefix)){
      const action=method.slice(unifiedPublishPrefix.length);
      return isUnifiedPublicationFileAction(action)?executeUnifiedPublicationFileAction(studio,action,input,publicationCheckpoint):
        executeUnifiedPublication(studio,action,input);
    }
    if(method==='internal.tmeAiSubmission.inspectWork')return inspectTmeAiSubmissionWorkAsync(studio,input,publicationCheckpoint);
    if(method.startsWith(tmeSubmissionPrefix)){
      const action=method.slice(tmeSubmissionPrefix.length);
      return isTmeSubmissionFileAction(action,input)?executeTmeSubmissionFileAction(studio,action,input,publicationCheckpoint):
        executeTmeAiSubmission(studio,action,input);
    }
    if(method==='internal.tmeAiPrepare.resolveScope')return resolveTmeAiPrepareScopeAsync(studio,input,publicationCheckpoint);
    if(method==='internal.tmeAiPrepare.context')return readTmeAiPrepareContextAsync(studio,input,publicationCheckpoint);
    if(method==='internal.tmeAiPrepare.registerScopedGrant')return registerTmeAiScopedGrantAsync(studio,input,publicationCheckpoint);
    if(method==='internal.tmeAiPrepare.start')return startTmeAiPrepareAsync(studio,input,publicationCheckpoint);
    if(method==='internal.tmeAiPrepare.claim'||method==='internal.tmeAiPrepare.record')
      return verifyTmeAiPrepareStepAsync(studio,method==='internal.tmeAiPrepare.claim'?'claim':'record',input,publicationCheckpoint);
    if(method.startsWith('internal.tmeAiPrepare.'))return executeTmeAiPrepare(studio,method.slice('internal.tmeAiPrepare.'.length),input);
    if(method.startsWith('internal.productionFlow.')){
      if(studio.mode!=='production')throw Error('PRODUCTION_REQUIRED');
      const action=method.slice('internal.productionFlow.'.length);
      if(action==='importAudio')return importProductionAudio(studio,input);
      const schema=(ProductionFlowSchemas as Record<string,any>)['productionFlow.'+action];
      if(!schema)throw Error('METHOD_NOT_ALLOWED');
      const value=schema.parse(input),flow=studio.productionFlowService();
      if(action==='context')return flow.context(value.id);
      if(action==='list')return flow.list();
      return (flow as any)[action](value);
    }
    if(method.startsWith('internal.liveText.')){
      if(studio.mode!=='production')throw Error('PRODUCTION_REQUIRED');
      const text=studio.liveTextService();
      if(method==='internal.liveText.prepare')return text.prepare(input);
      if(method==='internal.liveText.claim')return text.claim(input);
      if(method==='internal.liveText.record')return text.record(input);
      if(method==='internal.liveText.context'){const context=text.context(input.id);return {...context,draft:context.job.draftId?studio.get('drafts',context.job.draftId):null};}
      if(method==='internal.liveText.list')return text.list();
      throw Error('METHOD_NOT_ALLOWED');
    }
    if(method==='internal.liveMusic.stage')return stageLiveMusic(studio,input);
    if(method==='internal.liveMusic.context')return liveMusicContext(studio,input.id);
    if(method==='internal.liveMusic.status'){const c=liveMusicContext(studio);if(c&&['accepted','polling','download_failed'].includes(c.operation.state))studio.musicService();return c;}
    if(method==='internal.liveMusic.start'){const c=liveMusicContext(studio);if(!c||c.grant.requestId!==input.requestId)throw Error('LIVE_SCOPE_MISMATCH');void studio.musicService().submit(c.operation.id).then(()=>studio.musicService().reconcile(c.operation.id)).catch(()=>undefined);return c.operation;}
    if(method==='internal.liveMusic.materialize')return materializeLiveMusic(studio);
    if(method==='internal.liveMusic.retryDownloads'){const c=liveMusicContext(studio);if(!c)throw Error('LIVE_ATTEMPT_REQUIRED');return studio.musicService().retryDownloads(c.operation.id)}
    if(method==='internal.liveMusic.recover'){const c=liveMusicContext(studio,input.id);if(!c)throw Error('LIVE_ATTEMPT_REQUIRED');return studio.musicService().recoverAccepted(c.operation.id,input.result)}
    if (method === "internal.pauseAutomation") {
      for(const source of studio.directoryTasks().status().sources)studio.directoryTasks().stop({id:source.id,expectedRevision:source.revision});
      const center=studio.planCenterService();
      for(const p of center.list().plans.filter(p=>p.enabled))center.toggle({id:p.id,expectedRevision:p.revision,enabled:false});
      for(const r of center.list().runs.filter(r=>!['completed','stopped'].includes(r.state)))center.stop({runId:r.id});
      for(const p of studio.all('plans').filter(p=>p.enabled))studio.save('plans',{...p,enabled:false});
      if(studio.mode==='production')studio.productionFlowService().pauseAll();
      for (const p of studio.all("dailyPlans"))
        studio.save("dailyPlans", { ...p, state: "paused", enabled: false });
      return { paused: true };
    }
    if (method === "internal.previewLegacy") {
      if (studio.mode !== "simulation") throw Error("LEGACY_USE_SIMULATION");
      const p = previewLegacy(input.source);
      return {
        works: p.works,
        missingAudio: p.missingAudio,
        sourceHash: p.sourceHash,
      };
    }
    if (method === "internal.localAudio.retention") {
      if (localAudioSweepRunning) return { alreadyRunning: true };
      const repo = studio.repo, restoreEpoch = workspaceRestoreEpoch;
      const canContinue = () => studio.repo === repo && workspaceRestoreEpoch === restoreEpoch &&
        !studio.closing && !restoreAbort.signal.aborted && !pendingWorkspaceRestore && !updatePrepared() &&
        !pendingManagedImports.size && !pendingConfiguredExports.size;
      const checkpoint = <T>(step: () => T) => queue.enqueue(step, "localAudio.retentionCheckpoint");
      localAudioSweepRunning = true;
      try { return await cleanupLocalSongAudioInSlices(studio, checkpoint, canContinue); }
      finally { localAudioSweepRunning = false; }
    }
    if (method === "internal.close") {
      fanqieScanner.close();
      studio.close();
      return true;
    }
    if (method === 'internal.fanqie.work') return resolveFanqieWorkAsync(studio,input,fanqieCheckpoint);
    if (method === 'internal.fanqie.downloads') return fanqieScanner.scan(studio,input);
    if (method === "internal.netease.albumScope") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const { accountId, artistId } = neteaseAlbumSelection.parse(input);
      const owner = studio.repo.maybe("accounts", accountId);
      const artist = studio.repo.maybe("accountLocalArtists", artistId);
      if (owner?.provider !== "netease" || owner.deleted || !artist || artist.accountId !== accountId)
        throw Error("NETEASE_ALBUM_TEMPLATE_REQUIRED");
      const parsed = neteaseTemplateSchema.safeParse(artist.defaults?.neteaseAlbum);
      if (!parsed.success) throw Error("NETEASE_ALBUM_TEMPLATE_REQUIRED");
      const { lyricist, composer, arranger, singer } = neteaseArtistProfileSchema
        .pick({ lyricist:true, composer:true, arranger:true, singer:true }).strip().parse(artist.profile ?? {});
      const { coverAssetId, coverResolution, coverStyle } = artist.defaults;
      if (coverResolution !== undefined && coverResolution < neteaseCoverMinEdge) throw Error("NETEASE_ALBUM_COVER_RESOLUTION");
      if (coverAssetId) verifyAlbumCoverAsset(studio.repo, coverAssetId, coverResolution);
      return {
        template: parsed.data, coverStyle, coverResolution, revision: artist.revision, coverAssetId,
        credits: { lyricist, composer, arranger, singer, secondSinger: artist.secondSinger?.name },
        coverPath: coverAssetId ? studio.locate(coverAssetId).file : undefined,
      };
    }
    if (method === 'internal.fanqie.coverProfile' || method === 'internal.netease.coverProfile') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      return resolveMusicBrowserCoverProfile(studio.repo);
    }
    if (method === 'internal.fanqie.artistScope') return resolveFanqieArtistCreation(studio,input);
    if (method === 'internal.fanqie.workIds.list' || method === 'internal.fanqie.workIds.save') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      if (method.endsWith('.save')) return saveFanqieWorkId(studio, FanqieWorkIdSaveSchema.parse(input));
      const { accountId, runId, offset } = z.strictObject({ accountId: z.uuid(), runId: z.uuid(), offset: z.number().int().nonnegative() }).parse(input);
      const now = Date.now();
      for (const [id, scan] of workIdScans) if (scan.expiresAt <= now) workIdScans.delete(id);
      if (offset === 0) {
        const candidates = await listFanqieWorkIdCandidates(studio, accountId);
        workIdScans.set(runId, { accountId, candidates, expiresAt: Date.now() + 60_000 });
      }
      const scan = workIdScans.get(runId);
      if (!scan || scan.accountId !== accountId) throw Error('FANQIE_WORK_ID_SCAN_EXPIRED');
      const items = scan.candidates.slice(offset, offset + 50);
      const next = offset + items.length;
      if (next >= scan.candidates.length) workIdScans.delete(runId);
      return { items, next: next < scan.candidates.length ? next : null };
    }
    if (method === 'internal.migu.publishScope') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      const { configuredDirectory, ...selection } = MiguPublishSelectionSchema.extend({ configuredDirectory: z.boolean() }).parse(input);
      return resolveMiguPublishScope(studio.repo, selection, configuredDirectory);
    }
    if (method === 'internal.migu.recordUploadHistory') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      recordMiguUploadHistory(studio.repo, input);
      return true;
    }
    if (method === 'internal.platformImage.scope') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      return resolvePlatformImage(studio.repo,input);
    }
    if (method === "internal.qishui.studio.coverScope") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      return resolveQishuiStudioCoverScope(studio.repo, input);
    }
    if (method === "internal.qishui.studio.saveCover") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      return saveQishuiStudioCover(studio.repo, input);
    }
    if (method === "internal.qishui.studio.saveStaticCover") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      return saveQishuiStudioStaticCover(studio, input);
    }
    if (method === "internal.qishui.studio.archiveExport") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      return archiveQishuiStudioExport(studio.repo, input, studio.root);
    }
    if (method === 'internal.qishui.work') return resolveQishuiWork(studio,input);
    if (method === "internal.qishui.studio.releaseFailures" || method === "internal.qishui.studio.releaseFailure") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      return method.endsWith(".releaseFailures") ? listQishuiReleaseFailures(studio.repo, input)
        : recordQishuiReleaseFailure(studio.repo, input);
    }
    if (method === "internal.qishui.studio.readRun" || method === "internal.qishui.studio.checkpoint" ||
        method === "internal.qishui.studio.linkedProjectIds") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      if (method.endsWith(".checkpoint")) return recordQishuiStudioCheckpoint(studio.repo, input);
      const { accountId, requestId } = z.strictObject({ accountId: z.uuid(), requestId: z.uuid().optional() }).parse(input);
      if (method.endsWith(".linkedProjectIds")) return qishuiStudioLinkedProjectIds(studio.repo, accountId);
      return readQishuiStudioRun(studio.repo, accountId, requestId);
    }
    if (method.startsWith('internal.planWorkflow.qishuiStudio'))
      return planQishuiStudioAction(studio,method.slice('internal.planWorkflow.'.length),input);
    if (method === 'internal.planWorkflow.qishuiScope') {
      const {readOnly,...scope}=PlanWorkflowQishuiScopeSchema.extend({readOnly:z.boolean()}).parse(input);
      return workflowQishuiScope(studio,scope,readOnly);
    }
    if (method === 'internal.planWorkflow.qishuiSubmitted') return recordWorkflowQishuiSubmission(studio,input);
    if (method === 'internal.qishui.prepare') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      const {accountId,workIds}=QishuiReleaseSchema.parse(input);
      return publishSimpleAsync(studio,{workIds,targets:['qishui'],accountOverrides:{qishui:accountId}},publicationCheckpoint,false);
    }
    if (method === "internal.sunoCnBrowser.coverScope") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const folderName = z.string().min(1).max(200);
      const { folders, coverImage } = z.strictObject({
        folders: z.strictObject({ A: folderName, B: folderName }).optional(), coverImage: imageChoiceSchema.optional(),
      }).parse(input);
      const artist = folders && findRecordingArchiveArtist(studio.repo, folders);
      const resolution = coverResolutionSchema.safeParse(artist?.defaults?.coverResolution);
      return {
        archiveRoot: resolveDownloadArchiveRoot(studio.repo),
        coverProfile: resolveMusicBrowserCoverProfile(studio.repo, coverImage),
        coverResolution: resolution.success ? resolution.data : undefined,
        singers: artist && artistRecordingSingers({ accountLocalArtist: true, profile: artist.profile, secondSinger: artist.secondSinger }),
        coverStyle: artist?.defaults?.coverStyle, mood: artist?.defaults?.mood, genre: artist?.defaults?.genre,
      } satisfies SunoCoverScope;
    }
    if (method === "internal.puleBrowser.scope" || method === "internal.sunoCnBrowser.scope") {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const suno = method === "internal.sunoCnBrowser.scope";
      const { accountId, artistId, publication, coverImage } = puleScopeSchema.parse(input);
      const account = studio.repo.maybe("accounts", accountId);
      if (account?.provider !== (suno ? "suno_cn" : "yourmusic")) throw Error(suno ? "SUNO_CN_ACCOUNT_REQUIRED" : "PULE_ACCOUNT_REQUIRED");
      const publishingAccount = publication && studio.repo.maybe("accounts", publication.accountId);
      if (publication && (!publishingAccount || !accountSupportsTarget(publishingAccount.provider, publication.platform)))
        throw Error("PULE_PUBLICATION_ACCOUNT_REQUIRED");
      const miguTemplate = publication?.platform === "migu"
        ? requireMiguTemplate(studio.repo, publication.accountId, publication.templateId) : undefined;
      const artist = studio.repo.maybe("accountLocalArtists", artistId);
      if (!artist || (publishingAccount && !miguTemplate && artist.accountId !== publishingAccount.id)) throw Error("PULE_ARTIST_REQUIRED");
      const singers = artistRecordingSingers({
        accountLocalArtist: true, profile: artist.profile, secondSinger: artist.secondSinger,
      }) ?? { A: artist.name, B: artist.secondSinger?.name ?? artist.name };
      const resolution = coverResolutionSchema.safeParse(miguTemplate?.coverResolution ?? artist.defaults?.coverResolution);
      const songType = miguTemplate ? miguTemplate.instrumental ? "instrumental" : "vocal" : artistSongType(artist.defaults);
      return {
        accountName: account.name,
        gender: artist.profile?.gender ?? (suno && ["female", "male"].includes(artist.defaults?.voice) ? artist.defaults.voice : undefined),
        timbre: artist.profile?.voicePersona?.trim(),
        ...(suno || miguTemplate ? { songType } : {}),
        ...(suno ? { timbreWeight: artist.profile?.timbreWeight,
          styleWeight: artist.profile?.styleWeight } : {}),
        ...resolvePuleDownloadArchive(studio.repo, account, artist, publishingAccount, miguTemplate),
        singers,
        coverProfile: resolveMusicBrowserCoverProfile(studio.repo, coverImage),
        coverResolution: resolution.success ? resolution.data : undefined,
        coverStyle: artist.defaults?.coverStyle,
        mood: artist.defaults?.mood,
      } satisfies PuleScope;
    }
    if (method.startsWith("internal.membershipAccount.")) {
      return membershipAccountAction(studio, method.slice("internal.membershipAccount.".length), input);
    }
    if (method === "internal.accountSession.get") {
      const { accountId,artistId } = AccountWorkWindowSchema.parse(input);
      const account = studio.repo.maybe("accounts", accountId);
      if (!account) throw Error("ACCOUNT_NOT_FOUND");
      if(artistId&&!studio.repo.bindingsForAccountAndArtist(accountId,artistId).some(row=>row.status!=='revoked'))
        throw Error('ACCOUNT_ARTIST_NOT_BOUND');
      return {
        id: account.id,
        provider: AccountProviderSchema.parse(account.provider),
        name: account.name,
        dailyLimit: account.dailyLimit,
      };
    }
    if (method === "internal.locate") return mediaLookup.locate(input.id);
    if (method === 'internal.tme.get') return studio.tmeDraftService().get(input.id);
    if (method === 'internal.tme.list') return studio.tmeDraftService().list();
    if (method === 'internal.tme.current') { studio.tmeDraftService().assertCurrent(studio.tmeDraftService().get(input.id)); return true; }
    if (method === 'internal.tme.update') return studio.tmeDraftService().update(input.id,input.revision,input.patch);
    if (method === 'internal.tme.bind') return studio.tmeDraftService().bind(input.id,input.revision,input.identity);
    if (method === 'internal.tme.live') {
      const svc=studio.tmeDraftService();
      if(input.action==='units')return svc.batchUnits(input.id);
      if(input.action==='batches')return svc.batches();
      if(input.action==='updateUnit')return svc.updateUnit(input.id,input.patch);
      if(input.action==='updateBatch')return svc.updateBatch(input.id,input.patch);
      if(input.action==='claim')return svc.claimUnit(input.id,input.identity);
      if(input.action==='start')return svc.startUnit(input.id);
      throw Error('METHOD_NOT_ALLOWED');
    }
    if (method === "internal.import") {
      if(isManagedImportRole(input.role))return importManagedFile(studio,input.source,input.role,input.workId,
        step => queue.enqueue(AsyncResource.bind(step), 'internal.import.checkpoint'),managedImportAbort.signal);
      if(input.role==='certificate'){
        if(!input.workId)throw Error('WORK_ID_REQUIRED');
        const asset=await studio.importFile(input.source,'certificate',input.workId);
        try {
          const archived=archiveImportedCertificate(studio,input.workId);
          return {...asset,notice:archived.length?'原创证书已导入并归档':'原创证书已导入作品库'};
        } catch {
          return {...asset,notice:'原创证书已导入作品库，下载目录归档失败'};
        }
      }
      if(input.role==='lyrics')return studio.lyricService().importText(input.source,input.workId);
      if(input.role==='coverResultImage'||input.role==='coverResultManifest')return studio.coverHandoff().receiveFile(input.source,input.workId,input.requestId,input.role==='coverResultManifest'?'manifest':'image');
      if (input.role === "backup") {
        await Promise.allSettled(backupDatabaseTransfers);
        return studio.restore(input.source, {
          signal: restoreAbort.signal,
          checkpoint: step => queue.enqueue(AsyncResource.bind(step), 'backup.restore.checkpoint'),
          beforeSwap: () => mediaLookup.invalidate(),
        });
      }
      if (input.role === "report") throw Error("ROLE");
      if (input.role === "legacy") return importLegacy(studio, input.source);
      return studio.importFile(input.source, input.role, input.workId);
    }
    if (method === "internal.export") {
      if (input.kind === "workAudio" || input.kind === "materials") return downloadArtifact(studio, input.kind, input.input, {
        checkpoint: step => queue.enqueue(AsyncResource.bind(step), `${input.kind}.export.checkpoint`),
        signal: configuredExportSignal,
        expectedDownloadRoot: input.expectedDownloadRoot,
      });
      if (isConfiguredDownloadKind(input.kind)) return downloadArtifact(studio, input.kind, input.input);
      if (input.kind === "backup") return studio.backup(input.destination, {
        target: backupTarget,
        signal: configuredExportSignal,
        checkpoint: step => queue.enqueue(AsyncResource.bind(step), 'backup.export.checkpoint'),
        trackDatabaseBackup: transfer => {
          backupDatabaseTransfers.add(transfer);
          void transfer.then(() => backupDatabaseTransfers.delete(transfer), () => backupDatabaseTransfers.delete(transfer));
          return transfer;
        },
      });
      if (input.kind === "diagnostics") {
        fs.writeFileSync(
          input.destination,
          JSON.stringify(
            {
              mode: studio.mode,
              versions: process.versions,
              capabilities: studio.snapshotWorkspace().capabilities,
              externalRequests: studio.externalRequests,
              corePerformance: studio.corePerformanceSnapshot(),
              audit: studio
                .all("audit")
                .map(({ type, entityId, at }) => ({ type, entityId, at })),
            },
            null,
            2,
          ),
        );
        return { path: input.destination };
      }
    }
    return studio.call(method, input);
  };
  port.on("message", ({ data }: any) => {
    if (data?.kind === "membership-access") {
      if (membershipGated) {
        membershipAccessUntil = data.allowed === true ? performance.now() + 2 * coreTickIntervalMs : 0;
        membershipPolicy = data.allowed === true ? data.policy ?? null : null;
      }
      return;
    }
    const traceId=typeof data?.traceId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(data.traceId)?data.traceId:undefined;
    if(data?.kind==='account-identity-result'||data?.kind==='account-identity-invalidated'){identityBridge.accept(data);return;}
    if(data.kind==='music-provider-result'){const p=networkPending.get(data.id);if(p){clearTimeout(p.timer);networkPending.delete(data.id);if(data.ok)p.resolve(data.value);else p.reject(Error(receivedMusicErrors.has(data.error?.code)?data.error.code:'PROVIDER_OPERATION_FAILED'))}return;}
    if (updatePrepared() && !['internal.update.prepare', 'internal.update.resume', 'internal.close'].includes(data.method))
      return postQueueError(Error('WORKSPACE_CHANGED'));
    if(['directoryTasks.pause','directoryTasks.stop','directoryTasks.save','internal.directoryTasks.configureDirectory','internal.pauseAutomation','internal.close'].includes(data.method))studio.directoryTasks().interrupt();
    if(['inbox.pause','inbox.bridge.pause','internal.inboxBridge.configure'].includes(data.method)){
      try{studio.inboxController().interruptRequest(data.method,data.input)}catch{/* Serialized execution returns the validation error. */}
    }
    const readOnly = typeof data.method === 'string' && concurrentReadMethods.has(data.method);
    const managedImport = data.method === 'internal.import' && isManagedImportRole(data.input?.role);
    const restoring = data.method === 'internal.import' && data.input?.role === 'backup';
    const backupExport = data.method === 'internal.export' && data.input?.kind === 'backup';
    const configuredExport = data.method === 'internal.export' &&
      (data.input?.kind === 'workAudio' || data.input?.kind === 'materials');
    const backgroundExport = configuredExport || backupExport;
    const configuredExportSignal = backgroundExport ? configuredExportAbort.signal : undefined;
    let backupTarget: ReturnType<typeof captureBackupDestination> | undefined;
    const scopedFileAction = isPlanMaterialFileAction(data.method) || data.method === 'work.selectAudioVersion' ||
      data.method === 'work.selectAsset' || isLyricFileMethod(data.method);
    const mediaScope = data.method === 'internal.locate' ? mediaLookup.scope() : undefined;
    const verificationRepo = scopedFileAction || managedImport || mediaScope || backgroundExport ? studio.repo : undefined;
    const respond = async (initializeReadLane = false) => {
      inFlightRequests++;
      try {
        const value = await studio.withPerformanceTrace(traceId,'request',async()=>{
          if (verificationRepo && (studio.closing || studio.repo !== verificationRepo || mediaScope?.aborted || configuredExportSignal?.aborted))
            throw Error('WORKSPACE_CHANGED');
          if (initializeReadLane) {
            studio.planCenterService();
            concurrentReadLaneRepo = studio.repo;
          }
          if (data.method === 'internal.close') {
            try {
              return await queue.enqueue(AsyncResource.bind(async () => {
                await Promise.allSettled(backupDatabaseTransfers);
                return execute(data.method, data.input);
              }),data.method,traceId);
            } finally {
              // Cancelled scans may still have checkpoints to retire in the writer queue.
              const scans = [pendingCoverInboxScan, pendingInboxScan].filter(Boolean);
              if (scans.length) {
                let deadline: ReturnType<typeof setTimeout> | undefined;
                try {
                  await Promise.race([Promise.allSettled(scans),
                    new Promise<void>(resolve => { deadline = setTimeout(resolve, 1_000); })]);
                } finally { clearTimeout(deadline); }
              }
              await Promise.allSettled([...pendingManagedImports, ...pendingConfiguredExports, pendingWorkspaceRestore]);
            }
          }
          if (managedImport && managedImportAbort.signal.aborted) throw Error('WORKSPACE_CHANGED');
          return execute(data.method, data.input, configuredExportSignal, backupTarget);
        });
        port.postMessage({ id: data.id, result: { ok: true, value } });
      } catch (e: any) {
        const code =
          typeof e.code === "string"
            ? e.code
            : typeof e.message === "string" && /^[A-Z0-9_]+$/.test(e.message)
              ? e.message
              : "OPERATION_FAILED";
        const lyricSetupSqliteKind = typeof data.method === "string" &&
          (data.method === "lyricWriting.start" || data.method === "lyricWriting.startInspiration" || data.method === "lyricWriting.startMigu" ||
            data.method === "lyricWriting.startQishui")
          ? sqliteFailureKind(e) : undefined;
        port.postMessage({
          id: data.id,
          result: {
            ok: false,
            error: {
              code,
              ...(typeof e.activeRunId === "string" && /^[A-Za-z0-9._:-]{1,500}$/.test(e.activeRunId)
                ? { activeRunId: e.activeRunId } : {}),
              message:
                lyricSetupSqliteKind
                  ? `本地作词任务初始化失败（SQLite ${lyricSetupSqliteKind}）；本次文本 API 请求未发送。`
                  : e instanceof MembershipPolicyError ? e.failure.message
                  : downloadArchiveErrors[code] ?? miguErrors[code] ?? "操作未完成：" +
                    code +
                    "。请检查输入、文件、授权范围或所需步骤。",
            },
          },
        });
      } finally {
        inFlightRequests--;
      }
    };
    if (data.method === 'planCenter.runDetail') {
      void planRunDetailQueue.enqueueRead(respond, data.method, traceId).catch(postQueueError);
    } else if (data.method === 'internal.locate') {
      void mediaQueue.enqueueRead(respond, data.method, traceId).catch(postQueueError);
    } else if (data.method === 'internal.close') {
      managedImportAbort.abort();
      configuredExportAbort.abort();
      restoreAbort.abort(Error('WORKSPACE_CHANGED'));
      studio.interruptInboxScan();
      mediaLookup.invalidate();
      void respond();
    } else if (restoring) {
      if (restoreAbort.signal.aborted) return postQueueError(Error('WORKSPACE_CHANGED'));
      if (pendingWorkspaceRestore) return postQueueError(Error('RESTORE_IN_PROGRESS'));
      workspaceRestoreEpoch++;
      studio.interruptInboxScan();
      configuredExportAbort.abort();
      pendingWorkspaceRestore = restoreQueue.enqueue(respond, data.method, traceId).catch(postQueueError).finally(() => {
        pendingWorkspaceRestore = undefined;
        if (!restoreAbort.signal.aborted) configuredExportAbort = new AbortController();
      });
    } else if (backgroundExport) {
      if (configuredExportSignal?.aborted) return postQueueError(Error('WORKSPACE_CHANGED'));
      if (pendingConfiguredExports.size >= 8) return postQueueError(Error('CORE_READ_QUEUE_FULL'));
      if (backupExport) {
        try { backupTarget = captureBackupDestination(studio, data.input.destination); }
        catch (error) { return postQueueError(error); }
      }
      const request = (backupExport ? backupExportQueue : configuredExportQueue).enqueue(respond,data.method,traceId);
      pendingConfiguredExports.add(request);
      void request.then(() => pendingConfiguredExports.delete(request),error => {
        pendingConfiguredExports.delete(request);
        postQueueError(error);
      });
    } else if (managedImport) {
      if (managedImportAbort.signal.aborted) return postQueueError(Error('WORKSPACE_CHANGED'));
      if (pendingManagedImports.size >= 8) return postQueueError(Error('CORE_READ_QUEUE_FULL'));
      const request = managedImportQueue.enqueue(respond,data.method,traceId);
      pendingManagedImports.add(request);
      void request.then(() => pendingManagedImports.delete(request),error => {
        pendingManagedImports.delete(request);
        postQueueError(error);
      });
    } else if (data.method === 'publish.metadata.save') {
      void publicationMetadataQueue.enqueue(respond, data.method, traceId).catch(() => undefined);
    } else if (data.method === 'internal.tmeAiPrepare.registerScopedGrant') {
      // Account binding and retries keep FIFO without waiting for unrelated publication archives.
      void tmeRegistrationQueue.enqueue(respond,data.method,traceId).catch(postQueueError);
    } else if (['internal.downloadArchive.fanqie','publish.simple','internal.qishui.prepare'].includes(data.method)) {
      // Preserve FIFO for publication preparations while releasing the Core
      // writer during each file operation.
      void publicationArchiveQueue.enqueue(() => respond(), data.method, traceId).catch(() => undefined);
    } else if (data.method === 'internal.localAudio.retention' || data.method === 'internal.fanqie.downloads' || data.method === 'internal.fanqie.workIds.list') {
      // Asynchronous filesystem reads leave the dashboard and scheduler queues free.
      const startedAt = performance.now();
      void respond().finally(() => studio.recordCorePerformance({
        kind:'request', label:data.method, traceId, queueWaitMs:0, durationMs:performance.now()-startedAt,
      }));
    } else if (data.method === 'planCenter.exportDotRequests') {
      void unifiedVerificationQueue.enqueueRead(respond,data.method,traceId).catch(postQueueError);
    } else if (typeof data.method==='string'&&(isPlanAlbumFileAction(data.method)||
      scopedFileAction||
      data.method==='internal.tmeAiSubmission.inspectWork'||
      data.method.startsWith(tmeSubmissionPrefix)&&isTmeSubmissionFileAction(data.method.slice(tmeSubmissionPrefix.length),data.input)||
      ['internal.tmeAiPrepare.resolveScope','internal.tmeAiPrepare.context','internal.tmeAiPrepare.start','internal.tmeAiPrepare.claim','internal.tmeAiPrepare.record'].includes(data.method)||
      data.method.startsWith(unifiedPublishPrefix)&&isUnifiedPublicationFileAction(data.method.slice(unifiedPublishPrefix.length)))) {
      void unifiedVerificationQueue.enqueueRead(respond,data.method,traceId).catch(postQueueError);
    } else if (typeof data.method==='string' && (data.method==='internal.fanqie.work' ||
      data.method.startsWith(fanqiePlanPrefix)&&isPlanFanqieFileAction(data.method.slice(fanqiePlanPrefix.length)))) {
      // Bounded file work is independent of dashboard reads. State changes run in fanqieCheckpoint.
      void fanqieVerificationQueue.enqueueRead(respond,data.method,traceId).catch(postQueueError);
    } else if (readOnly && concurrentReadLaneRepo === studio.repo) {
      void queue.enqueueRead(respond, data.method, traceId).catch(postQueueError);
    } else {
      void queue.enqueue(() => respond(readOnly), typeof data.method === 'string' ? data.method : 'core.request', traceId).catch(() => undefined);
    }
    function postQueueError(error: any) {
        const code = typeof error?.message === 'string' && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'OPERATION_FAILED';
        port.postMessage({ id: data.id, result: { ok: false, error: { code,
          message: downloadArchiveErrors[code] ?? `操作未完成：${code}。请检查输入、文件、授权范围或所需步骤。`,
        } } });
    }
  });
  setInterval(() => {
    void queue.tick(() => studio.withPerformanceTrace(undefined,'tick',()=>studio.closing || updatePrepared() || pendingWorkspaceRestore ||
      (membershipGated && membershipAccessUntil <= performance.now()) ? undefined :
      studio.tick(step => queue.enqueue(step, 'planCenter.archiveCheckpoint'), startCoverInboxScan, startInboxScan)), 'studio.tick').catch((error:any) => {
      const code=typeof error?.code==='string'&&/^[A-Z0-9_]+$/.test(error.code)?error.code:
        typeof error?.message==='string'&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'UNEXPECTED_ERROR';
      studio.recordCorePerformance({kind:'tick-error',label:code,durationMs:0});
    });
  }, coreTickIntervalMs).unref();
  port.postMessage({kind:'core-performance',event:{kind:'core-startup',name:'runtime-setup',
    durationMs:performance.now()-runtimeSetupStartedAt}});
  port.postMessage({ ready: true });
}
export {};
