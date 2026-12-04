import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import test from 'node:test';
import {buildSync} from 'esbuild';

const code=buildSync({stdin:{contents:`export {canRecoverExpiredPreFinal} from './src/main/fanqie/directory-run';`,resolveDir:process.cwd()},
  bundle:true,write:false,platform:'node',packages:'external',format:'cjs'}).outputFiles[0].text;
const mod={exports:{}};
compileFunction(code,['module','exports','require','__dirname'])(mod,mod.exports,createRequire(import.meta.url),process.cwd());
const {canRecoverExpiredPreFinal}=mod.exports;
const catalog={source:'browser',url:'https://www.novelfm.com/creator/music/finished/ugc',
  observedAt:'2026-12-03T00:00:00.000Z',complete:true,total:0,rows:[]};
const job={id:'j1',title:'测试歌',phase:'unknown',pending:'upload:audio',preparedExpiredAt:'2026-12-03T00:00:00.000Z',
  officialRecord:undefined,archiveObservedAt:undefined,download:{originalTitle:'测试歌'}};

test('expired pre-confirmation upload can rebuild only after a complete official check',()=>{
  assert.equal(canRecoverExpiredPreFinal(job,catalog),true);
  assert.equal(canRecoverExpiredPreFinal(job,{...catalog,complete:false}),false);
  assert.equal(canRecoverExpiredPreFinal(job,{...catalog,total:1,rows:[]}),false);
  const official={id:'123',title:'测试歌',stage:'contract_pending',officialStatus:'待授权'};
  assert.equal(canRecoverExpiredPreFinal(job,{...catalog,total:1,rows:[official]}),false);
});

test('expired final confirmation and confirmed receipts never auto replay',()=>{
  assert.equal(canRecoverExpiredPreFinal({...job,pending:'first-step:confirm-upload'},catalog),false);
  assert.equal(canRecoverExpiredPreFinal({...job,officialRecord:{id:'123',title:'测试歌'}},catalog),false);
  assert.equal(canRecoverExpiredPreFinal({...job,archiveObservedAt:'2026-12-02T00:00:00.000Z'},catalog),false);
});
