// The hidden Windows watcher has no Electron session. Use durable receipts only,
// leave all task journals read-only and reuse the client's bounded unlink path.
import fs from 'node:fs';
import path from 'node:path';
import {confirmedPreparedCleanup} from '../src/main/fanqie/completed-prepared.ts';
import {previewPreparedRetention,sweepPreparedRetention} from '../src/main/fanqie/prepared-retention.ts';

const args=process.argv.slice(2);
if(args.length!==1||!['--preview','--clean'].includes(args[0]))throw Error('Expected --preview or --clean');
const clean=args[0]==='--clean';
const pointer=path.join(process.env.LOCALAPPDATA,'RainfallStudioLauncher','verified-desktop.json');
const raw=fs.readFileSync(pointer,'utf8'),desktop=JSON.parse(raw);
if(desktop.validation!=='accepted'||!path.isAbsolute(desktop.dataRoot)||!path.isAbsolute(desktop.browserDataRoot))
  throw Error('Missing accepted desktop data roots');
const totals={scanned:0,eligible:0,removed:0,bytesRemoved:0,active:0,unapproved:0,unsafe:0,errors:0};
const roots=new Set([desktop.browserDataRoot,desktop.dataRoot].map(dir=>path.resolve(dir).toLowerCase()));
for(const root of roots){
  if(!fs.existsSync(path.join(root,'prepared','fanqie')))continue;
  const checks=confirmedPreparedCleanup(root);
  if(checks.uploading){totals.active++;continue;}
  const sweep=clean?sweepPreparedRetention:previewPreparedRetention;
  let afterId;
  do{
    const page=await sweep(root,{immediate:true,limit:50,afterId,canDelete:checks.canDelete,
      beforeDelete:candidate=>fs.readFileSync(pointer,'utf8')===raw&&checks.beforeDelete(candidate)});
    for(const key of Object.keys(totals))totals[key]+=page[key];
    if(page.done)break;
    afterId=page.nextCursor;
  }while(true);
}
console.log(JSON.stringify({preview:!clean,...totals}));
if(totals.errors)process.exitCode=1;
