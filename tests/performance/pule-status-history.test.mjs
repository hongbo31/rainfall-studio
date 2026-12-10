import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundle=buildSync({stdin:{contents:"export {createPuleBrowserJobs} from './src/main/pule-browser';",
  resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
new Function('module','exports','require','__dirname',bundle.outputFiles[0].text)(
  module,module.exports,createRequire(import.meta.url),path.join(process.cwd(),'src','main'));
const {createPuleBrowserJobs}=module.exports;

test('10k settled journals do not rescan for each unchanged status poll; external changes recover',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true));
  const folder=path.join(root,'runtime','pule-browser-jobs');
  fs.mkdirSync(folder,{recursive:true});
  const ids=[];
  for(let i=0;i<10_000;i++){
    const id=randomUUID(),job={id,accountId:'fixture',title:`历史 ${i}`,status:'completed',
      step:'cover',updatedAt:'2026-12-08T00:00:00.000Z',files:[]};
    fs.writeFileSync(path.join(folder,id+'.json'),JSON.stringify({job,requestHash:id}));
    ids.push(id);
  }
  const jobs=createPuleBrowserJobs({root});
  let fileStats=0;
  const stat=fs.statSync.bind(fs);
  t.mock.method(fs,'statSync',(target,...options)=>{
    if(typeof target==='string'&&target.startsWith(folder+path.sep)&&target.endsWith('.json'))fileStats++;
    return stat(target,...options);
  });
  const started=performance.now();
  for(let i=0;i<30;i++)assert.equal(jobs.status().length,20);
  const elapsed=performance.now()-started;
  t.diagnostic(`10k settled journals / 30 status polls: ${elapsed.toFixed(1)}ms, ${fileStats} per-file stats`);
  assert.ok(fileStats<=10_100,'unchanged status polls should reuse the bounded recent window');

  const newId=randomUUID(),job={id:newId,accountId:'fixture',title:'外部新增',status:'completed',
    step:'cover',updatedAt:'2026-12-08T00:00:01.000Z',files:[]};
  fs.writeFileSync(path.join(folder,newId+'.json'),JSON.stringify({job,requestHash:newId}));
  assert.equal(jobs.status()[0].id,newId,'external directory changes must invalidate the recent window');
  assert.equal(jobs.history().length,10_001,'full history must remain available on demand');

  fs.writeFileSync(path.join(folder,newId+'.json'),JSON.stringify({job:{...job,title:'外部原位修改'},requestHash:newId}));
  assert.equal(jobs.status(true)[0].title,'外部原位修改','panel expansion must force a fresh journal read');
  assert.equal(createPuleBrowserJobs({root}).status()[0].title,'外部原位修改','restart must recover durable journals');

  const beforeReconcile=fileStats;
  const clock=performance.now();
  t.mock.method(performance,'now',()=>clock+31_000);
  assert.equal(jobs.status()[0].title,'外部原位修改');
  assert.ok(fileStats-beforeReconcile>=10_001,'a settled window must be fully reconciled after 30 seconds');
});

test('active job remains visible while the settled recent window is cached',async t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true));
  const archiveRoot=path.join(root,'downloads');
  fs.mkdirSync(archiveRoot,{recursive:true});
  const id=randomUUID();
  const jobs=createPuleBrowserJobs({root,captureWorkspace:()=>()=>{},chooseAudio:async()=>null,
    scope:async()=>({accountName:'fixture',gender:'female',timbre:'测试声线',archiveRoot,
      archiveFolderNames:{A:'A',B:'B'},singers:{A:'测试声线',B:'测试声线'},
      coverProfile:{profileId:id,expectedRevision:1}}),
    credentials:{apiCredentialStatus:async()=>({configured:true})},
    withPage:async(_accountId,signal)=>new Promise((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    })});
  assert.deepEqual(jobs.status(),[]);
  const started=await jobs.start({requestId:id,accountId:randomUUID(),artistId:randomUUID(),
    mode:'custom',title:'活动中',lyrics:'测试歌词',style:'测试曲风',instrumental:false});
  assert.equal(started.status,'running');
  assert.equal(jobs.status()[0].id,id);
  assert.equal(jobs.status()[0].status,'running');
  jobs.stop({id});
  await jobs.close();
  assert.equal(jobs.history()[0].id,id);
});
