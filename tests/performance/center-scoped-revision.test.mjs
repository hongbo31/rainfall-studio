import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const bundle=buildSync({stdin:{contents:`
  export {Studio} from './src/core/studio';
  export {Repository} from './src/core/database';
  export {validate} from './src/shared/schemas';
`,
  resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
new Function('module','exports','require','__dirname',bundle.outputFiles[0].text)(
  module,module.exports,createRequire(import.meta.url),path.join(process.cwd(),'src','core'));
const {Studio,Repository,validate}=module.exports;
const fixedNow=()=>new Date('2026-12-08T12:00:00.000Z');

test('10k unrelated settings writes do not reread center pages',async t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const studio=new Studio(root,'production',{now:fixedNow});
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  const insert=studio.repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
  studio.repo.transaction(()=>{
    for(let i=0;i<10_000;i++)insert.run(`other-domain:history:${i}`,JSON.stringify({id:`other-domain:history:${i}`,value:i}));
  });
  const calls={plan:0,task:0};
  const load=async scope=>{
    calls[scope]++;
    if(scope==='plan')await studio.call('planCenter.dashboard',{page:1,query:'',pageSize:50});
    else await studio.call('publicationTasks.page',{page:1,pageSize:50,query:'',status:''});
  };
  await load('plan');await load('task');
  let planRevision=studio.snapshotRevision('plan');
  let taskRevision=studio.snapshotRevision('task');
  const started=performance.now();
  for(let i=0;i<30;i++){
    studio.repo.save('settings',{id:`other-domain:tick:${i}`,value:i});
    const planNow=studio.snapshotRevision('plan'),taskNow=studio.snapshotRevision('task');
    if(planNow!==planRevision){planRevision=planNow;await load('plan')}
    if(taskNow!==taskRevision){taskRevision=taskNow;await load('task')}
  }
  t.diagnostic(`unrelated 10k history / 30 writes: plan page calls ${calls.plan}, task page calls ${calls.task}, ${Math.round(performance.now()-started)}ms`);
  assert.deepEqual(calls,{plan:1,task:1});
});

test('scoped revision detects related insert, update, delete, rollback and external writer',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const studio=new Studio(root,'production',{now:fixedNow});
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  const revision=()=>({plan:studio.snapshotRevision('plan'),task:studio.snapshotRevision('task'),
    global:studio.snapshotRevision()});
  const start=revision();
  studio.repo.save('settings',{id:'irrelevant:1',value:1});
  assert.equal(revision().plan,start.plan);
  assert.equal(revision().task,start.task);
  assert.notEqual(revision().global,start.global,'unscoped revision retains existing behavior');

  const beforeTask=revision();
  studio.repo.save('settings',{id:'publication-task:definition:fixture',value:{id:'fixture'}});
  assert.equal(revision().plan,beforeTask.plan);
  assert.notEqual(revision().task,beforeTask.task);
  const beforePlan=revision();
  studio.repo.save('settings',{id:'plan-center:run:fixture',value:{id:'fixture'}});
  assert.notEqual(revision().plan,beforePlan.plan);
  assert.notEqual(revision().task,beforePlan.task);

  const beforeUpdate=revision();
  studio.repo.db.prepare('UPDATE settings SET data=? WHERE id=?').run(
    JSON.stringify({id:'plan-center:run:fixture',value:{id:'fixture',state:'running'}}),'plan-center:run:fixture');
  assert.notEqual(revision().plan,beforeUpdate.plan);
  assert.notEqual(revision().task,beforeUpdate.task);
  const beforeDelete=revision();
  studio.repo.db.prepare('DELETE FROM settings WHERE id=?').run('plan-center:run:fixture');
  assert.notEqual(revision().plan,beforeDelete.plan);
  assert.notEqual(revision().task,beforeDelete.task);

  const beforeArtist=revision();
  studio.repo.save('accountLocalArtists',{id:'local-artist',name:'艺人'});
  assert.notEqual(revision().plan,beforeArtist.plan);
  assert.notEqual(revision().task,beforeArtist.task);
  const beforeRollback=revision();
  try{studio.repo.transaction(()=>{
    studio.repo.save('settings',{id:'plan-center:plan:rolled-back',value:{id:'rolled-back'}});
    throw Error('ROLLBACK_FIXTURE');
  });}catch(error){assert.equal(error.message,'ROLLBACK_FIXTURE')}
  assert.equal(revision().plan,beforeRollback.plan,'rolled-back plan counter must roll back too');
  assert.equal(revision().task,beforeRollback.task,'rolled-back task counter must roll back too');

  const external=new Repository(studio.repo.filename);
  try{
    const beforeExternal=revision();
    external.save('settings',{id:'plan-center:plan:external',value:{id:'external'}});
    assert.notEqual(revision().plan,beforeExternal.plan);
    assert.notEqual(revision().task,beforeExternal.task);
  }finally{external.close()}
});

test('scoped revision RPC preserves scope while the legacy request remains global',async t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  const studio=new Studio(root,'production',{now:fixedNow});
  t.after(()=>{studio.close();assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true)});
  const plan=await studio.call('snapshot.revision',{scope:'plan'});
  const task=await studio.call('snapshot.revision',{scope:'task'});
  const global=await studio.call('snapshot.revision',{});
  assert.deepEqual(validate('snapshot.revision',{scope:'plan'}),{scope:'plan'});
  assert.deepEqual(validate('snapshot.revision',{}),{});
  assert.equal(plan,studio.snapshotRevision('plan'));
  assert.equal(task,studio.snapshotRevision('task'));
  assert.equal(global,studio.snapshotRevision());
  studio.repo.save('settings',{id:'unrelated:rpc',value:true});
  assert.equal(await studio.call('snapshot.revision',{scope:'plan'}),plan);
  assert.equal(await studio.call('snapshot.revision',{scope:'task'}),task);
  assert.notEqual(await studio.call('snapshot.revision',{}),global);
});

test('a reopened database has a fresh scoped token even without a write',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true));
  const file=path.join(root,'reopen.sqlite');
  const first=new Repository(file);
  const before={plan:first.centerChangeVersion('plan'),task:first.centerChangeVersion('task')};
  first.close();
  const second=new Repository(file);
  try{
    assert.notEqual(second.centerChangeVersion('plan'),before.plan);
    assert.notEqual(second.centerChangeVersion('task'),before.task);
  }finally{second.close()}
});

test('10k relevant writes record scoped-trigger cost without a timing gate',t=>{
  const root=createPerformanceFixture('rainfall-perf-fixture-');
  t.after(()=>assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true));
  const sample=withTriggers=>{
    const repo=new Repository(path.join(root,withTriggers?'scoped.sqlite':'control.sqlite'));
    try{
      if(!withTriggers)for(const event of ['insert','update','delete'])
        repo.db.exec(`DROP TRIGGER temp.center_revisions_settings_${event}`);
      const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES (?,?)');
      const start=performance.now();
      repo.transaction(()=>{
        for(let i=0;i<10_000;i++)insert.run(`plan-center:plan:history-${i}`,
          JSON.stringify({id:`plan-center:plan:history-${i}`,value:{id:`history-${i}`}}));
      });
      return performance.now()-start;
    }finally{repo.close()}
  };
  const control=sample(false),scoped=sample(true);
  t.diagnostic(`10k scoped plan writes: control ${control.toFixed(1)}ms, scoped ${scoped.toFixed(1)}ms; exploratory single host sample`);
  assert.ok(Number.isFinite(scoped)&&scoped>0);
});
