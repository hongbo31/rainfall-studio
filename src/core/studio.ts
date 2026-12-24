import {fanqieCapabilities} from '../shared/fanqie';
import {AccountIdentityService,type AccountIdentityAdapter} from './account-identity';
import {readGenerationConfig,saveGenerationConfig} from './generation-config';
import { prepareCreationTask, startCreationTask } from './creation-tasks';
import {unifiedPublicationService,savePublicationMetadata} from "./unified-publication-integration";
import fs from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import {DirectoryTaskController} from './directory-tasks';
import {selectPublicationAudio,selectPublicationAudioWithVerifiedAssets} from './material-integration';
import {MaterialWorkbenchService} from './material-workbench';
import {ProviderTextService} from './provider-text';
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import {PlanCenterService,isLegacyOwned} from './plan-center';
import {assertLegacyScheduleEditable} from './plan-center-ownership';
import {createPlanCenterService,executePlanCenter,executePlanCenterRunDetail,tickPlanCenter} from './plan-center-integration';
import { MembershipPolicyError, membershipPolicyFailure, type MembershipPolicySnapshot } from "../shared/membership-policy";
import {executePlanMaterialFileAction,isPlanMaterialFileAction} from './plan-center-assets';
import {selectWorkAsset} from './work-asset-selection';
import {callPublicationTasks,tickPublicationTasks} from './publication-task-integration';
import { readPublicationHistory } from "./publication-history";
import { exportPublicationHistory } from "./publication-history-export";
import {requestPlanPuleRecovery} from './plan-pule';
import { readDownloadArchive, setDownloadAccount, setDownloadDirectory } from './download-archive';
import { deleteMiguTemplate, listMiguTemplates, saveMiguTemplate } from './migu-templates';
import { listQishuiStyles, listQishuiStudioGeneratedCandidates, qishuiStudioSettings, saveQishuiStudioSettings, saveQishuiStyle } from "./qishui-studio";
import { Repository, hash, type RepositoryQuerySample, type Row, type Table } from "./database";
import type {PlanAlbumService} from './plan-albums';
import {createPlanAlbumService,executePlanAlbums} from './plan-albums-integration';
import { validate, defaultsSchema } from "../shared/schemas";
import type { Mode } from "../shared/contracts";
import * as resources from "./resources";
import * as assets from "./assets";
import * as archives from "./backup";
import * as publishing from "./publishing";
import { listApiProfiles, saveApiProfile } from "./api-profiles";
import { prepareImageCredentialProfile, setDefaultImageProfile } from "./platform-image";
import { workflowNodesCatalog } from "../shared/platform-directory";
import { deletePrompt, getPrompt, listPrompts, savePrompt } from "./prompt-library";
import { LyricWritingService } from "./lyric-writing";
import { readLyricBlueprintSettings, saveLyricBlueprintSettings } from "./lyric-blueprints";
import { deleteLocalArtist } from "./local-artists";
import { assignAccountLocalArtist, copyAccountLocalArtist, deleteAccountLocalArtist, listAccountLocalArtists, saveAccountLocalArtist } from "./account-local-artists";
import { CreationService } from "./workflow/creation";
import { TextProviderRegistry } from "./workflow/text";
import {
  simulationPolicy,
  simulationText,
  simulationMusic,
} from "./workflow/simulation";
import { MusicService } from "./workflow/music";
import { YourMusicAdapter } from "./workflow/yourmusic";
import { DoubaoLyrics } from "./doubao-lyrics";
import { TianyinLyrics } from "./tianyin-lyrics";
import { DailyScheduler } from "./workflow/daily";
import { selectCandidate } from "./workflow/selection";
import { hashValue } from "./quality/scoring";
import { InboxController, type InboxScanCheckpoint } from "./inbox/controller";
import { selectInboxMusicInput, selectedInboxMusicInput } from "./inbox/music-input";
import { parseTextProviderProfile } from "../shared/text-providers";
import { TmeDraftService } from './tme-drafts';
import { CoverHandoff } from './cover-handoff';
import { isCoverAssetRole } from '../shared/cover-handoff';
import { miguWorkOrigin, readMiguWorkScope, type PlanWorkScope } from './migu-creation-work';
import {watchCoverInbox,coverInboxStatus,scanCoverInbox,requestImageCover,planCoverImage} from './cover-inbox';
import {assertPlanCoverWork} from './plan-cover-work';
import {LyricService,candidateLyricOrigin,isLyricFileMethod,type LyricOrigin} from './lyrics';
import {publicationPayload} from './publication-payload';
import {listTmeObservations, recordTmeObservation} from './tme-observations';
import type {MusicAdapter} from './workflow/yourmusic';
import {liveMusicGrantKey,liveMusicDownloadDirectoryName,liveMusicDownloadFilename} from '../shared/live-music';
import { downloadedAudioFileSchema } from './workflow/yourmusic';
import { defaultFanqieAccountId } from "../shared/platform-accounts";
import { deletePlatformAccount } from "./platform-accounts";
import {LiveTextService} from './live-text';
import {createProductionFlowService} from './production-integration';
import type {ProductionFlowService} from './production-flow';
import {createTmeAiPrepareService} from './tme-ai-prepare-integration';
import type {TmeAiPrepareService} from './tme-ai-prepare';
import {initializePlatformConfigurations,listPlatformConfigurations,savePlatformConfiguration,setPlatformDefaultAccount} from './platform-config';
import {publishSelection,savePublishSelection,previewPublication,publishSimple,listSimplePublicationRequests,listPublicationPendingTerms} from './simple-publication';
import { artistNameFromSinger, baseArtistDefaults as baseDefaults } from "../shared/local-artist";
import { assertPublicationCoverAsset, uploadPublicationCoverChunk } from "./publication-cover";
import { lyricStylesAction } from "./lyric-styles";
export { baseDefaults };

const legacyManualCheckpoints = ["candidate", "cover", "finished"] as const;
function legacyCheckpointNeedsConfirmation(run: Row, steps: Row[], name: typeof legacyManualCheckpoints[number]) {
  return run.checkpoints[name] === "manual" && steps.find(step => step.name === name)?.state !== "succeeded";
}

function hasLegacyCompletionDetails(work: Row) {
  return work.rights && !work.rights.startsWith("待") && work.ai !== "unknown" &&
    (work.lyrics || work.config?.voice === "instrumental");
}

export class Studio {
  private readonly traceColdTick = process.env.RAINFALL_PERF_TRACE_COLD_TICK === '1';
  private coldTickTraced = false;
  private tracingColdTick = false;
  private corePerformanceSamples: Array<{ at:string;kind:string;label:string;queueWaitMs:number;durationMs:number;queueDepth?:number;count?:number;rows?:number;bytes?:number;sqlMs?:number;jsonMs?:number;traceId?:string;operationId?:string }> = [];
  private emitCorePerformance?: (sample:{kind:string;name:string;queueWaitMs:number;durationMs:number;sqlMs?:number;jsonMs?:number;rows?:number;bytes?:number;at:string;count?:number;traceId?:string;operationId?:string})=>void;
  private readonly performanceTrace = new AsyncLocalStorage<{traceId?:string;name:string;count:number;rows:number;sqlMs:number;jsonMs:number;finalized:boolean}>();
  recordCorePerformance(sample:{kind:string;label:string;queueWaitMs?:number;durationMs:number;queueDepth?:number;count?:number;rows?:number;bytes?:number;sqlMs?:number;jsonMs?:number;traceId?:string;operationId?:string;at?:string}) {
    const at=sample.at??this.now().toISOString();
    const label=/^[A-Za-z0-9_.:-]{1,120}$/u.test(sample.label)?sample.label:'other';
    const diagnosticId=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
    const traceId=typeof sample.traceId==='string'&&diagnosticId.test(sample.traceId)?sample.traceId:undefined;
    const operationId=sample.kind==='plan-work'&&typeof sample.operationId==='string'&&diagnosticId.test(sample.operationId)?sample.operationId:undefined;
    const queueDepth=Number.isInteger(sample.queueDepth)&&sample.queueDepth!>=0?Math.min(10_000_000,sample.queueDepth!):undefined;
    const count=Number.isInteger(sample.count)&&sample.count!>=0?Math.min(10_000_000,sample.count!):undefined;
    const rows=Number.isInteger(sample.rows)&&sample.rows!>=0?Math.min(10_000_000,sample.rows!):undefined;
    const byteSample=Number.isSafeInteger(sample.bytes)&&sample.bytes!>=0?{bytes:sample.bytes}:{};
    const sqlMs=Number.isFinite(sample.sqlMs)&&sample.sqlMs!>=0?Math.min(3_600_000,sample.sqlMs!):undefined;
    const jsonMs=Number.isFinite(sample.jsonMs)&&sample.jsonMs!>=0?Math.min(3_600_000,sample.jsonMs!):undefined;
    const roundMs=(value:number)=>Math.round(value*100)/100;
    const entry={at,kind:sample.kind,label,...byteSample,
      queueWaitMs:roundMs(sample.queueWaitMs??0),durationMs:roundMs(sample.durationMs),...(queueDepth!==undefined?{queueDepth}:{}),...(count!==undefined?{count}:{}),...(rows!==undefined?{rows}:{}),...(sqlMs!==undefined?{sqlMs:roundMs(sqlMs)}:{}),...(jsonMs!==undefined?{jsonMs:roundMs(jsonMs)}:{}),...(traceId?{traceId}:{}),...(operationId?{operationId}:{})};
    this.corePerformanceSamples.push(entry);
    if(this.corePerformanceSamples.length>100)this.corePerformanceSamples.splice(0,this.corePerformanceSamples.length-100);
    if(entry.queueWaitMs>=250||entry.durationMs>=250)console.warn('CORE_PERFORMANCE '+JSON.stringify(entry));
    const kind=sample.kind==='request'?'core-request':sample.kind==='tick'?'core-tick':
      sample.kind==='tick-phase'?'core-tick-phase':sample.kind==='tick-error'?'core-tick-error':sample.kind==='query-phase'?'core-query-phase':sample.kind==='database'?'core-database':sample.kind==='database-query'?'core-database-query':sample.kind==='plan-work'?'core-plan-work':undefined;
    if(kind)try{this.emitCorePerformance?.({kind,name:label,queueWaitMs:entry.queueWaitMs,durationMs:entry.durationMs,at,...byteSample,
      ...(count!==undefined?{count}:queueDepth!==undefined?{count:queueDepth}:{}),...(rows!==undefined?{rows}:{}),...(sqlMs!==undefined?{sqlMs}:{}),...(jsonMs!==undefined?{jsonMs}:{}),...(traceId?{traceId}:{}),...(operationId?{operationId}:{})});}catch{/* Telemetry must never block Core work. */}
  }
  private recordRepositoryQuery(sample:RepositoryQuerySample) {
    const trace=this.performanceTrace.getStore();
    if(!trace)return;
    if(trace.finalized){
      this.recordCorePerformance({kind:'database-query',label:`db.${sample.operation}.${sample.name}`,durationMs:sample.durationMs,
        sqlMs:sample.sqlMs,jsonMs:sample.jsonMs,count:1,rows:sample.rows,traceId:trace.traceId});
      return;
    }
    trace.count++;
    trace.rows=Math.min(10_000_000,trace.rows+sample.rows);
    trace.sqlMs+=sample.sqlMs;
    trace.jsonMs+=sample.jsonMs;
  }
  recordCorePerformancePhase(label:string,startedAt:number,count?:number) {
    if(!Number.isFinite(startedAt)||startedAt<0)return;
    this.recordCorePerformancePhaseDuration(label,performance.now()-startedAt,count);
  }
  recordCorePerformancePhaseDuration(label:string,durationMs:number,count?:number) {
    if(!Number.isFinite(durationMs)||durationMs<5)return;
    this.recordCorePerformance({kind:'query-phase',label,durationMs,count,traceId:this.performanceTrace.getStore()?.traceId});
  }
  openRepository(filename: string) {
    const repo = new Repository(filename, sample => this.recordRepositoryQuery(sample));
    if (this.mode === "production" && this.options.onPlanOutcomePending) {
      repo.watchPublicationTaskPlanOutcomes(() => this.options.onPlanOutcomePending?.(repo));
    }
    return repo;
  }
  async withPerformanceTrace<T>(traceId:string|undefined,name:'request'|'tick',work:()=>T|Promise<T>):Promise<T> {
    const safeTraceId=typeof traceId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(traceId)?traceId:undefined;
    const trace={traceId:safeTraceId,name,count:0,rows:0,sqlMs:0,jsonMs:0,finalized:false};
    return this.performanceTrace.run(trace,async()=>{
      try{return await work();}
      finally{if(trace.count)this.recordCorePerformance({kind:'database',label:name,durationMs:trace.sqlMs+trace.jsonMs,
        sqlMs:trace.sqlMs,jsonMs:trace.jsonMs,count:trace.count,rows:trace.rows,traceId:safeTraceId});
        trace.finalized=true;}
    });
  }
  corePerformanceSnapshot(){return this.corePerformanceSamples.map(entry=>({...entry}));}
  coverHandoff() { return new CoverHandoff(this); }
  lyricService() { return new LyricService(this); }
  repo: Repository;
  externalRequests = 0;
  now: () => Date;
  lastTick: Date;
  closing = false;
  private identity?:AccountIdentityService;
  private identityRepo?:Repository;
  accountIdentityService(){if(!this.identity||this.identityRepo!==this.repo){this.identity=new AccountIdentityService(this.repo,{now:this.now,adapters:this.mode==='production'&&this.options.accountIdentityAdapter?[this.options.accountIdentityAdapter]:[]});this.identityRepo=this.repo;}return this.identity;}
  private creative?: CreationService;
  private music?: MusicService;
  private daily?: DailyScheduler;
  private inbox?: InboxController;
  private directory?: DirectoryTaskController;
  private providerText?: ProviderTextService;
  private lyricWriting?: LyricWritingService;
  private doubaoLyrics?: DoubaoLyrics;
  private tianyinLyrics?: TianyinLyrics;
  doubaoLyricsService() {
    if (this.doubaoLyrics?.repo !== this.repo) {
      this.doubaoLyrics = new DoubaoLyrics(this.repo, this.options.onDoubaoWorkChanged);
      if (this.mode === "production") this.doubaoLyrics.recover();
    }
    return this.doubaoLyrics;
  }
  tianyinLyricsService() {
    if (this.tianyinLyrics?.repo !== this.repo) {
      this.tianyinLyrics = new TianyinLyrics(this.repo, this.options.onTianyinWorkChanged ?? this.options.onDoubaoWorkChanged);
      if (this.mode === "production") this.tianyinLyrics.recover();
    }
    return this.tianyinLyrics;
  }
  lyricWritingService() {
    if (this.lyricWriting?.repo !== this.repo) {
      const repo = this.repo;
      const notify = this.mode === "production" ? this.options.onLyricWorkReady : undefined;
      if (!notify) {
        this.lyricWriting = new LyricWritingService(repo, this.now);
      } else {
        const readyJobs = new Map<string, "lyricJobs" | "inspirationJobs">();
        let notificationScheduled = false;
        this.lyricWriting = new LyricWritingService(repo, this.now, (jobId, table) => {
          readyJobs.set(jobId, table);
          if (notificationScheduled) return;
          notificationScheduled = true;
          setImmediate(() => {
            notificationScheduled = false;
            try {
              if (this.closing || this.repo !== repo || this.mode !== "production") return;
              // Recheck after the enclosing SQLite transaction and any rollback.
              for (const [id, candidateTable] of readyJobs) {
                const job = repo.maybe(candidateTable, id);
                if (job?.state === "ready" && !job.stopRequested) {
                  notify();
                  break;
                }
              }
            } catch { /* Main's periodic read remains available when signaling fails. */ }
            finally { readyJobs.clear(); }
          });
        });
      }
    }
    return this.lyricWriting;
  }
  private materials?:MaterialWorkbenchService;
  private materialsRepo?:Repository;
  materialWorkbench(){
    if(!this.materials||this.materialsRepo!==this.repo){
      this.materials=new MaterialWorkbenchService({getSetting:key=>this.repo.maybe('settings',key)?.value,setSetting:(key,value)=>this.repo.save('settings',{id:key,value})},{now:()=>this.now().toISOString(),verifyAsset:version=>{try{const asset=this.get('assets',version.assetId),work=this.get('works',version.workId);if(asset.kind!=='audio'||asset.sha256!==version.sha256||work.assets?.['audio_'+version.version]!==asset.id)return false;this.locate(asset.id);return true;}catch{return false;}}});this.materialsRepo=this.repo;
    }return this.materials;
  }
  providerTextService(){
    if(!this.providerText||this.providerText.repo!==this.repo)this.providerText=new ProviderTextService(this.repo,{now:this.now});
    return this.providerText;
  }
  directoryTasks(){
    if(!this.directory||this.directory.repo!==this.repo)this.directory=new DirectoryTaskController(this.repo,{dataRoot:this.root,now:this.now,center:()=>this.planCenterService()});
    return this.directory;
  }
  private tme?: TmeDraftService;
  private liveText?: LiveTextService;
  private productionFlow?: ProductionFlowService;
  private planCenter?: PlanCenterService;
  membershipPolicy() { return this.options.membershipPolicy?.(); }
  savePlatformAccount({ id, provider, name, dailyLimit }: { id?: string; provider: string; name: string; dailyLimit: number },
    reservedId?: string) {
    const old = id ? this.get("accounts", id) : undefined;
    const policy = this.membershipPolicy();
    const denied = membershipPolicyFailure(policy, "platform-accounts", [provider]);
    if (denied) throw new MembershipPolicyError(denied);
    if (policy && !policy.accounts[provider]?.enabled) throw new MembershipPolicyError({
      code: "MODULE_NOT_OPEN", platformKey: provider, policyRevision: policy.policyRevision,
      message: (policy.accounts[provider]?.label ?? provider) + "模块暂时未开放",
    });
    if (policy && !old && !reservedId) throw Error("ACCOUNT_SLOT_REQUIRED");
    if (old && old.provider !== provider) throw Error("IDENTITY_IMMUTABLE");
    return this.save("accounts", {
      authStatus: this.mode === "simulation" ? "simulation" : "not_connected",
      remoteSubject: null,
      scopes: [],
      providerBalance: null,
      ...old,
      provider, name, dailyLimit,
      id: id ?? reservedId ?? randomUUID(),
    });
  }
  private planAlbum?:PlanAlbumService;
  planAlbumService(){
    if(!this.planAlbum||this.planAlbum.repo!==this.repo)this.planAlbum=this.options.albumServiceFactory?.(this)??createPlanAlbumService(this);
    return this.planAlbum;
  }
  planCenterService(){
    if(!this.planCenter||this.planCenter.repo!==this.repo)this.planCenter=createPlanCenterService(this);
    return this.planCenter;
  }
  private tmeAiPrepare?: TmeAiPrepareService;
  tmeAiPrepareService(){
    if(!this.tmeAiPrepare||this.tmeAiPrepare.repo!==this.repo)this.tmeAiPrepare=createTmeAiPrepareService(this);
    return this.tmeAiPrepare;
  }
  productionFlowService(){
    if(!this.productionFlow||this.productionFlow.repo!==this.repo)this.productionFlow=createProductionFlowService(this);
    return this.productionFlow;
  }
  liveTextService() {
    if(!this.liveText || this.liveText.repo!==this.repo) this.liveText=new LiveTextService(this.repo,{now:this.now});
    return this.liveText;
  }
  tmeDraftService() {
    if (!this.tme) this.tme = new TmeDraftService(this);
    return this.tme;
  }
  private inboxTickAt = 0;
  inboxController() {
    if (!this.inbox || this.inbox.repo !== this.repo) {
      const repo = this.repo;
      this.inbox = new InboxController(
        repo,
        path.join(this.root, this.mode, "inbox-v1"),
        this.options.inboxCheckpoint,
        () => !this.closing && this.repo === repo,
      );
    }
    return this.inbox;
  }
  interruptInboxScan() {
    this.inbox?.interruptScan();
  }
  async scanInbox() {
    if (!this.closing) await this.inboxController().scanOnce();
  }
  dailyScheduler() {
    if (!this.daily || this.daily.repo !== this.repo)
      this.daily = new DailyScheduler(this.repo, this.mode, {
        now: this.now,
        allowFixtureExecution: false,
        dispatch: (p, o) => this.dispatchDailyOccurrence(p, o),
      });
    return this.daily;
  }
  async dispatchDailyOccurrence(plan: Row, occurrence: Row) {
    if (this.mode !== "simulation" || occurrence.source !== "fixture")
      throw Error("DAILY_EXECUTION_DISABLED");
    const creation = this.creationService(),
      turn = creation.begin({
        requestId: occurrence.id,
        sessionId: occurrence.id,
        artistId: plan.artistId,
        expectedRevision: 0,
        instruction: "每日离线候选 · " + occurrence.intendedLocalDate,
        parentDraftId: null,
        lockedQuotes: [],
        profileId: plan.textProfileId,
        seriesId: plan.seriesId,
        budgetLimit: plan.textBudget,
        excludeWorkIds: [],
      });
    this.save("creativeTurns", {
      ...turn,
      dailyPlanId: plan.id,
      occurrenceId: occurrence.id,
    });
    await creation.execute(turn.id);
    const result = this.get("creativeTurns", turn.id);
    if (result.state !== "ready_for_review") throw Error("DAILY_TEXT_BLOCKED");
    const draft = this.get("drafts", result.draftId),
      music = this.musicService();
    for (let i = 0; i < Math.floor(plan.candidateLimit / 2); i++) {
      const h = hashValue(occurrence.id + ":music:" + i),
        requestId =
          h.slice(0, 8) +
          "-" +
          h.slice(8, 12) +
          "-4" +
          h.slice(13, 16) +
          "-8" +
          h.slice(17, 20) +
          "-" +
          h.slice(20, 32);
      const op = music.prepare({
        requestId,
        draftId: draft.id,
        expectedPairHash: draft.pairHash,
        accountRef: "fixture-account",
        modelId: "chirp-v6",
        candidateLimit: plan.candidateLimit,
        budgetLimit: plan.musicBudget,
      });
      if (op.state === "blocked") break;
      await music.submit(op.id);
      await music.reconcile(op.id);
    }
    return { runId: turn.id };
  }
  private async importDownloadedMusic(url:string, download:NonNullable<MusicAdapter["downloadToFile"]>, signal:AbortSignal) {
    const staging=path.join(this.root,"staging");
    fs.mkdirSync(staging,{recursive:true});
    const parent=fs.lstatSync(staging);
    if(!parent.isDirectory()||parent.isSymbolicLink())throw Error("LIVE_AUDIO_DESTINATION_REQUIRED");
    const directory=path.join(staging,liveMusicDownloadDirectoryName(randomUUID()));
    fs.mkdirSync(directory);
    const folder=fs.lstatSync(directory);
    const file=path.join(directory,liveMusicDownloadFilename);
    const checkDirectory=()=>{
      const currentParent=fs.lstatSync(staging),current=fs.lstatSync(directory);
      if(!currentParent.isDirectory()||currentParent.isSymbolicLink()||currentParent.ino!==parent.ino||currentParent.dev!==parent.dev||
        !current.isDirectory()||current.isSymbolicLink()||current.ino!==folder.ino||current.dev!==folder.dev)
        throw Error("LIVE_AUDIO_DESTINATION_CHANGED");
    };
    try {
      const receipt=downloadedAudioFileSchema.parse(await download(url,file,{signal}));
      checkDirectory();
      const source=fs.lstatSync(file,{bigint:true});
      if(!source.isFile()||source.isSymbolicLink()||source.size!==BigInt(receipt.bytes)||
        await assets.digestAsync(file,signal)!==receipt.sha256)throw Error("LIVE_AUDIO_RECEIPT_MISMATCH");
      const asset=await this.importFile(file,"audio_A",undefined,()=>{
        signal.throwIfAborted();
        checkDirectory();
        const current=fs.lstatSync(file,{bigint:true});
        if(!current.isFile()||current.isSymbolicLink()||current.dev!==source.dev||current.ino!==source.ino||
          current.size!==source.size||current.mtimeNs!==source.mtimeNs||current.ctimeNs!==source.ctimeNs)
          throw Error("LIVE_AUDIO_RECEIPT_MISMATCH");
      });
      if(asset.sha256!==receipt.sha256)throw Error("LIVE_AUDIO_RECEIPT_MISMATCH");
      return {id:String(asset.id)};
    } finally {
      try {checkDirectory();fs.rmSync(file,{force:true});fs.rmdirSync(directory);} catch {/* Preserve replacement paths. */}
    }
  }
  musicService() {
    if (!this.music || this.music.repo !== this.repo) {
      const adapter:MusicAdapter = this.mode === "simulation" ? simulationMusic() : this.options.musicAdapter ?? new YourMusicAdapter({
        source:"external",credential:async()=>{throw Error("LIVE_EXECUTION_DISABLED");},
        request:async()=>{throw Error("LIVE_EXECUTION_DISABLED");},
      });
      const download=adapter.downloadToFile?.bind(adapter);
      this.music = new MusicService(this.repo, this.mode, {
        now: this.now,
        productionAuthorization: input=>{const g=this.repo.maybe('settings',liveMusicGrantKey);return g&&g.requestId===input.requestId&&g.draftId===input.draftId&&g.pairHash===input.expectedPairHash&&g.profileId===input.accountRef&&input.modelId==='chirp-v6'&&g.creditCap===385&&g.consent===true?{maxCredits:385}:null},
        adapter,
        ...(download?{ingestDownload:(url,signal)=>this.importDownloadedMusic(url,download,signal)}:{}),
        ingest: async (bytes, mime) => {
          const ext: Record<string, string> = {
            "audio/wav": "wav",
            "audio/x-wav": "wav",
            "audio/mpeg": "mp3",
            "audio/mp3": "mp3",
            "audio/flac": "flac",
            "audio/ogg": "ogg",
            "audio/mp4": "m4a",
          };
          if (!ext[mime]) throw Error("AUDIO_MIME_REJECTED");
          const folder = path.join(this.root, "staging");
          fs.mkdirSync(folder, { recursive: true });
          const file = path.join(folder, randomUUID() + "." + ext[mime]);
          fs.writeFileSync(file, bytes, { flag: "wx" });
          try {
            const asset = await this.importFile(file, "audio_A");
            return { id: String(asset.id) };
          } finally {
            fs.unlinkSync(file);
          }
        },
      });
    }
    return this.music;
  }
  creationService() {
    if (!this.creative || this.creative.repo !== this.repo) {
      const registry = new TextProviderRegistry();
      if (this.mode === "simulation") registry.register(simulationText);
      this.creative = new CreationService(this.repo, this.mode, {
        registry,
        adapterId: this.mode === "simulation" ? "offline-fixture" : undefined,
        policy: this.mode === "simulation" ? simulationPolicy() : undefined,
        now: this.now,
      });
    }
    return this.creative;
  }
  constructor(
    public root: string,
    public mode: Mode,
    private options: { now?: () => Date;musicAdapter?:MusicAdapter;accountIdentityAdapter?:AccountIdentityAdapter;albumServiceFactory?:(studio:Studio)=>PlanAlbumService;onLyricWorkReady?:()=>void;onDoubaoWorkChanged?:()=>void;onTianyinWorkChanged?:()=>void;onPlanOutcomePending?:(repo:Repository)=>void;onCorePerformance?:Studio["emitCorePerformance"];inboxCheckpoint?:InboxScanCheckpoint;membershipPolicy?:()=>MembershipPolicySnapshot|null } = {},
  ) {
    const startupStartedAt = performance.now();
    const recordStartup = (name: 'repository-open' | 'recovery' | 'studio-init', startedAt: number) => {
      try { options.onCorePerformance?.({kind:'core-startup',name,queueWaitMs:0,
        durationMs:performance.now()-startedAt,at:this.now().toISOString()}); }
      catch { /* Startup diagnostics must not interrupt library recovery. */ }
    };
    this.now = options.now || (() => new Date());
    this.emitCorePerformance=options.onCorePerformance;
    this.lastTick = this.now();
    fs.mkdirSync(root, { recursive: true });
    const repositoryStartedAt = performance.now();
    this.repo = this.openRepository(path.join(root, mode, "library.sqlite"));
    recordStartup('repository-open', repositoryStartedAt);
    const recoveryStartedAt = performance.now();
    this.recover();
    recordStartup('recovery', recoveryStartedAt);
    if (!this.repo.hasAny("artists")) {
      const a = this.save("artists", {
        id: randomUUID(),
        name: mode === "simulation" ? "林间 · 演练艺人" : "我的艺人",
        revision: 1,
        defaults: baseDefaults,
      });
      if (mode === "simulation") this.seed(a.id);
    }
    if (!this.repo.maybe("settings", "budget"))
      this.save("settings", {
        id: "budget",
        costLimit: 30000,
        candidateLimit: 10,
      });
    initializePlatformConfigurations(this.repo);
    const fanqieDirectory = path.join(root, "production", "fanqie");
    if (mode === "production" &&
        !this.repo.db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(defaultFanqieAccountId) &&
        (fs.existsSync(path.join(root, "browser-sessions", "fanqie")) ||
          ["configuration.json", "profile.json", "catalog.json", "uploads"].some(file =>
            fs.existsSync(path.join(fanqieDirectory, file)),
          ))) {
      this.save("accounts", {
        id: defaultFanqieAccountId,
        provider: "fanqie",
        name: "原番茄账号",
        dailyLimit: 3,
        authStatus: "not_connected",
        remoteSubject: null,
        scopes: [],
        providerBalance: null,
      });
    }
    this.providerTextService();
    recordStartup('studio-init', startupStartedAt);
  }
  get db() {
    return this.repo.db;
  }
  all(t: Table) {
    return this.repo.all(t);
  }
  get(t: Table, id: string) {
    return this.repo.get(t, id);
  }
  save(t: Table, row: Row) {
    return this.repo.save(t, row);
  }
  close() {
    if (this.closing) return;
    this.directory?.close();
    this.inbox?.stop();
    this.creative?.stop();
    this.music?.stop();
    this.closing = true;
    for (const u of this.repo.unitsNeedingRecovery())
      if (u.state === "COMMITTING") {
        u.state = "SUBMISSION_UNKNOWN";
        this.markUnknown(u.id);
        this.save("units", u);
      } else if (
        ["READY", "PREPARING", "UPLOADING", "UPLOADED", "RETRY_WAIT"].includes(
          u.state,
        )
      ) {
        u.previousState = u.state;
        u.state = "PAUSED";
        this.save("units", u);
      }
    this.repo.close();
  }
  recover() {
    for(const op of this.repo.operationsByKind('music','dispatching'))this.save('operations',{...op,state:'unknown',costState:'unknown',reasons:['INTERRUPTED_SUBMISSION']});
    for (const u of this.repo.unitsNeedingRecovery()) {
      if (u.state === "COMMITTING") {
        u.state = "SUBMISSION_UNKNOWN";
        this.markUnknown(u.id);
        this.save("units", u);
        this.exception("unit", u.id, "SUBMISSION_UNKNOWN", "unknown");
      } else if (
        ["READY", "UPLOADING", "UPLOADED", "RETRY_WAIT", "PREPARING"].includes(
          u.state,
        )
      ) {
        u.previousState = u.state;
        u.state = "PAUSED";
        this.save("units", u);
      }
    }
  }
  seed(artistId: string) {
    const series = this.save("series", {
      id: randomUUID(),
      title: "刚好是你",
      story: "相识 → 熟悉 → 告白；本地原创故事样本",
      workIds: [],
    });
    for (const [i, title] of ["那天刚好下雨", "顺路", "从今天起"].entries()) {
      const w = this.saveWork({
        title,
        artistId,
        story: [
          "雨天借伞，在街角第一次相识。",
          "下班后的顺路，变成默契的等待。",
          "把平常的陪伴，说成认真告白。",
        ][i],
        lyrics: [
          "雨落在屋檐\n你把伞倾向这边\n那一刻人潮忽然走远",
          "说是顺路的一段\n绕过了两个转弯\n没说出口的喜欢\n藏在晚安之前",
          "从今天起\n每个明天都留给你\n让普通的日子\n长成我们的四季",
        ][i],
        prompt: "本地原创歌词样本，未生成音频",
        parameters: {},
        seriesId: series.id,
        rights: "本地原创文字示例；音频、封面权益待导入",
        ai: "assisted",
      });
      series.workIds.push(w.id);
    }
    this.save("series", series);
  }
  async call(method: string, input: any = {}) {
    if(method.startsWith('planAlbums.'))return executePlanAlbums(this,method.slice('planAlbums.'.length),input);
    if(method==='planCenter.runDetail')return executePlanCenterRunDetail(this,input);
    if(isPlanMaterialFileAction(method))return executePlanMaterialFileAction(this,method,input);
    if(method==='work.selectAudioVersion')return selectPublicationAudioWithVerifiedAssets(this,input);
    if(method==='work.selectAsset')return selectWorkAsset(this,input);
    if(isLyricFileMethod(method))return this.lyricService().fileAction(method,input);
    if(method.startsWith('planCenter.'))return executePlanCenter(this,method,input);
    const v: any = validate(method, input);
    if (method.startsWith("lyricStyles.")) return lyricStylesAction(this, method, v);
    if(method.startsWith('publicationTasks.'))return callPublicationTasks(this,method,v);
    if (method.startsWith("lyricWriting.") && this.mode !== "production") throw Error("PRODUCTION_REQUIRED");
    if(method.startsWith('accountIdentity.'))return this.accountIdentityService().execute(method.slice('accountIdentity.'.length),v);
    if(method.startsWith('directoryTasks.')){
      const controller=this.directoryTasks(),action=method.slice('directoryTasks.'.length);
      if(action==='status')return controller.status();
      if(action==='save')return controller.save(v);
      if(action==='pause')return controller.pause(v);
      if(action==='resume')return controller.resume(v);
      if(action==='scanNow')return controller.scanNow(v);
      if(action==='stop')return controller.stop(v);
      throw Error('METHOD_NOT_ALLOWED');
    }
    if(method.startsWith('publish.')&&v.id&&['batches','units'].some(table=>this.repo.maybe(table as 'batches'|'units',v.id)?.kind==='tme_uia'))throw Error('TME_SPECIALIZED_CHANNEL_REQUIRED');
    switch (method) {
      case 'generationConfig.read': return readGenerationConfig(this.repo);
      case 'downloadArchive.read': return readDownloadArchive(this.repo);
      case 'downloadArchive.setAccount': return setDownloadAccount(this.repo,v);
      case 'downloadArchive.clearDirectory': return setDownloadDirectory(this.repo,{ ...v, root: null });
      case 'migu.templates.list': return listMiguTemplates(this.repo, v);
      case 'migu.templates.save': return saveMiguTemplate(this.repo, v);
      case 'migu.templates.delete': return deleteMiguTemplate(this.repo, v);
      case "qishui.studio.settings": return qishuiStudioSettings(this.repo, v.accountId);
      case "qishui.studio.save": return saveQishuiStudioSettings(this.repo, v);
      case "qishui.studio.styles.list": return listQishuiStyles(this.repo, v.accountId);
      case "qishui.studio.styles.save": return saveQishuiStyle(this.repo, v);
      case "qishui.studio.generated.list": return listQishuiStudioGeneratedCandidates(this.repo, v.accountId);
      case 'generationConfig.save': return saveGenerationConfig(this.repo,v);
      case "promptLibrary.list": return listPrompts(this.repo, v.query);
      case "promptLibrary.get": return getPrompt(this.repo, v.id);
      case "promptLibrary.save": return savePrompt(this.repo, v, this.now());
      case "promptLibrary.delete": return deletePrompt(this.repo, v);
      case "promptLibrary.blueprints.read": return readLyricBlueprintSettings(this.repo, v.id);
      case "promptLibrary.blueprints.save": return saveLyricBlueprintSettings(this.repo, v);
      case "lyricWriting.start": return this.lyricWritingService().start(v);
      case "lyricWriting.startInspiration": return this.lyricWritingService().startInspiration(v);
      case "lyricWriting.startMigu": return this.lyricWritingService().startMigu(v);
      case "lyricWriting.startQishui": return this.lyricWritingService().startQishui(v);
      case "lyricWriting.list": return this.lyricWritingService().list(
        v.limit !== undefined || v.cursor !== undefined ? v : undefined);
      case "lyricWriting.read": return this.lyricWritingService().read(v.id);
      case "lyricWriting.stop": return this.lyricWritingService().stop(v.id);
      case "lyricWriting.retryTitle": return this.lyricWritingService().retryTitle(v);
      case "accountLocalArtist.list": return listAccountLocalArtists(this.repo, v.accountId);
      case "accountLocalArtist.read": return this.repo.maybe("accountLocalArtists", v.id) ?? null;
      case "accountLocalArtist.save": {
        if (v.defaults.generateCover === false || v.defaults.coverAssetId) {
          if (v.defaults.coverResolution === undefined && v.defaults.coverAssetId) throw Error("PUBLICATION_COVER_RESOLUTION");
          assertPublicationCoverAsset(this.repo, v.defaults.coverAssetId, v.defaults.coverResolution);
        }
        return saveAccountLocalArtist(this.repo, v);
      }
      case "publicationCover.uploadChunk": return uploadPublicationCoverChunk(this, v);
      case "accountLocalArtist.assign": return assignAccountLocalArtist(this.repo, v);
      case "accountLocalArtist.copy": return copyAccountLocalArtist(this.repo, v);
      case "accountLocalArtist.delete": return deleteAccountLocalArtist(this.repo, v.id, v.expected);
      case 'creationTasks.stage': return prepareCreationTask(this,v);
      case 'creationTasks.start': {
        const { plan } = startCreationTask(this,v);
        const task = this.planCenterService().listCreationTasks().find(row => row.planId === plan.id);
        if (!task) throw Error('NOT_FOUND');
        return task;
      }
      case 'creationTasks.taskStatus': return this.planCenterService().listCreationTasks();
      case 'creationTasks.checkReceipt': return requestPlanPuleRecovery(this,v.id);
      case 'platformConfig.list': return listPlatformConfigurations(this.repo);
      case 'platformConfig.save': return savePlatformConfiguration(this.repo,v.config,v.expectedRevision);
      case 'platformConfig.setAccount': return setPlatformDefaultAccount(this.repo,v.target,v.accountId,v.expectedRevision);
      case 'publish.selection.save': return savePublishSelection(this,v);
      case 'publish.metadata.save': return savePublicationMetadata(this,v);
      case 'publish.preview': return previewPublication(this,v);
      case 'publish.simple': return publishSimple(this,v);
      case 'publish.simple.requests.list': return listSimplePublicationRequests(this);
      case 'publish.simple.pendingTerms.list': return listPublicationPendingTerms(this);
      case 'tme.observations.record': return recordTmeObservation(this,v);
      case 'tme.observations.list': return listTmeObservations(this,v);
      case "run.forWork": return this.repo.runForWork(v.workId);
      case 'publication.payload': return publicationPayload(this,this.get('works',v.workId));
      case 'cover.request': return this.coverHandoff().request(v);
      case 'cover.generate': return requestImageCover(this,v);
      case 'cover.retryImage': return this.repo.transaction(()=>planCoverImage(this,'retryImage',v));
      case 'cover.retryZhipu': return this.repo.transaction(()=>planCoverImage(this,'retryZhipu',v));
      case 'cover.list': return this.coverHandoff().list(v.workId);
      case 'cover.watch': return watchCoverInbox(this,v.requestId);
      case 'cover.inboxStatus': return coverInboxStatus(this,v.workId).map(entry=>{
        const request=this.repo.maybe('settings','cover-request:'+entry.requestId)?.request;
        return {...entry,provider:request?.provider,modelId:request?.generationRoute?.modelId};
      });
      case 'tme.preview': return this.tmeDraftService().preview(v);
      case 'tme.prepare': return this.tmeDraftService().prepare(v);
      case 'tme.list': return this.tmeDraftService().list();
      case 'tme.batchPlan': return this.tmeDraftService().planBatch(v);
      case 'tme.batches': return {batches:this.tmeDraftService().batches(),units:this.tmeDraftService().batchUnits()};
      case 'tme.batchCancel': return this.tmeDraftService().updateBatch(v.id,{state:'TME_CANCELLED',cancelled:true});
      case "inbox.status":
        return this.inboxController().status(v.includeHistory);
        case "inbox.bridge.pause": return this.inboxController().setBridgeEnabled(false,v.expectedRevision);
        case "inbox.bridge.resume": return this.inboxController().setBridgeEnabled(true,v.expectedRevision);
      case "inbox.configure":
        return this.inboxController().configure(v);
      case "inbox.pause":
        return this.inboxController().disable();
      case "inbox.listCandidates": {
        const page = this.repo.textCandidatesPage(v);
        return {
          candidates: page.items,
          nextCursor: page.nextCursor,
          musicInput: selectedInboxMusicInput(this.repo),
        };
      }
      case "inbox.selectMusicInput":
        return selectInboxMusicInput(this.repo, v.candidateId);
      case "inbox.getReceipt": {
        const channelId = this.repo.maybe("settings", "inbox-channel")?.channel?.id;
        return channelId ? this.repo.inboxReceiptByBatch(channelId, v.batchId) : null;
      }
      case "dailyPlan.list": {
        const scheduler = this.dailyScheduler();
        return {
          plans: this.all("dailyPlans").map((p) => ({
            ...p,
            preview: scheduler.preview(p),
          })),
          occurrences: this.repo.latest("occurrences", 100),
          checkpoints: this.all("seriesCheckpoints"),
        };
      }
      case "dailyPlan.save":
        return this.dailyScheduler().save(v.plan, v.expectedRevision);
      case "dailyPlan.enable":
        return this.dailyScheduler().enable(v.id, v.expectedRevision);
      case "candidate.select":
        return selectCandidate(this.repo, v, (draft, candidate) => {
          const lyric=candidateLyricOrigin(candidate,draft);
          const w = this.saveWork({
            artistId: draft.artistId,
            title: draft.draft.title,
            story: draft.draft.storyBeat,
            lyrics: lyric.text,
            prompt: draft.pair.musicPrompt,
            parameters: {},
            seriesId: draft.seriesId ?? undefined,
            rights:
              candidate.source === "fixture"
                ? "本地原创诊断音与离线示例，非 AI 歌曲"
                : "授权依据待人工确认",
            ai: "unknown",
          },lyric.origin);
          this.save("works", {
            ...w,
            assets: { audio_A: candidate.assetId },
            assetHistory: [candidate.assetId],
            source: candidate.source,
          });
          return { id: w.id };
        });
      case "music.list": {
        const { draftId } = v as { draftId: string | null };
        return {
          operations: draftId ? this.repo.musicOperationsByDraft(draftId) : [],
          candidates: draftId ? this.repo.candidatesByDraft(draftId) : [],
        };
      }
      case "music.prepare": {
        const service = this.musicService(),
          op = service.prepare(v);
        if (op.state === "prepared")
          void service
            .submit(op.id)
            .then(() => service.reconcile(op.id))
            .catch(() => undefined);
        return op;
      }
      case "music.reconcile": {
        const service = this.musicService();
        void service.reconcile(v.id).catch(() => undefined);
        return { requested: true };
      }
      case "music.retryDownloads": {
        const service = this.musicService();
        service.retryDownloads(v.id);
        void service.reconcile(v.id).catch(() => undefined);
        return { requested: true };
      }
      case "conversation.list":
        return {
          sessions: this.all("creativeSessions"),
          turns: this.all("creativeTurns"),
          drafts: this.all("drafts"),
          evaluations: this.all("evaluations"),
          balance: this.creationService().balance(),
        };
      case "conversation.generate": {
        const service = this.creationService(),
          turn = service.begin(v);
        if (turn.state === "queued")
          void service.execute(turn.id).catch(() => undefined);
        return turn;
      }
      case "textConfig.list":
        return this.repo.settingsByPrefix("text-config:")
          .map((r) => r.config);
      case "configuration.setupStatus": {
        this.planCenterService(); // Complete the legacy migration before counting plans.
        const configuredTextProfiles = new Set(this.repo.settingsByPrefix("text-config:")
          .map(row => row.config).filter(config => config?.modelId).map(config => config.profileId));
        const profiles = listApiProfiles(this.repo).filter(profile => profile.kind === "text" &&
          profile.providerId !== "text_pending" && (profile.modelId || configuredTextProfiles.has(profile.id))).length;
        return { profiles, plans: this.repo.planCenterPlanCount() };
      }
      case "textConfig.save": {
        const profile = listApiProfiles(this.repo).find(
          (p) => p.id === v.config.profileId,
        );
        if (!profile || profile.kind !== "text")
          throw Error("TEXT_PROFILE_REQUIRED");
        if (
          ["deepseek", "codex_cli", "claude_code"].includes(profile.providerId)
        ) {
          if (v.config.adapterId !== profile.providerId)
            throw Error("TEXT_ADAPTER_MISMATCH");
          parseTextProviderProfile({
            providerId: profile.providerId,
            endpoint: v.config.endpoint,
            modelId: v.config.modelId,
            executionEnabled: v.config.executionEnabled,
          });
        }
        return this.repo.transaction(() => {
          const id = "text-config:" + profile.id,
            old = this.repo.maybe("settings", id);
          if (
            (old?.config.revision ?? 0) !== v.expectedRevision ||
            v.config.revision !== v.expectedRevision + 1
          )
            throw Error("REVISION_CONFLICT");
          this.save("settings", { id, config: v.config });
          return v.config;
        });
      }
      case "apiProfile.list":
        return listApiProfiles(this.repo);
      case "apiProfile.save":
        return saveApiProfile(this.repo, v);
      case "platformImage.prepareCredential":
        if (this.mode !== "production") throw Error("PRODUCTION_REQUIRED");
        return prepareImageCredentialProfile(this.repo, v);
      case "platformImage.setDefault":
        if (this.mode !== "production") throw Error("PRODUCTION_REQUIRED");
        return setDefaultImageProfile(this.repo, v);
      case "snapshot":
        return this.snapshot();
      case "snapshot.workspace":
        return this.snapshotWorkspace();
      case "snapshot.revision":
        return this.snapshotRevision(v.scope);
      case "work.read":
        return this.get("works", v.id);
      case "works.readMany":
        return this.repo.byIds("works", v.ids);
      case "works.page":
        return this.repo.workPage({ limit: v.limit, before: v.cursor, artistId: v.artistId, query: v.query, audioOnly: v.audioOnly });
      case "works.summary":
        return this.repo.workSummary();
      case "assets.readMany":
        return this.repo.assetsByIds(v.ids).map((asset) => this.publicAsset(asset));
      case "assets.page": {
        const page = this.repo.assetsPage({ kind: v.kind, limit: v.limit, before: v.cursor });
        return { ...page, items: page.items.map((asset) => this.publicAsset(asset)) };
      }
      case "bindings.forArtist":
        return this.repo.bindingsForArtist(v.artistId);
      case "revisions.forWork":
        return this.repo.revisionsForWork(v.workId);
      case "series.list":
        return this.all("series");
      case "series.page":
        return this.repo.seriesPage(v.limit, v.cursor);
      case "exceptions.summary":
        return this.repo.unresolvedExceptionSummary();
      case "publicationDiagnostics.read": {
        const batches = this.repo.latest("batches", 200).filter((batch) => batch.kind !== "tme_uia");
        const exceptions = this.repo.unresolvedExceptions(200);
        const exceptionSummary = this.repo.unresolvedExceptionSummary();
        const batchUnits = v.batchId ? this.repo.rowsForBatch("units", v.batchId) : [];
        const exceptionUnitIds = exceptions.filter((exception) => exception.kind === "unit").map((exception) => exception.entityId);
        const unitsById = this.repo.byIds("units", exceptionUnitIds);
        const unitMap = new Map([...batchUnits, ...unitsById].map((unit) => [unit.id, unit]));
        const runIds = exceptions.filter((exception) => exception.kind !== "unit").map((exception) => exception.entityId);
        return {
          batches,
          units: [...unitMap.values()],
          targets: v.batchId ? this.repo.rowsForBatch("targets", v.batchId) : [],
          exceptions,
          exceptionRuns: this.repo.byIds("runs", runIds),
          exceptionCount: exceptionSummary.total,
        };
      }
      case "publicationPipeline.byWorks":
        return this.mode === "production" ? unifiedPublicationService(this).listByWorks(v.workIds) : [];
      case "publicationPipeline.byIds":
        return this.mode === "production" ? unifiedPublicationService(this).listByIds(v.ids) : [];
      case "publish.history":
        return readPublicationHistory(this, v);
      case "publish.history.export":
        return exportPublicationHistory(this, v);
      case "artist.save": return this.repo.transaction(() => {
        const old = v.id ? this.get("artists", v.id) : null;
        if (old?.accountLocalArtist) throw Error("USE_ACCOUNT_LOCAL_ARTIST");
        if (old && v.expected !== old.revision)
          throw Error("REVISION_CONFLICT");
        const name = v.name ?? old?.name ?? (v.profile ? artistNameFromSinger(v.profile.singer) : null);
        if (!name) throw Error("ARTIST_NAME_REQUIRED");
        if (v.promptTemplateId && !this.repo.maybe("promptTemplates", v.promptTemplateId))
          throw Error("ARTIST_PROMPT_NOT_FOUND");
        const a = this.save("artists", {
          ...old,
          ...v,
          name,
          id: v.id || randomUUID(),
          revision: (old?.revision || 0) + 1,
        });
        this.repo.audit("artist.save", a.id);
        return a;
      });
      case "artist.delete":
        return deleteLocalArtist(this.repo, v.id, v.expected);
      case "account.save": return this.savePlatformAccount(v);
      case "account.delete":
        if (this.repo.maybe("accounts", v.accountId)?.provider !== "doubao_web")
          return deletePlatformAccount(this.repo, v.accountId);
        return this.repo.transaction(() => {
          const jobs = this.doubaoLyricsService();
          for (const ticket of jobs.ready()) if (ticket.accountId === v.accountId) jobs.stop(ticket);
          return deletePlatformAccount(this.repo, v.accountId);
        });
      case "binding.save": {
        this.get("artists", v.artistId);
        const account = this.get("accounts", v.accountId);
        const allowed: Record<string, string[]> = { tme: ["qqmusic", "kugou"] };
        if (
          v.targets.some(
            (x: string) =>
              !(allowed[account.provider] || [account.provider]).includes(x),
          )
        )
          throw Error("TARGET_ACCOUNT_MISMATCH");
        const targets = [...new Set<string>(v.targets)].sort();
        const existing = this.repo.bindingsForAccountAndArtist(account.id, v.artistId).find(binding =>
          binding.status !== "revoked" &&
          JSON.stringify([...new Set<string>(binding.targets)].sort()) === JSON.stringify(targets),
        );
        if (existing) return existing;
        return this.save("bindings", {
          ...v, targets,
          id: randomUUID(),
          revision: 1,
          status: this.mode === "simulation" ? "simulation" : "local_only",
          operations: ["prepare"],
        });
      }
      case "binding.revoke": {
        const b = this.get("bindings", v.id);
        b.status = "revoked";
        b.revision++;
        this.save("bindings", b);
        for (const u of this.repo.unitsForBindingRevocation(b.id)) {
          u.state = "BLOCKED";
          u.reason = "BINDING_REVOKED";
          this.save("units", u);
        }
        return b;
      }
      case "work.save":
        return this.saveWork(v);
      case 'materials.list':return this.materialWorkbench().list();
      case 'materials.scan':
      case 'materials.previewScan':return this.materialWorkbench().previewScan(v);
      case 'materials.updatePreview':return this.materialWorkbench().updatePreview(v);
      case 'materials.confirmImport':return this.materialWorkbench().confirmImport(v);
      case 'materials.enqueue':{
        this.get('artists',v.artistId);
        const snapshot=this.materialWorkbench().enqueue(v);
        for(const job of snapshot.jobs.filter(j=>j.requestId===v.requestId))if(!this.repo.maybe('settings','material-job-artist:'+job.id))this.save('settings',{id:'material-job-artist:'+job.id,value:this.get('artists',v.artistId)});
        return snapshot;
      }
      case 'materials.pause':return this.materialWorkbench().pause();
      case 'materials.resume':return this.materialWorkbench().resume();
      case 'materials.retry':return this.materialWorkbench().retry(v);
      case 'materials.reconcile':return this.materialWorkbench().reconcile(v);
      case 'materials.selectVersion':{
        const service=this.materialWorkbench(),material=service.list().materials.find(m=>m.id===v.materialId),version=material?.versions.find(x=>x.id===v.versionId);
        if(!version)throw Error('MATERIAL_VERSION_NOT_FOUND');
        const work=this.get('works',version.workId);
        selectPublicationAudio(this,{workId:work.id,expectedRevision:work.revision,version:version.version});
        return service.selectVersion(v);
      }
      case "work.version": {
        const w = this.get("works", v.id);
        const r = this.save("revisions", {
          ...w,
          id: randomUUID(),
          workId: w.id,
          revisionId: w.id,
          createdAt: this.now().toISOString(),
        });
        this.repo.audit("work.version", w.id, { revisionId: r.id });
        return r;
      }
      case "series.save": {
        for (const id of v.workIds) this.get("works", id);
        const row = { ...v, id: v.id || randomUUID() };
        this.save("series", row);
        for (const id of v.workIds) {
          const w = this.get("works", id);
          w.seriesId = row.id;
          this.save("works", w);
        }
        return row;
      }
      case "run.confirm":
        return this.confirmRun(v.id, v.step);
      case "plan.save":
        return this.savePlan(v);
      case "plan.toggle": {
        if(isLegacyOwned(this.repo,'plans',v.id))throw Error('PLAN_CENTER_OWNS_SCHEDULE');
        const p = this.get("plans", v.id);
        p.enabled = v.enabled;
        this.save("plans", p);
        return p;
      }
      case "plan.preview":
        return this.preview(this.get("plans", v.id));
      case "plan.run": {
        if(isLegacyOwned(this.repo,'plans',v.id))throw Error('PLAN_CENTER_OWNS_SCHEDULE');
        return this.startLegacyPlan(v.id);
      }
      case "budget.save":
        return this.save("settings", { id: "budget", ...v });
      case "publish.quick":
        return publishing.quick(this, v);
      case "publish.plan":
        return publishing.plan(this, v);
      case "publish.approve":
        return publishing.approve(this, v);
      case "publish.start":
        return publishing.start(this, v.id);
      case "publish.retry":
        return publishing.retry(this, v.id);
      case "publish.pause":
        return publishing.pause(this, v.id);
      case "publish.cancel":
        return publishing.cancel(this, v.id);
      case "publish.reconcile":
        return publishing.reconcile(this, v.id);
      case "publish.revalidate":
        return publishing.revalidate(this, v.id);
      case "publish.recordManual":
        return publishing.recordManual(this, v);
      case "publish.simulateFault":
        return publishing.setFault(this, v.id, v.kind);
      case "exception.retry": {
        const e = this.get("exceptions", v.id);
        if (e.kind === "unit") return publishing.retryUnit(this, e.entityId);
        if (e.kind === "run") {
          const r = this.get("runs", e.entityId);
          if (r.state === "unknown") throw Error("RECONCILE_FIRST");
          this.refreshRunForWork(r.workId);
          return this.get("runs", r.id);
        }
        throw Error("RETRY_UNSAFE");
      }
      case "cover.task": {
        const w = this.get("works", v.workId);
        const artist = readMiguWorkScope(this.repo, w) ? undefined : this.get("artists", w.artistId).name;
        const artistLine = artist ? `艺名：${artist}\n` : "";
        return {
          text: `Codex 封面协作任务\n歌名：${w.title}\n${artistLine}故事：${w.story}\n歌词：${w.lyrics}\n曲风：${w.config.genre}\n封面风格：${w.config.coverStyle}\n补充：${v.brief}\n请生成无文字方形母版，保留${artist ? "歌名/艺名" : "歌名"}排版留白。避免他人商标/受保护角色。输出PNG并记录生成来源。\n生成后由用户导入本应用；本应用没有内置免费Codex图像API。`,
        };
      }
      case "video.prepare":
        return assets.prepareVideo(this, v.workId, v.recordingSlot);
      case "goal.complete": {
        const run = this.repo.firstRunForWork(v.workId);
        if (run) {
          if (v.planId && v.planId !== run.planId) throw Error("PLAN_SCOPE");
          return this.confirmRun(run.id, "finished");
        }
        return this.complete(v.workId, v.planId);
      }
      default:
        throw Error("METHOD_NOT_ALLOWED");
    }
  }
  /** Keeps the full snapshot contract for callers that inspect submission balances. */
  snapshot() {
    return this.buildSnapshot(true);
  }
  /** Workspace views read submission quotas on demand, not on every refresh. */
  snapshotWorkspace() {
    return this.buildSnapshot(false);
  }
  private buildSnapshot(includeSubmissions: boolean) {
    const today = this.now().toISOString().slice(0, 10);
    const budget = this.get("settings", "budget");
    const cost = this.ensureBucket(
        "cost",
        "workspace",
        today,
        budget.costLimit,
      ),
      candidate = this.ensureBucket(
        "candidate",
        "workspace",
        today,
        budget.candidateLimit,
      );
    const [costBalance, candidateBalance, ...submissionBalances] = resources.balances(this, [
      cost, candidate, ...(includeSubmissions ? this.repo.submissionBuckets() : []),
    ]);
    return {
      mode: this.mode,
      platformConfigurations: listPlatformConfigurations(this.repo),
      platformWorkflow: { nodes: workflowNodesCatalog, profiles: listApiProfiles(this.repo), defaults: readGenerationConfig(this.repo).roles },
      fanqieCapabilities,
      publishSelection: publishSelection(this),
      accountLocalArtists: listAccountLocalArtists(this.repo),
      artists: this.all("artists"),
      accounts: this.all("accounts"),
      resources: {
        cost: costBalance,
        candidate: candidateBalance,
        submissions: submissionBalances,
        finished: this.repo.activeCompletionCount(),
      },
      budget,
      capabilities: {
        generation: "manual_import",
        cover: "codex_handoff",
        publishing: "manual_materials",
      },
      tools: {
        ffmpeg: fs.existsSync(assets.ffmpeg),
        ffprobe: fs.existsSync(assets.ffprobe),
      },
      externalRequests: this.externalRequests,
      revisionToken: this.snapshotRevision(),
    };
  }
  private publicAsset(asset: Row) {
    return {
      ...asset,
      metadata: asset.kind === "image"
        ? { width: asset.metadata?.width, height: asset.metadata?.height }
        : { duration: asset.metadata?.format?.duration },
    };
  }
  snapshotRevision(scope?: 'plan' | 'task') {
    const version = scope ? this.repo.centerChangeVersion(scope) : this.repo.changeVersion();
    return `${version}:${Math.floor(this.now().getTime() / 60_000)}`;
  }
  saveWork(v: any, lyricOrigin?:LyricOrigin, planScope?: PlanWorkScope) {
    const old = v.id ? this.get("works", v.id) : null;
    if (old && v.expected !== old.revision) throw Error("REVISION_CONFLICT");
    const existingMigu = old && readMiguWorkScope(this.repo, old);
    const scope = existingMigu || planScope;
    const origin = scope && miguWorkOrigin(scope);
    const migu = origin && scope?.run.snapshot.workflowSnapshot?.miguCreation;
    if (origin && (v.artistId || (!existingMigu && (old || planScope?.item.workId)))) throw Error("PLAN_WORK_SCOPE");
    const miguParameters = migu ? {
      ...v.parameters, genre: migu.genres.join("、"), language: migu.language,
      ...(migu.coverResolution !== undefined && { coverResolution: migu.coverResolution }),
      voice: migu.instrumental ? "instrumental" : v.parameters?.voice ?? baseDefaults.voice,
    } : undefined;
    const artist = migu ? undefined : this.get("artists", v.artistId);
    const config = defaultsSchema.parse({
      ...(artist?.defaults ?? baseDefaults),
      ...(miguParameters ?? v.parameters),
    });
    const w = {
      ...old,
      ...v,
      ...(migu && { artistId: null, miguCreation: origin, parameters: miguParameters }),
      id: v.id || randomUUID(),
      revision: (old?.revision || 0) + 1,
      assets: old?.assets || {},
      assetHistory: old?.assetHistory || [],
      config,
      configHash: hash(config),
      defaultsRevision: migu?.templateRevision ?? artist?.revision,
      createdAt: old?.createdAt || this.now().toISOString(),
      updatedAt: this.now().toISOString(),
    };
    delete w.expected;
    this.repo.transaction(() => {
      if(!old||old.lyrics!==w.lyrics||!w.lyricsVersionId)this.lyricService().record(w,lyricOrigin??{kind:'manual'});
      if (old)
        this.save("revisions", { ...old, id: randomUUID(), workId: old.id });
      this.save("works", w);
      this.repo.audit("work.save", w.id, { revision: w.revision });
    });
    return w;
  }
  checkBinding(
    id: string,
    artistId: string,
    accountId: string,
    target: string,
  ) {
    const b = this.get("bindings", id);
    if (
      b.artistId !== artistId ||
      b.accountId !== accountId ||
      b.status === "revoked" ||
      !b.targets.includes(target)
    )
      throw Error("BINDING_SCOPE");
    this.get("accounts", accountId);
    return true;
  }
  startLegacyPlan(planId: string, date?: string) {
    const p = this.get("plans", planId);
    const artist = this.get("artists", p.artistId);
    const config = defaultsSchema.parse({ ...artist.defaults, ...p.overrides });
    const lyrics = `[主歌]\n${p.story.slice(0, 100) || "把今天的心事，轻轻写进晚风"}\n走过熟悉街角，记得你微笑\n\n[副歌]\n如果这一刻能慢一点\n让我把喜欢写成明天\n`;
    const prompt = `旧计划草稿 · ${config.genre}；${config.language}；${config.voice}；${config.mood}；BPM参考${config.bpmMin}–${config.bpmMax}；时长参考${config.duration}秒。故事：${p.story}`;
    const w = this.saveWork({
      title: p.title,
      artistId: artist.id,
      story: p.story,
      lyrics,
      prompt,
      parameters: p.overrides || {},
      rights: "待确认原创/生成来源与商用依据",
      ai: "unknown",
    });
    const run = this.save("runs", {
      id: randomUUID(),
      planId: p.id,
      date: date || null,
      slot: date ? "daily" : null,
      planRevision: p.revision,
      workId: w.id,
      artistId: artist.id,
      config,
      configHash: hash(config),
      defaultsRevision: artist.revision,
      checkpoints: p.checkpoints,
      state:
        p.checkpoints.lyrics === "manual"
          ? "waiting_confirmation"
          : "waiting_external",
      step: p.checkpoints.lyrics === "manual" ? "lyrics" : "generation",
      createdAt: this.now().toISOString(),
    });
    for (const name of [
      "lyrics",
      "generation",
      "candidate",
      "cover",
      "finished",
      "publish",
    ])
      this.save("steps", {
        id: randomUUID(),
        runId: run.id,
        name,
        state:
          name === "lyrics"
            ? run.step === "lyrics"
              ? "waiting_confirmation"
              : "succeeded"
            : name === "generation"
              ? run.step === "generation"
                ? "waiting_external"
                : "pending"
              : "pending",
        inputHash: hash({ config, story: p.story }),
        outputRefs: name === "lyrics" ? [w.id] : [],
        cost: 0,
        source: "local",
        operationKey: `${run.id}:${name}`,
      });
    this.exception("run", run.id, "GENERATION_MANUAL_IMPORT", "not_applicable");
    this.repo.audit("plan.run", run.id, {
      source: date ? "scheduled" : "manual",
    });
    return run;
  }

  legacyRunMayComplete(work: Row) {
    return !!hasLegacyCompletionDetails(work) && this.repo.runsByWork(work.id, true).some(run => {
      const steps = this.repo.stepsByRunId(run.id);
      return steps.some(step => step.name === "lyrics" && step.state === "succeeded") &&
        legacyManualCheckpoints.every(name => !legacyCheckpointNeedsConfirmation(run, steps, name));
    });
  }

  refreshRunForWork(workId: string, verifyAsset?: (id: string) => void) {
    const w = this.get("works", workId);
    for (const r of this.repo.runsByWork(workId, true)) {
      const steps = this.repo.stepsByRunId(r.id);
      const step = (name: string) => steps.find((x) => x.name === name)!;
      const finish = (name: string, outputs: string[] = []) => {
        const row = step(name);
        if (
          row.state !== "succeeded" ||
          JSON.stringify(row.outputRefs) !== JSON.stringify(outputs)
        ) {
          row.state = "succeeded";
          row.outputRefs = outputs;
          this.save("steps", row);
        }
      };
      const wait = (name: string, state: string) => {
        r.step = name;
        r.state = state;
        const row = step(name);
        row.state = state;
        this.save("steps", row);
        this.save("runs", r);
      };
      if (step("lyrics").state !== "succeeded") {
        wait("lyrics", "waiting_confirmation");
        continue;
      }
      if (!w.assets.audio_A) {
        wait("generation", "waiting_external");
        continue;
      }
      finish("generation", [w.assets.audio_A]);
      for (const e of this.repo.exceptionsByEntityCode(r.id, "GENERATION_MANUAL_IMPORT"))
        this.save("exceptions", { ...e, state: "resolved" });
      if (legacyCheckpointNeedsConfirmation(r, steps, "candidate")) {
        wait("candidate", "waiting_confirmation");
        continue;
      }
      finish("candidate", [w.assets.audio_A]);
      if (!w.assets.cover) {
        wait("cover", "waiting_external");
        continue;
      }
      if (legacyCheckpointNeedsConfirmation(r, steps, "cover")) {
        wait("cover", "waiting_confirmation");
        continue;
      }
      finish("cover", [w.assets.cover]);
      if (legacyCheckpointNeedsConfirmation(r, steps, "finished")) {
        wait("finished", "waiting_confirmation");
        continue;
      }
      try {
        this.complete(w.id, r.planId, verifyAsset);
        finish("finished", [w.id]);
        r.state = "succeeded";
        r.step = "publish";
        this.save("runs", r);
      } catch {
        wait("finished", "waiting_confirmation");
      }
    }
  }
  confirmRun(id: string, name: string) {
    const r = this.get("runs", id);
    if (r.step !== name || r.state !== "waiting_confirmation")
      throw Error("CHECKPOINT_MISMATCH");
    if (name === "finished") this.complete(r.workId, r.planId);
    const step = this.repo.stepsByRunId(id).find((x) => x.name === name);
    if (!step) throw Error("STEP_MISSING");
    const work = this.get("works", r.workId);
    const outputs =
      name === "candidate"
        ? [work.assets.audio_A]
        : name === "cover"
          ? [work.assets.cover]
          : [work.id];
    this.save("steps", { ...step, state: "succeeded", outputRefs: outputs });
    this.refreshRunForWork(r.workId);
    return this.get("runs", id);
  }

  complete(workId: string, planId?: string, verifyAsset: (id: string) => void = id => { this.locate(id); }) {
    const w = this.get("works", workId),
      run = this.repo.firstRunForWork(workId),
      effectivePlan = planId || run?.planId;
    let goalDate = this.now().toISOString().slice(0, 10);
    if (effectivePlan) {
      const p = this.get("plans", effectivePlan);
      if (p.artistId !== w.artistId || !run || run.planId !== p.id)
        throw Error("PLAN_SCOPE");
      goalDate =
        run.date ||
        DateTime.fromJSDate(this.now(), { zone: p.timezone }).toISODate()!;
    }
    if (run) {
      if (run.artistId !== w.artistId) throw Error("ARTIST_RUN_MISMATCH");
      const steps = this.repo.stepsByRunId(run.id);
      for (const name of ["lyrics", "generation", "candidate", "cover"])
        if (steps.find((x) => x.name === name)?.state !== "succeeded")
          throw Error("CHECKPOINT_REQUIRED");
      for (const [name, id] of [
        ["candidate", w.assets.audio_A],
        ["cover", w.assets.cover],
      ])
        if (!steps.find((x) => x.name === name)?.outputRefs?.includes(id))
          throw Error("CHECKPOINT_STALE");
    }
    if (
      !w.assets.audio_A ||
      !w.assets.cover ||
      !hasLegacyCompletionDetails(w)
    )
      throw Error("FINISHED_REQUIREMENTS");
    verifyAsset(w.assets.audio_A);
    verifyAsset(w.assets.cover);
    const key = effectivePlan || "manual",
      old = this.repo.completionForWorkPlan(workId, key);
    if (old) return old;
    return this.save("completions", {
      id: randomUUID(),
      workId,
      planKey: key,
      date: goalDate,
      revision: w.revision,
      active: true,
      at: this.now().toISOString(),
    });
  }
  savePlan(v: any) {
    assertLegacyScheduleEditable(this.repo,'plans',v.id);
    if (!DateTime.now().setZone(v.timezone).isValid)
      throw Error("TIMEZONE_INVALID");
    const [h, m] = v.time.split(":").map(Number);
    if (h > 23 || m > 59) throw Error("TIME_INVALID");
    const a = this.get("artists", v.artistId);
    defaultsSchema.parse({ ...a.defaults, ...v.overrides });
    const old = v.id ? this.get("plans", v.id) : null;
    const p = this.save("plans", {
      ...v,
      id: v.id || randomUUID(),
      revision: (old?.revision || 0) + 1,
      createdAt: old?.createdAt || this.now().toISOString(),
    });
    this.repo.audit("plan.save", p.id);
    return p;
  }
  resolveSchedule(date: string, time: string, zone: string) {
    const start = DateTime.fromISO(date, { zone }).startOf("day").toUTC();
    const target = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    for (let i = 0; i < 26 * 60; i++) {
      const utc = start.plus({ minutes: i }),
        local = utc.setZone(zone);
      if (local.toISODate() !== date) continue;
      if (local.hour * 60 + local.minute >= target) return utc.toISO()!;
    }
    throw Error("SCHEDULE_INVALID");
  }
  preview(p: any) {
    const now = DateTime.fromJSDate(this.now(), { zone: p.timezone });
    const list: string[] = [];
    for (let n = 0; n < 5 && list.length < 3; n++) {
      const date = now.plus({ days: n }).toISODate()!;
      const at = this.resolveSchedule(date, p.time, p.timezone);
      if (new Date(at) > this.now()) list.push(at);
    }
    return list;
  }
  private async measureTickPhase<T>(phase: string, work: () => T | Promise<T>): Promise<T> {
    const startedAt = performance.now();
    if (this.tracingColdTick) this.recordCorePerformance({kind:'tick-phase',label:`${phase}.start`,durationMs:0});
    try { return await work(); }
    finally {
      const durationMs = performance.now() - startedAt;
      if (this.tracingColdTick) this.recordCorePerformance({kind:'tick-phase',label:`${phase}.end`,durationMs});
      if (durationMs >= 100) this.recordCorePerformance({kind:'tick-phase',label:phase,durationMs});
    }
  }
  async tick(archiveCheckpoint?: Parameters<typeof tickPlanCenter>[1], startCoverInboxScan?: () => void, startInboxScan?: () => void) {
    this.tracingColdTick = this.traceColdTick && !this.coldTickTraced;
    this.coldTickTraced = true;
    try {
    await this.measureTickPhase('planCenter', () => tickPlanCenter(this, archiveCheckpoint));
    await this.measureTickPhase('publicationTasks', () => tickPublicationTasks(this));
    if(this.mode==='production')await this.measureTickPhase('productionFlow', () => this.productionFlowService().tick());
    if (Date.now() - this.inboxTickAt >= 5000) {
      this.inboxTickAt = Date.now();
      if (startCoverInboxScan) startCoverInboxScan();
      else await this.measureTickPhase('coverInbox.scan', () => scanCoverInbox(this));
      if (startInboxScan) startInboxScan();
      else await this.measureTickPhase('inbox.scan', () => this.scanInbox());
    }
    await this.measureTickPhase('dailyScheduler', () => this.dailyScheduler().tick());
    const music=this.music;
    if (music) await this.measureTickPhase('music.reconcile', () => {
      for (const state of ["accepted", "polling"])
        for (const op of this.repo.operationsByKind("music", state))
        void music.reconcile(op.id).catch(() => undefined);
    });
    const now = this.now(),
      from = this.lastTick;
    this.lastTick = now;
    if (now.getTime() - from.getTime() <= 90000 && now >= from) await this.measureTickPhase('legacySchedule', () => {
      const duePlans = this.repo.enabledLegacySchedulePlans().filter((p) => !isLegacyOwned(this.repo,'plans',p.id)).flatMap(p => {
        const date = DateTime.fromJSDate(now, {
          zone: p.timezone,
        }).toISODate()!;
        const due = new Date(this.resolveSchedule(date, p.time, p.timezone));
        return due > from && due <= now ? [{ plan: p, date }] : [];
      });
      for (const { plan, date } of duePlans) {
        const runStatus = this.repo.legacyScheduleRunStatus(plan.id, date);
        if (!runStatus.scheduled && !runStatus.active) {
          this.repo.transaction(() => this.startLegacyPlan(plan.id, date));
        }
      }
    });
    await this.measureTickPhase('publishing', () => publishing.tick(this));
    } finally { this.tracingColdTick = false; }
  }
  exception(
    kind: string,
    entityId: string,
    code: string,
    remoteOutcome: string,
  ) {
    const exists = this.repo.activeExceptionForScope(kind, entityId, code);
    if (exists) return exists;
    return this.save("exceptions", {
      id: randomUUID(),
      kind,
      entityId,
      code,
      remoteOutcome,
      state: "open",
      at: this.now().toISOString(),
      source: this.mode === "simulation" ? "simulation" : "local",
    });
  }
  ensureBucket(
    kind: string,
    scope: string,
    date: string,
    limit: number,
    zone?: string,
  ) {
    return resources.ensureBucket(this, kind, scope, date, limit, zone);
  }
  balance(id: string) {
    return resources.balance(this, id);
  }
  reserve(op: string, r: { id: string; amount: number }[]) {
    return resources.reserve(this, op, r);
  }
  settle(op: string, event: string) {
    return resources.settle(this, op, event);
  }
  release(op: string, evidence: string) {
    return resources.release(this, op, evidence);
  }
  markUnknown(op: string) {
    return resources.markUnknown(this, op);
  }
  rollover(op: string) {
    return resources.rollover(this, op);
  }
  async importFile(source: string, role: string, workId?: string, beforePersist?:()=>void) {
    if(workId&&isCoverAssetRole(role)&&assertPlanCoverWork(this,workId))throw Error('COVER_HANDOFF_REQUIRED');
    return assets.importFile(this, source, role, workId,beforePersist);
  }
  locate(id: string) {
    return assets.locate(this, id);
  }
  backup(destination: string, control?: Parameters<typeof archives.backup>[2]) {
    return archives.backup(this, destination, control);
  }
  restore(source: string, control?: Parameters<typeof archives.restore>[2]) {
    return archives.restore(this, source, { ...control, beforeSwap: () => {
      control?.beforeSwap?.();
      this.directory?.close();
      this.inbox?.stop();
      this.creative?.stop();
      this.music?.stop();
      this.creative = undefined;
      this.music = undefined;
      this.daily = undefined;
      this.inbox = undefined;
      this.directory = undefined;
      this.providerText = undefined;
      this.lyricWriting = undefined;
    } });
  }
}
