import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { BrowserContext, Frame, Page } from "playwright-core";
import {
  assertFanqieDownloadFile, assertFanqieDownloadTrack,
  type FanqieDownloadArchive, type FanqieDownloadScanDiagnostics, type FanqieDownloadScope, type FanqieDownloadTrack,
} from "../../core/fanqie-downloads";
import { digest } from "../../core/assets";
import { FanqieDownloadCleanupQueue, hasPendingFanqieCleanup } from "../../core/fanqie-download-cleanup";
import { isDownloadFolderPart, songDownloadCollisionStem } from "../../core/download-filenames";
import { verifyFanqieMaterials } from "../../core/fanqie";
import { fanqieOrigin, type FanqieAuthorizationPreference, type FanqieInput } from "../../shared/fanqie";
import { checkFanqieNewUpload, fanqieCatalogPath, fanqieTitleKey, type FanqieCatalog, type FanqieCatalogQuery, type FanqieCatalogRow } from "../../shared/fanqie-catalog";
import {
  defaultFanqieDirectoryPreferences, defaultFanqieDirectoryRelease, fanqieRecycledRejectionIssue,
  isFanqieDownloadActive, isFanqieDownloadItemSettled, isFanqieRecycledRejection,
  type FanqieDirectoryPreferences, type FanqieDownloadBatch, type FanqieDownloadBatchItem,
  type FanqieDownloadPreview, type FanqieDownloadSong, type FanqieSignatureStage,
  type ContractSmsSnapshot,
} from "../../shared/fanqie-downloads";
import { isOfficialSignInRoute, scopedDirectory } from "../browser-accounts";
import { navigatePlatformPage } from "../browser-navigation";
import { withBrowserStepLog } from "../browser-step-log";
import { fanqieRosterNameKey } from "./artist-creation";
import { authorizeFanqieRecords } from "./authorize-records";
import { FanqieCatalogSession, fanqieCatalogError } from "./catalog-session";
import { fanqieHomeUrl, fanqiePublishWorksUrl, fanqieUploadFormUrl as formUrl, openFanqieDirectoryWindow } from "./directory-page";
import { executeFanqieDirectoryForm, type FanqieDirectorySong } from "./directory-form";
import { fanqieContractUrl, isFanqieAuthorizationPage, readFanqieSigningPage, verificationErrors, isVerificationError, type FanqieExistingSigningPage } from "./directory-signature";
import { fanqieBrowserFailureCode } from "./browser-errors";
import { ContractSigningMachine, signingFailureIssues } from "./contract-signing";
import { FanqieDirectoryTrace, type FanqieDirectoryTracePort } from "./directory-trace";
import { prepareFanqieWorkMaterials } from "./materials";
import { recycleFanqieFile } from "./recycle-file";
import { fanqieDirectoryAudio, repairFanqieDirectorySidecars, type GenerateFanqieDirectoryCover } from "./directory-sidecars";

export type FanqieDownloadBinding = { batchId:string; id:string; sourceIdentity:string; audioSha256:string; originalTitle?:string; promptEngine?:string };
export type FanqieUploadJob = {
  id:string; title:string; phase:"uploading"|"unknown"|"contract_pending"|"recorded";
  accountKey:string; recordingSha256:string; pending:string|null; updatedAt:string; uploadedAt?:string; reason?:string;
  officialRecord?:FanqieCatalogRow; archiveObservedAt?:string; input:FanqieInput; baselineIds:string[]; download?:FanqieDownloadBinding;
  preparedExpiredAt?:string;
  diagnosticId?:string;
};

type Configuration = {
  authors:FanqieInput["authors"]; artistAuthors?:Record<string,FanqieInput["authors"]>;
  authorizationPreference?:FanqieAuthorizationPreference; directoryPreferences?:FanqieDirectoryPreferences;
};
type Round = {
  number:number; trackIds:string[]; mode?:FanqieAuthorizationPreference["mode"];
  signContract?:boolean; contractPrepared?:boolean; materialsRecycled?:true|"after_upload"; contractGenerationRequestedAt?:number;
};
type Journal = FanqieDownloadBatch & {
  accountKey:string; configurationHash:string; tracks?:FanqieDownloadTrack[];
  promptEngines?:Record<string,string>;
  archiveRoot?:string; active?:Round; requireSecurityVerification?:true;
};
type CatalogAccount = Awaited<ReturnType<FanqieCatalogSession["inspect"]>>;
type DirectorySingers = Awaited<ReturnType<FanqieCatalogSession["resolveDirectorySingers"]>>;
type SignatureScope = {id:string;round:number};
type WorkPage = {id:string;url:string;signing?:true};
const completedUploadLandingPages = new Set([fanqieHomeUrl,fanqiePublishWorksUrl,fanqieOrigin+fanqieCatalogPath]);
type SignatureWatch = SignatureScope & {
  stage:FanqieSignatureStage;issue?:string;canContinue:()=>boolean;stop:()=>void;
  closeCompletedPopup:()=>Promise<void>;
};
export type FanqieDirectoryPlan = {
  id:string; accountId?:string; accountKey?:string; configurationHash?:string;
  preferences?:FanqieDirectoryPreferences; prepareContract?:boolean;
};
export type FanqieDirectoryPlanAction = "start"|"observe"|"reconcile"|"cleanup";
type Options = {
  root:string; stateDirectory:string; session:FanqieCatalogSession;
  generation:()=>number; guard:(generation:number)=>void; configuration:()=>Configuration|null;
  downloads?:(scope?:FanqieDownloadScope)=>Promise<FanqieDownloadArchive>;
  generateMissingCover?:GenerateFanqieDirectoryCover;
  jobs:()=>FanqieUploadJob[]; save:(job:FanqieUploadJob)=>void; archive:(job:FanqieUploadJob)=>void;
  claimUploadJob?:(job:FanqieUploadJob,reservation?:DirectoryAudioReservation)=>void;
  reserveUploadAudio?:(accountKey:string,audioSha256:string,batchId:string,itemId:string)=>DirectoryAudioReservation|undefined;
  releaseUploadAudio?:(reservation:DirectoryAudioReservation)=>void;
  materials?:typeof prepareFanqieWorkMaterials; verify?:typeof verifyFanqieMaterials;
  executeDirectoryForm?:typeof executeFanqieDirectoryForm; authorize?:typeof authorizeFanqieRecords;
  trashDownload?:(file:string)=>Promise<void>; openDiagnostics?:(folder:string)=>Promise<void>;
  autoResume?:(scope:SignatureScope,generation:number)=>Promise<boolean>;
  readContractSms?:()=>ContractSmsSnapshot|undefined;
  plan?:FanqieDirectoryPlan&{check:()=>Promise<void>};
};
type DirectoryAudioReservation={accountKey:string;audioSha256:string;batchId:string;itemId:string;token:string;owned:boolean};

const hash = (value:unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const finalIntent = "first-step:confirm-upload";
const signingPopupLoadGraceMs = 5_000;
const contractGenerationTimeoutMs = 15 * 60_000;
const protectedPendingAudioReasons = new Set(["FANQIE_AUDIO_JOB_PENDING", "FANQIE_DUPLICATE_AUDIO_PENDING"]);
const pathKey = (file:string) => process.platform === "win32" ? file.toLowerCase() : file;
function recordingInDownloadScope(root:string,track:FanqieDownloadTrack,recordingFolder:string,accountDirectory?:string) {
  const parts=track.folder.split("/");
  if(!parts.every(isDownloadFolderPart)||parts.length!==1&&
    (parts.length!==3||!accountDirectory||pathKey(parts.slice(0,2).join("/"))!==pathKey(accountDirectory)))return false;
  const singerFolder=path.join(root,...parts);
  const relative=path.relative(singerFolder,recordingFolder);
  if(!relative)return true;
  const title=path.basename(relative)===relative?songDownloadCollisionStem(relative):undefined;
  return !!title&&pathKey(title.normalize("NFC"))===pathKey(path.parse(track.audioName).name.normalize("NFC"));
}
const failCode = (cause:unknown) => fanqieCatalogError(cause).code;
const cleanupFailed = "FANQIE_DOWNLOAD_CLEANUP_FAILED";
type ReconciliationDiagnostic = 'existing-audio-job'|'upload-editor-open'|'duplicate-audio-hash';
const reconciliationCodes:Record<ReconciliationDiagnostic,string> = {
  'existing-audio-job':'FANQIE_AUDIO_JOB_PENDING',
  'upload-editor-open':'FANQIE_UPLOAD_EDITOR_OPEN',
  'duplicate-audio-hash':'FANQIE_DUPLICATE_AUDIO_PENDING',
};
const reconciliationReasons = new Set(['FANQIE_RECONCILIATION_REQUIRED',...Object.values(reconciliationCodes)]);
function reconciliationError(reason:ReconciliationDiagnostic,pendingJobId?:string,matchingJobCount?:number) {
  return Object.assign(Error(reconciliationCodes[reason]),{fanqieDiagnosticReason:reason,
    ...(pendingJobId?{fanqiePendingJobId:pendingJobId}:{}),...(matchingJobCount===undefined?{}:{fanqieMatchingJobCount:matchingJobCount})});
}

function titleQueries(title:string,originalTitle?:string):FanqieCatalogQuery[] {
  return originalTitle && originalTitle!==title ? [{title},{title:originalTitle}] : [{title}];
}

function signed(row:FanqieCatalogRow) {
  return row.stage==="reviewing"||row.stage==="published";
}

function pendingContractId(row:FanqieCatalogRow) {
  return row.stage==="contract_pending"&&row.contract?.state==="awaiting_signature"?row.contract.id:undefined;
}

function roundReceipts(journal:Journal,catalog:FanqieCatalog,allowGenerated:boolean) {
  if(!journal.active)return;
  const ids=new Set(journal.active.trackIds);
  if(ids.size!==journal.active.trackIds.length)return;
  const records=new Map(catalog.rows.map(row=>[row.id,row]));
  const items=journal.items.filter(item=>ids.has(item.id)&&item.state==="uploaded");
  if(items.length!==ids.size||!items.length)return;
  const pending=new Set<string>();
  for(const item of items){
    const row=item.workId?records.get(item.workId):undefined;
    if(row?.title!==item.title)return;
    if(signed(row))continue;
    const contractId=pendingContractId(row);
    if(!allowGenerated||!contractId)return;
    pending.add(contractId);
  }
  if(pending.size>1)return;
  return {fullySigned:pending.size===0};
}

export function checkFanqieUploadTitle(catalog:FanqieCatalog,title:string,originalTitle?:string) {
  const primary=checkFanqieNewUpload(catalog,title);
  if(!primary.allowed)return primary;
  if(originalTitle){
    const original=checkFanqieNewUpload(catalog,originalTitle);
    if(!original.allowed)return original;
  }
  // This helper is used only to recover operations before final confirmation.
  // Repeated titles, including rows created since the baseline, are not audio matches.
  return primary;
}

function publicSong({id,folder,audioName,title,singer,issue,release}:FanqieDownloadTrack):FanqieDownloadSong {
  return {id,folder,audioName,title,singer,issue,release};
}

function canRetryDownload(job:FanqieUploadJob,track:FanqieDownloadTrack) {
  return job.phase!=="uploading"&&!job.archiveObservedAt&&!job.preparedExpiredAt&&
    // A missing receipt after final confirmation is an unknown submission,
    // not an interrupted draft transfer. Preserve the original job for reconciliation.
    !job.officialRecord&&!!job.pending&&job.pending!==finalIntent&&
    job.title===track.title&&job.download?.id===track.id&&job.download.originalTitle===track.originalTitle&&
    job.download.sourceIdentity===fanqieDirectoryAudio(track)?.identity;
}

export function canRetryBeforeFinalConfirmation(job:FanqieUploadJob) {
  return job.phase==="unknown"&&!!job.pending&&job.pending!==finalIntent&&!job.officialRecord&&!job.archiveObservedAt&&!job.preparedExpiredAt;
}

export function canRecoverExpiredPreFinal(job:FanqieUploadJob,catalog:FanqieCatalog) {
  const titles=new Set(titleQueries(job.title,job.download?.originalTitle).map(query=>fanqieTitleKey(query.title)));
  return !!job.preparedExpiredAt&&canRetryBeforeFinalConfirmation({...job,preparedExpiredAt:undefined})&&
    catalog.complete&&catalog.rows.length===catalog.total&&
    !catalog.rows.some(row=>titles.has(fanqieTitleKey(row.title)))&&
    checkFanqieUploadTitle(catalog,job.title,job.download?.originalTitle).allowed;
}

function hasOpenUploadEditor(context:BrowserContext, ownedPages?:Map<Page,WorkPage>) {
  const pages = new Set([...context.pages(), ...(ownedPages?.keys() ?? [])]);
  return [...pages].some(page=>!page.isClosed()&&page.url().startsWith(formUrl));
}

export class FanqieDirectoryRun {
  private signatureWatch?:SignatureWatch;
  private directoryEditor?:SignatureScope&{page:Page;contractId?:string};
  private readonly workPages = new Map<Page,WorkPage>();
  private directoryPage?:Page;
  private startupPage?:Page;
  private readonly cleanup:FanqieDownloadCleanupQueue<Journal>;
  private latestScanId?:string;
  constructor(private readonly options:Options) {
    this.cleanup=new FanqieDownloadCleanupQueue(options.stateDirectory);
  }

  private journalFile() {
    const plan=this.options.plan;
    return plan?path.join(this.runFolder(plan.id),"batch.json"):path.join(this.options.stateDirectory,"download-batch.json");
  }
  private read():Journal|null {
    const file=this.journalFile();
    return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):null;
  }
  private save(journal:Journal,file=this.journalFile()) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file+".tmp",JSON.stringify(journal,null,2));
    fs.renameSync(file+".tmp",file);
  }
  private runFolder(id:string) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id)) throw Error("FANQIE_JOB_NOT_FOUND");
    return scopedDirectory(this.options.stateDirectory,"download-runs",id);
  }
  private log(journal:Journal,number:number) {
    const folder=this.runFolder(journal.id);
    journal.hasDiagnostics=true;
    return new FanqieDirectoryTrace(folder,(label,error)=>this.options.session.mark(label,error),
      {root:this.options.root,runId:journal.id}).round(number);
  }
  private scanLog(id:string) {
    this.latestScanId=id;
    return new FanqieDirectoryTrace(this.runFolder(id),(label,error)=>this.options.session.mark(label,error),
      {root:this.options.root,runId:id}).round(0);
  }
  private async recordScanStages(trace:FanqieDirectoryTracePort,diagnostics?:FanqieDownloadScanDiagnostics) {
    for(const stage of diagnostics?.stages??[]){
      await trace.trace(`directory:scan:${stage.step}`,stage.phase,undefined,undefined,
        stage.phase==="error"?Error(stage.code??"FANQIE_DOWNLOAD_SCAN_FAILED"):undefined,stage.counts);
    }
  }
  async showDiagnostics(scanOnly=false) {
    const journal=this.read();
    const id=scanOnly?this.latestScanId??this.options.plan?.id:journal?.hasDiagnostics?journal.id:this.latestScanId??this.options.plan?.id;
    if(!id||!this.options.openDiagnostics)throw Error("FANQIE_JOB_NOT_FOUND");
    const file=path.join(this.runFolder(id),"trace.jsonl");
    if(!fs.existsSync(file))throw Error("FANQIE_JOB_NOT_FOUND");
    await this.options.openDiagnostics(file);
    return true;
  }
  private signatureFor(journal:Journal) {
    const watch=this.signatureWatch;
    if(watch?.id===journal.id&&watch.round===journal.active?.number)return watch;
  }
  private publicBatch(journal:Journal,running=false):FanqieDownloadBatch {
    const {id,state,issue,preferences,round,hasDiagnostics,prepareContracts}=journal;
    const jobs=journal.items.some(item=>item.pendingJobId&&item.issue==="FANQIE_AUDIO_JOB_PENDING")
      ?new Map(this.options.jobs().map(job=>[job.id,job])):undefined;
    const items=journal.items.map(item=>{
      const visible={...item};
      const prior=item.pendingJobId&&jobs?.get(item.pendingJobId);
      if(item.issue==="FANQIE_AUDIO_JOB_PENDING"&&prior&&prior.accountKey===journal.accountKey&&
        prior.pending===finalIntent&&prior.reason==="FANQIE_SUBMISSION_REJECTION_UNMAPPED")
        visible.pendingSubmissionIssue=prior.reason;
      delete visible.pendingJobId;
      return visible;
    });
    const interrupted=state==="uploading"&&!running;
    const watch=state==="awaiting_signature"?this.signatureFor(journal):undefined;
    return {id,state:interrupted?"needs_review":state,items,issue:interrupted?"FANQIE_INTERRUPTED":watch?.issue??issue,
      preferences,round,remaining:items.filter(item=>item.state==="queued").length,hasDiagnostics,prepareContracts,
      ...(state==='awaiting_signature'&&this.options.session.status().needsVisibleSigning?{signingWindowRequired:true}:{}),
      signatureStage:watch?.stage,cleanupPending:hasPendingFanqieCleanup(this.options.stateDirectory,id)||undefined};
  }
  status(running:boolean) {
    const journal=this.read();
    return journal?this.publicBatch(journal,running):null;
  }
  private async scan(scope?:FanqieDownloadScope) {
    if(!this.options.downloads)throw Error("DOWNLOAD_ROOT_REQUIRED");
    return this.options.downloads(scope);
  }
  private async previewInputs(generation:number) {
    this.options.guard(generation);
    const diagnosticId=this.options.plan?.id??randomUUID();
    const trace=this.scanLog(diagnosticId);
    let archive:FanqieDownloadArchive,rootIssue:string|undefined;
    await trace.trace("directory:scan:core-response","begin");
    try {
      archive=await this.scan();
      await this.recordScanStages(trace,archive.scanDiagnostics);
      if(archive.scanDiagnostics?.failureCode)rootIssue=archive.scanDiagnostics.failureCode;
      await trace.trace("directory:scan:core-response","ok",undefined,undefined,undefined,
        {candidateCount:archive.items.length});
    }
    catch(error){
      const code=failCode(error);
      await trace.trace("directory:scan:core-response","error",undefined,undefined,error);
      if(!code.startsWith("DOWNLOAD_ROOT_")&&code!=="DOWNLOAD_FOLDER_UNAVAILABLE")throw error;
      rootIssue=code;
      archive={fingerprint:code,items:[]};
    }
    this.options.guard(generation);
    const config=this.options.configuration();
    const existing=new Map(this.options.jobs().filter(job=>job.download).map(job=>[job.download!.id,job]));
    const items=archive.items.map(track=>{
      const song=publicSong(track),job=existing.get(track.id);
      const audio=fanqieDirectoryAudio(track);
      if(this.options.generateMissingCover&&track.coverRepair){
        song.issue=undefined;
        song.needsCover=true;
      }
      if(!song.issue&&audio&&job?.download?.sourceIdentity===audio.identity&&!canRetryDownload(job,track))
        song.issue=job.officialRecord?"FANQIE_AUDIO_ALREADY_RECORDED":"FANQIE_AUDIO_JOB_PENDING";
      return song;
    });
    const issueCounts=items.reduce<Record<string,number>>((counts,song)=>{
      if(song.issue)counts[song.issue]=(counts[song.issue]??0)+1;
      return counts;
    },{});
    await trace.trace("directory:scan:upload-history-filter","ok",undefined,undefined,undefined,
      {candidateCount:items.length,readyCount:items.filter(item=>!item.issue).length,issueCounts});
    const preferences=config?.directoryPreferences??defaultFanqieDirectoryPreferences;
    const journal=this.read();
    const preview:FanqieDownloadPreview={
      fingerprint:hash([archive.fingerprint,config,items]),items,rootIssue,batch:journal?this.publicBatch(journal):null,
      configurationRequired:!config?.authorizationPreference,limit:preferences.limit,signContract:preferences.signContract,hasDiagnostics:true,
    };
    return {archive,config,preview,previous:journal,diagnosticId};
  }
  async preview() {
    return (await this.previewInputs(this.options.generation())).preview;
  }
  async publish(request:{fingerprint:string;consent:true;limit?:number;signContract?:boolean;replaceBatchId?:string}) {
    const generation=this.options.generation();
    const inputs=await this.previewInputs(generation);
    const {preview,previous}=inputs;
    if(preview.rootIssue)throw Error(preview.rootIssue);
    if(request.fingerprint!==preview.fingerprint)throw Error("FANQIE_DOWNLOADS_CHANGED");
    if(request.replaceBatchId&&request.replaceBatchId!==previous?.id)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    const paused=previous&&previous.state!=="complete"?previous:undefined;
    if(paused&&!request.replaceBatchId)throw Error("FANQIE_RECONCILIATION_REQUIRED");
    if(isFanqieDownloadActive(preview.batch))throw Error("FANQIE_BROWSER_BUSY");
    const preferences={limit:request.limit??preview.limit,signContract:request.signContract??preview.signContract??true};
    return this.start(inputs,preferences,generation,paused);
  }
  async publishPlan(action:FanqieDirectoryPlanAction) {
    const plan=this.options.plan;
    if(!plan)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    const generation=this.options.generation();
    await this.checkPlan(generation);
    if(action==="cleanup")return this.retryPlanCleanup(plan,generation);
    // The run ID owns its journal. A restarted pump reads its receipts instead of starting another upload.
    // An explicit pending-receipt release is the exception: the next user-triggered start
    // must rescan materials and create a fresh batch, even though the old review journal remains.
    const existingJournal=this.read();
    const existing=existingJournal?this.publicBatch(existingJournal):null;
    const pendingReceiptRetry=action==="start"&&!!existingJournal&&existingJournal.state==="needs_review"&&
      existingJournal.items.some(item=>item.state==="needs_review"&&
        (item.issue==="FANQIE_AUDIO_JOB_PENDING"||item.issue==="FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY"))&&
      existingJournal.id===plan.id&&existingJournal.accountKey===plan.accountKey&&
      existingJournal.configurationHash===plan.configurationHash;
    if(existing&&!pendingReceiptRetry)return action==="reconcile"&&existing.state!=="complete"?this.reconcile():existing;
    if(action!=="start")throw Error("FANQIE_JOB_NOT_FOUND");
    const inputs=await this.previewInputs(generation);
    if(inputs.preview.rootIssue)throw Error(inputs.preview.rootIssue);
    if(!inputs.config?.authorizationPreference)throw Error("FANQIE_CONFIGURATION_REQUIRED");
    if(plan.configurationHash&&hash(inputs.config)!==plan.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
    await this.checkPlan(generation);
    const preferences=plan.preferences??inputs.config.directoryPreferences??defaultFanqieDirectoryPreferences;
    return this.start(inputs,{...preferences,signContract:plan.prepareContract??preferences.signContract},generation,
      pendingReceiptRetry?existingJournal:undefined);
  }
  private async retryPlanCleanup(plan:FanqieDirectoryPlan,generation:number) {
    const journal=this.read();
    const active=journal?.active;
    if(!journal||!active?.trackIds.length||!journal.tracks||!journal.archiveRoot||!this.options.trashDownload||
      journal.id!==plan.id||journal.accountKey!==plan.accountKey||journal.configurationHash!==plan.configurationHash||
      journal.state!=="needs_review"||journal.issue!==cleanupFailed||plan.prepareContract!==false||
      journal.prepareContracts||journal.preferences?.signContract!==false||active.signContract===true)
      throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    if(active.materialsRecycled==="after_upload")return this.publicBatch(journal);
    if(hasPendingFanqieCleanup(this.options.stateDirectory,journal.id))return this.publicBatch(journal);
    const ids=new Set(journal.items.map(item=>item.id));
    if(!active.trackIds.every(id=>ids.has(id)))throw Error("FANQIE_SAVED_WORK_READBACK_REQUIRED");
    this.verifyCleanupReceipts(journal,journal.items);
    await this.recycleUploaded(journal,this.log(journal,active.number),generation,{legacy:true});
    return this.publicBatch(journal);
  }
  private verifyCleanupReceipts(journal:Journal,items:FanqieDownloadBatchItem[]) {
    const active=journal.active;
    if(!active?.trackIds.length||!journal.tracks||!journal.archiveRoot||!this.options.trashDownload)
      throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    const tracks=new Map(journal.tracks.map(track=>[track.id,track]));
    const itemIds=new Set(items.map(item=>item.id));
    const batchJobs=this.options.jobs().filter(job=>job.download?.batchId===journal.id);
    const jobs=items===journal.items?batchJobs:batchJobs.filter(job=>itemIds.has(job.download!.id));
    const receipts=new Map(jobs.map(job=>[job.download!.id,job]));
    const workIds=new Set(items.map(item=>item.workId));
    if(!items.length||itemIds.size!==items.length||workIds.size!==itemIds.size||
      receipts.size!==jobs.length||receipts.size!==itemIds.size||
      new Set(active.trackIds).size!==active.trackIds.length||
      !items.every(item=>{
        const job=receipts.get(item.id),source=tracks.get(item.id)?.source;
        return item.state==="uploaded"&&item.workId&&source&&job?.accountKey===journal.accountKey&&
          (item.archiveObserved===true||!!job.archiveObservedAt)&&
          (job.phase==="contract_pending"||job.phase==="recorded")&&job.pending===null&&
          job.title===item.title&&job.officialRecord?.title===item.title&&job.officialRecord.id===item.workId&&
          job.download?.sourceIdentity===source.audio.identity;
      }))throw Error("FANQIE_SAVED_WORK_READBACK_REQUIRED");
  }
  private markArchiveObserved(journal:Journal,trackIds:readonly string[]) {
    const observedAt=new Date().toISOString();
    const ids=new Set(trackIds);
    for(const item of journal.items)if(ids.has(item.id))item.archiveObserved=true;
    for(const job of this.options.jobs())if(job.download?.batchId===journal.id&&ids.has(job.download.id)){
      job.archiveObservedAt??=observedAt;
      this.options.save(job);
    }
    this.save(journal);
  }
  async pumpDownloadCleanup(now:number) {
    const generation=this.options.generation();
    const guard=()=>this.options.guard(generation);
    await this.cleanup.pump(now,guard,async({snapshot,files,legacy})=>{
      const active=snapshot.active;
      if(!active)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
      const items=snapshot.items.filter(item=>item.state==="uploaded"&&active.trackIds.includes(item.id));
      this.verifyCleanupReceipts(snapshot,items);
      const trace=new FanqieDirectoryTrace(this.runFolder(snapshot.id),()=>{}).round(active.number);
      const remaining=await this.recycleUploaded(snapshot,trace,generation,{files:new Set(files)});
      if(!remaining.length&&legacy){
        guard();
        const file=path.join(this.runFolder(snapshot.id),"batch.json");
        const current=fs.lstatSync(file,{throwIfNoEntry:false});
        if(current?.isFile()&&path.relative(file,fs.realpathSync.native(file))===""){
          const original:Journal=JSON.parse(fs.readFileSync(file,"utf8"));
          if(original.issue===cleanupFailed&&original.id===snapshot.id&&original.accountKey===snapshot.accountKey&&
            original.configurationHash===snapshot.configurationHash&&original.active?.number===active.number){
            original.active.materialsRecycled="after_upload";
            this.save(original,file);
          }
        }
      }
      return remaining;
    });
  }
  private async checkPlan(generation:number) {
    await this.options.plan?.check();
    this.options.guard(generation);
  }
  private async start({archive,config,preview,diagnosticId}:Awaited<ReturnType<FanqieDirectoryRun["previewInputs"]>>,
    preferences:FanqieDirectoryPreferences,generation:number,paused?:Journal) {
    if(!config?.authorizationPreference)throw Error("FANQIE_CONFIGURATION_REQUIRED");
    const allJobs=this.options.jobs();
    const jobs=new Map(allJobs.filter(job=>job.download).map(job=>[job.download!.id,job]));
    const plan=this.options.plan;
    const scopedAccountKey=plan?.accountKey??paused?.accountKey??this.options.session.status().profile?.accountKey;
    const pendingAudioJobs=scopedAccountKey?allJobs.filter(job=>job.accountKey===scopedAccountKey&&
      !!job.download&&job.phase==="unknown"&&job.pending===finalIntent&&!job.officialRecord&&!job.archiveObservedAt):[];
    const tracksById=new Map(archive.items.map(track=>[track.id,track]));
    const items:FanqieDownloadBatchItem[]=preview.items.map(song=>{
      let job=jobs.get(song.id);
      const track=tracksById.get(song.id);
      // File paths and scan IDs can change when a folder is moved or rebuilt.
      // The audio hash is the durable identity for detecting a prior submission.
      const audio=track&&fanqieDirectoryAudio(track);
      if(!song.issue&&audio&&pendingAudioJobs.length){
        const audioSha256=digest(audio.file);
        const matching=pendingAudioJobs.find(candidate=>candidate.recordingSha256===audioSha256||
          candidate.download?.audioSha256===audioSha256);
        if(matching){
          song.issue="FANQIE_AUDIO_JOB_PENDING";
          job=matching;
        }
      }
      const alreadyRecorded=song.issue==="FANQIE_AUDIO_ALREADY_RECORDED"&&!!job?.officialRecord;
      const state:FanqieDownloadBatchItem["state"]=alreadyRecorded?"uploaded":song.issue?"needs_review":"queued";
      return {...song,state,issue:alreadyRecorded?undefined:song.issue,
        ...(alreadyRecorded&&job?.officialRecord?{workId:job.officialRecord.id,officialStatus:job.officialRecord.officialStatus}:{}),
        ...(song.issue&&protectedPendingAudioReasons.has(song.issue)&&job?{pendingJobId:job.id}:{})};
    });
    const ids=new Set(preview.items.map(song=>song.id));
    const journal:Journal={
      id:plan?.id??diagnosticId,state:"uploading",accountKey:plan?.accountKey??paused?.accountKey??"",
      configurationHash:hash(config),archiveRoot:archive.root,prepareContracts:true,
      requireSecurityVerification:true,
      tracks:archive.items.filter(track=>ids.has(track.id)),promptEngines:archive.promptEngines,preferences,
      items,issue:items.find(item=>item.state==="needs_review")?.issue,
    };
    const trace=this.log(journal,0);
    const issueCounts=preview.items.reduce<Record<string,number>>((counts,song)=>{
      if(song.issue)counts[song.issue]=(counts[song.issue]??0)+1;
      return counts;
    },{});
    const scan={candidateCount:preview.items.length,readyCount:items.filter(item=>!item.issue).length,batchLimit:preferences.limit,issueCounts,
      blockedItems:preview.items.flatMap(song=>song.issue?[{songTitle:song.title,issue:song.issue,
        ...(song.issue==='FANQIE_ARTIST_NAME_NOT_FOUND'?{missingArtistName:song.singer}:{})}]:[])};
    if(!preview.items.length){
      const error=Error("FANQIE_DOWNLOADS_EMPTY");
      await trace.trace("directory:scan","error",undefined,undefined,error,scan);
      throw error;
    }
    if(paused){
      const historyName=paused.id+"-"+new Date().toISOString().replace(/[:.]/gu,"-")+"-"+randomUUID()+".json";
      this.save(paused,scopedDirectory(this.options.stateDirectory,"download-history",historyName));
    }
    this.save(journal);
    this.signatureWatch?.stop();
    this.directoryEditor=undefined;
    this.workPages.clear();
    await trace.trace("directory:scan","ok",undefined,undefined,undefined,scan);
    if(journal.items.some(item=>item.state==="needs_review"&&item.issue==="FANQIE_AUDIO_JOB_PENDING"))
      await this.checkPendingReceipts(journal,generation,trace);
    if(journal.items.some(item=>item.state==="queued"))await this.run(journal,config,generation);
    else await this.complete(journal,generation,trace);
    return this.publicBatch(journal);
  }
  private async checkPendingReceipts(journal:Journal,generation:number,trace:FanqieDirectoryTracePort,
    mode:"initial"|"receipts-only"="initial") {
    const pendingItems=journal.items.filter(item=>item.state==="needs_review"&&item.issue==="FANQIE_AUDIO_JOB_PENDING"&&
      (mode==="initial"||!!item.pendingJobId&&!item.round));
    if(!pendingItems.length)return;
    await trace.trace("directory:pending-receipt:auto-check","begin",undefined,undefined,undefined,
      {candidateCount:pendingItems.length});
    try{
      if(this.options.plan)await this.checkPlan(generation);
      const snapshot=await this.snapshot(journal);
      const tracks=new Map((journal.tracks??[]).map(track=>[track.id,track]));
      const jobs=this.options.jobs();
      const jobsById=new Map(jobs.map(job=>[job.id,job]));
      const finalReceiptQueries=new Map<string,FanqieCatalogQuery>();
      for(const item of pendingItems){
        const track=tracks.get(item.id);
        if(!track?.source)continue;
        const audioSha256=digest(track.source.audio.file);
        const finalJobs=jobs.filter(job=>job.accountKey===journal.accountKey&&job.pending===finalIntent&&
          (job.recordingSha256===audioSha256||job.download?.audioSha256===audioSha256));
        if(!finalJobs.length)continue;
        const baselineIds=finalJobs.slice(1).reduce((common,job)=>common.filter(id=>job.baselineIds.includes(id)),
          [...finalJobs[0].baselineIds]);
        const titles=new Set([track.title,track.originalTitle,...finalJobs.map(job=>job.title),
          ...finalJobs.map(job=>job.download?.originalTitle)].filter((title):title is string=>!!title));
        for(const title of titles){
          const query={title,waitForReceipt:true,receiptBaselineIds:baselineIds};
          finalReceiptQueries.set(JSON.stringify([title,baselineIds]),query);
        }
      }
      const queries=[...finalReceiptQueries.values()];
      await this.connect(generation,trace);
      await this.options.session.run(async(context,guard)=>{
        const page=this.options.plan?await this.runPage(journal,context,guard,trace):undefined;
        if(hasOpenUploadEditor(context,this.workPages)){
          if(mode==="receipts-only")throw Error("FANQIE_UPLOAD_EDITOR_OPEN");
          for(const item of pendingItems)item.issue="FANQIE_UPLOAD_EDITOR_OPEN";
          journal.issue="FANQIE_UPLOAD_EDITOR_OPEN";
          this.save(journal);
          await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
            Error("FANQIE_UPLOAD_EDITOR_OPEN"),{candidateCount:pendingItems.length,automaticReleasePaused:true});
          return;
        }
        const account=await this.options.session.inspect(context,guard,false,trace,queries,page);
        this.options.guard(generation);
        if(queries.length)this.checkCatalog(account,journal);
        else if(journal.accountKey&&account.report.accountKey!==journal.accountKey)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
        if(this.options.plan?.accountKey&&account.report.accountKey!==this.options.plan.accountKey)
          throw Error("FANQIE_BATCH_SCOPE_CHANGED");
        for(const item of pendingItems){
          const track=tracks.get(item.id),selected=snapshot.get(item.id);
          if(!track?.source){
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_RELEASE_SCOPE_CHANGED"),{songTitle:item.title,automaticReleasePaused:true});
            continue;
          }
          this.verifyTrack(track,selected);
          const audioSha256=digest(track.source.audio.file);
          const sameAudio=(job:FanqieUploadJob)=>job.accountKey===account.report.accountKey&&
            (job.recordingSha256===audioSha256||job.download?.audioSha256===audioSha256);
          const audioJobs=jobs.filter(sameAudio);
          const referenced=item.pendingJobId?jobsById.get(item.pendingJobId):undefined;
          const candidates=audioJobs.filter(job=>!!job.download&&job.input.scope.accountId===account.accountId);
          if((referenced&&(!audioJobs.includes(referenced)||!candidates.includes(referenced)))||
            audioJobs.some(job=>!candidates.includes(job))){
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_RELEASE_SCOPE_CHANGED"),{songTitle:item.title,matchingJobCount:audioJobs.length,
                eligibleJobCount:candidates.length,automaticReleasePaused:true});
            continue;
          }
          // A journal without its matching job cannot prove that an earlier upload was rejected.
          if(!candidates.length||(item.pendingJobId&&!referenced)){
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_RELEASE_SCOPE_CHANGED"),{songTitle:item.title,automaticReleasePaused:true});
            continue;
          }
          if(candidates.some(job=>job.pending!==finalIntent&&job.download?.id!==item.id)){
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_AUDIO_JOB_PENDING"),{songTitle:item.title,automaticReleasePaused:true});
            continue;
          }
          if(candidates.some(job=>job.phase!=="unknown"||!job.pending||job.officialRecord||job.archiveObservedAt)){
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_RELEASE_SCOPE_CHANGED"),{songTitle:item.title,matchingJobCount:audioJobs.length,
                eligibleJobCount:candidates.length,automaticReleasePaused:true});
            continue;
          }
          const finalCandidates=candidates.filter(job=>job.pending===finalIntent);
          if(mode==="receipts-only"&&!finalCandidates.length)continue;
          if(finalCandidates.length&&!account.catalog.complete){
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_CATALOG_INCOMPLETE"),{songTitle:item.title,automaticReleasePaused:true});
            continue;
          }
          if(finalCandidates.length){
            const titleKeys=new Set([track.title,track.originalTitle,...candidates.map(job=>job.title),
              ...candidates.map(job=>job.download?.originalTitle)].filter((title):title is string=>!!title).map(fanqieTitleKey));
            const newRecords=account.catalog.rows.filter(row=>titleKeys.has(fanqieTitleKey(row.title))&&
              !finalCandidates.every(job=>job.baselineIds.includes(row.id)));
            if(newRecords.length){
              if(newRecords.length!==1){
                await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
                  Error("FANQIE_CATALOG_STATUS_UNVERIFIED"),{songTitle:item.title,newRecordCount:newRecords.length,
                    automaticReleasePaused:true});
                continue;
              }
              const sameTitleTracks=(journal.tracks??[]).filter(candidate=>candidate.id!==item.id&&
                [candidate.title,candidate.originalTitle].some(title=>!!title&&titleKeys.has(fanqieTitleKey(title))));
              if(sameTitleTracks.length){
                await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
                  Error("FANQIE_CATALOG_STATUS_UNVERIFIED"),{songTitle:item.title,newRecordCount:1,
                    sameTitleCandidateCount:sameTitleTracks.length,automaticReleasePaused:true});
                continue;
              }
              const record=newRecords[0];
              item.workId=record.id;
              item.officialStatus=record.officialStatus;
              if(record.stage==="unknown"){
                item.state="needs_review";
                item.issue="FANQIE_CATALOG_STATUS_UNVERIFIED";
              }else{
                for(const job of finalCandidates)this.options.save({...job,phase:record.stage==="contract_pending"?"contract_pending":"recorded",
                  officialRecord:record,pending:null,reason:undefined});
                for(const job of candidates)if(!finalCandidates.includes(job))this.options.archive(job);
                item.state="uploaded";
                item.issue=undefined;
                item.pendingJobId=undefined;
              }
              this.save(journal);
              await trace.trace("directory:pending-receipt:auto-check",record.stage==="unknown"?"error":"ok",
                undefined,undefined,record.stage==="unknown"?Error("FANQIE_CATALOG_STATUS_UNVERIFIED"):undefined,
                {songTitle:item.title,matchingJobCount:candidates.length,newRecordCount:1,
                  alreadySubmitted:true,reuploadPrevented:true});
              continue;
            }
            // Catalog visibility can lag confirmation. Keep the original job for a later receipt check.
            await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,
              Error("FANQIE_AUDIO_JOB_PENDING"),{songTitle:item.title,newRecordCount:0,
                automaticReleasePaused:true});
            continue;
          }
          this.options.guard(generation);
          if(this.options.plan)await this.checkPlan(generation);
          for(const job of candidates)this.options.archive(job);
          const remaining=this.options.jobs().some(sameAudio);
          if(remaining)throw Error("FANQIE_RELEASE_SCOPE_CHANGED");
          item.state="queued";
          item.issue=undefined;
          item.pendingJobId=undefined;
          item.workId=undefined;
          item.officialStatus=undefined;
          this.save(journal);
          await trace.trace("directory:pending-receipt:auto-release","ok",undefined,undefined,undefined,
            {songTitle:item.title,matchingJobCount:audioJobs.length,archivedJobCount:candidates.length,
              catalogQueryComplete:false,releaseReason:"before-final-confirmation",
              uploadContinuesInThisRun:true});
        }
      },{independentDirectory:!!this.options.plan});
      journal.issue=journal.items.find(item=>item.state==="needs_review")?.issue;
      this.save(journal);
      await trace.trace("directory:pending-receipt:auto-check","ok",undefined,undefined,undefined,
        {candidateCount:pendingItems.length,releasedCount:pendingItems.filter(item=>item.state==="queued").length,
          receiptFoundCount:pendingItems.filter(item=>item.state==="uploaded").length,
          unresolvedCount:pendingItems.filter(item=>item.state==="needs_review").length});
    }catch(error){
      await trace.trace("directory:pending-receipt:auto-check","error",undefined,undefined,error,
        {candidateCount:pendingItems.length,queuedCount:journal.items.filter(item=>item.state==="queued").length,
          automaticReleasePaused:true,pendingItemsRemainBlocked:true});
    }
  }
  private async connect(generation:number,trace:FanqieDirectoryTracePort,keepExisting=false) {
    await this.options.session.ensureOpen(trace,this.options.plan?page=>{this.startupPage=page;}:undefined,keepExisting);
    this.options.guard(generation);
    if (this.options.plan) await this.options.session.recoverTaskLogin?.(() => this.checkPlan(generation));
  }
  private async runPage(journal:Journal,context:BrowserContext,guard:()=>void,trace:FanqieDirectoryTracePort) {
    if(this.directoryPage&&!this.directoryPage.isClosed()&&context.pages().includes(this.directoryPage))return this.directoryPage;
    guard();
    const startup=this.startupPage;
    this.startupPage=undefined;
    const availableStartup=startup&&!startup.isClosed()&&context.pages().includes(startup)?startup:undefined;
    if(availableStartup&&isOfficialSignInRoute(availableStartup.url(),fanqieHomeUrl))throw Error("FANQIE_LOGIN_REQUIRED");
    const startupHome=availableStartup?.url()===fanqieHomeUrl?availableStartup:undefined;
    const page=startupHome??await openFanqieDirectoryWindow(context);
    this.directoryPage=page;
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(20_000);
    this.workPages.set(page,{id:journal.id,url:fanqieHomeUrl});
    const unwatch=trace.watch(page);
    const step=startupHome?"directory:window:reuse-startup":"directory:window:open";
    try{
      await trace.trace(step,"begin",page);
      if(!startupHome)await navigatePlatformPage(page,fanqieHomeUrl,20_000,{platform:"FANQIE",origin:fanqieOrigin,guard});
      guard();
      if(page.url()!==fanqieHomeUrl)throw Error("FANQIE_DIRECTORY_TAB_NOT_READY");
      await trace.trace(step,"ok",page);
      return page;
    }catch(error){
      await trace.trace(step,"error",page,undefined,error);
      throw error;
    }finally{unwatch();}
  }
  private checkCatalog(account:CatalogAccount,journal:Journal) {
    if(!account.catalog.complete||account.catalog.rows.length!==account.catalog.total)throw Error("FANQIE_CATALOG_INCOMPLETE");
    if(journal.accountKey&&account.report.accountKey!==journal.accountKey)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
  }
  private async run(journal:Journal,config:Configuration,generation:number) {
    return withBrowserStepLog(this.options.root,"fanqie",journal.id,
      ()=>this.runLogged(journal,config,generation));
  }
  private async runLogged(journal:Journal,config:Configuration,generation:number) {
    const preferences=journal.preferences!;
    const prepareContracts=journal.prepareContracts||preferences.signContract;
    const guard=()=>this.options.guard(generation);
    const tracks=new Map(journal.tracks!.map(track=>[track.id,track]));
    let singers:DirectorySingers|undefined;
    while(journal.items.some(item=>item.state==="queued")) {
      const number=(journal.round??0)+1,trace=this.log(journal,number);
      journal.round=number;
      journal.state="uploading";
      this.save(journal);
      let editor:Page|undefined;
      let step="directory:connect";
      try {
        if(this.options.plan)await this.checkPlan(generation);
        await trace.trace(step,"begin");
        if(hash(this.options.configuration())!==journal.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
        await this.connect(generation,trace);
        await trace.trace(step,"ok");
        step="directory:round";
        await trace.trace(step,"begin");
        const snapshot=await this.snapshot(journal);
        await this.options.session.run(async(context,sessionGuard)=>{
          const runPage=this.options.plan?await this.runPage(journal,context,sessionGuard,trace):undefined;
          const inspect=async(queries:readonly FanqieCatalogQuery[])=>{
            const account=await this.options.session.inspect(context,sessionGuard,false,trace,queries,runPage);
            guard();this.checkCatalog(account,journal);
            return account;
          };
          const queued=journal.items.filter(item=>item.state==="queued").map(item=>({item,track:tracks.get(item.id)!}));
          const queryCandidates=(start:number,end:number)=>queued.slice(start,end)
            .flatMap(({track})=>titleQueries(track.title,track.originalTitle));
          const existing=this.options.jobs();
          let checkedThrough=preferences.limit;
          let observed=await inspect(queryCandidates(0,checkedThrough));
          const account=observed;
          journal.accountKey=account.report.accountKey;
          if(!singers){
            const names=[...new Set(queued.map(({track})=>fanqieRosterNameKey(track.singer)))];
            singers=names.length?await this.options.session.resolveDirectorySingers(context,()=>{
              sessionGuard();guard();
            },journal.accountKey,names,trace):new Map();
          }
          const staged:{item:FanqieDownloadBatchItem;track:FanqieDownloadTrack;input:FanqieDirectorySong;job:FanqieUploadJob}[]=[];
          // Keep same-title songs in separate rounds so new catalog rows can be matched
          // to the one audio file being uploaded in each round.
          const roundTitles=new Set<string>();
          const sessionId=randomUUID();
          let roundMode:Round["mode"];
          for(const [index,{item,track}] of queued.entries()){
            if(staged.length===preferences.limit)break;
            const mode=track.release?.contractMode??config.authorizationPreference?.mode;
            if(prepareContracts&&roundMode&&roundMode!==mode)continue;
            const formTitle=track.formTitle??track.title;
            if(roundTitles.has(formTitle))continue;
            if(index>=checkedThrough){
              checkedThrough=index+preferences.limit-staged.length;
              observed=await inspect(queryCandidates(index,checkedThrough));
            }
            const slot=staged.length;
            let failureStage:"artist-selection"|"source-verification"|"material-preparation"="artist-selection";
            let uploadReservation:DirectoryAudioReservation|undefined;
            let uploadJobCommitted=false;
            await trace.trace("directory:materials","begin",undefined,slot,undefined,{songTitle:track.title});
            try {
              const singer=singers.get(fanqieRosterNameKey(track.singer));
              if(!singer)throw Error("FANQIE_ARTIST_SEARCH_UNVERIFIED");
              if("issue" in singer){
                const error=Error(singer.issue) as Error & {fanqieMissingArtistName?:string};
                if(singer.issue==="FANQIE_ARTIST_NAME_NOT_FOUND")error.fanqieMissingArtistName=track.singer;
                throw error;
              }
              failureStage="source-verification";
              this.verifyTrack(track,snapshot.get(track.id));
              failureStage="material-preparation";
              const {input,audioSha256,previousRecord,releasedPreFinalJobCount,reservation}=await this.prepare(track,config,account,journal,existing,sessionId,guard,context);
              uploadReservation=reservation;
              delete item.needsCover;
              input.singerArtistId=singer.artistId;
              const id=hash({account:journal.accountKey,audio:input.assets.audio.sha256});
              const job:FanqieUploadJob={
                id,title:track.title,phase:"uploading",pending:"opening-form",updatedAt:new Date().toISOString(),
                accountKey:journal.accountKey,recordingSha256:input.assets.audio.sha256,input,
                ...(previousRecord?{officialRecord:previousRecord}:{}),
                baselineIds:observed.catalog.rows.map(row=>row.id),
                download:{batchId:journal.id,id:track.id,sourceIdentity:track.source!.audio.identity,
                  audioSha256,originalTitle:track.originalTitle,promptEngine:journal.promptEngines?.[track.id]},
              };
              if(this.options.claimUploadJob)this.options.claimUploadJob(job,uploadReservation);
              uploadJobCommitted=true;
              existing.push(job);
              roundMode=mode;
              roundTitles.add(formTitle);
              staged.push({item,track,input,job});
              await trace.trace("directory:materials","ok",undefined,slot,undefined,
                releasedPreFinalJobCount?{songTitle:track.title,releasedPreFinalJobCount,uploadContinuesInThisRun:true}:undefined);
            }catch(error){
              if(uploadReservation?.owned&&!uploadJobCommitted)this.options.releaseUploadAudio?.(uploadReservation);
              item.issue=failCode(error);
              item.state=item.issue==="FANQIE_AUDIO_ALREADY_RECORDED"||item.issue==="FANQIE_DUPLICATE_AUDIO_IN_BATCH"?"skipped":
                reconciliationReasons.has(item.issue)?"needs_review":"failed";
              const pendingJobId=(error as {fanqiePendingJobId?:string})?.fanqiePendingJobId;
              if(item.state==="needs_review"&&item.issue==="FANQIE_AUDIO_JOB_PENDING"&&pendingJobId)
                item.pendingJobId=pendingJobId;
              if(item.state==="needs_review")journal.issue??=item.issue;
              const details={songTitle:track.title,failureStage,
                ...(item.issue==='FANQIE_ARTIST_NAME_NOT_FOUND'?{missingArtistName:track.singer}:{}),
                failureReason:(error as {fanqieDiagnosticReason?:ReconciliationDiagnostic})?.fanqieDiagnosticReason,
                matchingJobCount:(error as {fanqieMatchingJobCount?:number})?.fanqieMatchingJobCount};
              await trace.trace("directory:materials","error",undefined,slot,error,{...details,otherSongsContinue:true});
            }
          }
          await trace.trace("directory:batch-selection","ok",undefined,undefined,undefined,
            {candidateCount:queued.length,batchLimit:preferences.limit,batchSize:staged.length});
          if(!staged.length){
            const review=journal.items.find(item=>item.state==="needs_review");
            if(review){journal.state="needs_review";journal.issue=review.issue??"FANQIE_RECONCILIATION_REQUIRED";this.save(journal);}
            return;
          }
          journal.active={number,trackIds:staged.map(entry=>entry.item.id),mode:roundMode,signContract:preferences.signContract};
          for(const {item} of staged){item.state="uploading";item.round=number;}
          this.save(journal);
          const activeStaged=()=>staged.filter(({item})=>journal.active?.trackIds.includes(item.id));
          let finalPreflight=false;
          const pending=async(checkpoint:string,index?:number)=>{
            sessionGuard();guard();
            if(checkpoint==="first-step:preflight"){
              if(hash(this.options.configuration())!==journal.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
              const requested=activeStaged();
              if(!requested.length)throw Error("FANQIE_ALL_SONGS_REJECTED");
              const latest=await this.snapshot(journal,{tracks:requested.map(({track:{id,folder}})=>({id,folder}))});
              sessionGuard();guard();
              if(hash(this.options.configuration())!==journal.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
              const currentStaged=activeStaged();
              if(!currentStaged.length)throw Error("FANQIE_ALL_SONGS_REJECTED");
              if(currentStaged.length!==requested.length||currentStaged.some((entry,index)=>entry!==requested[index]))
                throw Error("FANQIE_BATCH_SCOPE_CHANGED");
              for(const {track,input} of currentStaged){
                this.verifyTrack(track,latest.get(track.id));
                await (this.options.verify??verifyFanqieMaterials)(input);
              }
              const fresh=await inspect(currentStaged.flatMap(({track})=>titleQueries(track.title,track.originalTitle)));
              if(fresh.accountId!==account.accountId)throw Error("FANQIE_CATALOG_SCOPE_CHANGED");
              for(const {job} of currentStaged)job.baselineIds=fresh.catalog.rows.map(row=>row.id);
              finalPreflight=true;
            }
            if(this.options.plan)await this.checkPlan(generation);
            if(checkpoint===finalIntent&&!finalPreflight)throw Error("FANQIE_UPLOAD_AUTHORIZATION_REQUIRED");
            for(const entry of index===undefined?activeStaged():[staged[index]]){
              if(!entry||!journal.active?.trackIds.includes(entry.item.id))throw Error("FANQIE_BATCH_SCOPE_CHANGED");
              assertFanqieDownloadTrack(entry.track);
              entry.job.pending=checkpoint;
              this.options.save(entry.job);
            }
            sessionGuard();guard();
          };
          step="directory:form";
          const submittedEditor=await (this.options.executeDirectoryForm??executeFanqieDirectoryForm)(context,staged.map(entry=>entry.input),{
            ...(runPage?{page:runPage}:{}),
            guard:()=>{sessionGuard();guard();},
            checkStopped:this.options.plan?()=>this.checkPlan(generation):undefined,
            intent:pending,trace:trace.trace,watch:trace.watch,
            archiveObserved:async indexes=>{
              const ids=indexes.map(index=>{
                const entry=staged[index];
                if(!entry)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
                return entry.item.id;
              });
              this.markArchiveObserved(journal,ids);
            },
            verifyUnsubmitted:async index=>{
              const entry=staged[index];
              if(!entry||!journal.active?.trackIds.includes(entry.item.id))throw Error("FANQIE_BATCH_SCOPE_CHANGED");
              if(entry.item.archiveObserved||entry.item.workId||entry.job.archiveObservedAt)
                throw Error("FANQIE_SAVED_WORK_READBACK_REQUIRED");
              const account=await inspect(titleQueries(entry.track.title,entry.track.originalTitle));
              if(account.accountId!==entry.input.scope.accountId||account.report.accountKey!==journal.accountKey)
                throw Error("FANQIE_CATALOG_SCOPE_CHANGED");
              const titleKeys=new Set([entry.track.title,entry.track.originalTitle,entry.input.title]
                .filter((title):title is string=>!!title).map(fanqieTitleKey));
              const newMatches=account.catalog.rows.filter(row=>!entry.job.baselineIds.includes(row.id)&&
                titleKeys.has(fanqieTitleKey(row.title)));
              if(newMatches.length){
                await trace.trace("directory:submission-rejection:receipt-check","error",editor,index,
                  Error("FANQIE_SAVED_WORK_READBACK_REQUIRED"),{songTitle:entry.track.title,newRecordCount:newMatches.length});
                throw Error("FANQIE_SAVED_WORK_READBACK_REQUIRED");
              }
              await trace.trace("directory:submission-rejection:receipt-check","ok",editor,index,undefined,
                {songTitle:entry.track.title,newRecordCount:0});
            },
            rejectUnsubmittedSong:async (index,page)=>{
              const entry=staged[index];
              if(!entry)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
              editor=page;
              await this.recycleRejectedSong(journal,entry.item.id,index,trace,generation);
            },
          }).catch(error=>{
            if(failCode(error)==="FANQIE_ALL_SONGS_REJECTED"&&journal.active?.trackIds.length===0&&
              staged.every(({item})=>isFanqieRecycledRejection(item)))return undefined;
            throw error;
          });
          if(!submittedEditor){
            if(editor&&!editor.isClosed()&&editor.url()===formUrl){
              this.directoryEditor={id:journal.id,round:number,page:editor};
              await this.finishRound(journal,generation,trace,true);
            }
            journal.active=undefined;
            this.save(journal);
            await trace.trace("directory:round:rejected","ok");
            return;
          }
          editor=submittedEditor;
          this.directoryEditor={id:journal.id,round:number,page:editor};
          // The editor is the exact Fanqie page used by this batch. Track it even
          // when the browser session was already open or the page left the home route.
          if(!editor.isClosed())this.workPages.set(editor,{id:journal.id,url:editor.url()});
          step="directory:receipts";
          const remainingStaged=staged.filter(({item})=>journal.active?.trackIds.includes(item.id));
          if(!remainingStaged.length)throw Error("FANQIE_ALL_SONGS_REJECTED");
          const jobsById=new Map(existing.map(job=>[job.id,job]));
          const pendingJobRefs=journal.items.flatMap(item=>{
            const job=item.pendingJobId?jobsById.get(item.pendingJobId):undefined;
            return job?[{item,job}]:[];
          });
          await trace.trace(step,"begin",editor,undefined,undefined,{batchSize:remainingStaged.length,
            pendingJobReferenceCount:pendingJobRefs.length,
            pendingJobDownloadIdChangedCount:pendingJobRefs.filter(({item,job})=>job.download?.id!==item.id).length});
          const afterQueries=remainingStaged.flatMap(({job})=>titleQueries(job.title,job.download?.originalTitle).map(query=>({
            ...query,waitForReceipt:true,receiptBaselineIds:job.baselineIds,
          })));
          const after=await inspect(afterQueries);
          this.observeReceipts(journal,after,false);
          this.save(journal);
          const submittedCount=remainingStaged.filter(({item})=>item.state==="uploaded").length;
          const receiptsComplete=submittedCount===remainingStaged.length;
          if(receiptsComplete)await trace.trace(step,"ok",editor,undefined,undefined,
            {batchSize:remainingStaged.length,submittedCount,receiptLookupQueryCount:afterQueries.length});
          await this.recycleUploaded(journal,trace,generation,{page:editor});
          if(!receiptsComplete){
            const unresolved=remainingStaged.filter(({item})=>item.state!=="uploaded").map(({item})=>item.title);
            throw Object.assign(Error("FANQIE_SAVED_WORK_READBACK_REQUIRED"),{fanqieDiagnosticDetails:{
              batchSize:remainingStaged.length,receiptFoundCount:submittedCount,unresolvedCount:unresolved.length,
              pendingSongs:unresolved,receiptLookupQueryCount:afterQueries.length,
            }});
          }
        },{independentDirectory:!!this.options.plan});
        this.save(journal);
        if(journal.active){
          step="directory:contract";
          if(prepareContracts){
            if(await this.prepareContract(journal,config,generation,trace,{editor}))return;
          }else{
            await trace.trace("contract:skipped","ok",editor);
          }
          await this.finishRound(journal,generation,trace);
          journal.active=undefined;
          this.save(journal);
        }
        await trace.trace("directory:round","ok");
      }catch(error){
        const reason=failCode(error);
        journal.state="needs_review";journal.issue=reason;
        for(const item of journal.items){
          if(item.state!=="uploading")continue;
          item.state="needs_review";item.issue=reason;
        }
        for(const job of this.options.jobs()){
          if(job.download?.batchId===journal.id&&job.phase==="uploading")
            this.options.save({...job,phase:"unknown",reason});
        }
        this.save(journal);
        const diagnosticDetails=(error as {fanqieDiagnosticDetails?:Record<string,unknown>})?.fanqieDiagnosticDetails;
        await trace.trace(step,"error",editor,undefined,error,diagnosticDetails);
        const queuedRemaining=journal.items.filter(item=>item.state==="queued").length;
        const pendingSongs=journal.items.filter(item=>item.state==="needs_review").map(item=>item.title);
        if(step==="directory:receipts"&&reason==="FANQIE_SAVED_WORK_READBACK_REQUIRED"&&pendingSongs.length&&queuedRemaining){
          journal.active=undefined;
          journal.issue=undefined;
          journal.state="uploading";
          this.save(journal);
          await trace.trace("directory:continue-after-pending-receipt","ok",undefined,undefined,undefined,
            {pendingSongs,queuedRemaining,uncertainSongsNotRetried:true});
          continue;
        }
        return;
      }
    }
    await this.complete(journal,generation,this.log(journal,journal.round??0));
  }
  private async snapshot(journal:Journal,scope?:FanqieDownloadScope) {
    const archive=await this.scan(scope);
    if(journal.archiveRoot&&(!archive.root||pathKey(archive.root)!==pathKey(journal.archiveRoot)))throw Error("DOWNLOAD_ROOT_CHANGED");
    if(scope&&archive.scanDiagnostics?.failureCode)throw Error("FANQIE_DOWNLOADS_CHANGED");
    return new Map(archive.items.map(track=>[track.id,track]));
  }
  private verifyTrack(track:FanqieDownloadTrack,selected?:FanqieDownloadTrack) {
    if(!selected||hash(selected)!==hash(track))throw Error("FANQIE_DOWNLOADS_CHANGED");
    if(track.coverRepair&&this.options.generateMissingCover){
      for(const file of Object.values(track.coverRepair.source))if(file)assertFanqieDownloadFile(file);
    }else assertFanqieDownloadTrack(track);
  }
  private async recycleRejectedSong(journal:Journal,id:string,songIndex:number,trace:FanqieDirectoryTracePort,generation:number) {
    const active=journal.active;
    const item=journal.items.find(candidate=>candidate.id===id);
    const track=journal.tracks?.find(candidate=>candidate.id===id);
    const job=this.options.jobs().find(candidate=>candidate.download?.batchId===journal.id&&candidate.download?.id===id);
    const trash=this.options.trashDownload;
    if(!active||!active.trackIds.includes(id)||!item||item.state!=="uploading"||!track?.source||!journal.archiveRoot||!trash||
      !job||job.phase!=="uploading"||(job.pending!==finalIntent&&job.pending!=="first-step:submission-rejection:confirm-delete")||
      item.archiveObserved||item.workId||job.archiveObservedAt)
      throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    await trace.trace("directory:submission-rejection:recycle","begin",undefined,songIndex,undefined,{songTitle:item.title});
    try {
      const current=await this.scan();
      const root=path.resolve(journal.archiveRoot);
      if(!current.root||pathKey(root)!==pathKey(path.resolve(current.root)))throw Error("DOWNLOAD_ROOT_CHANGED");
      if(current.scanDiagnostics?.failureCode)throw Error("FANQIE_DOWNLOAD_SCAN_FAILED");
      this.verifyTrack(track,new Map(current.items.map(candidate=>[candidate.id,candidate])).get(id));
      const library=path.resolve(fs.realpathSync.native(this.options.root));
      const libraryPrefix=pathKey(library.endsWith(path.sep)?library:library+path.sep);
      const recordingFolder=path.resolve(path.dirname(track.source.audio.file));
      if(!recordingInDownloadScope(root,track,recordingFolder,current.accountDirectory))
        throw Error("FANQIE_RECYCLE_FILE_SCOPE");
      const protectedFiles=new Set<string>();
      for(const candidate of [...(journal.tracks??[]),...current.items]){
        if(candidate.id!==id){
          for(const file of candidate.relatedFiles??[])protectedFiles.add(pathKey(path.resolve(file)));
          for(const source of [candidate.source?.audio,candidate.source?.cover,candidate.source?.lyrics,candidate.source?.proof])
            if(source)protectedFiles.add(pathKey(path.resolve(source.file)));
        }
      }
      const sources=[track.source.audio,track.source.lyrics,track.source.cover].filter((source):source is NonNullable<typeof source>=>!!source);
      const sourceKeys=sources.map(source=>pathKey(path.resolve(source.file)));
      if(new Set(sourceKeys).size!==sourceKeys.length)throw Error("FANQIE_RECYCLE_FILE_SCOPE");
      for(const source of sources){
        const candidate=path.resolve(source.file),key=pathKey(candidate),relative=path.relative(root,candidate);
        if(pathKey(path.dirname(candidate))!==pathKey(recordingFolder)||
          relative===""||relative.startsWith("..")||path.isAbsolute(relative)||
          candidate===library||key.startsWith(libraryPrefix)||protectedFiles.has(key))
          throw Error("FANQIE_RECYCLE_FILE_SCOPE");
      }
      for(const source of sources){
        this.options.guard(generation);
        await recycleFanqieFile(source,trash,()=>this.options.guard(generation));
        await trace.trace("directory:submission-rejection:recycle:"+
          (source===track.source.audio?"audio":source===track.source.lyrics?"lyrics":"cover"),
        "ok",undefined,songIndex,undefined,{songTitle:item.title});
      }
      item.state="failed";
      item.issue=fanqieRecycledRejectionIssue;
      active.trackIds=active.trackIds.filter(trackId=>trackId!==id);
      this.save(journal);
      this.options.archive(job);
      await trace.trace("directory:submission-rejection:recycle","ok",undefined,songIndex,undefined,
        {songTitle:item.title,deletedMaterialCount:sources.length});
    }catch(error){
      await trace.trace("directory:submission-rejection:recycle","error",undefined,songIndex,error,{songTitle:item.title});
      throw Error("FANQIE_REJECTED_MATERIALS_CLEANUP_FAILED",{cause:error});
    }
  }
  private async prepare(track:FanqieDownloadTrack,config:Configuration,account:CatalogAccount,journal:Journal,
    existing:FanqieUploadJob[],sessionId:string,guard:()=>void,context:BrowserContext) {
    guard();
    const audio=fanqieDirectoryAudio(track);
    if(!audio)throw Error("FANQIE_DOWNLOAD_FILE_INVALID");
    const audioSha256=digest(audio.file);
    const reservation=this.options.reserveUploadAudio?.(account.report.accountKey,audioSha256,journal.id,track.id);
    try {
      const prepared=await this.prepareReserved(track,config,account,journal,existing,sessionId,guard,context,audioSha256);
      return {...prepared,reservation};
    } catch(error) {
      if(reservation?.owned)this.options.releaseUploadAudio?.(reservation);
      throw error;
    }
  }
  private async prepareReserved(track:FanqieDownloadTrack,config:Configuration,account:CatalogAccount,journal:Journal,
    existing:FanqieUploadJob[],sessionId:string,guard:()=>void,context:BrowserContext,audioSha256:string) {
    guard();
    const release=track.release??defaultFanqieDirectoryRelease;
    const formTitle=track.formTitle??track.title;
    const known=(sha256:string,except?:FanqieUploadJob)=>existing.filter(job=>job!==except&&job.accountKey===account.report.accountKey&&
      (job.download?.audioSha256===sha256||job.recordingSha256===sha256));
    const priorMatches=known(audioSha256);
    if(priorMatches.some(job=>job.input.scope.accountId!==account.accountId))throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    const expiredPreFinal=priorMatches.some(job=>job.preparedExpiredAt);
    if(expiredPreFinal){
      if(!priorMatches.every(job=>canRecoverExpiredPreFinal(job,account.catalog)))
        throw Error("FANQIE_PREPARED_MATERIAL_EXPIRED");
    }
    let prior:FanqieUploadJob|undefined=priorMatches[0];
    let releasedPreFinalJobCount=0;
    const differentSource=priorMatches.find(job=>job.download?.id!==track.id&&canRetryBeforeFinalConfirmation(job));
    if(differentSource)throw reconciliationError('existing-audio-job',differentSource.id,priorMatches.length);
    if(priorMatches.length&&(expiredPreFinal||priorMatches.every(canRetryBeforeFinalConfirmation))){
      if(hasOpenUploadEditor(context,this.workPages))throw reconciliationError('upload-editor-open',priorMatches[0].id,priorMatches.length);
      for(const job of priorMatches){
        this.options.archive(job);
        const index=existing.indexOf(job);
        if(index>=0)existing.splice(index,1);
      }
      releasedPreFinalJobCount=priorMatches.length;
      prior=undefined;
    }
    if(prior&&!canRetryDownload(prior,track))
      throw prior.officialRecord?Error("FANQIE_AUDIO_ALREADY_RECORDED"):reconciliationError('existing-audio-job',prior.id,priorMatches.length);
    if(prior&&hasOpenUploadEditor(context,this.workPages))throw reconciliationError('upload-editor-open',prior.id);
    if(this.options.generateMissingCover&&(track.coverRepair||!track.source?.lyrics)){
      const check=async()=>{
        guard();
        await this.options.plan?.check();
        guard();
        if(hash(this.options.configuration())!==journal.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
      };
      const refreshed=await repairFanqieDirectorySidecars(track,async()=>
        (await this.snapshot(journal,{id:track.id,folder:track.folder})).get(track.id),check,this.options.generateMissingCover);
      Object.assign(track,refreshed);
      delete track.coverRepair;
      delete track.issue;
      this.save(journal);
    }
    if(!track.source)throw Error("FANQIE_DOWNLOAD_COVER_REQUIRED");
    const {audio,cover,lyrics,proof}=track.source;
    if(release.proofRequired&&!proof)throw Error("FANQIE_DOWNLOAD_PROOF_REQUIRED");
    const saved=track.artistId?config.artistAuthors?.[track.artistId]:undefined;
    const authors={
      lyricist:saved?.lyricist||track.credits?.lyricist||config.authors.lyricist,
      composer:saved?.composer||track.credits?.composer||config.authors.composer,
      singer:track.singer,
    };
    let lyricText="";
    if(lyrics){
      try { lyricText=new TextDecoder("utf-8",{fatal:true}).decode(fs.readFileSync(lyrics.file)); }
      catch { throw Error("FANQIE_LYRICS_INVALID"); }
      if(lyricText.includes("\0"))throw Error("FANQIE_LYRICS_INVALID");
      if(!lyricText.trim())lyricText="";
    }
    const assets=await (this.options.materials??prepareFanqieWorkMaterials)(this.options.root,{
      title:formTitle,audio:{...audio,sha256:audioSha256},cover:{...cover,sha256:digest(cover.file)},
      lyrics:lyricText,
    },guard,true);
    guard();assertFanqieDownloadTrack(track);
    const staged=(prior&&known(audioSha256,prior)[0])??known(assets.audio.sha256,prior)[0];
    if(staged)throw staged.officialRecord?Error("FANQIE_AUDIO_ALREADY_RECORDED"):reconciliationError('duplicate-audio-hash',staged.id);
    const copyrightProof=proof?{file:proof.file,bytes:proof.bytes,sha256:digest(proof.file)}:undefined;
    // The journal scopes the configured credits locally. The upload form verifies each live selection.
    const input:FanqieDirectorySong={
      workId:"bundle:"+assets.audio.sha256,scope:{accountId:account.accountId,artistId:hash(authors),sessionId},
      title:formTitle,assets,authors,musicType:release.musicType,ai:release.ai,songAttribute:release.songAttribute,
      originalSinger:release.originalSinger,originalWorkId:release.originalWorkId,
      copyrightProof,rightsConfirmed:true,lyricsMatchConfirmed:true,
      coverAuthorization:release.musicType==="cover"?(copyrightProof?.sha256??"publisher-confirmation:"+journal.id):undefined,
    };
    await (this.options.verify??verifyFanqieMaterials)(input);
    guard();
    if(prior){
      if(hasOpenUploadEditor(context,this.workPages))throw reconciliationError('upload-editor-open');
      this.options.archive(prior);
      existing.splice(existing.indexOf(prior),1);
    }
    return {input,audioSha256,previousRecord:prior?.officialRecord,releasedPreFinalJobCount};
  }
  private observeReceipts(journal:Journal,account:CatalogAccount,reconcile:boolean,editorOpen=false) {
    const ids=journal.active?new Set(journal.active.trackIds):undefined;
    const allJobs=this.options.jobs();
    const jobs=new Map(allJobs.filter(job=>job.download?.batchId===journal.id).map(job=>[job.download!.id,job]));
    const jobsById=new Map(allJobs.map(job=>[job.id,job]));
    for(const item of journal.items){
      const pendingWithoutActive=item.state==="needs_review"&&
        (item.issue==="FANQIE_AUDIO_JOB_PENDING"||item.issue==="FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY");
      if(ids&&!ids.has(item.id)&&!item.pendingJobId&&!pendingWithoutActive)continue;
      const job=item.pendingJobId?jobsById.get(item.pendingJobId):jobs.get(item.id);
      if(!job){
        // Missing local evidence does not establish that an earlier upload was rejected.
        if(pendingWithoutActive||item.pendingJobId){
          item.state="needs_review";
          item.issue="FANQIE_AUDIO_JOB_PENDING";
          continue;
        }
        if(item.state==="uploading"||item.state==="needs_review"){
          item.state="failed";item.issue="FANQIE_DOWNLOAD_UPLOAD_NOT_CONFIRMED";
        }
        continue;
      }
      // A pendingJobId is the durable link to the exact broker job selected by
      // source identity or audio SHA during the material scan. A rescan can give
      // the file a new download item ID, so the linked job's original item ID may
      // legitimately differ. Keep the account checks strict in either case.
      const journalJobReferenceMatches=!!item.pendingJobId&&item.pendingJobId===job.id;
      const downloadItemIdMatches=job.download?.id===item.id;
      const accountKeyMatches=job.accountKey===journal.accountKey;
      const platformAccountMatches=job.input.scope.accountId===account.accountId;
      if((!downloadItemIdMatches&&!journalJobReferenceMatches)||!accountKeyMatches||!platformAccountMatches)
        throw Object.assign(Error("FANQIE_BATCH_SCOPE_CHANGED"),{fanqieDiagnosticDetails:{songTitle:item.title,
          journalJobReferenceMatches,downloadItemIdMatches,accountKeyMatches,platformAccountMatches}});
      const titled=account.catalog.rows.filter(row=>row.title===job.title);
      const newRecords=job.pending===finalIntent?titled.filter(row=>!job.baselineIds.includes(row.id)):[];
      // A later batch may already own the only visible same-title receipt.
      if(newRecords.length&&journalJobReferenceMatches&&job.download?.batchId!==journal.id&&
        journal.items.some(other=>other.id!==item.id&&(other.workId===newRecords[0].id||
          fanqieTitleKey(other.title)===fanqieTitleKey(job.title)))){
        item.state="needs_review";
        item.issue="FANQIE_AUDIO_JOB_PENDING";
        continue;
      }
      const savedRecord=job.officialRecord&&titled.find(row=>row.id===job.officialRecord!.id);
      const records=newRecords.length?newRecords:savedRecord?[savedRecord]:[];
      if(records.length!==1){
        if(reconcile&&!job.officialRecord&&job.pending&&job.pending!==finalIntent&&!editorOpen&&
          (job.preparedExpiredAt?canRecoverExpiredPreFinal(job,account.catalog):
            checkFanqieUploadTitle(account.catalog,job.title,job.download?.originalTitle).allowed)){
          // A status check can clear an interrupted draft, but cannot authorize another transfer.
          this.options.archive(job);
          item.state="failed";item.issue="FANQIE_DOWNLOAD_UPLOAD_NOT_CONFIRMED";
          item.workId=undefined;item.officialStatus=undefined;item.pendingJobId=undefined;
        }else{
          item.state="needs_review";
          item.issue=job.pending===finalIntent&&!job.officialRecord
            ?"FANQIE_AUDIO_JOB_PENDING":"FANQIE_RECONCILIATION_REQUIRED";
        }
        continue;
      }
      const record=records[0];
      item.workId=record.id;item.officialStatus=record.officialStatus;
      if(record.stage==="unknown"||!reconcile&&record.stage!=="contract_pending"){
        item.state="needs_review";item.issue="FANQIE_CATALOG_STATUS_UNVERIFIED";
        continue;
      }
      this.options.save({...job,phase:record.stage==="contract_pending"?"contract_pending":"recorded",
        officialRecord:record,pending:null,reason:undefined});
      item.state="uploaded";item.issue=undefined;item.pendingJobId=undefined;
    }
  }
  private async prepareContract(journal:Journal,config:Configuration|null,generation:number,trace:FanqieDirectoryTracePort,
    {editor,catalog}:{editor?:Page;catalog?:FanqieCatalog}={}) {
    const active=journal.active;
    const selected=journal.items.filter(item=>(!active||active.trackIds.includes(item.id))&&item.state==="uploaded"&&item.workId);
    const pending=selected.filter(item=>item.officialStatus==="待授权");
    if(!pending.length)return false;
    const resume=!!active&&!!catalog&&pending.every(item=>catalog.rows.some(row=>
      row.id===item.workId&&row.title===item.title&&row.contract));
    const watching=this.signatureFor(journal)?.canContinue();
    if((active?.contractPrepared||journal.state==="awaiting_signature")&&(!resume||watching)){
      if(active&&!watching&&!this.hasSignatureEvidence(journal,active))
        journal.issue??="FANQIE_AUTHORIZATION_RECONCILIATION_REQUIRED";
      journal.state="awaiting_signature";this.save(journal);
      return true;
    }
    const preference=config?.authorizationPreference;
    if(!preference||hash(config)!==journal.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
    const ids=selected.map(item=>item.workId!);
    if(new Set(ids).size!==ids.length)throw Error("FANQIE_AUTHORIZATION_WORK_MISMATCH");
    const formTitles=editor&&new Map(journal.tracks?.map(track=>[track.id,track.formTitle]));
    const observe=(page:Page,signing?:FanqieExistingSigningPage,generationRequestedAt?:number)=>{
      if(!active)return;
      this.directoryEditor={id:journal.id,round:active.number,page,contractId:signing?.contractId};
      this.watchSignature(journal,active,page,trace,generation,signing,generationRequestedAt);
      this.workPages.set(page,{id:journal.id,url:page.url()});
    };
    const verified=await (this.options.authorize??authorizeFanqieRecords)(this.options.root,this.options.session,journal.accountKey,
      ids,{...preference,mode:active?.mode??preference.mode},
      this.options.plan?()=>this.checkPlan(generation):()=>this.options.guard(generation),this.options.stateDirectory,true,
      {uploadedPage:editor,trace,resume,records:selected.map(item=>({id:item.workId!,title:item.title})),
        uploadedTitles:formTitles?selected.map(item=>formTitles.get(item.id)??item.title):undefined,
        directPreview:journal.requireSecurityVerification,onPreview:observe,
        beforeGenerate:active&&journal.requireSecurityVerification&&active.contractGenerationRequestedAt===undefined?async page=>{
          if(this.options.plan)await this.checkPlan(generation);
          this.options.guard(generation);
          active.contractGenerationRequestedAt=Date.now();
          active.contractPrepared=true;
          journal.state="awaiting_signature";
          this.save(journal);
          observe(page,undefined,active.contractGenerationRequestedAt);
        }:undefined,
      });
    if(!verified.some(row=>row.phase==="awaiting_signature"))return false;
    if(active)active.contractPrepared=true;
    journal.issue=undefined;
    journal.state="awaiting_signature";
    this.save(journal);
    return true;
  }
  async releasePendingReceipts() {
    const plan=this.options.plan;
    const generation=this.options.generation();
    this.options.guard(generation);
    if(!plan?.accountId||!plan.accountKey||!plan.configurationHash)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    await this.checkPlan(generation);
    const journal=this.read();
    if(!journal||journal.id!==plan.id||journal.accountKey!==plan.accountKey||
      journal.configurationHash!==plan.configurationHash||journal.state!=="needs_review")
      throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    const pendingItems=journal.items.filter(item=>item.state==="needs_review"&&item.issue==="FANQIE_AUDIO_JOB_PENDING");
    if(!pendingItems.length)throw Error("FANQIE_PENDING_RECEIPT_NOT_FOUND");
    const snapshot=await this.snapshot(journal);
    const jobs=this.options.jobs();
    const releases=pendingItems.map(item=>{
      const track=journal.tracks?.find(candidate=>candidate.id===item.id);
      if(!track?.source)throw Error("FANQIE_RELEASE_SCOPE_CHANGED");
      this.verifyTrack(track,snapshot.get(item.id));
      const audioSha256=digest(track.source.audio.file);
      const sameAudio=(job:FanqieUploadJob)=>job.recordingSha256===audioSha256||job.download?.audioSha256===audioSha256;
      // plan.accountId is the local account-profile UUID. The job's
      // input.scope.accountId is the numeric UID from Fanqie itself, so they
      // must never be compared. This broker already reads only the selected
      // local account's state directory; accountKey verifies the official UID.
      const referenced=item.pendingJobId?jobs.find(job=>job.id===item.pendingJobId):undefined;
      if(referenced&&(referenced.accountKey!==plan.accountKey||!sameAudio(referenced)))
        throw Error("FANQIE_RELEASE_SCOPE_CHANGED");
      const matches=jobs.filter(job=>job.accountKey===plan.accountKey&&sameAudio(job));
      // A previous release may have archived only the journal-linked job while
      // another unresolved job for this exact audio remained active. Release all
      // matching unresolved jobs for this account, but keep any confirmed or
      // differently-staged job protected.
      if(matches.some(job=>job.phase!=="unknown"||job.pending!==finalIntent||job.officialRecord||job.archiveObservedAt))
        throw Error("FANQIE_RELEASE_SCOPE_CHANGED");
      return {item,audioSha256,jobCount:matches.length,matches};
    });
    await this.checkPlan(generation);
    this.options.guard(generation);
    const releaseJobs=[...new Map(releases.flatMap(({matches})=>matches).map(job=>[job.id,job])).values()];
    const releaseHashes=new Set(releases.map(({audioSha256})=>audioSha256));
    const trace=this.log(journal,journal.round??0);
    for(const job of releaseJobs)this.options.archive(job);
    const remaining=this.options.jobs().some(job=>job.accountKey===plan.accountKey&&
      (releaseHashes.has(job.recordingSha256??"")||releaseHashes.has(job.download?.audioSha256??"")));
    if(remaining)throw Error("FANQIE_RELEASE_SCOPE_CHANGED");
    for(const {item,jobCount} of releases){
      item.pendingJobId=undefined;
      item.issue="FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY";
      this.save(journal);
      await trace.trace("directory:pending-receipt:release","ok",undefined,undefined,undefined,
        {songTitle:item.title,matchingJobCount:jobCount,archivedJobCount:releaseJobs.length,reuploadRequiresNewPlanRun:true});
    }
    journal.issue="FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY";
    journal.state="needs_review";
    this.save(journal);
    return {releasedCount:releases.length,archivedJobCount:releaseJobs.length,titles:releases.map(({item})=>item.title)};
  }
  async reconcile({afterSignature,continuation,showSigning}:{
    afterSignature?:SignatureScope;
    continuation?:{batchId:string;preferences?:FanqieDirectoryPreferences;retryUnsubmittedId?:string;confirmUnsubmitted?:true};
    showSigning?:string;
  } = {}) {
    const generation=this.options.generation();
    this.options.guard(generation);
    if(this.options.plan)await this.checkPlan(generation);
    const journal=this.read();
    if(!journal)throw Error("FANQIE_JOB_NOT_FOUND");
    if(showSigning&&(showSigning!==journal.id||journal.state!=='awaiting_signature'))
      throw Error('FANQIE_BATCH_SCOPE_CHANGED');
    if(afterSignature&&(journal.id!==afterSignature.id||journal.active?.number!==afterSignature.round||
      journal.state!=="awaiting_signature"||!this.hasSignatureEvidence(journal,journal.active)))return this.publicBatch(journal);
    const config=this.options.configuration();
    const active=journal.active;
    const signActiveRound=active?.signContract??journal.preferences?.signContract??true;
    const prepareContracts=journal.prepareContracts||signActiveRound;
    if(continuation){
      if(continuation.batchId!==journal.id)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
      if(continuation.preferences&&journal.tracks&&
        (journal.items.some(item=>item.state==="queued")||!!continuation.retryUnsubmittedId)){
        if((journal.prepareContracts||continuation.preferences.signContract)&&!config?.authorizationPreference)
          throw Error("FANQIE_CONFIGURATION_REQUIRED");
        // Older rounds only recorded their signing choice in the run preferences.
        if(active)active.signContract=signActiveRound;
        journal.preferences=continuation.preferences;
        this.save(journal);
      }
    }
    const trace=this.log(journal,journal.active?.number??journal.round??0);
    let receiptsVerified=false,editorOpen=false;
    try {
      if(showSigning)await this.options.session.ui('open');
      await this.connect(generation,trace,journal.state==='awaiting_signature');
      const activeIds=active&&new Set(active.trackIds);
      const allJobs=this.options.jobs();
      const jobsById=new Map(allJobs.map(job=>[job.id,job]));
      const pendingJobRefs=journal.items.flatMap(item=>{
        const job=item.pendingJobId?jobsById.get(item.pendingJobId):undefined;
        return job?[{item,job}]:[];
      });
      await trace.trace("directory:reconcile","begin",undefined,undefined,undefined,{
        pendingJobReferenceCount:pendingJobRefs.length,
        pendingJobDownloadIdChangedCount:pendingJobRefs.filter(({item,job})=>job.download?.id!==item.id).length,
      });
      const referencedJobIds=new Set(journal.items.flatMap(item=>item.pendingJobId?[item.pendingJobId]:[]));
      const queries:FanqieCatalogQuery[]=allJobs.filter(job=>referencedJobIds.has(job.id)||
        job.download?.batchId===journal.id&&(!activeIds||activeIds.has(job.download.id))).flatMap(job=>
        job.officialRecord ? [{title:job.title,id:job.officialRecord.id}] :
          titleQueries(job.title,job.download?.originalTitle).map(query=>
            !activeIds&&referencedJobIds.has(job.id)&&job.pending===finalIntent
              ?{...query,waitForReceipt:true,receiptBaselineIds:job.baselineIds}:query));
      const account=await this.options.session.run(async(context,guard)=>{
        const page=this.options.plan?await this.runPage(journal,context,guard,trace):undefined;
        editorOpen=hasOpenUploadEditor(context,this.workPages);
        const current=await this.options.session.inspect(context,guard,false,trace,queries,page);
        this.options.guard(generation);this.checkCatalog(current,journal);
        if(afterSignature&&!roundReceipts(journal,current.catalog,!!journal.prepareContracts))return null;
        journal.accountKey=current.report.accountKey;
        if(showSigning)return current;
        const previousStates=new Map(journal.items.map(item=>[item.id,item.state]));
        this.observeReceipts(journal,current,true,editorOpen);
        for(const item of journal.items)if(previousStates.get(item.id)!=="failed"&&item.state==="failed"&&
          item.issue==="FANQIE_DOWNLOAD_UPLOAD_NOT_CONFIRMED"){
          await trace.trace("directory:reconcile:retry-unsent","ok",undefined,undefined,undefined,
            {songTitle:item.title,finalConfirmationNotSent:true});
        }
        return current;
      },{independentDirectory:!!this.options.plan});
      if(!account)return this.publicBatch(journal);
      receiptsVerified=true;
      if(showSigning){
        await this.prepareContract(journal,config,generation,trace,{catalog:account.catalog});
        return this.publicBatch(journal);
      }
      this.save(journal);
      await this.recycleUploaded(journal,trace,generation);
      if(continuation?.retryUnsubmittedId){
        if(!continuation.confirmUnsubmitted)throw Error("FANQIE_RETRY_CONFIRMATION_REQUIRED");
        const id=continuation.retryUnsubmittedId;
        const item=journal.items.find(candidate=>candidate.id===id);
        if(item?.state==="uploaded"){
          await trace.trace("directory:retry-confirmed-unsubmitted","ok",undefined,undefined,undefined,
            {songTitle:item.title,alreadyUploaded:true});
        }else{
          const track=journal.tracks?.find(candidate=>candidate.id===id);
          const job=continuation.retryUnsubmittedId&&item?.pendingJobId
            ?this.options.jobs().find(candidate=>candidate.id===item.pendingJobId)
            :this.options.jobs().find(candidate=>candidate.download?.batchId===journal.id&&candidate.download.id===id);
          if(!item||item.state!=="needs_review"||item.issue!=="FANQIE_AUDIO_JOB_PENDING"||item.workId||
            !track?.source||!job||(job.phase!=="unknown"&&job.phase!=="uploading")||
            job.pending!==finalIntent||job.officialRecord||job.archiveObservedAt||
            job.accountKey!==journal.accountKey||job.input.scope.accountId!==account.accountId||
            job.title!==item.title||job.download?.sourceIdentity!==track.source.audio.identity||editorOpen)
            throw Error("FANQIE_RETRY_SCOPE_CHANGED");
          this.options.archive(job);
          item.state="queued";
          item.issue=undefined;
          item.workId=undefined;
          item.officialStatus=undefined;
          item.pendingJobId=undefined;
          await trace.trace("directory:retry-confirmed-unsubmitted","ok",undefined,undefined,undefined,
            {songTitle:item.title,userConfirmedNoOfficialRecord:true});
        }
      }
      const unresolved=journal.items.find(item=>item.state==="needs_review");
      const refreshAfterVerification=active&&journal.prepareContracts&&!signActiveRound&&journal.requireSecurityVerification&&
        this.hasSignatureEvidence(journal,active);
      const pendingContractIssue=journal.state==="awaiting_signature"?journal.issue:undefined;
      journal.issue=unresolved?.issue;
      if(unresolved&&!refreshAfterVerification&&!journal.items.some(item=>item.state==="queued")){
        journal.state="needs_review";this.save(journal);return this.publicBatch(journal);
      }
      if(unresolved)journal.state="uploading";
      if(prepareContracts&&(!journal.tracks||active)){
        journal.issue=pendingContractIssue;
        if(journal.prepareContracts&&active&&this.hasSignatureEvidence(journal,active)){
          journal.state="awaiting_signature";
          const receipt=roundReceipts(journal,account.catalog,true);
          if(!receipt){this.save(journal);return this.publicBatch(journal);}
          journal.issue=undefined;
          if(signActiveRound&&!receipt.fullySigned){
            this.save(journal);
            if(!afterSignature&&!this.signatureFor(journal)?.canContinue())
              await this.prepareContract(journal,config,generation,trace,{catalog:account.catalog});
            return this.publicBatch(journal);
          }
          await trace.trace(receipt.fullySigned?"contract:signed-receipts":"contract:generated-receipts","ok");
        }else{
          if(await this.prepareContract(journal,config,generation,trace,{catalog:account.catalog}))return this.publicBatch(journal);
          journal.issue=undefined;
        }
      }
      if(refreshAfterVerification)
        await this.enqueueLocalRemainder(journal,generation,trace);
      await this.finishRound(journal,generation,trace);
      journal.active=undefined;
      await trace.trace("directory:reconcile","ok");
      if(journal.tracks&&journal.items.some(item=>item.state==="queued")){
        if(config&&hash(config)===journal.configurationHash)await this.run(journal,config,generation);
        else{
          const code="FANQIE_CONFIGURATION_CHANGED";
          journal.issue=code;
          for(const item of journal.items)if(item.state==="queued"){item.state="failed";item.issue=code;}
          journal.state="complete";
          await trace.trace("directory:next-round","error",undefined,undefined,Error(code));
        }
      }else{
        await this.complete(journal,generation,trace);
        return this.publicBatch(journal);
      }
    }catch(error){
      const diagnosticDetails=(error as {fanqieDiagnosticDetails?:Record<string,unknown>})?.fanqieDiagnosticDetails;
      if(showSigning){
        await Promise.resolve(trace.trace('contract:open-signing-window','error',undefined,undefined,error)).catch(()=>{});
        throw error;
      }
      if(afterSignature&&!receiptsVerified){
        await trace.trace("directory:reconcile","error",undefined,undefined,error,diagnosticDetails);
        return this.publicBatch(journal);
      }
      journal.state="needs_review";journal.issue=failCode(error);
      await trace.trace("directory:reconcile","error",undefined,undefined,error,diagnosticDetails);
    }
    this.save(journal);
    return this.publicBatch(journal);
  }
  private async finishRound(journal:Journal,generation:number,trace:FanqieDirectoryTracePort,rejected=false) {
    const more=journal.items.some(item=>item.state==="queued");
    const watch=this.signatureFor(journal);
    if(more&&journal.prepareContracts&&journal.active?.signContract===false)await watch?.closeCompletedPopup();
    watch?.stop();
    const editor=this.directoryEditor;
    if(!editor||editor.id!==journal.id||editor.round!==journal.active?.number)return;
    this.directoryEditor=undefined;
    const {page,contractId}=editor;
    if(page.isClosed())return;
    const expectedUrl=rejected?formUrl:contractId?fanqieContractUrl(contractId):undefined;
    if(expectedUrl?page.url()!==expectedUrl:!isFanqieAuthorizationPage(page))return;
    this.options.guard(generation);
    const url=page.url();
    this.workPages.set(page,{id:journal.id,url});
    if(!more)return;
    try {
      await trace.trace("directory:return-home","begin",page);
      this.options.guard(generation);
      if(page.isClosed()||page.url()!==url)throw Error("FANQIE_PAGE_SCOPE_CHANGED");
      await page.goto(fanqieHomeUrl,{waitUntil:"domcontentloaded",timeout:20_000});
      if(page.url()===fanqieHomeUrl)this.workPages.set(page,{id:journal.id,url:fanqieHomeUrl});
      await trace.trace("directory:return-home","ok",page);
    } catch(error) {
      await trace.trace("directory:return-home","error",page,undefined,error);
    }
  }
  /** Refresh this account's local queue after an unsigned contract is verified. */
  private async enqueueLocalRemainder(journal:Journal,generation:number,trace:FanqieDirectoryTracePort) {
    if(!journal.tracks||!journal.archiveRoot)return 0;
    const before=journal.items.filter(item=>item.state==="queued").length;
    const scanned=await this.previewInputs(generation);
    const scanIssue=scanned.preview.rootIssue;
    const noAudio=scanIssue==="FANQIE_DOWNLOAD_AUDIO_NOT_FOUND"&&scanned.archive.items.length===0;
    if(scanIssue&&!noAudio)throw Error(scanIssue);
    if(!scanned.config||hash(scanned.config)!==journal.configurationHash)throw Error("FANQIE_CONFIGURATION_CHANGED");
    if(!scanned.archive.root||pathKey(scanned.archive.root)!==pathKey(journal.archiveRoot))throw Error("DOWNLOAD_ROOT_CHANGED");
    if(this.options.plan)await this.checkPlan(generation);

    if(noAudio){
      for(const item of journal.items){
        if(item.state!=="queued")continue;
        item.state="skipped";
        item.issue=scanIssue;
      }
      await trace.trace("directory:next-round:no-audio","ok",undefined,undefined,undefined,
        {candidateCount:0,readyCount:0,queuedBefore:before,addedCount:0,queuedAfter:0,batchLimit:journal.preferences?.limit});
      this.save(journal);
      return 0;
    }

    const known=new Set(journal.items.map(item=>item.id));
    const ready=new Map(scanned.preview.items.filter(item=>!item.issue).map(item=>[item.id,item]));
    const added=scanned.archive.items.filter(track=>!known.has(track.id)&&ready.has(track.id));
    const knownTracks=new Set(journal.tracks.map(track=>track.id));
    for(const track of added){
      if(knownTracks.has(track.id))continue;
      journal.tracks.push(track);
      journal.items.push({...ready.get(track.id)!,state:"queued"});
      knownTracks.add(track.id);
    }
    journal.promptEngines={...journal.promptEngines,...scanned.archive.promptEngines};
    const issueCounts=scanned.preview.items.reduce<Record<string,number>>((counts,item)=>{
      if(item.issue)counts[item.issue]=(counts[item.issue]??0)+1;
      return counts;
    },{});
    const blockedItems=scanned.preview.items.flatMap(item=>item.issue?[{songTitle:item.title,issue:item.issue,
      ...(item.issue==='FANQIE_ARTIST_NAME_NOT_FOUND'?{missingArtistName:item.singer}:{})}]:[]);
    await trace.trace("directory:next-round","ok",undefined,undefined,undefined,{candidateCount:scanned.archive.items.length,readyCount:ready.size,
        queuedBefore:before,addedCount:added.length,queuedAfter:journal.items.filter(item=>item.state==="queued").length,
        batchLimit:journal.preferences?.limit,issueCounts,blockedItems});
    this.save(journal);
    return added.length;
  }
  private async complete(journal:Journal,generation:number,trace:FanqieDirectoryTracePort) {
    // The initial scan can precede the last round by many minutes. Recheck only
    // inherited final intents after processing new work, never queue a transfer here.
    if(!journal.active&&journal.items.some(item=>item.round&&item.state==="uploaded")&&
      journal.items.some(item=>item.pendingJobId&&item.issue==="FANQIE_AUDIO_JOB_PENDING"))
      await this.checkPendingReceipts(journal,generation,trace,"receipts-only");
    const unresolved=journal.items.filter(item=>item.state==="needs_review");
    const review=unresolved[0];
    const settled=journal.items.every(isFanqieDownloadItemSettled);
    journal.state=review?"needs_review":"complete";
    if(review)journal.issue??=review.issue??"FANQIE_RECONCILIATION_REQUIRED";
    if(settled&&journal.items.some(isFanqieRecycledRejection)&&!journal.items.some(item=>item.state==="uploaded"))
      journal.issue??="FANQIE_ALL_SONGS_REJECTED";
    this.save(journal);
    await trace.trace("directory:complete",review?"error":"ok",undefined,undefined,review?Error(journal.issue):undefined,{
      candidateCount:journal.items.length,submittedCount:journal.items.filter(item=>item.state==="uploaded").length,
      unresolvedCount:unresolved.length,pendingSongs:unresolved.map(item=>item.title),uncertainSongsNotRetried:!!review,
    });
    if(journal.active||journal.issue||!settled)return;

    const owned=new Map([...this.workPages].filter(([,owner])=>owner.id===journal.id));
    for(const page of owned.keys())this.workPages.delete(page);
    if(!owned.size||!this.options.session.status().connected)return;
    const matches=(page:Page)=>{
      const owner=owned.get(page);
      if(!owner||page.isClosed())return false;
      const url=page.url();
      if(url===owner.url)return true;
      // An upload or authorization page can return to the creator menu after its last receipt.
      return owner.signing?URL.canParse(url)&&new URL(url).origin===new URL(owner.url).origin:completedUploadLandingPages.has(url);
    };
    let page:Page|undefined;
    try{
      await this.options.session.run(async(context,guard)=>{
        page=context.pages().find(matches);
        if(!page)return;
        await trace.trace("directory:close-window","begin",page);
        this.options.guard(generation);guard();
        const pages=context.pages().filter(tab=>!tab.isClosed());
        // A plan run owns its own window, never the shared logged-in account context.
        if(!this.options.plan&&pages.length&&pages.every(matches))await context.close();
        else for(const tab of pages){
          this.options.guard(generation);guard();
          if(matches(tab))await tab.close();
        }
        await trace.trace("directory:close-window","ok");
      },{independentDirectory:!!this.options.plan});
    }catch(error){
      // Closing the browser is independent of the already saved upload result.
      try{await trace.trace("directory:close-window","error",page,undefined,error);}catch{}
    }
  }
  private signatureFile(journal:Journal,active:Round) {
    return path.join(this.runFolder(journal.id),"verification-"+active.number+".json");
  }
  private signatureBinding(journal:Journal,active:Round) {
    const records=journal.items.filter(item=>active.trackIds.includes(item.id)&&item.state==="uploaded"&&item.workId)
      .map(item=>({id:item.workId!,title:item.title})).sort((a,b)=>a.id.localeCompare(b.id));
    if(!records.length||records.length!==active.trackIds.length||new Set(records.map(item=>item.id)).size!==records.length)
      return;
    return {id:journal.id,round:active.number,accountKey:journal.accountKey,receiptsHash:hash(records)};
  }
  private hasSignatureEvidence(journal:Journal,active:Round) {
    const binding=this.signatureBinding(journal,active);
    if(!binding)return false;
    try {
      const record=JSON.parse(fs.readFileSync(this.signatureFile(journal,active),"utf8"));
      return !!record&&typeof record.observedAt==="string"&&Number.isFinite(Date.parse(record.observedAt))&&
        (!journal.requireSecurityVerification||record.stage==="security_verification")&&
        Object.entries(binding).every(([key,value])=>record[key]===value);
    }catch{return false;}
  }
  /** Observe the user-operated signing page without reading verification fields. */
  private watchSignature(journal:Journal,active:Round,page:Page,trace:FanqieDirectoryTracePort,generation:number,
    signing?:FanqieExistingSigningPage,generationRequestedAt?:number) {
    const contractUrl=signing&&fanqieContractUrl(signing.contractId);
    const inScope=()=>!page.isClosed()&&(contractUrl?page.url()===contractUrl:isFanqieAuthorizationPage(page));
    if(!inScope())throw Error("FANQIE_AUTHORIZATION_SCOPE_CHANGED");
    this.signatureWatch?.stop();
    const binding=this.signatureBinding(journal,active);
    if(!binding)throw Error("FANQIE_AUTHORIZATION_WORK_MISMATCH");
    const popups=new Map<Page,{owned:Promise<boolean>;openedAt:number}>();
    let generationStarted=generationRequestedAt??(signing?Date.now():undefined);
    const onPopup=(popup:Page)=>{
      if((inScope()||generationStarted!==undefined)&&popup.context()===page.context())
        popups.set(popup,{owned:popup.opener().then(owner=>owner===page).catch(()=>false),openedAt:Date.now()});
    };
    page.on("popup",onPopup);
    if(signing)onPopup(signing.popup);
    const stopTrace=trace.watch(page);
    const signingTraces=new Map<Page,{url:string;detach:()=>void}>();
    let verifiedPopup:{page:Page;url:string}|undefined;
    let observed=this.hasSignatureEvidence(journal,active),busy=false,stopped=false,nextCheck=0,nextPlanCheck=0,sawGeneration=false;
    if(observed&&journal.requireSecurityVerification)this.markArchiveObserved(journal,active.trackIds);
    const verifiedStage:FanqieSignatureStage=journal.prepareContracts&&active.signContract===false?"verify_generated_contract":"complete_signing";
    const followSigning=verifiedStage==="complete_signing";
    let signingOwner:Page|undefined;
    let documentSeen=false;
    let autoMachine:ContractSigningMachine|undefined;
    let autoPopup:Page|undefined;
    // "是，签署后继续" lets the machine complete identity codes, signature and
    // the post-signature check. "否，合同生成后继续" never enters this path.
    // The renderer only forwards SMS while the signing UI is mounted and opted into
    // this batch; until the first snapshot arrives (and in headless/tests without
    // the bridge) the legacy observation/pause flow remains in charge.
    const autoSignActive=()=>{
      if(!followSigning||active.signContract===false||!this.options.readContractSms)return false;
      try{return this.options.readContractSms()!==undefined;}catch{return false;}
    };
    const watchSigningDocument=(popup:Page,url:string)=>{
      if(signingTraces.get(popup)?.url===url)return;
      signingTraces.get(popup)?.detach();
      const release=trace.watchSigningPage?.(popup,url);
      const detach=()=>{
        popup.off("framenavigated",onNavigation);
        release?.();
        signingTraces.delete(popup);
      };
      const onNavigation=(frame:Frame)=>{
        if(frame!==popup.mainFrame())return;
        if(verifiedPopup?.page===popup)verifiedPopup=undefined;
        detach();
      };
      popup.on("framenavigated",onNavigation);
      signingTraces.set(popup,{url,detach});
    };
    const stop=()=>{
      stopped=true;clearInterval(timer);page.off("popup",onPopup);stopTrace();
      autoMachine?.stop();
      autoMachine=undefined;
      for(const {detach} of signingTraces.values())detach();
      signingTraces.clear();
      if(this.signatureWatch===watch)this.signatureWatch=undefined;
    };
    const watch:SignatureWatch={id:journal.id,round:active.number,
      stage:observed?verifiedStage:signing?"open_existing_contract":generationRequestedAt!==undefined?"generating":"manual_confirmation",
      canContinue:()=>{
        if(stopped||watch.issue==="FANQIE_CONTRACT_LINK_NOT_READY")return false;
        if(!observed)return inScope()||generationStarted!==undefined;
        const existingLinkIsLoading=!!signing&&!signing.popup.isClosed()&&
          Date.now()-(generationStarted??0)<signingPopupLoadGraceMs;
        return !!verifiedPopup&&!verifiedPopup.page.isClosed()||existingLinkIsLoading;
      },
      closeCompletedPopup:async()=>{
        const popup=verifiedPopup?.page;
        if(popup&&!popup.isClosed()&&popup.url()===verifiedPopup?.url)await popup.close().catch(()=>undefined);
      },stop};
    const error=async (step:string,code:string,source=page)=>{
      if(watch.issue===code)return;
      watch.issue=code;
      await trace.trace(step,"error",source,undefined,Error(code));
    };
    const pause=async (step:string,code:string,source=page)=>{
      const current=this.read();
      if(current?.id===journal.id&&current.active?.number===active.number&&current.state==="awaiting_signature"){
        current.issue=code;
        this.save(current);
      }
      await error(step,code,source);
      stop();
    };
    const tick=async()=>{
      if(stopped||busy)return;
      let failedProbe:Page|undefined;
      busy=true;
      try {
        this.options.guard(generation);
        if(this.options.plan&&Date.now()>=nextPlanCheck){
          nextPlanCheck=Date.now()+12_000;
          await this.checkPlan(generation);
        }
        for(const popup of popups.keys())if(popup.isClosed()){
          popups.delete(popup);
          signingTraces.get(popup)?.detach();
          signingTraces.delete(popup);
        }
        const inspectPopups=async()=>{
          const candidates=await Promise.all([...popups].map(async ([popup,{owned,openedAt}])=>{
            if(!await owned||popup.isClosed())return {popup,url:"",stage:undefined,loading:false};
            const url=popup.url();
            const stage=await readFanqieSigningPage(popup,followSigning&&(!signingOwner||signingOwner===popup)).catch(error=>{
              failedProbe=popup;
              throw error;
            });
            if(stage&&url===popup.url()&&!popup.isClosed())watchSigningDocument(popup,url);
            return {popup,url,stage:popup.url()===url?stage:undefined,loading:Date.now()-openedAt<signingPopupLoadGraceMs};
          }));
          return candidates;
        };
        if(!observed){
          if(generationStarted!==undefined&&Date.now()-generationStarted>=contractGenerationTimeoutMs){
            await pause("contract:generation","FANQIE_CONTRACT_GENERATION_TIMEOUT");
            return;
          }
          const ownsPage=inScope();
          const atPreview=ownsPage&&!signing;
          const visibleText=(text:string)=>page.getByText(text,{exact:true}).filter({visible:true}).count();
          const generating=atPreview&&await visibleText("合同生成中")>0;
          const handoff=atPreview&&await visibleText("已跳转签约页")===1;
          if((generating||handoff)&&generationStarted===undefined){
            generationStarted=Date.now();
            await trace.trace("contract:generation","begin",page);
          }
          if(generating){
            sawGeneration=true;
            watch.issue=undefined;
            watch.stage="generating";
          }else if(!generating&&handoff&&watch.stage!=="open_signing_page"){
            watch.stage="open_signing_page";
            await trace.trace("contract:generation","ok",page);
            await trace.trace("contract:verification-window","begin",page);
          }else if(atPreview&&!handoff&&sawGeneration&&watch.stage==="generating"&&await visibleText("确认签署")===1){
            watch.stage="manual_confirmation";
            generationStarted=undefined;
            sawGeneration=false;
            await error("contract:generation","FANQIE_CONTRACT_GENERATION_FAILED");
          }
          if(!generating){
            const candidates=await inspectPopups();
            const signing=candidates.filter(candidate=>candidate.stage==="security_verification"||
              isVerificationError(candidate.stage)||
              !journal.requireSecurityVerification&&candidate.stage==="signing");
            const candidate=signing.length===1?signing[0]:undefined;
            const openPages=page.context().pages();
            if(candidate&&openPages.includes(page)&&candidate.popup!==page&&openPages.includes(candidate.popup)&&
              !page.isClosed()&&!candidate.popup.isClosed()&&candidate.popup.url()===candidate.url){
              this.options.guard(generation);
              if(stopped)return;
              const evidence=this.signatureFile(journal,active);
              if(isVerificationError(candidate.stage)&&!autoSignActive()){
                await pause("contract:verification-window",verificationErrors[candidate.stage],candidate.popup);
                return;
              }
              signingOwner=candidate.popup;
              if(!this.hasSignatureEvidence(journal,active))
                fs.writeFileSync(evidence,JSON.stringify({...binding,stage:candidate.stage,observedAt:new Date().toISOString()}),{flag:"wx"});
              if(candidate.stage==="security_verification")this.markArchiveObserved(journal,active.trackIds);
              observed=true;
              verifiedPopup={page:candidate.popup,url:candidate.url};
              this.workPages.set(candidate.popup,{id:journal.id,url:candidate.url,signing:true});
              watch.issue=undefined;
              if(watch.stage==="generating")await trace.trace("contract:generation","ok",page);
              watch.stage=verifiedStage;
              await trace.trace("contract:verification-window","ok",verifiedPopup.page);
            }else if(signing.length>1){
              await error("contract:verification-window","FANQIE_CONTRACT_VERIFICATION_AMBIGUOUS",signing[0].popup);
            }else if(!candidate){
              const direct=candidates.find(candidate=>candidate.stage==="signing");
              const unavailable=candidates.find(candidate=>candidate.stage==="link_not_ready");
              if(direct)await error("contract:verification-window","FANQIE_CONTRACT_VERIFICATION_REQUIRED",direct.popup);
              else if(unavailable)await error("contract:verification-window","FANQIE_CONTRACT_LINK_NOT_READY",unavailable.popup);
            }
            if(!observed&&!ownsPage&&generationStarted===undefined&&!candidates.some(candidate=>candidate.loading)){
              await pause("contract:preview-left",watch.issue??"FANQIE_CONTRACT_PREVIEW_LEFT");
              return;
            }
          }
        }
        else if(popups.size){
          const candidates=await inspectPopups();
          const owner=followSigning?signingOwner:verifiedPopup?.page;
          const matching=candidates.filter(candidate=>(!owner||candidate.popup===owner) &&
            (candidate.stage==="signing"||candidate.stage==="security_verification"||
              followSigning&&owner&&(candidate.stage==="receipt_pending"||isVerificationError(candidate.stage))));
          const current=matching.length===1?matching[0]:undefined;
          if(current&&!stopped){
            signingOwner=current.popup;
            if(followSigning){
              const stage=current.stage;
              if(isVerificationError(stage)&&!autoSignActive()){
                await pause("contract:verification-window",verificationErrors[stage],current.popup);
                return;
              }
              if(stage==="signing"){
                documentSeen=true;
                watch.stage="review_document";
              }else if(stage==="security_verification"){
                watch.stage=documentSeen?"confirm_signature":"complete_signing";
              }else if(stage==="receipt_pending"&&watch.stage!=="checking_receipt"){
                watch.stage="checking_receipt";
                nextCheck=0;
              }
            }
            verifiedPopup={page:current.popup,url:current.url};
            this.workPages.set(current.popup,{id:journal.id,url:current.url,signing:true});
          }
        }
        const drivePage=verifiedPopup?.page??(autoPopup&&!autoPopup.isClosed()?autoPopup:undefined);
        if(autoSignActive()&&observed&&drivePage&&!stopped){
          if(!autoMachine||autoPopup!==drivePage){
            autoMachine?.stop();
            autoPopup=drivePage;
            autoMachine=new ContractSigningMachine(drivePage,this.options.readContractSms!);
          }
          const machineState=await autoMachine.advance();
          if(machineState.failure){
            await pause("contract:auto-sign",signingFailureIssues[machineState.failure],drivePage);
            return;
          }
          watch.stage=machineState.phase==="first_code"?"complete_signing"
            :machineState.phase==="sign_document"?"review_document"
            :machineState.phase==="second_code"?"confirm_signature"
            :"checking_receipt";
          if(machineState.phase==="done")nextCheck=0;
        }
        if(observed&&this.options.autoResume&&Date.now()>=nextCheck){
          nextCheck=Date.now()+12_000;
          if(await this.options.autoResume({id:journal.id,round:active.number},generation))stop();
        }
      }catch(error){
        try {
          if(failedProbe){
            // The trace only accepts a redacted layout for a verified, unchanged signing document.
            const code=fanqieBrowserFailureCode(error);
            await pause("contract:verification-window",code==="FANQIE_BROWSER_OPERATION_FAILED"
              ?"FANQIE_CONTRACT_VERIFICATION_READ_FAILED":code,failedProbe);
          }else{
            await trace.trace("contract:verification-window","error",page,undefined,error);
          }
        }catch{ /* The watcher also stops when diagnostics are unavailable. */ }
        finally{stop();}
      }
      finally{busy=false;}
    };
    const timer=setInterval(()=>void tick(),500);
    timer.unref();
    this.signatureWatch=watch;
    const step=signing?"contract:verification-window":generationRequestedAt!==undefined?"contract:generation":"contract:manual-confirmation";
    void Promise.resolve(trace.trace(step,"begin",page)).catch(()=>undefined);
  }
  private async recycleUploaded(journal:Journal,trace:FanqieDirectoryTracePort,generation:number,
    {page,files,legacy}:{page?:Page;files?:ReadonlySet<string>;legacy?:true}={}) {
    const active=journal.active;
    const trashDownload=this.options.trashDownload;
    if(!active||!journal.tracks||!journal.archiveRoot||!trashDownload)return [];
    // Older plan runs could record cleanup without a recycle-bin handler.
    if(!files&&(active.materialsRecycled==="after_upload"||active.materialsRecycled===true&&!this.options.plan))return [];
    const activeIds=new Set(active.trackIds);
    const batchJobs=new Map(this.options.jobs().filter(job=>job.download?.batchId===journal.id)
      .map(job=>[job.download!.id,job]));
    const archivedIds=new Set(journal.items.filter(item=>item.archiveObserved===true||
      !!batchJobs.get(item.id)?.archiveObservedAt).map(item=>item.id));
    const uploaded=journal.items.filter(item=>activeIds.has(item.id)&&archivedIds.has(item.id)&&item.state==="uploaded"&&item.workId);
    if(!uploaded.length)return [];
    if(new Set(uploaded.map(item=>item.workId)).size!==uploaded.length)
      throw Error("FANQIE_SAVED_WORK_READBACK_REQUIRED");
    await trace.trace("directory:recycle","begin");
    try {
      const current=await this.scan();
      const root=journal.archiveRoot;
      if(!current.root||pathKey(root)!==pathKey(current.root))throw Error("DOWNLOAD_ROOT_CHANGED");
      const library=pathKey(fs.realpathSync.native(this.options.root));
      const libraryPrefix=library.endsWith(path.sep)?library:library+path.sep;
      const accepted=new Set(uploaded.map(item=>item.id));
      const confirmedIds=new Set([...accepted,...journal.items.filter(item=>archivedIds.has(item.id)&&item.state==="uploaded"&&
        item.round!==undefined&&item.round<active.number).map(item=>item.id)]);
      const confirmed=new Map(journal.tracks.filter(track=>confirmedIds.has(track.id)).map(track=>[track.id,track]));
      const unfinished=[
        ...journal.tracks.filter(track=>!confirmedIds.has(track.id)),
        ...current.items.filter(track=>!track.source||track.source.audio.identity!==confirmed.get(track.id)?.source?.audio.identity),
      ];
      const remaining=new Set(unfinished.flatMap(track=>[
        ...(track.relatedFiles??[]),...Object.values(track.source??{}).map(source=>source?.file),
      ]).filter((file):file is string=>typeof file==="string").map(pathKey));
      for(const track of [...journal.tracks,...current.items])
        if(track.source?.proof)remaining.add(pathKey(track.source.proof.file));
      const ambiguousFolders=new Set(unfinished.filter(track=>!track.relatedFiles).map(track=>track.folder));
      const attempted=new Set<string>();
      const pending:string[]=[];
      let failed=false;
      const guard=()=>this.options.guard(generation);
      for(const track of journal.tracks){
        if(!accepted.has(track.id)||!track.source)continue;
        const songIndex=active.trackIds.indexOf(track.id);
        const recordingFolder=path.dirname(track.source.audio.file);
        const expectedFolder=recordingInDownloadScope(root,track,recordingFolder,current.accountDirectory);
        for(const [role,source] of Object.entries({audio:track.source.audio,lyrics:track.source.lyrics,cover:track.source.cover})){
          guard();
          if(!source)continue;
          const candidate=pathKey(source.file);
          if(attempted.has(candidate)||files&&!files.has(candidate))continue;
          attempted.add(candidate);
          if(remaining.has(candidate)||role!=="audio"&&ambiguousFolders.has(track.folder)){
            if(files)pending.push(candidate);
            continue;
          }
          try {
            if(!expectedFolder||
              pathKey(path.dirname(source.file))!==pathKey(recordingFolder)||
              candidate.startsWith(libraryPrefix)||candidate===library)
              throw Error("FANQIE_RECYCLE_FILE_SCOPE");
            await recycleFanqieFile(source,trashDownload,guard,files?[]:undefined);
          }catch(error){
            guard();
            const reason=failCode(error);
            if(files||reason==="FANQIE_RECYCLE_OS_FAILED"||reason==="FANQIE_RECYCLE_FILE_CHECK_FAILED")pending.push(candidate);
            else failed=true;
            await trace.trace("directory:recycle:"+role,"error",undefined,songIndex,error);
          }
        }
      }
      if(failed||files&&attempted.size!==files.size)throw Error(cleanupFailed);
      guard();
      if(pending.length){
        if(!files)this.cleanup.defer(journal,pending,legacy);
        await trace.trace("directory:recycle:deferred","ok");
      }else if(!files&&accepted.size===activeIds.size){
        active.materialsRecycled="after_upload";
        this.save(journal);
      }
      if(!pending.length)await trace.trace("directory:recycle","ok");
      return pending;
    }catch(error){
      this.options.guard(generation);
      await trace.trace("directory:recycle","error",page,undefined,error);
      throw Error(cleanupFailed,{cause:error});
    }
  }

}
