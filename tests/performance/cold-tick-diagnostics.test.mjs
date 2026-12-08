import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {buildSync} from 'esbuild';
import {createPerformanceFixture,removePerformanceFixture} from '../../scripts/performance/fixture-location.mjs';

const compiled=buildSync({stdin:{contents:`
  export {Studio} from './src/core/studio';
  export {createCoreRequestQueue} from './src/core/request-queue';
`,resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
const module={exports:{}};
new Function('module','exports','require','__dirname',compiled.outputFiles[0].text)(
 module,module.exports,createRequire(import.meta.url),process.cwd());
const {Studio,createCoreRequestQueue}=module.exports;

test('cold tick diagnostics are opt-in, one-shot and preserve queue order',async t=>{
 const previous=process.env.RAINFALL_PERF_TRACE_COLD_TICK;
 t.after(()=>{
  if(previous===undefined)delete process.env.RAINFALL_PERF_TRACE_COLD_TICK;
  else process.env.RAINFALL_PERF_TRACE_COLD_TICK=previous;
 });
 delete process.env.RAINFALL_PERF_TRACE_COLD_TICK;
 const plainEvents=[];
 const plainQueue=createCoreRequestQueue(event=>plainEvents.push(event.label));
 await plainQueue.tick(()=>undefined,'studio.tick');
 assert.deepEqual(plainEvents,['studio.tick']);

 process.env.RAINFALL_PERF_TRACE_COLD_TICK='1';
 const events=[],order=[],release=Promise.withResolvers();
 const queue=createCoreRequestQueue(event=>events.push(event.label));
 const held=queue.enqueue(async()=>{order.push('request-start');await release.promise;order.push('request-end')},'held.request');
 const tick=queue.tick(()=>{order.push('tick')},'studio.tick');
 assert.deepEqual(events,['studio.tick.enqueued']);
 assert.deepEqual(order,['request-start']);
 release.resolve();
 await held;
 await tick;
 await queue.tick(()=>{order.push('second-tick')},'studio.tick');
 assert.deepEqual(order,['request-start','request-end','tick','second-tick']);
 assert.deepEqual(events,['studio.tick.enqueued','held.request','studio.tick.started','studio.tick','studio.tick']);
});

test('cold Studio tick reports fixed phase boundaries only on the first pass',async t=>{
 const previous=process.env.RAINFALL_PERF_TRACE_COLD_TICK;
 delete process.env.RAINFALL_PERF_TRACE_COLD_TICK;
 const plainRoot=createPerformanceFixture('rainfall-perf-fixture-');
 const plainEvents=[];
 const plainStudio=new Studio(plainRoot,'simulation',{onCorePerformance:event=>plainEvents.push(event)});
 t.after(()=>{
  plainStudio.close();
  assert.equal(removePerformanceFixture(plainRoot,'rainfall-perf-fixture-'),true);
 });
 await plainStudio.tick();
 assert.equal(plainEvents.filter(event=>event.kind==='core-tick-phase'&&/\.(start|end)$/u.test(event.name)).length,0);
 process.env.RAINFALL_PERF_TRACE_COLD_TICK='1';
 const root=createPerformanceFixture('rainfall-perf-fixture-');
 const events=[];
 const studio=new Studio(root,'simulation',{onCorePerformance:event=>events.push(event)});
 t.after(()=>{
  studio.close();
  assert.equal(removePerformanceFixture(root,'rainfall-perf-fixture-'),true);
  if(previous===undefined)delete process.env.RAINFALL_PERF_TRACE_COLD_TICK;
  else process.env.RAINFALL_PERF_TRACE_COLD_TICK=previous;
 });
 await studio.tick();
 const markers=events.filter(event=>event.kind==='core-tick-phase'&&/\.(start|end)$/u.test(event.name));
 assert.ok(markers.length>=2);
 assert.deepEqual(markers.slice(0,2).map(event=>event.name),['planCenter.start','planCenter.end']);
 assert.ok(markers.every(event=>/^(planCenter|publicationTasks|productionFlow|coverInbox\.scan|inbox\.scan|dailyScheduler|music\.reconcile|legacySchedule|publishing)\.(start|end)$/u.test(event.name)));
 const firstCount=markers.length;
 await studio.tick();
 assert.equal(events.filter(event=>event.kind==='core-tick-phase'&&/\.(start|end)$/u.test(event.name)).length,firstCount);
});
