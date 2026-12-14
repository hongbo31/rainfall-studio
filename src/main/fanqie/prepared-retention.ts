import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {FanqieAssets} from '../../shared/fanqie';

const lifetimeMs=7*24*60*60*1000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const manifestName='.prepared.json';
const leases=new Map<string,number>();
export type PreparedManifest={version:1;id:string;createdAt:string;files:string[];sourceAudioSha256?:string};
export type PreparedCandidate={id:string;folder:string;createdAt:string;bytes:number;legacy:boolean;manifest?:PreparedManifest};
export type PreparedRetentionOptions={now?:number;limit?:number;afterId?:string;signal?:AbortSignal;
  allowLegacy?:boolean;onlyId?:string;immediate?:boolean;isActive?:(candidate:PreparedCandidate)=>boolean|Promise<boolean>;
  canDelete?:(candidate:PreparedCandidate)=>boolean|Promise<boolean>;
  beforeDelete?:(candidate:PreparedCandidate)=>boolean|void|Promise<boolean|void>};
export type PreparedRetentionReport={scanned:number;eligible:number;removed:number;bytesRemoved:number;
  active:number;unapproved:number;unsafe:number;fresh:number;errors:number;nextCursor?:string;done:boolean};

function base(root:string){return path.resolve(root,'prepared','fanqie');}
function leaseKey(folder:string){return process.platform==='win32'?path.resolve(folder).toLowerCase():path.resolve(folder);}
function fileDigest(file:string){const hash=createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.allocUnsafe(1024*1024);
  try{let length=0;while((length=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,length));}
  finally{fs.closeSync(fd);}return hash.digest('hex');}
export function preparedFolderId(root:string,file:string):string|null{
  const relative=path.relative(base(root),path.resolve(file));
  const parts=relative.split(path.sep);
  return parts.length===2&&uuid.test(parts[0])&&parts[1]!=='.'&&parts[1]!=='..'?parts[0]:null;
}
function folderFor(root:string,id:string){if(!uuid.test(id))throw Error('FANQIE_PREPARED_PATH_INVALID');return path.join(base(root),id);}
function assertNoLinks(folder:string){
  for(let current=folder;current!==path.dirname(current);current=path.dirname(current)){
    if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('FANQIE_PREPARED_LINK');
  }
}
function validFileName(name:string){return !!name&&name===path.basename(name)&&
  (name===manifestName||name===manifestName+'.tmp'||/\.(?:wav|mp3|jpg|txt)$/i.test(name));}
export function writePreparedManifest(root:string,folder:string,input:{createdAt?:string;files:string[];sourceAudioSha256?:string}){
  const id=path.basename(folder);
  if(path.resolve(folder)!==folderFor(root,id)||!input.files.every(validFileName)||
    input.files.some(name=>name===manifestName||name===manifestName+'.tmp'))throw Error('FANQIE_PREPARED_PATH_INVALID');
  assertNoLinks(folder);
  const createdAt=input.createdAt??new Date().toISOString();
  if(!Number.isFinite(Date.parse(createdAt)))throw Error('FANQIE_PREPARED_TIME_INVALID');
  const manifest:PreparedManifest={version:1,id,createdAt,files:[...input.files],
    ...(input.sourceAudioSha256?{sourceAudioSha256:input.sourceAudioSha256}:{})};
  const temporary=path.join(folder,manifestName+'.tmp'),target=path.join(folder,manifestName);
  fs.writeFileSync(temporary,JSON.stringify(manifest));fs.renameSync(temporary,target);
  return manifest;
}
export function leasePreparedAssets(root:string,assets:Pick<FanqieAssets,'audio'>):()=>void{
  const id=preparedFolderId(root,assets.audio.file);
  if(!id)throw Error('FANQIE_PREPARED_PATH_INVALID');
  const key=leaseKey(folderFor(root,id));leases.set(key,(leases.get(key)??0)+1);
  let released=false;
  return()=>{if(released)return;released=true;const count=leases.get(key)??0;if(count<=1)leases.delete(key);else leases.set(key,count-1);};
}
export function linkPreparedAudio(root:string,existing:{file:string;bytes:number;sha256:string},target:string):boolean{
  const sourceId=preparedFolderId(root,existing.file),targetId=preparedFolderId(root,target);
  if(!sourceId||!targetId||sourceId===targetId||fs.existsSync(target))return false;
  try{
    assertNoLinks(folderFor(root,sourceId));assertNoLinks(folderFor(root,targetId));
    const info=fs.lstatSync(existing.file);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==existing.bytes||fileDigest(existing.file)!==existing.sha256)return false;
    fs.linkSync(existing.file,target);
    return true;
  }catch{return false;}
}
function inspect(root:string,id:string,now:number,allowLegacy:boolean):PreparedCandidate|null{
  const folder=folderFor(root,id);
  assertNoLinks(folder);
  if(!fs.lstatSync(folder).isDirectory())throw Error('FANQIE_PREPARED_PATH_INVALID');
  const entries=fs.readdirSync(folder,{withFileTypes:true});
  if(!entries.length||entries.some(entry=>!entry.isFile()||!validFileName(entry.name)))throw Error('FANQIE_PREPARED_CONTENT_INVALID');
  const names=entries.map(entry=>entry.name);
  const manifestFile=path.join(folder,manifestName);
  let manifest:PreparedManifest|undefined;
  if(names.includes(manifestName)){
    const value=JSON.parse(fs.readFileSync(manifestFile,'utf8')) as PreparedManifest;
    if(value.version!==1||value.id!==id||!Array.isArray(value.files)||
      value.files.some(name=>typeof name!=='string'||!validFileName(name)||name===manifestName||name===manifestName+'.tmp')||
      !Number.isFinite(Date.parse(value.createdAt))||
      names.some(name=>![manifestName,manifestName+'.tmp',...value.files].includes(name))||
      value.files.some(name=>!names.includes(name)))throw Error('FANQIE_PREPARED_MANIFEST_INVALID');
    manifest=value;
  }else if(!allowLegacy)return null;
  let bytes=0,latest=0;
  for(const entry of entries){const info=fs.lstatSync(path.join(folder,entry.name));
    if(!info.isFile()||info.isSymbolicLink())throw Error('FANQIE_PREPARED_LINK');
    bytes+=info.size;latest=Math.max(latest,info.mtimeMs);
  }
  const createdAt=manifest?.createdAt??new Date(latest).toISOString();
  if(Date.parse(createdAt)>now)throw Error('FANQIE_PREPARED_TIME_INVALID');
  return{id,folder,createdAt,bytes,legacy:!manifest,manifest};
}
async function evaluate(root:string,options:PreparedRetentionOptions,remove:boolean):Promise<PreparedRetentionReport>{
  const now=options.now??Date.now(),limit=Math.max(1,Math.min(options.limit??100,1000));
  const report:PreparedRetentionReport={scanned:0,eligible:0,removed:0,bytesRemoved:0,
    active:0,unapproved:0,unsafe:0,fresh:0,errors:0,done:true};
  const prepared=base(root);if(!fs.existsSync(prepared))return report;
  assertNoLinks(prepared);
  const ids=(options.onlyId?[options.onlyId]:fs.readdirSync(prepared))
    .filter(id=>!options.afterId||id>options.afterId).sort();
  for(const id of ids){
    if(options.signal?.aborted){report.done=false;break;}
    if(report.scanned>=limit){report.done=false;break;}
    report.scanned++;report.nextCursor=id;
    if(!uuid.test(id)){report.unsafe++;continue;}
    try{
      const candidate=inspect(root,id,now,options.allowLegacy??false);
      if(!candidate){report.unsafe++;continue;}
      if(!options.immediate&&now-Date.parse(candidate.createdAt)<lifetimeMs){report.fresh++;continue;}
      if((leases.get(leaseKey(candidate.folder))??0)>0||await options.isActive?.(candidate)){report.active++;continue;}
      // A sweep must finish its final filesystem and activity checks before asking
      // the caller to commit a journal change. Approval is intentionally read once:
      // beforeDelete may update the journal on which canDelete depends.
      const finalCandidate=remove?inspect(root,id,now,options.allowLegacy??false):candidate;
      if(!finalCandidate||finalCandidate.bytes!==candidate.bytes||
        finalCandidate.createdAt!==candidate.createdAt||finalCandidate.legacy!==candidate.legacy){report.unapproved++;continue;}
      if(remove&&((leases.get(leaseKey(candidate.folder))??0)>0||await options.isActive?.(finalCandidate))){report.active++;continue;}
      const files=remove?fs.readdirSync(finalCandidate.folder):[];
      if(remove){
        if(files.some(entry=>!validFileName(entry)))throw Error('FANQIE_PREPARED_CONTENT_INVALID');
        let confirmedBytes=0;
        for(const entry of files){const info=fs.lstatSync(path.join(finalCandidate.folder,entry));
          if(!info.isFile()||info.isSymbolicLink())throw Error('FANQIE_PREPARED_CONTENT_INVALID');
          confirmedBytes+=info.size;
        }
        if(confirmedBytes!==finalCandidate.bytes)throw Error('FANQIE_PREPARED_CONTENT_CHANGED');
      }
      if(!options.canDelete||!await options.canDelete(finalCandidate)){report.unapproved++;continue;}
      if(options.signal?.aborted){report.done=false;break;}
      report.eligible++;
      if(!remove)continue;
      if(await options.beforeDelete?.(finalCandidate)===false){report.unapproved++;continue;}
      if(options.signal?.aborted){report.done=false;break;}
      if((leases.get(leaseKey(finalCandidate.folder))??0)>0||await options.isActive?.(finalCandidate)){
        report.active++;continue;
      }
      // No await between this last identity check and unlinking. A new lease or
      // browser operation cannot start on this event loop during the delete.
      const last=inspect(root,id,now,options.allowLegacy??false);
      if(!last||last.bytes!==finalCandidate.bytes||last.createdAt!==finalCandidate.createdAt||
        last.legacy!==finalCandidate.legacy||
        fs.readdirSync(last.folder).sort().join('\0')!==[...files].sort().join('\0')){
        report.unapproved++;continue;
      }
      // Remove the manifest first. If Windows locks a later file, the leftover
      // folder remains a valid legacy candidate for the next sweep.
      for(const entry of [...files].sort((a,b)=>a===manifestName?-1:b===manifestName?1:a.localeCompare(b)))
        fs.unlinkSync(path.join(finalCandidate.folder,entry));
      fs.rmdirSync(finalCandidate.folder);report.removed++;report.bytesRemoved+=finalCandidate.bytes;
    }catch{report.errors++;}
  }
  return report;
}
export function previewPreparedRetention(root:string,options:PreparedRetentionOptions={}){return evaluate(root,options,false);}
export function sweepPreparedRetention(root:string,options:PreparedRetentionOptions={}){return evaluate(root,options,true);}
export async function cleanupPreparedAssets(root:string,assets:Pick<FanqieAssets,'audio'>,
  options:{canDelete?:()=>boolean|Promise<boolean>;isActive?:()=>boolean|Promise<boolean>;
    beforeDelete?:()=>boolean|void|Promise<boolean|void>}={}):Promise<boolean>{
  const id=preparedFolderId(root,assets.audio.file);if(!id||!options.canDelete)return false;
  const report=await sweepPreparedRetention(root,{onlyId:id,immediate:true,limit:1,
    canDelete:candidate=>candidate.id===id&&options.canDelete!(),
    beforeDelete:options.beforeDelete?candidate=>candidate.id===id&&options.beforeDelete!():undefined,
    isActive:async candidate=>candidate.id===id&&!!(await options.isActive?.())});
  return report.removed===1;
}
