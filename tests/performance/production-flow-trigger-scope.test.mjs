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
const percentile=(times,fraction)=>[...times].sort((a,b)=>a-b)[Math.ceil(times.length*fraction)-1];
const p95=times=>percentile(times,0.95);
const uuid=number=>`00000000-0000-4000-8000-${number.toString(16).padStart(12,'0')}`;

test('production trigger uses indexed first request and local-day count across 10k historical runs',t=>{
  const repo=new Repository(':memory:');
  t.after(()=>repo.close());
  const planId=uuid(20_000),otherPlanId=uuid(20_001),date='2026-12-03';
  const priorRequest=uuid(20_002),conflictRequest=uuid(20_003),freshRequest=uuid(20_004);
  const prior={id:uuid(20_005),requestId:priorRequest,planId,budgetDate:date,state:'failed'};
  const failed={id:uuid(20_006),requestId:uuid(20_007),planId,budgetDate:date,state:'blocked'};
  const conflict={id:uuid(20_008),requestId:conflictRequest,planId:otherPlanId,budgetDate:date,state:'completed'};
  const plan={id:planId,revision:1,timezone:'Asia/Shanghai',maxRunsPerDay:2,
    artistId:uuid(20_010),managedByPlanCenter:true,inboxEvaluation:false,managedMusic:false};
  repo.transaction(()=>{
    const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
    for(const run of [prior,failed,conflict,{
      id:uuid(20_009),requestId:priorRequest,planId:otherPlanId,budgetDate:date,state:'completed',
    }])insert.run(`production-flow:run:${run.id}`,JSON.stringify({id:`production-flow:run:${run.id}`,value:run}));
    for(let ordinal=0;ordinal<10_000;ordinal++){
      const run={id:uuid(ordinal+1),requestId:uuid(ordinal+1),planId:otherPlanId,
        budgetDate:'2026-12-01',state:'completed'};
      insert.run(`production-flow:run:${run.id}`,JSON.stringify({id:`production-flow:run:${run.id}`,value:run}));
    }
    // SQL must not coerce old numeric fields into the string input domain.
    insert.run('production-flow:run:numeric',JSON.stringify({id:'production-flow:run:numeric',
      value:{id:'numeric',requestId:123,planId:123,budgetDate:date}}));
    repo.save('settings',{id:`production-flow:plan:${planId}`,value:plan});
  });
  const full=repo.settingsByPrefix('production-flow:run:').map(row=>row.value);
  assert.equal(full.find(run=>run.requestId===priorRequest)?.id,prior.id);
  assert.equal(repo.productionFlowRunByRequestId(priorRequest)?.value.id,prior.id,
    'the first rowid must win when an old library has duplicate request IDs');
  assert.equal(repo.productionFlowRunCountForDay(planId,date),
    full.filter(run=>run.planId===planId&&run.budgetDate===date).length);
  assert.equal(repo.productionFlowRunCountForDay(planId,date),2,
    'failed and blocked runs still count toward the daily limit');
  assert.equal(repo.productionFlowRunByRequestId('123'),undefined);
  assert.equal(repo.productionFlowRunCountForDay('123',date),0);
  const requestExpr=`CASE WHEN json_valid(data) AND json_type(data, '$.value.requestId')='text'
    THEN json_extract(data, '$.value.requestId') END`;
  const planExpr=`CASE WHEN json_valid(data) AND json_type(data, '$.value.planId')='text'
    THEN json_extract(data, '$.value.planId') END`;
  const dateExpr=`CASE WHEN json_valid(data) AND json_type(data, '$.value.budgetDate')='text'
    THEN json_extract(data, '$.value.budgetDate') END`;
  const requestExplain=repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_production_flow_run_request_idx
    WHERE id GLOB 'production-flow:run:*' AND ${requestExpr}=? ORDER BY rowid LIMIT 1`).all(priorRequest);
  const dayExplain=repo.db.prepare(`EXPLAIN QUERY PLAN SELECT count(*) FROM settings INDEXED BY settings_production_flow_run_day_idx
    WHERE id GLOB 'production-flow:run:*' AND ${planExpr}=? AND ${dateExpr}=?`).all(planId,date);
  assert.match(requestExplain.map(row=>row.detail).join(' '),/settings_production_flow_run_request_idx/);
  assert.match(dayExplain.map(row=>row.detail).join(' '),/settings_production_flow_run_day_idx/);

  let broadRunReads=0;
  const originalPrefix=repo.settingsByPrefix.bind(repo);
  t.mock.method(repo,'settingsByPrefix',(prefix,...rest)=>{
    if(prefix==='production-flow:run:')broadRunReads++;
    return originalPrefix(prefix,...rest);
  });
  let now=new Date('2026-12-02T16:00:00.000Z');
  const flow=new ProductionFlowService(repo,{now:()=>now});
  assert.equal(flow.trigger({planId,requestId:priorRequest}).id,prior.id,
    'idempotency precedes the daily cap and retains the first matching run');
  assert.throws(()=>flow.trigger({planId,requestId:conflictRequest}),/IDEMPOTENCY_CONFLICT/);
  assert.throws(()=>flow.trigger({planId,requestId:freshRequest}),/DAILY_RUN_LIMIT/);
  assert.equal(broadRunReads,0);

  const legacyRequest=[],indexedRequest=[],legacyDay=[],indexedDay=[];
  for(let sample=0;sample<30;sample++){
    let start=performance.now();
    originalPrefix('production-flow:run:').find(run=>run.value.requestId===priorRequest);
    legacyRequest.push(performance.now()-start);
    start=performance.now();
    repo.productionFlowRunByRequestId(priorRequest);
    indexedRequest.push(performance.now()-start);
    start=performance.now();
    originalPrefix('production-flow:run:').filter(run=>run.value.planId===planId&&run.value.budgetDate===date).length;
    legacyDay.push(performance.now()-start);
    start=performance.now();
    repo.productionFlowRunCountForDay(planId,date);
    indexedDay.push(performance.now()-start);
  }
  assert.equal(broadRunReads,0);
  assert.ok(p95(indexedRequest)<p95(legacyRequest));
  assert.ok(p95(indexedDay)<p95(legacyDay));
  assert.ok(p95(indexedRequest)<50);
  assert.ok(p95(indexedDay)<50);
  t.diagnostic(`10k runs: request P95 ${p95(legacyRequest).toFixed(2)}→${p95(indexedRequest).toFixed(2)}ms; day P95 ${p95(legacyDay).toFixed(2)}→${p95(indexedDay).toFixed(2)}ms`);

  now=new Date('2026-12-03T16:00:00.000Z');
  const next=flow.trigger({planId,requestId:freshRequest});
  assert.equal(next.budgetDate,'2026-12-04','plan timezone still controls the day boundary');
  assert.equal(flow.trigger({planId,requestId:freshRequest}).id,next.id);
  assert.equal(broadRunReads,0);

  for(const name of ['settings_production_flow_run_request_idx','settings_production_flow_run_day_idx']){
    repo.db.exec(`DROP INDEX ${name}`);
    repo.deferredIndexes.add(name);
  }
  assert.equal(repo.productionFlowRunByRequestId(priorRequest)?.value.id,prior.id);
  assert.equal(repo.productionFlowRunCountForDay(planId,date),2);
  assert.equal(flow.trigger({planId,requestId:freshRequest}).id,next.id);
});
