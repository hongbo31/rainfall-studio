import {ProviderTextRequestSchema,providerTextModelMatches,type ProviderTextRequest,type ProviderTextResult} from '../../shared/provider-text';
import {textProviderBaseUrls} from '../../shared/api-profiles';
import type {HttpTransport} from './yourmusic';
type Options={request:HttpTransport;credential:()=>Promise<string>;assertActive?:()=>void;providerId?:'deepseek'|'doubao';profileId?:string;profileRevision?:number;modelId?:string};
function errorCode(error:unknown){return error&&typeof error==='object'&&'code'in error&&typeof (error as {code?:unknown}).code==='string'?(error as {code:string}).code:'';}
function confirmedUnsentReason(error:unknown){
 const message=error instanceof Error?error.message:'';
 const code=errorCode(error);
 if(message==='TEXT_DISPATCH_BLOCKED')return 'TEXT_DISPATCH_BLOCKED';
 if(message==='WORKSPACE_CHANGED')return 'TEXT_WORKSPACE_CHANGED_BEFORE_DISPATCH';
 if(message==='OFFLINE_ACCEPTANCE_NETWORK_DISABLED')return 'TEXT_NETWORK_DISABLED';
 if(message==='HTTP_HOST_REJECTED')return 'TEXT_ENDPOINT_REJECTED';
 if(message==='HTTP_ADDRESS_REJECTED')return 'TEXT_DNS_ADDRESS_REJECTED';
 if(message==='HTTP_TLS_FAILED')return 'TEXT_TLS_FAILED_BEFORE_DISPATCH';
 if(message==='HTTP_CONNECT_TIMEOUT'||message==='HTTP_TIMEOUT')return 'TEXT_CONNECT_TIMEOUT_BEFORE_DISPATCH';
 if(message==='HTTP_REQUEST_FAILED')return 'TEXT_CONNECT_FAILED_BEFORE_DISPATCH';
 if(code==='EAI_AGAIN')return 'TEXT_DNS_TEMPORARY_FAILURE';
 if(['ENOTFOUND','EAI_NONAME','EAI_FAIL'].includes(code))return 'TEXT_DNS_LOOKUP_FAILED';
 if(message==='SECURE_STORAGE_UNAVAILABLE')return 'TEXT_SECURE_STORAGE_UNAVAILABLE';
 if(message==='CREDENTIAL_READ_FAILED')return 'TEXT_CREDENTIAL_STORAGE_READ_FAILED';
 if(message==='CREDENTIAL_DECRYPT_FAILED')return 'TEXT_CREDENTIAL_STORAGE_DECRYPT_FAILED';
 if(message==='CREDENTIAL_DATA_INVALID')return 'TEXT_CREDENTIAL_STORAGE_INVALID';
 if(message==='CREDENTIAL_IDENTITY_MISMATCH')return 'TEXT_CREDENTIAL_SCOPE';
 return 'TEXT_REQUEST_PREPARATION_FAILED';
}
function unknownDispatchReason(error:unknown){
 const message=error instanceof Error?error.message:'';
 const code=errorCode(error);
 if(message==='HTTP_TIMEOUT'||code==='ETIMEDOUT')return 'TEXT_HTTP_TIMEOUT_AFTER_DISPATCH';
 if(code==='ECONNRESET')return 'TEXT_HTTP_CONNECTION_RESET_AFTER_DISPATCH';
 if(message==='HTTP_RESPONSE_INVALID'||message==='HTTP_SIZE_LIMIT')return 'TEXT_HTTP_RESPONSE_INVALID_AFTER_DISPATCH';
 if(message==='HTTP_REQUEST_FAILED')return 'TEXT_HTTP_REQUEST_FAILED_AFTER_DISPATCH';
 return 'TEXT_OUTCOME_UNKNOWN';
}
export class ProviderTextAdapter{
 constructor(private options:Options){}
 async invoke(raw:ProviderTextRequest,assertDispatch?:()=>Promise<void>,onDispatched?:()=>void,
  onNetworkPhase?:(phase:'connected'|'dispatch_allowed'|'write_finished'|'response_headers'|'response_complete',elapsedMs:number)=>void):Promise<ProviderTextResult>{
  const input=ProviderTextRequestSchema.parse(raw);
  const base:ProviderTextResult={operationId:input.operationId,providerId:input.providerId,requestedModelId:input.modelId,status:'unknown',providerRequestId:null,providerModel:null,finishReason:null,httpStatus:null,usage:null,content:null,reason:'TEXT_OUTCOME_UNKNOWN'};
  for(const field of ['providerId','profileId','profileRevision','modelId'] as const)if(this.options[field]!==undefined&&this.options[field]!==input[field])return{...base,status:'confirmed_unsent',reason:'TEXT_CREDENTIAL_SCOPE'};
  let response,blocked=false,dispatched=false,dnsRetryCount=0;
  let startedAt=performance.now();
  const networkPhase=(phase:'connected'|'dispatch_allowed'|'write_finished'|'response_headers'|'response_complete',elapsedMs:number)=>{
   base.transport={stage:phase,elapsedMs};
   try{onNetworkPhase?.(phase,elapsedMs);}catch{/* Observability must not affect dispatch. */}
  };
  const checkDispatch=async()=>{
   try{await assertDispatch?.();}catch(error){
    blocked=error instanceof Error&&error.message==='TEXT_DISPATCH_BLOCKED';
    throw error;
   }
  };
  try{this.options.assertActive?.();const credential=await this.options.credential();this.options.assertActive?.();await checkDispatch();this.options.assertActive?.();
   if(!credential||/[\r\n]/.test(credential))return{...base,status:'confirmed_unsent',reason:'TEXT_CREDENTIAL_FORMAT'};
   const request={method:'POST' as const,url:textProviderBaseUrls[input.providerId]+'/chat/completions',purpose:'provider_text' as const,textPhase:input.phase,headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json',Accept:'application/json'},body:{model:input.modelId,messages:input.messages,thinking:{type:'disabled'},response_format:{type:'json_object'},max_tokens:input.maxOutputTokens,stream:false},assertActive:this.options.assertActive,assertDispatch:checkDispatch,onNetworkPhase:networkPhase,onDispatch:()=>{
    dispatched=true;
    try{onDispatched?.();}catch{/* Observing the transport must not prevent dispatch. */}
   }};
   for(;;){
    startedAt=performance.now();base.transport={stage:'preflight',elapsedMs:0};
    try{response=await this.options.request(request);break;}
    catch(error){
     // DNS EAI_AGAIN happens before HttpTransport.onDispatch. One bounded retry is safe:
     // any error after the request boundary stays unknown and is never resubmitted.
     if(dispatched||errorCode(error)!=='EAI_AGAIN'||dnsRetryCount>=1)throw error;
     dnsRetryCount++;
     await new Promise(resolve=>setTimeout(resolve,300));
     this.options.assertActive?.();
    }
   }
  }catch(error){
   if(base.transport)base.transport={...base.transport,elapsedMs:Math.min(3_600_000,Math.max(0,performance.now()-startedAt))};
   if(blocked)return{...base,status:'confirmed_unsent',reason:'TEXT_DISPATCH_BLOCKED'};
   if(!dispatched)return{...base,status:'confirmed_unsent',reason:confirmedUnsentReason(error)};
   return{...base,reason:unknownDispatchReason(error)};
  }
  const b=response.body,safe=(v:unknown,max:number)=>typeof v==='string'&&v.trim().length>0&&v.length<=max?v:null;
  const metadata={...base,httpStatus:response.status,providerRequestId:safe(b?.id,500),providerModel:safe(b?.model,200),finishReason:safe(b?.choices?.[0]?.finish_reason,100)};
  // Error responses commonly omit usage. Classify clear balance/quota failures
  // before usage validation so they are not mistaken for an unknown receipt.
  const providerError=b?.error;
  const providerErrorCode=typeof providerError?.code==='string'?providerError.code.toLowerCase():'';
  const errorType=typeof providerError?.type==='string'?providerError.type.toLowerCase():'';
  const errorMessage=typeof providerError?.message==='string'?providerError.message.toLowerCase():'';
  const creditErrorCodes=new Set(['insufficient_quota','insufficient_balance','billing_hard_limit_reached','quota_exceeded','credits_exhausted','payment_required']);
  const explicitCreditMessage=/(insufficient[_ -](?:account[_ -])?(?:balance|quota|credits?)|(?:balance|quota|credits?)\s+(?:is\s+)?(?:insufficient|exhausted|depleted|too low)|(?:余额|额度|点数|积分)(?:不足|已用尽|耗尽)|账户余额不足)/i.test(errorMessage);
  if(response.status===402||creditErrorCodes.has(providerErrorCode)||creditErrorCodes.has(errorType)||explicitCreditMessage)
   return{...metadata,status:'invalid',reason:'TEXT_PROVIDER_CREDITS_REQUIRED'};
  const prompt=b?.usage?.prompt_tokens,completion=b?.usage?.completion_tokens,cached=input.providerId==='deepseek'?b?.usage?.prompt_cache_hit_tokens:(b?.usage?.prompt_tokens_details?.cached_tokens??0);
  if(![prompt,completion,cached].every(v=>Number.isInteger(v)&&v>=0&&v<=10_000_000)||cached>prompt)return{...metadata,reason:'TEXT_USAGE_UNKNOWN'};
  if(input.providerId==='deepseek'&&(!Number.isInteger(b?.usage?.prompt_cache_miss_tokens)||b.usage.prompt_cache_miss_tokens<0||cached+b.usage.prompt_cache_miss_tokens>prompt))return{...metadata,reason:'TEXT_USAGE_UNKNOWN'};
  if(!providerTextModelMatches(input,metadata.providerModel))return{...metadata,reason:'TEXT_MODEL_UNVERIFIED'};
  const measured={...metadata,usage:{promptTokens:prompt,completionTokens:completion,cachedTokens:cached}};
  if(response.status!==200||!metadata.providerRequestId||metadata.finishReason!=='stop')return{...measured,status:'invalid',reason:'TEXT_RESPONSE_METADATA_INVALID'};
  const content=b?.choices?.[0]?.message?.content;
  if(typeof content!=='string'||Buffer.byteLength(content,'utf8')>1_000_000)return{...measured,status:'invalid',reason:'TEXT_CONTENT_INVALID'};
  return{...measured,status:'complete',content,reason:null};
 }
}
