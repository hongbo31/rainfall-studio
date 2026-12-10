import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import test,{after} from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundled=buildSync({stdin:{contents:`
  export {Repository} from './src/core/database';
  export {projectPlanDotBridgeRequests} from './src/core/inbox/plan-dot-bridge';
  export {inboxHash} from './src/core/inbox/service';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const helpersRoot=createPerformanceFixture('rainfall-perf-fixture-');
fs.copyFileSync(path.join(process.cwd(),'src/core/inbox/dot-rename-exclusive.ps1'),
  path.join(helpersRoot,'dot-rename-exclusive.ps1'));
after(()=>assert.equal(removePerformanceFixture(helpersRoot,'rainfall-perf-fixture-'),true));
const module={exports:{}};
new Function('module','exports','require','__dirname',bundled.outputFiles[0].text)(
  module,module.exports,createRequire(import.meta.url),helpersRoot);
const {Repository,projectPlanDotBridgeRequests,inboxHash}=module.exports;
const now=new Date('2026-12-08T00:00:00.000Z');

function fixture(t){
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const bridgeRoot=createPerformanceFixture('rainfall-perf-fixture-');
  const inboxRoot=path.join(root,'production','inbox-v1');
  for(const folder of [inboxRoot,path.join(bridgeRoot,'incoming'),path.join(bridgeRoot,'receipts')])
    fs.mkdirSync(folder,{recursive:true});
  const querySamples=[];
  const repo=new Repository(path.join(root,'isolated.sqlite'),sample=>querySamples.push(sample));
  repo.save('settings',{id:'inbox-channel',revision:1,enabled:true,
    channel:{id:'fixture-dot',workspaceId:'isolated-workspace',workspaceRef:'fixture-workspace',artistRefs:{},seriesRefs:{}}});
  repo.save('settings',{id:'inbox-bridge',revision:1,enabled:true,source:'authorized-local-setup',projectRoot:bridgeRoot});
  t.after(()=>{
    repo.close();
    assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true);
    assert.equal(removePerformanceFixture(bridgeRoot,'rainfall-perf-fixture-'),true);
  });
  return {repo,inboxRoot,querySamples};
}
function request(index){
  const body={requestVersion:2,requestId:`historical-${index}`,planId:'old-plan',planRevision:1,
    runId:`old-run-${index}`,itemId:'old-item',ordinal:1,profileIdentity:'A',channelId:'fixture-dot',
    workspaceId:'isolated-workspace',workspaceRef:'fixture-workspace',artistId:'old-artist',artistRef:'A',
    expectedExternalItemId:`historical-item-${index}`,revision:1,
    outputs:{lyrics:true,cover:true,music:true},brief:{title:'Old request',theme:'',styleTemplate:''},
    createdAt:'2026-12-01T00:00:00.000Z',expiresAt:'2027-01-01T00:00:00.000Z'};
  return {...body,requestHash:inboxHash(body)};
}
function association(r){return {requestId:r.requestId,requestHash:r.requestHash,planId:r.planId,runId:r.runId,
  itemId:r.itemId,candidateId:`missing-${r.requestId}`,draftId:'old-draft',externalItemId:r.expectedExternalItemId,
  revision:1,channelId:r.channelId,artistRef:r.artistRef,protocolVersion:2,status:'late',late:true,
  receivedAt:'2026-12-02T00:00:00.000Z'};}
function seed(repo,count,{withAssociations=false,withRuns=false}={}){
  const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
  repo.transaction(()=>{
    for(let index=0;index<count;index++){
      const r=request(index);
      const rows=[{id:`plan-dot:request:${r.requestId}`,request:r}];
      if(withAssociations)rows.push({id:`plan-dot:association:${r.requestId}`,association:association(r)});
      if(withRuns)rows.push({id:`plan-center:run:${r.runId}`,
        value:{state:index%5===0?'stopped':index%5===1?'completed':'running',stopRequested:index%5===2}});
      for(const row of rows)insert.run(row.id,JSON.stringify(row));
    }
  });
}
function measuredProjection(t,repo,inboxRoot,querySamples,{failBatch=false}={}){
  let runLookups=0,batchCalls=0;
  const maybe=repo.maybe.bind(repo),batch=repo.planDotRunSettingsByIds.bind(repo);
  t.mock.method(repo,'maybe',(table,id)=>{
    if(table==='settings'&&id.startsWith('plan-center:run:'))runLookups++;
    return maybe(table,id);
  });
  t.mock.method(repo,'planDotRunSettingsByIds',ids=>{
    batchCalls++;
    if(failBatch)throw Error('SQLITE_BATCH_UNAVAILABLE');
    return batch(ids);
  });
  const started=performance.now(),result=projectPlanDotBridgeRequests(repo,inboxRoot,now);
  const elapsedMs=performance.now()-started;
  const samples=querySamples.filter(sample=>sample.name==='plan-dot.run-settings-by-ids');
  return {result,runLookups,batchCalls,elapsedMs,samples};
}

test('active bridge projects 1k mixed run states with bounded run lookups',t=>{
  const x=fixture(t);seed(x.repo,1_000,{withAssociations:true,withRuns:true});
  const output=measuredProjection(t,x.repo,x.inboxRoot,x.querySamples);
  assert.equal(output.result.state,'projected',JSON.stringify(output.result));
  const body=JSON.parse(fs.readFileSync(output.result.file));
  assert.equal(body.requests.length,1_000);
  assert.deepEqual(body.requestStates.slice(0,5).map(row=>row.state),
    ['stopped','terminal','stopped','consumed','consumed']);
  t.diagnostic(`active 1k: ${output.elapsedMs.toFixed(1)}ms, ${output.runLookups} point run reads, ${output.batchCalls} batches`);
  assert.equal(output.runLookups,0,'run status must use the batch lookup');
  assert.equal(output.batchCalls,1,'one batch must cover unique run IDs');
  assert.equal(output.samples.length,1,'one Repository query sample must cover the batch');
  assert.equal(output.samples[0].rows,1_000);
  assert.ok(output.samples[0].sqlMs>=0&&output.samples[0].jsonMs>=0);
});

test('active bridge enforces the 8 MiB manifest cap without per-request run SQL',t=>{
  const x=fixture(t);seed(x.repo,10_000,{withAssociations:true});
  x.repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)').run('plan-center:run:old-run-0','{corrupt');
  const output=measuredProjection(t,x.repo,x.inboxRoot,x.querySamples);
  assert.equal(output.result.state,'blocked');
  assert.equal(output.result.reason,'DOT_BRIDGE_REQUEST_LIMIT');
  t.diagnostic(`active 10k over limit: ${output.elapsedMs.toFixed(1)}ms, ${output.runLookups} point run reads, ${output.batchCalls} batches`);
  assert.equal(output.runLookups,0,'over-limit projection must not issue per-request run SQL');
  assert.equal(output.batchCalls,1);
  assert.equal(output.samples.length,1);
  assert.equal(output.samples[0].rows,1,'the damaged row is included in SQL row telemetry');
});

test('corrupt run JSON retains missing-run terminal status and healthy run states',t=>{
  const x=fixture(t);seed(x.repo,4,{withAssociations:true,withRuns:true});
  x.repo.db.prepare('UPDATE settings SET data=? WHERE id=?').run('{corrupt','plan-center:run:old-run-0');
  const output=measuredProjection(t,x.repo,x.inboxRoot,x.querySamples);
  assert.equal(output.result.state,'projected',JSON.stringify(output.result));
  const body=JSON.parse(fs.readFileSync(output.result.file));
  assert.deepEqual(body.requestStates.map(row=>row.state),['terminal','terminal','stopped','consumed']);
  assert.equal(output.batchCalls,1);
  assert.equal(output.runLookups,0,'one damaged row must not cause point reads of healthy rows');
  assert.equal(output.samples.length,1);
  assert.equal(output.samples[0].rows,4);
});

test('run state follows SQLite key when stored JSON ids are swapped or mismatched',t=>{
  const x=fixture(t);seed(x.repo,3,{withAssociations:true,withRuns:true});
  const update=x.repo.db.prepare('UPDATE settings SET data=? WHERE id=?');
  update.run(JSON.stringify({id:'plan-center:run:old-run-1',value:{state:'stopped'}}),
    'plan-center:run:old-run-0');
  update.run(JSON.stringify({id:'plan-center:run:old-run-0',value:{state:'completed'}}),
    'plan-center:run:old-run-1');
  update.run(JSON.stringify({id:'unrelated-json-id',value:{state:'running'}}),
    'plan-center:run:old-run-2');
  const output=measuredProjection(t,x.repo,x.inboxRoot,x.querySamples);
  assert.equal(output.result.state,'projected',JSON.stringify(output.result));
  const body=JSON.parse(fs.readFileSync(output.result.file));
  assert.deepEqual(body.requestStates.map(row=>row.state),['stopped','terminal','consumed']);
  assert.equal(output.batchCalls,1);
  assert.equal(output.runLookups,0);
  assert.equal(output.samples.length,1);
  assert.equal(output.samples[0].rows,3);
});

test('a failed batch SQL retains the original point-read fallback',t=>{
  const x=fixture(t);seed(x.repo,4,{withAssociations:true,withRuns:true});
  const output=measuredProjection(t,x.repo,x.inboxRoot,x.querySamples,{failBatch:true});
  assert.equal(output.result.state,'projected',JSON.stringify(output.result));
  const body=JSON.parse(fs.readFileSync(output.result.file));
  assert.deepEqual(body.requestStates.map(row=>row.state),['stopped','terminal','stopped','consumed']);
  assert.equal(output.batchCalls,1);
  assert.equal(output.runLookups,4);
});
