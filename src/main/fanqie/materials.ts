import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import sharp from 'sharp';
import {digest,ffmpeg,probe} from '../../core/assets';
import {assertPublicationFile} from '../../core/publication-foundation';
import type {FanqieWorkSource} from '../../core/fanqie-work';
import type {FanqieAssets} from '../../shared/fanqie';
import {linkPreparedAudio,writePreparedManifest} from './prepared-retention';
const run=promisify(execFile);
const preparedAudioCache=new Map<string,{file:string;bytes:number;sha256:string}>();
/** Publication derivatives only. Originals and library metadata remain unchanged. */
export async function prepareFanqieWorkMaterials(root:string,source:Pick<FanqieWorkSource,'title'|'audio'|'cover'|'lyrics'>,guard:()=>void,directoryUpload=false) {
 guard();for(const asset of [source.audio,source.cover])assertPublicationFile(asset,{error:'FANQIE_ASSET_CHANGED',rejectSymlinks:true});
 const metadata=probe(source.audio.file),streams=metadata.streams?.filter((stream:any)=>stream.codec_type==='audio');
 const audio=streams?.[0],duration=Number(metadata.format?.duration),rate=Number(audio?.sample_rate);
 if(streams?.length!==1||!Number.isFinite(duration)||duration<=30||duration>1800||audio?.channels!==2||!Number.isFinite(rate)||rate<44100||rate>192000)throw Error('FANQIE_AUDIO_PROPERTIES');
 // Read the download into memory so the image cache does not hold its original file open.
 const coverInput=directoryUpload?fs.readFileSync(source.cover.file):source.cover.file;
 const image=sharp(coverInput,{limitInputPixels:100_000_000});
 const cover=await image.metadata();guard();
 if(!cover.width||cover.width!==cover.height||(cover.pages??1)!==1)throw Error('FANQIE_COVER_DIMENSIONS');
 const folder=path.join(root,'prepared','fanqie',randomUUID());
 for(let parent=folder;parent!==path.dirname(parent);parent=path.dirname(parent))if(fs.existsSync(parent)&&fs.lstatSync(parent).isSymbolicLink())throw Error('FANQIE_BUNDLE_INVALID');
 fs.mkdirSync(folder,{recursive:true});
 const createdAt=new Date().toISOString();
 const stem=String(source.title).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(0,80)||'歌曲';
 const copyMP3=directoryUpload&&path.extname(source.audio.file).toLowerCase()==='.mp3';
 // Keep the same title stem for all attachment roles. Extensions distinguish the
 // audio, image and lyric files without adding role suffixes to uploaded names.
 const files={audio:path.join(folder,stem+(copyMP3?'.mp3':'.wav')),cover:path.join(folder,stem+'.jpg'),
  ...(source.lyrics.trim()?{lyrics:path.join(folder,stem+'.txt')}:{})};
 try {
  const cacheKey=source.audio.sha256?JSON.stringify([path.resolve(root),source.audio.sha256,copyMP3?'mp3-copy':'pcm-s16le',rate,2]):null;
  const cached=cacheKey?preparedAudioCache.get(cacheKey):undefined;
  let reused=false;
  if(cached)reused=linkPreparedAudio(root,cached,files.audio);
  if(!reused){
   if(fs.existsSync(files.audio))fs.unlinkSync(files.audio);
   if(copyMP3)fs.copyFileSync(source.audio.file,files.audio,fs.constants.COPYFILE_EXCL);
   else await run(ffmpeg,['-nostdin','-v','error','-n','-protocol_whitelist','file,pipe','-i',source.audio.file,'-map','0:a:0','-vn','-c:a','pcm_s16le','-ar',String(rate),'-ac','2',files.audio],{windowsHide:true,timeout:120000,maxBuffer:1024*1024});
  }
  guard();
  await image.resize(Math.max(1440,Math.min(cover.width,2048))).jpeg({quality:95}).toFile(files.cover);guard();
  if(files.lyrics)fs.writeFileSync(files.lyrics,source.lyrics,'utf8');
  for(const asset of [source.audio,source.cover])assertPublicationFile(asset,{error:'FANQIE_ASSET_CHANGED',rejectSymlinks:true});
  const assets=Object.fromEntries(Object.entries(files).map(([role,file])=>[role,{file,bytes:fs.statSync(file).size,sha256:digest(file)}])) as FanqieAssets;
  if(cacheKey){preparedAudioCache.delete(cacheKey);preparedAudioCache.set(cacheKey,assets.audio);
   if(preparedAudioCache.size>1000)preparedAudioCache.delete(preparedAudioCache.keys().next().value!);}
  writePreparedManifest(root,folder,{createdAt,files:Object.values(files).map(file=>path.basename(file)),
   sourceAudioSha256:source.audio.sha256});
  return assets;
 } catch(error) {
  // This UUID folder was created by this call and has not been returned to a job.
  fs.rmSync(folder,{recursive:true,force:true});
  throw error;
 }
}
