import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Studio} from './studio';
import type {Row} from './database';
import {InboxChannelSchema} from '../shared/inbox';
import {PlanDotRequestSchema,PlanDotAssociationSchema,planDotRequestPrefix,planDotAssociationPrefix,type PlanDotRequest,type PlanDotAssociation} from '../shared/plan-dot';
import {inboxHash} from './inbox/service';
import {assertInboxPath} from './inbox/receiver';
import {projectPlanDotBridgeRequests,projectPlanDotBridgeRequestsAsync,planDotBridgeStatus} from './inbox/plan-dot-bridge';
import {directoryAsync,publishBytesAsync} from './inbox/dot-delivery-files';

type DotStudio=Pick<Studio,'repo'|'now'|'root'|'mode'|'planCenterService'>;
type Blocker={itemId?:string;candidateId?:string;reason:string};
const now=(s:DotStudio)=>s.now().toISOString();
function requests(s:DotStudio,runId?:string):PlanDotRequest[]{
 return s.repo.settingsByPrefix(planDotRequestPrefix,runId ? {path:'$.request.runId',values:[runId]} : undefined)
  .map(row=>PlanDotRequestSchema.parse(row.request));
}
function requestsForRuns(s:DotStudio,runIds:readonly string[]):PlanDotRequest[]{
 return runIds.length?s.repo.settingsByPrefix(planDotRequestPrefix,{path:'$.request.runId',values:runIds})
  .map(row=>PlanDotRequestSchema.parse(row.request)):[];
}
function requestsForExternalItems(s:DotStudio,externalItemIds:readonly string[]):PlanDotRequest[]{
 return s.repo.planDotRequestsByExternalItems(externalItemIds).map(row=>PlanDotRequestSchema.parse(row.request));
}
function associations(s:DotStudio,runId?:string):PlanDotAssociation[]{
 return s.repo.settingsByPrefix(planDotAssociationPrefix,runId ? {path:'$.association.runId',values:[runId]} : undefined)
  .map(row=>PlanDotAssociationSchema.parse(row.association));
}
function saveAssociation(s:DotStudio,a:PlanDotAssociation){s.repo.save('settings',{id:planDotAssociationPrefix+a.requestId,association:PlanDotAssociationSchema.parse(a)});}
function sameIdentity(c:Row,r:PlanDotRequest){return c.source?.verification==='local_channel'&&c.source.channelId===r.channelId&&c.externalItemId===r.expectedExternalItemId&&c.artistId===r.artistId&&(c.artistRef??c.source.artistRef)===r.artistRef&&(!c.source.workspaceId||c.source.workspaceId===r.workspaceId)&&(!c.source.workspaceRef||c.source.workspaceRef===r.workspaceRef);}
function matches(c:Row,r:PlanDotRequest){return sameIdentity(c,r)&&c.externalRevision===r.revision;}
const requestIdentity=(channelId:string,externalItemId:string,artistId:string,artistRef:string)=>JSON.stringify([channelId,externalItemId,artistId,artistRef]);
const candidateIdentity=(candidate:Row)=>requestIdentity(candidate.source?.channelId,candidate.externalItemId,candidate.artistId,candidate.artistRef??candidate.source?.artistRef);
function collect(s:DotStudio,blockers:Blocker[]){
 const service=s.planCenterService(),allRequests=requests(s),allAssociations=associations(s);
 const associationByRequest=new Map(allAssociations.map(a=>[a.requestId,a]));
 const associatedCandidates=new Map<string,Set<string>>();
 for(const a of allAssociations){const owners=associatedCandidates.get(a.candidateId)??new Set<string>();owners.add(a.requestId);associatedCandidates.set(a.candidateId,owners);}
 const ownersByIdentity=new Map<string,PlanDotRequest[]>();
 for(const r of allRequests){const key=requestIdentity(r.channelId,r.expectedExternalItemId,r.artistId,r.artistRef),owners=ownersByIdentity.get(key)??[];owners.push(r);ownersByIdentity.set(key,owners);}
 const unresolved=allRequests.filter(r=>{const associated=associationByRequest.get(r.requestId);return !associated||associated.status==='received';});
 // Settled associations only need another candidate read while awaiting their first cover.
 // Fetch those candidates together so a long history of missing IDs does not issue one
 // failed SQLite lookup per request on every cold reconciliation.
 const coverCandidateIds=[...new Set(allRequests.flatMap(r=>{
  const associated=associationByRequest.get(r.requestId);
  return associated&&associated.status!=='received'&&!associated.coverAssetId?[associated.candidateId]:[];
 }))];
 const coverCandidatesById=new Map(s.repo.byIds('textCandidates',coverCandidateIds).map(c=>[c.id,c]));
 const externalIdsByChannel=new Map<string,Set<string>>();
 for(const r of unresolved){const ids=externalIdsByChannel.get(r.channelId)??new Set<string>();ids.add(r.expectedExternalItemId);externalIdsByChannel.set(r.channelId,ids);}
 const candidatesByIdentity=new Map<string,Row[]>();
 for(const [channelId,externalIds] of externalIdsByChannel){
  for(const candidate of s.repo.textCandidatesByDotItems(channelId,[...externalIds])){
   const key=candidateIdentity(candidate),rows=candidatesByIdentity.get(key)??[];rows.push(candidate);candidatesByIdentity.set(key,rows);
  }
 }
 const runIds=[...new Set(unresolved.map(r=>r.runId))],itemIds=[...new Set(unresolved.map(r=>r.itemId))];
 const runsById=new Map(s.repo.settingsByPrefix('plan-center:run:',{path:'$.value.id',values:runIds}).map(row=>[row.value.id,row.value]));
 const itemsById=new Map(s.repo.settingsByPrefix('plan-center:item:',{path:'$.value.id',values:itemIds}).map(row=>[row.value.id,row.value]));
 for(const r of allRequests){
  const associated=associationByRequest.get(r.requestId);
  if(associated&&associated.status!=='received'){
   // A text-only import may have been acknowledged before its separately verified cover arrived.
   // Preserve the original ownership/status and append only that candidate's first exact cover.
   const c=coverCandidatesById.get(associated.candidateId);
   if(c?.cover&&!associated.coverAssetId&&matches(c,r))saveAssociation(s,{...associated,coverAssetId:c.cover.assetId,coverSha256:c.cover.sha256});
   continue;
  }
  const run=runsById.get(r.runId),item=itemsById.get(r.itemId);
  if(!run||!item){blockers.push({itemId:r.itemId,reason:'DOT_REQUEST_OWNER_MISSING'});continue;}
  const identity=requestIdentity(r.channelId,r.expectedExternalItemId,r.artistId,r.artistRef);
  const candidates=(candidatesByIdentity.get(identity)??[]).filter(c=>matches(c,r));
  const valid=candidates.filter(c=>{
   const echo=c.source.requestEcho;
   if(echo)return inboxHash(echo)===inboxHash(r);
   // All historical requests count, including consumed, stopped and expired ones.
   // Reusing a custom ID therefore never makes an old candidate the next run's material.
   // A v1 producer did not echo a request. Revisions alone cannot establish which
   // run requested a reused custom ID, even though v2 allocation now increments them.
   const owners=(ownersByIdentity.get(candidateIdentity(c))??[]).filter(other=>sameIdentity(c,other));
   if(owners.length!==1){blockers.push({itemId:r.itemId,candidateId:c.id,reason:'DOT_LEGACY_AMBIGUOUS'});return false;}
   return true;
  }).filter(c=>![...(associatedCandidates.get(c.id)??[])].some(requestId=>requestId!==r.requestId));
  if(valid.length!==1){if(valid.length>1)blockers.push({itemId:r.itemId,reason:'DOT_CANDIDATE_AMBIGUOUS'});continue;}
  const c=valid[0],draft=s.repo.maybe('drafts',c.draftId);
  if(!draft||draft.artistId!==r.artistId){blockers.push({itemId:r.itemId,reason:'DOT_DRAFT_SCOPE_MISMATCH'});continue;}
  const stopped=run.stopRequested||run.state==='stopped',expired=Date.parse(now(s))>=Date.parse(r.expiresAt),late=stopped||expired||['completed','failed'].includes(run.state);
  let status:PlanDotAssociation['status']=stopped?'stopped':expired?'expired':late?'late':'received',reason:string|undefined;
  if(!late){
   try{service.attachDot({itemId:r.itemId,candidateId:c.id});status='attached';}
   catch(e){reason=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'DOT_ATTACH_BLOCKED';blockers.push({itemId:r.itemId,candidateId:c.id,reason});}
  }
  const a:PlanDotAssociation={requestId:r.requestId,requestHash:r.requestHash,planId:r.planId,runId:r.runId,itemId:r.itemId,candidateId:c.id,draftId:c.draftId,externalItemId:c.externalItemId,revision:c.externalRevision,channelId:r.channelId,artistRef:r.artistRef,protocolVersion:c.source.requestEcho?2:1,status,late,receivedAt:associated?.receivedAt??now(s),...(reason?{reason}:{}),...(c.cover?{coverAssetId:c.cover.assetId,coverSha256:c.cover.sha256}:{})};
  saveAssociation(s,a);if(!associated)allAssociations.push(a);
 }
}
/** Local protocol only. This creates no remote dot task and never scores candidates. */
export function syncPlanDot(s:DotStudio){
 const blockers:Blocker[]=[];
 s.repo.transaction(()=>{
  const center=s.planCenterService(),rows=center.schedulerSnapshot(),dotRuns=rows.runs.filter(run=>
   run.snapshot.material.source==='dot'&&!run.stopRequested&&!['completed','failed','stopped'].includes(run.state)&&
   !center.policyFailure(run.snapshot,run.source));
  const dotRunIds=dotRuns.map(run=>run.id),dotRunIdSet=new Set(dotRunIds);
  const dotItems=rows.items.filter(item=>dotRunIdSet.has(item.runId));
  const dotItemsByRun=new Map<string,typeof dotItems>();
  for(const item of dotItems){const items=dotItemsByRun.get(item.runId)??[];items.push(item);dotItemsByRun.set(item.runId,items);}
  const configured=InboxChannelSchema.safeParse(s.repo.maybe('settings','inbox-channel')?.channel);
  const existing=requestsForRuns(s,dotRunIds);
  const expectedExternalItemIds=[...new Set(dotItems.map(item=>item.expectedExternalItemId))];
  const historicalRequests=requestsForExternalItems(s,expectedExternalItemIds);
  const historicalCandidates=configured.success?s.repo.textCandidatesByDotItems(configured.data.id,expectedExternalItemIds):[];
  // Repository.transaction uses BEGIN IMMEDIATE. Read both imported and reserved
  // revisions under that writer lock, including every stopped/expired request.
  // Existing request snapshots are never rewritten on restart or re-export.
  const revisions=new Map<string,number>(),revisionKey=(channelId:string,externalId:string)=>inboxHash([channelId,externalId]);
  const observe=(channelId:string,externalId:string,revision:number)=>{
   if(Number.isInteger(revision)&&revision>0){const key=revisionKey(channelId,externalId);revisions.set(key,Math.max(revisions.get(key)??0,revision));}
  };
  for(const r of historicalRequests)observe(r.channelId,r.expectedExternalItemId,r.revision);
  for(const c of historicalCandidates)if(typeof c.source?.channelId==='string'&&typeof c.externalItemId==='string')observe(c.source.channelId,c.externalItemId,c.externalRevision);
  for(const run of dotRuns){
   for(const item of dotItemsByRun.get(run.id)??[]){
    if(existing.some(r=>r.itemId===item.id))continue;
    const material=run.snapshot.material;
    if(!configured.success||configured.data.id!==material.channel||configured.data.artistRefs[material.identity]!==run.snapshot.artistId){blockers.push({itemId:item.id,reason:'DOT_CHANNEL_IDENTITY_REQUIRED'});continue;}
    const channel=configured.data,createdAt=run.createdAt;
    const revision=(revisions.get(revisionKey(channel.id,item.expectedExternalItemId))??0)+1;
    if(revision>1000000){blockers.push({itemId:item.id,reason:'DOT_REVISION_EXHAUSTED'});continue;}
    const body={requestVersion:2 as const,requestId:randomUUID(),planId:run.planId,planRevision:run.planRevision,runId:run.id,itemId:item.id,ordinal:item.ordinal,profileIdentity:material.identity,channelId:channel.id,workspaceId:channel.workspaceId,workspaceRef:channel.workspaceRef,artistId:run.snapshot.artistId,artistRef:material.identity,expectedExternalItemId:item.expectedExternalItemId,revision,outputs:run.snapshot.outputs,brief:{title:run.snapshot.title,theme:run.snapshot.theme,styleTemplate:run.snapshot.styleTemplate},createdAt,expiresAt:new Date(Date.parse(createdAt)+7*24*60*60*1000).toISOString()};
    const request=PlanDotRequestSchema.parse({...body,requestHash:inboxHash(body)});
    s.repo.save('settings',{id:planDotRequestPrefix+request.requestId,request});existing.push(request);observe(channel.id,item.expectedExternalItemId,revision);
   }
  }
  collect(s,blockers);
  s.repo.save('settings',{id:'plan-dot:status',blockers});
 });
 return planDotStatus(s);
}
/** Safe local snapshots: no credentials, remote paths or live-write claims. */
export function planDotStatus(s:DotStudio,runId?:string){return {protocolVersion:2 as const,transport:'local-files' as const,requests:requests(s,runId),associations:associations(s,runId),blockers:(s.repo.maybe('settings','plan-dot:status')?.blockers??[]) as Blocker[],bridgeProjection:planDotBridgeStatus(s.repo)};}
/** Call after syncPlanDot on the business tick. Only existing active trusted bridge config is used. */
export function exportPlanDotBridge(s:DotStudio){return projectPlanDotBridgeRequests(s.repo,path.join(s.root,s.mode,'inbox-v1'),s.now());}
/** Explicit local export. A file bridge can read this file and return an Inbox v2 package. */
export function exportPlanDotRequests(s:DotStudio){
 const status=syncPlanDot(s),folder=path.join(s.root,s.mode,'inbox-v1','requests');
 assertInboxPath(folder);fs.mkdirSync(folder,{recursive:true});assertInboxPath(folder);
 const file=path.join(folder,'plan-dot-requests.json'),temp=path.join(folder,randomUUID()+'.tmp');assertInboxPath(file);
 const body={protocolVersion:2,transport:'local-files',exportedAt:now(s),requests:status.requests,associations:status.associations};
 const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(body,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temp,file);
 return {protocolVersion:2 as const,transport:'local-files' as const,file,requestCount:status.requests.length,requests:status.requests,bridgeProjection:exportPlanDotBridge(s)};
}

export async function exportPlanDotRequestsAsync(
 s:DotStudio,checkpoint:<T>(step:()=>T)=>Promise<T>,isCurrent:()=>boolean,
){
 const status=await checkpoint(()=>syncPlanDot(s));
 const folder=path.join(s.root,s.mode,'inbox-v1','requests');
 const file=path.join(folder,'plan-dot-requests.json');
 const body={protocolVersion:2,transport:'local-files',exportedAt:now(s),requests:status.requests,associations:status.associations};
 if(!isCurrent())throw Error('WORKSPACE_CHANGED');
 await directoryAsync(folder);
 await publishBytesAsync(folder,path.basename(file),Buffer.from(JSON.stringify(body,null,2)+'\n'),{check:()=>{
  if(!isCurrent())throw Error('WORKSPACE_CHANGED');
 }});
 const bridgeProjection=await projectPlanDotBridgeRequestsAsync(
  s.repo,path.join(s.root,s.mode,'inbox-v1'),s.now(),checkpoint,isCurrent,
 );
 return {protocolVersion:2 as const,transport:'local-files' as const,file,
  requestCount:status.requests.length,requests:status.requests,bridgeProjection};
}
