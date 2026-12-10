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
const indexName='settings_production_flow_enabled_plan_idx';
const p95=times=>[...times].sort((a,b)=>a-b)[Math.ceil(times.length*0.95)-1];

test('production tick prefilters 10k disabled plans while retaining legacy truthy enabled semantics',t=>{
  const repo=new Repository(':memory:');
  t.after(()=>repo.close());
  const make=(id,enabled,extra={})=>({id,enabled,revision:1,authorizationRevision:1,
    inboxEvaluation:true,artistId:id,...extra});
  repo.transaction(()=>{
    const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
    for(let ordinal=0;ordinal<10_000;ordinal++){
      const id=`disabled-${String(ordinal).padStart(5,'0')}`;
      insert.run(`production-flow:plan:${id}`,JSON.stringify({id:`production-flow:plan:${id}`,
        value:make(id,false)}));
    }
    for(const [id,enabled,extra] of [
      ['boolean',true],['string','false'],['number',2],['fraction',0.5],['array',[]],['object',{}],
      ['zero',0],['empty',''],['null',null],['unauthorized',true,{authorizationRevision:0}],
      ['managed',true,{managedByPlanCenter:true}],['owned',true],
    ]){
      insert.run(`production-flow:plan:${id}`,JSON.stringify({id:`production-flow:plan:${id}`,
        value:make(id,enabled,extra)}));
    }
    repo.save('settings',{id:'plan-center:owner:production-flow:owned',value:{id:'owned'}});
  });

  const full=repo.settingsByPrefix('production-flow:plan:').map(row=>row.value);
  const legacyPrefilter=full.filter(plan=>plan.enabled).map(plan=>plan.id);
  const scoped=repo.productionFlowEnabledPlans().map(row=>row.value.id);
  assert.deepEqual(scoped,legacyPrefilter,'SQL prefilter must include all JS-truthy legacy values in row order');
  assert.deepEqual(scoped,['boolean','string','number','fraction','array','object','unauthorized','managed','owned']);
  const predicate=`id GLOB 'production-flow:plan:*' AND CASE WHEN json_valid(data) THEN (
    json_type(data, '$.value.enabled') IN ('true','array','object')
    OR (json_type(data, '$.value.enabled') IN ('integer','real') AND json_extract(data, '$.value.enabled')<>0)
    OR (json_type(data, '$.value.enabled')='text' AND json_extract(data, '$.value.enabled')<>'')
  ) END`;
  const explain=repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY ${indexName}
    WHERE ${predicate} ORDER BY rowid`).all();
  assert.match(explain.map(row=>row.detail).join(' '),new RegExp(indexName));

  let broadPlanReads=0;
  const originalPrefix=repo.settingsByPrefix.bind(repo);
  t.mock.method(repo,'settingsByPrefix',(prefix,...rest)=>{
    if(prefix==='production-flow:plan:')broadPlanReads++;
    return originalPrefix(prefix,...rest);
  });
  const seen=[];
  t.mock.method(repo,'textCandidatesReadyForInboxEvaluation',artistId=>{seen.push(artistId);return []});
  const flow=new ProductionFlowService(repo);
  flow.tick();
  assert.deepEqual(seen,['boolean','string','number','fraction','array','object']);
  assert.equal(broadPlanReads,0);

  const fullTimes=[],scopedTimes=[],tickTimes=[];
  for(let sample=0;sample<30;sample++){
    let start=performance.now();
    originalPrefix('production-flow:plan:').filter(plan=>plan.value.enabled);
    fullTimes.push(performance.now()-start);
    start=performance.now();
    repo.productionFlowEnabledPlans();
    scopedTimes.push(performance.now()-start);
    start=performance.now();
    flow.tick();
    tickTimes.push(performance.now()-start);
  }
  assert.equal(broadPlanReads,0);
  assert.ok(p95(scopedTimes)<p95(fullTimes));
  assert.ok(p95(scopedTimes)<50);
  assert.ok(p95(tickTimes)<50);
  t.diagnostic(`10k disabled plans: full P95 ${p95(fullTimes).toFixed(2)}ms; enabled P95 ${p95(scopedTimes).toFixed(2)}ms; tick P95 ${p95(tickTimes).toFixed(2)}ms`);

  repo.save('settings',{id:'production-flow:plan:boolean',value:make('boolean',false)});
  repo.save('settings',{id:'production-flow:plan:disabled-00000',value:make('disabled-00000','0')});
  const expected=['disabled-00000','string','number','fraction','array','object','unauthorized','managed','owned'];
  assert.deepEqual(repo.productionFlowEnabledPlans().map(row=>row.value.id),expected);
  seen.length=0;
  flow.tick();
  assert.deepEqual(seen,['disabled-00000','string','number','fraction','array','object']);

  repo.db.exec(`DROP INDEX ${indexName}`);
  repo.deferredIndexes.add(indexName);
  assert.deepEqual(repo.productionFlowEnabledPlans().map(row=>row.value.id),expected,
    'an old library awaiting background index migration must preserve the same candidates');
});
