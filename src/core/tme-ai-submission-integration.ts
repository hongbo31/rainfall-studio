import {z} from 'zod';
import type {Studio} from './studio';
import {TmeAiSubmissionService,type TmeSubmissionVerification,type TmeSubmissionWrite} from './tme-ai-submission';
import {verifyTmeAiPrepareAssets} from './tme-ai-prepare-integration';
import {verifyPlanTmeAppendWrite} from './tme-ai-scope';
import {publicationPayload} from './publication-payload';
import {ExternalTmeReceiptSchema,externalTmeReceipt,externalTmePublicJob,recordExternalTmeObservation} from './external-tme-receipt';
import type {PlanArchiveCheckpoint} from './download-archive';
import {preparePublicationFileVerification} from './publication-file-verification';
const idSchema=z.strictObject({id:z.uuid()}),workSchema=z.strictObject({workId:z.uuid(),publicationTaskId:z.uuid().optional(),accountId:z.uuid().optional()});
const cached=new WeakMap<Studio,{repo:Studio['repo'];service:TmeAiSubmissionService}>();
type AssetEvidence=Parameters<typeof verifyTmeAiPrepareAssets>[2];
/** Read-only material inspection: never creates a work, grant, browser window or submission. */
export function inspectTmeAiSubmissionWork(s:Studio,workId:string,scope?:{publicationTaskId?:string;accountId?:string},
 files?:AssetEvidence){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const work=s.get('works',z.uuid().parse(workId)),payload=publicationPayload(s,{...work,assets:work.assets??{}}),reasons:string[]=[];
 const existing=externalTmeReceipt(s.repo,work.id,payload.audio?.sha256);if(existing)return{workId:work.id,title:work.title,workRevision:work.revision,readyForNative:false,reasons:['OFFICIAL_RECORD_ALREADY_EXISTS'],prepareJobId:null,externalJob:externalTmePublicJob(existing)};
 if(!payload.audio)reasons.push('AUDIO_REQUIRED');
 if(!payload.cover)reasons.push('COVER_REQUIRED');
 if(!payload.lyrics.plainText.trim())reasons.push('LYRICS_REQUIRED');
 if(!payload.lyrics.alignmentConfirmed)reasons.push('LYRICS_ALIGNMENT_REQUIRED');
 if(payload.warnings.includes('LYRICS_BRACKETS_REQUIRE_REVIEW'))reasons.push('LYRICS_MARKERS_REQUIRE_REVIEW');
 if(!work.rights?.trim()||/待确认|待核实|待授权|未确认|未授权|尚无|未生成/.test(work.rights))reasons.push('RIGHTS_UNCONFIRMED');
 if(!['assisted','generated'].includes(work.ai))reasons.push('AI_DISCLOSURE_REQUIRED');
 if(scope?.publicationTaskId){const task=s.repo.maybe('settings','unified-publication:v1:'+scope.publicationTaskId)?.value;if(!task||task.workId!==workId||!scope.accountId||task.accountId!==scope.accountId)throw Error('SUBMISSION_ACCOUNT_SCOPE');}
 const jobs=s.repo.tmePreparationRows('jobsForWork',work.id).map(row=>row.value).filter(job=>{
  if(!scope?.publicationTaskId)return true;
  const input=s.repo.maybe('settings','tme-ai-prepare:grant:'+job.grantId)?.value?.input,account=s.repo.maybe('accounts',scope.accountId!);
  return input?.identity?.subjectHash===account?.remoteSubject&&(!input?.publicationTaskId||input.publicationTaskId===scope.publicationTaskId&&input.accountId===scope.accountId);
 });
 if(!scope?.publicationTaskId&&new Set(jobs.map(job=>s.repo.maybe('settings','tme-ai-prepare:grant:'+job.grantId)?.value?.input?.identity?.subjectHash).filter(Boolean)).size>1)throw Error('SUBMISSION_ACCOUNT_SCOPE_AMBIGUOUS');
 const prepared=jobs.find(job=>job.state==='awaiting_terms_review'&&job.localAlbumSnapshot?.localVerified&&job.terms?.termsHash);
 if(!prepared)reasons.push('PREPARATION_REQUIRED');
 if(prepared){
  const grant=s.repo.maybe('settings','tme-ai-prepare:grant:'+prepared.grantId)?.value;
  if(!grant||grant.suspended)reasons.push('PREPARATION_SCOPE_CHANGED');
  else try{verifyTmeAiPrepareAssets(s,grant.input,files)}catch{reasons.push('PREPARATION_SCOPE_CHANGED')}
 }
 return{workId:work.id,title:work.title,workRevision:work.revision,readyForNative:reasons.length===0,reasons,prepareJobId:prepared?.id??null,materials:{audio:!!payload.audio,cover:!!payload.cover,lyricsAligned:payload.lyrics.alignmentConfirmed,ai:work.ai},termsDependOnPreparedAudio:true};
}
export async function inspectTmeAiSubmissionWorkAsync(s:Studio,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const i=workSchema.parse(input);
 const proof=await preparePublicationFileVerification(s,checkpoint,(view,fileDigest,readPcm,readLegacyPcm)=>{
  view.planAlbumService=()=>s.planAlbumService();
  return inspectTmeAiSubmissionWork(view,i.workId,i,{fileDigest,readPcm,readLegacyPcm});
 });
 return checkpoint(()=>proof.recheck());
}
export function tmeAiSubmissionService(s:Studio){
 const old=cached.get(s);if(old?.repo===s.repo)return old.service;
 const service=new TmeAiSubmissionService(s.repo,{now:s.now,resolvePrepared:id=>s.tmeAiPrepareService().context(id),...submissionVerification(s)});
 cached.set(s,{repo:s.repo,service});return service;
}
function submissionVerification(s:Studio,files?:AssetEvidence):TmeSubmissionVerification{
 return {
  verifyAssets:(grant,context)=>{
   if(!context?.readOnly){
    const material=inspectTmeAiSubmissionWork(s,grant.workId,grant,files);
    if(!material.readyForNative)throw Error('SUBMISSION_MATERIALS_CHANGED');
   }
   verifyTmeAiPrepareAssets(s,grant,{...files,...context});
  },
  verifyWrite:(grant,_phase,prepareJobId)=>verifyPlanTmeAppendWrite(s,grant,prepareJobId),
 };
}
function readSubmissionList(s:Studio,service:TmeAiSubmissionService,input:unknown,files?:AssetEvidence){
 const i=workSchema.parse(input),rows=service.listPublic(i.workId);
 if(!i.publicationTaskId)return rows;
 inspectTmeAiSubmissionWork(s,i.workId,i,files);
 return rows.filter(row=>{
  const prepared=s.repo.maybe('settings','tme-ai-prepare:job:'+row.prepareJobId)?.value;
  const grant=prepared?s.repo.maybe('settings','tme-ai-prepare:grant:'+prepared.grantId)?.value?.input:null;
  return grant?.publicationTaskId===i.publicationTaskId&&grant?.accountId===i.accountId;
 });
}
export function isTmeSubmissionFileAction(action:string,input:unknown):action is TmeSubmissionWrite|'listPublic'{
 if(action==='review'||action==='authorize'||action==='claim')return true;
 // Only acceptance checks local files. Official and unknown outcomes retain their direct journal path.
 if(action==='record')return (input as {result?:{status?:string}}|undefined)?.result?.status==='accepted';
 return action==='listPublic'&&!!(input as {publicationTaskId?:string}|undefined)?.publicationTaskId;
}
export async function executeTmeSubmissionFileAction(s:Studio,action:TmeSubmissionWrite|'listPublic',input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const service=await checkpoint(()=>tmeAiSubmissionService(s));
 if(action==='listPublic'){
  const proof=await preparePublicationFileVerification(s,checkpoint,(view,fileDigest,readPcm,readLegacyPcm)=>{
   view.planAlbumService=()=>s.planAlbumService();
   return readSubmissionList(view,service,input,{fileDigest,readPcm,readLegacyPcm});
  });
  return checkpoint(()=>proof.recheck());
 }
 const proof=await preparePublicationFileVerification(s,checkpoint,(view,fileDigest,readPcm,readLegacyPcm)=>{
  view.planAlbumService=()=>s.planAlbumService();
  const verify=submissionVerification(view,{fileDigest,readPcm,readLegacyPcm});
  service.inspectFileAction(action,input,verify);
  return verify;
 });
 return checkpoint(()=>service[action](input,proof.recheck()));
}
/** Only Main's parent Core port can provide consent and trusted native observations. */
export function executeTmeAiSubmission(s:Studio,action:string,input:unknown={}){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 if(action==='inspectWork'){const i=workSchema.parse(input);return inspectTmeAiSubmissionWork(s,i.workId,i);}
 if(action==='externalRecords'){z.strictObject({}).parse(input);return s.repo.settingsByPrefix('external-publication:tme:').flatMap(r=>{const p=ExternalTmeReceiptSchema.safeParse(r.value);return p.success&&r.id==='external-publication:tme:'+p.data.workId?[p.data]:[]})}
 if(action==='externalContext'){const id=idSchema.parse(input).id;return externalTmeReceipt(s.repo,id)}
 if(action==='externalObservation')return recordExternalTmeObservation(s.repo,input);
 if(action==='preparedContext')return s.tmeAiPrepareService().context(idSchema.parse(input).id);
 if(!['review','authorize','claim','record','interrupt','reconcile','context','receiptContext','publicJob','listPublic'].includes(action))throw Error('METHOD_NOT_ALLOWED');
 const service=tmeAiSubmissionService(s);
 switch(action){
  case 'review':return service.review(input);
  case 'authorize':return service.authorize(input);
  case 'claim':return service.claim(input);
  case 'record':return service.record(input);
  case 'interrupt':return service.interrupt(input);
  case 'reconcile':return service.reconcile(input);
  case 'context':return service.context(idSchema.parse(input).id);
  case 'receiptContext':return service.receiptContext(idSchema.parse(input).id);
  case 'publicJob':return service.publicById(idSchema.parse(input).id);
  case 'listPublic':return readSubmissionList(s,service,input);
 }
}
