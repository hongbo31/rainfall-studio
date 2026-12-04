import {assertTaskIdentity} from './plan-identity';
import {z} from 'zod';
import type {Studio} from './studio';
import {UnifiedPublicationService,publicationMaterialHash,publicationEffectiveMaterialHash} from './unified-publication';
import {checkSimplePublication,prepareSimplePublicationBatchAsync,publishSimple,saveSimplePublication} from './simple-publication';
import {hash,type Row} from './database';
import type {PlanArchiveCheckpoint} from './download-archive';
import {listPlatformConfigurations} from './platform-config';
import {verifyTmeAiPrepareAssets,verifyCurrentTmeAiScope} from './tme-ai-prepare-integration';
import {preparePublicationFileVerification} from './publication-file-verification';
const cache=new WeakMap<Studio,{repo:Studio['repo'];service:UnifiedPublicationService}>();
function verifyTaskMaterials(s:Studio,task:Row){
 assertTaskIdentity(s,task.id);
 const configs=listPlatformConfigurations(s.repo);
 for(const target of task.targets){
  const config=configs.find(c=>c.target===target);if(!config)throw Error('PLATFORM_CONFIGURATION_REQUIRED');
  const current=checkSimplePublication(s,s.get('works',task.workId),config.target,config,task.accountId);
  const expected=task.materialFingerprints?.[target]??(task.targets.length===1?task.materialFingerprint:undefined);
  if(['needs_configuration','needs_materials'].includes(current.state)||(expected?publicationMaterialHash(current.materialSnapshot)!==expected:publicationEffectiveMaterialHash(current.materialSnapshot)!==publicationEffectiveMaterialHash(task.materialSnapshot)))throw Error('PUBLICATION_MATERIALS_CHANGED');
 }
}
export function unifiedPublicationService(s:Studio){
 const old=cache.get(s);if(old?.repo===s.repo)return old.service;
 const service=new UnifiedPublicationService(s.repo,{now:s.now,verify:task=>verifyTaskMaterials(s,task)});
 cache.set(s,{repo:s.repo,service});return service;
}
const idInput=z.strictObject({id:z.uuid()});
function readPreparationContext(s:Studio,id:string){
  const task=unifiedPublicationService(s).byId(id);
  if(task.reason==='PROTECTED_PUBLISHED_WORK')throw Error('PROTECTED_PUBLISHED_WORK');
  const account=task.accountId?s.repo.maybe('accounts',task.accountId):null;
  const work=s.get('works',task.workId),slot=work.selectedAudioVariant==='B'?'audio_B':'audio_A',source=work.assets?.[slot]?s.repo.maybe('assets',work.assets[slot]):null;
  const candidates=source&&account?.remoteSubject?s.repo.tmePreparationRows('grantsForWork',task.workId).map(r=>r.value).filter(g=>!g.suspended&&(!g.input.publicationTaskId||g.input.publicationTaskId===task.id&&g.input.accountId===task.accountId)&&g.input?.identity?.subjectHash===account.remoteSubject&&g.input?.sourceAudio?.assetId===source.id&&g.input?.sourceAudio?.sha256===source.sha256):[];
  return {task,account,work,source,candidates};
}
function verifiedPreparationContext(s:Studio,{task,candidates}:ReturnType<typeof readPreparationContext>,fileDigest?:(file:string)=>string){
  const grants=candidates.filter(g=>{try{verifyTmeAiPrepareAssets(s,g.input,{fileDigest,readOnly:true});verifyCurrentTmeAiScope(s,g.input,fileDigest);return true}catch{return false}});
  if(grants.length>1)throw Error('PREPARATION_GRANT_AMBIGUOUS');
  if(!grants.length)return{task,grant:null,job:null};
  const grant=grants[0];
  const jobs=s.repo.tmePreparationRows('jobsForGrant',grant.id).map(r=>r.value);
  if(jobs.length>1)throw Error('PREPARATION_JOB_AMBIGUOUS');
  const scoped=!!grant.input.publicationTaskId;
  return{task,grant:{id:grant.id,revision:grant.revision,workId:task.workId,scopeKind:scoped?'task':'legacy',...(scoped?{publicationTaskId:grant.input.publicationTaskId,accountId:grant.input.accountId}:{})},job:jobs[0]??null};
}
export function executeUnifiedPublication(s:Studio,action:string,input:unknown={}){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const service=unifiedPublicationService(s);
 if(action==='list'){z.strictObject({}).parse(input);return service.list()}
 if(action==='current')return service.assertWorkflowCurrent(idInput.parse(input).id);
 if(action==='claim')return service.claim(input);
 if(action==='update')return service.update(input);
 if(action==='linkReviewed')return service.linkReviewed(input);
 if(action==='prepareContext')return verifiedPreparationContext(s,readPreparationContext(s,idInput.parse(input).id));
 throw Error('METHOD_NOT_ALLOWED');
}

type UnifiedFileAction='claim'|'linkReviewed'|'prepareContext';
export function isUnifiedPublicationFileAction(action:string):action is UnifiedFileAction{
 return action==='claim'||action==='linkReviewed'||action==='prepareContext';
}
export async function executeUnifiedPublicationFileAction(s:Studio,action:UnifiedFileAction,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 if(action==='prepareContext'){
  const {id}=idInput.parse(input);
  const expected=await checkpoint(()=>hash(readPreparationContext(s,id)));
  const proof=await preparePublicationFileVerification(s,checkpoint,(view,fileDigest)=>{
   const current=readPreparationContext(s,id);
   if(hash(current)!==expected)throw Error('PUBLICATION_PREPARATION_CHANGED');
   return verifiedPreparationContext(view,current,fileDigest);
  });
  return checkpoint(()=>proof.recheck());
 }
 const service=await checkpoint(()=>unifiedPublicationService(s));
 const read=()=>action==='claim'?{task:service.inspectClaim(input)}:service.inspectReviewLink(input);
 const expected=await checkpoint(()=>hash(read()));
 const proof=await preparePublicationFileVerification(s,checkpoint,view=>{
  const current=read();
  if(hash(current)!==expected)throw Error('PUBLICATION_PREPARATION_CHANGED');
  verifyTaskMaterials(view,current.task);
 });
 const verify=()=>proof.recheck();
 return checkpoint(()=>action==='claim'?service.claim(input,verify):service.linkReviewed(input,verify));
}

type MetadataSaveInput = { workId: string; expectedRevision: number; metadata: Record<string, unknown> };

function readMetadataEdit(s: Studio, input: MetadataSaveInput) {
 const work = s.get('works', input.workId);
 if (work.revision !== input.expectedRevision) throw Error('REVISION_CONFLICT');
 if (['把晚安留在门口','留一盏灯'].includes(work.title.normalize('NFKC').trim())) throw Error('PROTECTED_PUBLISHED_WORK');
 const tasks = unifiedPublicationService(s).listByWorks([work.id]);
 if (tasks.some(task => task.dispatchedAt) || s.repo.hasTmeOperationForWork(work.id)) throw Error('PUBLICATION_MATERIALS_LOCKED');
 if (String(input.metadata.generatedOn) > s.now().toISOString().slice(0,10)) throw Error('GENERATED_DATE_INVALID');
 return { work, tasks };
}

function metadataDraft(s: Studio, work: Row, metadata: MetadataSaveInput['metadata']): Row {
 return {...work,revision:work.revision+1,updatedAt:s.now().toISOString(),publicationMetadata:{...work.publicationMetadata,...metadata}};
}

function refreshSelection(workId: string, task: Row) {
 return {
  workIds: [workId],
  targets: task.targets,
  accountOverrides: Object.fromEntries(task.targets.map((target: string) => [target, task.accountId])),
 };
}

/** Local factual fields only. Saving does not register preparation consent. */
export function savePublicationMetadata(s:Studio,i:MetadataSaveInput){
 return s.repo.transaction(()=>{
  const { work, tasks } = readMetadataEdit(s, i);
  s.save('works', metadataDraft(s, work, i.metadata));
  for(const task of tasks)publishSimple(s,refreshSelection(work.id, task));
  return s.get('works',work.id);
 });
}

export async function savePublicationMetadataAsync(s: Studio, input: MetadataSaveInput, checkpoint: PlanArchiveCheckpoint) {
 const start = await checkpoint(() => readMetadataEdit(s, input));
 const draft = metadataDraft(s, start.work, input.metadata);
 const expected = hash(start);
 const assertCurrent = () => {
  if (s.closing || hash(readMetadataEdit(s, input)) !== expected) throw Error('PUBLICATION_PREPARATION_CHANGED');
 };
 const prepare = start.tasks.length
  ? await prepareSimplePublicationBatchAsync(s, start.tasks.map(task => refreshSelection(start.work.id, task)), checkpoint, { work: draft, assertCurrent })
  : undefined;
 return checkpoint(() => s.repo.transaction(() => {
  const prepared = prepare?.();
  if (!prepare) assertCurrent();
  s.save('works', draft);
  for (const group of prepared ?? []) saveSimplePublication(s, group, true);
  return s.get('works', draft.id);
 }));
}
