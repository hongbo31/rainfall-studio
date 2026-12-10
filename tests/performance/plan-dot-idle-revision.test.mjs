import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import test,{after} from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundled=buildSync({stdin:{contents:`
  export {Studio} from './src/core/studio';
  export {Repository} from './src/core/database';
  export {tickPlanCenter} from './src/core/plan-center-integration';
  export {InboxController} from './src/core/inbox/controller';
  export {inboxHash} from './src/core/inbox/service';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const helpersRoot=createPerformanceFixture('rainfall-perf-fixture-');
fs.copyFileSync(path.join(process.cwd(),'src/core/inbox/dot-rename-exclusive.ps1'),
  path.join(helpersRoot,'dot-rename-exclusive.ps1'));
after(()=>assert.equal(removePerformanceFixture(helpersRoot,'rainfall-perf-fixture-'),true));
const module={exports:{}};
new Function('module','exports','require','__dirname',bundled.outputFiles[0].text)(
  module,module.exports,createRequire(import.meta.url),helpersRoot);
const {Studio,Repository,tickPlanCenter,InboxController,inboxHash}=module.exports;
const p95=times=>[...times].sort((a,b)=>a-b)[Math.ceil(times.length*0.95)-1];

function fixture(t){
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  let clock=Date.parse('2026-12-08T00:00:00.000Z');
  const studio=new Studio(root,'production',{now:()=>new Date(clock)});
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  t.mock.method(Date,'now',()=>clock);
  return {root,studio,advance:ms=>{clock+=ms},now:()=>clock};
}
function request(index,expiresAt){
  const body={requestVersion:2,requestId:`historical-${index}`,planId:'old-plan',planRevision:1,
    runId:'old-run',itemId:'old-item',ordinal:1,profileIdentity:'A',channelId:'fixture-dot',
    workspaceId:'isolated-workspace',workspaceRef:'fixture-workspace',artistId:'old-artist',artistRef:'A',
    expectedExternalItemId:`historical-item-${index}`,revision:1,
    outputs:{lyrics:true,cover:true,music:true},brief:{title:'Old request',theme:'',styleTemplate:''},
    createdAt:'2026-12-01T00:00:00.000Z',expiresAt};
  return {...body,requestHash:inboxHash(body)};
}
function association(r){return {requestId:r.requestId,requestHash:r.requestHash,planId:r.planId,runId:r.runId,
  itemId:r.itemId,candidateId:`missing-candidate-${r.requestId}`,draftId:'old-draft',
  externalItemId:r.expectedExternalItemId,revision:1,channelId:r.channelId,artistRef:r.artistRef,
  protocolVersion:2,status:'late',late:true,receivedAt:'2026-12-02T00:00:00.000Z'};}
function seed(studio,count,expiresAt){
  const insert=studio.repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
  studio.repo.transaction(()=>{
    for(let index=0;index<count;index++){
      const r=request(index,expiresAt),a=association(r);
      for(const [id,value] of [[`plan-dot:request:${r.requestId}`,{request:r}],
        [`plan-dot:association:${r.requestId}`,{association:a}]])insert.run(id,JSON.stringify({id,...value}));
    }
  });
}
function countBroadReads(t,studio){
  let count=0;
  const original=studio.repo.settingsByPrefix.bind(studio.repo);
  t.mock.method(studio.repo,'settingsByPrefix',(prefix,...args)=>{
    if(prefix==='plan-dot:request:'||prefix==='plan-dot:association:')count++;
    return original(prefix,...args);
  });
  return ()=>count;
}

test('10k settled DOT requests do not rescan unchanged history; local and external writes invalidate',t=>{
  const x=fixture(t);
  seed(x.studio,10_000,'2027-01-01T00:00:00.000Z');
  const reads=countBroadReads(t,x.studio);
  tickPlanCenter(x.studio);
  const initial=reads();
  assert.ok(initial>0,'first idle check reconciles historical requests');
  const times=[];
  for(let sample=0;sample<30;sample++){
    x.advance(3_001);
    const started=performance.now();
    tickPlanCenter(x.studio);
    times.push(performance.now()-started);
  }
  assert.equal(reads(),initial,'unchanged idle ticks must not parse historical requests or associations');
  assert.ok(p95(times)<50,`unchanged 10k-request tick P95 ${p95(times).toFixed(2)}ms`);

  x.studio.repo.save('textCandidates',{id:'missing-candidate-historical-0',itemKey:'late-candidate',
    externalItemId:'historical-item-0',externalRevision:1,artistId:'old-artist',artistRef:'A',
    source:{verification:'local_channel',channelId:'fixture-dot',workspaceId:'isolated-workspace',
      workspaceRef:'fixture-workspace',artistRef:'A'},
    cover:{assetId:'late-cover',sha256:'b'.repeat(64)},isCurrent:true,lineageState:'complete'});
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.ok(reads()>initial,'a same-connection candidate write must run full reconciliation');
  assert.equal(x.studio.repo.maybe('settings','plan-dot:association:historical-0')?.association?.coverAssetId,
    'late-cover','a late cover still appends to an existing association');
  const afterCandidate=reads();
  const other=new Repository(x.studio.repo.filename);
  try{other.save('settings',{id:'inbox-channel',revision:1,enabled:false});}
  finally{other.close();}
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.ok(reads()>afterCandidate,'an external-connection configuration write must run full reconciliation');
  const afterExternal=reads();
  x.studio.repo.save('settings',{id:'plan-center:run:old-run',value:{id:'old-run',state:'stopped'}});
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.ok(reads()>afterExternal,'a run-state write must run full reconciliation');
  t.diagnostic(`10k settled DOT requests: idle tick P95 ${p95(times).toFixed(2)}ms; 30 unchanged polls, 0 full rescans`);
});

test('expiry forces reconciliation and active DOT runs still sync on every tick',t=>{
  const x=fixture(t);
  seed(x.studio,1,'2026-12-08T00:00:06.000Z');
  const reads=countBroadReads(t,x.studio);
  tickPlanCenter(x.studio);
  const initial=reads();
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.equal(reads(),initial);
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.ok(reads()>initial,'the first future request expiry must invalidate the snapshot');

  const artistId='00000000-0000-4000-8000-000000000001';
  x.studio.repo.save('artists',{id:artistId,name:'Fixture'});
  const center=x.studio.planCenterService();
  const id='00000000-0000-4000-8000-000000000002';
  const plan=center.save({expectedRevision:null,plan:{id,title:'DOT fixture',artistId,enabled:false,
    schedule:{kind:'daily',localTime:'09:00'},count:1,theme:'fixture',material:{source:'dot',channel:'fixture-dot',identity:'A'},
    text:{},music:{route:'manual'}}});
  const preview=center.preview({id});
  center.run({id,expectedRevision:plan.revision,summaryHash:preview.summaryHash,
    requestId:'00000000-0000-4000-8000-000000000003',source:'manual'});
  const beforeActive=reads();
  tickPlanCenter(x.studio);
  const afterFirst=reads();
  tickPlanCenter(x.studio);
  assert.ok(afterFirst>beforeActive&&reads()>afterFirst,'live DOT runs keep second-by-second synchronization');
});

test('missing bridge projection file and blocked bridge state keep retrying',t=>{
  const x=fixture(t),bridgeRoot=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(bridgeRoot,'rainfall-perf-fixture-'),true));
  const artistId='00000000-0000-4000-8000-000000000001';
  x.studio.repo.save('settings',{id:'inbox-channel',revision:1,enabled:true,
    channel:{id:'fixture-dot',workspaceId:'isolated-workspace',workspaceRef:'fixture-workspace',artistRefs:{A:artistId},seriesRefs:{}}});
  for(const child of ['incoming','receipts'])fs.mkdirSync(path.join(bridgeRoot,child),{recursive:true});
  new InboxController(x.studio.repo,path.join(x.root,'production','inbox-v1'))
    .configureBridge({projectRoot:bridgeRoot,expectedRevision:0},'authorized-local-setup');
  seed(x.studio,1,'2027-01-01T00:00:00.000Z');
  const reads=countBroadReads(t,x.studio);
  tickPlanCenter(x.studio);
  const projected=x.studio.repo.maybe('settings','plan-dot:bridge-projection')?.projection;
  assert.ok(projected?.file&&fs.existsSync(projected.file),`valid bridge must publish a file: ${JSON.stringify(projected)}`);
  const initial=reads();
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.equal(reads(),initial);
  fs.unlinkSync(projected.file);
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.ok(reads()>initial,'missing bridge file forces synchronization and recreation');
  assert.ok(fs.existsSync(projected.file));

  const saved=x.studio.repo.get('settings','inbox-bridge');
  x.studio.repo.save('settings',{...saved,source:'untrusted-claim'});
  x.advance(3_001);tickPlanCenter(x.studio);
  const blockedReads=reads();
  assert.equal(x.studio.repo.maybe('settings','plan-dot:bridge-projection')?.projection?.state,'blocked');
  x.advance(3_001);tickPlanCenter(x.studio);
  assert.ok(reads()>blockedReads,'blocked bridge must keep retrying even without a database change');
});
