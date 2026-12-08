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

const journal=(id,title)=>({job:{id,accountId:'fixture',title,status:'completed',
  step:'cover',updatedAt:'2026-12-08T00:00:00.000Z',files:[]},requestHash:id});

test('10k history first page decodes 50 journals; continuation reuses the ordered snapshot',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true));
  const folder=path.join(root,'runtime','pule-browser-jobs');
  fs.mkdirSync(folder,{recursive:true});
  for(let i=0;i<10_000;i++){
    const id=randomUUID();
    fs.writeFileSync(path.join(folder,id+'.json'),JSON.stringify(journal(id,`历史 ${i}`)));
  }
  const jobs=createPuleBrowserJobs({root});
  let fileStats=0,fileReads=0;
  const stat=fs.statSync.bind(fs),read=fs.readFileSync.bind(fs);
  t.mock.method(fs,'statSync',(target,...options)=>{
    if(typeof target==='string'&&target.startsWith(folder+path.sep)&&target.endsWith('.json'))fileStats++;
    return stat(target,...options);
  });
  t.mock.method(fs,'readFileSync',(target,...options)=>{
    if(typeof target==='string'&&target.startsWith(folder+path.sep)&&target.endsWith('.json'))fileReads++;
    return read(target,...options);
  });
  const firstStarted=performance.now();
  const first=jobs.historyPage({});
  const firstMs=performance.now()-firstStarted;
  assert.equal(first.rows.length,50);
  assert.equal(first.total,10_000);
  assert.ok(first.nextCursor);
  assert.equal(fileStats,10_000);
  assert.equal(fileReads,50);
  const nextStarted=performance.now();
  const next=jobs.historyPage({cursor:first.nextCursor});
  const nextMs=performance.now()-nextStarted;
  assert.equal(next.rows.length,50);
  assert.equal(fileStats,10_000,'continuation must not re-stat historical files');
  assert.equal(fileReads,100);
  assert.equal(new Set([...first.rows,...next.rows].map(row=>row.id)).size,100);
  t.diagnostic(`10k first/next history page: ${firstMs.toFixed(1)}/${nextMs.toFixed(1)}ms, ${fileStats} stats, ${fileReads} JSON reads`);

  const added=randomUUID(),addedFile=path.join(folder,added+'.json');
  fs.writeFileSync(addedFile,JSON.stringify(journal(added,'外部新增')));
  fs.utimesSync(addedFile,new Date('2030-01-01'),new Date('2030-01-01'));
  const stable=jobs.historyPage({cursor:next.nextCursor});
  assert.equal(stable.total,10_000,'an open modal keeps its immutable ordering snapshot');
  assert.ok(!stable.rows.some(row=>row.id===added));
  const refreshed=jobs.historyPage({});
  assert.equal(refreshed.total,10_001);
  assert.equal(refreshed.rows[0].id,added);
  assert.equal(jobs.history().length,10_001,'legacy full-history API remains compatible');
  assert.ok(jobs.status().length>=20,'status API remains independent');
  assert.throws(()=>jobs.historyPage({cursor:'missing:50'}),/PULE_HISTORY_CURSOR_EXPIRED/);
});

test('expired cursor and damaged journal page fail instead of silently omitting history',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true));
  const folder=path.join(root,'runtime','suno-cn-browser-jobs');
  fs.mkdirSync(folder,{recursive:true});
  for(let i=0;i<51;i++){
    const id=randomUUID();
    fs.writeFileSync(path.join(folder,id+'.json'),JSON.stringify(journal(id,`歌曲 ${i}`)));
  }
  const jobs=createPuleBrowserJobs({root,provider:'suno_cn'});
  const first=jobs.historyPage({});
  assert.equal(first.rows.length,50);
  const lastId=fs.readdirSync(folder).filter(name=>name.endsWith('.json'))
    .map(name=>({name,modified:fs.statSync(path.join(folder,name)).mtimeMs}))
    .sort((a,b)=>b.modified-a.modified)[50].name;
  fs.writeFileSync(path.join(folder,lastId),'broken json');
  assert.throws(()=>jobs.historyPage({cursor:first.nextCursor}),SyntaxError);
  fs.writeFileSync(path.join(folder,lastId),JSON.stringify(journal(lastId.slice(0,-5),'恢复的歌曲')));
  for(let i=0;i<4;i++)jobs.historyPage({});
  assert.throws(()=>jobs.historyPage({cursor:first.nextCursor}),/PULE_HISTORY_CURSOR_EXPIRED/,
    'only four ordered history snapshots remain in memory');
  const current=jobs.historyPage({});
  const clock=Date.now.bind(Date);
  t.mock.method(Date,'now',()=>clock()+5*60_000+1);
  assert.throws(()=>jobs.historyPage({cursor:current.nextCursor}),/PULE_HISTORY_CURSOR_EXPIRED/);
});
