import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {confirmedPreparedCleanup} from '../src/main/fanqie/completed-prepared.ts';
import {sweepPreparedRetention,writePreparedManifest,leasePreparedAssets} from '../src/main/fanqie/prepared-retention.ts';

const sha=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>sha(JSON.stringify(value));
const at=new Date(Date.now()-2*3600000).toISOString();
function fixture(t){
  const project=path.resolve(import.meta.dirname,'..'),parent=project+'-build';
  fs.mkdirSync(parent,{recursive:true});
  const root=fs.mkdtempSync(path.join(parent,'fanqie-clean-test-'));
  t.after(()=>{assert.equal(path.dirname(root),parent);fs.rmSync(root,{recursive:true,force:true});});
  const account=path.join(root,'production','fanqie'),uploads=path.join(account,'uploads');
  const batchId=randomUUID(),run=path.join(account,'download-runs',batchId);
  const folder=path.join(root,'prepared','fanqie',randomUUID());
  for(const dir of [uploads,run,folder])fs.mkdirSync(dir,{recursive:true});
  const file=path.join(folder,'test.wav'),audio=sha('temporary');
  const original=path.join(root,'media','original.wav');
  fs.mkdirSync(path.dirname(original));fs.writeFileSync(original,'original');
  fs.writeFileSync(file,'temporary');
  writePreparedManifest(root,folder,{createdAt:at,files:['test.wav'],sourceAudioSha256:sha('original')});
  const accountKey=sha('account'),id=hash({account:accountKey,audio}),title='fixture',workId='8981';
  const job={id,accountKey,title,phase:'contract_pending',pending:null,updatedAt:at,uploadedAt:at,
    archiveObservedAt:at,recordingSha256:audio,baselineIds:[],
    officialRecord:{id:workId,title,stage:'contract_pending'},
    input:{title,assets:{audio:{file,bytes:9,sha256:audio}}},
    download:{batchId,id:'one',sourceIdentity:'track',audioSha256:sha('original')}};
  const batch={id:batchId,state:'complete',accountKey,round:1,requireSecurityVerification:true,
    prepareContracts:true,preferences:{signContract:false},
    tracks:[{title,id:'one',source:{audio:{file:original,identity:'track'}}}],
    items:[{title,id:'one',state:'uploaded',workId,round:1,archiveObserved:true}]};
  const proof={id:batchId,accountKey,round:1,stage:'security_verification',observedAt:at,
    receiptsHash:hash([{id:workId,title}])};
  const save=()=>{
    fs.writeFileSync(path.join(uploads,id+'.json'),JSON.stringify(job));
    fs.writeFileSync(path.join(run,'batch.json'),JSON.stringify(batch));
    fs.writeFileSync(path.join(run,'verification-1.json'),JSON.stringify(proof));
  };
  save();
  return {root,account,uploads,id,file,folder,job,batch,proof,save,original};
}
const sweep=f=>sweepPreparedRetention(f.root,{immediate:true,...confirmedPreparedCleanup(f.root)});

test('complete upload with contract generation only: remove the verified copy and preserve receipts and library',async t=>{
  const f=fixture(t);
  const jobFile=path.join(f.uploads,f.id+'.json'),saved=fs.readFileSync(jobFile);
  assert.equal((await sweep(f)).removed,1);
  assert.ok(!fs.existsSync(f.folder));
  assert.deepEqual(fs.readFileSync(jobFile),saved);
  assert.equal(fs.readFileSync(f.original,'utf8'),'original');
  assert.equal((await sweep(f)).removed,0);
});

for(const [label,change] of Object.entries({
  'uploading':f=>{f.job.phase='uploading';},
  'awaiting final receipt despite old folder':f=>{f.job.phase='unknown';f.job.pending='first-step:confirm-upload';},
  'archive hint without receipt':f=>{delete f.job.officialRecord;},
  'different platform work':f=>{f.job.officialRecord.id='another';},
  'pending contract when signing required':f=>{f.batch.preferences.signContract=true;},
  'unfinished batch':f=>{f.batch.state='needs_review';},
  'parallel active round':f=>{f.batch.active={number:1};},
  'failed item':f=>{f.batch.items[0].state='failed';},
  'evidence changed':f=>{f.proof.receiptsHash='0'.repeat(64);},
  'different account':f=>{f.proof.accountKey=sha('other');},
  'fresh evidence':f=>{f.proof.observedAt=new Date().toISOString();},
  'changed copy of identical size':f=>fs.writeFileSync(f.file,'different'),
  'extra file':f=>fs.writeFileSync(path.join(f.folder,'extra.txt'),'keep'),
  'historical retry':f=>{
    const history=path.join(f.uploads,'opening-history');fs.mkdirSync(history);
    fs.writeFileSync(path.join(history,f.id+'-'+randomUUID()+'.json'),JSON.stringify({...f.job,phase:'unknown'}));
  },
  'cross-account reference':f=>{
    const dir=path.join(f.account,'accounts',randomUUID(),'uploads');fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,sha('other')+'.json'),JSON.stringify({...f.job,id:sha('other'),phase:'unknown'}));
  },
})){
  test('keep '+label,async t=>{
    const f=fixture(t);change(f);f.save();
    assert.equal((await sweep(f)).removed,0);
    assert.ok(fs.existsSync(f.file));
  });
}
test('a lease and a changed receipt between verification and unlink both veto deletion',async t=>{
  const f=fixture(t);
  const release=leasePreparedAssets(f.root,f.job.input.assets);
  try{assert.equal((await sweep(f)).active,1);}finally{release();}
  const checks=confirmedPreparedCleanup(f.root);
  const report=await sweepPreparedRetention(f.root,{immediate:true,canDelete:checks.canDelete,
    beforeDelete:c=>{f.job.phase='unknown';f.save();return checks.beforeDelete(c);}});
  assert.equal(report.removed,0);
  assert.ok(fs.existsSync(f.file));
});
