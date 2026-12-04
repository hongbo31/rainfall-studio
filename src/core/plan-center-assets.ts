import {z} from 'zod';
import type {Studio} from './studio';
import type {PlanCenterRun,PlanCenterItem} from '../shared/plan-center';
import {PlanCenterBindWorkSchema,PlanCenterSelectVersionSchema,PlanCenterConfirmMaterialsSchema} from '../shared/plan-center';
import {cleanLyricText} from '../shared/tme-lyrics';
import {hash} from './database';
import {publicationPayload} from './publication-payload';
import {resolveFanqieWork} from './fanqie-work';
import {providerPlanFinal} from './provider-plan-text';
import {CenterStore} from './plan-center/storage';
import type {PlanArchiveCheckpoint} from './download-archive';
import {commitWithVerifiedPublicationAssets} from './publication-file-verification';
import {planWorkMatches} from './migu-creation-work';

const normalized=(value:string)=>cleanLyricText(value).cleaned.normalize('NFKC').replace(/\s+/g,' ').trim();
const bindingKey=(id:string)=>'plan-assets:binding:'+id;
const consentKey=(id:string)=>'plan-assets:consent:'+id;
function scope(s:Studio,itemId:string){
 const store=new CenterStore(s.repo),item=store.get('item',itemId),run=item&&store.get('run',item.runId);
 if(!item||!run)throw Error('NOT_FOUND');return{item,run};
}
function assertCurrent(s:Studio,run:PlanCenterRun,item:PlanCenterItem,workId:string){
 const work=s.get('works',workId);
 if(!planWorkMatches(work,{run,item}))throw Error('ARTIST_MISMATCH');
 if(run.snapshot.songType==='instrumental'){
  if(work.config?.voice!=='instrumental'||normalized(work.lyrics??'')||item.material?.lyrics!=='')throw Error('LYRICS_MISMATCH');
 }else if(!item.material?.lyrics||normalized(work.lyrics??'')!==normalized(String(item.material.lyrics)))throw Error('LYRICS_MISMATCH');
 if(work.title.normalize('NFKC').trim()!==String(item.material.title??'').normalize('NFKC').trim())throw Error('TITLE_MISMATCH');
 if(run.snapshot.distinctLyrics&&run.snapshot.material.source==='provider'&&run.snapshot.songType!=='instrumental'){
  const {version}=providerPlanFinal(s.repo,run,item);
  if(work.lyrics!==version.pair.lyrics||work.prompt!==version.pair.musicPrompt)throw Error('PROVIDER_FINAL_CHANGED');
 }
 return work;
}
function versions(s:Studio,work:Record<string,any>,{verify=true}={}):PlanCenterItem['versions']{
 return (['A','B'] as const).flatMap(version=>{
  const assetId=work.assets?.['audio_'+version];if(!assetId)return[];
  const asset=s.get('assets',assetId);if(asset.kind!=='audio')throw Error('ASSET_ROLE');
  if(verify)s.locate(asset.id);
  const source=work.audioVersions?.find((v:any)=>v.assetId===assetId);
  return[{version,assetId,sha256:asset.sha256,...(source?.providerSongId?{externalId:source.providerSongId}:{})}];
 });
}
function recordedVersionMatches(s:Studio,work:Record<string,any>,version:PlanCenterItem['versions'][number]){
 if(!version.assetId)return true;
 return work.assets?.['audio_'+version.version]===version.assetId&&
  (!version.sha256||s.repo.maybe('assets',version.assetId)?.sha256===version.sha256);
}
function invalidatePlanConsent(s:Studio,itemId:string){
 const old=s.repo.maybe('settings',consentKey(itemId));
 if(old)s.save('settings',{...old,value:{...old.value,invalidated:true,invalidatedAt:s.now().toISOString()}});
}
function assertEditable(s:Studio,item:PlanCenterItem,run:PlanCenterRun){
 if(run.stopRequested)throw Error('STOP_REQUESTED');
 if(s.repo.planPublicationLinksByItemId(item.id).some(r=>r.value?.publicationTaskId))throw Error('MATERIALS_LOCKED');
 if(new CenterStore(s.repo).stagesForRunItem(run.id,item.id).some(a=>a.stage==='materials'&&a.state==='succeeded'))throw Error('MATERIALS_LOCKED');
}

type WorkBinding=z.infer<typeof PlanCenterBindWorkSchema>;
type VersionSelection=z.infer<typeof PlanCenterSelectVersionSchema>;

function readPlanRecordingScope(item:PlanCenterItem,run:PlanCenterRun,work:ReturnType<typeof assertCurrent>){
 const stamp=hash([run.id,run.snapshot,item.workId,item.selectedVersion,item.versions,item.material,
  work.id,work.revision,work.selectedAudioVariant,work.assets?.audio_A,work.assets?.audio_B,work.audioVersions]);
 return {item,run,work,stamp};
}

function readPlanWorkBinding(s:Studio,input:WorkBinding){
 const {item,run}=scope(s,input.itemId);
 assertEditable(s,item,run);
 if(run.snapshot.music.route!=='manual')throw Error('EXISTING_AUDIO_ROUTE_REQUIRED');
 const work=s.get('works',input.workId);
 if(work.revision!==input.expectedWorkRevision)throw Error('REVISION_CONFLICT');
 assertCurrent(s,run,item,work.id);
 if(item.workId&&item.workId!==work.id)throw Error('WORK_ALREADY_BOUND');
 if(input.expectedAudioAssets&&
   (work.assets?.audio_A!==input.expectedAudioAssets.audio_A||work.assets?.audio_B!==input.expectedAudioAssets.audio_B))throw Error('MATERIALS_CHANGED');
 if(!work.assets?.audio_A&&!work.assets?.audio_B)throw Error('AUDIO_REQUIRED');
 return readPlanRecordingScope(item,run,work);
}

function savePlanWorkBinding(s:Studio,{item,run,work}:ReturnType<typeof readPlanWorkBinding>,list:PlanCenterItem['versions']){
 const saved=s.planCenterService().bindWork({itemId:item.id,workId:work.id,versions:list,selectedVersion:run.snapshot.music.versionPolicy==='first'?'A':item.selectedVersion});
 const recorded=item.versions.find(version=>version.version===saved.selectedVersion);
 if(recorded&&!recordedVersionMatches(s,work,recorded)){
  if(work.lyricsConfirmation)s.save('works',{...work,revision:work.revision+1,lyricsConfirmation:null});
  invalidatePlanConsent(s,item.id);
 }
 s.save('settings',{id:bindingKey(item.id),value:{itemId:item.id,runId:run.id,workId:work.id,source:'existing-work',versions:list,createdAt:s.now().toISOString()}});
 s.repo.audit('planCenter.work.bound',item.id,{workId:work.id,newGeneration:false});return saved;
}
export function bindPlanWork(s:Studio,raw:unknown){
 const input=PlanCenterBindWorkSchema.parse(raw);
 return s.repo.transaction(()=>{
  const current=readPlanWorkBinding(s,input);
  return savePlanWorkBinding(s,current,versions(s,current.work));
 });
}
/** Internal adoption of an already materialized managed music work. No renderer-supplied asset IDs. */
export function adoptPlanMusicWork(s:Studio,run:PlanCenterRun,item:PlanCenterItem,workId:string){
 const work=assertCurrent(s,run,item,workId),list=versions(s,work);
 const selectedVersion=run.snapshot.music.versionPolicy==='first'?'A':item.selectedVersion;
 const saved=s.planCenterService().bindWork({itemId:item.id,workId,versions:list,selectedVersion,collectOnly:run.stopRequested});
 s.save('settings',{id:bindingKey(item.id),value:{itemId:item.id,runId:run.id,workId,source:'managed-music',versions:list,createdAt:s.now().toISOString()}});return saved;
}
/** Only the exact persisted inbox cover may be adopted; rewritten lyrics require a new cover. */
export function adoptPlanIncomingCover(s:Studio,run:PlanCenterRun,item:PlanCenterItem,rewriteCount:number){
 if(rewriteCount)throw Error('COVER_REFRESH_REQUIRED');
 if(!item.workId)throw Error('WORK_BINDING_REQUIRED');
 const work=assertCurrent(s,run,item,item.workId);
 const candidate=typeof item.material?.candidateId==='string'?s.repo.maybe('textCandidates',item.material.candidateId):null;
 const cover=candidate?.cover,asset=cover?.assetId?s.repo.maybe('assets',cover.assetId):null;
 if(!asset||asset.kind!=='image'||asset.sha256!==cover.sha256)throw Error('COVER_REQUIRED');
 s.locate(asset.id);
 if(work.assets?.cover&&work.assets.cover!==asset.id)throw Error('COVER_ALREADY_BOUND');
 if(work.assets?.cover!==asset.id)s.save('works',{...work,revision:work.revision+1,assets:{...work.assets,cover:asset.id},assetHistory:[...new Set([...(work.assetHistory??[]),asset.id])]});
 return asset;
}
function readPlanVersionSelection(s:Studio,input:VersionSelection){
 const {item,run}=scope(s,input.itemId);
 assertEditable(s,item,run);
 if(!item.workId)throw Error('WORK_BINDING_REQUIRED');
 const work=assertCurrent(s,run,item,item.workId);
 if(run.snapshot.music.versionPolicy==='first'&&input.version!=='A')throw Error('VERSION_POLICY_FIRST');
 const assetId=work.assets?.['audio_'+input.version];
 if(input.expectedAssetId&&input.expectedAssetId!==assetId)throw Error('MATERIALS_CHANGED');
 if(!assetId)throw Error('AUDIO_VERSION_MISMATCH');
 if(input.expectedAudioHash&&s.get('assets',assetId).sha256!==input.expectedAudioHash)throw Error('MATERIALS_CHANGED');
 return readPlanRecordingScope(item,run,work);
}

function savePlanVersionSelection(s:Studio,{item,work}:ReturnType<typeof readPlanVersionSelection>,list:PlanCenterItem['versions'],version:VersionSelection['version']){
 const recorded=item.versions.find(entry=>entry.version===version);
 const changed=(work.selectedAudioVariant??'A')!==version||!!recorded&&!recordedVersionMatches(s,work,recorded);
 if(changed||work.selectedAudioVariant!==version)s.save('works',{...work,revision:work.revision+1,selectedAudioVariant:version,...(changed?{lyricsConfirmation:null}:{})});
 const saved=s.planCenterService().bindWork({itemId:item.id,workId:work.id,versions:list,selectedVersion:version});
 if(changed)invalidatePlanConsent(s,item.id);
 s.repo.audit('planCenter.version.selected',item.id,{version,assetId:list.find(v=>v.version===version)!.assetId});return saved;
}

export function selectPlanVersion(s:Studio,raw:unknown){
 const input=PlanCenterSelectVersionSchema.parse(raw);
 return s.repo.transaction(()=>{
  const current=readPlanVersionSelection(s,input);
  return savePlanVersionSelection(s,current,versions(s,current.work),input.version);
 });
}
export const ConfirmPlanMaterialsSchema=PlanCenterConfirmMaterialsSchema;
type MaterialConfirmation=z.infer<typeof ConfirmPlanMaterialsSchema>;

function readConfirmationWork(s:Studio,input:MaterialConfirmation){
 const {item,run}=scope(s,input.itemId);
 assertEditable(s,item,run);
 if(!item.workId||!item.selectedVersion)throw Error('VERSION_SELECTION_REQUIRED');
 const work=assertCurrent(s,run,item,item.workId);
 if(work.revision!==input.expectedWorkRevision)throw Error('REVISION_CONFLICT');
 if((work.selectedAudioVariant==='B'?'B':'A')!==item.selectedVersion)throw Error('AUDIO_SELECTION_MISMATCH');
 const recorded=item.versions.find(entry=>entry.version===item.selectedVersion);
 if(recorded&&!recordedVersionMatches(s,work,recorded))throw Error('MATERIALS_CHANGED');
 return {item,run,work};
}

function materialConfirmationSnapshot(s:Studio,{item,run,work}:ReturnType<typeof readConfirmationWork>){
 const audioAssetId=work.assets?.[item.selectedVersion==='B'?'audio_B':'audio_A'];
 // Instrumentals do not advance the work revision when saving their attestation.
 const consent=run.snapshot.songType==='instrumental'?s.repo.maybe('settings',consentKey(item.id))?.value:null;
 return hash([run.id,item.workId,item.selectedVersion,run.snapshot.songType,audioAssetId,work.assets?.cover,work.lyricsVersionId,consent]);
}

function prepareMaterialConfirmation(s:Studio,input:MaterialConfirmation,{item,run,work}:ReturnType<typeof readConfirmationWork>){
 const payload=publicationPayload(s,work);
 if(!payload.audio||!payload.cover||payload.audio.sha256!==input.audioHash||payload.cover.sha256!==input.coverHash||payload.lyrics.plainHash!==input.lyricsHash)
  throw Error('MATERIALS_CHANGED');
 return ()=>{
  if(run.snapshot.songType!=='instrumental'){
   if(!payload.lyrics.versionId)throw Error('MATERIALS_CHANGED');
   s.lyricService().confirm({workId:work.id,versionId:payload.lyrics.versionId,plainHash:input.lyricsHash,audioHash:input.audioHash,confirmed:true},{includeHistory:false});
  }
  const evidence={id:consentKey(item.id),value:{itemId:item.id,workId:work.id,audioHash:input.audioHash,coverHash:input.coverHash,lyricsHash:input.lyricsHash,rightsStatement:input.rightsStatement,source:'user-attestation',providerLicenseVerified:false,at:s.now().toISOString()}};
  s.save('settings',evidence);s.repo.audit('planCenter.materials.confirmed',item.id,{workId:work.id,evidenceId:evidence.id,providerLicenseVerified:false});return evidence.value;
 };
}

export function confirmPlanMaterials(s:Studio,raw:unknown){
 const input=ConfirmPlanMaterialsSchema.parse(raw);
 return s.repo.transaction(()=>prepareMaterialConfirmation(s,input,readConfirmationWork(s,input))());
}

type PlanMaterialFileAction='planCenter.bindWork'|'planCenter.selectVersion'|'planCenter.confirmMaterials';
export function isPlanMaterialFileAction(method:string):method is PlanMaterialFileAction{
 return method==='planCenter.bindWork'||method==='planCenter.selectVersion'||method==='planCenter.confirmMaterials';
}

export function executePlanMaterialFileAction(s:Studio,method:PlanMaterialFileAction,raw:unknown,checkpoint?:PlanArchiveCheckpoint){
 if(method==='planCenter.bindWork'){
  const input=PlanCenterBindWorkSchema.parse(raw);
  return commitWithVerifiedPublicationAssets(s,method,()=>readPlanWorkBinding(s,input),(view,current)=>{
   const list=versions(view,current.work);
   return ()=>savePlanWorkBinding(s,current,list);
  },checkpoint);
 }
 if(method==='planCenter.selectVersion'){
  const input=PlanCenterSelectVersionSchema.parse(raw);
  return commitWithVerifiedPublicationAssets(s,method,()=>readPlanVersionSelection(s,input),(view,current)=>{
   const list=versions(view,current.work);
   return ()=>savePlanVersionSelection(s,current,list,input.version);
  },checkpoint);
 }
 const input=ConfirmPlanMaterialsSchema.parse(raw);
 return commitWithVerifiedPublicationAssets(s,method,()=>{
  const current=readConfirmationWork(s,input);
  return {...current,stamp:materialConfirmationSnapshot(s,current)};
 },(view,current)=>prepareMaterialConfirmation(view,input,current),checkpoint);
}
export function syncPlanMaterials(s:Studio,run:PlanCenterRun,item:PlanCenterItem){
 if(!item.workId)return{ready:false,reasons:['WORK_BINDING_REQUIRED']};
 const work=assertCurrent(s,run,item,item.workId),reasons:string[]=[];
 const version=item.selectedVersion??(run.snapshot.music.versionPolicy==='first'?'A':undefined);
 if(!version)return{ready:false,reasons:['VERSION_SELECTION_REQUIRED']};
 const recorded=item.versions.find(entry=>entry.version===version);
 if(recorded&&!recordedVersionMatches(s,work,recorded))return{ready:false,reasons:['PLAN_RECORDING_CHANGED']};
 const list=versions(s,work);
 if(!list.some(v=>v.version===version))return{ready:false,reasons:['AUDIO_REQUIRED']};
 if((work.selectedAudioVariant??'A')!==version)return{ready:false,reasons:['AUDIO_SELECTION_MISMATCH']};
 const payload=publicationPayload(s,work),consent=s.repo.maybe('settings',consentKey(item.id))?.value;
 if(run.snapshot.outputs.cover&&(run.snapshot.songType==='instrumental'||run.snapshot.distinctLyrics)&&payload.cover){
  const proof=s.coverHandoff().verifiedSelectedReceipt(work.id);
  const cover=new CenterStore(s.repo).stagesForRunItem(run.id,item.id).find(a=>a.stage==='cover'&&a.state==='succeeded');
  if(cover?.result?.assetId!==proof.asset.id||cover?.result?.sha256!==proof.asset.sha256)return{ready:false,reasons:['COVER_MATERIAL_CHANGED'],payload};
 }
 if(run.snapshot.fanqie?.materialsConsent&&run.snapshot.authorization.publish&&!run.snapshot.publishTargets.some(t=>t.enabled)){
  if(!payload.cover)return{ready:false,reasons:['COVER_REQUIRED'],payload};
  const source=resolveFanqieWork(s,{workId:work.id,variant:version});
  if(!['generated','assisted','none'].includes(source.ai))return{ready:false,reasons:['FANQIE_AI_DISCLOSURE_REQUIRED']};
  const evidenceId='plan-fanqie-materials:'+item.id;
  const evidence={workId:work.id,fingerprint:source.fingerprint,source:'plan-standing-consent',lyricsTextMatched:true,audioAuditionVerified:false};
  if(hash(s.repo.maybe('settings',evidenceId)?.value??null)!==hash(evidence))s.save('settings',{id:evidenceId,value:evidence});
  const materials={itemId:item.id,title:work.title,lyrics:payload.lyrics.raw,coverAssetId:work.assets.cover,audioAssetId:work.assets['audio_'+version],rightsEvidenceId:evidenceId,consistencyEvidenceId:evidenceId,selectedVersion:version};
  s.planCenterService().setMaterials(materials);
  return{ready:true,reasons:[],workId:work.id,materials,payload};
 }
 reasons.push(...payload.warnings);
 if(!consent||consent.invalidated||consent.workId!==work.id||consent.audioHash!==payload.audio?.sha256||consent.coverHash!==payload.cover?.sha256||consent.lyricsHash!==payload.lyrics.plainHash)reasons.push('RIGHTS_ATTESTATION_REQUIRED');
 if(reasons.length||!payload.audio||!payload.cover)return{ready:false,reasons:[...new Set(reasons)],payload};
 const materials={itemId:item.id,title:work.title,lyrics:payload.lyrics.raw,coverAssetId:payload.cover.assetId,audioAssetId:payload.audio.assetId,rightsEvidenceId:consentKey(item.id),consistencyEvidenceId:'lyrics-confirmation:'+hash(JSON.stringify(work.lyricsConfirmation)),selectedVersion:version};
 s.planCenterService().setMaterials(materials);
 return{ready:true,reasons:[],workId:work.id,materials,payload};
}
export function planMaterialPreview(s:Studio,itemId:string){
 const {item,run}=scope(s,itemId);
 if(!item.workId)return null;
 const work=assertCurrent(s,run,item,item.workId);
 if(item.versions.some(version=>!recordedVersionMatches(s,work,version)))
  return {reason:'PLAN_RECORDING_CHANGED',availableVersions:versions(s,work,{verify:false})};
 return {...publicationPayload(s,work),workRevision:work.revision,selectedVersion:item.selectedVersion??null,
  consent:s.repo.maybe('settings',consentKey(item.id))?.value??null};
}
