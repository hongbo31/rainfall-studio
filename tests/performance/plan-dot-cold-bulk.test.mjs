import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundled=buildSync({stdin:{contents:`
  export {Studio} from './src/core/studio';
  export {syncPlanDot} from './src/core/plan-center-dot';
  export {inboxHash} from './src/core/inbox/service';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
new Function('module','exports','require','__dirname',bundled.outputFiles[0].text)(
 module,module.exports,createRequire(import.meta.url),process.cwd());
const {Studio,syncPlanDot,inboxHash}=module.exports;

function fixture(t){
 const root=createPerformanceFixture('rainfall-perf-fixture-');
 const studio=new Studio(root,'simulation',{now:()=>new Date('2026-12-08T00:00:00.000Z')});
 t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
 return studio;
}
function request(index){
 const body={requestVersion:2,requestId:`historical-${index}`,planId:'old-plan',planRevision:1,
  runId:'old-run',itemId:'old-item',ordinal:1,profileIdentity:'A',channelId:'fixture-dot',
  workspaceId:'isolated-workspace',workspaceRef:'fixture-workspace',artistId:'old-artist',artistRef:'A',
  expectedExternalItemId:`historical-item-${index}`,revision:1,
  outputs:{lyrics:true,cover:true,music:true},brief:{title:'Old request',theme:'',styleTemplate:''},
  createdAt:'2026-12-01T00:00:00.000Z',expiresAt:'2027-01-01T00:00:00.000Z'};
 return {...body,requestHash:inboxHash(body)};
}
function association(r){return {requestId:r.requestId,requestHash:r.requestHash,planId:r.planId,runId:r.runId,
 itemId:r.itemId,candidateId:`missing-candidate-${r.requestId}`,draftId:'old-draft',
 externalItemId:r.expectedExternalItemId,revision:1,channelId:r.channelId,artistRef:r.artistRef,
 protocolVersion:2,status:'late',late:true,receivedAt:'2026-12-02T00:00:00.000Z'};}
function seed(studio,count){
 const insert=studio.repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
 studio.repo.transaction(()=>{
  for(let index=0;index<count;index++){
   const r=request(index),a=association(r);
   for(const [id,value] of [[`plan-dot:request:${r.requestId}`,{request:r}],
    [`plan-dot:association:${r.requestId}`,{association:a}]])insert.run(id,JSON.stringify({id,...value}));
  }
 });
}
function candidate(r,overrides={}){return {id:`missing-candidate-${r.requestId}`,itemKey:`late-candidate-${r.requestId}`,
 externalItemId:r.expectedExternalItemId,externalRevision:r.revision,artistId:r.artistId,artistRef:r.artistRef,
 source:{verification:'local_channel',channelId:r.channelId,workspaceId:r.workspaceId,
  workspaceRef:r.workspaceRef,artistRef:r.artistRef},
 cover:{assetId:'late-cover',sha256:'b'.repeat(64)},isCurrent:true,lineageState:'complete',...overrides};}

test('10k settled associations use one candidate batch and no per-ID misses',t=>{
 const studio=fixture(t);seed(studio,10_000);
 let candidateGets=0,candidateBatches=0,requestedIds=0;
 const get=studio.repo.get.bind(studio.repo),byIds=studio.repo.byIds.bind(studio.repo);
 t.mock.method(studio.repo,'get',(table,...args)=>{if(table==='textCandidates')candidateGets++;return get(table,...args)});
 t.mock.method(studio.repo,'byIds',(table,ids)=>{if(table==='textCandidates'){candidateBatches++;requestedIds+=ids.length}return byIds(table,ids)});
 const start=performance.now(),result=syncPlanDot(studio),elapsed=performance.now()-start;
 assert.equal(result.requests.length,10_000);
 assert.equal(result.associations.length,10_000);
 assert.equal(candidateGets,0,'missing candidate IDs must not make individual repository reads');
 assert.equal(candidateBatches,1);
 assert.equal(requestedIds,10_000);
 assert.ok(elapsed<10_000,`cold 10k DOT sync took ${elapsed.toFixed(0)} ms`);
 t.diagnostic(`cold 10k DOT sync ${elapsed.toFixed(0)} ms, 1 candidate batch, 0 per-ID reads`);
});

test('late exact cover appends once; wrong identity or revision never changes settled association',t=>{
 const studio=fixture(t);seed(studio,3);
 const one=request(0),wrongIdentity=request(1),wrongRevision=request(2);
 studio.repo.save('textCandidates',candidate(one));
 studio.repo.save('textCandidates',candidate(wrongIdentity,{artistId:'other-artist'}));
 studio.repo.save('textCandidates',candidate(wrongRevision,{externalRevision:2}));
 syncPlanDot(studio);
 const saved=index=>studio.repo.get('settings',`plan-dot:association:historical-${index}`).association;
 const first=saved(0);
 assert.equal(first.coverAssetId,'late-cover');
 assert.equal(first.coverSha256,'b'.repeat(64));
 assert.equal(first.status,'late');
 assert.equal(saved(1).coverAssetId,undefined);
 assert.equal(saved(2).coverAssetId,undefined);
 studio.repo.save('textCandidates',candidate(one,{cover:{assetId:'different-cover',sha256:'c'.repeat(64)}}));
 syncPlanDot(studio);
 assert.deepEqual(saved(0),first,'an existing exact cover is append-only');
});
