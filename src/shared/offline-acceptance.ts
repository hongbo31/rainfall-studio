import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const localMethods=new Set(['runtime','snapshot','snapshot.workspace','snapshot.revision','apiProfile.list','platformConfig.list','platformConfig.setAccount','materials.list','materials.chooseDirectory','materials.scan','materials.pause','materials.resume','materials.selectVersion','work.selectAudioVersion','publish.selection.save','publish.simple.requests.list','publish.simple.pendingTerms.list','tme.observations.list','publish.preview','publish.simple','publish.history','planCenter.dashboard','planCenter.history','planCenter.listPreferences','planCenter.saveListPreferences','planCenter.fanqieStatus','planAlbums.status','publicationTasks.list','publicationTasks.page','publicationTasks.plans','publicationTasks.progress','assets.readMany','assets.page','bindings.forArtist','revisions.forWork','works.page','works.readMany','works.summary','series.list','series.page','exceptions.summary','publicationDiagnostics.read','publicationPipeline.byWorks','publicationPipeline.byIds']);
for(const method of ['previewScan','chooseRebindDirectory','updatePreview','confirmImport'])localMethods.add('materials.'+method);
localMethods.add('publish.history.export');
localMethods.add('configuration.setupStatus');
localMethods.add('publicationTasks.plansPage');
localMethods.add('publicationTasks.plansByIds');
localMethods.add('publicationTasks.historyPage');
localMethods.add('publicationTasks.timelinePage');
localMethods.add('planCenter.historyPage');
localMethods.add('planCenter.legacyHistory');
localMethods.add('automation.screenshot.history');
localMethods.add('planCenter.read');
localMethods.add('accountLocalArtist.list');
localMethods.add('accountLocalArtist.read');
type AudioSelectionScope={workId:string;itemId:string;runId:string};
type WorkAssetSelectionScope={workId:string;assetId:string;role:'audio_A'};
type WorkAudioExportScope={workId:string;assetId:string;version:'A'};
export function offlineAcceptanceInvocationAllowed(channel:string,args:unknown[],taskControlIds:readonly string[]=[],planDetailRunId?:string,planMaterialItemId?:string,lyricPreviewWorkId?:string,audioSelection?:AudioSelectionScope|null,workAssetSelection?:WorkAssetSelectionScope,workAudioExport?:WorkAudioExportScope,materialsExportBatchId?:string,backupExport=false,backupRestore=false){
 if(channel==='rainfall:fanqie-upload')return args[0]==='status';
 if(channel==='rainfall:import')return backupRestore&&args.length===1&&args[0]==='backup';
 if(channel==='rainfall:export'){
  if(args.length!==2)return false;
  if(args[0]==='backup'){
   const input=args[1];
   return backupExport&&!!input&&typeof input==='object'&&Object.getPrototypeOf(input)===Object.prototype&&Object.keys(input).length===0;
  }
  if(args[0]==='materials'){
   const input=args[1];
   return !!materialsExportBatchId&&!!input&&typeof input==='object'&&!Array.isArray(input)&&
    Object.keys(input).length===1&&Object.hasOwn(input,'batchId')&&(input as {batchId:unknown}).batchId===materialsExportBatchId;
  }
  if(!workAudioExport||args[0]!=='workAudio')return false;
  const selection=readWorkAudioExportSelection(args[1]);
  return !!selection&&selection.workId===workAudioExport.workId&&selection.assetId===workAudioExport.assetId&&selection.version===workAudioExport.version;
 }
 if(channel!=='rainfall:call'||typeof args[0]!=='string')return false;
 const input=args[1] as {workId?:unknown;itemId?:unknown;runId?:unknown;assetId?:unknown;role?:unknown}|undefined;
 if(args[0]==='work.selectAsset')return !!workAssetSelection&&input?.workId===workAssetSelection.workId&&input?.assetId===workAssetSelection.assetId&&input?.role===workAssetSelection.role;
 if(args[0]==='planCenter.bindWork')return !!audioSelection&&input?.workId===audioSelection.workId&&input?.itemId===audioSelection.itemId;
 if(args[0]==='planCenter.selectVersion')return !!audioSelection&&input?.itemId===audioSelection.itemId;
 if(args[0]==='work.selectAudioVersion'&&audioSelection!==undefined)return !!audioSelection&&input?.workId===audioSelection.workId;
 if(args[0]==='publicationTasks.start'||args[0]==='publicationTasks.stop'){
  const id=(args[1] as {id?:unknown}|undefined)?.id;
  return typeof id==='string'&&taskControlIds.includes(id);
 }
 if(args[0]==='planCenter.runDetail'){
  const runId=input?.runId;
  return typeof runId==='string'&&(runId===planDetailRunId||runId===audioSelection?.runId);
 }
 if(args[0]==='planCenter.confirmMaterials'){
  const itemId=(args[1] as {itemId?:unknown}|undefined)?.itemId;
  return typeof itemId==='string'&&itemId===planMaterialItemId;
 }
 if(args[0]==='lyrics.preview'){
  const workId=(args[1] as {workId?:unknown}|undefined)?.workId;
  return typeof workId==='string'&&workId===lyricPreviewWorkId;
 }
 return localMethods.has(args[0]);
}
// Opt-in acceptance runs must use a freshly provisioned temporary workspace.
export function offlineAcceptanceEnabled(){
 if(process.env.RAINFALL_OFFLINE_ACCEPTANCE!=='1')return false;
 const requested=process.env.RAINFALL_DATA_ROOT;if(!requested)throw Error('OFFLINE_ACCEPTANCE_ROOT_REQUIRED');
 const root=fs.realpathSync(requested),temp=fs.realpathSync(os.tmpdir()),relative=path.relative(temp,root);
 if(relative.startsWith('..')||path.isAbsolute(relative)||!path.basename(root).startsWith('rainfall-offline-acceptance-')||!fs.existsSync(path.join(root,'offline-acceptance.marker')))throw Error('OFFLINE_ACCEPTANCE_TEMP_ROOT_REQUIRED');
 return true;
}

function offlinePerformanceManifest(name:string):unknown{
 if(!offlineAcceptanceEnabled())return;
 const root=fs.realpathSync(process.env.RAINFALL_DATA_ROOT!);
 if(path.dirname(root)!==fs.realpathSync(os.tmpdir())||!path.basename(root).startsWith('rainfall-offline-acceptance-electron-perf-'))return;
 const file=path.join(root,name);
 try{
  const stat=fs.lstatSync(file);
  if(stat.isFile()&&stat.size<=1024)return JSON.parse(fs.readFileSync(file,'utf8'));
 }catch{/* Other offline fixtures do not declare these controls. */}
}

const isFixtureId=(id:unknown):id is string=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id);

function readWorkAudioExportSelection(value:unknown):WorkAudioExportScope|undefined{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==3||
    !['workId','assetId','version'].every(key=>Object.hasOwn(value,key)))return;
 const {workId,assetId,version}=value as Partial<WorkAudioExportScope>;
 if(isFixtureId(workId)&&isFixtureId(assetId)&&version==='A')return {workId,assetId,version};
}

export function offlineConfiguredExportRoot():string|undefined{
 if(!offlineAcceptanceEnabled())return;
 const container=fs.realpathSync(os.tmpdir());
 const workspace=path.join(container,'rainfall-offline-acceptance-electron-perf-work-audio');
 const downloads=path.join(container,'downloads');
 if(!path.basename(container).startsWith('rainfall-perf-work-audio-export-')||path.resolve(process.env.RAINFALL_DATA_ROOT!)!==workspace)return;
 try{
  if(fs.realpathSync(workspace)===workspace&&fs.lstatSync(downloads).isDirectory()&&fs.realpathSync(downloads)===downloads)return downloads;
 }catch{/* Only the dedicated fixture provisions this directory. */}
}

export function offlineWorkAudioExportScope():WorkAudioExportScope|undefined{
 if(offlineConfiguredExportRoot())return readWorkAudioExportSelection(offlinePerformanceManifest('performance-work-audio-export.json'));
}

export function offlineMaterialsExportBatchId():string|undefined{
 if(!offlineConfiguredExportRoot())return;
 const id=offlinePerformanceManifest('performance-materials-export.json');
 return isFixtureId(id)?id:undefined;
}

export function offlineBackupExportDestination():string|undefined{
 const root=offlineConfiguredExportRoot();
 if(!root||offlinePerformanceManifest('performance-backup-export.json')!=='backup')return;
 const target=path.join(root,'performance-workspace-backup.zip');
 try{
  if(!fs.lstatSync(target,{throwIfNoEntry:false}))return target;
 }catch{/* Any unavailable target disables the offline action. */}
}

export function offlineBackupRestoreScope(){
 const downloads=offlineConfiguredExportRoot();
 if(!downloads||offlinePerformanceManifest('performance-backup-restore.json')!=='restore')return;
 const source=path.join(downloads,'performance-workspace-restore.zip');
 const database=path.join(process.env.RAINFALL_DATA_ROOT!,'production','library.sqlite');
 try{
  const input=fs.lstatSync(source,{bigint:true}),target=fs.lstatSync(database,{bigint:true});
  if(!input.isFile()||!target.isFile()||input.nlink!==1n||target.nlink!==1n||
     fs.realpathSync(source)!==source||fs.realpathSync(database)!==database)return;
  return {source,stamp:[input.dev,input.ino,input.size,input.mtimeNs,input.ctimeNs,target.dev,target.ino].join(':')};
 }catch{/* Only the dedicated restore fixture provisions both files. */}
}

export function offlineTaskControlIds():string[]{
 const ids=offlinePerformanceManifest('performance-task-controls.json');
 return Array.isArray(ids)&&ids.length>=1&&ids.length<=2&&ids.every(isFixtureId)?ids:[];
}

export function offlinePlanDetailRunId(){
 const id=offlinePerformanceManifest('performance-plan-detail-run.json');
 return isFixtureId(id)?id:undefined;
}

export function offlinePlanMaterialItemId(){
 const id=offlinePerformanceManifest('performance-plan-material-item.json');
 return isFixtureId(id)?id:undefined;
}

export function offlineLyricPreviewWorkId(){
 const id=offlinePerformanceManifest('performance-lyric-preview-work.json');
 return isFixtureId(id)?id:undefined;
}

export function offlineAudioSelectionScope():AudioSelectionScope|undefined{
 const value=offlinePerformanceManifest('performance-audio-selection.json');
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==3)return;
 const {workId,itemId,runId}=value as Partial<AudioSelectionScope>;
 if(isFixtureId(workId)&&isFixtureId(itemId)&&isFixtureId(runId))return {workId,itemId,runId};
}

export function offlineWorkAssetSelectionScope():WorkAssetSelectionScope|undefined{
 const value=offlinePerformanceManifest('performance-work-asset-selection.json');
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==3)return;
 const {workId,assetId,role}=value as Partial<WorkAssetSelectionScope>;
 if(isFixtureId(workId)&&isFixtureId(assetId)&&role==='audio_A')return {workId,assetId,role};
}
