import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import {buildSync} from 'esbuild';

const code=buildSync({stdin:{contents:"export {schedulePreparedRetention,msUntilNextBeijingMidnight} from './src/main/fanqie/prepared-retention-schedule';",resolveDir:process.cwd()},
  bundle:true,write:false,platform:'node',packages:'external',format:'cjs'}).outputFiles[0].text;
const mod={exports:{}};
compileFunction(code,['module','exports','require'])(mod,mod.exports,createRequire(import.meta.url));

test('prepared retention starts immediately and next fires at Beijing midnight',async()=>{
  let now=Date.parse('2026-12-03T15:59:59Z'),runs=0,initial,scheduled;
  const clock={now:()=>now,immediate:callback=>{initial=callback;return {unref(){}};},
    clearImmediate(){},timeout:(callback,delay)=>{scheduled={callback,delay};return {unref(){}};},clearTimeout(){}};
  assert.equal(mod.exports.msUntilNextBeijingMidnight(now),1000);
  const stop=mod.exports.schedulePreparedRetention(()=>{runs++;},clock);
  try{
    assert.equal(runs,0);
    assert.equal(scheduled.delay,1000);
    initial();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,1);
    now+=1000;
    scheduled.callback();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,2);
    assert.equal(scheduled.delay,24*60*60*1000);
  }finally{stop();}
});

test('midnight due while startup sweep runs is executed after startup completes',async()=>{
  let now=Date.parse('2026-12-03T15:59:59Z'),initial,midnight,finish,runs=0;
  const clock={now:()=>now,
    immediate:callback=>{initial=callback;return {unref(){}};},clearImmediate(){},
    timeout:callback=>{midnight=callback;return {unref(){}};},clearTimeout(){}};
  const stop=mod.exports.schedulePreparedRetention(()=>{runs++;if(runs===1)return new Promise(resolve=>{finish=resolve;});},clock);
  try{
    initial();
    await new Promise(resolve=>setImmediate(resolve));
    now+=1000;
    midnight();
    assert.equal(runs,1);
    finish();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,2);
  }finally{stop();}
});

test('heartbeat catches a missed midnight after sleep without duplicate cleanup',async()=>{
  let now=Date.parse('2026-12-03T15:59:59Z'),initial,midnight,heartbeat,runs=0;
  const clock={now:()=>now,immediate:callback=>{initial=callback;return {unref(){}};},clearImmediate(){},
    timeout:callback=>{midnight=callback;return {unref(){}};},clearTimeout(){},
    interval:callback=>{heartbeat=callback;return {unref(){}};},clearInterval(){}};
  const stop=mod.exports.schedulePreparedRetention(()=>{runs++;},clock);
  try{
    initial();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,1);
    now+=2*24*60*60*1000+1000;
    heartbeat();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,2);
    heartbeat();midnight();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,2);
  }finally{stop();}
});

test('files due during the day are swept hourly and Windows resume triggers a catch-up',async()=>{
  let now=Date.parse('2026-12-15T08:00:00Z'),runs=0,initial,heartbeat,resume,unsubscribed=false;
  const handle={unref(){}};
  const clock={now:()=>now,immediate:callback=>{initial=callback;return handle;},clearImmediate(){},
    timeout:()=>handle,clearTimeout(){},interval:callback=>{heartbeat=callback;return handle;},clearInterval(){},
    onResume:callback=>{resume=callback;return ()=>{unsubscribed=true;};}};
  const stop=mod.exports.schedulePreparedRetention(()=>{runs++;},clock);
  const drain=()=>new Promise(resolve=>setImmediate(resolve));
  try{
    initial();await drain();
    now+=3_599_999;heartbeat();await drain();
    assert.equal(runs,1);
    now+=1;heartbeat();await drain();
    assert.equal(runs,2);
    now+=30_000;resume();await drain();
    heartbeat();await drain();
    assert.equal(runs,3);
  }finally{stop();}
  assert.equal(unsubscribed,true);
});
