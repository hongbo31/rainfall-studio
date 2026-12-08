import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {compileFunction} from 'node:vm';
import test from 'node:test';
import {buildSync} from 'esbuild';

const bundled=buildSync({stdin:{contents:`
  export {Repository} from './src/core/database';
  export {ProductionFlowService} from './src/core/production-flow';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
compileFunction(bundled.outputFiles[0].text,['module','exports','require','__dirname'])(
  module,module.exports,createRequire(import.meta.url),process.cwd());
const {Repository,ProductionFlowService}=module.exports;
const indexName='settings_production_flow_runnable_run_idx';
const percentile=(times,fraction)=>[...times].sort((a,b)=>a-b)[Math.ceil(times.length*fraction)-1];
const p95=times=>percentile(times,0.95);

test('production tick reads only ready/waiting runs among 10k historical runs',t=>{
  const repo=new Repository(':memory:');
  t.after(()=>repo.close());
  repo.transaction(()=>{
    const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
    for(let ordinal=0;ordinal<10_000;ordinal++){
      const id=`production-flow:run:historical-${String(ordinal).padStart(5,'0')}`;
      insert.run(id,JSON.stringify({id,value:{id:`historical-${ordinal}`,state:'completed'}}));
    }
    for(const [id,state] of [['ready','ready'],['blocked','blocked'],['waiting','waiting']])repo.save('settings',{
      id:`production-flow:run:${id}`,value:{id,state},
    });
  });
  const original=repo.settingsByPrefix('production-flow:run:').map(row=>row.value)
    .filter(run=>['ready','waiting'].includes(run.state));
  assert.deepEqual(original.map(run=>run.id),['ready','waiting']);
  const explain=repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${indexName}
    WHERE id GLOB 'production-flow:run:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.state') END IN ('ready','waiting')
    ORDER BY rowid`).all();
  assert.match(explain.map(row=>row.detail).join(' '),new RegExp(indexName));

  let broadRunReads=0,broadOccurrenceReads=0;
  const prefixRead=repo.settingsByPrefix.bind(repo);
  t.mock.method(repo,'settingsByPrefix',(prefix,...rest)=>{
    if(prefix==='production-flow:run:')broadRunReads++;
    if(prefix==='production-flow:occurrence:')broadOccurrenceReads++;
    return prefixRead(prefix,...rest);
  });
  const processed=[];
  const flow=new ProductionFlowService(repo);
  flow.next=({id})=>{processed.push(id)};
  assert.equal(flow.tick(),undefined);
  assert.deepEqual(processed,original.map(run=>run.id));
  assert.equal(broadRunReads,0);
  assert.equal(broadOccurrenceReads,0);

  const legacy=[],scoped=[],ticks=[];
  for(let sample=0;sample<30;sample++){
    let started=performance.now();
    prefixRead('production-flow:run:').filter(row=>['ready','waiting'].includes(row.value.state));
    legacy.push(performance.now()-started);
    started=performance.now();
    repo.productionFlowRunnableRuns();
    scoped.push(performance.now()-started);
    started=performance.now();
    flow.tick();
    ticks.push(performance.now()-started);
  }
  t.diagnostic(`10k historical runs: full P95 ${p95(legacy).toFixed(2)}ms; runnable P95 ${p95(scoped).toFixed(2)}ms; tick P95/P99 ${p95(ticks).toFixed(2)}/${percentile(ticks,0.99).toFixed(2)}ms`);
  assert.equal(broadRunReads,0);
  assert.equal(broadOccurrenceReads,0);
  assert.ok(p95(scoped)<p95(legacy));
  assert.ok(p95(scoped)<50);
  assert.ok(p95(ticks)<50);
  assert.ok(percentile(ticks,0.99)<100);

  repo.save('settings',{id:'production-flow:run:ready',value:{id:'ready',state:'completed'}});
  repo.save('settings',{id:'production-flow:run:new',value:{id:'new',state:'ready'}});
  assert.deepEqual(repo.productionFlowRunnableRuns().map(row=>row.value.id),['waiting','new']);

  // A large existing library may defer the additive index until its background migration completes.
  repo.db.exec(`DROP INDEX ${indexName}`);
  repo.deferredIndexes.add(indexName);
  assert.deepEqual(repo.productionFlowRunnableRuns().map(row=>row.value.id),['waiting','new']);
});
