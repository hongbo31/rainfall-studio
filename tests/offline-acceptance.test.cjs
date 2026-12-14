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
 assert.equal(allowed('rainfall:fanqie-upload',['status',{}]),true);
 for(const action of ['upload','publishBatch','publishConfigured','reconcile'])assert.equal(allowed('rainfall:fanqie-upload',[action,{}]),false);
});
test('offline acceptance refuses non-temporary roots and requires an explicit marker',()=>{
 const prior={flag:process.env.RAINFALL_OFFLINE_ACCEPTANCE,root:process.env.RAINFALL_DATA_ROOT},root=fs.mkdtempSync(path.join(os.tmpdir(),'rainfall-offline-acceptance-'));
 try{process.env.RAINFALL_OFFLINE_ACCEPTANCE='1';delete process.env.RAINFALL_DATA_ROOT;assert.throws(offlineAcceptanceEnabled,/ROOT_REQUIRED/);process.env.RAINFALL_DATA_ROOT=process.cwd();assert.throws(offlineAcceptanceEnabled,/TEMP_ROOT_REQUIRED/);process.env.RAINFALL_DATA_ROOT=root;assert.throws(offlineAcceptanceEnabled,/TEMP_ROOT_REQUIRED/);fs.writeFileSync(path.join(root,'offline-acceptance.marker'),'fixture');assert.equal(offlineAcceptanceEnabled(),true);}finally{for(const[k,v]of Object.entries({RAINFALL_OFFLINE_ACCEPTANCE:prior.flag,RAINFALL_DATA_ROOT:prior.root})){if(v===undefined)delete process.env[k];else process.env[k]=v;}fs.rmSync(root,{recursive:true});}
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
