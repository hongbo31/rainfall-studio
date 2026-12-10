import React,{useEffect,useState} from 'react';
import {manualCoverPrices,paidCoverModelId,supportsManualCover} from '../../shared/api-profiles';
import {useStudioRequest} from '../context';
export default function CoverInbox({workId,itemId,requestId,disabled}:{workId:string;itemId:string;requestId?:string;disabled:boolean}){
 const call=useStudioRequest();const [state,setState]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[open,setOpen]=useState(false);
 const firstRead=React.useRef(false);
 useEffect(()=>{firstRead.current=false;setState(null);setError('');setOpen(false);},[workId,itemId,requestId,call]);
 useEffect(()=>{let active=true;const read=(automatic=false)=>void call('cover.inboxStatus',{workId},automatic?'automatic':'interactive').then(rows=>{
  if(!active)return;
  const entries=rows.filter((row:any)=>!row.manualGeneration&&!row.variant&&row.state!=='superseded');
  const scoped=requestId?entries.find((row:any)=>row.planItemId===itemId&&row.requestId===requestId):
   entries.findLast((row:any)=>row.planItemId===itemId)??entries.findLast((row:any)=>!row.planItemId);
  setState(scoped??null);
 }).catch(()=>{});
  if(document.visibilityState!=="hidden"&&(!firstRead.current||open)){firstRead.current=true;read();}
  const timer=setInterval(()=>{if(document.visibilityState!=="hidden")read(true);},open?5000:30000);
  const onVisible=()=>{if(document.visibilityState!=="hidden"){firstRead.current=true;read(true);}};
  document.addEventListener("visibilitychange",onVisible);
  return()=>{active=false;clearInterval(timer);document.removeEventListener("visibilitychange",onVisible)};
 },[workId,itemId,requestId,call,open]);
 const paidRetry = paidCoverModelId(state?.modelId);
 const retryProvider = state?.provider==='doubao_image'?'豆包':'智谱';
 const generationError: Record<string,string> = {
  HTTP_ADDRESS_REJECTED:'封面域名未解析到可用的公网地址，出图请求未发送。请检查网络后重试封面。',
  CREDENTIAL_REQUIRED:'请在平台管理保存图像模型的 API Key。',
  SECURE_STORAGE_UNAVAILABLE:'凭据存储当前不可用，请在平台管理核对图像模型账号。',
  IMAGE_HTTP_401:'请核对图像模型的 API Key。',
  IMAGE_HTTP_403:'请核对所选模型的开通状态和账号权限。',
  IMAGE_HTTP_429:'图像服务限流，请稍后再试。',
  IMAGE_DOWNLOAD_URL_REJECTED:'已出图，图片地址校验失败。',
  IMAGE_DOWNLOAD_FAILED:'已出图，图片下载失败。',
  HTTP_DNS_FAILED:'无法解析图像服务域名，请核对 DNS 或网络代理设置。',
  HTTP_TLS_FAILED:'图像服务的 HTTPS 校验失败，请核对网络。',
  HTTP_CONNECT_TIMEOUT:'连接图像服务超时，请检查网络后重试封面。',
  HTTP_TIMEOUT:'图像服务超时，请先核对原请求结果。',
  COVER_IMAGE_OUTCOME_UNCONFIRMED:'请核对原请求结果，并将对应图片放入专属目录。',
  ZHIPU_COVER_CONFIG_REQUIRED:'请在平台管理选择可用的默认图像模型。',
  COVER_GENERATION_CONFIG_CHANGED:'封面配置已变化，请核对配置后重试。',
  IMAGE_MODEL_CONFIRMATION_REQUIRED:'封面模型已变化，请重新打开页面核对模型和费用。',
  COVER_CONTEXT_CHANGED:'作品内容已变化，请重新生成封面。',
 };
 const reason=state?.reason==='COVER_VERSION_DUPLICATE_IMAGE'?'A、B 两版需要不同的封面。':state?.reason==='COVER_INBOX_MULTIPLE_IMAGES'?'目录中有多张封面，请只保留一张。':
  state?.reason==='COVER_INBOX_DUPLICATE_IMAGE'?'这张图已用于其他作品，请换一张。':state?.reason?'请核对图片和作品内容。':'';
 const generation=state?.generation?.state;
 const addressRejected=generation==='failed'&&state.generation.reason==='HTTP_ADDRESS_REJECTED';
 const generationReason=generation==='failed'||generation==='unknown'
  ?generation==='unknown'&&state.generation.reason==='HTTP_ADDRESS_REJECTED'
   ?'请先核对原请求结果。':generationError[state.generation.reason]??''
  :'';
 const canRetry=state?.state==='waiting'&&state.reason!=='COVER_CONTEXT_CHANGED'&&state.planItemId&&supportsManualCover(state.provider)&&
  generation==='failed';
 const retry = async () => {
  setBusy(true);setError('');
  try {
   const queued=await call('cover.retryImage',{workId,requestId:state.requestId,...(paidRetry?{confirmedModelId:paidRetry}:{})});
   setState({...queued,provider:state.provider,modelId:state.modelId});
  } catch(e) {setError(e instanceof Error?generationError[e.message]??e.message:'封面重试未完成。');}
  finally {setBusy(false);}
 };
 const status=state?.state==='received'?'封面已匹配':state?.state==='superseded'?'已换用新目录':
  generation==='dispatching'||generation==='downloaded'?'正在生成或导入封面':
  generation==='unknown'?'生成结果待核对，可导入封面':generation==='failed'?'出图失败，可导入封面':'等待图片';
 return <details onToggle={event=>setOpen(event.currentTarget.open)}>
 <summary>导入专属封面{addressRejected?' · 封面网络地址校验失败':generation==='unknown'?' · 生成结果待核对':generation==='failed'?' · 出图失败':''}</summary>
 <div className="cover-inbox">
 {canRetry&&<button type="button" disabled={disabled||busy} onClick={()=>void retry()}>
  重试{retryProvider}封面{paidRetry?`（${manualCoverPrices[paidRetry]}）`:''}
 </button>}
 {state&&<><label>图片保存目录<input readOnly value={state.directory} aria-label="图片保存目录" onFocus={e=>e.target.select()}/></label><small>cover.png / jpg / webp · 只放一张方图 · {state.coverResolution?`目标 ${state.coverResolution} × ${state.coverResolution}`:'建议 2048 × 2048 以上'}</small><p role="status">{status}{reason&&' · '+reason}</p></>}
 {generationReason&&<p>{generationReason}</p>}
 {error&&<p role="alert">{error}</p>}</div></details>;
}
