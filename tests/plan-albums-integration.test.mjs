import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID,createHash} from 'node:crypto';import {createRequire} from 'node:module';
const api=createRequire(import.meta.url)(process.env.RAINFALL_PLAN_ALBUM_INTEGRATION_BUNDLE);
test('unsupported platform album actions reject before creating any operation',async t=>{
 const x=setup(t);
 for(const platform of ['netease','qishui','douyin'])for(const action of ['prepareCreate','prepareAppend','select']){
  const input={...x.input,platform,...(action==='prepareAppend'?{itemId:x.item.id}:action==='select'?{catalogId:'none',entryKey:'none'}:{})};
  await assert.rejects(x.s.call('planAlbums.'+action,input),/PLATFORM_ALBUM_ADAPTER_NOT_IMPLEMENTED/);
 }
 assert.equal(x.s.planAlbumService().status().operations.length,0);
});
function setup(t,{fixture=false,album={mode:'new',title:'Isolated album'}}={}){
 let at='2026-10-19T10:00:00Z';const s=new api.Studio(path.resolve('output/test-runs/album-integration-'+randomUUID()),'production',{now:()=>new Date(at),...(fixture?{albumServiceFactory:studio=>api.createPlanAlbumService(studio,{allowFixture:true})}:{})});t.after(()=>s.close());
 const account=s.save('accounts',{id:randomUUID(),provider:'tme',remoteSubject:'a'.repeat(64),name:'Offline account'}),artist=s.all('artists')[0],center=s.planCenterService();
 const plan=center.save({expectedRevision:null,plan:{id:randomUUID(),artistId:artist.id,title:'Album integration',schedule:{kind:'daily',localTime:'09:00'},material:{source:'manual'},text:{},music:{route:'manual'},authorization:{publish:true},publishTargets:[{platform:'qqmusic',accountId:account.id,enabled:true,album}]}}),preview=center.preview({id:plan.id}),run=center.run({id:plan.id,expectedRevision:plan.revision,summaryHash:preview.summaryHash,requestId:randomUUID(),source:'debug'}),item=center.list().items[0];
 const input={runId:run.id,platform:'qqmusic',accountId:account.id};return{s,account,artist,center,plan,run,item,input,now:v=>at=v};
}
test('Studio caches the exact album service and fixture injection is code-only',t=>{
 const x=setup(t);assert.equal(typeof x.s.planAlbumService,'function');assert.equal(x.s.planAlbumService(),x.s.planAlbumService());assert.equal(x.s.planAlbumService().allowsFixture,false);const y=setup(t,{fixture:true});assert.equal(y.s.planAlbumService().allowsFixture,true);
});
test('publication links accept durable binding and operation references',()=>{
 const now='2026-10-19T10:00:00Z',value={id:'link',runId:'run',itemId:'item',platform:'qqmusic',accountId:'account',albumIntent:{mode:'new',title:'Album'},state:'blocked',onlineVerified:false,createdAt:now,updatedAt:now,albumBindingId:'binding',albumOperationId:'operation'};assert.equal(api.PlanPublicationLinkSchema.parse(value).albumBindingId,'binding');
});
test('public album methods never whitelist raw evidence, dispatch, authorization or fixture switches',async t=>{
 const x=setup(t);assert.deepEqual(api.validate('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),{...x.input,itemId:x.item.id});
 for(const method of ['planAlbums.claim','planAlbums.record','planAlbums.recordCatalog','planAlbums.authorize','planAlbums.scope'])assert.throws(()=>api.validate(method,{}),/METHOD_NOT_ALLOWED/);
 assert.throws(()=>api.validate('planAlbums.prepareAppend',{...x.input,itemId:x.item.id,materialFingerprint:'renderer-forged'}));
 const op=await x.s.call('planAlbums.prepareCreate',x.input);assert.equal(op.kind,'create');assert.equal((await x.s.call('planAlbums.preview',{operationId:op.id})).operation.id,op.id);
 const status=await x.s.call('planAlbums.status',{});assert.equal(status.operations.length,1);assert.equal(status.operations[0].receipt,undefined);
});
test('Main-owned refresh capabilities confirm and safe reconcile pass public validation',()=>{
 const target={platform:'qqmusic',accountId:'account'};assert.deepEqual(api.validate('planAlbums.refresh',target),target);assert.deepEqual(api.validate('planAlbums.capabilities',target),target);
 const confirm={operationId:'op',summaryHash:'a'.repeat(64),confirmed:true};assert.deepEqual(api.validate('planAlbums.confirm',confirm),confirm);assert.deepEqual(api.validate('planAlbums.reconcile',{operationId:'op'}),{operationId:'op'});
 assert.throws(()=>api.validate('planAlbums.reconcile',{operationId:'op',receipt:{songId:'renderer-forged'}}));
});
test('internal context derives account identity artist and immutable operation without arbitrary methods',async t=>{
 const x=setup(t);assert.equal(typeof api.executeInternalPlanAlbums,'function');const op=await x.s.call('planAlbums.prepareCreate',x.input),context=api.executeInternalPlanAlbums(x.s,'context',{operationId:op.id});assert.equal(context.operation.id,op.id);assert.equal(context.run.id,x.run.id);assert.equal(context.artistName,x.artist.name);assert.equal(api.executeInternalPlanAlbums(x.s,'scope',{platform:x.input.platform,accountId:x.account.id}).accountFingerprint,x.account.remoteSubject);assert.throws(()=>api.executeInternalPlanAlbums(x.s,'deleteAll',{}),/METHOD_NOT_ALLOWED/);
});
function attachMaterials(x,pcm){
 const {s}=x,asset=(kind,name)=>{const bytes=kind==='audio'&&pcm?pcm:Buffer.from('Isolated original '+name),sha256=createHash('sha256').update(bytes).digest('hex'),ext=kind==='audio'?'wav':'png',file=path.join(s.root,'media','sha256',sha256.slice(0,2),sha256+'.'+ext);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);return s.save('assets',{id:randomUUID(),kind,sha256,ext,mime:kind==='audio'?'audio/wav':'image/png',bytes:bytes.length,metadata:kind==='audio'?{format:{duration:'180'},streams:[{codec_type:'audio',sample_rate:'48000'}]}:{width:3000,height:3000}})},audio=asset('audio','audio'),cover=asset('image','cover');
 let work=s.saveWork({artistId:x.artist.id,title:'Isolated album song',lyrics:'Isolated original lyrics',story:'Offline story',prompt:'Offline prompt',parameters:{},rights:'Original recording and composition owned by fixture',ai:'generated'});work=s.save('works',{...work,assets:{audio_A:audio.id,cover:cover.id},publicationMetadata:{lyricist:'Writer',composer:'Composer',ownLyrics:false,ownComposition:true,allowCover:false,aiTool:'Fixture tool',generatedOn:'2026-10-15',genre:'pop',language:'en',albumDescription:'Fixture album description'}});
 for(const target of ['qqmusic','kugou'])s.save('settings',{id:'simple-publishing:platform:v1:'+target,value:{version:1,revision:1,target,accountId:x.account.id,artistId:x.artist.id,lyricist:'Writer',composer:'Composer',album:'Old global album',genre:'pop',language:'en',aiDisclosure:'generated',isCover:false}});
 const lyric=s.lyricService().forWork(work);s.lyricService().confirm({workId:work.id,versionId:lyric.versionId,plainHash:lyric.plainHash,audioHash:audio.sha256,confirmed:true});
 const row=s.repo.get('settings','plan-center:item:'+x.item.id);row.value={...row.value,workId:work.id,materials:{title:work.title,lyrics:work.lyrics,audioAssetId:audio.id,coverAssetId:cover.id,selectedVersion:'A',rightsEvidenceId:'fixture-rights',consistencyEvidenceId:'fixture-match'},versions:[{version:'A',assetId:audio.id,sha256:audio.sha256}]};s.save('settings',row);return{work:s.get('works',work.id),audio,cover};
}
function selectExisting(x,source='official'){
 const service=x.s.planAlbumService(),catalog=service.recordCatalog({scope:service.scope(x.input),source,completeness:'partial',observedAt:x.s.now().toISOString(),expiresAt:'2026-10-19T11:00:00Z',evidenceHash:'b'.repeat(64),entries:[{key:'exact',id:'remote-existing',title:'Observed album'}]});return service.selectBinding({...x.input,catalogId:catalog.id,entryKey:'exact'});
}
test('binding alone does not dispatch; confirmed append activates only original queue and keeps work/defaults unchanged',async t=>{
 const x=setup(t,{album:{mode:'existing',albumId:'remote-existing'}}),{work}=attachMaterials(x),defaults=x.s.repo.get('settings','simple-publishing:platform:v1:qqmusic');
 let [link]=api.syncPlanPublications(x.s);assert.equal(link.reason,'ALBUM_CATALOG_REQUIRED');const taskId=link.publicationTaskId;assert.ok(taskId);const binding=selectExisting(x);
 [link]=api.syncPlanPublications(x.s);assert.equal(link.albumBindingId,binding.id);assert.equal(link.reason,'ALBUM_APPEND_AUTHORIZATION_REQUIRED');assert.equal(link.publicationTaskId,taskId);
 const status=x.s.planAlbumService().status.bind(x.s.planAlbumService());
 x.s.planAlbumService().status=runId=>{assert.ok(runId,'an append should not load unrelated album history');return status(runId)};
 x.center.list=()=>{throw Error('an append should not load unrelated Plan Center history')};
 const op=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),preview=await x.s.call('planAlbums.preview',{operationId:op.id});api.executeInternalPlanAlbums(x.s,'authorize',{operationId:op.id,summaryHash:preview.summaryHash,confirmed:true});api.executeInternalPlanAlbums(x.s,'claim',{operationId:op.id,summaryHash:preview.summaryHash});
 const activated=api.executeInternalPlanAlbums(x.s,'activateAppend',{operationId:op.id});assert.equal(activated.publicationTaskId,taskId);[link]=api.planPublicationStatus(x.s);assert.equal(link.albumOperationId,op.id);assert.equal(link.state,'local_queue');
 assert.equal(api.executeInternalPlanAlbums(x.s,'appendResult',{operationId:op.id}).status,'pending');assert.deepEqual(x.s.get('works',work.id),{...work,lyricsConfirmation:x.s.get('works',work.id).lyricsConfirmation});assert.deepEqual(x.s.repo.get('settings','simple-publishing:platform:v1:qqmusic'),defaults);assert.equal(x.s.all('operations').length,0);
});
test('append result rejects sibling album/subject and marks fixture receipts without online promotion',async t=>{
 const x=setup(t,{fixture:true,album:{mode:'existing',albumId:'remote-existing'}});attachMaterials(x);selectExisting(x,'offline-fixture');const op=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),preview=await x.s.call('planAlbums.preview',{operationId:op.id});api.executeInternalPlanAlbums(x.s,'authorize',{operationId:op.id,summaryHash:preview.summaryHash,confirmed:true});api.executeInternalPlanAlbums(x.s,'claim',{operationId:op.id,summaryHash:preview.summaryHash});api.executeInternalPlanAlbums(x.s,'activateAppend',{operationId:op.id});
 const key='unified-publication:v1:'+op.publicationTaskId,row=x.s.repo.get('settings',key),receipt={songId:'fixture-song',albumId:'wrong',subjectHash:x.account.remoteSubject,source:'offline-fixture'};x.s.save('settings',{...row,value:{...row.value,state:'published',receipt}});assert.throws(()=>api.executeInternalPlanAlbums(x.s,'appendResult',{operationId:op.id}),/ALBUM_RECEIPT_ID_MISMATCH/);
 x.s.save('settings',{...row,value:{...row.value,state:'published',receipt:{...receipt,albumId:'remote-existing'}}});const result=api.executeInternalPlanAlbums(x.s,'appendResult',{operationId:op.id});assert.equal(result.status,'succeeded');assert.equal(result.source,'offline-fixture');assert.equal(result.receipt.publicationTaskId,op.publicationTaskId);const saved=api.executeInternalPlanAlbums(x.s,'record',{operationId:op.id,scope:op.scope,...result});assert.equal(saved.onlineVerified,false);
});
test('publication projection independently verifies bound album ID and never promotes fixture bindings',t=>{
 for(const fixture of [false,true]){
  const x=setup(t,{fixture,album:{mode:'existing',albumId:'remote-existing'}});attachMaterials(x);selectExisting(x,fixture?'offline-fixture':'official');const [link]=api.syncPlanPublications(x.s),key='unified-publication:v1:'+link.publicationTaskId,row=x.s.repo.get('settings',key);
  x.s.save('settings',{...row,value:{...row.value,state:'published',receipt:{songId:'original-song',albumId:fixture?'remote-existing':'sibling-album',subjectHash:x.account.remoteSubject,source:'official'}}});
  const [projection]=api.syncPlanPublications(x.s);assert.equal(projection.onlineVerified,false);assert.equal(projection.reason,fixture?'OFFLINE_FIXTURE_ONLY':'PLAN_ALBUM_RECEIPT_SCOPE');
 }
});
test('stopped append can collect original receipt after catalog expiry without claiming another operation',async t=>{
 const x=setup(t,{album:{mode:'existing',albumId:'remote-existing'}});attachMaterials(x);selectExisting(x);const op=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),preview=await x.s.call('planAlbums.preview',{operationId:op.id});api.executeInternalPlanAlbums(x.s,'authorize',{operationId:op.id,summaryHash:preview.summaryHash,confirmed:true});api.executeInternalPlanAlbums(x.s,'claim',{operationId:op.id,summaryHash:preview.summaryHash});api.executeInternalPlanAlbums(x.s,'activateAppend',{operationId:op.id});x.center.stop({runId:x.run.id});x.now('2026-10-19T12:00:00Z');
 const key='unified-publication:v1:'+op.publicationTaskId,row=x.s.repo.get('settings',key);x.s.save('settings',{...row,value:{...row.value,state:'published',receipt:{songId:'original-song',albumId:'remote-existing',subjectHash:x.account.remoteSubject,source:'official'}}});const result=api.executeInternalPlanAlbums(x.s,'appendResult',{operationId:op.id});assert.equal(result.status,'succeeded');api.executeInternalPlanAlbums(x.s,'record',{operationId:op.id,scope:op.scope,...result});assert.equal(x.s.planAlbumService().status().operations.length,1);
});
test('restart after append claim and before queue activation never initiates an unknown write',async t=>{
 const x=setup(t,{album:{mode:'existing',albumId:'remote-existing'}});attachMaterials(x);selectExisting(x);const op=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),preview=await x.s.call('planAlbums.preview',{operationId:op.id});api.executeInternalPlanAlbums(x.s,'authorize',{operationId:op.id,summaryHash:preview.summaryHash,confirmed:true});api.executeInternalPlanAlbums(x.s,'claim',{operationId:op.id,summaryHash:preview.summaryHash});new api.PlanAlbumService(x.s.repo,{now:x.s.now});const [link]=api.syncPlanPublications(x.s);assert.equal(link.state,'blocked');assert.equal(link.reason,'ALBUM_APPEND_RECONCILE_REQUIRED');assert.equal(api.unifiedPublicationService(x.s).byId(op.publicationTaskId).dispatchedAt,undefined);
});
test('plan revision change between durable claim and activation revokes the binding and blocks queue activation',async t=>{
 const x=setup(t,{album:{mode:'existing',albumId:'remote-existing'}});attachMaterials(x);selectExisting(x);const op=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),preview=await x.s.call('planAlbums.preview',{operationId:op.id});api.executeInternalPlanAlbums(x.s,'authorize',{operationId:op.id,summaryHash:preview.summaryHash,confirmed:true});api.executeInternalPlanAlbums(x.s,'claim',{operationId:op.id,summaryHash:preview.summaryHash});x.center.save({plan:{...x.plan,title:'Changed after claim'},expectedRevision:x.plan.revision});assert.equal(x.s.planAlbumService().bindingForRun(x.input),null);assert.throws(()=>api.executeInternalPlanAlbums(x.s,'activateAppend',{operationId:op.id}),/PLAN_REVISION_CHANGED/);assert.equal(api.unifiedPublicationService(x.s).byId(op.publicationTaskId).dispatchedAt,undefined);
});
test('public catalog treats an unobserved account as empty while internal identity and platform gates remain strict',async t=>{
 const x=setup(t);x.s.save('accounts',{...x.account,remoteSubject:undefined});assert.equal(await x.s.call('planAlbums.catalog',{platform:'qqmusic',accountId:x.account.id}),null);assert.throws(()=>api.executeInternalPlanAlbums(x.s,'scope',{platform:'qqmusic',accountId:x.account.id}),/ALBUM_ACCOUNT_IDENTITY_REQUIRED/);x.s.save('accounts',{...x.account,provider:'netease'});await assert.rejects(x.s.call('planAlbums.catalog',{platform:'qqmusic',accountId:x.account.id}),/ALBUM_ACCOUNT_PLATFORM_MISMATCH/);
});
test('original submission accept and submit claims recheck live append authorization stop and unknown barriers',async t=>{
 for(const phase of ['accept','submit'])for(const revoke of ['stop','unknown','catalog']){
  const x=setup(t,{album:{mode:'existing',albumId:'remote-existing'}}),visible={kugouId:'123456789',qqDisplayName:'Fixture QQ',artistName:'Fixture artist'},subjectHash=api.tmeAiSubjectHash(visible);x.account.remoteSubject=subjectHash;x.s.save('accounts',x.account);const {work,audio,cover}=attachMaterials(x);selectExisting(x);
  const op=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id}),preview=await x.s.call('planAlbums.preview',{operationId:op.id});api.executeInternalPlanAlbums(x.s,'authorize',{operationId:op.id,summaryHash:preview.summaryHash,confirmed:true});api.executeInternalPlanAlbums(x.s,'claim',{operationId:op.id,summaryHash:preview.summaryHash});api.executeInternalPlanAlbums(x.s,'activateAppend',{operationId:op.id});
  const now=x.s.now().toISOString(),prepareJobId=randomUUID(),sessionId=randomUUID(),termsText='Explicit fixture terms',termsHash=createHash('sha256').update(termsText).digest('hex'),identity={...visible,subjectType:'official_visible_binding_fingerprint',subjectHash,observedAt:now,evidenceHash:'f'.repeat(64)},binding={pid:42,handle:'101',started:'fixture'},grant={id:randomUUID(),workId:work.id,publicationTaskId:op.publicationTaskId,accountId:x.account.id,identity,binding,sourceAudio:{assetId:audio.id,sha256:audio.sha256,variant:'A'},upload:{path:path.join(x.s.root,'derived.wav'),sha256:audio.sha256,format:'pcm_wav',derivedFromSha256:audio.sha256},cover:{assetId:cover.id,sha256:cover.sha256},existingAlbum:{title:'Observed album',albumId:'remote-existing',bindingId:op.bindingId},lyricsHash:createHash('sha256').update(work.lyrics).digest('hex'),metadata:{title:work.title,albumMode:'existing',albumTitle:'Observed album',albumDescription:'Local note',artistName:visible.artistName,lyricist:'Writer',composer:'Composer',ownLyrics:true,ownComposition:true,aiTool:'Fixture',generatedOn:'2026-10-19',allowCover:false,genre:'pop',language:'en',version:'完整版',releaseMode:'审核通过即发布'},consent:true},snapshot={identity,binding,observedAt:now,evidenceHash:'e'.repeat(64),mode:'ai_authorization',modeText:'Fixture terms',visibleSubmitButton:true,termsText,termsHash,verified:{}};
  const prepared={job:{id:prepareJobId,workId:work.id,state:'awaiting_terms_review',localAlbumSnapshot:{localVerified:true},terms:{termsHash}},grant:{input:grant}},submission=new api.TmeAiSubmissionService(x.s.repo,{now:x.s.now,resolvePrepared:()=>prepared,verifyAssets:()=>true,verifyWrite:g=>api.verifyPlanTmeAppendWrite(x.s,g,prepareJobId)});
  let row=submission.review({prepareJobId,snapshot,sessionId,contract:{available:true,reasons:[],transport:'offline-fixture'}});row=submission.authorize({id:row.id,expectedRevision:row.revision,termsHash,consent:true,rightsConfirmed:true,sessionId});if(phase==='submit'){const accepted=submission.claim({id:row.id,expectedRevision:row.revision,phase:'accept',snapshot,sessionId});row=submission.record({id:row.id,operationId:accepted.operation.id,result:{status:'accepted',scopeHash:row.scopeHash,snapshot}})}
  if(revoke==='stop')x.center.stop({runId:x.run.id});else if(revoke==='unknown')new api.PlanAlbumService(x.s.repo,{now:x.s.now});else selectExisting(x);
  assert.throws(()=>submission.claim({id:row.id,expectedRevision:row.revision,phase,snapshot,sessionId}),revoke==='stop'?/STOP/:/ALBUM_APPEND/);
 }
});

test('background preparation claims preserve the bound album and honor a stop during WAV verification',async t=>{
 for(const stop of [false,true]){
  const x=setup(t,{album:{mode:'existing',albumId:'remote-existing'}});
  const visible={kugouId:'123456789',qqDisplayName:'Fixture QQ',artistName:'Fixture artist'};
  const subjectHash=api.tmeAiSubjectHash(visible);
  x.s.save('accounts',{...x.account,remoteSubject:subjectHash});
  const pcm=Buffer.from('524946462800000057415645666d7420100000000100010044ac00008858010002001000646174610400000000000000','hex');
  const {work,audio}=attachMaterials(x,pcm);
  x.s.save('works',{...work,publicationMetadata:{...work.publicationMetadata,artistName:visible.artistName}});
  selectExisting(x);
  const operation=await x.s.call('planAlbums.prepareAppend',{...x.input,itemId:x.item.id});
  const preview=await x.s.call('planAlbums.preview',{operationId:operation.id});
  api.executeInternalPlanAlbums(x.s,'authorize',{operationId:operation.id,summaryHash:preview.summaryHash,confirmed:true});
  api.executeInternalPlanAlbums(x.s,'claim',{operationId:operation.id,summaryHash:preview.summaryHash});
  api.executeInternalPlanAlbums(x.s,'activateAppend',{operationId:operation.id});
  const {variant,prepareOnly,...materials}=api.resolveTmeAiPrepareScope(x.s,{
   workId:work.id,publicationTaskId:operation.publicationTaskId,accountId:x.account.id,createDerivative:true,
  });
  const observedAt=x.s.now().toISOString(),binding={pid:42,handle:'101',started:'fixture'};
  const identity={...visible,subjectType:'official_visible_binding_fingerprint',subjectHash,observedAt,evidenceHash:'f'.repeat(64)};
  const grant=x.s.tmeAiPrepareService().registerGrant({...materials,id:randomUUID(),identity,binding,consent:true});
  const service=x.s.tmeAiPrepareService();
  const job=service.start({grantId:grant.id,expectedRevision:1,identity,binding});
  const before={identity,binding,observedAt,evidenceHash:'e'.repeat(64),mode:'intake',modeText:'Fixture',visibleSubmitButton:false};
  const locate=service.claim({id:job.id,expectedRevision:job.revision,step:'locate_intake',before});
  const ready=service.record({id:job.id,operationId:locate.operation.id,result:{status:'verified_existing',snapshot:before}});
  const input={id:job.id,expectedRevision:ready.revision,step:'upload_audio',before};
  const checkpoint=async step=>step();
  const claim=()=>api.verifyTmeAiPrepareStepAsync(x.s,'claim',input,checkpoint);
  if(!stop){
   const claimed=await claim();
   assert.equal(claimed.operation.step,'upload_audio');
   assert.equal(claimed.grant.input.existingAlbum.bindingId,operation.bindingId);
   continue;
  }
  const source=x.s.locate(audio.id).file,createStream=fs.createReadStream;
  const reading=Promise.withResolvers(),release=Promise.withResolvers();
  fs.createReadStream=function(file,...args){
   const stream=createStream.call(this,file,...args);
   if(file===source){
    const iterate=stream[Symbol.asyncIterator].bind(stream);
    stream[Symbol.asyncIterator]=async function*(){reading.resolve();await release.promise;yield* iterate();};
   }
   return stream;
  };
  const request=claim();
  try{
   await Promise.race([reading.promise,request.then(()=>{throw Error('album claim never verified the source WAV')})]);
   x.center.stop({runId:x.run.id});
   release.resolve();
   await assert.rejects(request,/STOP_REQUESTED/);
   assert.equal(service.context(job.id).job.state,'ready');
   assert.equal(service.context(job.id).operations.length,1);
  }finally{
   release.resolve();
   fs.createReadStream=createStream;
  }
 }
});
