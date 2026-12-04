import {z} from 'zod';
import type {Studio} from './studio';
import {PlanAlbumService,type PlanAlbumOptions} from './plan-albums';
import {validate} from '../shared/schemas';
import {hasPlanAlbumAdapter,PlanAlbumOperationIdSchema,PlanAlbumTargetSchema,PlanAlbumStatusSchema} from '../shared/plan-albums';
import {planPublicationMaterialFingerprint,planPublicationStatus,syncPlanPublications,planPublicationBindingEvidence,preparePlanAlbumPublicationSync} from './plan-center-publication';
import {unifiedPublicationService} from './unified-publication-integration';
import {CenterStore,digest} from './plan-center/storage';
import type {PlanArchiveCheckpoint} from './download-archive';
import {preparePublicationFileVerification} from './publication-file-verification';

type PreparedAlbumSync=Awaited<ReturnType<typeof preparePlanAlbumPublicationSync>>;
const fileActions=new Set(['planAlbums.preview','planAlbums.prepareAppend','internal.planAlbums.authorize',
 'internal.planAlbums.claim','internal.planAlbums.activateAppend']);
export const isPlanAlbumFileAction=(method:string)=>fileActions.has(method);

function readAlbumItem(s:Studio,runId:string,itemId:string){
 const store=new CenterStore(s.repo),run=store.get('run',runId),item=store.get('item',itemId);
 if(!run||!item||item.runId!==run.id)throw Error('ALBUM_ITEM_SCOPE');
 return {store,run,item};
}

export function createPlanAlbumService(s:Studio,options:PlanAlbumOptions={}){
 return new PlanAlbumService(s.repo,{now:s.now,...options,materialFingerprint:albumMaterialReader(s)});
}
function albumMaterialReader(s:Studio):NonNullable<PlanAlbumOptions['materialFingerprint']>{
 return (runId,itemId)=>{
  const {run,item}=readAlbumItem(s,runId,itemId);
  return planPublicationMaterialFingerprint(s,run,item);
 };
}
function verifiedAlbumMaterial(prepared:ReturnType<PreparedAlbumSync>):NonNullable<PlanAlbumOptions['materialFingerprint']>{
 return (runId,itemId)=>{
  if(runId!==prepared.run.id||itemId!==prepared.item.id)throw Error('ALBUM_ITEM_SCOPE');
  return prepared.fingerprint;
 };
}
function readAppendOperation(service:PlanAlbumService,input:unknown){
 const {operationId}=PlanAlbumOperationIdSchema.parse(input),operation=service.operationById(operationId);
 if(!operation||operation.kind!=='append'||!operation.publicationTaskId||!operation.itemId)throw Error('ALBUM_APPEND_OPERATION_REQUIRED');
 return {...operation,itemId:operation.itemId,publicationTaskId:operation.publicationTaskId};
}
function publicOperation<T extends {receipt?:unknown;authorizationHash?:unknown}>(operation:T){const {receipt,authorizationHash,...safe}=operation;return safe}
export async function executePlanAlbumFileAction(s:Studio,method:string,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 if(!isPlanAlbumFileAction(method))throw Error('METHOD_NOT_ALLOWED');
 const service=await checkpoint(()=>s.planAlbumService());
 if(method==='planAlbums.prepareAppend'){
  const p=validate(method,input) as {runId:string;itemId:string;platform:string;accountId:string};
  if(!hasPlanAlbumAdapter(p.platform))throw Error('PLATFORM_ALBUM_ADAPTER_NOT_IMPLEMENTED');
  const prepared=await preparePlanAlbumPublicationSync(s,()=>readAlbumItem(s,p.runId,p.itemId),p,checkpoint);
  return checkpoint(()=>executePlanAlbums(s,'prepareAppend',input,prepared));
 }
 if(method==='internal.planAlbums.activateAppend'){
  const operation=await checkpoint(()=>readAppendOperation(service,input));
  const expected=digest(operation);
  const read=()=>{
   const current=readAppendOperation(service,input);
   if(current.state!=='dispatching')throw Error('ALBUM_APPEND_NOT_CLAIMED');
   if(digest(current)!==expected)throw Error('ALBUM_AUTHORIZATION_STALE');
   return readAlbumItem(s,current.runId,current.itemId);
  };
  const prepared=await preparePlanAlbumPublicationSync(s,read,operation.scope,checkpoint);
  return checkpoint(()=>executeInternalPlanAlbums(s,'activateAppend',input,prepared));
 }
 const preview=method==='planAlbums.preview'?PlanAlbumOperationIdSchema.parse(validate(method,input)):null;
 const authorize=method==='internal.planAlbums.authorize';
 const proof=await preparePublicationFileVerification(s,checkpoint,view=>{
  const material=albumMaterialReader(view);
  if(preview)return service.preview(preview,material);
  if(authorize)service.inspectAuthorization(input,material);
  else service.inspectClaim(input,material);
  return {material};
 });
 return checkpoint(()=>{
  const checked=proof.recheck();
  if('operation' in checked)return {...checked,operation:publicOperation(checked.operation)};
  return authorize?service.authorize(input as any,checked.material):service.claim(input as any,checked.material);
 });
}

export function executePlanAlbums(s:Studio,action:string,input:unknown={},verified?:PreparedAlbumSync){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const p=validate('planAlbums.'+action,input) as any,service=s.planAlbumService();
 if(['select','prepareCreate','prepareAppend'].includes(action)&&!hasPlanAlbumAdapter(p.platform))throw Error('PLATFORM_ALBUM_ADAPTER_NOT_IMPLEMENTED');
 if(action==='status'){const status=service.status(p.runId);return{...status,operations:status.operations.map(publicOperation)}}
 if(action==='catalog'){try{return service.catalog(p)}catch(error){if(error instanceof Error&&error.message==='ALBUM_ACCOUNT_IDENTITY_REQUIRED')return null;throw error}}
 if(action==='select')return service.selectBinding(p);
 if(action==='prepareCreate')return publicOperation(service.prepareCreate(p));
 if(action==='preview'){const result=service.preview(p);return{...result,operation:publicOperation(result.operation)}}
 if(action==='prepareAppend'){
  const prepared=verified?.(),{run,item}=prepared??readAlbumItem(s,p.runId,p.itemId);
  const materialFingerprint=prepared?.fingerprint??planPublicationMaterialFingerprint(s,run,item);
  const links=(prepared?prepared.sync():syncPlanPublications(s,{runs:[run],items:[item]})).filter(l=>l.itemId===p.itemId&&l.platform===p.platform&&l.accountId===p.accountId);
  if(links.length!==1||!links[0].publicationTaskId)throw Error('ALBUM_PUBLICATION_TASK_REQUIRED');
  const task=unifiedPublicationService(s).byId(links[0].publicationTaskId);
  if(task.workId!==item.workId||task.accountId!==p.accountId||!task.targets.includes(p.platform))throw Error('ALBUM_PUBLICATION_TASK_SCOPE');
  return publicOperation(service.prepareAppend({...p,materialFingerprint,publicationTaskId:task.id,...(task.prepareJobId?{prepareJobId:task.prepareJobId}:{})},
   prepared?verifiedAlbumMaterial(prepared):undefined));
 }
 throw Error('METHOD_NOT_ALLOWED');
}
/** This dispatcher is reached only by the trusted Main/Core channel, never renderer RPC. */
export function executeInternalPlanAlbums(s:Studio,action:string,input:unknown={},verified?:PreparedAlbumSync){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const service=s.planAlbumService();
 if(action==='scope')return service.scope(PlanAlbumTargetSchema.parse(input));
 if(action==='context'){
  const p=PlanAlbumOperationIdSchema.parse(input),operation=service.operationById(p.operationId);if(!operation)throw Error('ALBUM_OPERATION_NOT_FOUND');
  const run=new CenterStore(s.repo).get('run',operation.runId);if(!run)throw Error('ALBUM_RUN_NOT_FOUND');
  const artist=s.repo.maybe('artists',run.snapshot.artistId);return{operation,run,artist:artist??null,artistName:String(artist?.name??''),binding:service.bindingForRun({runId:run.id,platform:operation.scope.platform,accountId:operation.scope.accountId})};
 }
 if(action==='recordCatalog')return service.recordCatalog(input as any);
 if(action==='authorize')return service.authorize(input as any);
 if(action==='claim')return service.claim(input as any);
 if(action==='record')return service.record(input as any);
 if(action==='reconcile')return service.reconcile(input as any);
 if(action==='activateAppend'||action==='appendResult'){
  const operation=readAppendOperation(service,input),operationId=operation.id;
  if(action==='activateAppend'&&operation.state!=='dispatching')throw Error('ALBUM_APPEND_NOT_CLAIMED');
  if(action==='appendResult'&&!['dispatching','unknown','succeeded','failed'].includes(operation.state))throw Error('ALBUM_APPEND_NOT_CLAIMED');
  const {store,run,item}=readAlbumItem(s,operation.runId,operation.itemId);
  const prepared=action==='activateAppend'?verified?.():undefined;
  if(!item.workId)throw Error('ALBUM_ITEM_SCOPE');
  if(action==='activateAppend'){
   if(run.stopRequested||['stopping','stopped','failed','completed'].includes(run.state))throw Error('STOP_REQUESTED');
   const plan=store.get('plan',run.planId);if(!plan||plan.revision!==run.planRevision)throw Error('PLAN_REVISION_CHANGED');
   if((prepared?.fingerprint??planPublicationMaterialFingerprint(s,run,item))!==operation.materialFingerprint)throw Error('ALBUM_MATERIALS_CHANGED');
  }
  const currentScope=service.scope(operation.scope);if(currentScope.accountFingerprint!==operation.scope.accountFingerprint)throw Error('ACCOUNT_SCOPE_CHANGED');
  let binding=service.bindingForRun({runId:run.id,platform:operation.scope.platform,accountId:operation.scope.accountId});
  // Expired catalog consent prevents new writes, but cannot discard an already claimed original receipt.
  if(!binding&&action==='appendResult'){
   const original=service.bindingsBySelection({planId:operation.planId,familyKey:operation.familyKey,selectionHash:operation.selectionHash})
    .find(b=>b.albumId===operation.albumId&&b.scope.accountFingerprint===operation.scope.accountFingerprint);
   if(original)binding={...original,id:operation.bindingId!,scope:operation.scope};
  }
  const link=planPublicationStatus(s,run.id).find(l=>l.itemId===item.id&&l.accountId===operation.scope.accountId&&l.platform===operation.scope.platform&&l.publicationTaskId===operation.publicationTaskId&&l.workId===item.workId);if(!link||link.albumBindingId!==operation.bindingId)throw Error('ALBUM_PUBLICATION_TASK_SCOPE');
  if(action==='appendResult'&&link){const original=planPublicationBindingEvidence(s,link);if(original)binding={...binding!,...original} as typeof binding;}
  if(!binding||binding.id!==operation.bindingId||binding.albumId!==operation.albumId||binding.scope.accountFingerprint!==operation.scope.accountFingerprint)throw Error('ALBUM_APPEND_BINDING_SCOPE');
  const task=unifiedPublicationService(s).byId(operation.publicationTaskId);if(task.workId!==item.workId||task.accountId!==operation.scope.accountId||!task.targets.includes(operation.scope.platform))throw Error('ALBUM_PUBLICATION_TASK_SCOPE');
  if(action==='activateAppend'){
   if(prepared)prepared.sync();
   else syncPlanPublications(s,{runs:[run],items:[item]});
   return{operationId,publicationTaskId:task.id,prepareJobId:task.prepareJobId??null};
  }
  const receipt=task.receipt,source=binding.source==='offline-fixture'||operation.source==='offline-fixture'||receipt?.source==='offline-fixture'||receipt?.fixture===true||task.source==='offline-fixture'?'offline-fixture' as const:'official' as const;
  if(['reviewing','published','rejected'].includes(task.state)){
   if(!receipt||typeof(receipt.songId??receipt.externalId)!=='string'||!(receipt.songId??receipt.externalId))throw Error('ALBUM_SONG_RECEIPT_REQUIRED');
   if(receipt.subjectHash!==operation.scope.accountFingerprint)throw Error('ALBUM_RECEIPT_ACCOUNT_SCOPE');if(receipt.albumId!==operation.albumId)throw Error('ALBUM_RECEIPT_ID_MISMATCH');
   const exactReceipt={...receipt,publicationTaskId:task.id,...(task.prepareJobId?{prepareJobId:task.prepareJobId}:{})};return{status:task.state==='rejected'?'failed' as const:'succeeded' as const,source,albumId:operation.albumId,evidenceHash:digest(exactReceipt),receipt:exactReceipt,reason:task.reason??undefined};
  }
  if(task.state==='reconcile_required')return{status:'unknown' as const,source,reason:task.reason??'ALBUM_APPEND_RECONCILE_REQUIRED'};
  return{status:'pending' as const,source,reason:task.reason??undefined};
 }
 if(action==='status'){const p=PlanAlbumStatusSchema.parse(input);return service.status(p.runId)}
 throw Error('METHOD_NOT_ALLOWED');
}
