import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundled=buildSync({stdin:{contents:`
  export {Repository} from './src/core/database';
  export {PlanCenterService} from './src/core/plan-center';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
new Function('module','exports','require','__dirname',bundled.outputFiles[0].text)(
 module,module.exports,createRequire(import.meta.url),process.cwd());
const {Repository,PlanCenterService}=module.exports;

function fixture(t){
 const root=createPerformanceFixture('rainfall-perf-fixture-');
 const repo=new Repository(`${root}/library.sqlite`);
 const service=new PlanCenterService(repo,{now:()=>new Date('2026-12-08T00:00:00.000Z')});
 t.after(()=>{repo.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
 return {repo,service};
}

test('10k legacy production plans migrate with one scoped read of each history prefix',t=>{
 const {repo,service}=fixture(t);
 const count=Number(process.env.RAINFALL_MIGRATION_TEST_COUNT??10_000);
 const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
 repo.transaction(()=>{
  for(let index=0;index<count;index++){
   const id=`old-production-${String(index).padStart(5,'0')}`;
   const row={id:`production-flow:plan:${id}`,value:{id,enabled:false,title:`Old ${index}`}};
   insert.run(row.id,JSON.stringify(row));
  }
  const row={id:'production-flow:run:old-run',value:{id:'old-run',planId:`old-production-${String(count-1).padStart(5,'0')}`,state:'completed'}};
  insert.run(row.id,JSON.stringify(row));
 });
 const prefixReads=new Map(),tableReads=new Map();
 const timing={saveMs:0,saveCount:0,maybeMs:0,maybeCount:0,migrationPutMs:0};
 const settingsByPrefix=repo.settingsByPrefix.bind(repo),all=repo.all.bind(repo);
 const save=repo.save.bind(repo),maybe=repo.maybe.bind(repo),put=service.store.put.bind(service.store);
 t.mock.method(repo,'save',(...args)=>{const start=performance.now();try{return save(...args)}finally{timing.saveMs+=performance.now()-start;timing.saveCount++}});
 t.mock.method(repo,'maybe',(...args)=>{const start=performance.now();try{return maybe(...args)}finally{timing.maybeMs+=performance.now()-start;timing.maybeCount++}});
 t.mock.method(service.store,'put',(kind,...args)=>{const start=performance.now();try{return put(kind,...args)}finally{if(kind==='migration')timing.migrationPutMs+=performance.now()-start}});
 t.mock.method(repo,'settingsByPrefix',(prefix,...args)=>{
  prefixReads.set(prefix,(prefixReads.get(prefix)??0)+1);
  return settingsByPrefix(prefix,...args);
 });
 t.mock.method(repo,'all',(table,...args)=>{
  tableReads.set(table,(tableReads.get(table)??0)+1);
  return all(table,...args);
 });
 const start=performance.now(),migration=service.migrateLegacy(),elapsedMs=performance.now()-start;
 assert.equal(migration.entries.length,count);
 assert.equal(migration.entries.at(-1).history.records.length,1);
 assert.equal(migration.entries.at(-1).history.records[0].value.id,'old-run');
 assert.equal(prefixReads.get('production-flow:run:'),1);
 assert.equal(prefixReads.get('production-flow:occurrence:'),1);
 assert.equal(tableReads.get('runs')??0,0,'production plans must not load legacy plans-table runs');
 assert.equal(tableReads.get('steps')??0,0);
 t.diagnostic(`${count} legacy migration ${elapsedMs.toFixed(0)} ms; ${JSON.stringify(timing)}; production history prefix reads 1+1`);
 if(count===10_000)assert.ok(elapsedMs<30_000,`10k migration took ${elapsedMs.toFixed(0)} ms`);
});

test('mixed legacy history keeps old OR step ownership, source order and rollback contents',t=>{
 const {repo,service}=fixture(t);
 const oldPlanA={id:'old-a',title:'A',enabled:true},oldPlanB={id:'old-b',title:'B',enabled:false};
 const oldDaily={id:'old-daily',title:'Daily',enabled:true};
 const oldProduction={id:'production-flow:plan:old-p',value:{id:'old-p',title:'Production',enabled:true}};
 for(const row of [oldPlanA,oldPlanB])repo.save('plans',row);
 repo.save('dailyPlans',oldDaily);
 repo.save('settings',oldProduction);
 repo.save('runs',{id:'run-a',planId:'old-a'});
 repo.save('runs',{id:'run-b',planId:'old-b'});
 const stepCross={id:'step-cross',planId:'old-a',runId:'run-b'};
 const stepA={id:'step-a',planId:'old-a',runId:'run-a'};
 repo.save('steps',stepCross);repo.save('steps',stepA);
 repo.save('occurrences',{id:'daily-occurrence',planId:'old-daily'});
 repo.save('settings',{id:'production-flow:run:one',value:{id:'one',planId:'old-p'}});
 repo.save('settings',{id:'production-flow:occurrence:two',value:{id:'two',planId:'old-p'}});
 const migration=service.migrateLegacy();
 assert.deepEqual(migration.entries.map(entry=>entry.planId),[
  'legacy:plans:old-a','legacy:plans:old-b','legacy:dailyPlans:old-daily','legacy:production-flow:old-p']);
 assert.deepEqual(migration.entries[0].history.runs.map(row=>row.id),['run-a']);
 assert.deepEqual(migration.entries[0].history.steps.map(row=>row.id),['step-cross','step-a']);
 assert.deepEqual(migration.entries[1].history.steps.map(row=>row.id),['step-cross']);
 assert.deepEqual(migration.entries[2].history.occurrences.map(row=>row.id),['daily-occurrence']);
 assert.deepEqual(migration.entries[3].history.records.map(row=>row.id),[
  'production-flow:run:one','production-flow:occurrence:two']);
 const reads=[];const settingsByPrefix=repo.settingsByPrefix.bind(repo);
 t.mock.method(repo,'settingsByPrefix',(prefix,...args)=>{reads.push(prefix);return settingsByPrefix(prefix,...args)});
 assert.equal(service.rollbackMigration().state,'rolled_back');
 assert.equal(reads.filter(prefix=>prefix==='plan-center:run:').length,1);
 assert.deepEqual(repo.get('plans','old-a'),oldPlanA);
 assert.deepEqual(repo.get('plans','old-b'),oldPlanB);
 assert.deepEqual(repo.get('dailyPlans','old-daily'),oldDaily);
 assert.deepEqual(repo.get('settings',oldProduction.id),oldProduction);
});

test('duplicate production-flow value IDs keep the first owner and leave later source rows untouched',t=>{
 const {repo,service}=fixture(t);
 const first={id:'production-flow:plan:first',value:{id:'same-legacy-id',title:'First',enabled:true}};
 const later={id:'production-flow:plan:later',value:{id:'same-legacy-id',title:'Later',enabled:true}};
 repo.save('settings',first);
 repo.save('settings',later);
 const migration=service.migrateLegacy();
 assert.equal(migration.entries.length,1);
 assert.equal(migration.entries[0].sourceId,first.id);
 assert.equal(repo.get('settings',first.id).value.scheduleOwner,'plan-center');
 assert.deepEqual(repo.get('settings',later.id),later);
 assert.equal(repo.get('settings','plan-center:owner:production-flow:same-legacy-id').value.planId,
  'legacy:production-flow:same-legacy-id');
 assert.equal(service.rollbackMigration().state,'rolled_back');
 assert.deepEqual(repo.get('settings',first.id),first);
 assert.deepEqual(repo.get('settings',later.id),later);
});

test('an unrelated invalid saved plan does not block migrating a valid legacy source',t=>{
 const {repo,service}=fixture(t);
 repo.save('settings',{id:'plan-center:plan:unrelated-invalid',value:{id:'unrelated-invalid',schedule:{kind:'unknown'}}});
 repo.save('settings',{id:'production-flow:plan:valid-source',value:{id:'valid-source',title:'Valid',enabled:false}});
 const migration=service.migrateLegacy();
 assert.equal(migration.entries.length,1);
 assert.equal(migration.entries[0].planId,'legacy:production-flow:valid-source');
 assert.deepEqual(repo.get('settings','plan-center:plan:unrelated-invalid').value,
  {id:'unrelated-invalid',schedule:{kind:'unknown'}});
});
