import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {FanqieDownloadTrack} from '../../core/fanqie-downloads';
import type {FanqieDownloadBatch} from '../../shared/fanqie-downloads';
import type {FanqieUploadJob} from './directory-run';
import type {PreparedCandidate} from './prepared-retention';

type Batch = FanqieDownloadBatch & {
  accountKey:string; tracks:FanqieDownloadTrack[]; active?:unknown; requireSecurityVerification?:boolean;
};
type Binding = {job:FanqieUploadJob; file:string; archived:boolean; account:string};
type Verification = {id:string;round:number;accountKey:string;receiptsHash:string;observedAt:string;stage:string};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key=(file:string)=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
const hour=60*60*1000;

function read<T>(file:string):T {
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16*1024*1024)throw Error('FANQIE_RETENTION_JOURNAL_INVALID');
  return JSON.parse(fs.readFileSync(file,'utf8')) as T;
}
function entries(folder:string){
  if(!fs.existsSync(folder))return [];
  const stat=fs.lstatSync(folder);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('FANQIE_RETENTION_DIRECTORY_INVALID');
  return fs.readdirSync(folder,{withFileTypes:true});
}

// A contract-only batch finishes after the platform has returned the work IDs.
// Later signing uses those IDs, not the local upload files.
function completed(batch:Batch,proof:Verification,cutoff:number){
  if(batch.state!=='complete'||batch.active||batch.issue||!batch.items.length||
    batch.prepareContracts!==true||typeof batch.preferences?.signContract!=='boolean'||batch.requireSecurityVerification!==true||
    batch.tracks?.length!==batch.items.length||new Set(batch.tracks.map(t=>t.id)).size!==batch.items.length||
    new Set(batch.items.map(i=>i.id)).size!==batch.items.length||
    new Set(batch.items.map(i=>i.workId)).size!==batch.items.length||
    !batch.items.every(i=>i.state==='uploaded'&&i.workId&&i.archiveObserved===true&&i.round===batch.round&&
      !i.pendingJobId&&!i.issue&&batch.tracks.some(t=>t.id===i.id&&t.title===i.title)))return false;
  const rows=batch.items.map(i=>({id:i.workId!,title:i.title})).sort((a,b)=>a.id.localeCompare(b.id));
  return proof.stage==='security_verification'&&proof.id===batch.id&&proof.accountKey===batch.accountKey&&
    proof.round===batch.round&&Date.parse(proof.observedAt)<=cutoff&&proof.receiptsHash===hash(rows);
}

function matches(job:FanqieUploadJob,batch:Batch,cutoff:number){
  const link=job.download,record=job.officialRecord;
  if(!link||!record||job.pending!==null||job.reason||!record.id||job.baselineIds.includes(record.id)||
    !(job.phase==='contract_pending'&&record.stage==='contract_pending'&&batch.preferences?.signContract===false||
      job.phase==='recorded'&&(record.stage==='reviewing'||record.stage==='published'))||
    job.accountKey!==batch.accountKey||link.batchId!==batch.id||!link.sourceIdentity||
    job.id!==hash({account:job.accountKey,audio:job.recordingSha256})||
    job.recordingSha256!==job.input.assets.audio.sha256||job.input.title!==job.title||
    ![job.updatedAt,job.uploadedAt,job.archiveObservedAt].every(at=>at&&Date.parse(at)<=cutoff))return false;
  const item=batch.items.find(i=>i.id===link.id),track=batch.tracks.find(t=>t.id===link.id);
  return !!item&&item.workId===record.id&&record.title===job.title&&item.title===job.title&&
    track?.title===job.title&&track.source?.audio.identity===link.sourceIdentity;
}

function stamp(file:string){
  const stat=fs.lstatSync(file,{bigint:true});
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n)throw Error('FANQIE_RETENTION_LINK');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}
async function verifyCopies(candidate:PreparedCandidate,job:FanqieUploadJob){
  const manifest=candidate.manifest,assets=Object.values(job.input.assets);
  if(!manifest||!job.download?.audioSha256||manifest.sourceAudioSha256!==job.download.audioSha256||
    manifest.files.length!==assets.length||new Set(manifest.files).size!==assets.length||
    fs.readdirSync(candidate.folder).length!==assets.length+1)return;
  const stamps=new Map<string,string>();
  const marker=path.join(candidate.folder,'.prepared.json');
  stamps.set(marker,stamp(marker));
  for(const asset of assets){
    const name=path.basename(asset.file),file=path.join(candidate.folder,name);
    if(key(asset.file)!==key(file)||!manifest.files.includes(name)||stamps.has(file)||
      !/^[a-f0-9]{64}$/.test(asset.sha256))return;
    stamps.set(file,stamp(file));
    if(fs.statSync(file).size!==asset.bytes)return;
    const digest=createHash('sha256');
    for await(const chunk of fs.createReadStream(file,{highWaterMark:1024*1024}))digest.update(chunk);
    if(digest.digest('hex')!==asset.sha256)return;
  }
  return stamps;
}

/** Fail closed on incomplete journals. Historical attempts still own their own folders. */
export function confirmedPreparedCleanup(root:string,now=Date.now()){
  const production=path.join(root,'production'),base=path.join(production,'fanqie');
  const accounts=path.join(base,'accounts'),prepared=path.join(root,'prepared','fanqie');
  const cutoff=now-hour;
  const refs=new Map<string,Binding[]>(),jobs=new Map<string,number>(),receipts=new Map<string,number>();
  const receiptKey=(job:FanqieUploadJob)=>JSON.stringify([job.accountKey,job.officialRecord?.id]);
  const directories=new Map<string,number>();
  let uploading=false;
  function list(folder:string){
    const children=entries(folder);
    directories.set(folder,fs.existsSync(folder)?fs.lstatSync(folder).mtimeMs:-1);
    return children;
  }
  for(const folder of [production,base])if(fs.existsSync(folder)&&fs.lstatSync(folder).isSymbolicLink())
    throw Error('FANQIE_RETENTION_LINK');
  const scopes=[base,...list(accounts).map(entry=>path.join(accounts,entry.name))];
  for(const account of scopes){
    const uploads=path.join(account,'uploads');
    if(!fs.existsSync(account))continue;
    if(fs.lstatSync(account).isSymbolicLink())throw Error('FANQIE_RETENTION_LINK');
    for(const archived of [false,true]){
      const folder=archived?path.join(uploads,'opening-history'):uploads;
      for(const entry of list(folder)){
        if(!archived&&entry.name==='opening-history')continue;
        if(!entry.isFile()||!entry.name.endsWith('.json'))throw Error('FANQIE_RETENTION_JOB_CHANGED');
        const file=path.join(folder,entry.name),job=read<FanqieUploadJob>(file);
        if(!job.id||!job.input?.assets?.audio?.file)throw Error('FANQIE_RETENTION_JOB_INVALID');
        if(!archived&&job.phase==='uploading')uploading=true;
        jobs.set(job.id,(jobs.get(job.id)??0)+1);
        if(job.officialRecord?.id){
          const row=receiptKey(job);
          receipts.set(row,(receipts.get(row)??0)+1);
        }
        const folders=new Set(Object.values(job.input.assets).map(a=>key(path.dirname(a.file))));
        for(const name of folders){
          if(path.dirname(name)!==key(prepared))continue;
          const prior=refs.get(name)??[];
          prior.push({job,file,archived,account});refs.set(name,prior);
        }
      }
    }
  }
  const approvals=new Map<string,()=>boolean>();
  function approve(binding:Binding){
    const {account,job,file}=binding,id=job.download?.batchId;
    if(binding.archived||jobs.get(job.id)!==1||receipts.get(receiptKey(job))!==1||path.basename(file)!==job.id+'.json'||
      !id||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))return;
    const runs=path.join(account,'download-runs'),dir=path.join(runs,id);
    for(const folder of [runs,dir])if(fs.lstatSync(folder).isSymbolicLink())return;
    const journal=path.join(dir,'batch.json'),batch=read<Batch>(journal);
    if(batch.id!==id||batch.state!=='complete'||batch.active||!Number.isSafeInteger(batch.round))return;
    const evidence=path.join(dir,'verification-'+batch.round+'.json');
    if(!fs.existsSync(evidence))return;
    const proof=read<Verification>(evidence);
    if(!completed(batch,proof,cutoff)||!matches(job,batch,cutoff))return;
    const fingerprint=hash([job,batch,proof]);
    return ()=>[runs,dir].every(folder=>!fs.lstatSync(folder).isSymbolicLink())&&
      hash([read(file),read(journal),read(evidence)])===fingerprint;
  }
  return {
    uploading,
    canDelete:async(candidate:PreparedCandidate)=>{
      const rows=refs.get(key(candidate.folder));
      if(uploading||!rows||rows.length!==1||!(Date.parse(candidate.createdAt)<=cutoff))return false;
      const current=approve(rows[0]);
      if(!current)return false;
      const verified=await verifyCopies(candidate,rows[0].job);
      if(!verified)return false;
      approvals.set(candidate.id,()=>{
        if(!current())return false;
        for(const [folder,mtime] of directories){
          const stat=fs.lstatSync(folder,{throwIfNoEntry:false});
          if(stat?.isSymbolicLink()||(stat?.mtimeMs??-1)!==mtime)return false;
        }
        for(const [file,signature] of verified)if(stamp(file)!==signature)return false;
        return true;
      });
      return true;
    },
    beforeDelete:(candidate:PreparedCandidate)=>{
      const check=approvals.get(candidate.id);
      approvals.delete(candidate.id);
      return check?.()===true;
    },
  };
}
