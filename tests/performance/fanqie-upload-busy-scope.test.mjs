import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {compileFunction} from 'node:vm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';

const require=createRequire(import.meta.url);
const main=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../src/main/fanqie');
function sourceExports(filename){
  const source=path.join(main,filename);
  const bundled=buildSync({entryPoints:[source],bundle:true,write:false,platform:'node',format:'cjs',packages:'external'});
  const module={exports:{}};
  compileFunction(bundled.outputFiles[0].text,['module','exports','require','__dirname'])(module,module.exports,require,path.dirname(source));
  return module.exports;
}
const {FanqieUploadBroker}=sourceExports('upload-broker.ts');
const {createPlanFanqiePublisher}=sourceExports('plan-publisher.ts');

test('Fanqie upload busy gate reads only live flags, without scanning upload history',()=>{
  for(let bits=0;bits<16;bits++){
    const broker=Object.create(FanqieUploadBroker.prototype);
    broker.localBusy=Boolean(bits&1);
    broker.batchBusy=Boolean(bits&2);
    broker.pipelineBusy=Boolean(bits&4);
    broker.directoryBusy=bits&8?1:0;
    broker.jobs=()=>assert.fail('busy gate scanned upload jobs');
    broker.folder=()=>assert.fail('busy gate opened upload history');
    assert.equal(broker.isBusy(),bits!==0,`flags ${bits}`);
  }
});

test('Fanqie status reuses its active job snapshot for defaults and public jobs',()=>{
  const broker=Object.create(FanqieUploadBroker.prototype);
  const jobs=[];
  let reads=0;
  broker.batch={read:()=>null};
  broker.jobs=()=>{reads++;return jobs};
  broker.defaults=received=>{assert.equal(received,jobs);return null};
  broker.localBusy=false;
  broker.batchBusy=false;
  broker.pipelineBusy=false;
  broker.directoryBusy=0;
  const status=broker.status();
  assert.equal(reads,1);
  assert.deepEqual(status.jobs,[]);
  assert.equal(status.busy,false);
});

for(const kind of ['single','batch'])test(`Fanqie ${kind} scheduler skips full upload history status`,async()=>{
  const jobs=kind==='single'?[{id:'one',workId:'work-one',state:'ready'}]:
    ['one','two'].map((id,index)=>({id,workId:`work-${id}`,runId:'run',batchSize:2,ordinal:index+1,state:'ready'}));
  let complete;
  const finished=new Promise(resolve=>{complete=resolve});
  let busyChecks=0;
  const upload={
    status:()=>assert.fail('scheduler read full upload history'),
    isBusy:()=>{busyChecks++;return false},
    publishScheduled:async()=>({result:{uploaded:true,officialRecord:{id:'90001'}}}),
    publishScheduledBatch:async()=>({batch:{state:'complete',items:[]}}),
  };
  const publisher=createPlanFanqiePublisher({upload,available:()=>true,generation:()=>1,
    rpc:async(method)=>{
      const action=method.split('.').at(-1);
      if(action==='list')return {ok:true,value:jobs};
      if(action==='claim')return {ok:true,value:jobs[0]};
      if(action==='claimBatch')return {ok:true,value:{accountKey:'a'.repeat(64),configurationHash:'b'.repeat(64),items:jobs}};
      if(action==='record'||action==='recordBatch'){complete();return {ok:true};}
      assert.fail(`unexpected RPC ${method}`);
    },
  });
  await publisher.pump();
  let timer;
  try{
    await Promise.race([finished,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('UPLOAD_SCHEDULER_STALLED')),2000)})]);
  }finally{clearTimeout(timer)}
  assert.equal(busyChecks,1);
});
