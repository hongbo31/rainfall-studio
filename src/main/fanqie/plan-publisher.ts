import {pendingFanqieContractId,type FanqieCatalogQuery,type FanqieCatalogReport} from '../../shared/fanqie-catalog';
import {defaultFanqieAccountId} from '../../shared/platform-accounts';

type Upload={status:()=>{busy:boolean};isBusy?:()=>boolean;publishScheduled:(input:unknown,check?:()=>Promise<void>)=>Promise<any>;
 publishScheduledBatch?:(input:unknown,check:(workId?:string)=>Promise<void>)=>Promise<any>};
type PendingFanqieReceipt={accountId?:string;accountKey:string;continueAfterContract?:true;record:{id:string;title:string}};
type Options={rpc:(method:string,input?:unknown)=>Promise<any>;available:()=>boolean;generation:()=>number;upload:Upload;
 forAccount?:(accountId:string)=>Promise<Upload>;
 assertAccount?:(accountId:string)=>Promise<void>;
 resolveWorkflowAccount?:(accountId:string)=>Promise<{accountKey:string;configurationHash:string}>;
 readAuthorization?:(accountId?:string,queries?:readonly FanqieCatalogQuery[])=>Promise<FanqieCatalogReport|undefined>};
/** Each occurrence reaches the shared batch uploader after all its materials are ready. */
export function createPlanFanqiePublisher(o:Options){
 let scanning=false;
 const activeAccounts=new Set<string>();
 const authorizationChecks=new Map<string|undefined,number>();
 const workflowAccountChecks=new Map<string,number>();
 const rpc=async(action:string,input:unknown={})=>{const r=await o.rpc('internal.planFanqie.'+action,input);if(!r.ok)throw Error(r.error?.code??'FANQIE_PLAN_RPC');return r.value;};
 const accountUpload=async(accountId=defaultFanqieAccountId)=>{
  await o.assertAccount?.(accountId);
  return accountId===defaultFanqieAccountId?o.upload:o.forAccount?.(accountId);
 };
 const runAccount=async(accountId:string,jobs:any[],workflowRequests:{runId:string;accountId:string}[],generation:number)=>{
  const current=()=>o.available()&&generation===o.generation();
  try{
   for(const request of workflowRequests){
    if(!current())return;
    if(Date.now()<(workflowAccountChecks.get(request.runId)??0))continue;
    try{
     const binding=await o.resolveWorkflowAccount?.(request.accountId);
     if(!binding)continue;
     if(!current())return;
     await rpc('recordWorkflowAccount',{...request,...binding});
    }catch(error){
     if(!current())return;
     const reason=error instanceof Error&&/^[A-Z0-9_]{1,120}$/u.test(error.message)
      ?error.message:'FANQIE_ACCOUNT_ID_UNVERIFIED';
     if(reason==='FANQIE_BROWSER_BUSY')continue;
     workflowAccountChecks.set(request.runId,Date.now()+15_000);
     await rpc('recordWorkflowAccount',{...request,reason}).catch(()=>undefined);
    }
   }
   if(!jobs.length)return;
   const upload=await accountUpload(accountId);
   if(!upload)return;
   const groups=new Map<string,any[]>();
   for(const job of jobs.filter((entry:any)=>entry.batchSize)){
    const group=groups.get(job.runId)??[];group.push(job);groups.set(job.runId,group);
   }
   for(const [runId,group] of groups){
    if(!current())return;
    if(group.length!==group[0].batchSize||!group.every(job=>job.state==='ready'))continue;
    if(!upload.publishScheduledBatch||(upload.isBusy?.()??upload.status().busy))continue;
    const claimed=await rpc('claimBatch',{runId});
    try{
     const batch=await upload.publishScheduledBatch({
      runId,accountKey:claimed.accountKey,configurationHash:claimed.configurationHash,items:claimed.items,
      ...(claimed.prepareContract===undefined?{}:{prepareContract:claimed.prepareContract}),
     },async workId=>{
      if(!current())throw Error('WORKSPACE_CHANGED');
      await o.assertAccount?.(accountId);
      await rpc('currentBatch',{runId,workId});
     });
     if(!current())return;
     const receipts=batch.batch.items.flatMap((item:any)=>{
      const record=item.result?.result?.officialRecord;
      return record?[{workId:item.workId,record,authorization:batch.batch.authorization?.find((entry:any)=>entry.id===record.id)?.phase}]:[];
     });
     await rpc('recordBatch',{runId,receipts,reason:batch.batch.state==='complete'?undefined:
      batch.batch.authorizationError??batch.batch.items.find((item:any)=>item.error)?.error??'FANQIE_PLAN_UPLOAD_UNKNOWN'});
    }catch(error){
     if(!current())return;
     const reason=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'FANQIE_PLAN_UPLOAD_UNKNOWN';
     await rpc('recordBatch',{runId,receipts:[],reason});
    }
   }
   for(const next of jobs.filter((job:any)=>job.state==='ready'&&!job.batchSize)){
    if(jobs.some((job:any)=>job.runId===next.runId&&['unknown','blocked','dispatching'].includes(job.state)))continue;
    if(!current())return;
    if(upload.isBusy?.()??upload.status().busy)continue;
    const job=await rpc('claim',{id:next.id});
    try{
     if(job.accountId!==next.accountId)throw Error('FANQIE_BATCH_SCOPE_CHANGED');
     const state=await upload.publishScheduled({workId:job.workId,variant:job.variant,accountKey:job.accountKey,configurationHash:job.configurationHash,fingerprint:job.fingerprint,
      ...(job.prepareContract===undefined?{}:{prepareContract:job.prepareContract})},async()=>{
      await o.assertAccount?.(next.accountId??defaultFanqieAccountId);
      await rpc('current',{id:job.id});
     });
     if(!current())return;
     const result=state.result,record=result?.uploaded?result.officialRecord:result?.matches?.length===1?result.matches[0]:null;
     if(!record?.id)throw Error('FANQIE_SAVED_WORK_READBACK_REQUIRED');
     await rpc('record',{id:job.id,state:result.uploaded?'uploaded':'existing',record});
    }catch(error){
     if(!current())return;
     const reason=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'FANQIE_PLAN_UPLOAD_UNKNOWN';
     await rpc('record',{id:job.id,state:'unknown',reason});
     break;
    }
   }
   if(!o.readAuthorization||!current())return;
   const awaiting:PendingFanqieReceipt[]=jobs.filter((job:any)=>job.state==='uploaded'&&job.record?.id&&
    (job.authorization==='awaiting_signature'||job.publicationRunId&&job.record.stage==='contract_pending'));
   if(!awaiting.length||Date.now()<(authorizationChecks.get(accountId)??0))return;
   authorizationChecks.set(accountId,Date.now()+60_000);
   const queries=awaiting.some(job=>job.continueAfterContract===true)
    ?awaiting.map(job=>({id:job.record.id,title:job.record.title})):undefined;
   const report=await o.readAuthorization(accountId,queries).catch(()=>undefined);
   if(!current()||!report?.complete||report.source!=='browser')return;
   const ids=new Set(awaiting.filter(job=>job.accountKey===report.accountKey).map(job=>job.record.id));
   const records=report.rows.flatMap(row=>{
    if(!ids.has(row.id)||row.stage==='unknown')return [];
    const {contract:_contract,...record}=row;
    if(record.stage!=='contract_pending')return [record];
    const id=pendingFanqieContractId(row);
    return id?[{...record,contract:{state:'awaiting_signature' as const,id}}]:[];
   });
   if(records.length)await rpc('observeAuthorization',{accountId,accountKey:report.accountKey,records});
  }catch{/* The next pump retries reads and still-ready jobs for this account. */}
  finally{activeAccounts.delete(accountId);}
 };
 return {async pump(){
  if(scanning||!o.available())return;
  scanning=true;
  const generation=o.generation();
  try{
   const current=()=>o.available()&&generation===o.generation();
   const [waiting,jobs]:[ {runId:string;accountId:string}[],any[] ]=await Promise.all([
    o.resolveWorkflowAccount?rpc('listWorkflowAccounts').catch(()=>[]):Promise.resolve([]),
    rpc('list',{pendingOnly:true}),
   ]);
   if(!current())return;
   const activeRuns=new Set(waiting.map(job=>job.runId));
   for(const id of workflowAccountChecks.keys())if(!activeRuns.has(id))workflowAccountChecks.delete(id);
   const byAccount=new Map<string,any[]>(),workflowByAccount=new Map<string,{runId:string;accountId:string}[]>();
   for(const job of jobs){const accountId=job.accountId??defaultFanqieAccountId;const list=byAccount.get(accountId)??[];list.push(job);byAccount.set(accountId,list);}
   for(const request of waiting){const list=workflowByAccount.get(request.accountId)??[];list.push(request);workflowByAccount.set(request.accountId,list);}
   for(const accountId of new Set([...byAccount.keys(),...workflowByAccount.keys()])){
    if(activeAccounts.has(accountId))continue;
    activeAccounts.add(accountId);
    void runAccount(accountId,byAccount.get(accountId)??[],workflowByAccount.get(accountId)??[],generation);
   }
  }finally{scanning=false;}
 }};
}
