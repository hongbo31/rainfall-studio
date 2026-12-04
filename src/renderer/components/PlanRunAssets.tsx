import React,{useState} from 'react';
import {useStudio,useStudioRequest} from '../context';
import {studioMediaUrl} from '../browser-studio';
import CoverInbox from './CoverInbox';
import PlanCoverRecovery from './PlanCoverRecovery';
import type {PlanCenterItem,PlanCenterRun} from '../../shared/plan-center';
const labels:Record<string,string>={local_queue:'本地队列',blocked:'需处理',preparing:'准备中',prepared:'已准备',awaiting_authorization:'待账号授权',awaiting_confirmation:'待提交确认',unknown:'结果未知，核对原任务',reviewing:'审核中',published:'已发布',rejected:'已驳回',stopped:'已停止',received:'已接收',attached:'已关联本项',late:'迟到结果，已留存',expired:'已过期，已留存',projected:'已导出至授权桥目录',unchanged:'桥文件已是最新',not_configured:'尚未配置桥目录',disabled:'桥已停用',ALBUM_CREATE_UNAVAILABLE:'新建专辑尚无可信执行能力',ALBUM_APPEND_UNAVAILABLE:'追加专辑尚未验证',PLAN_RECORDING_CHANGED:'录音已变更，请试听并重新选择版本。',RIGHTS_ATTESTATION_REQUIRED:'请确认本版材料和授权依据'};
const label=(v?:string)=>v?(labels[v]??v):'';
export default function PlanRunAssets({item,run,catalog,workPicker,status,busy,act,coverRequestId}:{item:PlanCenterItem;run:PlanCenterRun;catalog:any;workPicker:{items:any[];loading:boolean;hasMore:boolean;loadingMore:boolean;loadMore:()=>Promise<void>};status:any;busy:boolean;act:(fn:()=>Promise<any>)=>Promise<void>;coverRequestId?:string}){
 const {go}=useStudio();const call=useStudioRequest();const [workId,setWorkId]=useState(''),[workSearch,setWorkSearch]=useState(''),[rights,setRights]=useState(''),[attestedMaterial,setAttestedMaterial]=useState<string|null>(null);
 const [coverRecoveryOpen,setCoverRecoveryOpen]=useState(false);
 const music=status?.music?.find((x:any)=>x.itemId===item.id),materials=status?.materials?.find((x:any)=>x.itemId===item.id);
 const recordings:PlanCenterItem['versions']=materials?.availableVersions??item.versions;
 const recordingChanged=materials?.reason==='PLAN_RECORDING_CHANGED';
 const materialIdentity=JSON.stringify([item.id,item.workId,materials?.workRevision,item.selectedVersion,materials?.selectedVersion,materials?.audio?.sha256,materials?.cover?.sha256,materials?.lyrics?.plainHash]);
 const consent=attestedMaterial===materialIdentity;
 const setConsent=(checked:boolean)=>setAttestedMaterial(checked?materialIdentity:null);
 const links=status?.publication?.filter((x:any)=>x.itemId===item.id)??[];
 const requests=status?.dot?.requests?.filter((x:any)=>x.itemId===item.id)??[],associations=status?.dot?.associations?.filter((x:any)=>x.itemId===item.id)??[];
 const eligible=workPicker.items.filter((w:any)=>w.artistId===run.snapshot.artistId&&(w.assets?.audio_A||w.assets?.audio_B)&&w.title.toLocaleLowerCase().includes(workSearch.trim().toLocaleLowerCase()));
 const selected=eligible.find((x:any)=>x.id===workId);
 const creation=run.snapshot.material.source==='creation'||!!run.snapshot.workflow;
 const automatic=run.snapshot.material?.source==='pule_prompt'&&!!run.snapshot.fanqie&&run.snapshot.authorization.publish;
 const locked=run.stopRequested||!!item.materials||links.some((x:any)=>x.publicationTaskId);
 const coverOnly=run.snapshot.outputs.cover&&!run.snapshot.outputs.music;
 const runEnded=run.stopRequested||['completed','stopped','failed'].includes(run.state);
 return <div className="plan-linked-assets">
  {item.workId&&(coverRequestId||item.reason==='COVER_REQUIRED'&&(creation||run.snapshot.material.source==='pule_prompt'))&&
   <CoverInbox key={item.id+':'+item.workId} workId={item.workId} itemId={item.id} requestId={coverRequestId} disabled={locked||runEnded}/>}
  {!item.workId&&coverOnly&&['COVER_REFRESH_REQUIRED','COVER_REQUIRED'].includes(item.reason??'')&&!!item.material?.finalRevision&&
   <button type="button" disabled={busy||runEnded} onClick={()=>void act(async()=>{
     const final=item.material!.finalRevision as any;
     await call('planCenter.prepareCoverWork',{itemId:item.id,expectedFinalDraftId:final.draftId,expectedFinalPairHash:final.pairHash});
     setCoverRecoveryOpen(true);
   })}>保存最终歌词并更新封面</button>}
  {item.workId&&coverOnly&&<div>
   <button type="button" aria-expanded={coverRecoveryOpen} onClick={()=>setCoverRecoveryOpen(open=>!open)}>更新最终歌词封面</button>
   {coverRecoveryOpen&&<PlanCoverRecovery key={item.workId} workId={item.workId} busy={busy} locked={runEnded} act={act}/>}
  </div>}
  {requests.map((r:any)=><details key={r.requestId}><summary>dot 请求 · v{r.revision} · {r.requestId}</summary><p>准确请求与身份已持久化；外部 dot 应回传完整 requestEcho。</p><pre>{JSON.stringify(r,null,2)}</pre></details>)}
  {associations.map((a:any)=><p key={a.requestId+a.candidateId}>dot 回包：{label(a.status)} · 修订 {a.revision}{a.late?' · 停止后或迟到结果不会启动后续生成':''}</p>)}
  {run.snapshot.material.source==='dot'&&!!status?.dot?.bridgeProjection&&<p className="muted">桥状态：{label(status.dot.bridgeProjection.state)} {label(status.dot.bridgeProjection.reason)}{status.dot.bridgeProjection.file&&<code>{status.dot.bridgeProjection.file}</code>}</p>}
  {music&&<div className="plan-execution-summary"><strong>音乐执行 · {label(music.state)}</strong><p>原任务 {music.operationId??'尚未派发'} · {music.stage??''}</p>{music.costUnknown&&<p className="plan-warning">实际扣费未知：预算预留保持冻结，继续回收原任务，不自动重复提交。</p>}{music.reasons?.length>0&&<p>{music.reasons.map(label).join(' · ')}</p>}</div>}
  {!item.workId&&run.snapshot.music.route==='manual'&&run.snapshot.outputs.music&&<div className="plan-bind-work"><label>绑定已有音频作品<input type="search" aria-label={`搜索已有作品 ${item.ordinal}`} placeholder="搜索同作者的歌曲" value={workSearch} onChange={e=>setWorkSearch(e.target.value)}/><select aria-label={`绑定已有作品 ${item.ordinal}`} value={workId} onChange={e=>setWorkId(e.target.value)}><option value="">请选择同作者、同标题及最终歌词的作品</option>{eligible.map((w:any)=><option key={w.id} value={w.id}>{w.title} · {[w.assets?.audio_A&&'A',w.assets?.audio_B&&'B'].filter(Boolean).join('/')}</option>)}</select></label>{workPicker.loading&&<small role="status">正在读取前 100 首符合条件的作品…</small>}{workPicker.hasMore&&<button type="button" disabled={workPicker.loadingMore} onClick={()=>void workPicker.loadMore()}>{workPicker.loadingMore?'正在读取…':'加载更多作品'}</button>}<button disabled={busy||locked||!selected} onClick={()=>void act(()=>call('planCenter.bindWork',{itemId:item.id,workId,expectedWorkRevision:selected.revision,expectedAudioAssets:{audio_A:selected.assets?.audio_A,audio_B:selected.assets?.audio_B}}))}>绑定原始音频</button></div>}
  {item.workId&&<><div className="section-title"><strong>已关联作品</strong><button className="link-button" onClick={()=>go('track',item.workId)}>打开作品详情 →</button></div><div className="plan-audio-grid">{recordings.map(v=><div className={'plan-audio-version '+(!recordingChanged&&item.selectedVersion===v.version?'selected':'')} key={v.version}><strong>版本 {v.version}{!recordingChanged&&item.selectedVersion===v.version?' · 已选':''}</strong>{v.assetId?<audio controls preload="none" src={studioMediaUrl(`media://asset/${v.assetId}`)} aria-label={`试听版本 ${v.version}`}/>:<p>音频尚未到达，无法试听</p>}{!automatic&&<button disabled={busy||locked||!v.assetId||(run.snapshot.music.versionPolicy==='first'&&v.version!=='A')} onClick={()=>void act(async()=>{await call('planCenter.selectVersion',{itemId:item.id,version:v.version,expectedAssetId:v.assetId,expectedAudioHash:v.sha256});setConsent(false)})}>选择 {v.version}</button>}<small>{v.externalId??'本地原始音频'}</small></div>)}</div>{run.snapshot.outputs.music&&!recordings.length&&<p>原任务音频尚未下载，无法试听。</p>}
  {automatic&&item.materials&&<p role="status">已准备发布材料 · 版本 {item.selectedVersion}</p>}
  {!creation&&!automatic&&(run.snapshot.outputs.music||run.snapshot.authorization.publish)&&(materials?.reason?<p role="status">{label(materials.reason)}</p>:materials&&<div className="plan-material-review"><h4>本版发布材料</h4><p>{materials.title} · 选取 {materials.selectedVersion??'待选择'}</p>{materials.cover?<img src={`media://asset/${materials.cover.assetId}`} alt="当前绑定封面"/>:<p>缺少封面，请打开作品导入。</p>}<p>音频 {materials.audio?'已验证本地文件':'缺失'} · 歌词对齐 {materials.lyrics?.alignmentConfirmed?'已确认':'待确认'}</p><details><summary>检查最终歌词与素材哈希</summary><pre>{materials.lyrics?.plainText}</pre><code>{materials.audio?.sha256}</code><code>{materials.cover?.sha256}</code></details><label>授权依据说明<textarea aria-label={`材料授权依据 ${item.ordinal}`} disabled={locked} value={rights} onChange={e=>setRights(e.target.value)} placeholder="说明词曲、录音、封面及表演的授权来源"/></label><label className="check"><input aria-label={`确认本版材料 ${item.ordinal}`} type="checkbox" disabled={locked} checked={consent} onChange={e=>setConsent(e.target.checked)}/>我已试听所选音频、核对最终歌词与封面，确认授权依据适用于本版材料</label><button disabled={busy||locked||!consent||rights.trim().length<10||!item.selectedVersion||!materials.audio||!materials.cover} onClick={()=>void act(()=>call('planCenter.confirmMaterials',{itemId:item.id,expectedWorkRevision:materials.workRevision,audioHash:materials.audio.sha256,coverHash:materials.cover.sha256,lyricsHash:materials.lyrics.plainHash,rightsStatement:rights,confirmed:true}))}>确认材料并继续</button>{materials.consent&&<p className="muted">已有用户声明记录；供应商许可尚未由本应用验证。</p>}</div>)}
  </>}
  {!!links.length&&<div className="plan-publication-journal"><h4>平台发布回读</h4>{links.map((x:any)=><p key={x.id}>{catalog?.platforms.find((p:any)=>p.id===x.platform)?.label??x.platform} · {catalog?.accounts.find((a:any)=>a.id===x.accountId)?.label??x.accountId} · {label(x.state)} · {x.onlineVerified?'已有当前账号线上凭据':'尚无线上完成凭据'}<br/><span className="muted">{label(x.reason)}</span></p>)}<button onClick={()=>go('publish')}>查看同一发布队列 →</button></div>}
 </div>;
}
