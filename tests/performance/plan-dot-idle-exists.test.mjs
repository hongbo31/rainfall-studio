import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundled=buildSync({stdin:{contents:`
  export {Studio} from './src/core/studio';
  export {Repository} from './src/core/database';
  export {tickPlanCenter} from './src/core/plan-center-integration';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
new Function('module','exports','require','__dirname',bundled.outputFiles[0].text)(
  module,module.exports,createRequire(import.meta.url),process.cwd());
const {Studio,Repository,tickPlanCenter}=module.exports;
const p95=times=>[...times].sort((a,b)=>a-b)[Math.ceil(times.length*0.95)-1];

test('idle Plan Center skips full DOT history when 10k associations exist but no request/configuration',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const studio=new Studio(root,'production');
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  const insert=studio.repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
  studio.repo.transaction(()=>{
    for(let ordinal=0;ordinal<10_000;ordinal++){
      const id=`plan-dot:association:historical-${String(ordinal).padStart(5,'0')}`;
      insert.run(id,JSON.stringify({id,association:{requestId:`historical-${ordinal}`,requestHash:'a'.repeat(64),
        planId:'old-plan',runId:'old-run',itemId:'old-item',candidateId:'old-candidate',draftId:'old-draft',
        externalItemId:'old-external',revision:1,channelId:'old-channel',artistRef:'old-artist',
        protocolVersion:2,status:'attached',late:false,receivedAt:'2026-12-01T00:00:00.000Z'}}));
    }
  });
  const explain=studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM settings
    WHERE id GLOB 'plan-dot:request:*' LIMIT 1`).all();
  assert.match(explain.map(row=>row.detail).join(' '),/INDEX.*id|sqlite_autoindex_settings/i);
  const times=[];
  for(let sample=0;sample<30;sample++){
    const started=performance.now();
    assert.equal(studio.repo.hasPlanDotRequests(),false);
    times.push(performance.now()-started);
  }
  assert.ok(p95(times)<50);
  let broadReads=0;
  const original=studio.repo.settingsByPrefix.bind(studio.repo);
  t.mock.method(studio.repo,'settingsByPrefix',(prefix,...rest)=>{
    if(prefix==='plan-dot:request:'||prefix==='plan-dot:association:')broadReads++;
    return original(prefix,...rest);
  });
  tickPlanCenter(studio);
  assert.equal(broadReads,0);
  t.diagnostic(`10k historical associations: DOT request-exists P95 ${p95(times).toFixed(2)}ms; idle broad reads ${broadReads}`);
});

test('configured idle DOT and an old request still enter receipt reconciliation',t=>{
  const roots=[];
  const make=()=>{
    const root=createPerformanceFixture('rainfall-perf-fixture-');
    const studio=new Studio(root,'production');
    roots.push({root,studio});
    return studio;
  };
  t.after(()=>{for(const {root,studio} of roots){studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)}});
  const configured=make();
  configured.repo.save('settings',{id:'inbox-bridge',enabled:false});
  t.mock.method(configured.repo,'hasPlanDotRequests',()=>{throw Error('configured branch should short-circuit')});
  tickPlanCenter(configured);
  assert.ok(configured.repo.maybe('settings','plan-dot:status'),
    'even a disabled configuration keeps the historical reconciliation branch');

  const old=make();
  const requestId='oldrequest1';
  const body={requestVersion:2,requestId,requestHash:'a'.repeat(64),planId:'old-plan',planRevision:1,
    runId:'old-run',itemId:'old-item',ordinal:1,profileIdentity:'A',channelId:'old-channel',
    workspaceId:'old-workspace',workspaceRef:'old-workspace-ref',artistId:'old-artist',artistRef:'A',
    expectedExternalItemId:'oldexternal1',revision:1,outputs:{lyrics:true,cover:true,music:true},
    brief:{title:'Old request',theme:'',styleTemplate:''},createdAt:'2026-12-01T00:00:00.000Z',
    expiresAt:'2026-12-08T00:00:00.000Z'};
  old.repo.save('settings',{id:`plan-dot:request:${requestId}`,request:body});
  assert.equal(old.repo.hasPlanDotRequests(),true);
  tickPlanCenter(old);
  assert.equal(old.repo.maybe('settings','plan-dot:status')?.blockers?.[0]?.reason,
    'DOT_REQUEST_OWNER_MISSING','old requests must remain eligible for late receipt reconciliation');
});

test('primary-key existence probe is independent of additive index migration',t=>{
  const repo=new Repository(':memory:');
  t.after(()=>repo.close());
  const id='plan-dot:request:historical';
  assert.equal(repo.hasPlanDotRequests(),false);
  repo.save('settings',{id,request:{requestId:'historical'}});
  repo.deferredIndexes.add('settings_plan_dot_request_external_idx');
  assert.equal(repo.hasPlanDotRequests(),true);
  repo.db.prepare('DELETE FROM settings WHERE id=?').run(id);
  assert.equal(repo.hasPlanDotRequests(),false);
});
