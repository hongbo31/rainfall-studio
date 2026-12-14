// Read-only age and path-safety inventory. A candidate is not a deletion approval.
import path from 'node:path';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import {buildSync} from 'esbuild';

const at=process.argv.indexOf('--data-root');
const root=at>=0?process.argv[at+1]:undefined;
if(!root||!path.isAbsolute(root)){
  console.error('Usage: node scripts/audit-fanqie-prepared.mjs --data-root <absolute data root>');
  process.exitCode=2;
}else{
  const code=buildSync({stdin:{contents:"export {previewPreparedRetention} from './src/main/fanqie/prepared-retention';",resolveDir:path.resolve(import.meta.dirname,'..')},
    bundle:true,write:false,platform:'node',packages:'external',format:'cjs'}).outputFiles[0].text;
  const mod={exports:{}};
  compileFunction(code,['module','exports','require'])(mod,mod.exports,createRequire(import.meta.url));
  const totals={scanned:0,ageEligible:0,active:0,unsafe:0,fresh:0,errors:0};
  let afterId;
  do{
    const page=await mod.exports.previewPreparedRetention(root,{allowLegacy:true,limit:200,afterId,canDelete:()=>true});
    totals.scanned+=page.scanned;totals.ageEligible+=page.eligible;totals.active+=page.active;
    totals.unsafe+=page.unsafe;totals.fresh+=page.fresh;totals.errors+=page.errors;
    if(page.done)break;
    afterId=page.nextCursor;
  }while(afterId);
  console.log(JSON.stringify({dataRoot:path.resolve(root),readOnly:true,scope:'prepared/fanqie UUID folders',
    warning:'Age candidates only; job references and live browser activity must be checked before deletion',...totals},null,2));
}
