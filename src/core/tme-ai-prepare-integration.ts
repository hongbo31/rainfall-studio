import {assertPublicationFile} from './publication-foundation';
import {resolveTmeAiPrepareScope,TmeAiScopeInputSchema,verifyPlanTmeAppendWrite} from './tme-ai-scope';
import {prepareSimplePublication,publishSimple,saveSimplePublication} from './simple-publication';
import {unifiedPublicationService} from './unified-publication-integration';
import {TmeAiPrepareGrantSchema} from '../shared/tme-ai-prepare';
import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import type {Studio} from './studio';
import {hash,type Row} from './database';
import {digest} from './assets';

import {cleanLyricText} from '../shared/tme-lyrics';
import type {TmeAiPrepareGrant} from '../shared/tme-ai-prepare';
import {TmeAiPrepareService} from './tme-ai-prepare';
import {archivePublicationDownloadsAsync,type PlanArchiveCheckpoint} from './download-archive';
import {preparePublicationFileVerification} from './publication-file-verification';
import {inspectPcmWav} from '../shared/pcm-wav';
import type {PublishSelection} from '../shared/platform-config';
import {publicationOwnerActive} from './publication-tasks';

type PcmReader=(file:string)=>ReturnType<typeof inspectPcmWav>;
export function verifyCurrentTmeAiScope(s:Studio,g:TmeAiPrepareGrant,fileDigest=digest,readPcm=inspectPcmWav){
 const current=resolveTmeAiPrepareScope(s,{workId:g.workId,...(g.publicationTaskId?{publicationTaskId:g.publicationTaskId,accountId:g.accountId}:{})},fileDigest,readPcm);
 if(g.publicationTaskId){const account=s.repo.maybe('accounts',g.accountId!);if(current.accountId!==g.accountId||account?.remoteSubject&&account.remoteSubject!==g.identity.subjectHash)throw Error('PREPARATION_ACCOUNT_SCOPE');}
 const material=(v:any)=>({workId:v.workId,sourceAudio:v.sourceAudio,upload:v.upload,cover:v.cover,lyricsHash:v.lyricsHash,metadata:v.metadata,...(v.existingAlbum?{existingAlbum:v.existingAlbum}:{})});
 if(hash(material(current))!==hash(material(g)))throw Error('PREPARATION_GRANT_STALE');
}
export function verifyTmeAiPrepareAssets(s:Studio,g:TmeAiPrepareGrant,context?:{readOnly?:boolean;fileDigest?:typeof digest;readPcm?:PcmReader;readLegacyPcm?:PcmReader}){
 const current=!context?.readOnly&&s.repo.maybe('settings','tme-ai-prepare:grant:'+g.id)?.value?.scopeSource==='current-work';
 if(current)verifyCurrentTmeAiScope(s,g,context?.fileDigest,context?.readPcm);
 const work=s.get('works',g.workId);
 const variant=work.selectedAudioVariant==='B'?'B':'A';
 if(work.assets?.[variant==='B'?'audio_B':'audio_A']!==g.sourceAudio.assetId||g.sourceAudio.variant!==variant)throw Error('SOURCE_AUDIO_SCOPE');
 const audio=s.get('assets',g.sourceAudio.assetId);
 if(audio.kind!=='audio'||audio.sha256!==g.sourceAudio.sha256||g.upload.derivedFromSha256!==audio.sha256)throw Error('SOURCE_AUDIO_SCOPE');
 const source=s.locate(audio.id);
 if(work.assets?.cover!==g.cover.assetId)throw Error('COVER_ASSET_SCOPE');
 const cover=s.get('assets',g.cover.assetId);
 if(cover.kind!=='image'||cover.sha256!==g.cover.sha256)throw Error('COVER_ASSET_SCOPE');s.locate(cover.id);
 if(hash(cleanLyricText(work.lyrics??'').cleaned)!==g.lyricsHash)throw Error('LYRICS_HASH_CHANGED');
 if(work.title!==g.metadata.title)throw Error('WORK_METADATA_SCOPE');
 // The approved official artist identity may differ from a legacy local placeholder.
 // registerGrant binds metadata.artistName to the trusted official identity; never rename the artist row.
 if(!path.isAbsolute(g.upload.path)||!fs.existsSync(g.upload.path)||fs.lstatSync(g.upload.path).isSymbolicLink()||!fs.statSync(g.upload.path).isFile()||fs.realpathSync(g.upload.path)===fs.realpathSync(source.file))throw Error('UPLOAD_PATH_SCOPE');
 assertPublicationFile({file:g.upload.path,sha256:g.upload.sha256},{error:'UPLOAD_HASH_CHANGED',rejectSymlinks:true},context?.fileDigest);
 const readPcm=current?context?.readPcm:context?.readLegacyPcm;
 if(readPcm)readPcm(g.upload.path);
 else inspectPcmWav(g.upload.path,'legacy-grant');
 // These hashes bind approved local originals and the approved derived PCM intent.
 // They do not assert that the official site exposes a remotely verified byte hash.
}
export function createTmeAiPrepareService(s:Studio){return new TmeAiPrepareService(s.repo,{now:s.now,verifyAssets:(g,context)=>verifyTmeAiPrepareAssets(s,g,context),verifyWrite:(g,_step,jobId)=>verifyPlanTmeAppendWrite(s,g,jobId),verifyResumePicker:(g,dialog)=>{
 const expected=path.dirname(s.locate(g.cover.assetId).file),same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
 if(!path.isAbsolute(dialog.actualDirectory)||!same(path.resolve(dialog.actualDirectory),path.resolve(expected))||!same(fs.realpathSync(dialog.actualDirectory),fs.realpathSync(expected)))throw Error('PICKER_DIRECTORY_SCOPE');
},verifyResumeCrop:(g,selection)=>{
 const expected=s.locate(g.cover.assetId).file,same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
 if(!path.isAbsolute(selection.path)||!same(path.resolve(selection.path),path.resolve(expected))||!same(fs.realpathSync(selection.path),fs.realpathSync(expected))||selection.sha256!==g.cover.sha256)throw Error('CROP_SELECTION_SCOPE');
}})}
const idSchema=z.strictObject({id:z.uuid()});
const listScopeSchema=z.strictObject({
 workId:z.uuid().optional(),grantId:z.uuid().optional(),
 publicationTaskId:z.uuid().optional(),accountId:z.uuid().optional(),
}).refine(i=>i.publicationTaskId||i.accountId?!!(i.workId&&i.publicationTaskId&&i.accountId):true);
const scopedGrantSchema=z.strictObject({grant:TmeAiPrepareGrantSchema,accountId:z.uuid(),publicationTaskId:z.uuid().optional()});
type ScopedGrant=z.output<typeof scopedGrantSchema>;

function readScopedRegistration(s:Studio,i:ScopedGrant){
 const taskId=i.publicationTaskId??i.grant.publicationTaskId;
 if(i.publicationTaskId&&i.grant.publicationTaskId!==i.publicationTaskId||i.grant.accountId&&i.grant.accountId!==i.accountId)throw Error('PREPARATION_ACCOUNT_SCOPE');
 const service=unifiedPublicationService(s);
 const candidates=taskId?service.listByIds([taskId]):service.listByWorks([i.grant.workId]);
 const tasks=candidates.filter(t=>t.workId===i.grant.workId&&t.targets.some((target:string)=>['qqmusic','kugou'].includes(target))&&!['published','reviewing','rejected'].includes(t.state));
 const accounts=[...new Set(tasks.map(t=>t.accountId))];
 if(accounts.length!==1||accounts[0]!==i.accountId||tasks.some(t=>t.dispatchedAt||t.reason==='PROTECTED_PUBLISHED_WORK'))throw Error('PREPARATION_ACCOUNT_SCOPE');
 const account=s.get('accounts',i.accountId);
 if(!['tme','qqmusic','kugou'].includes(account.provider)||account.remoteSubject&&account.remoteSubject!==i.grant.identity.subjectHash)throw Error('IDENTITY_SCOPE');
 const selections:PublishSelection[]=tasks.map(task=>({
  workIds:[task.workId],targets:task.targets,accountOverrides:Object.fromEntries(task.targets.map((target:string)=>[target,i.accountId])),
 }));
 const activeOwners=tasks.map(task=>publicationOwnerActive(s.repo,task.publicationRunId));
 return {tasks,account,selections,activeOwners};
}

function saveScopedGrant(s:Studio,i:ScopedGrant,account:Row,verify?:()=>void){
 const grant=s.tmeAiPrepareService().registerGrant(i.grant,verify);
 const saved=s.get('settings','tme-ai-prepare:grant:'+grant.id);
 s.save('settings',{...saved,value:{...saved.value,scopeSource:'current-work'}});
 if(!account.remoteSubject)s.save('accounts',{...account,remoteSubject:i.grant.identity.subjectHash});
 return grant;
}

export async function registerTmeAiScopedGrantAsync(s:Studio,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const i=scopedGrantSchema.parse(input);
 const service=await checkpoint(()=>s.tmeAiPrepareService());
 const {scope,workStamp}=await checkpoint(()=>({
  scope:readScopedRegistration(s,i),workStamp:hash(s.get('works',i.grant.workId)),
 }));
 const scopeStamp=hash(scope);
 const assertWork=(work:Row)=>{
  if(hash(work)!==workStamp)throw Error('PUBLICATION_PREPARATION_CHANGED');
 };
 const current:PlanArchiveCheckpoint=step=>checkpoint(()=>{
  if(s.closing||hash(readScopedRegistration(s,i))!==scopeStamp)throw Error('PUBLICATION_PREPARATION_CHANGED');
  assertWork(s.get('works',i.grant.workId));
  return step();
 });
 const proof=await preparePublicationFileVerification(s,current,(view,fileDigest,readPcm,readLegacyPcm)=>{
  verifyCurrentTmeAiScope(view,i.grant,fileDigest,readPcm);
  if(!service.inspectRegistration(i.grant).old)verifyTmeAiPrepareAssets(view,i.grant,{readOnly:true,fileDigest,readLegacyPcm});
  return scope.selections.map(selection=>prepareSimplePublication(view,selection));
 });
 const assertArchive=await archivePublicationDownloadsAsync(
  s,scope.selections.map(({workIds:[workId]})=>({workId,accountId:i.accountId})),current,
  {beforeArchive:()=>proof.recheck(),work:assertWork},
 );
 return current(()=>s.repo.transaction(()=>{
  assertArchive();
  proof.recheck();
  const grant=saveScopedGrant(s,i,scope.account,()=>proof.recheck());
  // The new binding changes the local account fingerprint on the publication request.
  // Recompute it after binding with the same verified file evidence.
  for(const prepared of proof.recheck())saveSimplePublication(s,prepared,true);
  return grant;
 }));
}

function readPrepareContext(s:Studio,id:string,files:Studio=s){
 const context=s.tmeAiPrepareService().context(id);
 return{
  ...context,
  lyricsText:cleanLyricText(s.get('works',context.job.workId).lyrics??'').cleaned,
  coverPath:files.locate(context.grant.input.cover.assetId).file,
  sourceAudioPath:files.locate(context.grant.input.sourceAudio.assetId).file,
 };
}

export async function readTmeAiPrepareContextAsync(s:Studio,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const {id}=idSchema.parse(input);
 const proof=await preparePublicationFileVerification(s,checkpoint,view=>readPrepareContext(s,id,view));
 return checkpoint(()=>proof.recheck());
}

export async function startTmeAiPrepareAsync(s:Studio,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const service=await checkpoint(()=>s.tmeAiPrepareService());
 const proof=await preparePublicationFileVerification(s,checkpoint,(view,fileDigest,readPcm,readLegacyPcm)=>
  service.inspectStart(input,grant=>verifyTmeAiPrepareAssets(view,grant,{fileDigest,readPcm,readLegacyPcm})),
 );
 return checkpoint(()=>service.start(input,()=>{proof.recheck();}));
}

export async function verifyTmeAiPrepareStepAsync(s:Studio,action:'claim'|'record',input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const service=await checkpoint(()=>s.tmeAiPrepareService());
 const proof=await preparePublicationFileVerification(s,checkpoint,(view,fileDigest,readPcm,readLegacyPcm)=>{
  view.planAlbumService=()=>s.planAlbumService();
  const assets=(grant:TmeAiPrepareGrant,context?:{readOnly?:boolean})=>
   verifyTmeAiPrepareAssets(view,grant,{...context,fileDigest,readPcm,readLegacyPcm});
  if(action==='record')return service.inspectRecord(input,assets);
  return service.inspectClaim(input,assets,(grant,_step,jobId)=>verifyPlanTmeAppendWrite(view,grant,jobId));
 });
 return checkpoint(()=>service[action](input,()=>proof.recheck()));
}

/** Only the parent Core port routes here; renderer RPC has no corresponding methods. */
export function executeTmeAiPrepare(s:Studio,action:string,input:unknown={}){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 if(action==='resolveScope')return resolveTmeAiPrepareScope(s,TmeAiScopeInputSchema.parse(input));
 if(action==='grantContext'){const id=idSchema.parse(input).id;const grant=s.repo.maybe('settings','tme-ai-prepare:grant:'+id)?.value;if(!grant)throw Error('NOT_FOUND');return grant;}
 if(action==='registerScopedGrant'){
  const i=scopedGrantSchema.parse(input);
  return s.repo.transaction(()=>{
   const {account,selections}=readScopedRegistration(s,i);
   verifyCurrentTmeAiScope(s,i.grant);
   const grant=saveScopedGrant(s,i,account);
   for(const selection of selections)publishSimple(s,selection);
   return grant;
  });
 }
 const service=s.tmeAiPrepareService();
 switch(action){
  case 'registerGrant':return service.registerGrant(input);
  case 'start':return service.start(input);
  case 'claim':return service.claim(input);
  case 'record':return service.record(input);
  case 'block':return service.block(input);
  case 'interrupt':return service.interrupt(input);
  case 'resumeInterruptedPicker':return service.resumeInterruptedPicker(input);
  case 'resumeInterruptedCrop':return service.resumeInterruptedCrop(input);
  case 'reconcileAppliedCover':return service.reconcileAppliedCover(input);
  case 'reconcileAlbumSnapshot':return service.reconcileAlbumSnapshot(input);
  case 'reconcileTermsPreview':return service.reconcileTermsPreview(input);
  case 'reconcile':return service.reconcile(input);
  case 'context':return readPrepareContext(s,idSchema.parse(input).id);
  case 'contextPublic':return service.contextPublic(idSchema.parse(input).id);
  case 'listPublic':{
   const scope=listScopeSchema.parse(input);
   if(scope.publicationTaskId){
    const task=s.repo.maybe('settings','unified-publication:v1:'+scope.publicationTaskId)?.value;
    if(!task||task.workId!==scope.workId||task.accountId!==scope.accountId)throw Error('PREPARATION_ACCOUNT_SCOPE');
   }
   return service.listPublic(scope);
  }
  default:throw Error('METHOD_NOT_ALLOWED');
 }
}
