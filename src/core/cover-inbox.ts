import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import type {Studio} from './studio';
import type {PlanCenterRun} from '../shared/plan-center';
import {digest} from './assets';
import {paidCoverModelId,supportsImageApiModel,supportsManualCover} from '../shared/api-profiles';
import {frozenRouteModelMatches} from '../shared/generation-config';
import {mediaFileIdentity} from '../shared/media-file-identity';
import {CenterStore} from './plan-center/storage';
import type {Repository} from './database';
import type {PlanArchiveCheckpoint} from './download-archive';
import {planWorkMatches} from './migu-creation-work';
import {GenerateCoverSchema,RetryCoverSchema,COVER_API_IMAGE_MAX_BYTES,coverAssetRole,type CoverFallback,type CoverVariant} from '../shared/cover-handoff';
const prefix='cover-inbox:';
const names=['cover.png','cover.jpg','cover.jpeg','cover.webp'];
const generatedFile='generated.jpg';
type ImageAttempt=
 | {state:'dispatching'}
 | {state:'downloaded';model:string;sha256:string;fallback?:CoverFallback}
 | {state:'failed'|'unknown';reason:string};
type InboxEntry={
 requestId:string;workId:string;directory:string;
 state:'waiting'|'received'|'superseded';expectedNames:string[];createdAt:string;
 planItemId?:string;variant?:CoverVariant;manualGeneration?:boolean;coverResolution?:number;reason?:string|null;assetId?:string;
 receiptId?:string;receivedAt?:string;generation?:ImageAttempt;
};
function saveEntry(s:Studio,value:InboxEntry){s.save('settings',{id:prefix+value.requestId,value});}

export function versionBCoverRequired(_snapshot:PlanCenterRun['snapshot']|undefined,_work:{assets?:{audio_B?:string}}|null|undefined){
 // A/B are versions of one work and share its cover. Keep the legacy snapshot
 // field readable, but never schedule a second cover for the same work.
 return false;
}

export function requestImageCover(s:Studio,raw:unknown){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const {confirmedModelId,...input}=GenerateCoverSchema.parse(raw);
 const pending=coverInboxStatus(s,input.workId).find(entry=>entry.variant===input.variant&&entry.manualGeneration&&entry.state==='waiting'&&
  !entry.reason&&(!entry.generation||entry.generation.state==='dispatching'||entry.generation.state==='downloaded'));
 if(pending&&pending.requestId!==input.requestId)throw Error('COVER_GENERATION_PENDING');
 const request=s.coverHandoff().request(input,true,confirmedModelId);
 return watchCoverInbox(s,request.id);
}

export function preparePlanCoverInbox(s:Studio,itemId:string,workId:string,activePlanOnly:boolean,variant?:CoverVariant){
 const key='plan-cover-inbox:'+itemId+(variant?':'+variant:'');
 const planItemId=activePlanOnly?itemId:undefined;
 let binding=s.repo.maybe('settings',key)?.value;
 if(!binding){binding={workId,requestId:randomUUID()};s.save('settings',{id:key,value:binding});}
 if(binding.workId!==workId)throw Error('COVER_SCOPE_MISMATCH');
 const request={workId,brief:'',...(variant?{variant}:{})};
 s.coverHandoff().request({...request,requestId:binding.requestId});
 try{return bindPlanInbox(s,watchCoverInbox(s,binding.requestId,planItemId),itemId,activePlanOnly);}
 catch(error){
  if(!(error instanceof Error)||error.message!=='COVER_CONTEXT_CHANGED')throw error;
  const previous=s.repo.maybe('settings',prefix+binding.requestId)?.value as InboxEntry|undefined;
  if(previous?.generation){
   const store=new CenterStore(s.repo),item=store.get('item',itemId);
   const run=item?.workId===workId?store.get('run',item.runId):undefined;
   if(versionBCoverRequired(run?.snapshot,s.repo.maybe('works',workId))){
    const stale={...previous,reason:'COVER_CONTEXT_CHANGED'};
    if(previous.reason!==stale.reason)saveEntry(s,stale);
    return stale;
   }
  }
  const requestId=randomUUID();
  s.coverHandoff().request({...request,requestId});
  const entry=bindPlanInbox(s,watchCoverInbox(s,requestId,planItemId),itemId,activePlanOnly);
  s.save('settings',{id:key,value:{workId,requestId}});
  return entry;
 }
}
function bindPlanInbox(s:Studio,entry:InboxEntry,itemId:string,activePlanOnly:boolean){
 if(!activePlanOnly||entry.planItemId===itemId)return entry;
 const bound={...entry,planItemId:itemId};
 saveEntry(s,bound);
 return bound;
}
function folder(s:Studio,workId:string,requestId:string){
  z.uuid().parse(workId);z.uuid().parse(requestId);
  let current=s.root;
  for(const part of ['cover-inbox',workId,requestId]){
    current=path.join(current,part);
    if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('COVER_INBOX_LINK_REJECTED');
    fs.mkdirSync(current,{recursive:true});
  }
  return current;
}
export function watchCoverInbox(s:Studio,requestId:string,planItemId?:string):InboxEntry{
  const request=s.coverHandoff().exportRequest(requestId);
  const directory=folder(s,request.workId,request.id);
  const old=s.repo.maybe('settings',prefix+request.id)?.value;
  if(old)return old;
  fs.writeFileSync(path.join(directory,'request.json'),JSON.stringify(request,null,2));
  fs.writeFileSync(path.join(directory,'保存图片说明.txt'),[
    `作品：${request.context.title}`,`作品 ID：${request.workId}`,
    ...(request.variant?['封面版本：B']:[]),
    '将这一首的正方形封面保存到本目录，文件名为 cover.png（也支持 cover.jpg / cover.jpeg / cover.webp）。',
   request.context?.coverResolution
    ? `只放一张方形图片，目标尺寸 ${request.context.coverResolution}×${request.context.coverResolution} 像素。客户端运行时自动接收。`
    : '只放一张图片，建议 2048×2048 以上。客户端运行时自动接收并选为本首封面。',
    '匹配依据是本目录对应的作品 ID 与请求 ID，不按相似歌名猜测。不要把其他作品图片放入这里。',
    '保存过程中请先用其他文件名，写完后再改成 cover.png。源图片保留；更新歌词后需重新创建目录。',
    '生图服务或外部工具也可将最终图片写入这里；request.json 内含本首提示词。',
  ].join('\r\n'));
  const manualGeneration=request.manualGeneration===true;
  for(const row of s.repo.coverInboxRows({workId:request.workId}).filter(r=>r.value?.state==='waiting'&&r.value.variant===request.variant&&r.value.planItemId===planItemId&&!!r.value.manualGeneration===manualGeneration))
    s.save('settings',{...row,value:{...row.value,state:'superseded'}});
  const value:InboxEntry={requestId:request.id,workId:request.workId,directory,state:'waiting',expectedNames:names,createdAt:s.now().toISOString(),
    ...(request.variant?{variant:request.variant}:{}),...(planItemId?{planItemId}:{}),
    ...(manualGeneration?{manualGeneration}:{}),...(request.context?.coverResolution?{coverResolution:request.context.coverResolution}:{})};
  saveEntry(s,value);return value;
}
export function coverInboxStatus(s:Studio,workId?:string):InboxEntry[]{
  return (workId?s.repo.coverInboxRows({workId}):s.repo.settingsByPrefix(prefix)).map(r=>r.value);
}
function waitingCoverEntries(s:Studio):InboxEntry[]{
  return s.repo.coverInboxRows({state:'waiting'}).map(row=>row.value);
}
function activeCover(s:Studio,entry:InboxEntry,work:Record<string,any>){
 if(!entry.planItemId)return;
 const center=s.planCenterService(),store=new CenterStore(s.repo);
 const item=store.get('item',entry.planItemId);
 if(!item||item.workId!==entry.workId)return;
 const run=store.get('run',item.runId);
 if(!run||run.stopRequested)return;
 if(run.snapshot.workflowSnapshot?.miguCreation&&!planWorkMatches(work,{run,item}))return;
 const needsB=versionBCoverRequired(run.snapshot,work);
 if(entry.variant?!needsB:needsB&&!work.assets?.audio_A)return;
 const next=center.next({runId:item.runId,itemId:item.id});
 if(next?.stage!=='cover')return;
 if(next.state==='waiting'&&next.reason==='COVER_REQUIRED')return {run,next};
 if((next.state==='failed'||next.state==='unknown')&&next.attemptId&&store.get('stage',next.attemptId)?.result?.coverRequestId===entry.requestId)
  return {run,next};
}
export function recoverCoverImages(s:Studio){
 for(const row of s.repo.coverInboxDispatchingRows()){
  saveEntry(s,{...row.value,generation:{state:'unknown',reason:'IMAGE_OUTCOME_UNKNOWN'}});
 }
}

const coverScope=z.strictObject({requestId:z.uuid()});
const failureDetails=z.strictObject({reason:z.string().regex(/^[A-Z0-9_]+$/).max(200),unknown:z.boolean()});
const coverBytes=coverScope.extend({
 bytes:z.instanceof(Uint8Array).refine(v=>v.byteLength>0&&v.byteLength<=COVER_API_IMAGE_MAX_BYTES),
 fallback:failureDetails.optional(),
});
const coverFailure=coverScope.extend(failureDetails.shape);
const imageRejections=new Set(['IMAGE_HTTP_400','IMAGE_HTTP_401','IMAGE_HTTP_402','IMAGE_HTTP_403','IMAGE_HTTP_404','IMAGE_HTTP_422','IMAGE_HTTP_429']);
export function planCoverImage(s:Studio,action:string,raw:unknown){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const service=s.planCenterService(),store=new CenterStore(s.repo);
 const retry=action==='retryImage'||action==='retryZhipu';
 const context=(entry:InboxEntry)=>{
  const work=s.repo.maybe('works',entry.workId);
  if(entry.state!=='waiting'||!work||(entry.variant&&!work.assets?.audio_B))return;
  const request=s.coverHandoff().get(entry.requestId);
  const route=request.generationRoute;
  const model=route?.modelId;
  if(request.workId!==entry.workId||request.variant!==entry.variant||!supportsImageApiModel(request.provider,model)||
    route?.capability!=='image_api'||request.provider!==route.providerId||!route.profileId||!route.profileRevision)return;
  const active=entry.manualGeneration?undefined:activeCover(s,entry,work);
  if(entry.manualGeneration){
   if(!request.manualGeneration||!supportsManualCover(request.provider)||store.itemForWork(entry.workId))return;
  }else{
   if(!active||work.assets?.[coverAssetRole(entry.variant)]||(!retry&&active.next.state!=='waiting'))return;
   const frozen=active.run.snapshot.routeSnapshot?.image;
   if(frozen?.profileId!==route.profileId||frozen?.profileRevision!==route.profileRevision||
      frozen?.providerId!==route.providerId||frozen?.modelId!==route.modelId){
    if(action==='list')saveEntry(s,{...entry,generation:{state:'failed',reason:'COVER_GENERATION_CONFIG_CHANGED'}});
    return;
   }
  }
  const profile=s.repo.maybe('settings','api-profile:'+route.profileId);
  if(!profile||profile.providerId!==route.providerId||profile.revision!==route.profileRevision||
    !frozenRouteModelMatches(route,profile.providerId,profile.modelId)){
   if(action==='list'&&!entry.manualGeneration)saveEntry(s,{...entry,generation:{state:'failed',reason:'COVER_GENERATION_CONFIG_CHANGED'}});
   return;
  }
  return {active,task:{requestId:entry.requestId,profileId:route.profileId,expectedRevision:route.profileRevision,model,
   ...(active?.next.attemptId?{attemptId:active.next.attemptId}:{}),
   ...(route.modelOverride?{modelId:model}:{}),...(entry.manualGeneration?{manualGeneration:true}:{})}};
 };
 if(action==='list'){
  z.strictObject({}).parse(raw);
  return waitingCoverEntries(s).flatMap(entry=>{
   if(entry.state!=='waiting'||entry.generation||(!entry.manualGeneration&&!entry.planItemId))return [];
   const task=context(entry)?.task;
   if(!task&&entry.manualGeneration)saveEntry(s,{...entry,generation:{state:'failed',reason:'COVER_GENERATION_CONFIG_CHANGED'}});
   return task?[task]:[];
  });
 }
 const {requestId}=coverScope.passthrough().parse(raw);
 const entry=s.repo.maybe('settings',prefix+requestId)?.value as InboxEntry|undefined;
 if(!entry)throw Error('COVER_SCOPE_MISMATCH');
 if(action==='failure'){
  const input=coverFailure.parse(raw);
  if(entry.state==='waiting'&&(!entry.generation||entry.generation.state==='dispatching')){
   // Core may have committed the dispatch even if Main never received its acknowledgement.
   const unknown=input.unknown||(entry.generation?.state==='dispatching'&&!imageRejections.has(input.reason));
   saveEntry(s,{...entry,generation:{state:unknown?'unknown':'failed',reason:input.reason}});
  }
  return;
 }
 const scope=context(entry);
 if(!scope)throw Error('COVER_SCOPE_MISMATCH');
 const {task,active}=scope;
 const request=s.coverHandoff().exportRequest(entry.requestId);
 if(retry){
  const {workId,confirmedModelId}=RetryCoverSchema.parse(raw);
  if(entry.workId!==workId||!entry.planItemId||!supportsManualCover(request.provider)||
    (action==='retryZhipu'&&request.provider!=='zhipu_image'))throw Error('COVER_SCOPE_MISMATCH');
  if(paidCoverModelId(task.model)!==confirmedModelId)throw Error('IMAGE_MODEL_CONFIRMATION_REQUIRED');
  if(entry.generation?.state==='unknown')throw Error('COVER_IMAGE_OUTCOME_UNCONFIRMED');
  if(entry.generation?.state!=='failed')throw Error('COVER_GENERATION_PENDING');
  const directory=folder(s,entry.workId,entry.requestId);
  if([...names,generatedFile].some(name=>fs.existsSync(path.join(directory,name))))throw Error('COVER_IMPORT_PENDING');
  return s.repo.transaction(()=>{
   if(active?.next.state==='failed'&&active.next.attemptId)service.resumeCoverInbox({attemptId:active.next.attemptId,requestId});
   const queued={...entry,generation:undefined,reason:null};
   saveEntry(s,queued);
   return queued;
  });
 }
 const directory=folder(s,entry.workId,entry.requestId);
 if(!entry.manualGeneration&&names.some(name=>fs.existsSync(path.join(directory,name))))throw Error('COVER_IMPORT_PENDING');
 if(action==='receive'){
  const input=coverBytes.parse(raw);
  const fallback=input.fallback;
  const dispatching=entry.generation?.state==='dispatching';
  if(fallback?(entry.manualGeneration||!active||(entry.generation!==undefined&&!dispatching)):!dispatching)
   throw Error('COVER_SCOPE_MISMATCH');
  const file=path.join(directory,generatedFile);
  fs.writeFileSync(file,input.bytes,{flag:'wx'});
  saveEntry(s,{...entry,generation:{state:'downloaded',model:task.model,sha256:digest(file),
   ...(fallback?{fallback:{...fallback,unknown:fallback.unknown||(dispatching&&!imageRejections.has(fallback.reason))}}:{})}});
  return;
 }
 coverScope.parse(raw);
 if(action==='prepare'&&!entry.generation)return{...task,prompt:request.prompt,coverResolution:request.context?.coverResolution};
 if(action==='dispatch'&&!entry.generation){
  saveEntry(s,{...entry,generation:{state:'dispatching'}});
  return;
 }
 throw Error('COVER_SCOPE_MISMATCH');
}

const discoveryWidth = 8;
const inboxPageSize = 128;
const coverMaxBytes = 50n * 1024n ** 2n;
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

function directoryStamp(info: fs.BigIntStats | undefined) {
  if (!info) throw Error('SOURCE_CHANGED');
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('COVER_INBOX_LINK_REJECTED');
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

async function optionalStat(file: string) {
  try { return await fs.promises.lstat(file, { bigint: true }); }
  catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined;
    throw error;
  }
}

async function discoverCover(root: string, entry: InboxEntry, assertCurrent: () => void) {
  z.uuid().parse(entry.workId);
  z.uuid().parse(entry.requestId);
  const inbox = path.join(root, 'cover-inbox');
  const work = path.join(inbox, entry.workId);
  const request = path.join(work, entry.requestId);
  const directories: { path: string; stamp: string }[] = [];
  for (const directory of [root, inbox, work, request]) {
    assertCurrent();
    let info = await optionalStat(directory);
    if (!info && directory !== root) {
      // Recreate a missing request path as before, without creating or following linked parents.
      for (const parent of directories) {
        if (directoryStamp(await optionalStat(parent.path)) !== parent.stamp) throw Error('SOURCE_CHANGED');
      }
      assertCurrent();
      await fs.promises.mkdir(directory).catch(error => { if (codeOf(error) !== 'EEXIST') throw error; });
      info = await optionalStat(directory);
    }
    directories.push({ path: directory, stamp: directoryStamp(info) });
  }

  const manualFiles = entry.manualGeneration ? [] : (await Promise.all(names.map(async name => {
    const file = path.join(request, name);
    const info = await optionalStat(file);
    return info && { file, info };
  }))).filter(item => item !== undefined);
  if (manualFiles.length > 1) throw Error('COVER_INBOX_MULTIPLE_IMAGES');
  const generated = !manualFiles.length && entry.generation?.state === 'downloaded' ? entry.generation : undefined;
  if (!manualFiles.length && !generated) return;
  const file = manualFiles[0]?.file ?? path.join(request, generatedFile);
  const info = manualFiles[0]?.info ?? await optionalStat(file);
  if (!info) return;
  if (!info.isFile() || info.isSymbolicLink()) throw Error('COVER_INBOX_FILE_REJECTED');
  if (Date.now() - Number(info.mtimeMs) < 2000) return;
  if (info.size > coverMaxBytes) throw Error('COVER_INBOX_FILE_TOO_LARGE');
  return { file, request, directories, generated, stamp: mediaFileIdentity(info) };
}

type DiscoveredCover = NonNullable<Awaited<ReturnType<typeof discoverCover>>>;

function checkCoverSource(candidate: DiscoveredCover, manualGeneration: boolean) {
  // Recheck only actual candidates at commit. Empty directories never run synchronous file I/O.
  for (const directory of candidate.directories) {
    const info = fs.lstatSync(directory.path, { bigint: true, throwIfNoEntry: false });
    if (directoryStamp(info) !== directory.stamp) throw Error('SOURCE_CHANGED');
  }
  if (!manualGeneration) {
    const manualFiles = names.map(name => path.join(candidate.request, name))
      .filter(file => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined);
    if (manualFiles.length > 1) throw Error('COVER_INBOX_MULTIPLE_IMAGES');
    if (manualFiles[0] !== (candidate.generated ? undefined : candidate.file)) throw Error('SOURCE_CHANGED');
  }
  const current = fs.lstatSync(candidate.file, { bigint: true, throwIfNoEntry: false });
  if (!current?.isFile() || current.isSymbolicLink() || mediaFileIdentity(current) !== candidate.stamp)
    throw Error('SOURCE_CHANGED');
}

function sameInboxRequest(entry: InboxEntry | undefined, snapshot: InboxEntry): entry is InboxEntry {
  return !!entry && entry.state === 'waiting' && entry.requestId === snapshot.requestId &&
    entry.workId === snapshot.workId && entry.createdAt === snapshot.createdAt && entry.planItemId === snapshot.planItemId &&
    entry.variant === snapshot.variant && !!entry.manualGeneration === !!snapshot.manualGeneration;
}

async function* waitingBatches(repo: Repository, checkpoint: PlanArchiveCheckpoint, current: () => boolean) {
  // Freeze the ordered IDs for this sweep. New requests are picked up by the next sweep.
  const ids = await checkpoint(() => current() ? repo.coverInboxWaitingIds() : []);
  for (let page = 0; page < ids.length && current(); page += inboxPageSize) {
    const entries = await checkpoint(() => current()
      ? repo.settingsByIds(ids.slice(page, page + inboxPageSize)).flatMap(row =>
        row.value?.state === 'waiting' ? [row.value as InboxEntry] : [])
      : []);
    for (let batch = 0; batch < entries.length && current(); batch += discoveryWidth) {
      yield entries.slice(batch, batch + discoveryWidth);
    }
  }
}

export async function scanCoverInbox(
  s: Studio, checkpoint: PlanArchiveCheckpoint = async step => step(), isCurrent: () => boolean = () => true,
) {
  const repo = s.repo, root = s.root;
  const currentWorkspace = () => !s.closing && s.repo === repo && s.root === root && isCurrent();
  const assertCurrent = () => { if (!currentWorkspace()) throw Error('WORKSPACE_CHANGED'); };
  const checked: PlanArchiveCheckpoint = step => checkpoint(() => { assertCurrent(); return step(); });
  if (!currentWorkspace()) return;
  for await (const batch of waitingBatches(repo, checkpoint, currentWorkspace)) {
    const discovered = await Promise.allSettled(batch.map(entry => discoverCover(root, entry, assertCurrent)));
    for (const [index, result] of discovered.entries()) {
      if (!currentWorkspace()) return;
      const entry = batch[index];
      const currentEntry = () => repo.maybe('settings', prefix + entry.requestId)?.value as InboxEntry | undefined;
      const assertWaiting = () => {
        assertCurrent();
        const waiting = currentEntry();
        if (!sameInboxRequest(waiting, entry)) throw Error('COVER_INBOX_SCAN_OBSOLETE');
        const work = s.get('works', entry.workId);
        const active = activeCover(s, waiting, work);
        if (waiting.planItemId && (!active || work.assets?.[coverAssetRole(entry.variant)]))
          throw Error('COVER_INBOX_SUPERSEDED');
        return { waiting, active };
      };
      try {
        if (result.status === 'rejected') throw result.reason;
        if (!result.value) continue;
        const candidate = result.value;
        await checked(assertWaiting);
        await s.coverHandoff().receiveInboxImage(candidate.file, entry.workId, entry.requestId, candidate.generated, {
          checkpoint: checked,
          isCurrent: currentWorkspace,
          expectedSourceStamp: candidate.stamp,
          select: !entry.manualGeneration,
          beforeReceive(sha256) {
            const { waiting } = assertWaiting();
            if (candidate.generated && JSON.stringify(waiting.generation) !== JSON.stringify(candidate.generated))
              throw Error('COVER_INBOX_SCAN_OBSOLETE');
            checkCoverSource(candidate, !!entry.manualGeneration);
            if (entry.planItemId && repo.workHasCoverSha256(sha256, entry.workId, !!entry.variant))
              throw Error('COVER_INBOX_DUPLICATE_IMAGE');
          },
          afterReceive(receipt) {
            const { waiting, active } = assertWaiting();
            if (active && active.next.state !== 'waiting' && active.next.attemptId)
              s.planCenterService().resumeCoverInbox({ attemptId: active.next.attemptId, requestId: entry.requestId });
            saveEntry(s, { ...waiting, state: 'received', assetId: receipt.assetId, receiptId: receipt.id,
              reason: null, receivedAt: s.now().toISOString() });
          },
        });
      } catch (error) {
        if (!currentWorkspace()) return;
        const reason = error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'COVER_INBOX_IMAGE_INVALID';
        if (reason === 'COVER_INBOX_SCAN_OBSOLETE' || reason === 'WORKSPACE_CHANGED') continue;
        await checked(() => {
          const waiting = currentEntry();
          if (!sameInboxRequest(waiting, entry) || JSON.stringify(waiting.generation) !== JSON.stringify(entry.generation)) return;
          if (reason === 'COVER_INBOX_SUPERSEDED') saveEntry(s, { ...waiting, state: 'superseded' });
          else if (waiting.reason !== reason) saveEntry(s, { ...waiting, reason });
        }).catch(error => { if (currentWorkspace()) throw error; });
      }
    }
  }
}
