import { doubaoLyricSchemas } from "../shared/doubao-lyrics";
import {recordPlanModelEvidence,invalidatePlanModelEvidence} from './plan-center-models';
import {executeInternalPlanAlbums} from './plan-albums-integration';
import {prepareMaterialWork,importMaterialAudio,completeMaterialJob} from './material-integration';
export {prepareMaterialWork,importMaterialAudio,completeMaterialJob};
export {materialDraft} from './material-integration';
export {offlineAcceptanceEnabled} from '../shared/offline-acceptance';
import {planCoverImage,recoverCoverImages} from './cover-inbox';
export {MaterialWorkbenchService} from './material-workbench';
import {executeUnifiedPublication} from "./unified-publication-integration";
import { materialEntries } from "./materials";
export { materialEntries };
export { probe, ffmpeg, ffprobe } from "./assets";
import { Studio } from "./studio";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createCoreRequestQueue, coreTickIntervalMs } from "./request-queue";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { downloadArtifact } from "./download-artifact";
import { isConfiguredDownloadKind } from "../shared/download-archive";
import { hash } from "./database";
import { sqliteFailureKind } from "./sqlite-diagnostics";
import {stageLiveMusic,liveMusicContext,materializeLiveMusic} from './live-music';
import {liveMusicDownloadDirectoryName,liveMusicDownloadFilename} from '../shared/live-music';
import {generatedAudioSizeError,generatedAudioTransferTimeoutMs} from '../shared/music-download';
import {downloadedAudioFileSchema} from './workflow/yourmusic';
import type {MusicAdapter} from './workflow/yourmusic';
import {ProductionFlowSchemas} from '../shared/production-flow';
import {importProductionAudio} from './production-integration';
import {executeTmeAiPrepare} from './tme-ai-prepare-integration';
import {resolveFanqieWork} from './fanqie-work';
import {readFanqieDownloadArchive} from './fanqie-downloads';
import {resolveFanqieArtistCreation} from './fanqie-artist';
import { resolveMusicBrowserCoverProfile, resolvePlatformImage } from './platform-image';
import { archiveFanqieDownloads, archiveImportedCertificate, findRecordingArchiveArtist, recordFanqieArchiveAudio, recordStructuredLyricArchive, resolveDownloadArchiveRoot, resolvePuleDownloadArchive, setDownloadDirectory } from './download-archive';
import { requireMiguTemplate, resolveMiguPublishScope } from './migu-templates';
import { MiguPublishSelectionSchema } from '../shared/migu';
import {resolveQishuiWork} from './qishui-work';
import {recordWorkflowQishuiSubmission, workflowQishuiScope} from './plan-workflow-publication';
import {PlanWorkflowQishuiScopeSchema} from '../shared/plan-workflow-publication';
import {z} from 'zod';
import {publishSimple} from './simple-publication';
import {QishuiReleaseSchema} from '../shared/qishui';
import { accountSupportsTarget, AccountProviderSchema, AccountWorkWindowSchema } from "../shared/platform-accounts";
import { puleScopeSchema, type PuleScope, type SunoCoverScope } from "../shared/pule-browser";
import { artistRecordingSingers, artistSongType } from "../shared/local-artist";
import { coverResolutionSchema } from "../shared/cover-handoff";
import { imageChoiceSchema } from "../shared/platform-image";
import {planFanqieAction,recoverPlanFanqie} from './plan-fanqie';
import {planFanqieDirectoryAction} from './plan-fanqie-directory';
import {planMiguDirectoryAction} from './plan-migu-directory';
import {planPuleAction} from './plan-pule';
import {executeTmeAiSubmission} from './tme-ai-submission-integration';
import {createAccountIdentityBridge} from './account-identity-channel';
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
if (port) {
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
  const studio = new Studio(
    process.argv[2],
    process.argv[3] === "simulation" ? "simulation" : "production",
    {musicAdapter:liveAdapter,accountIdentityAdapter:identityBridge.adapter,onDoubaoWorkChanged:()=>port.postMessage({kind:'doubao-work-changed'}),onCorePerformance:event=>port.postMessage({kind:'core-performance',event})},
  );
  const queue = createCoreRequestQueue(timing => {
    studio.recordCorePerformance(timing);
  });
  const concurrentReadMethods = new Set(['planCenter.dashboard', 'planCenter.listPreferences', 'planCenter.history', 'publicationTasks.list', 'publicationTasks.page', 'publicationTasks.plans', 'publicationTasks.progress']);
  concurrentReadMethods.add('promptLibrary.blueprints.read');
  let concurrentReadLaneReady = false;
  void queue.enqueue(() => studio.scanInbox(), 'startup.scanInbox').catch(() => undefined);
  recoverPlanFanqie(studio);
  recoverCoverImages(studio);
  if (studio.mode === "production") studio.doubaoLyricsService();
  const execute = async (method: string, input: any) => {
    if(method.startsWith('internal.planFanqieDirectory.'))return planFanqieDirectoryAction(studio,method.slice('internal.planFanqieDirectory.'.length),input);
    if(method.startsWith('internal.planMiguDirectory.'))return planMiguDirectoryAction(studio,method.slice('internal.planMiguDirectory.'.length),input);
    if(method.startsWith('internal.planFanqie.'))return planFanqieAction(studio,method.slice('internal.planFanqie.'.length),input);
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
      if(action==='list')return service.list();
      if(action==='context')return service.context(input.id);
      if(action==='claim')return service.claim(input);
      if(action==='record')return service.record(input);
      if(action==='note')return service.note(input);
      if(action==='stop')return service.stop(input.ownerKey);
      throw Error('METHOD_NOT_ALLOWED');
    }
    if (method.startsWith("doubaoLyrics.") || method.startsWith("internal.doubaoLyrics.")) {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const doubaoLyrics = studio.doubaoLyricsService();
      switch (method) {
        case "doubaoLyrics.start": return doubaoLyrics.start(input);
        case "doubaoLyrics.startReviewed": return doubaoLyrics.startReviewed(input);
        case "doubaoLyrics.status": return doubaoLyrics.status(doubaoLyricSchemas["doubaoLyrics.status"].parse(input));
        case "doubaoLyrics.stop": return doubaoLyrics.stop(doubaoLyricSchemas["doubaoLyrics.stop"].parse(input));
        case "internal.doubaoLyrics.ready": return doubaoLyrics.ready();
        case "internal.doubaoLyrics.next": return doubaoLyrics.next(input.requestId);
        case "internal.doubaoLyrics.answer": return doubaoLyrics.answer(input.requestId, input.reply, input.turnId);
        case "internal.doubaoLyrics.fail": return doubaoLyrics.fail(input.requestId, input.reason, input.turnId);
        default: throw Error("METHOD_NOT_ALLOWED");
      }
    }
    if (method.startsWith("internal.lyricWriting.")) {
      if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
      const service = studio.lyricWritingService();
      switch (method.slice("internal.lyricWriting.".length)) {
        case "list": return service.ready();
        case "claim": return { request: service.claim(input.id) };
        case "context": return service.context(input.id);
        case "record": return service.record(input);
        case "note": return service.note(input.id, input.reason);
        default: throw Error("METHOD_NOT_ALLOWED");
      }
    }
    if(method==='internal.directoryTasks.configureDirectory')return studio.directoryTasks().configureDirectory(input);
    if(method==='internal.downloadArchive.configureDirectory')return setDownloadDirectory(studio.repo,input);
    if(method==='internal.downloadArchive.recordStructuredLyrics')return recordStructuredLyricArchive(studio,input);
    if(method==='internal.downloadArchive.recordFanqieAudio')return recordFanqieArchiveAudio(studio,input);
    if(method==='internal.downloadArchive.fanqie')return archiveFanqieDownloads(studio,input);
    if(method.startsWith('internal.planAlbums.'))return executeInternalPlanAlbums(studio,method.slice('internal.planAlbums.'.length),input);
    if(method==='internal.planCenter.recordModelEvidence')return recordPlanModelEvidence(studio.repo,input,studio.now().toISOString());
    if(method==='internal.planCenter.invalidateModelEvidence')return invalidatePlanModelEvidence(studio.repo,input);
    if(method==='internal.inboxBridge.configure')return studio.inboxController().configureBridge(input);
    if(method.startsWith('internal.unifiedPublish.'))return executeUnifiedPublication(studio,method.slice('internal.unifiedPublish.'.length),input);
    if(method.startsWith('internal.tmeAiSubmission.'))return executeTmeAiSubmission(studio,method.slice('internal.tmeAiSubmission.'.length),input);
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
    if (method === "internal.close") {
      studio.close();
      return true;
    }
    if (method === 'internal.fanqie.work') return resolveFanqieWork(studio,input);
    if (method === 'internal.fanqie.downloads') return readFanqieDownloadArchive(studio,input);
    if (method === 'internal.fanqie.artistScope') return resolveFanqieArtistCreation(studio,input);
    if (method === 'internal.migu.publishScope') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      const { configuredDirectory, ...selection } = MiguPublishSelectionSchema.extend({ configuredDirectory: z.boolean() }).parse(input);
      return resolveMiguPublishScope(studio.repo, selection, configuredDirectory);
    }
    if (method === 'internal.platformImage.scope') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      return resolvePlatformImage(studio.repo,input);
    }
    if (method === 'internal.qishui.work') return resolveQishuiWork(studio,input);
    if (method === 'internal.planWorkflow.qishuiScope') {
      const {readOnly,...scope}=PlanWorkflowQishuiScopeSchema.extend({readOnly:z.boolean()}).parse(input);
      return workflowQishuiScope(studio,scope,readOnly);
    }
    if (method === 'internal.planWorkflow.qishuiSubmitted') return recordWorkflowQishuiSubmission(studio,input);
    if (method === 'internal.qishui.prepare') {
      if (studio.mode !== 'production') throw Error('PRODUCTION_REQUIRED');
      const {accountId,workIds}=QishuiReleaseSchema.parse(input);
      return publishSimple(studio,{workIds,targets:['qishui'],accountOverrides:{qishui:accountId}},false);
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
      const resolution = coverResolutionSchema.safeParse(artist.defaults?.coverResolution);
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
    if (method === "internal.locate") return studio.locate(input.id);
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
      if (input.role === "backup") return studio.restore(input.source);
      if (input.role === "report") throw Error("ROLE");
      if (input.role === "legacy") return importLegacy(studio, input.source);
      return studio.importFile(input.source, input.role, input.workId);
    }
    if (method === "internal.export") {
      if (isConfiguredDownloadKind(input.kind)) return downloadArtifact(studio, input.kind, input.input);
      if (input.kind === "backup") return studio.backup(input.destination);
      if (input.kind === "diagnostics") {
        fs.writeFileSync(
          input.destination,
          JSON.stringify(
            {
              mode: studio.mode,
              versions: process.versions,
              capabilities: studio.snapshot().capabilities,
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
    const traceId=typeof data?.traceId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(data.traceId)?data.traceId:undefined;
    if(data?.kind==='account-identity-result'||data?.kind==='account-identity-invalidated'){identityBridge.accept(data);return;}
    if(['directoryTasks.pause','directoryTasks.stop','directoryTasks.save','internal.directoryTasks.configureDirectory','internal.pauseAutomation','internal.close'].includes(data.method))studio.directoryTasks().interrupt();
    if(data.kind==='music-provider-result'){const p=networkPending.get(data.id);if(p){clearTimeout(p.timer);networkPending.delete(data.id);if(data.ok)p.resolve(data.value);else p.reject(Error(receivedMusicErrors.has(data.error?.code)?data.error.code:'PROVIDER_OPERATION_FAILED'))}return;}
    if(['inbox.pause','inbox.bridge.pause','internal.inboxBridge.configure'].includes(data.method)){
      try{studio.inboxController().interruptRequest(data.method,data.input)}catch{/* Serialized execution returns the validation error. */}
    }
    const readOnly = typeof data.method === 'string' && concurrentReadMethods.has(data.method);
    const respond = async (initializeReadLane = false) => {
      try {
        const value = await studio.withPerformanceTrace(traceId,'request',async()=>{
          if (initializeReadLane) studio.planCenterService();
          return execute(data.method, data.input);
        });
        if (initializeReadLane) concurrentReadLaneReady = true;
        port.postMessage({ id: data.id, result: { ok: true, value } });
      } catch (e: any) {
        const code =
          typeof e.code === "string"
            ? e.code
            : typeof e.message === "string" && /^[A-Z0-9_]+$/.test(e.message)
              ? e.message
              : "OPERATION_FAILED";
        const lyricSetupSqliteKind = typeof data.method === "string" &&
          (data.method === "lyricWriting.start" || data.method === "lyricWriting.startInspiration")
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
                  : "操作未完成：" +
                    code +
                    "。请检查输入、文件、授权范围或所需步骤。",
            },
          },
        });
      }
    };
    if (readOnly && concurrentReadLaneReady) {
      void queue.enqueueRead(respond, data.method, traceId).catch((error: any) => {
        const code = typeof error?.message === 'string' && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'OPERATION_FAILED';
        port.postMessage({ id: data.id, result: { ok: false, error: { code,
          message: `操作未完成：${code}。请检查输入、文件、授权范围或所需步骤。`,
        } } });
      });
    } else {
      void queue.enqueue(() => respond(readOnly), typeof data.method === 'string' ? data.method : 'core.request', traceId).catch(() => undefined);
    }
  });
  setInterval(() => {
    void queue.tick(() => studio.withPerformanceTrace(undefined,'tick',()=>studio.closing ? undefined : studio.tick()), 'studio.tick').catch((error:any) => {
      const code=typeof error?.code==='string'&&/^[A-Z0-9_]+$/.test(error.code)?error.code:
        typeof error?.message==='string'&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'UNEXPECTED_ERROR';
      studio.recordCorePerformance({kind:'tick-error',label:code,durationMs:0});
    });
  }, coreTickIntervalMs).unref();
  port.postMessage({ ready: true });
}
export {};
