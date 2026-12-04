import {assertPlanIdentity} from './plan-identity';
import {hasPlanAlbumAdapter} from '../shared/plan-albums';
import type {Studio} from './studio';
import type {PlanCenterItem,PlanCenterList,PlanCenterPublishTarget,PlanCenterRun} from '../shared/plan-center';
import {PlanPublicationLinkSchema,PlanPublicationAlbumBindingSchema,type PlanPublicationLink,type PlanPublicationCapabilities} from '../shared/plan-publication';
import {platformTargets,type PlatformTarget,type PublishSelection} from '../shared/platform-config';
import {listPlatformConfigurations} from './platform-config';
import {publishSimple,checkSimplePublication,prepareSimplePublication,prepareSimplePublicationBatchAsync,saveSimplePublication,type PreparedPublication} from './simple-publication';
import {unifiedPublicationService} from './unified-publication-integration';
import {externalTmeReceipt} from './external-tme-receipt';
import {CenterStore,digest} from './plan-center/storage';
import {planMaterialFileView} from './plan-material-file-view';
import {archivePublicationDownloadsAsync,type PlanArchiveCheckpoint} from './download-archive';
import {preparePublicationFileVerification} from './publication-file-verification';
import {createCoreRequestQueue} from './request-queue';

const prefix='plan-publication:v1:';
const online=new Set(['reviewing','published','rejected']);
const isStopped=(run:PlanCenterRun)=>run.stopRequested||['stopped','stopping','failed'].includes(run.state);
const protectedReasons=new Set(['PROTECTED_PUBLISHED_WORK','OFFICIAL_RECORD_ALREADY_EXISTS','AI_PREPARATION_NOT_APPLICABLE']);
type BackgroundPublication={
 checkpoint:PlanArchiveCheckpoint;
 prepared?:{key:string;verify:()=>PreparedPublication};
};
type VerifiedAlbumPublication={
 targets:readonly PlanCenterPublishTarget[];
 fingerprint:string;
 prepare:(selection:PublishSelection,archive:boolean)=>PreparedPublication;
};
const legacyPreparations=new WeakMap<Studio,{keys:Set<string>;queue:ReturnType<typeof createCoreRequestQueue>}>();
const maxOutstandingPreparations=24;

function legacySelection(run:PlanCenterRun,item:PlanCenterItem,target:PlanCenterPublishTarget,targets?:PlatformTarget[]):PublishSelection{
 // QQ and Kugou share a recording family when submitted under the same account.
 const family=targets??run.snapshot.publishTargets.filter(t=>t.enabled&&t.accountId===target.accountId&&
  platformTargets.includes(t.platform as PlatformTarget)&&(['qqmusic','kugou'].includes(target.platform)?['qqmusic','kugou'].includes(t.platform):t.platform===target.platform))
  .map(t=>t.platform as PlatformTarget);
 return {workIds:[item.workId!],targets:family,accountOverrides:Object.fromEntries(family.map(platform=>[platform,target.accountId]))};
}

/** Prepares all members of the requested account's album family before entering the writer. */
export async function preparePlanAlbumPublicationSync(s:Studio,read:()=>{run:PlanCenterRun;item:PlanCenterItem},
 requested:{platform:string;accountId:string},checkpoint:PlanArchiveCheckpoint){
 const key=(selection:PublishSelection,archive:boolean)=>digest([selection,archive]);
 const snapshot=()=>{
  if(s.closing)throw Error('STOP_REQUESTED');
  const {run,item}=read();
  if(isStopped(run)||run.state==='completed')throw Error('STOP_REQUESTED');
  if(!run.snapshot.authorization.publish)throw Error('ALBUM_PUBLICATION_AUTHORIZATION_REQUIRED');
  const plan=new CenterStore(s.repo).get('plan',run.planId);
  if(!plan||plan.revision!==run.planRevision)throw Error('PLAN_REVISION_CHANGED');
  const tme=['qqmusic','kugou'].includes(requested.platform);
  const targets=run.snapshot.publishTargets.filter(target=>target.enabled&&target.accountId===requested.accountId&&
   (tme?['qqmusic','kugou'].includes(target.platform):target.platform===requested.platform));
  if(!targets.some(target=>target.platform===requested.platform))throw Error('ALBUM_TARGET_NOT_CONFIGURED');
  const links=targets.map(target=>s.repo.maybe('settings',prefix+digest([run.id,item.id,target.platform,target.accountId]))?.value as PlanPublicationLink|undefined);
  const service=unifiedPublicationService(s);
  const tasks=links.map(link=>link?.publicationTaskId?service.byId(link.publicationTaskId):undefined);
  const stamp=digest([run.id,run.snapshot,item.id,item.workId,item.materials,item.versions,item.materialFingerprint,links,tasks]);
  return {run,item,targets,stamp,links,tasks};
 };
 const initial=await checkpoint(snapshot);
 const current=()=>{
  const scope=snapshot();
  if(scope.stamp!==initial.stamp)throw Error('PLAN_PUBLICATION_MATERIALS_CHANGED');
  return scope;
 };
 const proof=await preparePublicationFileVerification(s,checkpoint,view=>{
  const {run,item,targets,links,tasks}=current();
  const fingerprint=planPublicationMaterialFingerprint(view,run,item),prepared=new Map<string,PreparedPublication>();
  targets.forEach((target,index)=>{
   const archive=!links[index]?.publicationTaskId;
   if(archive)assertPlanIdentity(s,run,target);
   const selection=legacySelection(run,item,target,tasks[index]?.targets);
   const id=key(selection,archive);
   if(!prepared.has(id))prepared.set(id,prepareSimplePublication(view,selection));
  });
  return {fingerprint,prepared};
 });
 const needsArchive=initial.links.some(link=>!link?.publicationTaskId);
 const archive=needsArchive?await archivePublicationDownloadsAsync(s,[{workId:initial.item.workId!,accountId:requested.accountId}],
  step=>checkpoint(()=>{current();return step();}),{beforeArchive:()=>proof.recheck(),work:()=>{current();}}):undefined;
 return ()=>{
  const {run,item,targets}=current();
  archive?.();
  const {fingerprint,prepared}=proof.recheck();
  const verify:VerifiedAlbumPublication={targets,fingerprint,prepare:(selection,writeArchive)=>{
   const result=prepared.get(key(selection,writeArchive));
   if(!result)throw Error('PLAN_PUBLICATION_MATERIALS_CHANGED');
   return result;
  }};
  return {run,item,fingerprint,sync:()=>syncPlanPublications(s,{runs:[run],items:[item]},undefined,verify)};
 };
}

function backgroundPreparation(s:Studio,run:PlanCenterRun,item:PlanCenterItem,target:PlanCenterPublishTarget,selection:PublishSelection,
 background:BackgroundPublication,archive:boolean):PreparedPublication|undefined{
 const key=digest([run.id,item.id,selection,archive]);
 if(background.prepared)return background.prepared.key===key?background.prepared.verify():undefined;
 const lane=legacyPreparations.get(s)??{keys:new Set<string>(),queue:createCoreRequestQueue(timing=>s.recordCorePerformance(timing))};
 if(lane.keys.has(key)||lane.keys.size>=maxOutstandingPreparations)return;
 lane.keys.add(key);
 legacyPreparations.set(s,lane);
 const {checkpoint}=background;
 const store=new CenterStore(s.repo);
 const itemStamp=(row:PlanCenterItem)=>digest([row.workId,row.selectedVersion,row.materials,row.materialFingerprint,row.versions]);
 const expected=itemStamp(item);
 const current=()=>{
  if(s.closing)throw Error('STOP_REQUESTED');
  const owner=store.get('run',run.id),row=store.get('item',item.id);
  if(!owner||isStopped(owner))throw Error('STOP_REQUESTED');
  if(!row||row.runId!==owner.id||itemStamp(row)!==expected||digest(owner.snapshot)!==digest(run.snapshot))
   throw Error('PLAN_PUBLICATION_MATERIALS_CHANGED');
  assertPlanIdentity(s,owner,target);
  return {owner,row};
 };
 void lane.queue.enqueue(async()=>{
  const startedAt=performance.now();
  try{
   let verify:()=>PreparedPublication;
   try{
    const prepared=await prepareSimplePublicationBatchAsync(s,[selection],checkpoint,{
     assertCurrent:current,...(archive?{}:{archive:false as const}),
    });
    verify=()=>prepared()[0];
   }catch(error){verify=()=>{throw error};}
   await checkpoint(()=>{
    if(s.closing)return;
    const owner=store.get('run',run.id),row=store.get('item',item.id);
    if(!owner||isStopped(owner)||!row||itemStamp(row)!==expected||digest(owner.snapshot)!==digest(run.snapshot))return;
    syncPlanPublications(s,{runs:[owner],items:[row]},{checkpoint,prepared:{key,verify}});
   });
  }finally{
   lane.keys.delete(key);
   if(!s.closing)s.recordCorePerformancePhase('planCenter.legacyPublicationPreparation',startedAt);
  }
 },'planCenter.legacyPublicationPreparation').catch(()=>undefined);
}
/** Queue plumbing exists. No installed production directory/create/append contract is verified. */
export function planPublicationCapabilities(_s:Studio):PlanPublicationCapabilities{return{
 publication:{available:true,reason:'LOCAL_UNIFIED_PUBLICATION_QUEUE'},
 albumCatalog:{available:false,reason:'OFFICIAL_ALBUM_CATALOG_UNAVAILABLE'},
 albumCreate:{available:false,reason:'ALBUM_CREATE_UNAVAILABLE'},
 albumAppend:{available:false,reason:'ALBUM_APPEND_UNAVAILABLE'},
}}
export function planPublicationStatus(s:Studio,runId?:string):PlanPublicationLink[]{
 return (runId ? s.repo.planPublicationLinksByRunId(runId) : s.repo.settingsByPrefix(prefix))
  .map(row=>PlanPublicationLinkSchema.parse(row.value));
}
/** Original receipt provenance only. This historical evidence never authorizes another write. */
export function planPublicationBindingEvidence(s:Studio,link:PlanPublicationLink){
 if(!link.albumBindingId)return null;
 const original=link.albumBindingSnapshot??(typeof s.planAlbumService==='function'?s.planAlbumService().bindingById(link.albumBindingId):undefined);
 if(!original||original.id!==link.albumBindingId||original.scope.platform!==link.platform||original.scope.accountId!==link.accountId)return null;
 return original;
}
/** Verifies actual original bytes and the selected recording already bound by PlanCenter. */
export function planPublicationMaterialFingerprint(s:Studio,run:PlanCenterRun,item:PlanCenterItem){
 if(!item.workId)throw Error('PLAN_WORK_BINDING_REQUIRED');
 if(!item.materials)throw Error('PLAN_MATERIALS_REQUIRED');
 const work=s.get('works',item.workId),m=item.materials;
 if(work.artistId!==run.snapshot.artistId)throw Error('PLAN_WORK_ARTIST_SCOPE');
 const selected=work.selectedAudioVariant==='B'?'B':'A';
 if(selected!==m.selectedVersion||work.title!==m.title||work.lyrics!==m.lyrics||work.assets?.[selected==='B'?'audio_B':'audio_A']!==m.audioAssetId||work.assets?.cover!==m.coverAssetId)throw Error('PLAN_WORK_MATERIAL_SCOPE');
 const version=item.versions.find(v=>v.version===m.selectedVersion);
 if(version?.assetId&&version.assetId!==m.audioAssetId)throw Error('PLAN_AUDIO_VERSION_SCOPE');
 const audio=s.get('assets',m.audioAssetId),cover=s.get('assets',m.coverAssetId);
 if(audio.kind!=='audio'||cover.kind!=='image'||version?.sha256&&version.sha256!==audio.sha256)throw Error('PLAN_ASSET_SCOPE');
 s.locate(audio.id);s.locate(cover.id);
 return digest({workId:work.id,artistId:work.artistId,materials:m,audio:{id:audio.id,sha256:audio.sha256},cover:{id:cover.id,sha256:cover.sha256},rights:work.rights,ai:work.ai,isCover:work.isCover,coverAuthorization:work.coverAuthorization,metadata:work.publicationMetadata??work.metadata??{},config:work.config??{}});
}
function project(s:Studio,link:PlanPublicationLink):PlanPublicationLink{
 if(!link.publicationTaskId)return link;
 const task=unifiedPublicationService(s).byId(link.publicationTaskId);
 if(task.workId!==link.workId||task.accountId!==link.accountId||!task.targets.includes(link.platform))return{...link,state:'blocked',onlineVerified:false,reason:'PLAN_PUBLICATION_TASK_SCOPE',receipt:undefined};
 const account=s.repo.maybe('accounts',link.accountId),receipt=task.receipt;
 const albums=typeof s.planAlbumService==='function'?s.planAlbumService():null;
 const bound=planPublicationBindingEvidence(s,link)??(link.albumBindingId?albums?.bindingForRun({runId:link.runId,platform:link.platform,accountId:link.accountId}):null);
 if(online.has(task.state)&&receipt&&(bound?.source==='offline-fixture'||receipt.source==='offline-fixture'||receipt.fixture===true||task.source==='offline-fixture'))return{...link,state:task.state,sourceState:task.state,onlineVerified:false,receipt,reason:'OFFLINE_FIXTURE_ONLY'};
 if(online.has(task.state)&&receipt&&link.albumBindingId&&(!bound||bound.id!==link.albumBindingId||bound.scope.accountFingerprint!==account?.remoteSubject||receipt.albumId!==bound.albumId))return{...link,state:'blocked',sourceState:task.state,onlineVerified:false,receipt:undefined,reason:'PLAN_ALBUM_RECEIPT_SCOPE'};
 let verified=online.has(task.state)&&!!receipt&&!!account?.remoteSubject&&receipt.subjectHash===account.remoteSubject;
 // Legacy official records still prevent duplicate writes. Attribute them to an account only with identity evidence.
 if(task.reason==='OFFICIAL_RECORD_ALREADY_EXISTS'){
  const original=externalTmeReceipt(s.repo,task.workId,task.audioSha);
  verified=online.has(task.state)&&!!receipt&&!!original?.subjectHash&&original.subjectHash===account?.remoteSubject;
 }
 if(verified)return{...link,state:task.state,sourceState:task.state,onlineVerified:true,receipt,reason:task.reason??undefined};
 if(online.has(task.state))return{...link,state:'blocked',sourceState:task.state,onlineVerified:false,receipt:undefined,reason:'OFFICIAL_RECEIPT_ACCOUNT_UNVERIFIED'};
 const state:PlanPublicationLink['state']=task.state==='reconcile_required'?'unknown':task.state==='queued'?'local_queue':task.state==='preparing'?'preparing':task.state==='awaiting_authorization'?'awaiting_authorization':task.state==='awaiting_confirmation'?'awaiting_confirmation':'blocked';
 const job=task.prepareJobId?s.repo.maybe('settings','tme-ai-prepare:job:'+task.prepareJobId)?.value:null;
 return{...link,state:job?.state==='awaiting_terms_review'&&state!=='unknown'&&state!=='awaiting_confirmation'?'prepared':state,sourceState:task.state,onlineVerified:false,receipt:undefined,reason:task.reason??undefined};
}
/** Only freezes local intent and reads the original services. It never invokes upload/terms/submit. */
export function syncPlanPublications(s:Studio,snapshot?:Pick<PlanCenterList,'runs'|'items'>,background?:BackgroundPublication,verified?:VerifiedAlbumPublication):PlanPublicationLink[]{
 if(s.mode!=='production')return snapshot?[]:planPublicationStatus(s);
 // Construct once before this local sync transaction, so restart recovery is never rolled back by a queue gate.
 const albums=typeof s.planAlbumService==='function'?s.planAlbumService():null;
 return s.repo.transaction(()=>{
  const rows=snapshot??s.planCenterService().list(),stamp=s.now().toISOString();
  const itemsByRun=new Map<string,PlanCenterItem[]>();
  for(const item of rows.items){const items=itemsByRun.get(item.runId)??[];items.push(item);itemsByRun.set(item.runId,items);}
  for(const run of rows.runs)for(const item of itemsByRun.get(run.id)??[])for(const target of verified?.targets??run.snapshot.publishTargets.filter(t=>t.enabled)){
   const id=digest([run.id,item.id,target.platform,target.accountId]),key=prefix+id;
   const old=s.repo.maybe('settings',key)?.value as PlanPublicationLink|undefined;
   const stopped=isStopped(run);
   if(!old&&(stopped||!item.materials))continue;
   let link:PlanPublicationLink=old??{id,runId:run.id,itemId:item.id,workId:item.workId,platform:target.platform,accountId:target.accountId,albumIntent:target.album,state:'blocked',onlineVerified:false,createdAt:stamp,updatedAt:stamp};
   try{
    if(old?.publicationTaskId)link=project(s,link);
    if(link.onlineVerified||stopped){
     if(stopped&&!link.onlineVerified&&link.state!=='unknown'&&!online.has(link.state)&&link.sourceState!=='preparing'){
      if(link.publicationTaskId){
       const service=unifiedPublicationService(s),task=service.byId(link.publicationTaskId);
       if(!task.dispatchedAt&&!online.has(task.state)&&task.state!=='reconcile_required'&&!protectedReasons.has(task.reason)&&
         (task.state!=='blocked'||task.reason!=='PLAN_STOP_REQUESTED'))
        service.update({id:task.id,expectedRevision:task.revision,patch:{state:'blocked',reason:'PLAN_STOP_REQUESTED'}});
      }
      link={...link,state:'stopped',reason:'PLAN_STOP_REQUESTED'};
     }
     saveLink(s,key,old,link,stamp);
     continue;
    }
    const view=background?planMaterialFileView(s,item.workId?s.repo.maybe('works',item.workId):undefined,
     item.materials?[item.materials.audioAssetId,item.materials.coverAssetId]:[],{
      key:'plan-publication:'+item.id,
      resume:()=>{void background.checkpoint(()=>{
       if(s.closing)return;
       const store=new CenterStore(s.repo),owner=store.get('run',run.id),row=store.get('item',item.id);
       if(owner&&!isStopped(owner)&&row?.runId===owner.id)
        syncPlanPublications(s,{runs:[owner],items:[row]},{checkpoint:background.checkpoint});
      }).catch(()=>undefined);},
     }):s;
    if(!view)continue;
    const fingerprint=verified?.fingerprint??planPublicationMaterialFingerprint(view,run,item);
    if(link.workId&&link.workId!==item.workId||link.materialFingerprint&&link.materialFingerprint!==fingerprint||item.materialFingerprint&&item.materialFingerprint!==fingerprint)throw Error('PLAN_PUBLICATION_MATERIALS_CHANGED');
    if(!link.materialFingerprint)link={...link,workId:item.workId,materialFingerprint:fingerprint};
    if(target.platform==='fanqie')throw Error('FANQIE_BROWSER_RUNTIME_UNAVAILABLE');
    if(!hasPlanAlbumAdapter(target.platform))throw Error('PLATFORM_ALBUM_ADAPTER_NOT_IMPLEMENTED');
    const binding=albums?.bindingForRun({runId:run.id,platform:target.platform,accountId:target.accountId})??null;
    const selectionHash=digest(target.album);
    const append=albums?.appendsForRun(run.id).find(o=>o.itemId===item.id&&o.scope.accountId===target.accountId&&(['qqmusic','kugou'].includes(target.platform)?['qqmusic','kugou'].includes(o.scope.platform):o.scope.platform===target.platform)&&o.selectionHash===selectionHash&&o.materialFingerprint===fingerprint);
    const create=albums?.creationForSelection(run.planId,target.accountId,selectionHash);
    const originalBinding=link.albumBindingSnapshot??(binding?PlanPublicationAlbumBindingSchema.parse({id:binding.id,albumId:binding.albumId,title:binding.title,scope:binding.scope,source:binding.source,onlineVerified:binding.onlineVerified}):undefined);
    link={...link,albumBindingId:link.albumBindingId??binding?.id,albumBindingSnapshot:originalBinding,albumOperationId:append?.id??link.albumOperationId??create?.id};
    if(!link.publicationTaskId){
     assertPlanIdentity(s,run,target);
     if(!platformTargets.includes(target.platform as PlatformTarget))throw Error('PLATFORM_EXECUTOR_UNAVAILABLE');
     const selection=legacySelection(run,item,target);
     const prepared=verified?.prepare(selection,true)??(background&&backgroundPreparation(s,run,item,target,selection,background,true));
     if(background&&!prepared)continue;
     const result=prepared?saveSimplePublication(s,prepared,true):publishSimple(s,selection);
     const task=result.pipeline.find(t=>t.accountId===target.accountId&&t.workId===item.workId&&t.targets.includes(target.platform));
     if(!task)throw Error('PLAN_PUBLICATION_TASK_SCOPE');link={...link,publicationTaskId:task.id};
    }
    if(link.publicationTaskId){
     const service=unifiedPublicationService(s),task=service.byId(link.publicationTaskId);
     if(!task.dispatchedAt&&!online.has(task.state)&&task.state!=='reconcile_required'){
      const reason=!run.snapshot.authorization.publish?'PLAN_PUBLICATION_AUTHORIZATION_REQUIRED':!binding?(target.album.mode==='existing'?'ALBUM_CATALOG_REQUIRED':create?.state==='unknown'?'ALBUM_CREATE_RECONCILE_REQUIRED':'ALBUM_CREATE_CONFIRMATION_REQUIRED'):append?.state==='unknown'?'ALBUM_APPEND_RECONCILE_REQUIRED':!append||!['dispatching','succeeded'].includes(append.state)||append.publicationTaskId!==task.id||append.albumId!==binding.albumId?'ALBUM_APPEND_AUTHORIZATION_REQUIRED':null;
      const protectedReason=protectedReasons.has(task.reason);
      if(reason&&!protectedReason&&(task.state!=='blocked'||task.reason!==reason))service.update({id:task.id,expectedRevision:task.revision,patch:{state:'blocked',reason}});
      else if(!reason&&!protectedReason&&task.state==='blocked'&&/^(ALBUM_|PLAN_STOP_REQUESTED|PLAN_PUBLICATION_AUTHORIZATION_REQUIRED)/.test(task.reason??'')){
       const selection=legacySelection(run,item,target,task.targets);
       const prepared=verified?.prepare(selection,false)??(background&&backgroundPreparation(s,run,item,target,selection,background,false));
       if(background&&!prepared)continue;
       const configs=prepared?[]:listPlatformConfigurations(s.repo);
       const checks=prepared?prepared.map(entry=>entry.request):task.targets.map((platform:PlatformTarget)=>{const config=configs.find(c=>c.target===platform);if(!config)throw Error('PLATFORM_CONFIGURATION_REQUIRED');return checkSimplePublication(s,s.get('works',item.workId!),platform,config,target.accountId)});
       const state=checks.some((c:any)=>c.state==='needs_configuration')?'needs_configuration':checks.some((c:any)=>c.state==='needs_materials')?'needs_materials':'queued';
       service.update({id:task.id,expectedRevision:task.revision,patch:{state,reason:state==='queued'?null:state==='needs_configuration'?'PLAN_PUBLICATION_CONFIGURATION_REQUIRED':'PLAN_PUBLICATION_MATERIALS_REQUIRED'}});
      }
     }
     link=project(s,link);
    }
   }catch(e){
    const reason=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'PLAN_PUBLICATION_MATERIALS_INVALID';
    // An in-flight unknown stays unknown; changed local bytes never authorize another queue family.
    link={...link,state:link.state==='unknown'?'unknown':'blocked',reason};
    if(link.publicationTaskId){const service=unifiedPublicationService(s),[task]=service.listByIds([link.publicationTaskId]);if(task&&!task.dispatchedAt&&!online.has(task.state)&&task.state!=='reconcile_required'&&(task.state!=='blocked'||task.reason!==reason))service.update({id:task.id,expectedRevision:task.revision,patch:{state:'blocked',reason}});}
   }
   saveLink(s,key,old,link,stamp);
  }
  return background?[]:snapshot?rows.runs.flatMap(run=>planPublicationStatus(s,run.id)):planPublicationStatus(s);
 });
}
function saveLink(s:Studio,key:string,old:PlanPublicationLink|undefined,link:PlanPublicationLink,stamp:string){
 if(!old||digest(old)!==digest(link))s.save('settings',{id:key,value:PlanPublicationLinkSchema.parse({...link,updatedAt:stamp})});
}
