const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createRequire}=require('node:module'),{compileFunction}=require('node:vm'),{buildSync}=require('esbuild');
const project=path.resolve(__dirname,'..');
const bundled=buildSync({stdin:{resolveDir:project,contents:`
 export * from './src/shared/offline-acceptance';
 export {nodeHttpsTransport} from './src/core/workflow/yourmusic';
`},bundle:true,write:false,platform:'node',packages:'external',format:'cjs'}).outputFiles[0].text;
const evaluate=compileFunction(bundled,['module','exports','require','__dirname']),localRequire=createRequire(__filename);
function load(stubs={}){
 const compiled={exports:{}};
 evaluate(compiled,compiled.exports,id=>stubs[id]??localRequire(id),project);
 return compiled;
}
const compiled=load();
const {offlineAcceptanceEnabled}=compiled.exports;
test('offline IPC allowlist excludes native, cloud, credentials, terms, generation and unknown actions',()=>{
 const {offlineAcceptanceInvocationAllowed:allowed}=compiled.exports;
 for(const channel of ['rainfall:tme-ai-submission','rainfall:tme-ai-prepare','rainfall:tme:live','rainfall:tme:run','rainfall:api-credential:write','rainfall:live-music','rainfall:mode','rainfall:official'])assert.equal(allowed(channel,['submit',{}]),false,channel);
 for(const method of ['publish.reconcile','publish.qishui.fill','unifiedPublish.submit','planAlbum.create','accountIdentity.connect','materials.enqueue','liveMusic.submit','publish.acceptTerms','planCenter.run','publicationTasks.start','publicationTasks.stop','unknown.method'])assert.equal(allowed('rainfall:call',[method,{}]),false,method);
 for(const method of ['snapshot','runtime','materials.scan','work.selectAudioVersion','publish.preview','publish.simple','publish.selection.save','platformConfig.setAccount','planCenter.dashboard','planCenter.history','planAlbums.status','publicationTasks.list','publicationTasks.page','publicationTasks.plans'])assert.equal(allowed('rainfall:call',[method,{}]),true,method);
 assert.equal(allowed('rainfall:call',['planCenter.fanqieStatus',{}]),true);
 assert.equal(allowed('rainfall:call',['publicationTasks.plansPage',{page:1,pageSize:50}]),true);
 assert.equal(allowed('rainfall:call',['publicationTasks.plansByIds',{ids:[]}]),true);
 assert.equal(allowed('rainfall:call',['publicationTasks.historyPage',{page:1,pageSize:20}]),true);
 assert.equal(allowed('rainfall:call',['publicationTasks.timelinePage',{page:1,pageSize:100}]),true);
 for(const method of ['planCenter.read','planCenter.historyPage','planCenter.legacyHistory'])assert.equal(allowed('rainfall:call',[method,{}]),true,method);
 assert.equal(allowed('rainfall:call',['planCenter.runDetail',{}]),false);
 assert.equal(allowed('rainfall:fanqie-upload',['status',{}]),true);
 for(const action of ['upload','publishBatch','publishConfigured','reconcile'])assert.equal(allowed('rainfall:fanqie-upload',[action,{}]),false);
});
test('offline acceptance refuses non-temporary roots and requires an explicit marker',()=>{
 const prior={flag:process.env.RAINFALL_OFFLINE_ACCEPTANCE,root:process.env.RAINFALL_DATA_ROOT},root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-offline-acceptance-'));
 try{process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';delete process.env.RAINFALL_DATA_ROOT;assert.throws(offlineAcceptanceEnabled,/ROOT_REQUIRED/);process.env.RAINFALL_DATA_ROOT=process.cwd();assert.throws(offlineAcceptanceEnabled,/TEMP_ROOT_REQUIRED/);process.env.RAINFALL_DATA_ROOT=root;assert.throws(offlineAcceptanceEnabled,/TEMP_ROOT_REQUIRED/);fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');assert.equal(offlineAcceptanceEnabled(),true);}finally{for(const[k,v]of Object.entries({RAINFALL_OFFLINE_ACCEPTANCE:prior.flag,RAINFALL_DATA_ROOT:prior.root})){if(v===undefined)delete process.env[k];else process.env[k]=v;}fs.rmSync(root,{recursive:true});}
});
test('plan execution detail is available only for the explicitly seeded performance run', () => {
 const {offlinePlanDetailRunId,offlinePlanMaterialItemId,offlineAcceptanceInvocationAllowed:allowed}=compiled.exports;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-offline-acceptance-electron-perf-'));
 const priorFlag=process.env.RAINFALL_OFFLINE_ACCEPTANCE,priorRoot=process.env.RAINFALL_DATA_ROOT;
 const runId='9ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2';
 const itemId='3f101cf6-2fbb-44eb-81a7-09d400976cc2';
 const manifest=path.join(root,'performance-plan-detail-run.json');
 const materialManifest=path.join(root,'performance-plan-material-item.json');
 try {
  process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';
  process.env.RAINFALL_DATA_ROOT=root;
  fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');
  assert.equal(offlinePlanDetailRunId(),undefined);
  fs.writeFileSync(manifest,JSON.stringify([runId]));
  assert.equal(offlinePlanDetailRunId(),undefined);
  fs.writeFileSync(manifest,JSON.stringify(runId));
  assert.equal(offlinePlanDetailRunId(),runId);
  assert.equal(allowed('rainfall:call',['planCenter.runDetail',{runId}],[],runId),true);
  assert.equal(allowed('rainfall:call',['planCenter.runDetail',{}],[],runId),false);
  assert.equal(allowed('rainfall:call',['planCenter.runDetail',{runId:'other'}],[],runId),false);
  assert.equal(allowed('rainfall:call',['planCenter.stop',{runId}],[],runId),false);
  assert.equal(allowed('rainfall:call',['planCenter.confirmMaterials',{itemId}],[],runId),false);
  assert.equal(offlinePlanMaterialItemId(),undefined);
  fs.writeFileSync(materialManifest,JSON.stringify([itemId]));
  assert.equal(offlinePlanMaterialItemId(),undefined);
  fs.writeFileSync(materialManifest,JSON.stringify(itemId));
  const permittedItem=offlinePlanMaterialItemId();
  assert.equal(permittedItem,itemId);
  assert.equal(allowed('rainfall:call',['planCenter.confirmMaterials',{itemId}],[],runId,permittedItem),true);
  assert.equal(allowed('rainfall:call',['planCenter.confirmMaterials',{itemId:runId}],[],runId,permittedItem),false);
  assert.equal(allowed('rainfall:call',['planCenter.confirmMaterials',{}],[],runId,permittedItem),false);
  assert.equal(allowed('rainfall:call',['planCenter.bindWork',{itemId}],[],runId,permittedItem),false);
 } finally {
  if(priorFlag===undefined)delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;else process.env.RAINFALL_OFFLINE_ACCEPTANCE=priorFlag;
  if(priorRoot===undefined)delete process.env.RAINFALL_DATA_ROOT;else process.env.RAINFALL_DATA_ROOT=priorRoot;
  fs.rmSync(root,{recursive:true});
 }
});
test('performance fixtures allow only start and stop for the task IDs explicitly seeded in the temporary root', () => {
 const {offlineTaskControlIds,offlineAcceptanceInvocationAllowed:allowed}=compiled.exports;
 const priorFlag=process.env.RAINFALL_OFFLINE_ACCEPTANCE,priorRoot=process.env.RAINFALL_DATA_ROOT;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-offline-acceptance-electron-perf-'));
 const id='9ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2',other='1ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2';
 const manifest=path.join(root,'performance-task-controls.json');
 try {
  process.env.RAINFALL_DATA_ROOT=root;
  process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';
  fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');
  assert.deepEqual(offlineTaskControlIds(),[]);
  fs.writeFileSync(manifest,JSON.stringify([id,other]));
  const scope=offlineTaskControlIds();
  assert.deepEqual(scope,[id,other]);
  for(const method of ['publicationTasks.start','publicationTasks.stop']){
   assert.equal(allowed('rainfall:call',[method,{id}],scope),true);
   assert.equal(allowed('rainfall:call',[method,{id:'some-other-task'}],scope),false);
   assert.equal(allowed('rainfall:call',[method],scope),false);
   assert.equal(allowed('rainfall:call',[method,{id}],[]),false);
  }
  assert.equal(allowed('rainfall:call',['publicationTasks.save',{id}],scope),false);
  assert.equal(allowed('rainfall:call',['planCenter.run',{id}],scope),false);
  fs.writeFileSync(manifest,JSON.stringify([id,'invalid']));
  assert.deepEqual(offlineTaskControlIds(),[]);
  fs.writeFileSync(manifest,JSON.stringify([id]));
  delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;
  assert.deepEqual(offlineTaskControlIds(),[]);
 } finally {
  for(const [name,value] of [['RAINFALL_OFFLINE_ACCEPTANCE',priorFlag],['RAINFALL_DATA_ROOT',priorRoot]]){
   if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
  assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('rainfall-offline-acceptance-')&&fs.realpathSync(root)===root);
  fs.rmSync(root,{recursive:true});
 }
});
test('offline lyric preview only accepts a single work from the guarded performance manifest', t => {
 const {offlineLyricPreviewWorkId,offlineAcceptanceInvocationAllowed:allowed}=compiled.exports;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-offline-acceptance-electron-perf-'));
 const priorFlag=process.env.RAINFALL_OFFLINE_ACCEPTANCE,priorRoot=process.env.RAINFALL_DATA_ROOT;
 t.after(()=>{
  for(const [name,value] of [['RAINFALL_OFFLINE_ACCEPTANCE',priorFlag],['RAINFALL_DATA_ROOT',priorRoot]]){
   if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
  assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('rainfall-offline-acceptance-electron-perf-')&&fs.realpathSync(root)===root);
  fs.rmSync(root,{recursive:true});
 });
 const workId='3f101cf6-2fbb-44eb-81a7-09d400976cc2',otherWork='9ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2';
 const manifest=path.join(root,'performance-lyric-preview-work.json');
 process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';
 process.env.RAINFALL_DATA_ROOT=root;
 fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');
 assert.equal(allowed('rainfall:call',['lyrics.preview',{workId}]),false);
 assert.equal(offlineLyricPreviewWorkId(),undefined);
 for(const invalid of [JSON.stringify([workId]),JSON.stringify({workId}),JSON.stringify('not-a-uuid'),JSON.stringify(workId)+' '.repeat(1024)]){
  fs.writeFileSync(manifest,invalid);
  assert.equal(offlineLyricPreviewWorkId(),undefined);
 }
 fs.writeFileSync(manifest,JSON.stringify(workId));
 const permitted=offlineLyricPreviewWorkId();
 assert.equal(permitted,workId);
 for(const request of [['lyrics.preview',{workId:otherWork}],['lyrics.preview',{}],['lyrics.confirm',{workId}]]){
  assert.equal(allowed('rainfall:call',request,[],undefined,undefined,permitted),false);
 }
 assert.equal(allowed('rainfall:call',['lyrics.preview',{workId}],[],undefined,undefined,permitted),true);
 delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;
 assert.equal(offlineLyricPreviewWorkId(),undefined);
});
test('performance audio selection and binding are restricted to the same explicitly seeded work and item', t => {
 const {offlineAudioSelectionScope,offlineAcceptanceInvocationAllowed:allowed}=compiled.exports;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-offline-acceptance-electron-perf-'));
 const priorFlag=process.env.RAINFALL_OFFLINE_ACCEPTANCE,priorRoot=process.env.RAINFALL_DATA_ROOT;
 t.after(()=>{
  for(const [name,value] of [['RAINFALL_OFFLINE_ACCEPTANCE',priorFlag],['RAINFALL_DATA_ROOT',priorRoot]]){
   if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
  assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('rainfall-offline-acceptance-electron-perf-')&&fs.realpathSync(root)===root);
  fs.rmSync(root,{recursive:true});
 });
 const workId='3f101cf6-2fbb-44eb-81a7-09d400976cc2',itemId='9ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2',runId='1ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2';
 const manifest=path.join(root,'performance-audio-selection.json');
 const may=(method,input,scope)=>allowed('rainfall:call',[method,input],[],undefined,undefined,undefined,scope);
 process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';
 process.env.RAINFALL_DATA_ROOT=root;
 fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');
 assert.equal(may('work.selectAudioVersion',{workId},null),false);
 assert.equal(offlineAudioSelectionScope(),undefined);
 for(const invalid of [{workId,itemId},[workId,itemId,runId],{workId,itemId,runId,more:true},{workId,itemId,runId:'invalid'}]){
  fs.writeFileSync(manifest,JSON.stringify(invalid));
  assert.equal(offlineAudioSelectionScope(),undefined);
 }
 const coverage={workId,itemId,runId};
 fs.writeFileSync(manifest,JSON.stringify(coverage));
 const scope=offlineAudioSelectionScope();
 assert.deepEqual(scope,coverage);
 for(const [method,input] of [
  ['planCenter.bindWork',{workId,itemId}],['planCenter.selectVersion',{itemId}],
  ['work.selectAudioVersion',{workId}],['planCenter.runDetail',{runId}],
 ])assert.equal(may(method,input,scope),true,method);
 for(const [method,input] of [
  ['planCenter.bindWork',{workId:itemId,itemId}],['planCenter.bindWork',{workId,itemId:runId}],
  ['planCenter.selectVersion',{itemId:workId}],['work.selectAudioVersion',{workId:runId}],
  ['planCenter.runDetail',{runId:itemId}],['planCenter.run',{id:runId}],['planCenter.stop',{runId}],
 ])assert.equal(may(method,input,scope),false,method);
 delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;
 assert.equal(offlineAudioSelectionScope(),undefined);
});
test('historical asset selection requires the exact synthetic work, asset and A role', t => {
 const {offlineWorkAssetSelectionScope,offlineAcceptanceInvocationAllowed:allowed}=compiled.exports;
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'rainfall-offline-acceptance-electron-perf-'));
 const prior={RAINFALL_OFFLINE_ACCEPTANCE:process.env.RAINFALL_OFFLINE_ACCEPTANCE,RAINFALL_DATA_ROOT:process.env.RAINFALL_DATA_ROOT};
 t.after(()=>{
  for(const [name,value] of Object.entries(prior)){
   if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
  assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('rainfall-offline-acceptance-electron-perf-')&&fs.realpathSync(root)===root);
  fs.rmSync(root,{recursive:true});
 });
 const workId='3f101cf6-2fbb-44eb-81a7-09d400976cc2',assetId='9ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2';
 const exact={workId,assetId,role:'audio_A'};
 const may=(input,scope)=>allowed('rainfall:call',['work.selectAsset',input],[],undefined,undefined,undefined,undefined,scope);
 const manifest=path.join(root,'performance-work-asset-selection.json');
 process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';
 process.env.RAINFALL_DATA_ROOT=root;
 fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');
 assert.equal(may(exact),false);
 assert.equal(may(exact,exact),true);
 assert.equal(offlineWorkAssetSelectionScope(),undefined);
 for(const invalid of [{workId,assetId},[workId,assetId,'audio_A'],{...exact,assetId:'invalid'},
  {...exact,role:'audio_B'},{...exact,role:'cover'},{...exact,extra:true}]){
  fs.writeFileSync(manifest,JSON.stringify(invalid));
  assert.equal(offlineWorkAssetSelectionScope(),undefined);
 }
 fs.writeFileSync(manifest,JSON.stringify(exact));
 const scope=offlineWorkAssetSelectionScope();
 assert.deepEqual(scope,exact);
 assert.equal(may(exact,scope),true);
 for(const rejected of [{...exact,workId:assetId},{...exact,assetId:workId},{...exact,role:'audio_B'},
  {...exact,role:'cover'},{workId,assetId},undefined])assert.equal(may(rejected,scope),false);
 delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;
 assert.equal(offlineWorkAssetSelectionScope(),undefined);
});
test('offline provider transport stops before DNS, TLS and HTTPS even with explicit request input',async()=>{
 const attempted=[];
 const deny=phase=>()=>{attempted.push(phase);throw Error('UNEXPECTED_OFFLINE_NETWORK');};
 const {nodeHttpsTransport}=load({
  'node:dns':{lookup:deny('DNS'),promises:{lookup:deny('DNS')}},
  'node:tls':{connect:deny('TLS')},
  'node:https':{request:deny('HTTPS')},
 }).exports;
 const prior=process.env.RAINFALL_OFFLINE_ACCEPTANCE;
 process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';
 try{
  await assert.rejects(nodeHttpsTransport({method:'GET',url:'https://api.yourmusic.fun/v1/music/generations/history',headers:{}}),/OFFLINE_ACCEPTANCE_NETWORK_DISABLED/);
  assert.deepEqual(attempted,[]);
 }finally{if(prior===undefined)delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;else process.env.RAINFALL_OFFLINE_ACCEPTANCE=prior;}
});
