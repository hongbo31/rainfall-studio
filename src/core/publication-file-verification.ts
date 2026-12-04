import fs from 'node:fs';
import {assetVerificationIdentity,digestAsync,locateAsync} from './assets';
import {hash} from './database';
import {inspectPcmWav,inspectPcmWavAsync} from '../shared/pcm-wav';
import type {PlanArchiveCheckpoint} from './download-archive';
import type {Studio} from './studio';

type PendingCheck=()=>()=>Promise<void>;
type Evidence<T>={stamp:string;result:{value:T}|{error:unknown}};
type Inspection<T>={value:T}|{error:unknown};

export function publicationFileIdentity(file:string){
 try{
  const stats=fs.lstatSync(file,{bigint:true});
  if(!stats.isFile())return null;
  return [fs.realpathSync.native(file),...[stats.dev,stats.ino,stats.size,stats.mtimeNs,stats.ctimeNs].map(String)];
 }catch{return null;}
}

/** Replay the existing local checks with fresh, request-local file evidence. */
export async function preparePublicationFileVerification<T>(
 s:Studio,checkpoint:PlanArchiveCheckpoint,
 inspect:(view:Studio,fileDigest:(file:string)=>string,readPcm:(file:string)=>ReturnType<typeof inspectPcmWav>,readLegacyPcm:(file:string)=>ReturnType<typeof inspectPcmWav>)=>T,
 {maxRounds=Infinity}:{maxRounds?:number}={},
){
 const pending=new Map<string,PendingCheck>(),assertIdentities:(()=>void)[]=[];
 const readVerified=<V>(namespace:string,identity:(key:string)=>unknown,load:(key:string)=>Promise<V>)=>{
  const verified=new Map<string,Evidence<V>>();
  assertIdentities.push(()=>{
   for(const [key,proof] of verified)if(hash(identity(key))!==proof.stamp)throw Error('PUBLICATION_PREPARATION_CHANGED');
  });
  return (key:string)=>{
   const known=verified.get(key);
   if(known){
    if('error' in known.result)throw known.result.error;
    return known.result.value;
   }
   pending.set(namespace+key,()=>{
    const stamp=hash(identity(key));
    return async()=>{
     try{verified.set(key,{stamp,result:{value:await load(key)}});}
     catch(error){verified.set(key,{stamp,result:{error}});}
    };
   });
   throw Error('PUBLICATION_FILE_VERIFICATION_PENDING');
  };
 };
 const view=Object.create(s) as Studio;
 view.locate=readVerified('asset:',id=>assetVerificationIdentity(s,id),id=>locateAsync(s,id));
 const fileDigest=readVerified('file:',publicationFileIdentity,async file=>{
  if(!publicationFileIdentity(file))throw Error('UPLOAD_PATH_SCOPE');
  return digestAsync(file);
 });
 const readPcm=readVerified('pcm:',publicationFileIdentity,inspectPcmWavAsync);
 const readLegacyPcm=readVerified('pcm-legacy:',publicationFileIdentity,file=>inspectPcmWavAsync(file,'legacy-grant'));
 const probe=():Inspection<T>=>{
  if(s.closing)throw Error('PUBLICATION_PREPARATION_CHANGED');
  pending.clear();
  try{return {value:inspect(view,fileDigest,readPcm,readLegacyPcm)};}
  catch(error){return {error};}
 };
 let result=await checkpoint(probe);
 let rounds=0;
 // A successful primary recording can reveal a later derivative lookup.
 while(pending.size){
  if(rounds++>=maxRounds)throw Error('PUBLICATION_PREPARATION_CHANGED');
  const checks=await checkpoint(()=>[...pending.values()].map(prepare=>prepare()));
  for(const check of checks){
   if(s.closing)throw Error('PUBLICATION_PREPARATION_CHANGED');
   await check();
  }
  result=await checkpoint(probe);
 }
 if('error' in result)throw result.error;
 return {
  initial:result.value,
  recheck(){
   for(const assert of assertIdentities)assert();
   const fresh=probe();
   if(pending.size)throw Error('PUBLICATION_PREPARATION_CHANGED');
   if('error' in fresh)throw fresh.error;
   return fresh.value;
  },
 };
}

/** Hash outside the writer and apply the original mutation under a final scope check. */
export async function commitWithVerifiedPublicationAssets<Scope extends { stamp: string }, Result>(
 s:Studio,method:string,read:()=>Scope,prepare:(view:Studio,current:Scope)=>()=>Result,
 checkpoint:PlanArchiveCheckpoint=async step=>step(),
){
 const repo=s.repo;
 const checked:PlanArchiveCheckpoint=step=>checkpoint(()=>{
  if(s.closing||s.repo!==repo)throw Error('WORKSPACE_CHANGED');
  return step();
 });
 const startedAt=performance.now();
 try{
  const {stamp}=await checked(read);
  const proof=await preparePublicationFileVerification(s,checked,view=>{
   const current=read();
   if(current.stamp!==stamp)throw Error('MATERIALS_CHANGED');
   return prepare(view,current);
  },{maxRounds:4});
  return await checked(()=>repo.transaction(()=>{
   const commit=proof.recheck();
   return commit();
  }));
 }catch(error){
  if(error instanceof Error&&error.message==='PUBLICATION_PREPARATION_CHANGED')throw Error('MATERIALS_CHANGED');
  throw error;
 }finally{
  s.recordCorePerformancePhase(`${method}.fileVerification`,startedAt);
 }
}
