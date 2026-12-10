import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundled=buildSync({stdin:{resolveDir:process.cwd(),contents:`
  export {Studio} from './src/core/studio';
  export {readPublicationHistory} from './src/core/publication-history';
`},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
compileFunction(bundled.outputFiles[0].text,['module','exports','require','__dirname'])(module,module.exports,createRequire(import.meta.url),process.cwd());
const {Studio,readPublicationHistory}=module.exports;

test('10k Fanqie receipts stay cached during idle and detect a new external receipt on the next poll',async t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const studio=new Studio(root,'production');
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  const accountId='9e871d73-f7d4-42bb-83b2-476e6a5a017f';
  studio.repo.save('accounts',{id:accountId,provider:'fanqie',name:'Synthetic'});
  const folder=path.join(root,'production','fanqie','accounts',accountId,'uploads');
  fs.mkdirSync(folder,{recursive:true});
  const key='b'.repeat(64),at='2026-12-02T00:00:00.000Z';
  const write=(index,directory=folder,title=`Synthetic song ${index}`)=>{
    const id=index.toString(16).padStart(64,'0');
    fs.mkdirSync(directory,{recursive:true});
    fs.writeFileSync(path.join(directory,`${id}.json`),JSON.stringify({id,accountKey:key,title,
      officialRecord:{id:String(7619704199700000000n+BigInt(index)),title,stage:'published',createdAtText:at},
      updatedAt:at,input:{workId:`00000000-0000-4000-8000-${index.toString(16).padStart(12,'0')}`,authors:{singer:'Synthetic'}}}));
  };
  for(let index=0;index<10_000;index++)write(index);
  let fakeNow=Date.now();
  t.mock.method(Date,'now',()=>fakeNow);
  let fullReads=0;
  const phase=studio.recordCorePerformancePhase.bind(studio);
  t.mock.method(studio,'recordCorePerformancePhase',(name,started)=>{
    if(name==='publish.history.filter-sort-page')fullReads++;
    return phase(name,started);
  });
  const query={platform:'fanqie',fresh:false};
  const first=await readPublicationHistory(studio,query);
  assert.equal(first.total,10_000);
  assert.equal(fullReads,1);
  const times=[];
  for(let index=0;index<20;index++){
    const started=performance.now();
    assert.equal((await readPublicationHistory(studio,query)).total,10_000);
    times.push(performance.now()-started);
  }
  assert.equal(fullReads,1,'unchanged visible polling must not aggregate all receipts again');
  const p95=[...times].sort((a,b)=>a-b)[Math.ceil(times.length*0.95)-1];
  assert.ok(p95<100,`idle source probe P95 ${p95.toFixed(1)}ms exceeds 100ms`);
  write(10_000);
  assert.equal((await readPublicationHistory(studio,query)).total,10_001);
  assert.equal(fullReads,2,'new external JSON must be seen on the next poll');
  const otherAccount='e71df841-4db1-467a-a162-71197613916b';
  write(10_001,path.join(root,'production','fanqie','accounts',otherAccount,'uploads'));
  assert.equal((await readPublicationHistory(studio,query)).total,10_002);
  assert.equal(fullReads,3,'a newly created account directory must be seen on the next poll');
  const titleQuery={platform:'fanqie',title:'Synthetic song 0',fresh:false};
  assert.equal((await readPublicationHistory(studio,titleQuery)).total,1);
  write(0,folder,'Changed in place');
  fakeNow+=30_001;
  assert.equal((await readPublicationHistory(studio,titleQuery)).total,0);
  assert.equal(fullReads,5,'periodic file metadata check must detect an in-place rewrite');
  t.diagnostic(`10k Fanqie receipts: 20 unchanged polls, 0 re-aggregations, probe P95 ${p95.toFixed(1)}ms; external additions detected next poll, in-place rewrite detected at 30s`);
});

test('batch metadata edits invalidate the cached Fanqie history without a full receipt rescan',async t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const studio=new Studio(root,'production');
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  const accountId='9e871d73-f7d4-42bb-83b2-476e6a5a017f',batchId='2d897173-2fd7-443b-8777-476e6a5a017f';
  studio.repo.save('accounts',{id:accountId,provider:'fanqie',name:'Synthetic'});
  const directory=path.join(root,'production','fanqie','accounts',accountId);
  const uploads=path.join(directory,'uploads');
  fs.mkdirSync(uploads,{recursive:true});
  const id='a'.repeat(64),accountKey='b'.repeat(64),singer='Singer';
  fs.writeFileSync(path.join(uploads,`${id}.json`),JSON.stringify({id,accountKey,title:'Batch song',
    officialRecord:{id:'7619704199700000000',title:'Batch song',stage:'published'},
    updatedAt:'2026-12-02T00:00:00.000Z',input:{workId:id,authors:{singer}},download:{id,batchId}}));
  const batchFile=path.join(directory,'download-batch.json');
  const writeBatch=engine=>fs.writeFileSync(batchFile,JSON.stringify({id:batchId,accountKey,
    tracks:[{id,singer,folder:`Synthetic_Singer_${engine}`}] }));
  writeBatch('DJ');
  const query={platform:'fanqie',promptEngine:'DJ',fresh:false};
  assert.equal((await readPublicationHistory(studio,query)).total,1);
  assert.equal((await readPublicationHistory(studio,query)).total,1);
  writeBatch('Rock');
  assert.equal((await readPublicationHistory(studio,query)).total,0,
    'out-of-directory metadata rewrite must invalidate the next automatic read');
});
