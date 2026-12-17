import {z} from 'zod';
import {pendingFanqieContractId,type FanqieCatalogRow} from '../shared/fanqie-catalog';
import { MembershipPolicyError, membershipPolicyFailure } from "../shared/membership-policy";
import type {Studio} from './studio';
import {resolveFanqieWork,withFreshFanqieMaterials,type FanqieWorkSelection} from './fanqie-work';
import {syncPlanMaterials} from './plan-center-assets';
import {publicationOwnerActive} from './publication-tasks';
import {readWorkflowPublication,workflowFanqieAccountAction} from './plan-workflow-publication';
import type {PlanCenterList} from '../shared/plan-center';
import {CenterStore} from './plan-center/storage';
import {planMaterialFileView} from './plan-material-file-view';
import type {PlanArchiveCheckpoint} from './download-archive';
const prefix='plan-fanqie:';
export function planFanqieJobs(s:Studio,runId?:string){
 return (runId ? s.repo.planFanqieRows('runId',[runId]) : s.repo.settingsByPrefix(prefix)).map(row=>row.value);
}

export function planFanqieJobsForRun(s:Studio,runId:string,dispatchIds:readonly string[]=[]){
 const jobs=new Map(planFanqieJobs(s,runId).map(job=>[job.id,job]));
 for(const id of dispatchIds){
  const job=s.repo.maybe('settings',prefix+id)?.value;
  if(job)jobs.set(id,job);
 }
 return [...jobs.values()];
}

type BatchReceiptJob = {
  batchSize?: number;
  state: string;
  prepareContract?: boolean;
  record?: FanqieCatalogRow;
};

export function planFanqieBatchSettled(jobs:readonly BatchReceiptJob[],continueAfterContract:boolean) {
  const size=jobs[0]?.batchSize;
  if(!size||jobs.length!==size)return false;
  const pendingContracts=new Set<string>();
  return jobs.every(job=>{
    if(job.batchSize!==size||!['uploaded','existing'].includes(job.state))return false;
    const stage=job.record?.stage;
    if(stage==='reviewing'||stage==='published')return true;
    if(job.state!=='uploaded'||stage!=='contract_pending')return false;
    if(job.prepareContract===false)return true;
    const contractId=continueAfterContract?pendingFanqieContractId(job.record):undefined;
    if(!contractId)return false;
    pendingContracts.add(contractId);
    return pendingContracts.size===1;
  });
}

function previousBatchSettled(all:ReturnType<typeof planFanqieJobs>,job:any) {
  if(!job.previousBatchId)return true;
  const previous=all.filter(row=>row.runId===job.previousBatchId&&row.publicationRunId===job.publicationRunId&&
    row.accountId===job.accountId&&row.accountKey===job.accountKey&&row.configurationHash===job.configurationHash);
  return planFanqieBatchSettled(previous,job.continueAfterContract===true);
}
export function syncPlanFanqie(s:Studio,snapshot?:Pick<PlanCenterList,'runs'|'items'|'stageAttempts'>,checkpoint?:PlanArchiveCheckpoint){
 if(s.mode!=='production')return;
 const rows=snapshot??s.planCenterService().list();
 const ready=new Set(rows.stageAttempts.filter(attempt=>attempt.stage==='materials'&&attempt.state==='succeeded').map(attempt=>attempt.itemId));
 const itemsByRun=new Map<string,typeof rows.items>();
 for(const item of rows.items){const items=itemsByRun.get(item.runId)??[];items.push(item);itemsByRun.set(item.runId,items);}
 for(const run of rows.runs){
  if(!run.snapshot.fanqie||!run.snapshot.authorization.publish)continue;
  let changed=false;
  for(const item of itemsByRun.get(run.id)??[]){
   const id=prefix+item.id,old=s.repo.maybe('settings',id)?.value;
   if(old){
    if(run.stopRequested&&old.state==='ready'){s.save('settings',{id,value:{...old,state:'stopped'}});changed=true;}
    continue;
   }
   if(run.stopRequested||!item.workId||!item.materials||!ready.has(item.id))continue;
   const view=checkpoint?planMaterialFileView(s,s.repo.maybe('works',item.workId),[],{
    key:'plan-fanqie:'+item.id,
    resume:()=>{void checkpoint(()=>{
     if(s.closing)return;
     const store=new CenterStore(s.repo),owner=store.get('run',run.id),row=store.get('item',item.id);
     if(owner&&!owner.stopRequested&&!['completed','failed','stopped','stopping'].includes(owner.state)&&row?.runId===owner.id)
      syncPlanFanqie(s,{runs:[owner],items:[row],stageAttempts:store.stagesForRunItem(owner.id,row.id)},checkpoint);
    }).catch(()=>undefined);},
   }):s;
   if(!view)continue;
   try {
    const source=resolveFanqieWork(view,{workId:item.workId,variant:item.materials.selectedVersion});
    s.save('settings',{id,value:{id:item.id,runId:run.id,workId:item.workId,variant:source.variant,fingerprint:source.fingerprint,
      batchSize:run.snapshot.count,ordinal:item.ordinal,...run.snapshot.fanqie,prepareContract:run.prepareContract,state:'ready',createdAt:s.now().toISOString()}});
   } catch {
    s.save('settings',{id,value:{id:item.id,runId:run.id,workId:item.workId,state:'blocked',reason:'FANQIE_MATERIALS_CHANGED',createdAt:s.now().toISOString()}});
   }
   changed=true;
  }
  if(changed||!checkpoint)s.planCenterService().refreshPublication(run.id);
 }
}
const batchScope=z.strictObject({runId:z.uuid(),workId:z.uuid().optional()});
const jobScope=z.strictObject({id:z.string().min(1).max(500),state:z.enum(['uploaded','existing','unknown','blocked']).optional(),reason:z.string().max(200).optional(),record:z.record(z.string(),z.unknown()).optional()});
const batchReceipt=z.strictObject({
  workId:z.uuid(),record:z.record(z.string(),z.unknown()),
  authorization:z.enum(['awaiting_signature','already_processed']).optional(),
});
const observedAuthorization=z.strictObject({
  accountId:z.uuid().optional(),accountKey:z.string().regex(/^[a-f0-9]{64}$/),
  records:z.array(z.strictObject({
    id:z.string().regex(/^[1-9]\d{4,24}$/),title:z.string().min(1),
    stage:z.enum(['contract_pending','reviewing','published','rejected','withdrawn']),
    officialStatus:z.string().min(1),createdAtText:z.string(),publishedAtText:z.string(),
    contract:z.strictObject({state:z.literal('awaiting_signature'),id:z.string().regex(/^[1-9]\d{4,24}$/u)}).optional(),
  }).refine(row=>row.stage==='contract_pending'?!!row.contract:!row.contract)),
});
function batchJobs(s:Studio,runId:string){
  const run=new CenterStore(s.repo).get('run',runId);
  const jobs=planFanqieJobs(s,runId).filter(job=>job.batchSize).sort((a,b)=>a.ordinal-b.ordinal);
  const owner=jobs[0]?.publicationRunId;
  const prepareContract=run?.prepareContract??jobs[0]?.prepareContract;
  const scope=owner?{accountKey:jobs[0].accountKey,configurationHash:jobs[0].configurationHash,accountId:jobs[0].accountId,materialsConsent:true}:run?.snapshot.fanqie;
  if(!scope||(!owner&&(!run?.snapshot.authorization.publish||jobs.length!==run.snapshot.count))||
     jobs.some(job=>job.batchSize!==jobs.length||job.accountKey!==scope.accountKey||job.publicationRunId!==owner||
       job.configurationHash!==scope.configurationHash||job.accountId!==scope.accountId||
       job.previousBatchId!==jobs[0].previousBatchId||job.continueAfterContract!==jobs[0].continueAfterContract||
       (job.prepareContract??true)!==(prepareContract??true))||
     new Set(jobs.map(job=>job.workId)).size!==jobs.length)
    throw Error('FANQIE_BATCH_SCOPE_CHANGED');
  const previous=jobs[0]?.previousBatchId;
  return {run,jobs,scope,prepareContract,previousSettled:!previous||previousBatchSettled(planFanqieJobs(s,previous),jobs[0]),
    stopped:owner?!publicationOwnerActive(s.repo,owner):run!.stopRequested};
}
function saveBatchJob(s:Studio,job:Record<string,unknown>,patch:Record<string,unknown>){
  const updatedAt=s.now().toISOString();
  const saved={...job,...patch,updatedAt};
  const uploadedAt=job.uploadedAt??((patch.record??job.record)&&(patch.state??job.state)!=='existing'
    ? job.record ? job.updatedAt??updatedAt : updatedAt
    : undefined);
  const value={...saved,uploadedAt};
  s.save('settings',{id:prefix+job.id,value});return value;
}
const fileActions=new Set<string>(['claim','current','claimBatch','currentBatch']);
type FanqieFileAction='claim'|'current'|'claimBatch'|'currentBatch';
export function isPlanFanqieFileAction(action:string):action is FanqieFileAction{return fileActions.has(action);}

function workSelection(job:Record<string,any>):FanqieWorkSelection{
 return {workId:job.workId,variant:job.variant,...(job.useVersionMetadata?{useVersionMetadata:true as const}:{})};
}
function assertFanqiePolicy(s:Studio,runId?:string){
 const run=runId&&new CenterStore(s.repo).get('run',runId);
 const denied=run?s.planCenterService().policyFailure(run.snapshot,run.source):
  membershipPolicyFailure(s.membershipPolicy?.(),'publish',['fanqie']);
 if(denied)throw new MembershipPolicyError(denied);
}
function batchFileScope(s:Studio,value:z.output<typeof batchScope>,claim:boolean){
 const scope=batchJobs(s,value.runId);
 if(claim)assertFanqiePolicy(s,scope.run?.id??scope.jobs[0]?.publicationRunId);
 if(scope.stopped)throw Error('STOP_REQUESTED');
 const expected=claim?'ready':'dispatching';
 if(!scope.previousSettled||!scope.jobs.every(job=>job.state===expected))throw Error('FANQIE_PLAN_NOT_READY');
 const selected=value.workId?scope.jobs.filter(job=>job.workId===value.workId):scope.jobs;
 if(!selected.length||claim&&value.workId)throw Error('FANQIE_BATCH_SCOPE_CHANGED');
 return {...scope,selected,legacyMaterials:!!(scope.run&&(scope.run.snapshot.distinctLyrics||scope.run.snapshot.songType==='instrumental'))};
}
function finishBatchFiles(s:Studio,view:Studio,state:ReturnType<typeof batchFileScope>,runId:string,claim:boolean){
 const {run,jobs,selected,scope,prepareContract,legacyMaterials}=state;
 const store=new CenterStore(s.repo);
 for(const job of selected){
  if(legacyMaterials&&run){
   const item=store.get('item',job.id);
   if(!item||!syncPlanMaterials(view,run,item).ready)throw Error('FANQIE_MATERIALS_CHANGED');
  }
  if(resolveFanqieWork(view,workSelection(job)).fingerprint!==job.fingerprint)throw Error('FANQIE_WORK_CHANGED');
 }
 if(claim){
  assertFanqiePolicy(s,run?.id??jobs[0]?.publicationRunId);
  for(const job of jobs)saveBatchJob(s,job,{state:'dispatching'});
 }
 return {runId,...scope,...(prepareContract===undefined?{}:{prepareContract}),items:jobs.map(job=>({...workSelection(job),fingerprint:job.fingerprint}))};
}
function singleFileScope(s:Studio,id:string,claim:boolean){
 const row=s.repo.get('settings',prefix+id),job=row.value;
 if(job.state!==(claim?'ready':'dispatching'))throw Error('FANQIE_PLAN_NOT_READY');
 const run=new CenterStore(s.repo).get('run',job.runId);
 if(!run||run.stopRequested||!run.snapshot.authorization.publish||!run.snapshot.fanqie)throw Error('STOP_REQUESTED');
 if(claim)assertFanqiePolicy(s,run.id);
 return {row,job,run,selection:{workId:job.workId,variant:job.variant} as FanqieWorkSelection};
}
function finishSingleFile(s:Studio,view:Studio,{row,job,run,selection}:ReturnType<typeof singleFileScope>,claim:boolean){
 if(resolveFanqieWork(view,selection).fingerprint!==job.fingerprint)throw Error('FANQIE_WORK_CHANGED');
 if(!claim)return job;
 assertFanqiePolicy(s,run.id);
 const claimed={...job,state:'dispatching',dispatchedAt:s.now().toISOString()};
 s.save('settings',{...row,value:claimed});
 return claimed;
}

/** The final state transition runs under the writer after the original bytes are verified. */
export function planFanqieFileActionAsync(s:Studio,action:FanqieFileAction,input:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 if(action==='claimBatch'||action==='currentBatch'){
  const value=batchScope.parse(input),claim=action==='claimBatch';
  return withFreshFanqieMaterials(s,checkpoint,()=>{
   const state=batchFileScope(s,value,claim);
   return {value:state,stamp:[state.run?.snapshot,state.jobs,state.scope,state.prepareContract],selections:state.selected.map(workSelection),legacyMaterials:state.legacyMaterials};
  },(state,view)=>s.repo.transaction(()=>finishBatchFiles(s,view,state,value.runId,claim)));
 }
 const {id}=jobScope.parse(input),claim=action==='claim';
 return withFreshFanqieMaterials(s,checkpoint,()=>{
  const state=singleFileScope(s,id,claim);
  return {value:state,stamp:[state.run.snapshot,state.job],selections:[state.selection]};
 },(state,view)=>finishSingleFile(s,view,state,claim));
}

export function retryPlanFanqieBatch(s:Studio,input:unknown){
  const {runId}=batchScope.omit({workId:true}).parse(input);
  return s.repo.transaction(()=>{
    const {run,jobs,stopped}=batchJobs(s,runId);
    const owner=jobs[0]?.publicationRunId;
    assertFanqiePolicy(s,run?.id??owner);
    const graph=owner?readWorkflowPublication(s.repo,owner):undefined;
    if((!run&&!jobs.every(job=>graph?.dispatch?.fanqieIds.includes(job.id)))||stopped||!jobs.every(job=>job.state==='unknown'))
      throw Error('FANQIE_PLAN_NOT_READY');
    for(const job of jobs)saveBatchJob(s,job,{state:'ready',reason:undefined});
    if(run)s.planCenterService().refreshPublication(runId);
    return {runId};
  });
}
function pendingFanqieJobs(s:Studio){
 const seeds=s.repo.planFanqiePollRows().map(row=>row.value);
 const activeRuns=new Set<string>(),previousBatches=new Set<string>();
 for(const job of seeds){
  if(job.state!=='ready')continue;
  activeRuns.add(job.runId);
  if(job.previousBatchId)previousBatches.add(job.previousBatchId);
 }
 const groups=new Map<string,typeof seeds>();
 for(const {value:job} of s.repo.planFanqieRows('runId',[...new Set([...activeRuns,...previousBatches])])){
  const group=groups.get(job.runId)??[];
  group.push(job);
  groups.set(job.runId,group);
 }
 const candidates=new Map(seeds.map(job=>[job.id,job]));
 for(const id of activeRuns)
  for(const job of groups.get(id)??[])candidates.set(job.id,job);
 return {jobs:[...candidates.values()],groups};
}
export function planFanqieAction(s:Studio,action:string,input:unknown,schedulerOwnsSync=false){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 if(action==='listWorkflowAccounts')return workflowFanqieAccountAction(s,'list',input);
 if(action==='recordWorkflowAccount')return workflowFanqieAccountAction(s,'record',input);
 if(action==='list'){
  const {pendingOnly}=z.strictObject({pendingOnly:z.literal(true).optional()}).parse(input);
  if(!schedulerOwnsSync)syncPlanFanqie(s);
  const {jobs,groups}=pendingOnly?pendingFanqieJobs(s):{jobs:planFanqieJobs(s),groups:new Map<string,ReturnType<typeof planFanqieJobs>>()};
  const store=new CenterStore(s.repo),owners=new Map<string,boolean>();
  if(!pendingOnly){
   for(const job of jobs){
    const group=groups.get(job.runId)??[];
    group.push(job);
    groups.set(job.runId,group);
   }
  }
  return jobs.filter(job=>{
   if(job.state!=='ready')return true;
   const id=job.publicationRunId??job.runId;
   if(!owners.has(id)){
    const run=job.publicationRunId?undefined:store.get('run',id);
    owners.set(id,job.publicationRunId?publicationOwnerActive(s.repo,id):
     !schedulerOwnsSync||!!run&&!run.stopRequested&&!['stopped','stopping','failed'].includes(run.state));
   }
   return owners.get(id)&&previousBatchSettled(groups.get(job.previousBatchId)??[],job);
  });
 }
 if(action==='observeAuthorization'){
  const observed=observedAuthorization.parse(input);
  const byId=new Map(observed.records.map(record=>[record.id,record]));
  if(byId.size!==observed.records.length)throw Error('FANQIE_CATALOG_DUPLICATE_ID');
  return s.repo.transaction(()=>{
   let updated=0;
   for(const {value:job} of s.repo.planFanqiePollRows()){
    if(job.state!=='uploaded'||(job.authorization!=='awaiting_signature'&&!(job.publicationRunId&&job.record?.stage==='contract_pending'))||
       job.accountId!==observed.accountId||job.accountKey!==observed.accountKey)continue;
    const record=byId.get(job.record?.id);
    if(record&&record.title===job.record?.title){
     const authorization=record.stage==='contract_pending'?'awaiting_signature':'already_processed';
     if(job.authorization===authorization&&JSON.stringify(job.record)===JSON.stringify(record))continue;
     saveBatchJob(s,job,{authorization,record});updated++;
    }
   }
   return {updated};
  });
 }
 if(action==='claimBatch'||action==='currentBatch'){
  const value=batchScope.parse(input),claim=action==='claimBatch';
  return s.repo.transaction(()=>finishBatchFiles(s,s,batchFileScope(s,value,claim),value.runId,claim));
 }
 if(action==='recordBatch'){
  const value=batchScope.omit({workId:true}).extend({receipts:z.array(batchReceipt).max(20),reason:z.string().max(200).optional()}).parse(input);
  return s.repo.transaction(()=>{
   const {run,jobs,prepareContract}=batchJobs(s,value.runId);
   if(!jobs.every(job=>job.state==='dispatching'))throw Error('FANQIE_PLAN_SCOPE');
   const workIds=value.receipts.map(receipt=>receipt.workId),ids=value.receipts.map(receipt=>receipt.record.id);
   if(workIds.some(id=>!jobs.some(job=>job.workId===id))||new Set(workIds).size!==workIds.length||
      ids.some(id=>typeof id!=='string'||!/^[1-9]\d{4,24}$/.test(id))||new Set(ids).size!==ids.length||
      !value.reason&&(workIds.length!==jobs.length||value.receipts.some(receipt=>prepareContract===false
        ? !['contract_pending','reviewing','published','rejected','withdrawn'].includes(String(receipt.record.stage))
        : !receipt.authorization)))
     throw Error('FANQIE_SAVED_WORK_READBACK_REQUIRED');
   for(const job of jobs){
    const receipt=value.receipts.find(receipt=>receipt.workId===job.workId);
    saveBatchJob(s,job,{state:value.reason?'unknown':'uploaded',reason:value.reason,record:receipt?.record??job.record,
      authorization:receipt?.authorization});
   }
   if(run)s.planCenterService().refreshPublication(value.runId);
   return {runId:value.runId};
  });
 }
 const value=jobScope.parse(input);
 if(action==='claim'||action==='current'){
  const claim=action==='claim';
  return finishSingleFile(s,s,singleFileScope(s,value.id,claim),claim);
 }
 const job=s.repo.get('settings',prefix+value.id).value;
 if(action==='record'){
  if(job.state!=='dispatching'||!value.state)throw Error('FANQIE_PLAN_SCOPE');
  if(['uploaded','existing'].includes(value.state)&&!value.record?.id)throw Error('FANQIE_SAVED_WORK_READBACK_REQUIRED');
  const saved=saveBatchJob(s,job,{state:value.state,reason:value.reason,record:value.record});
  s.planCenterService().refreshPublication(job.runId);return saved;
 }
 throw Error('METHOD_NOT_ALLOWED');
}
export function recoverPlanFanqie(s:Studio){
 for(const job of planFanqieJobs(s).filter(j=>j.state==='dispatching'))s.save('settings',{id:prefix+job.id,value:{...job,state:'unknown',reason:'RESTART_RECONCILE_REQUIRED'}});
}
