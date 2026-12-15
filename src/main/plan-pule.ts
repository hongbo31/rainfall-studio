import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Page} from 'playwright-core';
import type {ApiCredentials} from './api-credentials';
import {generatedAudioMaxBytes,generatedAudioSizeError,type GeneratedAudioFile} from '../shared/music-download';
import {planPuleAudioParts,planPuleReceipt,planPuleReleaseIndex,readSunoBrowserReceipt,verifyPlanPuleAudioFile,type PlanPuleCustomDraft,type PlanPuleReceipt,
  type PlanPuleAssetProgress,type PlanPuleRetention,type PlanPuleTask,type PuleBrowserReceiptLookup,type PuleBrowserReceiptMatch} from '../shared/plan-pule';
import type {BrowserMusicProvider} from '../shared/plan-workflow-fields';
import {cleanPuleGeneratedText,puleContentRejected,sunoCnPreflightBlocked,sunoWavIdentityMissing,type PuleStep,type PuleVersion} from '../shared/pule-browser';
import {workVersionTitle} from '../shared/work-versions';
import type { YourMusicAdapter } from '../core/workflow/yourmusic';
import type {CreativeDraft} from '../shared/creation';
import {readPuleBrowserReceipt,runPuleBrowser,withPuleDownloadRetry,type PulePageHooks,type PulePagePhase} from './pule-browser-page';
import {stagePlanPuleWave} from './pule-browser';
import {runSunoCnBrowser,sunoDiagnosticPage} from './suno-cn-browser-page';
import {scopedDirectory} from './browser-accounts';
import type {TaskMusicWindowOptions,TaskMusicWindowScope} from './task-music-windows';
import {captureAutomationFailure} from './automation-diagnostics';
import {importPlanBrowserSteps} from './plan-browser-step-import';
import {withBrowserStepLog} from './browser-step-log';

type ClaimedTask=PlanPuleTask&{
  attemptId:string;attemptCreatedAt:string;
  prompt:string;receipt?:PlanPuleReceipt;draft?:CreativeDraft;custom?:PlanPuleCustomDraft;retention?:PlanPuleRetention;
}&({browser?:never;profileId:string;profileRevision:number;modelId:string}
  |{browser:{accountId:string;artistId:string;provider?:BrowserMusicProvider;coverProfileId?:string;
    timbre?:string;timbreWeight?:number;styleWeight?:number};custom:PlanPuleCustomDraft});
type BrowserTask = Extract<ClaimedTask, {browser: object}>;
type SongAsset={id:string;title:string;lyrics:string;mime:string}&({file:GeneratedAudioFile}|{bytes:Uint8Array});
type BrowserPort={
  stagingDirectory:string;
  diagnosticsRoot?:string;
  run?:typeof runPuleBrowser;
  runSuno?:typeof runSunoCnBrowser;
  readReceipt?:typeof readPuleBrowserReceipt;
  withTaskPage:<T>(scope:TaskMusicWindowScope,signal:AbortSignal,run:(page:Page)=>Promise<T>,
    options?:TaskMusicWindowOptions)=>Promise<T>;
  withHistoryPage?:<T>(accountId:string,signal:AbortSignal,read:(page:Page)=>Promise<T>)=>Promise<T>;
  closeTaskWindow?:(runId:string)=>Promise<void>;
};
type RecoveryScope=PlanPuleTask&{attemptId:string};
type BrowserRecovery={scope:RecoveryScope;check:number;browser:{accountId:string;match:PuleBrowserReceiptMatch|null}};
type Options={
  rpc:(method:string,input?:unknown)=>Promise<any>;
  credentials:ApiCredentials;
  available:()=>boolean;
  generation:()=>number;
  browser?:BrowserPort;
};

function sunoWaveDirectory(staging: string, requestId: string) {
  if (fs.lstatSync(staging, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('SUNO_CN_WAV_STAGING_INVALID');
  return scopedDirectory(staging, 'suno-cn', requestId);
}

function cleanBrowserDraft(draft: PlanPuleCustomDraft): PlanPuleCustomDraft & { creationMode: 'custom' | 'text' } {
  const title=cleanPuleGeneratedText(draft.title),style=draft.preserveStyle ? draft.style : cleanPuleGeneratedText(draft.style);
  const alternateTitle=draft.alternateTitle===undefined?undefined:cleanPuleGeneratedText(draft.alternateTitle);
  const creationMode=draft.creationMode??'custom';
  // Core can resolve the selected inspiration to the final lyric.
  const {inspiration}=draft;
  if(!title||!style||(draft.alternateTitle!==undefined&&!alternateTitle))throw Error('PLAN_MUSIC_TEXT_EMPTY');
  if(creationMode==='text'&&(!inspiration?.trim()||Array.from(inspiration).length>1000))throw Error('WORKFLOW_SUNO_CN_INSPIRATION_INVALID');
  return {...draft,title,...(alternateTitle!==undefined?{alternateTitle}:{}),style,creationMode};
}

function preparePlanAudioFile(staging:string,parts:readonly string[]) {
  if(fs.lstatSync(staging,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('PLAN_MUSIC_STAGING_INVALID');
  const directory=scopedDirectory(staging,...parts.slice(0,-1));
  fs.mkdirSync(directory,{recursive:true});
  const target=path.join(directory,parts.at(-1)!);
  const prior=fs.lstatSync(target,{throwIfNoEntry:false});
  if(prior&&!prior.isFile())throw Error('PLAN_MUSIC_STAGING_INVALID');
  if(prior)fs.unlinkSync(target);
  return target;
}

function removePlanAudioFiles(files:readonly string[]) {
  for(const file of files){
    try{fs.rmSync(file,{force:true});}catch{/* A completed import is independent of temporary cleanup. */}
  }
  for(const directory of new Set(files.map(file=>path.dirname(file)))){
    try{fs.rmdirSync(directory);}catch{/* A concurrent transfer or retained file may still own the directory. */}
  }
}

function withMusicPage<T>(browser:BrowserPort,task:BrowserTask,signal:AbortSignal,run:(page:Page)=>Promise<T>,
  options?:TaskMusicWindowOptions,requestId?:string) {
  const {accountId,provider='yourmusic'}=task.browser;
  const root=browser.diagnosticsRoot;
  const operation=root&&requestId?(page:Page)=>withBrowserStepLog(root,provider,requestId,()=>run(page)):run;
  return browser.withTaskPage({runId:task.runId,accountId,provider},signal,operation,options);
}

async function stageSunoWaves(browser: BrowserPort, task: BrowserTask, signal: AbortSignal, check: () => Promise<void>,
  beforeGeneration: PulePageHooks['beforeGeneration'],
  step: (step: PuleStep) => Promise<void>, markPaid: () => void, checkpoint: (receipt: PlanPuleReceipt) => Promise<PlanPuleReceipt>,
  onFailure: TaskMusicWindowOptions['onFailure'], onRequestId?: (requestId: string) => void) {
  const requestId=randomUUID();
  onRequestId?.(requestId);
  const custom=cleanBrowserDraft(task.custom);
  const versions:readonly PuleVersion[]=task.retention?.kind==='single'
    ?[task.retention.preferredIndex===0?'A':'B']:['A','B'];
  let receipt: PlanPuleReceipt|undefined;
  await withMusicPage(browser,task,signal,page => (browser.runSuno??runSunoCnBrowser)(page,{
    requestId, accountId:task.browser.accountId, artistId:task.browser.artistId, mode:'custom',
    ...custom, creationMode:custom.creationMode, inspiration:custom.inspiration, gender:custom.vocalGender, timbre:task.browser.timbre,
    timbreWeight:task.browser.timbreWeight,styleWeight:task.browser.styleWeight,
  },{
    guard:check,beforeGeneration,validateAudio:()=>{},step,approveCover:async()=>{throw Error('PULE_PROCESSING_NOT_AUTHORIZED');},
    beforeCharge:async kind=>{
      if(kind!=='generation')throw Error('PULE_GENERATION_NOT_AUTHORIZED');
      await check();markPaid();
    },
    identify:async(songIds,sunoRows)=>{
      if(songIds.length!==2||songIds[0]!==requestId+':A'||songIds[1]!==requestId+':B')throw Error('MUSIC_RECEIPT_INVALID');
      receipt=await checkpoint({trackingId:'suno-cn:'+requestId,songIds,...(sunoRows?{sunoRows}:{})});
    },
    saveWave:async(version,id,download,title,deadline)=>{
      const index=version==='A'?0:1;
      if(!receipt||receipt.sunoRows||!versions.includes(version)||receipt.songIds[index]!==id||
          title!==workVersionTitle(custom,index===0?'audio_A':'audio_B')||receipt.sunoWavs?.sha256[index])
        throw Error('PLAN_MUSIC_ASSET_SCOPE');
      await check();
      const target=preparePlanAudioFile(browser.stagingDirectory,planPuleAudioParts(task,version,requestId));
      const file=await stagePlanPuleWave(download,target,check,deadline);
      const sha256:[string|null,string|null]=[...(receipt.sunoWavs?.sha256??[null,null])];
      sha256[index]=file.sha256;
      receipt=await checkpoint({...receipt,sunoWavs:{requestId,sha256}});
    },
    generateCover:async()=>{},
  },{prepareOnly:true,downloadPinnedRowsIfNeeded:true,versions}),{onFailure},requestId);
  if(!receipt)throw Error('MUSIC_RECEIPT_INVALID');
  return planPuleReceipt.parse(receipt);
}

async function readSunoWaves(browser:BrowserPort,task:BrowserTask,signal:AbortSignal) {
  const receipt=readSunoBrowserReceipt(task.receipt);
  if(!receipt)throw Error('SUNO_CN_WAV_STAGING_INVALID');
  const requestId=receipt.sunoWavs?.requestId??receipt.trackingId.slice('suno-cn:'.length);
  const hashes=receipt.sunoWavs?.sha256??[null,null];
  const titles=cleanBrowserDraft(task.custom);
  const songs:Array<SongAsset|null>=[null,null];
  for(const [index,sha256] of hashes.entries()){
    if(!sha256)continue;
    const version=index===0?'A':'B';
    const parts=planPuleAudioParts(task,version,requestId);
    const file=await verifyPlanPuleAudioFile(browser.stagingDirectory,parts,{sha256},signal).catch(error=>{
      signal.throwIfAborted();
      if(error instanceof Error&&error.message===generatedAudioSizeError)throw error;
      throw Error('SUNO_CN_WAV_STAGING_INVALID',{cause:error});
    });
    songs[index]={id:receipt.songIds[index],title:workVersionTitle(titles,version==='A'?'audio_A':'audio_B'),
      lyrics:'',mime:'audio/wav',file:{bytes:file.bytes,sha256}};
  }
  return {songs,requestId};
}

async function stageSunoAssets(browser:BrowserPort,task:BrowserTask,signal:AbortSignal,check:()=>Promise<void>,
  progress:(reason:PlanPuleAssetProgress)=>Promise<void>,step:(step:PuleStep)=>Promise<void>,checkpoint:(receipt:PlanPuleReceipt)=>Promise<PlanPuleReceipt>,
  onFailure:TaskMusicWindowOptions['onFailure']) {
  const custom=cleanBrowserDraft(task.custom),receipt=readSunoBrowserReceipt(task.receipt);
  if(!receipt)throw Error(sunoWavIdentityMissing);
  const {songs,requestId}=await readSunoWaves(browser,task,signal);
  const wanted:readonly PuleVersion[]=task.retention?.kind==='single'
    ?[task.retention.preferredIndex===0?'A':'B']:['A','B'];
  const missing=wanted.filter(version=>!songs[version==='B'?1:0]);
  let current:PlanPuleReceipt=receipt;
  if(missing.length){
    if(!receipt.sunoRows)throw Error(sunoWavIdentityMissing);
    await withMusicPage(browser,task,signal,page=>(browser.runSuno??runSunoCnBrowser)(page,{
      requestId,accountId:task.browser.accountId,artistId:task.browser.artistId,mode:'custom',
      ...custom,creationMode:custom.creationMode,inspiration:custom.inspiration,gender:custom.vocalGender,timbre:task.browser.timbre,
      timbreWeight:task.browser.timbreWeight,styleWeight:task.browser.styleWeight,
    },{
      guard:check,beforeGeneration:async()=>{throw Error('SUNO_CN_WAV_RECOVERY_REQUIRED');},
      validateAudio:()=>{},step,approveCover:async()=>{throw Error('SUNO_CN_WAV_RECOVERY_REQUIRED');},
      beforeCharge:async()=>{throw Error('SUNO_CN_WAV_RECOVERY_REQUIRED');},
      identify:async()=>{throw Error('SUNO_CN_WAV_RECOVERY_REQUIRED');},
      audioProgress:async(state,version)=>{
        if(!missing.includes(version))throw Error('PLAN_MUSIC_ASSET_SCOPE');
        await progress(state==='preparing'
          ?version==='A'?'MUSIC_ASSETS_PREPARING_A':'MUSIC_ASSETS_PREPARING_B'
          :version==='A'?'MUSIC_ASSETS_DOWNLOADING_A':'MUSIC_ASSETS_DOWNLOADING_B');
      },
      saveWave:async(version,id,download,title,deadline)=>{
        const index=version==='B'?1:0;
        const sum:[string|null,string|null]=[...(current.sunoWavs?.sha256??[null,null])];
        if(!missing.includes(version)||id!==receipt.songIds[index]||sum[index]||
            title!==workVersionTitle(custom,index===0?'audio_A':'audio_B'))throw Error('PLAN_MUSIC_ASSET_SCOPE');
        await check();
        const target=preparePlanAudioFile(browser.stagingDirectory,planPuleAudioParts(task,version,requestId));
        const file=await stagePlanPuleWave(download,target,check,deadline);
        sum[index]=file.sha256;
        current=await checkpoint({...current,sunoWavs:{requestId,sha256:sum}});
        songs[index]={id,title,lyrics:'',mime:'audio/wav',file};
      },
      generateCover:async()=>{},
    },{versions:missing,resumeRows:receipt.sunoRows}),{retainOnError:true,onFailure},requestId);
  }
  return {songs,requestId};
}

// The provider's song list is shared across the account's windows. Submission and receipt identification stay together.
function accountSubmissionQueue(){
  const queues=new Map<string,Promise<void>>();
  return {async acquire(accountId:string,signal:AbortSignal){
    signal.throwIfAborted();
    const previous=queues.get(accountId)??Promise.resolve();
    let unlock!:()=>void;
    const ready=new Promise<void>(resolve=>{unlock=resolve;});
    const tail=previous.then(()=>ready);
    queues.set(accountId,tail);
    const release=()=>{
      unlock();
      void tail.then(()=>{if(queues.get(accountId)===tail)queues.delete(accountId);});
    };
    let abort!:()=>void;
    const cancelled=new Promise<never>((_,reject)=>{
      abort=()=>reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
    });
    try{
      await Promise.race([previous,cancelled]);
      signal.throwIfAborted();
      return release;
    }catch(error){release();throw error;}
    finally{signal.removeEventListener('abort',abort);}
  }};
}

/** Plan Center records every paid dispatch. A lost response pauses that run. */
export function createPlanPuleRunner(options:Options){
  const active=new Map<string,AbortController>();
  const submissions=accountSubmissionQueue();
  let scanning=false,recovering=false;
  const rpc=async(action:string,input:unknown={})=>{
    const result=await options.rpc('internal.planPule.'+action,input);
    if(!result.ok)throw Error(result.error?.code??'PLAN_MUSIC_RPC_FAILED');
    return result.value;
  };
  const recoverBrowser=async(task:BrowserRecovery,guard:()=>void)=>{
    const {scope,check,browser:{accountId,match}}=task;
    if(active.has(scope.runId))return;
    const controller=new AbortController();
    active.set(scope.runId,controller);
    try{
      const browser=options.browser, signal=AbortSignal.any([controller.signal,AbortSignal.timeout(45_000)]);
      let result:PuleBrowserReceiptLookup|{state:'missing_baseline'};
      if(!match)result={state:'missing_baseline'};
      else if(!browser?.withHistoryPage)result={state:'unavailable'};
      else {
        try{
          const read=browser.readReceipt??readPuleBrowserReceipt;
          result=await browser.withHistoryPage(accountId,signal,page=>read(page,match,()=>{
            guard();
            signal.throwIfAborted();
          }));
        }catch(error){
          result={state:error instanceof Error&&error.message==='PULE_LOGIN_REQUIRED'?'login_required':'unavailable'};
        }
      }
      guard();
      controller.signal.throwIfAborted();
      await rpc('recordBrowserRecovery',{...scope,check,outcome:result.state,...('songIds' in result?{songIds:result.songIds}:{})});
    }finally{active.delete(scope.runId);}
  };
  const checkStoppedBrowserReceipt=async(attemptId:string)=>{
    const generation=options.generation(),current=()=>options.available()&&generation===options.generation();
    if(!current())throw Error('WORKSPACE_CHANGED');
    const prepared=await options.rpc('prepareStoppedBrowserRecovery',{attemptId});
    if(!prepared.ok)throw Error(prepared.error?.code??'RECONCILE_NOT_REQUIRED');
    const task=prepared.value as BrowserRecovery;
    if(active.has(task.scope.runId))throw Error('PULE_BROWSER_HISTORY_BUSY');
    const controller=new AbortController();active.set(task.scope.runId,controller);
    try{
      const browser=options.browser,signal=AbortSignal.any([controller.signal,AbortSignal.timeout(45_000)]);
      let result:PuleBrowserReceiptLookup|{state:'missing_baseline'};
      if(!task.browser.match)result={state:'missing_baseline'};
      else if(!browser?.withHistoryPage)result={state:'unavailable'};
      else{
        try{
          const read=browser.readReceipt??readPuleBrowserReceipt;
          result=await browser.withHistoryPage(task.browser.accountId,signal,page=>read(page,task.browser.match!,()=>{
            if(!current())throw Error('WORKSPACE_CHANGED');
            signal.throwIfAborted();
          }));
        }catch(error){result={state:error instanceof Error&&error.message==='PULE_LOGIN_REQUIRED'?'login_required':'unavailable'};}
      }
      if(!current())throw Error('WORKSPACE_CHANGED');
      signal.throwIfAborted();
      const recorded=await options.rpc('recordStoppedBrowserRecovery',{...task.scope,check:task.check,
        outcome:result.state,...('songIds' in result?{songIds:result.songIds}:{})});
      if(!recorded.ok)throw Error(recorded.error?.code??'RECONCILE_NOT_REQUIRED');
      return recorded.value;
    }finally{if(active.get(task.scope.runId)===controller)active.delete(task.scope.runId);}
  };
  const recover=async(guard:()=>void,browserOnly:boolean)=>{
    const task=await rpc('takeRecovery',browserOnly?{browserOnly}: {}) as null|BrowserRecovery|{
      scope:RecoveryScope;profileId:string;profileRevision:number;
      match:Parameters<YourMusicAdapter['recoverCustom']>[0];
    };
    if(!task)return;
    guard();
    if('browser' in task){await recoverBrowser(task,guard);return;}
    let result;
    try{
      const configured=await options.credentials.apiCredentialStatus({profileId:task.profileId});
      result=configured.configured
        ? await options.credentials.withMusicAdapter({profileId:task.profileId,expectedRevision:task.profileRevision},
          adapter=>adapter.recoverCustom(task.match),guard)
        : {state:'credential_required' as const};
    }catch{result={state:'unavailable' as const};}
    guard();
    await rpc('recordRecovery',{...task.scope,outcome:result.state,...('songs' in result?{songs:result.songs}:{})});
  };
  const execute=async(next:PlanPuleTask,signal:AbortSignal,current:()=>boolean)=>{
    const guard=()=>{if(!current())throw Error('WORKSPACE_CHANGED');signal.throwIfAborted();};
    guard();
    const task:ClaimedTask|null=await rpc('claim',next);
    if(!task)return;
    const scope={...next,attemptId:task.attemptId};
    const logStep=async(action:string,target:string,outcome:'started'|'succeeded'|'failed'|'waiting',durationMs?:number,reason?:string)=>{
      await options.rpc('internal.planCenter.stepLog',{attemptId:scope.attemptId,action,target,outcome,
        ...(durationMs===undefined?{}:{durationMs}),...(reason?{reason}:{})}).catch(()=>undefined);
    };
    const check=async()=>{guard();await rpc('current',scope);guard();};
    const record=(status:string,reason?:string,receipt?:PlanPuleReceipt,browserError?:string)=>
      rpc('record',{...scope,status,reason,receipt,...(browserError?{browserError}:{})});
    const progress=async(reason:PlanPuleAssetProgress)=>{
      guard();
      await rpc('assetProgress',{...scope,reason});
      guard();
    };
    let lastPageStep:PuleStep='opening';
    let browserStepRequestId:string|undefined;
    let browserStepPlatform:'yourmusic'|'suno_cn'='yourmusic';
    const flushBrowserSteps=async()=>{
      const root=options.browser?.diagnosticsRoot;
      if(!root||!browserStepRequestId)return;
      // Diagnostics must not change the result of a paid or possibly paid provider request.
      await importPlanBrowserSteps(options.rpc,root,scope.attemptId,browserStepPlatform,browserStepRequestId,
        task.attemptCreatedAt).catch(()=>undefined);
    };
    const pageStep=async(step:PuleStep)=>{
      lastPageStep=step;
      guard();
      await rpc('stepProgress',{...scope,step});
      await flushBrowserSteps();
      guard();
    };
    const poll=async(outcome:'pending'|'error',hasFallback=false)=>{
      await check();
      return rpc('assetPoll',{...scope,outcome,hasFallback}) as Promise<boolean>;
    };
    let paid=false,retainWindow=false;
    let releaseGeneration:(()=>void)|undefined;
    let sunoReceipt:PlanPuleReceipt|undefined;
    const temporaryAudio:string[]=[];
    const checkpointSuno=async(action:'checkpointSunoReceipt'|'checkpointSunoAssetReceipt',receipt:PlanPuleReceipt)=>{
      const saved=await rpc(action,{...scope,receipt});
      const confirmed=readSunoBrowserReceipt(saved?.result);
      if(!confirmed||saved.id!==scope.attemptId||confirmed.trackingId!==receipt.trackingId)throw Error('MUSIC_RECEIPT_INVALID');
      return confirmed;
    };
    try{
      if(task.browser){
        const browser=options.browser;
        if(!browser)throw Error('PULE_BROWSER_UNAVAILABLE');
        const {accountId,artistId}=task.browser;
        const diagnosticsRoot=browser.diagnosticsRoot;
        const provider=task.browser.provider??'yourmusic';
        browserStepPlatform=provider==='suno_cn'?'suno_cn':'yourmusic';
        if(browserStepPlatform==='yourmusic')browserStepRequestId=task.runId;
        const onFailure:TaskMusicWindowOptions['onFailure']=diagnosticsRoot
          ? (page,error)=>captureAutomationFailure(diagnosticsRoot,provider,lastPageStep,provider==='suno_cn'?sunoDiagnosticPage(page,error):page,
            error instanceof Error&&/^[A-Z0-9_]+$/u.test(error.message)?error.message:
              error instanceof Error&&error.name==='TimeoutError'?'PULE_BROWSER_CONTROL_TIMEOUT':'PLAN_MUSIC_FAILED',task.runId,error,scope.attemptId)
          : undefined;
        await check();
        if(task.stage==='music_submit'&&task.browser.coverProfileId){
          const status=await options.credentials.apiCredentialStatus({profileId:task.browser.coverProfileId});
          if(!status.configured)throw Error('WORKFLOW_COVER_KEY_REQUIRED');
          await check();
        }
        const beforeGeneration=async()=>{
          await check();
          releaseGeneration=await submissions.acquire(accountId,signal);
          guard();
          await rpc('authorizeBrowserSubmission',scope);
          guard();
        };
        if(task.browser.provider==='suno_cn'){
          if(task.stage==='music_submit'){
            const receipt=await stageSunoWaves(browser,task,signal,check,beforeGeneration,pageStep,()=>{paid=true;},async value=>{
              if(!paid)throw Error('MUSIC_RECEIPT_INVALID');
              sunoReceipt=await checkpointSuno('checkpointSunoReceipt',value);
              return sunoReceipt;
            },onFailure,id=>{browserStepRequestId=id;});
            if(!paid)throw Error('MUSIC_RECEIPT_INVALID');
            await check();
            await record('succeeded',undefined,receipt);
          }else{
            const storedReceipt=readSunoBrowserReceipt(task.receipt);
            if(storedReceipt)browserStepRequestId=storedReceipt.sunoWavs?.requestId??storedReceipt.trackingId.slice('suno-cn:'.length);
            const release=await submissions.acquire(accountId,signal);
            try{
              await progress('MUSIC_ASSETS_CHECKING');
              const assetPageStep=async(step:PuleStep)=>{if(step!=='cover')await pageStep(step);};
              retainWindow=true;
              const prepared=await stageSunoAssets(browser,task,signal,check,progress,assetPageStep,value=>
                checkpointSuno('checkpointSunoAssetReceipt',value),onFailure);
              retainWindow=false;
              const {songs}=prepared;
              const wanted=task.retention?.kind==='single'
                ?[task.retention.preferredIndex]:[0,1];
              if(wanted.some(index=>!songs[index]))throw Error('SUNO_CN_WAV_RECOVERY_ASSET_MISSING');
              await check();
              await progress('MUSIC_ASSETS_ARCHIVING');
              await rpc('assets',{...scope,songs:songs.map((song,index)=>wanted.includes(index)?song:null)});
              try{
                const directory=sunoWaveDirectory(browser.stagingDirectory,prepared.requestId);
                for(const version of ['A','B'])fs.rmSync(scopedDirectory(directory,version+'.wav'),{force:true});
                fs.rmdirSync(directory);
              }catch{/* The imported assets and their attempt result are already committed. */}
            }finally{release();}
          }
          return;
        }
        const custom=cleanBrowserDraft(task.custom);
        const versions=task.retention?.kind==='single'?[task.retention.preferredIndex===0?'A' as const:'B' as const]:['A','B'] as const;
        const phase:PulePagePhase=task.stage==='music_submit'?{kind:'submit'}:
          {kind:'download',songIds:task.receipt!.songIds,versions};
        const songs: (SongAsset|null)[]=[null,null];
        if(phase.kind==='download'){
          await progress('MUSIC_ASSETS_CHECKING');
          fs.mkdirSync(browser.stagingDirectory,{recursive:true});
        }
        const runPage=(pagePhase:PulePagePhase=phase,useDownloadRetry?:PulePageHooks['useDownloadRetry'])=>withMusicPage(browser,task,signal,page=>(browser.run??runPuleBrowser)(page,{
          accountId,artistId,requestId:task.runId,mode:'custom',creationMode:'custom',title:custom.title,alternateTitle:custom.alternateTitle,
          lyrics:custom.lyrics,style:custom.style,instrumental:custom.instrumental,gender:custom.vocalGender,
          ...(task.browser?.timbre?{timbre:task.browser.timbre}:{}),
        },{
          guard:check,beforeGeneration,validateAudio:()=>{},step:pageStep,approveCover:async()=>{throw Error('PULE_PROCESSING_NOT_AUTHORIZED');},
          beforeCharge:async(kind,_credits,beforeSongIds)=>{
            if(pagePhase.kind!=='submit'||kind!=='generation')throw Error('PULE_GENERATION_NOT_AUTHORIZED');
            await check();
            if(beforeSongIds)await rpc('rememberBrowserSubmission',{...scope,beforeSongIds});
            guard();
            paid=true;
          },
          identify:async songIds=>{
            if(pagePhase.kind!=='submit'||!paid)throw Error('MUSIC_RECEIPT_INVALID');
            guard();
            await record('succeeded',undefined,{trackingId:'pule-browser:'+songIds[0],songIds});
          },
          useDownloadRetry,
          ...(pagePhase.kind==='download'?{audioProgress:async(state:'preparing'|'downloading',version:PuleVersion)=>{
            if(!pagePhase.versions.includes(version))throw Error('PLAN_MUSIC_ASSET_SCOPE');
            await progress(state==='preparing'?`MUSIC_ASSETS_PREPARING_${version}`:`MUSIC_ASSETS_DOWNLOADING_${version}`);
          }}:{}),
          saveWave:async(version,id,download,title,deadline)=>{
            const index=version==='B'?1:0;
            if(pagePhase.kind!=='download'||!pagePhase.versions.includes(version)||id!==pagePhase.songIds[index]||songs[index])throw Error('PLAN_MUSIC_ASSET_SCOPE');
            const target=preparePlanAudioFile(browser.stagingDirectory,planPuleAudioParts(task,version,undefined,'wav'));
            temporaryAudio.push(target);
            const file=await stagePlanPuleWave(download,target,check,deadline);
            songs[index]={id,title,lyrics:'',file,mime:'audio/wav'};
          },
          generateCover:async()=>{},
        },{},pagePhase),{retainUntilNextTask:true,retainOnLoginRequired:true,retainOnError:()=>paid||phase.kind==='download',onFailure,onLaunchRetry:diagnosticsRoot?async error=>{
          await captureAutomationFailure(diagnosticsRoot,provider,'opening',undefined,'WORKFLOW_MUSIC_BROWSER_RELAUNCH',
            task.runId,error,scope.attemptId);
        }:undefined});
        await withPuleDownloadRetry(async(pagePhase,useDownloadRetry)=>{
          await runPage(pagePhase,useDownloadRetry);
        },phase,()=>phase.kind==='download'
          ?{...phase,versions:phase.versions.filter(version=>!songs[version==='B'?1:0])}:undefined,check);
        if(phase.kind==='download'){
          await check();
          await progress('MUSIC_ASSETS_ARCHIVING');
          await rpc('assets',{...scope,songs});
        }
        retainWindow=phase.kind==='submit'&&!signal.aborted;
        return;
      }
      const identity={profileId:task.profileId,expectedRevision:task.profileRevision};
      const status=await options.credentials.apiCredentialStatus({profileId:task.profileId});
      if(!status.configured){await record('failed','CREDENTIAL_REQUIRED');return;}
      await options.credentials.withMusicAdapter(identity,async adapter=>{
        await check();
        if(task.stage==='music_submit'){
          const dispatch=async()=>{
            await check();paid=true;
          };
          const custom=task.custom;
          const submittedAt=performance.now();
          await logStep('等待','音乐生成接口','started');
          const result=custom
            ?await adapter.submitCustom({title:custom.title,lyrics:custom.lyrics,tags:custom.style,negative_tags:custom.instrumental?'vocals, spoken word':'',
               model:task.modelId,instrumental:custom.instrumental,duration:custom.duration,is_max_mode:false,
               ...(custom.vocalGender?{vocal_gender:custom.vocalGender}:{})},dispatch)
            :task.draft
            ?await adapter.submit({draft:task.draft,modelId:task.modelId,operationId:task.attemptId},dispatch)
            :await adapter.submitPrompt({prompt:task.prompt,modelId:task.modelId},dispatch);
          await logStep('等待','音乐生成接口',result.state==='accepted'?'succeeded':'failed',
            Math.round(performance.now()-submittedAt),result.state==='accepted'?undefined:result.reason);
          if(result.state==='accepted'&&result.songIds?.length===2)
            await record('succeeded',undefined,{trackingId:result.trackingId,songIds:result.songIds});
          else if(result.state==='accepted')await record('unknown','MUSIC_RECEIPT_INVALID');
          else await record(paid?result.state:'failed',result.reason);
          return;
        }
        const {songIds}=task.receipt!;
        let result;
        try{result=await adapter.query(songIds);}
        catch{await poll('error');return;}
        if(result?.state!=='known'||!Array.isArray(result.songs)){
          await poll(result?.state==='pending'?'pending':'error');
          return;
        }
        const catalog=result.songs;
        const songs=songIds.map(id=>catalog.find(song=>song.id===id));
        const originals=songs.map(song=>song?.status==='succeeded'&&song.audio_url&&!song.has_watermark&&
          (!song.audio_delivery_status||song.audio_delivery_status==='original')?
          {...song,lyrics:song.lyric??''}:null);
        const instrumental=!!task.draft||task.custom?.instrumental===true;
        const eligible=instrumental?originals.map(song=>song&&planPuleReleaseIndex([song],true)>=0?song:null):originals;
        const initial=planPuleReleaseIndex(eligible,task.custom&&!instrumental?'provided':instrumental);
        const preferred=task.retention?.kind==='single'?task.retention.preferredIndex:undefined;
        const preferredReady=preferred!==undefined&&!!eligible[preferred]&&
          planPuleReleaseIndex([eligible[preferred]],task.custom&&!instrumental?'provided':instrumental)>=0;
        const incomplete=songs.some((song,index)=>song?.status!=='failed'&&!originals[index]);
        if(incomplete&&!preferredReady&&!(await poll('pending',initial>=0&&task.retention?.kind!=='pair')))return;
        if(initial<0){
          await record('failed',originals.some(Boolean)?'MUSIC_OUTPUT_TEXT_INVALID':'MUSIC_PROVIDER_FAILED');
          return;
        }
        if(task.retention?.kind==='pair'&&eligible.some(song=>!song)){
          await record('failed','WORKFLOW_TWO_RECORDINGS_REQUIRED');return;
        }
        const selected=preferredReady?preferred:initial;
        const assets:Array<SongAsset|null>=[];
        for(const [index,song] of eligible.entries()){
          if(!song||(task.retention?.kind==='single'&&index!==selected)){assets.push(null);continue;}
          await check();
          await progress(index===0?'MUSIC_ASSETS_DOWNLOADING_A':'MUSIC_ASSETS_DOWNLOADING_B');
          const metadata={id:song.id,title:song.title??'',lyrics:song.lyrics};
          if(typeof adapter.downloadToFile==='function'){
            const staging=options.browser?.stagingDirectory;
            if(!staging)throw Error('PLAN_MUSIC_STAGING_INVALID');
            const target=preparePlanAudioFile(staging,planPuleAudioParts(task,index===0?'A':'B'));
            temporaryAudio.push(target);
            const {bytes,sha256,mime}=await adapter.downloadToFile(song.audio_url!,target,{retry:true,signal});
            assets.push({...metadata,mime,file:{bytes,sha256}});
          }else{
            const audio=await adapter.download(song.audio_url!,{retry:true});
            if(audio.bytes.byteLength<1||audio.bytes.byteLength>generatedAudioMaxBytes)throw Error(generatedAudioSizeError);
            assets.push({...metadata,mime:audio.mime,bytes:new Uint8Array(audio.bytes)});
          }
        }
        await check();
        await progress('MUSIC_ASSETS_ARCHIVING');
        await rpc('assets',{...scope,songs:assets});
      },guard);
    }catch(error){
      if(!current())return;
      const reason=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'PLAN_MUSIC_FAILED';
      if(task.browser?.provider==='suno_cn'&&task.stage==='music_submit'){
        // The provider's exact sensitive-content modal is an explicit rejection, not an uncertain receipt.
        if(reason==='SUNO_CN_CONTENT_REJECTED')paid=false;
        if(sunoReceipt){
          const missingOriginals=task.retention?.kind==='single'
            ? !sunoReceipt.sunoWavs?.sha256[task.retention.preferredIndex]
            : !sunoReceipt.sunoWavs?.sha256.every(Boolean);
          await record('succeeded',!sunoReceipt.sunoRows&&missingOriginals?reason:undefined,sunoReceipt);
          return;
        }
        const uncertain=paid&&!sunoCnPreflightBlocked(reason);
        await record(uncertain?'unknown':'failed',reason==='PLAN_MUSIC_FAILED'?'SUNO_CN_BROWSER_INTERRUPTED':reason);
        return;
      }
      if(task.browser&&task.stage==='music_submit'&&reason===puleContentRejected){
        await record('failed',reason);
        return;
      }
      const failure=paid?(task.browser?'WORKFLOW_PULE_BROWSER_RECEIPT_UNKNOWN':'MUSIC_OUTCOME_UNKNOWN'):reason;
      if(!task.browser)await logStep('音乐生成异常',task.stage==='music_submit'?'音乐生成接口':'音乐资产接口','failed',undefined,reason);
      const browserError=paid&&task.browser
        ? error instanceof Error&&error.name==='TimeoutError'?'PULE_BROWSER_CONTROL_TIMEOUT':
          reason==='PLAN_MUSIC_FAILED'?'PULE_BROWSER_INTERRUPTED':reason
        : undefined;
      await record(paid?'unknown':'failed',failure,undefined,browserError);
    }finally{
      await flushBrowserSteps();
      removePlanAudioFiles(temporaryAudio);
      releaseGeneration?.();
      if(task.browser&&!retainWindow)await options.browser?.closeTaskWindow?.(task.runId).catch(()=>undefined);
    }
  };

  return {
    checkStoppedBrowserReceipt,
    async importOriginalSunoWav(attemptId:string,choose:(version:PuleVersion,title:string)=>Promise<string|null>){
      const browser=options.browser,generation=options.generation();
      const controller=new AbortController();
      const check=()=>{
        controller.signal.throwIfAborted();
        if(!options.available()||generation!==options.generation())throw Error('WORKSPACE_CHANGED');
      };
      check();
      if(!browser)throw Error('SUNO_CN_WAV_IMPORT_SCOPE');
      const {scope,receipt,missing,titles}:{scope:PlanPuleTask;receipt:NonNullable<ReturnType<typeof readSunoBrowserReceipt>>;
        missing:PuleVersion[];titles:string[]}=
        await rpc('prepareManualSunoWav',{attemptId});
      check();
      if(active.has(scope.runId))throw Error('SUNO_CN_WAV_IMPORT_BUSY');
      active.set(scope.runId,controller);
      const written:string[]=[];
      let commitStarted=false;
      try{
        const requestId=receipt.trackingId.slice('suno-cn:'.length);
        const sha256:[string|null,string|null]=[...(receipt.sunoWavs?.sha256??[null,null])];
        await rpc('prepareManualSunoWav',{attemptId});
        for(const [offset,version] of missing.entries()){
          const selected=await choose(version,titles[offset]);
          check();
          if(!selected)return false;
          await rpc('prepareManualSunoWav',{attemptId});
          check();
          const source=await fs.promises.realpath(selected),stat=await fs.promises.stat(source);
          const parts=planPuleAudioParts({...scope,attemptId},version,requestId);
          const destination=path.join(browser.stagingDirectory,...parts);
          if(!stat.isFile()||path.extname(source).toLowerCase()!=='.wav'||source.toLowerCase()===destination.toLowerCase())
            throw Error('SUNO_CN_WAV_IMPORT_FORMAT');
          if(stat.size<1||stat.size>generatedAudioMaxBytes)throw Error(generatedAudioSizeError);
          const target=preparePlanAudioFile(browser.stagingDirectory,parts);
          const file=await stagePlanPuleWave({saveAs:path=>fs.promises.copyFile(source,path,fs.constants.COPYFILE_EXCL),
            cancel:async()=>{}},target,check);
          written.push(target);
          sha256[version==='A'?0:1]=file.sha256;
        }
        if(sha256[0]&&sha256[0]===sha256[1])throw Error('SUNO_CN_WAV_IMPORT_DUPLICATE');
        check();
        commitStarted=true;
        await rpc('resumeManualSunoWav',{attemptId,receipt:{...receipt,sunoWavs:{requestId,sha256}}});
        return true;
      }finally{
        if(!commitStarted)removePlanAudioFiles(written);
        if(active.get(scope.runId)===controller)active.delete(scope.runId);
      }
    },
    async pump(){
      if(scanning||!options.available())return;
      scanning=true;
      const generation=options.generation();
      const current=()=>options.available()&&generation===options.generation();
      const started:Promise<void>[]=[];
      try{
        const tasks:PlanPuleTask[]=await rpc('list');
        if(!current())return;
        for(const task of tasks){
          if(active.has(task.runId))continue;
          const controller=new AbortController();
          active.set(task.runId,controller);
          started.push(execute(task,controller.signal,current).finally(()=>active.delete(task.runId)));
        }
        const browserOnly=!!tasks.length||!!active.size;
        if(!recovering&&(!browserOnly||options.browser?.withHistoryPage)){
          recovering=true;
          started.push(recover(()=>{if(!current())throw Error('WORKSPACE_CHANGED');},browserOnly).finally(()=>{recovering=false;}));
        }
      }finally{scanning=false;}
      await Promise.allSettled(started);
    },
    stop(runId:string){
      active.get(runId)?.abort(Error('STOP_REQUESTED'));
      void options.browser?.closeTaskWindow?.(runId).catch(()=>undefined);
    },
    invalidate(){
      for(const controller of active.values())controller.abort(Error('WORKSPACE_CHANGED'));
    },
  };
}
