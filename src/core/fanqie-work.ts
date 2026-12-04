import {z} from 'zod';
import {workRecordingSinger} from '../shared/local-artist';
import {workVersionCover,workVersionTitle,type WorkVersionSlot} from '../shared/work-versions';
import {cleanLyricText} from '../shared/tme-lyrics';
import {hash,type Row} from './database';
import type {Studio} from './studio';
import {assetVerificationIdentity,locateAsync} from './assets';
import type {PlanArchiveCheckpoint} from './download-archive';
export const FanqieWorkSelection=z.strictObject({workId:z.uuid(),variant:z.enum(['A','B']),useVersionMetadata:z.literal(true).optional()});
export type FanqieWorkSelection=z.infer<typeof FanqieWorkSelection>;
export function fanqieWorkAssetIds(work:Row,selection:FanqieWorkSelection){
 const slot:WorkVersionSlot=`audio_${selection.variant}`;
 const versionWork={title:work.title,alternateTitle:work.alternateTitle,assets:work.assets};
 return {audioId:work.assets?.[slot] as string|undefined,
  coverId:(selection.useVersionMetadata?workVersionCover(versionWork,slot)??work.assets?.cover:work.assets?.cover) as string|undefined};
}
/** Main-only resolution: renderer IDs never become caller-supplied file paths. */
export function resolveFanqieWork(s:Studio,raw:unknown) {
 const selection=FanqieWorkSelection.parse(raw);
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const work=s.get('works',selection.workId);
 const artist=s.repo.maybe('artists',work.artistId);
 const profile=artist?.accountLocalArtist ? artist.profile : null;
 const credits=profile ? {lyricist:profile.lyricist,composer:profile.composer,singer:workRecordingSinger(work,artist,selection.variant)??profile.singer} : undefined;
 if(work.isCover===true)throw Error('FANQIE_MUSIC_TYPE_UNSUPPORTED');
 const resolve=(assetId:string|undefined,kind:string)=>{
  if(!assetId)throw Error('FANQIE_WORK_MATERIALS_REQUIRED');
  const asset=s.get('assets',assetId);if(asset.kind!==kind)throw Error('FANQIE_WORK_MATERIALS_REQUIRED');
  return {file:s.locate(asset.id).file,sha256:asset.sha256,bytes:asset.bytes};
 };
 const slot:WorkVersionSlot=`audio_${selection.variant}`,{audioId,coverId}=fanqieWorkAssetIds(work,selection);
 const versionWork={title:work.title,alternateTitle:work.alternateTitle,assets:work.assets};
 const audio=resolve(audioId,'audio'),cover=resolve(coverId,'image');
 const instrumental=work.config?.voice==='instrumental';
 const actual=selection.useVersionMetadata
  ?work.audioVersions?.find((row:{assetId:string})=>row.assetId===audioId)?.actualLyrics?.text:undefined;
 const lyrics=actual!==undefined?cleanLyricText(actual).cleaned:s.lyricService().forWork(work,{includeHistory:false}).cleaned;
 const title=selection.useVersionMetadata?workVersionTitle(versionWork,slot):work.title;
 const source={...selection,title,audio,cover,lyrics,ai:work.ai,...(instrumental?{instrumental:true as const}:{})};
 return {...source,artistId:work.artistId as string,fingerprint:hash(source),...(credits?{credits}:{})};
}
export type FanqieWorkSource=ReturnType<typeof resolveFanqieWork>;

/** Request-local proof for dispatch. Automatic material projections use a separate cache. */
export async function withFreshFanqieMaterials<T,R>(
 s:Studio,checkpoint:PlanArchiveCheckpoint,
 read:()=>{value:T;stamp:unknown;selections:FanqieWorkSelection[];legacyMaterials?:boolean},
 finish:(value:T,view:Studio)=>R,
){
 const capture=()=>{
  if(s.closing)throw Error('STOP_REQUESTED');
  const scope=read(),ids=new Set<string>();
  const works=scope.selections.map(selection=>{
   const work=s.get('works',selection.workId),{audioId,coverId}=fanqieWorkAssetIds(work,selection);
   for(const id of [audioId,coverId])if(id)ids.add(id);
   if(scope.legacyMaterials){
    for(const role of ['audio_A','audio_B','cover']){
     const id=work.assets?.[role];if(id)ids.add(id);
    }
   }
   return work;
  });
  return {value:scope.value,stamp:hash([scope.stamp,works]),files:[...ids].map(id=>({id,identity:hash(assetVerificationIdentity(s,id))}))};
 };
 const before=await checkpoint(capture);
 const evidence=new Map<string,{result:Awaited<ReturnType<typeof locateAsync>>}|{error:unknown}>();
 for(const {id} of before.files){
  if(s.closing)throw Error('STOP_REQUESTED');
  try{evidence.set(id,{result:await locateAsync(s,id)});}
  catch(error){evidence.set(id,{error});}
 }
 return checkpoint(()=>{
  const current=capture();
  if(current.stamp!==before.stamp||hash(current.files)!==hash(before.files))throw Error('FANQIE_WORK_CHANGED');
  const view=Object.create(s) as Studio;
  view.locate=id=>{
   const verified=evidence.get(id);
   if(!verified)throw Error('FANQIE_WORK_CHANGED');
   if('error' in verified)throw verified.error;
   return verified.result;
  };
  return finish(current.value,view);
 });
}

export function resolveFanqieWorkAsync(s:Studio,raw:unknown,checkpoint:PlanArchiveCheckpoint){
 if(s.mode!=='production')throw Error('PRODUCTION_REQUIRED');
 const selection=FanqieWorkSelection.parse(raw);
 return withFreshFanqieMaterials(s,checkpoint,()=>({value:selection,stamp:selection,selections:[selection]}),
  (current,view)=>resolveFanqieWork(view,current));
}
