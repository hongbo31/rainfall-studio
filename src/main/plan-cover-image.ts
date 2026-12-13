import type {ApiCredentials} from './api-credentials';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {COVER_API_IMAGE_MAX_BYTES,COVER_IMAGE_POLICY,coverResolutionSchema} from '../shared/cover-handoff';
import {platformImageFailure} from '../shared/platform-image';

type ImageTask = {
  requestId: string;
  attemptId?: string;
  profileId: string;
  expectedRevision: number;
  modelId?: string;
  manualGeneration?: boolean;
};

export async function resizeCover(bytes:Buffer,rawResolution:unknown,outputFormat?:'jpeg') {
  const size=rawResolution===undefined?undefined:coverResolutionSchema.parse(rawResolution);
  const image=sharp(bytes,{limitInputPixels:COVER_IMAGE_POLICY.maxPixels});
  const {width,height,pages,format}=await image.metadata();
  if(!width||height!==width||width<COVER_IMAGE_POLICY.minEdge||width>COVER_IMAGE_POLICY.maxEdge||(pages??1)>1)
    throw Error('IMAGE_DIMENSIONS');
  if((size===undefined||width===size)&&(!outputFormat||format===outputFormat)){
    await image.stats();
    return bytes;
  }
  const resized=image.resize(size,size);
  const output=await resized.clone().jpeg({quality:85,mozjpeg:true}).toBuffer();
  return output.length<=COVER_API_IMAGE_MAX_BYTES ? output : resized.jpeg({quality:65,mozjpeg:true}).toBuffer();
}

const fallbackFailures=new Set([
  'IMAGE_OUTCOME_UNKNOWN','IMAGE_DOWNLOAD_FAILED','IMAGE_DOWNLOAD_URL_REJECTED','IMAGE_DIMENSIONS','IMAGE_RESPONSE_INVALID',
  'HTTP_ADDRESS_REJECTED','HTTP_DNS_FAILED','HTTP_TLS_FAILED','HTTP_CONNECT_TIMEOUT','HTTP_TIMEOUT','HTTP_REQUEST_FAILED',
]);

function coverFailureCode(error:unknown){
  const code=platformImageFailure(error).code;
  return code==='IMAGE_OPERATION_FAILED'&&error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:code;
}

function localCover(requestId:string,resolution?:number){
  const seed=createHash('sha256').update(requestId).digest();
  const hue=Math.floor(seed.readUInt16BE() * 360 / 65536);
  const x=210+seed[2]*2;
  const y=170+seed[3];
  const size=resolution??COVER_IMAGE_POLICY.targetEdge;
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
    <defs>
      <linearGradient id="sky" x2="20%" y2="100%">
        <stop stop-color="hsl(${hue}, 45%, 16%)"/><stop offset="1" stop-color="hsl(${(hue+52)%360}, 38%, 52%)"/>
      </linearGradient>
      <radialGradient id="glow">
        <stop stop-color="#fff2d1" stop-opacity=".56"/><stop offset="1" stop-color="#fff2d1" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="1024" height="1024" fill="url(#sky)"/>
    <circle cx="${x}" cy="${y}" r="210" fill="url(#glow)"/>
    <circle cx="${x}" cy="${y}" r="${40+seed[4]%32}" fill="#fff2d1" opacity=".86"/>
    <path d="M0 655 Q${250+seed[5]} ${310+seed[6]} 630 633 T1024 599 V1024 H0Z" fill="hsl(${(hue+20)%360}, 30%, 32%)"/>
    <path d="M0 756 Q${120+seed[7]} 600 585 775 T1024 683 V1024 H0Z" fill="hsl(${(hue+8)%360}, 38%, 22%)"/>
    <path d="M0 867 Q${260+seed[8]} ${660+seed[9]} 640 861 T1024 845 V1024 H0Z" fill="hsl(${hue}, 44%, 12%)"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({quality:88}).toBuffer();
}

export function createPlanCoverImageRunner(options:{
  rpc:(method:string,input?:unknown)=>Promise<any>;
  credentials:Pick<ApiCredentials,'apiCredentialStatus'|'generatePlanCover'>;
  available:()=>boolean;
  generation:()=>number;
}){
  let busy=false;
  const log=async(attemptId:string|undefined,action:string,target:string,outcome:'started'|'succeeded'|'failed',
    durationMs?:number,reason?:string)=>{
    if(!attemptId)return;
    await options.rpc('internal.planCenter.stepLog',{attemptId,action,target,outcome,
      ...(durationMs===undefined?{}:{durationMs}),...(reason?{reason}:{})}).catch(()=>undefined);
  };
  async function rpc(action:string,input:unknown={}){
    const result=await options.rpc('internal.planCoverImage.'+action,input);
    if(!result.ok)throw Error(result.error?.code??'IMAGE_OPERATION_FAILED');
    return result.value;
  }
  return {
    async pump(){
      if(busy||!options.available())return;
      busy=true;
      const generation=options.generation();
      const current=()=>options.available()&&generation===options.generation();
      const guard=()=>{if(!current())throw Error('WORKSPACE_CHANGED');};
      try{
        const tasks:ImageTask[]=await rpc('list');
        for(const {requestId,attemptId,profileId,expectedRevision,modelId,manualGeneration} of tasks){
          guard();
          const scope={requestId};
          let dispatched=false;
          let fallback: {reason:string;unknown:boolean}|undefined;
          try{
            const statusStarted=performance.now();
            await log(attemptId,'等待','封面服务凭据', 'started');
            const status=await options.credentials.apiCredentialStatus({profileId});
            await log(attemptId,'等待','封面服务凭据', 'succeeded',Math.round(performance.now()-statusStarted));
            guard();
            if(!status.configured)throw Error(status.failureCode??'CREDENTIAL_REQUIRED');
            const task=await rpc('prepare',scope);
            let cover:Buffer;
            try{
              const generationStarted=performance.now();
              await log(attemptId,'等待','封面生成服务','started');
              const bytes=await options.credentials.generatePlanCover({profileId,expectedRevision,...(modelId?{modelId}:{})},task.prompt,async()=>{
                guard();
                await rpc('dispatch',scope);
                await log(attemptId,'提交','封面生成服务','succeeded');
                dispatched=true;
                guard();
              },guard,task.coverResolution);
              await log(attemptId,'等待','封面生成服务','succeeded',Math.round(performance.now()-generationStarted));
              guard();
              cover=await resizeCover(bytes,task.coverResolution).catch(error=>{
                if(error instanceof Error&&error.message==='IMAGE_DIMENSIONS')throw error;
                throw Error('IMAGE_RESPONSE_INVALID',{cause:error});
              });
            }catch(error){
              guard();
              const reason=coverFailureCode(error);
              if(manualGeneration||!(/^IMAGE_HTTP_[45]\d{2}$/.test(reason)||fallbackFailures.has(reason)))throw error;
              fallback={reason,unknown:dispatched&&(!/^IMAGE_HTTP_4\d\d$/.test(reason)||reason==='IMAGE_HTTP_408')};
              cover=await localCover(requestId,task.coverResolution);
            }
            guard();
            await rpc('receive',{...scope,bytes:new Uint8Array(cover),...(fallback?{fallback}:{})});
            return;
          }catch(error){
            if(!current())return;
            const code=coverFailureCode(error);
            if(!manualGeneration&&!dispatched&&['COVER_IMPORT_PENDING','COVER_SCOPE_MISMATCH'].includes(code))continue;
            const reason=fallback?.reason??code;
            const unknown=fallback?.unknown??(dispatched&&!/^IMAGE_HTTP_4\d\d$/.test(reason));
            await log(attemptId,'封面生成异常','封面生成服务','failed',undefined,reason);
            await rpc('failure',{...scope,unknown,reason});
            if(dispatched)return;
          }
        }
      }finally{busy=false;}
    },
  };
}
