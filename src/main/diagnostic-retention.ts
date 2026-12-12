import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {PlatformAccountIdSchema} from '../shared/platform-accounts';
import {diagnosticRetentionMs} from '../shared/diagnostic-retention';
import {pruneFanqieTraceFile} from './fanqie/directory-trace';
import {pruneExpiredAutomationFailures} from './automation-diagnostics';

type RetentionReport={deleted:number;trimmed:number;failures:number};
type Entry={name:string;path:string;directory:boolean};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const yieldToEventLoop=()=>new Promise<void>(resolve=>setImmediate(resolve));

async function entries(directory:string,report:RetentionReport):Promise<Entry[]>{
  try{return (await fs.promises.readdir(directory,{withFileTypes:true})).map(entry=>({name:entry.name,path:path.join(directory,entry.name),directory:entry.isDirectory()}));}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;return [];}
}
async function ownedDirectory(directory:string,report:RetentionReport):Promise<boolean>{
  try{
    const stat=await fs.promises.lstat(directory);
    if(stat.isSymbolicLink())return false;
    if(!stat.isDirectory()){report.failures++;return false;}
    return true;
  }
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;return false;}
}
async function regularFile(file:string,report:RetentionReport):Promise<fs.Stats|undefined>{
  try{const stat=await fs.promises.lstat(file);return stat.isFile()&&!stat.isSymbolicLink()?stat:undefined;}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;return undefined;}
}
function within(root:string,target:string){
  const relative=path.relative(root,target);
  return relative!==''&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);
}

/** Best-effort cleanup of explicitly app-owned diagnostic files; never walks arbitrary data. */
export async function cleanupExpiredDiagnostics(dataRoot:string,now=Date.now()):Promise<RetentionReport>{
  const report:RetentionReport={deleted:0,trimmed:0,failures:0};
  let root:string;
  try{root=await fs.promises.realpath(path.resolve(dataRoot));if(!await ownedDirectory(root,report))return report;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;return report;}
  const cutoff=now-diagnosticRetentionMs;
  const removeOld=async(file:string)=>{
    if(!within(root,file))return;
    const stat=await regularFile(file,report);if(!stat||stat.mtimeMs>=cutoff)return;
    try{await fs.promises.unlink(file);report.deleted++;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;}
  };
  const trimLog=async(file:string)=>{
    if(!within(root,file)||!await regularFile(file,report))return;
    try{if(await pruneFanqieTraceFile(file,cutoff))report.trimmed++;}
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;}
  };
  const trimJsonlLog=async(file:string)=>{
    if(!within(root,file))return;
    const stat=await regularFile(file,report);if(!stat)return;
    let temporary:string|undefined;
    try{
      const source=await fs.promises.readFile(file,'utf8'),lines=source.split(/\r?\n/u).filter(Boolean),retained:string[]=[];
      for(let index=0;index<lines.length;index++){
        const line=lines[index];
        try{const row=JSON.parse(line) as {at?:unknown};const at=typeof row.at==='string'?Date.parse(row.at):NaN;
          if(Number.isFinite(at)&&at>=cutoff)retained.push(line);
        }catch{/* Drop malformed rows because their age cannot be established. */}
        if(index>0&&index%512===0)await yieldToEventLoop();
      }
      const next=retained.length?retained.join('\n')+'\n':'';
      if(next===source)return;
      if(!retained.length){await fs.promises.unlink(file);report.trimmed++;return;}
      temporary=file+'.retention-'+randomUUID()+'.tmp';
      await fs.promises.writeFile(temporary,next,{encoding:'utf8',flag:'wx',flush:true});
      await fs.promises.rename(temporary,file);temporary=undefined;report.trimmed++;
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.failures++;}
    finally{if(temporary)try{await fs.promises.unlink(temporary);}catch{}}
  };
  const processDiagnostics=async(directory:string)=>{
    if(!await ownedDirectory(directory,report))return;
    for(const name of ['native-lifecycle.jsonl','native-lifecycle.jsonl.1','native-lifecycle.jsonl.2'])await trimJsonlLog(path.join(directory,name));
    for(const name of ['fanqie-operation.json','fanqie-entry.json'])await removeOld(path.join(directory,name));
    for(const entry of await entries(directory,report)){
      if(entry.directory)continue;
      if(/^native-lifecycle\.jsonl(?:\.[12])?\.retention-[0-9a-f-]{36}\.tmp$/iu.test(entry.name))await removeOld(entry.path);
      if(/^performance-\d{4}-\d{2}-\d{2}\.jsonl$/u.test(entry.name))await removeOld(entry.path);
      if(/^migu-run-[0-9a-f-]{36}\.jsonl$/iu.test(entry.name))await removeOld(entry.path);
    }
  };
  await processDiagnostics(path.join(root,'diagnostics'));
  const automation=await pruneExpiredAutomationFailures(root,now);
  report.deleted+=automation.deleted;
  report.failures+=automation.failures;
  const diagnosticsRoot=path.join(root,'diagnostics'),automationRoot=path.join(diagnosticsRoot,'automation');
  const stepRoot=path.join(automationRoot,'steps');
  if(await ownedDirectory(diagnosticsRoot,report)&&await ownedDirectory(automationRoot,report)&&
    await ownedDirectory(stepRoot,report))for(const entry of await entries(stepRoot,report)){
    if(!entry.directory&&/^(?:qishui|yourmusic|suno_cn|migu|fanqie|doubao_web|text_api|image_api)--[0-9a-f-]{36}\.jsonl$/iu.test(entry.name))
      await removeOld(entry.path);
  }

  const production=path.join(root,'production'),fanqie=path.join(production,'fanqie');
  const migu=path.join(production,'migu-publication');
  if(await ownedDirectory(production,report)&&await ownedDirectory(migu,report)){
    for(const entry of await entries(migu,report)){
      if(!entry.directory&&/^(?:[0-9a-f-]{36}\.status\.json|(?:[0-9a-f-]{36}|[0-9a-f]{64})\.(?:status|identity|guard)\.json\.[0-9a-f-]{36}\.tmp)$/iu.test(entry.name))await removeOld(entry.path);
    }
  }
  const runOwners:string[]=[];
  if(await ownedDirectory(production,report)&&await ownedDirectory(fanqie,report)){
    runOwners.push(fanqie);
    const accountRoot=path.join(fanqie,'accounts');
    if(await ownedDirectory(accountRoot,report))for(const entry of await entries(accountRoot,report)){
      if(!entry.directory||!uuid.test(entry.name)||!PlatformAccountIdSchema.safeParse({accountId:entry.name}).success||!await ownedDirectory(entry.path,report))continue;
      runOwners.push(entry.path);
      await processDiagnostics(path.join(entry.path,'diagnostics'));
    }
    await processDiagnostics(path.join(fanqie,'diagnostics'));
  }

  for(const owner of runOwners){
    const runs=path.join(owner,'download-runs');
    if(!await ownedDirectory(runs,report))continue;
    for(const run of await entries(runs,report)){
      if(!run.directory||!uuid.test(run.name)||!await ownedDirectory(run.path,report))continue;
      await trimLog(path.join(run.path,'trace.jsonl'));
      for(const entry of await entries(run.path,report))if(!entry.directory&&/^trace\.jsonl\.retention-[0-9a-f-]{36}\.tmp$/iu.test(entry.name))await removeOld(entry.path);
      const screenshots=path.join(run.path,'screenshots');
      if(!await ownedDirectory(screenshots,report))continue;
      for(const image of await entries(screenshots,report)){
        if(image.directory||!/^event-\d+-[0-9a-f-]{36}\.png$/iu.test(image.name))continue;
        await removeOld(image.path);
      }
    }
  }

  const evidence=path.join(root,'evidence'),tmeEvidence=path.join(evidence,'tme-ai');
  if(await ownedDirectory(evidence,report)&&await ownedDirectory(tmeEvidence,report))for(const entry of await entries(tmeEvidence,report)){
    if(!entry.directory&&/^[a-z0-9_-]{1,160}-native-error\.json$/iu.test(entry.name))await removeOld(entry.path);
  }
  return report;
}
