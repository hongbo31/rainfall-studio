import fs from 'node:fs';
import path from 'node:path';
import {diagnosticRetentionMs} from '../shared/diagnostic-retention';

export type CrashRetentionReport={scanned:number;removed:number;skipped:number;errors:number};

/** Crashpad reports are disposable; the surrounding Electron profile is not. */
export async function cleanupExpiredCrashReports(dataRoot:string,now=Date.now()):Promise<CrashRetentionReport>{
  const report:CrashRetentionReport={scanned:0,removed:0,skipped:0,errors:0};
  if(!path.isAbsolute(dataRoot))return report;
  const root=path.resolve(dataRoot);
  const directories=[root,path.join(root,'runtime'),path.join(root,'runtime','crashes'),path.join(root,'runtime','crashes','reports')];
  try{
    // A parent junction would make the lexical data-root boundary misleading.
    for(let current=root;;current=path.dirname(current)){
      const ancestor=await fs.promises.lstat(current);
      if(!ancestor.isDirectory()||ancestor.isSymbolicLink())return report;
      const parent=path.dirname(current);
      if(parent===current)break;
    }
    for(const directory of directories){
      const stat=await fs.promises.lstat(directory);
      if(!stat.isDirectory()||stat.isSymbolicLink())return report;
    }
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.errors++;return report;}
  const reports=directories.at(-1)!;
  let entries:fs.Dirent[];
  try{entries=await fs.promises.readdir(reports,{withFileTypes:true});}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.errors++;return report;}
  const cutoff=now-diagnosticRetentionMs;
  for(const entry of entries){
    report.scanned++;
    if(!entry.isFile()||!/^[-a-z0-9_]{1,120}\.(?:dmp|meta)$/iu.test(entry.name)){
      report.skipped++;continue;
    }
    const file=path.join(reports,entry.name);
    try{
      const first=await fs.promises.lstat(file);
      if(!first.isFile()||first.isSymbolicLink()||first.mtimeMs>=cutoff){report.skipped++;continue;}
      const last=await fs.promises.lstat(file);
      if(!last.isFile()||last.isSymbolicLink()||last.ino!==first.ino||last.size!==first.size||last.mtimeMs!==first.mtimeMs){report.skipped++;continue;}
      await fs.promises.unlink(file);report.removed++;
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report.errors++;}
    if(report.scanned%50===0)await new Promise<void>(resolve=>setImmediate(resolve));
  }
  return report;
}
