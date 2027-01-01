import React, {useEffect, useRef, useState} from 'react';
import {useStudio, useStudioRequest, localMusicians, names} from '../context';
import HelpNote from '../components/HelpNote';
import GenerationRoutes from '../components/GenerationRoutes';
import PlanMusicFields from '../components/PlanMusicFields';
import MusicStylePicker from '../components/MusicStylePicker';
import PlanFanqieFields from '../components/PlanFanqieFields';
import ProviderPlanStatus from '../components/ProviderPlanStatus';
import PlanRunAssets from '../components/PlanRunAssets';
import PlanAlbumFields from '../components/PlanAlbumFields';
import PlanAlbumOperations from '../components/PlanAlbumOperations';
import PlanWorkflowForm, {PlanWorkflowSummary, planWorkflowLabel} from '../components/PlanWorkflowForm';
import PlanLyricReview from '../components/PlanLyricReview';
import { DoubaoPlanRecord } from '../components/DoubaoLyricAutomation';
import QishuiPublisher from '../components/QishuiPublisher';
import QishuiStudioAutomation from '../components/QishuiStudioAutomation';
import LoadingIndicator from '../components/LoadingIndicator';
import ExecutionStepLogs from '../components/ExecutionStepLogs';
import {BrowserExecutionStepLogs} from '../components/AutomationStepLogHistory';
import {MiguFailureScreenshotDetails} from '../components/MiguAutomation';
import {AutomationFailureScreenshot,AutomationStageScreenshot,automationStageFailure,failedAutomationStage,useAutomationRunFailures} from '../components/AutomationScreenshotButton';
import {usePlanCenterData} from '../use-plan-center-data';
import {usePublicationPlatforms} from '../use-publication-platforms';
import {membershipPolicyIssue} from '../membership-policy-view';
import {useWorkCatalog} from '../use-works';
import type {PlanWorkflowPublicationStatus} from '../../shared/plan-workflow-publication';
import {canRetryQishuiAiRelease,QishuiAiConversationUrlSchema,QishuiAiPublishUrlSchema,QishuiProjectUrlSchema} from '../../shared/qishui';
import {musicAssetProgressLabel,needsOutcomeCheck,noStageReason,planExecutionMessage as message,planStageLabels as stageLabels,
 planStageStatus,qishuiReceiptPending,qishuiStudioProgressLabel,qishuiOriginalPairStatus,resumeOriginalPairLabel,showsStageDiagnostics,sunoWavFailureMessage,textProviderCreditsRequired} from '../plan-execution-labels';
import {isLocalPublicationWorkflow,isQishuiStudioWorkflow,localPublicationPlatform,workflowPublicationPlatforms} from '../../shared/plan-workflow-graph';
import {browserMusicProviders,workflowBrowserMusic} from '../../shared/plan-workflow-fields';
import {planDashboardPageSizes,planGenerationCountLimit,planHistoryPageSize,planRunActive} from '../../shared/plan-center';
import {canResumeLyricResponse,isLyricFormatIssue,lyricNoveltyRetryLimit} from '../../shared/lyric-writing';
import {downloadArchiveFolderParts} from '../../shared/download-archive';
import {sunoWavIdentityMissing} from '../../shared/pule-browser';
import {workflowNodesCatalog} from '../../shared/platform-directory';
import type {PlanCenterPlan, PlanCenterPlanInput, PlanCenterReconcileObservation, PlanCenterRunDetail, PlanCenterRun, PlanCenterStageAttempt, PlanRunSummary} from '../../shared/plan-center';

const runSources: Record<PlanCenterRun['source'], string> = {
 publication_task:'任务中心', scheduled:'定时', directory:'目录', debug:'调试', manual:'手动',
};
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
 timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
const formatTime=(stamp:string)=>timeFormat.format(new Date(stamp));
const observationSources:Record<PlanCenterReconcileObservation['source'],string>={
 user:'用户记录', system:'系统核对', provider:'供应商回执',
};
const observationStatuses:Record<PlanCenterReconcileObservation['status'],string>={
 succeeded:'确认成功', failed:'确认失败', not_found:'暂未查到结果', pending:'仍待核对',
};
function StageReconciliationObservations({observations}:{observations:PlanCenterReconcileObservation[]}) {
 return <section className="plan-reconciliation-observations" aria-label="核对记录">
  <h4>核对记录</h4>
  <ol>
   {observations.map((observation,index)=>{
    const {status,source,observedAt,actor,evidenceId,reason}=observation;
    const validTime=Number.isFinite(Date.parse(observedAt));
    const maskIdentifier=(value:string)=>value.length>1?`…${value.slice(-Math.min(4,Math.floor(value.length/2)))}`:'…';
    const maskedEvidence=maskIdentifier(evidenceId);
    return <li key={`${observedAt}:${index}`}>
     <p><strong>{observationStatuses[status]}</strong> · {observationSources[source]} · {validTime
      ? <time dateTime={observedAt}>{formatTime(observedAt)}</time> : '时间未记录'}</p>
     <p>证据 ID <code>{maskedEvidence}</code>{actor&&actor!=='local-user'&&` · 操作者 ${maskIdentifier(actor)}`}</p>
     {reason&&<p>{message(reason)}</p>}
    </li>;
   })}
  </ol>
 </section>;
}
function ManualReconciliationEntry({busy,onSave}:{busy:boolean;onSave:(status:PlanCenterReconcileObservation['status'],reason:string)=>void}) {
 const [status,setStatus]=useState<PlanCenterReconcileObservation['status']>('not_found');
 const [reason,setReason]=useState('');
 return <details className="plan-manual-reconciliation">
  <summary>记录人工核对</summary>
  <form onSubmit={event=>{event.preventDefault();if(reason.trim())onSave(status,reason.trim());}}>
   <label>核对结论<select value={status} onChange={event=>setStatus(event.target.value as PlanCenterReconcileObservation['status'])}>
    <option value="not_found">暂未查到</option><option value="pending">仍在处理中</option>
    <option value="succeeded">已确认成功</option><option value="failed">已确认失败</option>
   </select></label>
   <label>核对依据<textarea required maxLength={2000} value={reason} onChange={event=>setReason(event.target.value)}
    placeholder="写明查看了哪个供应商页面、回执或任务记录"/></label>
   <p>此记录只保存核对过程，不会改变阶段状态或允许重试。</p>
   <button type="submit" disabled={busy||!reason.trim()}>保存核对记录</button>
  </form>
 </details>;
}
function stageDiagnostics(createdAt:string,updatedAt:string,taskId?:string,localJob=false){
 const started=Date.parse(createdAt),updated=Date.parse(updatedAt);
 const minutes=Math.max(0,Math.floor((Date.now()-started)/60_000));
 const elapsed=minutes===0?'不足 1 分钟':minutes<60?`${minutes} 分钟`:`${Math.floor(minutes/60)} 小时 ${minutes%60} 分钟`;
 const displayId=taskId&&(localJob||taskId.length<=8?taskId:`${taskId.slice(0,4)}…${taskId.slice(-4)}`);
 return [
  `${localJob?'作词任务':'外部任务'} ${displayId||'未记录'}`,
  Number.isFinite(started)&&`距阶段开始 ${elapsed}`,
  Number.isFinite(updated)&&`本地记录更新 ${formatTime(updatedAt)}`,
 ].filter(Boolean).join(' · ');
}
type LyricSimilarityEvidence = {
 confidence?:'high'|'advisory';
 matchType?:'single-line'|'adjacent-lines';
 referenceTitle?:string;
 matchedLines:string[];
 referenceCreativeSummary?:string;
 attempts?:number;
 attemptLimit?:number;
 noveltyAttempts?:number;
};
function lyricSimilarityEvidence(result:PlanCenterStageAttempt['result']):LyricSimilarityEvidence|undefined{
 const raw=result?.lyricSimilarity;
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return;
 const value=raw as Record<string,unknown>;
 const confidence=value.confidence==='high'||value.confidence==='advisory'?value.confidence:undefined;
 const matchType=value.matchType==='single-line'||value.matchType==='adjacent-lines'?value.matchType:undefined;
 const matchedLines=Array.isArray(value.matchedLines)
  ? value.matchedLines.filter((line):line is string=>typeof line==='string'&&!!line.trim()).slice(0,3) : [];
 if(!confidence&&!matchedLines.length)return;
 return {
  confidence,matchType,matchedLines,
  ...(typeof value.referenceTitle==='string'?{referenceTitle:value.referenceTitle.slice(0,120)}:{}),
  ...(typeof value.referenceCreativeSummary==='string'
   ?{referenceCreativeSummary:value.referenceCreativeSummary.replace(/\s+/gu,' ').trim().slice(0,240)}:{}),
   ...(typeof value.attempts==='number'&&Number.isInteger(value.attempts)&&value.attempts>=0?{attempts:value.attempts}:{}),
   ...(typeof value.attemptLimit==='number'&&Number.isInteger(value.attemptLimit)&&value.attemptLimit>0?{attemptLimit:value.attemptLimit}:{}),
   ...(typeof value.noveltyAttempts==='number'&&Number.isInteger(value.noveltyAttempts)&&value.noveltyAttempts>=0?{noveltyAttempts:value.noveltyAttempts}:{}),
 };
}
function LyricSimilarityDetails({evidence}:{evidence:LyricSimilarityEvidence}){
 const attempts=evidence.attempts??evidence.noveltyAttempts;
 const limit=evidence.attemptLimit??lyricNoveltyRetryLimit;
 const label=evidence.confidence==='advisory'?'单句重合提醒，不阻断流程':
  evidence.confidence==='high'?'高置信重复，稿件未采用':'旧版重复记录，命中置信度未记录';
 return <div className="plan-stage-lyric-evidence">
  <p className="plan-stage-lyric-similarity" role={evidence.confidence==='high'?'alert':'status'}>
   {label}{evidence.referenceTitle&&` · 参考歌曲《${evidence.referenceTitle}》`}
   {evidence.matchType&&` · ${evidence.matchType==='adjacent-lines'?'连续两句':'单句'}`}
   {attempts!==undefined&&` · 重写 ${Math.min(limit,Math.max(0,attempts))}/${limit} 次`}
  </p>
  <details className="plan-stage-diagnostics">
   <summary>重复歌词诊断</summary>
   {evidence.referenceTitle&&<p>参考歌曲 · 《{evidence.referenceTitle}》</p>}
   {evidence.matchType&&<p>命中方式 · {evidence.matchType==='adjacent-lines'?'连续两句完全相同':'单句完全相同'} · {evidence.confidence==='high'?'高置信拦截':'常见单句提醒'}</p>}
   {evidence.matchedLines.length>0&&<ul aria-label="命中的歌词片段">
    {evidence.matchedLines.map((line,index)=><li key={`${index}:${line}`}>{line}</li>)}
   </ul>}
   {evidence.referenceCreativeSummary&&<p>参考稿创作方向 · {evidence.referenceCreativeSummary}</p>}
   {attempts!==undefined&&<p>独立重写 · {Math.min(limit,Math.max(0,attempts))}/{limit} 次</p>}
  </details>
 </div>;
}
const archiveSetupIssues = ['DOWNLOAD_ROOT_REQUIRED','DOWNLOAD_ROOT_INVALID','DOWNLOAD_ROOT_UNAVAILABLE','DOWNLOAD_ROOT_CHANGED',
 'MIGU_MATERIALS_INCOMPLETE','MIGU_PATH_REQUIRED','MIGU_PATH_INVALID'];
const miguAccountIssues = ['MIGU_ACCOUNT_REQUIRED','MIGU_ACCOUNT_CHANGED','MIGU_LOGIN_REQUIRED','MIGU_TEMPLATE_REQUIRED','MIGU_BROWSER_UNAVAILABLE'];
const modelSetupIssues = ['TEXT_ROUTE_REQUIRED','IMAGE_ROUTE_REQUIRED','MUSIC_ROUTE_REQUIRED','TEXT_PROFILE_OR_PRICE_REQUIRED','WORKFLOW_TEXT_PROVIDER_REQUIRED','WORKFLOW_MUSIC_PROVIDER_REQUIRED'];
type RetryConfirmation = {plan:PlanCenterPlan; run:PlanCenterRun; attempt:PlanCenterStageAttempt};
type SunoRegenerationConfirmation = {plan:PlanCenterPlan; runId:string; reason:string};
type PendingAction = {kind:'edit'|'resume-original-pair'; id:string} | {kind:'save'|'command'|'retry-cleanup'|'release-pending'};
const errorCode=(error:unknown)=>error instanceof Error?(error as Error & {code?:string}).code??error.message:'';
const providerTextNeedsNewRun=(run:PlanCenterRun,attempt:PlanCenterStageAttempt)=>
 run.snapshot.material.source==='provider'&&['text_generate','text_score'].includes(attempt.stage);
const lyricReviewRetryReasons=new Set(['LYRIC_REVIEW_RESPONSE_INVALID','LYRIC_STYLE_OR_THEME_MISMATCH','LYRIC_REVIEW_INVALID',
 'LYRIC_REVIEW_RETRY_EXHAUSTED','LYRIC_REVIEW_RETRY_BUDGET_INSUFFICIENT']);
const lyricTitleRetryReasons=new Set(['LYRIC_TITLE_REPAIR_REQUIRED','LYRIC_TITLE_DUPLICATE_EXHAUSTED','LYRIC_TITLE_RETRY_BUDGET_INSUFFICIENT']);
const lyricLocalSetupRetryReasons=new Set(['TEXT_CONFIGURATION_REQUIRED','LYRIC_PLAN_SNAPSHOT_INCOMPLETE',
 'LYRIC_JOB_SETUP_VALIDATION_FAILED','LYRIC_JOB_SETUP_RUNTIME_FAILED','LYRIC_JOB_SETUP_FAILED']);
const lyricReviewFailure=(attempt:PlanCenterStageAttempt)=>attempt.stage==='lyric_write'&&lyricReviewRetryReasons.has(attempt.reason??'')&&!!attempt.externalTaskId;
const lyricTitleFailure=(attempt:PlanCenterStageAttempt)=>attempt.stage==='lyric_write'&&lyricTitleRetryReasons.has(attempt.reason??'');
const lyricResponseFailure=(attempt:PlanCenterStageAttempt)=>attempt.stage==='lyric_write'&&!lyricReviewFailure(attempt)&&!lyricTitleFailure(attempt)&&!!attempt.externalTaskId&&canResumeLyricResponse(attempt.reason);
function retryStageLabel(run:PlanCenterRun,attempt:PlanCenterStageAttempt){
 if(attempt.stage==='music_submit'&&canRetryQishuiAiRelease(attempt.reason,attempt.result?.step))return '继续发行原歌曲';
 if(attempt.stage==='music_assets'&&workflowBrowserMusic(run.snapshot.workflow))return '重试下载原曲';
 const newLyricPipeline=attempt.result?.lyricPipelineVersion===1;
 if(lyricReviewFailure(attempt))return newLyricPipeline?'重试歌词优化和评分':'重试作词阶段';
 if(lyricTitleFailure(attempt)){
  return newLyricPipeline?'继续生成歌名':'重试作词阶段';
 }
 if(lyricResponseFailure(attempt))return '继续作词（按服务计费）';
 if(attempt.stage==='lyric_write'&&!attempt.externalTaskId&&lyricLocalSetupRetryReasons.has(attempt.reason??''))return '重试（可能产生费用）';
 if(run.snapshot.workflow?.graph&&['lyric_write','music_submit'].includes(attempt.stage))return '重试（按服务计费）';
 return '重试此阶段';
}
function isLatestAttempt(attempt:PlanCenterStageAttempt,attempts:PlanCenterStageAttempt[]){
 return !attempts.some(other=>
  other.itemId===attempt.itemId&&other.stage===attempt.stage&&(other.ordinal>attempt.ordinal||other.state==='succeeded'));
}
function coverRecoveryRequestId(attempt?:PlanCenterStageAttempt){
 const requestId=attempt?.result?.coverRequestId;
 return attempt?.stage==='cover'&&['failed','unknown'].includes(attempt.state)&&typeof requestId==='string'?requestId:undefined;
}
const sunoRepeatablePostGenerationFailures=new Set(['SUNO_CN_RENAME_MENU_UNAVAILABLE','SUNO_CN_RENAME_UNCONFIRMED']);
function sunoRegenerationFailure(detail:PlanCenterRunDetail,runId:string){
 if(detail.run.id!==runId||detail.run.state!=='blocked'||detail.run.stopRequested||detail.run.snapshot.count!==1||
  workflowBrowserMusic(detail.run.snapshot.workflow)?.provider!=='suno_cn')return;
 const outstanding=detail.stageAttempts.filter(attempt=>attempt.runId===runId&&['dispatching','waiting','unknown'].includes(attempt.state));
 if(outstanding.length!==1||outstanding[0].stage!=='music_submit'||outstanding[0].state!=='unknown'||
  !outstanding[0].reason||!sunoRepeatablePostGenerationFailures.has(outstanding[0].reason))return;
 const receipt=outstanding[0].result;
 if(typeof receipt?.trackingId!=='string'||!receipt.trackingId.startsWith('suno-cn:')||!Array.isArray(receipt.songIds)||receipt.songIds.length!==2)return;
 return outstanding[0].reason;
}
function artistIdentity(artistId:string,catalog:any){return Object.entries(catalog?.dot?.artistRefs??{}).find(([,id])=>id===artistId)?.[0]??'';}
export default function PlanCenter({initialRunId=""}:{initialRunId?:string}){
 const {data,notify,go,membershipPolicy}=useStudio();
 const call=useStudioRequest();
 const publicationPlatforms=usePublicationPlatforms();
 const workflowCatalog:typeof workflowNodesCatalog=data.platformWorkflow?.nodes??workflowNodesCatalog;
 const platformLabel=(platform:string)=>workflowCatalog.find(node=>node.id==='publish:'+platform)?.label??names[platform]??platform;
 const [editing,setEditing]=useState<PlanCenterPlan|null>(null),[catalog,setCatalog]=useState<any>();
 const [pending,setPending]=useState<PendingAction>(),[actionError,setError]=useState('');
 const [selected,setSelected]=useState(''),[dotExport,setDotExport]=useState<any>(null);
 const [workflowEditor,setWorkflowEditor]=useState<{plan?:PlanCenterPlan}|null>(null);
 const [search,setSearch]=useState('');
 const [listPage,setListPage]=useState(1);
 const [detail,setDetail]=useState<PlanCenterPlan|null>(null);
 const [historyPosition,setHistoryPosition]=useState<{id:string;page:number}>();
 const [legacyOpenId,setLegacyOpenId]=useState<string>();
 const [deleting,setDeleting]=useState<PlanCenterPlan|null>(null);
 const [retryConfirm,setRetryConfirm]=useState<RetryConfirmation|null>(null);
 const [sunoRegenerationConfirm,setSunoRegenerationConfirm]=useState<SunoRegenerationConfirmation|null>(null);
 const inFlight=useRef(false);
 const startRequests=useRef(new Map<string,{summaryHash:string;requestId:string}>());
 const detailDialog=useRef<HTMLElement>(null);
 const detailBody=useRef<HTMLDivElement>(null);
 const detailId=detail?.id;
 const requestedHistoryPage=historyPosition&&historyPosition.id===detailId?historyPosition.page:1;
 const legacyOpen=!!detailId&&legacyOpenId===detailId;
 const {dashboard,preferences,preferencesLoading,savePreferences,history,legacy,run:runQuery,refresh}=usePlanCenterData(detailId,selected,listPage,search.trim(),
  requestedHistoryPage,legacyOpen);
 const platform=publicationPlatforms.find(option=>option.id===preferences.platform)?.id;
 const runDetail=runQuery.value;
 const problem=actionError||errorCode(dashboard.error);
 const error=message(problem);
 const busy=!!pending;
 const saving=pending?.kind==='save';
 const openedLink=useRef('');
 useEffect(()=>{
  if(!initialRunId){openedLink.current='';return;}
  if(!dashboard.value||openedLink.current===initialRunId)return;
  const plan=dashboard.value.rows.find(row=>row.plan.id===initialRunId)?.plan;
  if(plan){
   openedLink.current=initialRunId;
   setDetail(plan);
   setSelected('');
   return;
  }
  let cancelled=false;
  void call('planCenter.read',{id:initialRunId}).then((resolved:PlanCenterPlan)=>{
   if(cancelled)return;
   openedLink.current=initialRunId;
   setDetail(resolved);
   setSelected('');
  }).catch(()=>{
   if(cancelled)return;
   openedLink.current=initialRunId;
   setDetail(null);
   setSelected(initialRunId);
  });
  return ()=>{cancelled=true;};
 },[initialRunId,dashboard.value,call]);
 useEffect(()=>{
  if(detail||!initialRunId||selected!==initialRunId||runDetail?.run.id!==initialRunId)return;
  const run=runDetail.run;
  setDetail(dashboard.value?.rows.find(row=>row.plan.id===run.planId)?.plan??run.snapshot);
 },[initialRunId,selected,detail,runDetail,dashboard.value]);
 useEffect(()=>{
  if(!detailDialog.current)return;
  if(detailBody.current)detailBody.current.scrollTop=0;
  detailDialog.current.focus({preventScroll:true});
 },[detail?.id,selected,deleting]);
 const act=async(fn:()=>Promise<unknown>, options:{pending?:PendingAction;refreshScope?:'all'|'dashboard-history'|'dashboard'|'none'}={})=>{
  if(inFlight.current)return;
  inFlight.current=true;
  setPending(options.pending??{kind:'command'});setError('');
  try{
   await fn();
   const scope=options.refreshScope??'all';
   if(scope==='all')await refresh();
   else if(scope==='dashboard-history')await Promise.all([dashboard.refresh(),history.refresh()]);
   else if(scope==='dashboard')await dashboard.refresh();
  }catch(error){setError(errorCode(error)||'OPERATION_FAILED')}
  finally{inFlight.current=false;setPending(undefined)}
 };
 const readEditorCatalog=async()=>{
  const [catalog,identityBindings]=await Promise.all([call('planCenter.catalog',{includeWorks:false}),call('accountIdentity.list')]);
  return {...catalog,identityBindings};
 };
 const patch=(value:Partial<PlanCenterPlan>)=>setEditing(p=>p?{...p,...value}:p);
 const patchRoutes=(routing:any,profiles:any[],defaults:any)=>{if(!editing)return;const resolved=(role:string)=>profiles.find(p=>p.id===(routing[role].source==='default'?defaults.roles[role]:routing[role].profileId));const t=resolved('text'),m=resolved('music');patch({routing,text:{...editing.text,profileId:t?.id,profileRevision:t?.revision,modelId:t?.modelId??undefined,consent:false},music:{...editing.music,route:m?.providerId==='yourmusic'?'pule':m?.providerId==='suno'?'suno_official':'manual',profileId:m?.id,profileRevision:m?.revision,modelId:m?.modelId??undefined,consent:false},authorization:{...editing.authorization,text:false,music:false}})};
 const currentRun=runDetail?.run;
 const currentBrowserMusic=workflowBrowserMusic(currentRun?.snapshot.workflow);
 const hasFailedStage=runDetail?.stageAttempts.some(failedAutomationStage)||runDetail?.publishAttempts.some(failedAutomationStage);
 const browserRunFailed=!!currentBrowserMusic&&!!currentRun&&['blocked','failed'].includes(currentRun.state);
 const albumFailed=currentRun?.neteasePublication?.state==="failed";
 const automationFailures=useAutomationRunFailures(hasFailedStage||browserRunFailed||albumFailed?currentRun?.id:undefined,currentRun?.updatedAt);
 const fanqieCleanup=runDetail?.fanqieCleanup;
 const cleanupNote=fanqieCleanup==='recycled'?'FANQIE_DOWNLOAD_CLEANUP_RECOVERED':
  fanqieCleanup==='queued'?'FANQIE_DOWNLOAD_CLEANUP_PENDING':undefined;
 const execution=runDetail?.execution;
 const taskExecution=currentRun?.source==='publication_task';
 const resumingOriginalPair=runDetail?.stageAttempts.some(a=>
  a.stage==='music_submit'&&a.result?.classicRenameOnly===true&&!a.supersededByRunId);
 const localPlatform=localPublicationPlatform(currentRun?.snapshot.workflow?.graph);
 const localRun=!!localPlatform;
 const miguRun=currentRun?.miguPublication;
 const miguCounts=[miguRun?.publishedCount===undefined?'':`已提交 ${miguRun.publishedCount} 首`,
  miguRun?.failedCount===undefined?'':`失败 ${miguRun.failedCount} 首`].filter(Boolean).join(' · ');
 const workflowPublication:PlanWorkflowPublicationStatus|undefined=execution?.workflowPublications?.find((entry:PlanWorkflowPublicationStatus)=>entry.runId===selected);
 const graphFanqieIds=new Set(workflowPublication?.dispatch?.fanqieIds??[]);
 const fanqieBatch=execution?.fanqie?.filter((job:any)=>(job.runId===selected||graphFanqieIds.has(job.id))&&job.batchSize)??[];
 const awaitingSignature=fanqieBatch.filter((job:any)=>job.authorization==='awaiting_signature');
 const resumableBatches=[...new Set<string>(fanqieBatch.map((job:any)=>job.runId))].filter(id=>{
  const batch=fanqieBatch.filter((job:any)=>job.runId===id);
  return batch.length===batch[0].batchSize&&batch.every((job:any)=>job.state==='unknown');
 });
 const promptMode=editing?.material.source==='pule_prompt';
 const instrumental=editing?.songType==='instrumental';
 const editorArtist=localMusicians(data, editing?.artistId).find(a=>a.id===editing?.artistId);
 const selectSongType=(songType:'vocal'|'instrumental',changes:Partial<PlanCenterPlan>={})=>{
  if(!editing)return;
  const pure=songType==='instrumental';
  patch({...changes,songType,distinctLyrics:true,
   ...(pure?{material:{...editing.material,...changes.material,source:'provider' as const}}:{}),
   outputs:{...editing.outputs,lyrics:!pure,music:pure||editing.outputs.music,cover:pure||editing.outputs.cover},
   text:{...editing.text,consent:false},music:{...editing.music,consent:false},
   authorization:{...editing.authorization,text:false,music:false,publish:false},
  });
 };
 const runItems=runDetail?.items??[];
 const qishuiStudioRun=isQishuiStudioWorkflow(currentRun?.snapshot.workflow?.graph);
 const workPicker=useWorkCatalog({artistId:currentRun?.snapshot.artistId,audioOnly:true,enabled:!!currentRun&&!qishuiStudioRun&&currentRun.snapshot.music.route==='manual'&&runItems.some(item=>!item.workId)});
 const lastFailureReason=currentRun?.lastFailureReason??runDetail?.stageAttempts.filter(attempt=>
  ['failed','unknown'].includes(attempt.state)&&!!attempt.reason).sort((left,right)=>
   Date.parse(left.updatedAt)-Date.parse(right.updatedAt)).at(-1)?.reason;
 const savePlan=(plan:PlanCenterPlanInput,expectedRevision:number|null,close:()=>void)=>act(async()=>{
  const {artistSnapshot: _artistSnapshot,workflowSnapshot: _workflowSnapshot,...draft}=plan;
  await call('planCenter.save',{plan:{...draft,enabled:false,needsConfiguration:[]},expectedRevision});
  await dashboard.refresh();
  close();notify('计划已保存');
 },{pending:{kind:'save'},refreshScope:'none'});
 const save=()=>editing&&savePlan(editing,editing.revision,()=>setEditing(null));
 const editWorkflow=(plan?:PlanCenterPlan)=>{setError('');setWorkflowEditor({plan});};
 const saveWorkflow=(plan:PlanCenterPlanInput)=>savePlan(plan,workflowEditor?.plan?.revision??null,()=>setWorkflowEditor(null));
 const openEdit=(plan:PlanCenterPlan)=>act(async()=>{
  const current:PlanCenterPlan=await call('planCenter.read',{id:plan.id});
  setDetail(null);setSelected('');
  if(current.workflow){editWorkflow(current);return;}
  setCatalog(current.creationDraft?undefined:await readEditorCatalog());
  setEditing({...structuredClone(current),...(current.material.source==='provider'?{distinctLyrics:true as const}:{})});
 },{pending:{kind:'edit',id:plan.id},refreshScope:'none'});
 const openDetail=(plan:PlanCenterPlan,runId='')=>act(async()=>{
  setDetail(await call('planCenter.read',{id:plan.id}));
  setSelected(runId);setDotExport(null);
 },{refreshScope:'none'});
 const confirmBlockedExecution=(confirmation:RetryConfirmation)=>act(async()=>{
  await call('planCenter.retry',{attemptId:confirmation.attempt.id});
  setDetail(confirmation.plan);
  viewRun(confirmation.run.id);
  setRetryConfirm(null);
 });
 const startExecution=(plan:PlanCenterPlan)=>act(async()=>{
  const preview:{planRevision:number;summaryHash:string;summary:{routeIssue?:string}}=await call('planCenter.preview',{id:plan.id});
  if(preview.planRevision!==plan.revision){
   await dashboard.refresh();
   throw Error('PLAN_CONFIRMATION_STALE');
  }
  if((plan.material.source==='creation'||plan.workflow)&&preview.summary.routeIssue)throw Error(preview.summary.routeIssue);
  const graph=plan.workflow?.graph;
  const previous=startRequests.current.get(plan.id);
  const requestId=previous?.summaryHash===preview.summaryHash?previous.requestId:crypto.randomUUID();
  startRequests.current.set(plan.id,{summaryHash:preview.summaryHash,requestId});
  let run:PlanCenterRun;
  try {
   run=await call('planCenter.run',{id:plan.id,expectedRevision:preview.planRevision,summaryHash:preview.summaryHash,
    requestId,source:plan.workflow&&!graph?'debug':'manual',
    ...(graph&&!isLocalPublicationWorkflow(graph)?{confirmGeneration:true}:{}),
    ...(workflowPublicationPlatforms(graph).length?{confirmPublication:true}:{})});
  } catch(error) {
   const activeRunId=error instanceof Error?(error as Error&{activeRunId?:string}).activeRunId:undefined;
   if(activeRunId){
    setDetail(plan);viewRun(activeRunId);
    try {
     const previous:PlanCenterRunDetail=await call('planCenter.runDetail',{runId:activeRunId});
     const reason=sunoRegenerationFailure(previous,activeRunId);
     if(reason){setSunoRegenerationConfirm({plan,runId:activeRunId,reason});return;}
    } catch { /* Keep the original active-run error when its details are unavailable. */ }
   }
   throw error;
  }
  startRequests.current.delete(plan.id);
  setDetail(plan);
  viewRun(run.id);
 },{refreshScope:'dashboard'});
 const confirmSunoRegeneration=(confirmation:SunoRegenerationConfirmation)=>act(async()=>{
  const preview:{planRevision:number;summaryHash:string;summary:{routeIssue?:string}}=await call('planCenter.preview',{id:confirmation.plan.id});
  if(preview.planRevision!==confirmation.plan.revision){await dashboard.refresh();throw Error('PLAN_CONFIRMATION_STALE');}
  const graph=confirmation.plan.workflow?.graph;
  const run:PlanCenterRun=await call('planCenter.run',{id:confirmation.plan.id,expectedRevision:preview.planRevision,
   summaryHash:preview.summaryHash,requestId:crypto.randomUUID(),source:confirmation.plan.workflow&&!graph?'debug':'manual',
   ...(graph&&!isLocalPublicationWorkflow(graph)?{confirmGeneration:true}:{}),
   ...(workflowPublicationPlatforms(graph).length?{confirmPublication:true}:{}),
   retrySunoRunId:confirmation.runId,confirmSunoRegeneration:true});
  setSunoRegenerationConfirm(null);setDetail(confirmation.plan);viewRun(run.id);
 },{refreshScope:'dashboard-history'});
 const albumPlatform=(id:string)=>catalog?.platforms.find((p:any)=>p.id===id);
 const addablePlatforms=publicationPlatforms.filter(({id})=>albumPlatform(id)?.albumAdapterImplemented&&
  !membershipPolicyIssue(membershipPolicy,'platforms',id));
 const addTarget=()=>{
   const platform=addablePlatforms.find(({id})=>id==='qqmusic')?.id??addablePlatforms[0]?.id;
   if(!editing||!platform)return;
   patch({publishTargets:[...editing.publishTargets,{platform,accountId:'',enabled:true,album:{mode:'new',title:''}}]});
 };
 const pageSize=dashboard.value?.pageSize??preferences.pageSize;
 const listLoading=dashboard.loading;
 const totalPlans=dashboard.value?.total??0;
 const pageCount=Math.max(1,Math.ceil(totalPlans/pageSize));
 const currentPage=dashboard.value?.page??Math.min(listPage,pageCount);
 const pagePlans=dashboard.value?.rows??[];
 useEffect(()=>{
  if(dashboard.value&&dashboard.value.page!==listPage)setListPage(dashboard.value.page);
 },[dashboard.value?.page,listPage]);
 const detailRow=dashboard.value?.rows.find(({plan})=>plan.id===detail?.id);
 const listedDetail=detailRow?.plan;
 const useListedDetail=detail&&listedDetail&&(listedDetail.revision>detail.revision||
  (listedDetail.revision===detail.revision&&(listedDetail.artistSnapshot?.revision??0)>(detail.artistSnapshot?.revision??0)));
 const detailPlan=useListedDetail?listedDetail:detail;
 const detailRuns=history.value?.runs??[];
 const historyPage=history.value?.page??requestedHistoryPage;
 const historyTotal=history.value?.total??0;
 const historyPageCount=Math.max(1,Math.ceil(historyTotal/planHistoryPageSize));
 useEffect(()=>{
  const page=history.value?.page;
  if(detailId&&page!==undefined&&page!==requestedHistoryPage)setHistoryPosition({id:detailId,page});
 },[detailId,history.value?.page,requestedHistoryPage]);
 const detailActive=detailRow?.active;
 const deletionRow=dashboard.value?.rows.find(({plan})=>plan.id===deleting?.id);
 const deleteHasActive=deletionRow?.deleteBlocked;
 const deleteStopsRun=deletionRow?.stopsOnDelete;
 const legacyHistory=Object.entries(legacy.value??{})
  .filter(([,records])=>Array.isArray(records)&&records.length>0);
 const errorNotice=error&&<div role="alert" className="plan-error">
  <span>{error}</span>
  {archiveSetupIssues.includes(problem)&&<button type="button" onClick={()=>go('accounts','inbox')}>打开下载目录</button>}
  {problem==='DOWNLOAD_ACCOUNT_REQUIRED'&&<button type="button" onClick={()=>go('platform-accounts')}>打开账号管理</button>}
  {miguAccountIssues.includes(problem)&&<button type="button" onClick={()=>go('platform-accounts','migu')}>管理咪咕账号</button>}
  {modelSetupIssues.includes(problem)&&<button type="button" onClick={()=>go('accounts','models')}>打开模型 API</button>}
 </div>;
 const viewRun=(id:string)=>{setSelected(id);setDotExport(null);setError('');if(id)setLegacyOpenId(undefined);};
 const closeDetail=()=>{setDetail(null);setHistoryPosition(undefined);setLegacyOpenId(undefined);viewRun('');};
 const leaveRun=()=>{if(taskExecution)go('publish');else viewRun('');};
 const openDelete=(plan:PlanCenterPlan)=>{setError('');setDeleting(plan);};
 const cancelDelete=()=>{setError('');setDeleting(null);};
 const stopButton=(run:PlanRunSummary,label='停止后续步骤')=><button type="button" disabled={busy||run.stopRequested}
  onClick={()=>void act(()=>call('planCenter.stop',{runId:run.id}))}>{label}</button>;
 const showGenerationCost=pagePlans.some(({plan})=>plan.workflow
  ?!isLocalPublicationWorkflow(plan.workflow.graph)||workflowPublicationPlatforms(plan.workflow.graph).includes('fanqie')
  :plan.authorization.text||plan.authorization.music);
 const showPublicationConsent=pagePlans.some(({plan})=>workflowPublicationPlatforms(plan.workflow?.graph).length>0);
 return <section className="plan-center" aria-label="计划中心">
  <div className="plan-heading"><h1>计划中心</h1><button className="primary" disabled={busy} onClick={()=>editWorkflow()}>＋ 新建计划</button></div>
  <div className="plan-toolbar" role="search" aria-label="查询计划">
   <div className="plan-toolbar-fields">
    <div className="plan-search-field">
     <span className="plan-search-icon" aria-hidden="true" />
     <input type="search" aria-label="搜索计划名称" placeholder="搜索计划名称" value={search} onChange={event=>{setSearch(event.target.value);setListPage(1);}}/>
    </div>
    <label className="plan-toolbar-platform">发布平台
     <select value={platform??""} disabled={preferencesLoading} onChange={event=>{
      const chosen=publicationPlatforms.find(option=>option.id===event.currentTarget.value)?.id??null;
      savePreferences({platform:chosen});
      setListPage(1);
     }}>
      <option value="">全部平台</option>
      {publicationPlatforms.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
     </select>
    </label>
    <HelpNote label="运行与停止">停止后续步骤后，已提交的外部请求仍会更新结果。</HelpNote>
   </div>
   {(showGenerationCost||showPublicationConsent)&&<p className="plan-toolbar-notice" id="plan-execution-notice">
    {showGenerationCost&&<span>生成按服务计费。</span>}
    {showPublicationConsent&&<span>执行发布计划即确认已核对发布权、AI 标注和歌词。</span>}
   </p>}
  </div>
  {!workflowEditor&&!editing&&!detail&&!retryConfirm&&!deleting&&errorNotice}
  {!detail&&selected&&runQuery.loading&&<p role="status"><LoadingIndicator label="正在读取执行结果…" /></p>}
  {!detail&&selected&&!!runQuery.error&&<p className="plan-error" role="alert">{message(errorCode(runQuery.error))}</p>}
  <div className="plan-table-frame">
   <table className="plan-table" aria-label="计划列表" aria-busy={listLoading}>
    <thead><tr><th scope="col">名称</th><th scope="col">画布流程</th><th scope="col">创建时间</th><th scope="col">最新执行时间</th><th scope="col">执行结果</th><th scope="col">操作</th></tr></thead>
    <tbody>
     {pagePlans.map(({plan,active:running,latest:recent,deleteBlocked:locked})=>{
      const latest=recent??running;
      const blockedRun=running?.state==='blocked'&&!running.stopRequested?running:undefined;
      const opening=pending?.kind==='edit'&&pending.id===plan.id;
      return <tr key={plan.id} id={`plan-${plan.id}`}>
       <th scope="row">{plan.title}</th>
       <td className="plan-table-workflow">{plan.workflow?.graph?planWorkflowLabel(plan.workflow.graph,workflowCatalog):'无画布'}</td>
       <td>{plan.createdAt?<time dateTime={plan.createdAt} title="北京时间">{formatTime(plan.createdAt)}</time>:'—'}</td>
       <td>{latest?.createdAt?<time dateTime={latest.createdAt} title="北京时间">{formatTime(latest.createdAt)}</time>:'—'}</td>
       <td><span className={latest?`plan-run-status is-${latest.state}`:'plan-run-status'}>{latest?message(latest.state):'未执行'}</span></td>
       <td><div className="plan-row-actions">
        {running&&!blockedRun?stopButton(running,'停止'):<button type="button" disabled={busy}
         aria-describedby={showGenerationCost||showPublicationConsent?'plan-execution-notice':undefined}
         onClick={()=>void startExecution(plan)}>立刻执行</button>}
        <button type="button" disabled={busy} aria-busy={opening} aria-label={opening?'正在读取…':undefined}
         onClick={()=>void openEdit(plan)}>
         {opening?<span className="loading-spinner" aria-hidden="true" />:'编辑'}
        </button>
        <button type="button" disabled={busy} onClick={()=>void openDetail(plan)}>详情</button>
        <button type="button" className="plan-delete-button" disabled={busy||locked}
         title={locked?'执行结束后可删除':undefined} onClick={()=>openDelete(plan)}>删除</button>
       </div></td>
      </tr>;
     })}
     {pagePlans.length===0&&<tr><td colSpan={6} className="plan-table-empty" role="status">
      {listLoading?<LoadingIndicator label="正在读取计划…" />:dashboard.value
       ?(search.trim()||platform?'未找到匹配的计划':'暂无计划')
       :<><span>计划列表读取失败</span> <button type="button" onClick={()=>void dashboard.refresh()}>重试</button></>}
     </td></tr>}
    </tbody>
   </table>
  </div>
  <nav aria-label="计划列表分页" className="button-row plan-list-pagination">
   <label className="plan-list-control">每页条数
    <select value={preferences.pageSize} disabled={preferencesLoading} onChange={event=>{
     savePreferences({pageSize:Number(event.currentTarget.value) as (typeof planDashboardPageSizes)[number]});
     setListPage(1);
    }}>
     {planDashboardPageSizes.map(size=><option key={size} value={size}>{size}</option>)}
    </select>
   </label>
   {dashboard.value&&<span>第 {currentPage}/{pageCount} 页 · 共 {totalPlans} 条</span>}
   <button type="button" disabled={!dashboard.value||currentPage<=1} onClick={()=>setListPage(currentPage-1)}>上一页</button>
   <button type="button" disabled={!dashboard.value||currentPage>=pageCount} onClick={()=>setListPage(currentPage+1)}>下一页</button>
  </nav>
  {detailPlan&&!deleting&&<div className="plan-modal-backdrop">
   <section ref={detailDialog} tabIndex={-1} className="plan-editor plan-detail-dialog scroll-panel" role="dialog"
    aria-modal="true" aria-labelledby="plan-detail-title"
    onKeyDown={event=>{
     if(event.key!=='Escape'||event.defaultPrevented||busy)return;
     if(event.target instanceof Element&&event.target.closest('[role="dialog"]')!==event.currentTarget)return;
     if(selected)leaveRun();else closeDetail();
    }}>
    <div className="section-title"><h2 id="plan-detail-title">计划详情</h2><button type="button" disabled={busy} onClick={closeDetail}>关闭</button></div>
    <div ref={detailBody} className="scroll-panel-body">
    <h3 className="plan-detail-name">{detailPlan.title}</h3>
    {errorNotice}
    {!selected&&<>
     <div className="plan-detail-meta">
      {detailPlan.createdAt&&<time dateTime={detailPlan.createdAt}>{formatTime(detailPlan.createdAt)}</time>}
      {!isLocalPublicationWorkflow(detailPlan.workflow?.graph)&&<span>{detailPlan.count} 首独立歌曲</span>}
      {detailPlan.outputs.cover&&<span>生成封面</span>}
      {detailPlan.authorization.publish&&<span>{detailPlan.workflow?.graph?'已授权计划发布':'自动发布已配置'}</span>}
     </div>
     <PlanWorkflowSummary plan={detailPlan} profiles={data.platformWorkflow?.profiles??[]}
      artistName={localMusicians(data,detailPlan.artistId).find(artist=>artist.id===detailPlan.artistId)?.name}/>
     {!!detailPlan.needsConfiguration.length&&<p className="plan-warning">{detailPlan.needsConfiguration.map(message).join(' · ')}</p>}
     <div className="plan-detail-history">
      <div className="section-title">
       <h3>{history.value?`执行记录（共 ${historyTotal} 次）`:'执行记录'}</h3>
       {detailActive&&stopButton(detailActive)}
      </div>
      {history.loading?<p role="status"><LoadingIndicator label="正在读取执行记录…" /></p>:
       history.error?<p role="alert">执行记录读取失败 <button type="button" onClick={()=>void history.refresh()}>重试</button></p>:
       detailRuns.length===0?<p className="muted">暂无执行记录</p>:<ol className="plan-run-list">
       {detailRuns.map((run,index)=><li key={run.id}><button type="button" className="plan-history" disabled={busy} onClick={()=>viewRun(run.id)}>
         <strong>第 {historyTotal-(historyPage-1)*planHistoryPageSize-index} 次执行</strong>
         <span className={`plan-run-status is-${run.state}`}>{message(run.state)}</span>
         <time dateTime={run.createdAt}>{formatTime(run.createdAt)}</time>
         <span className="muted">{runSources[run.source]}{run.local?' · 目录上传':` · 已完成 ${run.completed}/${run.count}`}</span>
        </button></li>)}
      </ol>}
      {historyPageCount>1&&<nav aria-label="执行记录分页" className="button-row plan-list-pagination">
       <span>第 {historyPage}/{historyPageCount} 页</span>
       <button type="button" disabled={historyPage<=1} onClick={()=>setHistoryPosition({id:detailPlan.id,page:historyPage-1})}>上一页</button>
       <button type="button" disabled={historyPage>=historyPageCount} onClick={()=>setHistoryPosition({id:detailPlan.id,page:historyPage+1})}>下一页</button>
      </nav>}
      {(history.value?.hasLegacyHistory||legacyOpen)&&<details className="plan-migration" open={legacyOpen}
       onToggle={event=>setLegacyOpenId(event.currentTarget.open?detailPlan.id:undefined)}>
       <summary>迁移前的记录</summary>
       {legacy.loading&&<p role="status"><LoadingIndicator label="正在读取迁移记录…" /></p>}
       {!!legacy.error&&<p role="alert">迁移记录读取失败 <button type="button" onClick={()=>void legacy.refresh()}>重试</button></p>}
       {legacy.value&&legacyHistory.length===0&&<p className="muted">暂无迁移记录</p>}
       {legacyOpen&&legacyHistory.map(([kind,records])=><details key={kind}>
        <summary>{({runs:'计划执行',steps:'执行步骤',occurrences:'触发记录',records:'生产记录'} as Record<string,string>)[kind]??kind}（{records.length}）</summary>
        <pre>{JSON.stringify(records,null,2)}</pre>
       </details>)}
      </details>}
     </div>
     {listedDetail&&<div className="plan-editor-footer">
      <button type="button" className="plan-delete-button" disabled={busy||detailRow?.deleteBlocked} onClick={()=>openDelete(detailPlan)}>删除</button>
     </div>}
    </>}
    {selected&&<div className="plan-run-navigation">
     <button type="button" disabled={busy} onClick={leaveRun}>{taskExecution?'返回任务中心':'返回执行记录'}</button>
    </div>}
    {selected&&runQuery.loading&&<p role="status"><LoadingIndicator label="正在读取执行结果…" /></p>}
    {selected&&!!runQuery.error&&<p role="alert">执行结果读取失败 <button type="button" onClick={()=>void runQuery.refresh()}>重试</button></p>}
    {currentRun&&<section className="plan-run-detail" aria-label="执行结果" key={currentRun.id}>
     <div className="section-title">
      <h3>{taskExecution?'任务执行记录':runDetail?.executionNumber===undefined?'执行记录':`第 ${runDetail.executionNumber} 次执行`}</h3>
      {(!taskExecution||resumingOriginalPair)&&planRunActive(currentRun)&&stopButton(currentRun)}
     </div>
     <p className="plan-detail-meta">
      {Number.isFinite(Date.parse(currentRun.createdAt))&&<time dateTime={currentRun.createdAt}>{formatTime(currentRun.createdAt)}</time>}
      <span>{runSources[currentRun.source]??'来源未记录'}</span></p>
     <p>{message(currentRun.state)} · 配置快照 v{currentRun.planRevision}{!localRun&&` · 已记录 ${runItems.length} 项`}</p>
     {cleanupNote?<p role="status">{message(cleanupNote)}</p>:lastFailureReason?<p>上次失败原因：{message(lastFailureReason)}</p>:currentRun.reason?<p>{message(currentRun.reason)}</p>:
      ['blocked','failed'].includes(currentRun.state)&&<p>{noStageReason}</p>}
     {currentRun.reasonDetail&&<p role="status">{currentRun.reasonDetail}</p>}
     {!hasFailedStage&&browserRunFailed&&<AutomationFailureScreenshot
      failure={automationFailures?.find(failure=>failure.platform===currentBrowserMusic?.provider)}/>}
     {currentRun.neteasePublication&&<section aria-label="网易云发布结果">
      <p>网易云音乐 · 已提交 {currentRun.neteasePublication.completed}/{currentRun.neteasePublication.total} 首
       {currentRun.neteasePublication.batches>0&&` · 第 ${currentRun.neteasePublication.batch}/${currentRun.neteasePublication.batches} 批`}</p>
      {albumFailed&&<AutomationFailureScreenshot failure={automationFailures?.find(failure=>failure.platform==="netease")}/>}
      {currentRun.neteasePublication.detail!==currentRun.reasonDetail&&<p role="status">{currentRun.neteasePublication.detail}</p>}
     </section>}
     {miguRun&&<section className="migu-feedback" aria-label="咪咕发布结果">
      {miguRun.detail&&miguRun.detail!==currentRun.reasonDetail&&miguRun.detail!==message(currentRun.reason)&&
       <p role="status">{message(miguRun.detail)}</p>}
      {miguCounts&&<p>{miguCounts}</p>}
       {miguRun.screenshot&&<MiguFailureScreenshotDetails key={currentRun.id} screenshot={miguRun.screenshot}/>}
      {miguRun.diagnosticsPath&&<details><summary>诊断日志</summary><code>{miguRun.diagnosticsPath}</code></details>}
     </section>}
     {localPlatform==='migu'&&currentRun.reason&&miguAccountIssues.includes(currentRun.reason)&&
      <button type="button" onClick={()=>go('platform-accounts','migu')}>管理咪咕账号</button>}
     {runDetail?.fanqieDiagnostics&&
      <button type="button" disabled={busy} onClick={()=>void act(()=>call('planCenter.openFanqieDiagnostics',{runId:currentRun.id}),{refreshScope:'none'})}>
       打开执行日志
      </button>}
     {localRun&&currentRun.reason&&archiveSetupIssues.includes(currentRun.reason)&&
      <button type="button" onClick={()=>go('accounts','inbox')}>打开下载目录</button>}
     {fanqieCleanup==='pending'&&
      <button type="button" disabled={busy} onClick={()=>void act(()=>call('planCenter.retryFanqieCleanup',{runId:currentRun.id}),{pending:{kind:'retry-cleanup'}})}>
       {pending?.kind==='retry-cleanup'?<LoadingIndicator label="正在移入回收站…" />:'重试回收'}
      </button>}
     {localPlatform==='fanqie'&&currentRun.state==='blocked'&&!currentRun.stopRequested&&
      (currentRun.reason==='FANQIE_AUDIO_JOB_PENDING'||
       currentRun.reasonDetail?.includes('可释放的未决回执：')||
       currentRun.reasonDetail?.includes('未决投稿歌曲待核对：'))&&
      <button type="button" disabled={busy} onClick={()=>{
       const detail=currentRun.reasonDetail??'';
       if(!window.confirm(`这会解除本次计划中未决歌曲的本地投稿保护，不会立即上传。请先确认这些歌曲在番茄官网没有投稿记录：\n\n${detail}\n\n释放后请回计划列表点击“立刻执行”重新上传。`))return;
       void act(()=>call('planCenter.releaseFanqiePending',{runId:currentRun.id}),{pending:{kind:'release-pending'}});
      }}>
       {pending?.kind==='release-pending'?<LoadingIndicator label="正在释放回执…" />:'释放未决回执'}
      </button>}
     {localPlatform==='fanqie'&&!fanqieCleanup&&!currentRun.stopRequested&&['waiting','blocked'].includes(currentRun.state)&&
      currentRun.reason!=='FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY'&&
      <button type="button" disabled={busy} onClick={()=>void act(()=>call('planCenter.retryFanqieDirectory',{runId:currentRun.id}))}>
       核对番茄回执并继续
      </button>}
     {currentRun.snapshot.workflow&&<p>{planWorkflowLabel(currentRun.snapshot.workflow.graph,workflowCatalog)}</p>}
     {!localRun&&currentRun.snapshot.publishTargets.some(target=>target.enabled)&&
      <PlanAlbumOperations run={currentRun} items={runItems} busy={busy} act={act}/>}
     {runDetail?.albumBindings?.filter(binding=>binding.stepLogs?.length).map(binding=><div key={binding.id}
      className="plan-album-execution-log">
      <p>专辑绑定 · {names[binding.platform]??binding.platform} · {message(binding.state)}
       {binding.reason&&` · ${message(binding.reason)}`}</p>
      <ExecutionStepLogs logs={binding.stepLogs} title="专辑绑定步骤"/>
     </div>)}
     {workflowPublication&&<div className="plan-workflow-publication" aria-label="发布节点状态">
      <p role="status">{currentRun.stopRequested?'已停止后续发布':message(workflowPublication.detail)}</p>
      {workflowPublication.qishuiConversations?.map(result=><label key={result.itemId}>
        {result.title} · 汽水作曲对话地址<input readOnly value={result.conversationUrl}
          onFocus={event=>event.currentTarget.select()}/></label>)}
      {!!(workflowPublication.dispatch?.tmeIds.length||workflowPublication.dispatch?.fanqieIds.length)&&
       <button type="button" onClick={()=>go('publish')}>打开任务中心</button>}
     </div>}
     {awaitingSignature.length>0&&<p role="status">番茄合同待签署 · {awaitingSignature.length} 首</p>}
     {!currentRun.stopRequested&&resumableBatches.map(runId=><p key={runId} role="status">番茄批次待核对 · {message(fanqieBatch.find((job:any)=>job.runId===runId)?.reason)}
      <button disabled={busy} onClick={()=>void act(()=>call('planCenter.retryFanqie',{runId}))}>继续番茄批次</button>
     </p>)}
     {runItems.map(item=><div className="plan-item-detail" key={item.id}><h3>{currentRun.snapshot.creationDraft?.title??(typeof item.material?.title==='string'?item.material.title:(qishuiStudioRun?'歌曲 ':'独立主题 ')+item.ordinal)}</h3>
      <p>{qishuiOriginalPairStatus(item.reason)?planStageStatus(item.state,item.reason):
        [message(item.state),item.reason?message(item.reason):['blocked','failed','unknown','not_found'].includes(item.state)?noStageReason:''].filter(Boolean).join(' · ')}</p>
      {!currentRun.stopRequested&&qishuiStudioRun&&runDetail?.stageAttempts
       .filter(stage=>stage.itemId===item.id&&stage.stage==='music_submit'&&stage.externalTaskId&&['waiting','unknown','dispatching'].includes(stage.state))
       .map(stage=><QishuiStudioAutomation key={stage.externalTaskId} accountId={currentRun.snapshot.workflow!.accountId}
         requestScope={stage.externalTaskId!} showFailureScreenshot={!failedAutomationStage(stage)}
         savedFailure={stage.state==='unknown'&&typeof stage.result?.step==='string' ? {
           step:stage.result.step,reason:stage.reason,
           title:typeof stage.result?.title==='string'?stage.result.title:undefined,
         } : undefined} onBusy={()=>{}}/>)}
      {!currentRun.stopRequested&&workflowPublication?.qishui.filter(job=>job.workId===item.workId).map(job=>
       <QishuiPublisher key={`${job.runId}:${job.accountId}:${job.workId}`} plan={job} />)}
      {currentRun.snapshot.workflow&&item.material?.source==='workflow'&&
       (!isQishuiStudioWorkflow(currentRun.snapshot.workflow.graph)||!!item.material.lyricJobId||!!item.material.doubaoLyricRunId||
        !!currentRun.snapshot.workflow.tianyinLyrics)&&<details><summary>{currentRun.snapshot.workflow.tianyinLyrics?'网易天音作词结果':
        currentRun.snapshot.workflow.doubaoLyrics?'豆包作词结果':'AI作词结果'}</summary>
       {currentRun.snapshot.workflow.tianyinLyrics ? <>
        <strong>网易天音-歌名</strong><p>{String(item.material.tianyinTitle??'')}</p>
        <strong>网易天音-歌词</strong><pre>{String(item.material.tianyinLyrics??item.material.lyrics??'')}</pre>
       </> : <>
        <p>歌名一 · {String(item.material.title??'')}</p>
        <p>歌名二 · {String(item.material.alternateTitle??'')}</p>
        <strong>风格描述</strong><pre>{String(item.material.musicPrompt??item.material.style??'')}</pre>
        {currentRun.snapshot.songType!=='instrumental'&&<><strong>歌词</strong><pre>{String(item.material.lyrics)}</pre></>}
       </>}
      </details>}
      {!qishuiStudioRun&&<details><summary>材料与版本</summary>
      {currentRun.snapshot.creationDraft && <div className="plan-linked-assets">
       <h4>创作任务内容</h4>
       <p>{currentRun.snapshot.songType==='instrumental'?'纯音乐':'带歌词'}</p>
       <strong>风格描述</strong>
       <pre>{currentRun.snapshot.creationDraft.style}</pre>
       {currentRun.snapshot.songType!=='instrumental'&&<>
        <p>歌手性别 · {currentRun.snapshot.creationDraft.vocalGender==='male'?'男声':currentRun.snapshot.creationDraft.vocalGender==='female'?'女声':'不限'}</p>
        <strong>歌词</strong>
        <pre>{currentRun.snapshot.creationDraft.lyrics}</pre>
       </>}
      </div>}
      {currentRun.downloadFolders?.map(folder => <p key={folder.accountId + ":" + (folder.audioVersion ?? folder.name)}>
       下载目录 · <code>{[folder.root.replace(/[\\/]+$/u,''), ...downloadArchiveFolderParts(folder)].join(folder.root.includes('\\')?'\\':'/')}</code>
      </p>)}
      <code>{item.expectedExternalItemId}</code><pre>{JSON.stringify({artistSnapshot:currentRun.snapshot.artistSnapshot,storyContext:currentRun.snapshot.storyContext,routeSnapshot:currentRun.snapshot.routeSnapshot,theme:currentRun.snapshot.theme,styleTemplate:currentRun.snapshot.styleTemplate,independentThemeOrdinal:item.ordinal,outputs:currentRun.snapshot.outputs,externalItemId:item.expectedExternalItemId},null,2)}</pre><p>渠道：{currentRun.snapshot.material.source} · {currentRun.snapshot.material.channel||'待配置'}</p>{!!item.material?.finalDraftId&&<><h4>模型评估对应稿件</h4><p>{String(item.material.title??'')} · {String(item.material.finalDraftId)}</p><pre>{String(item.material.lyrics??'')}</pre></>}{item.versions.map(v=><p key={v.version}>版本 {v.version} · {v.assetId??v.externalId??'待返回'}</p>)}</details>}{runDetail?.stageAttempts.filter(a=>a.itemId===item.id).map(a=>{
     const usesLyricPipeline=a.stage==='lyric_write'&&a.result?.lyricPipelineVersion===1;
     const formatIssue=a.result?.lyricFormatIssue as {reason?:string;retries?:number}|null|undefined;
     const reviewFailure=lyricReviewFailure(a)||lyricResponseFailure(a);
     const blueprintAvailable=a.result?.hasLyricBlueprint===true;
      const lyricSimilarity=a.stage==='lyric_write'?lyricSimilarityEvidence(a.result):undefined;
     const reviewAvailable=a.stage==='lyric_write'&&
       (blueprintAvailable||!!lyricSimilarity||a.state==='unknown'||currentRun.snapshot.songType!=='instrumental'&&
       (reviewFailure||a.state==='succeeded'||a.reason==='TEXT_CONTENT_FILTERED'));
       const coverRecovery=coverRecoveryRequestId(a);
       const studio=currentRun.snapshot.workflow?.qishuiStudio;
       const resumePair=qishuiStudioRun&&studio?.writingMode==='classic'&&studio.publication?.platform==='fanqie'&&
        currentRun.state==='failed'&&!currentRun.stopRequested&&a.stage==='music_submit'&&a.state==='unknown'&&
        a.reason==='QISHUI_EXPORT_RENAME_UNVERIFIED'&&a.result?.step==='exporting-first'&&a.result?.exportCanResume===true&&!!a.externalTaskId&&
        !a.supersededByRunId&&isLatestAttempt(a,runDetail.stageAttempts);
       const mayRetry=!coverRecovery&&!currentRun.stopRequested&&!qishuiOriginalPairStatus(a.reason)&&a.state==='failed'&&isLatestAttempt(a,runDetail.stageAttempts)&&
        !(qishuiStudioRun&&currentRun.state==='failed'&&currentRun.source==='publication_task');
       const mayImportSunoWav=mayRetry&&a.stage==='music_assets'&&a.reason===sunoWavIdentityMissing;
       const originalSunoSubmit=a.stage==='music_assets'&&a.reason===sunoWavIdentityMissing
        ? runDetail.stageAttempts.find(stage=>stage.itemId===a.itemId&&stage.stage==='music_submit'&&stage.state==='succeeded')
        : undefined;
       const originalDownloadFailure=originalSunoSubmit&&automationFailures?.find(failure=>failure.platform==='suno_cn'&&
        failure.step==='download'&&failure.attemptId===originalSunoSubmit.id);
       const browserError=typeof a.result?.browserError==='string'?a.result.browserError:originalDownloadFailure?.code;
       const assetProgress=a.stage==='music_assets'&&a.state==='waiting'&&musicAssetProgressLabel(a.reason);
       const titleA=typeof item.material?.title==='string'?item.material.title:currentRun.snapshot.creationDraft?.title;
       const assetFailure=a.stage==='music_assets'&&sunoWavFailureMessage(a.reason,
        titleA,typeof item.material?.alternateTitle==='string'&&item.material.alternateTitle.trim()?item.material.alternateTitle:titleA);
       const assetHashes=a.stage==='music_assets'&&a.state==='failed'&&a.result?.sunoWavs
        ? (a.result.sunoWavs as {sha256?:unknown}).sha256 : undefined;
       const verifiedWavs=Array.isArray(assetHashes)?['A','B'].filter((_,index)=>
        typeof assetHashes[index]==='string'&&/^[a-f0-9]{64}$/u.test(assetHashes[index])):[];
       const checkOutcome=needsOutcomeCheck(a.state,a.reason)||a.reason==='TEXT_USAGE_UNKNOWN';
       const creditsRequired=a.reason===textProviderCreditsRequired;
       const setupRecord=a.result?.localSetupDiagnostic;
       const setupDetail=setupRecord&&typeof setupRecord==='object'&&!Array.isArray(setupRecord)
        ? setupRecord as Record<string,unknown> : undefined;
       const setupPhase=typeof setupDetail?.phase==='string'?setupDetail.phase:undefined;
       const setupClass=typeof setupDetail?.errorClass==='string'?setupDetail.errorClass:undefined;
       const setupNativeCode=typeof setupDetail?.nativeCode==='string'?setupDetail.nativeCode:undefined;
       const setupSqliteKind=typeof setupDetail?.sqliteFailureKind==='string'?setupDetail.sqliteFailureKind:undefined;
       const setupIssueCount=typeof setupDetail?.validationIssueCount==='number'?setupDetail.validationIssueCount:undefined;
       const setupPaths=Array.isArray(setupDetail?.validationPaths)
        ? setupDetail.validationPaths.filter((value):value is string=>typeof value==='string').slice(0,3) : [];
       const setupDiagnostic=setupPhase&&setupClass
        ? `本地初始化 · ${setupPhase} · ${setupClass}${setupNativeCode?` · ${setupNativeCode}`:''}${setupSqliteKind?` · SQLite ${setupSqliteKind}`:''}${setupIssueCount!==undefined?` · 校验问题 ${setupIssueCount} 项`:''}${setupPaths.length?` · 字段 ${setupPaths.join(', ')}`:''}` : undefined;
       const diagnostics=(checkOutcome||showsStageDiagnostics(a.state,a.reason))&&
        stageDiagnostics(a.createdAt,a.updatedAt,a.externalTaskId,a.stage==='lyric_write');
       const releaseLink=qishuiStudioRun&&a.stage==='music_submit'
        ? QishuiAiPublishUrlSchema.safeParse(a.result?.releaseUrl) : undefined;
       const projectLink=qishuiStudioRun&&a.stage==='music_submit'
        ? QishuiProjectUrlSchema.safeParse(a.result?.projectUrl) : undefined;
       const conversationLink=qishuiStudioRun&&a.stage==='music_submit'&&
        !workflowPublication?.qishuiConversations?.some(result=>result.itemId===a.itemId)
        ? QishuiAiConversationUrlSchema.safeParse(a.result?.conversationUrl) : undefined;
       return <React.Fragment key={a.id}>
        <div className="plan-stage-row">
         <span>{qishuiReceiptPending(a.reason)?"汽水音乐发布":stageLabels[a.stage]??a.stage} · <span className={checkOutcome?'plan-stage-check':undefined}>{assetProgress||planStageStatus(a.state,a.reason)}</span>
          {a.reason==="QISHUI_EXPORT_RECEIPT_UNKNOWN"&&a.result?.step==="exporting-second"&&" · 第二首"}
          {a.reason==='QISHUI_EXPORT_RENAME_UNVERIFIED'&&(a.result?.step==='exporting-first'||a.result?.step==='exporting-second')&&
           (a.result?.step==='exporting-first'?' · 第一首尚未导出':' · 第二首尚未导出')}
          {!assetProgress&&!creditsRequired&&a.reason&&!qishuiOriginalPairStatus(a.reason)&&!(a.state==='waiting'&&qishuiStudioProgressLabel(a.reason))&&` · ${assetFailure||message(a.reason)}`}
          {formatIssue&&isLyricFormatIssue(formatIssue.reason)&&<>
            {a.reason!==formatIssue.reason&&` · ${message(formatIssue.reason)}`}
            {typeof formatIssue.retries==='number'&&` · 已重试 ${formatIssue.retries} 次`}
          </>}
          {!!verifiedWavs.length&&` · ${verifiedWavs.join('、')} 版原 WAV 已校验`}
          {!diagnostics&&a.externalTaskId&&` · ${a.stage==='lyric_write'?'作词任务':'外部任务'} ${a.externalTaskId}`}</span>
          {lyricSimilarity&&<LyricSimilarityDetails evidence={lyricSimilarity}/>}
         {creditsRequired&&<div className="plan-error plan-credit-alert" role="alert">
          <p>{message(a.reason)}</p>
          <button type="button" onClick={()=>go('accounts','models')}>打开配置中心核对文本 API</button>
         </div>}
         <AutomationStageScreenshot stage={a} result={a.result}
          failure={automationStageFailure(automationFailures,{...a,browserError})??originalDownloadFailure}/>
         {resumePair&&<button type="button" disabled={busy} onClick={()=>void act(async()=>{
          await call('planCenter.retry',{attemptId:a.id});
          notify('已接续原任务，将核对原候选并继续导出');
         },{pending:{kind:'resume-original-pair',id:a.id}})}>
          {pending?.kind==='resume-original-pair'&&pending.id===a.id?<LoadingIndicator label="正在接续原任务…" />:resumeOriginalPairLabel}
         </button>}
         {mayImportSunoWav&&<button disabled={busy} onClick={()=>void act(()=>call('planCenter.importSunoWav',{attemptId:a.id}))}>
          补录原 WAV</button>}
         {mayRetry&&!mayImportSunoWav&&(providerTextNeedsNewRun(currentRun,a)
          ? <HelpNote label="重新执行">停止本次计划后重新执行。文本阶段暂不支持单独重试，新执行需重新核对额度。</HelpNote>
          : <button disabled={busy} onClick={()=>{
           if(usesLyricPipeline||reviewFailure||lyricTitleFailure(a)){setError('');setRetryConfirm({plan:detailPlan,run:currentRun,attempt:a});}
           else void act(()=>call('planCenter.retry',{attemptId:a.id}));
          }}>
          {retryStageLabel(currentRun,a)}</button>)}
         {a.state==='unknown'&&checkOutcome&&(currentRun.snapshot.workflow?.graph&&a.stage==='music_submit'
          ? currentBrowserMusic
           ? currentRun.stopRequested&&currentBrowserMusic.provider==='yourmusic'&&a.reason==='WORKFLOW_PULE_BROWSER_RECEIPT_UNKNOWN'
            ? <><button type="button" disabled={busy} onClick={()=>void act(()=>call('planCenter.checkPuleBrowserReceipt',{attemptId:a.id}))}>
                核对谱乐原提交</button><HelpNote label="只读核对">只查找原歌曲回执，不会重新提交生成，也不会继续已停止计划的下载步骤。</HelpNote></>
            : <button type="button" onClick={()=>go('platform-accounts',currentBrowserMusic.provider)}>
              打开{browserMusicProviders[currentBrowserMusic.provider].label}账号管理</button>
           : !qishuiStudioRun&&<button disabled={busy} onClick={()=>void act(()=>call('planCenter.checkMusicReceipt',{attemptId:a.id}))}>核对生成回执</button>
          : <HelpNote label="核对结果">请在原供应商账号核对是否已收到请求及该次结果。</HelpNote>)}
        </div>
        {releaseLink?.success&&<label>汽水发布跳转链接<input readOnly value={releaseLink.data}
          onFocus={event=>event.currentTarget.select()}/></label>}
        {projectLink?.success&&<label>汽水工程跳转链接<input readOnly value={projectLink.data}
          onFocus={event=>event.currentTarget.select()}/></label>}
        {conversationLink?.success&&<label>汽水作曲对话地址<input readOnly value={conversationLink.data}
          onFocus={event=>event.currentTarget.select()}/></label>}
        <ExecutionStepLogs logs={a.stepLogs}/>
        {['lyric_write','music_submit','music_assets','publication'].includes(a.stage)&&<BrowserExecutionStepLogs requestIds={[a.externalTaskId,a.runId]}/>}
        {(diagnostics||setupDiagnostic||browserError||!!a.observations?.length)&&<details className="plan-stage-diagnostics">
         <summary>阶段诊断</summary>
         {diagnostics&&<p>{diagnostics}</p>}
         {setupDiagnostic&&<p>{setupDiagnostic}</p>}
         {!a.reason&&<p>{noStageReason}</p>}
         {browserError&&<p>{message(browserError)}</p>}
         {!!a.observations?.length&&<StageReconciliationObservations observations={a.observations}/>}
        </details>}
        {!coverRecovery&&checkOutcome&&['unknown','dispatching','waiting'].includes(a.state)&&<ManualReconciliationEntry busy={busy}
         onSave={(status,reason)=>void act(()=>call('planCenter.recordReconciliation',{attemptId:a.id,status,reason}))}/>}
      {a.stage==='lyric_write'&&currentRun.snapshot.workflow?.tianyinLyrics&&
        typeof a.result?.tianyinUpstreamJobId==='string'&&<PlanLyricReview jobId={a.result.tianyinUpstreamJobId} label="查看上游 AI 作词记录"/>}
      {a.stage==='lyric_write'&&a.externalTaskId&&!currentRun.snapshot.workflow?.tianyinLyrics&&(currentRun.snapshot.workflow?.doubaoLyrics
       ? <DoubaoPlanRecord accountId={currentRun.snapshot.workflow.doubaoLyrics.accountId} requestId={a.externalTaskId}/>
       : <PlanLyricReview jobId={a.externalTaskId}
       diagnosticsOnly={!usesLyricPipeline&&currentRun.snapshot.songType==='instrumental'}
       label={usesLyricPipeline?(a.result?.hasLyricReview?'查看作词结果与评分':'查看作词记录')
        :blueprintAvailable&&a.state==='succeeded'&&currentRun.snapshot.songType==='instrumental'?'查看蓝本歌曲'
        :reviewAvailable?'查看作词评分与请求':'查看作词记录'}/>)}
       </React.Fragment>;
      })}{runDetail?.publishAttempts.filter(a=>a.itemId===item.id).map(a=>{
       const checkOutcome=needsOutcomeCheck(a.state,a.reason);
       const diagnostics=showsStageDiagnostics(a.state,a.reason)&&stageDiagnostics(a.createdAt,a.updatedAt,a.externalId);
       return <React.Fragment key={a.id}>
        <p>{names[a.platform]??a.platform} / {a.accountId} · <span className={checkOutcome?'plan-stage-check':undefined}>{planStageStatus(a.state,a.reason,'publication')}</span>
         {a.reason&&` · ${message(a.reason)}`}</p>
        <AutomationStageScreenshot stage={a} failure={automationStageFailure(automationFailures,{...a,stage:'publication'})}/>
        <ExecutionStepLogs logs={a.stepLogs} title="发布执行步骤"/>
        {diagnostics&&<details className="plan-stage-diagnostics"><summary>阶段诊断</summary>
         <p>{diagnostics}</p>{!a.reason&&<p>{noStageReason}</p>}
        </details>}
       </React.Fragment>;
      })}{!qishuiStudioRun&&<><ProviderPlanStatus status={execution?.providerText?.find((job:any)=>job.itemId===item.id)}/><PlanRunAssets item={item} run={currentRun} catalog={runDetail?.catalog} workPicker={workPicker} status={execution} busy={busy} act={act}
       coverRequestId={coverRecoveryRequestId(runDetail?.stageAttempts.findLast(attempt=>attempt.itemId===item.id&&attempt.stage==='cover'))}/></>}</div>)}
     {currentRun.snapshot.material.source==='dot'&&<div className="plan-dot-export">
      <button disabled={busy} onClick={()=>void act(async()=>setDotExport(await call('planCenter.exportDotRequests')),{refreshScope:'none'})}>导出 dot 请求清单</button>
      {dotExport&&<p role="status">本地请求清单：<code>{dotExport.file}</code> · {dotExport.requestCount} 项 · 桥投影 {dotExport.bridgeProjection?.state??'未配置'}</p>}
     </div>}
    </section>}
    </div>
   </section>
  </div>}
  {deleting&&<div className="plan-modal-backdrop">
   <section className="plan-confirm" role="dialog" aria-modal="true" aria-labelledby="plan-delete-title"
    onKeyDown={event=>{if(event.key==='Escape'&&!busy)cancelDelete();}}>
    <h2 id="plan-delete-title">删除计划？</h2>
    <p>删除「{deleting.title}」后{deleteStopsRun?'，本次阻塞的执行会停止':''}，计划将从列表移除。已有作品和执行记录会保留。</p>
    {errorNotice}
    {deleteHasActive&&<p className="plan-warning" role="status">执行结束后可删除。</p>}
    <div className="plan-editor-footer">
     <button autoFocus type="button" disabled={busy} onClick={cancelDelete}>取消</button>
     <button type="button" className="plan-delete-button" disabled={busy||deleteHasActive} onClick={()=>void act(async()=>{
      await call('planCenter.delete',{id:deleting.id,expectedRevision:deleting.revision});
      setDeleting(null);closeDetail();notify('计划已删除');
     },{refreshScope:'dashboard'})}>确认删除</button>
    </div>
   </section>
  </div>}
  {workflowEditor&&<PlanWorkflowForm key={workflowEditor.plan?.id??'new'} initial={workflowEditor.plan} busy={busy} error={error} onClose={()=>{setWorkflowEditor(null);setError('')}} onSave={plan=>void saveWorkflow(plan)}/>}
  {editing?.material.source==='creation'&&<div className="plan-modal-backdrop">
   <section role="dialog" aria-modal="true" aria-labelledby="plan-creation-edit-title" className="plan-editor plan-creation-editor scroll-panel">
    <div className="section-title"><h2 id="plan-creation-edit-title">编辑计划</h2><button type="button" disabled={busy} onClick={()=>setEditing(null)}>关闭</button></div>
    <form className="scroll-panel-body" onSubmit={event=>{event.preventDefault();void save();}}>
     <label>名称<input required maxLength={200} value={editing.title} onChange={event=>patch({title:event.target.value})}/></label>
     {errorNotice}
     <div className="plan-editor-footer"><button type="button" disabled={busy} onClick={()=>setEditing(null)}>取消</button><button type="submit" className="primary" disabled={busy||!editing.title.trim()} aria-busy={saving}>{saving?<LoadingIndicator label="正在保存…" />:'保存计划'}</button></div>
    </form>
   </section>
  </div>}
  {editing&&editing.material.source!=='creation'&&<div className="plan-modal-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="plan-edit-title" className="plan-editor scroll-panel"><div className="section-title"><h2 id="plan-edit-title">编辑计划</h2><button onClick={()=>setEditing(null)}>关闭</button></div><form className="scroll-panel-body" onSubmit={e=>{e.preventDefault();void save()}}>
   <div className="form-grid"><label>计划名称<input aria-label="计划名称" required maxLength={200} value={editing.title} onChange={e=>patch({title:e.target.value})}/></label><label>艺人<select aria-label="计划艺人" required value={editing.artistId} onChange={e=>{
 const artistId=e.target.value,material={...editing.material,identity:artistIdentity(artistId,catalog)};
 const artist=localMusicians(data, editing.artistId).find(a=>a.id===artistId);
 if(editing.material.source==='provider')selectSongType(artist?.defaults?.voice==='instrumental'?'instrumental':'vocal',{artistId,material});
 else patch({artistId,material,authorization:{...editing.authorization,publish:false}});
}}><option value="">请选择</option>{localMusicians(data, editing.artistId).map((a:any)=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label><label>独立歌曲数量<input aria-label="独立歌曲数量" type="number" min={1} max={planGenerationCountLimit} value={editing.count} onChange={e=>patch({count:Number(e.target.value)})}/></label></div>
   {editing.routing&&<GenerationRoutes value={editing.routing} onChange={patchRoutes} disabled={busy}/>}
   <fieldset><legend>创作内容</legend>{(editing.material.source==='provider'||promptMode)&&<label>歌曲类型<select aria-label="计划歌曲类型" value={editing.songType??'vocal'} onChange={e=>selectSongType(e.target.value==='instrumental'?'instrumental':'vocal')}><option value="vocal">人声歌曲</option><option value="instrumental">纯音乐</option></select></label>}{editorArtist&&<small>发行艺人 {editorArtist.name} · 人声偏好 {({female:'女声',male:'男声',duet:'对唱',instrumental:'纯音乐'} as Record<string,string>)[editorArtist.defaults?.voice]??'未设置'}</small>}<div className="plan-checkboxes">{(['lyrics','cover','music'] as const).map((key,i)=><label key={key}><input aria-label={['生成歌词','生成封面','生成音乐'][i]} disabled={promptMode||instrumental||(key==="lyrics"&&editing.material.source==="provider")} type="checkbox" checked={key==="lyrics"&&instrumental?false:promptMode||editing.outputs[key]} onChange={e=>patch({outputs:{...editing.outputs,[key]:e.target.checked}})}/>{['歌词','封面','音乐'][i]}</label>)}</div><label>本次故事<textarea aria-label="计划本次故事" value={editing.storyContext?.storyBeat??''} maxLength={10000} onChange={e=>patch({storyContext:{storyStage:editing.storyContext?.storyStage??'',storyBeat:e.target.value}})}/></label><label>{promptMode?'主题方向（每行一项，按天轮换）':'主题方向'}<textarea aria-label="主题方向" value={editing.theme} onChange={e=>patch({theme:e.target.value})}/></label><MusicStylePicker label="曲风模板" value={editing.styleTemplate} inherited={editorArtist?.defaults?.genre} maxLength={4000} onChange={styleTemplate=>patch({styleTemplate})}/><div className="form-grid"><label>内容渠道<select aria-label="内容渠道" value={editing.material.source} onChange={e=>{
     const source=e.target.value as PlanCenterPlan['material']['source'];
     const usePule=source==='pule_prompt';
     const profile=catalog?.profiles.find((p:any)=>p.providerId==='yourmusic'&&p.id===editing.music.profileId)??catalog?.profiles.find((p:any)=>p.providerId==='yourmusic'&&p.kind==='music');
     patch({material:{...editing.material,source},songType:undefined,...(source==='provider'?{songType:'vocal' as const,distinctLyrics:true as const,outputs:{...editing.outputs,lyrics:true}}:{}),text:{...editing.text,consent:false},music:usePule?{...editing.music,route:'pule',profileId:profile?.id,profileRevision:profile?.revision,modelId:profile?.modelId??'chirp-v6',versionPolicy:'first',creditPolicy:undefined,consent:false}:{...editing.music,consent:false},
       ...(usePule?{outputs:{lyrics:true,music:true,cover:true},...(editing.routing&&profile?{routing:{...editing.routing,music:{source:'override',profileId:profile.id}}}:{})}:{}),authorization:{text:false,music:false,publish:false}});
   }}>{promptMode&&<option value="pule_prompt">谱乐 · 快速生成（旧计划）</option>}<option value="provider">文本提供商生成</option><option value="dot">dot · Drive 素材交付</option><option value="manual">手动导入</option></select></label><label hidden={editing.material.source==='provider'||promptMode}>收件通道<input aria-label="收件通道" value={editing.material.channel} onChange={e=>patch({material:{...editing.material,channel:e.target.value}})}/></label><label hidden={editing.material.source==='provider'||promptMode}>收件艺人身份<select aria-label="收件艺人身份" value={editing.material.identity} onChange={e=>patch({material:{...editing.material,identity:e.target.value}})}><option value="">请选择配置中的身份</option>{Object.entries(catalog?.dot?.artistRefs??{}).filter(([,artist])=>artist===editing.artistId).map(([ref])=><option key={ref} value={ref}>{ref}</option>)}</select></label></div>{editing.material.source!=='provider'&&!promptMode&&<HelpNote label="dot 桥接">客户端目前不能直接触发外部 dot 任务。执行后会显示准确请求 ID；由所选 dot 渠道生成并写入已授权 incoming，再通过 receipts 确认。不会替换成 Work 生成。</HelpNote>}</fieldset>
   {!promptMode&&!instrumental&&<fieldset><legend>自动质量评估</legend><div className="form-grid"><label hidden={!!editing.routing}>文本模型配置<select aria-label="文本模型配置" value={editing.text.profileId??''} onChange={e=>{const p=catalog?.profiles.find((p:any)=>p.id===e.target.value);patch({text:{...editing.text,profileId:p?.id,profileRevision:p?.revision,modelId:p?.modelId??undefined,maxOutputTokens:2048,consent:false},authorization:{...editing.authorization,text:false}})}}><option value="">待配置</option>{catalog?.profiles.filter((p:any)=>p.kind==='text'&&(editing.material.source==='provider'?['deepseek','doubao'].includes(p.providerId):p.providerId==='deepseek')).map((p:any)=><option key={p.id} value={p.id}>{p.label} · {p.modelId??'未选模型'}</option>)}</select></label><label>及格分<input aria-label="及格分" type="number" min={0} max={100} value={editing.text.threshold} onChange={e=>patch({text:{...editing.text,threshold:Number(e.target.value)}})}/></label><label>最多改写<input aria-label="最多改写" type="number" min={0} max={2} value={editing.text.maxRewrites} onChange={e=>patch({text:{...editing.text,maxRewrites:Number(e.target.value)}})}/></label><label>评分错误重试<input aria-label="评分错误重试" type="number" min={0} max={2} value={editing.text.maxScoreRetries} onChange={e=>patch({text:{...editing.text,maxScoreRetries:Number(e.target.value)}})}/></label><label>{editing.material.source==='provider'?'本次计划总额度（'+(catalog?.profiles.find((p:any)=>p.id===editing.text.profileId)?.textPricing?.currency??'配置币种未设置')+'，所有歌曲共享）':'每日文本总额度（USD 估算）'}<input aria-label="文本额度" type="number" min={0.000001} max={100} step={0.000001} value={editing.text.budgetMicros?editing.text.budgetMicros/1e6:''} onChange={e=>patch({text:{...editing.text,budgetMicros:e.target.value?Math.round(Number(e.target.value)*1e6):undefined,consent:false},authorization:{...editing.authorization,text:false}})}/></label></div><label className="check"><input aria-label="授权文本模型额度" type="checkbox" checked={editing.authorization.text} onChange={e=>patch({text:{...editing.text,consent:e.target.checked},authorization:{...editing.authorization,text:e.target.checked}})}/>{editing.material.source==='provider'?'允许所选文本提供商在本次计划共享额度内生成歌词、提示词、评分和有限改写':'允许导入歌词在此每日额度内自动评分和有限改写'}</label><HelpNote label="评分范围">歌词40%、曲风提示词30%、两者一致性30%。结构规则与模型质量分分开。模型分是自动意见，不是客观保证，也不评价音频审美或代替平台审核。改写不覆盖原稿，封面将标记需更新。</HelpNote></fieldset>}
   {editing.outputs.music&&<PlanMusicFields plan={editing} catalog={catalog} patch={changes=>{if(editing.routing&&changes.music?.profileId&&changes.music.profileId!==editing.music.profileId)patch({...changes,routing:{...editing.routing,music:{source:'override',profileId:changes.music.profileId}}});else patch(changes)}} busy={busy} refreshModels={()=>void act(async()=>{await call('planCenter.refreshModels',{profileId:editing.music.profileId,expectedRevision:editing.music.profileRevision});setCatalog(await readEditorCatalog());notify('账号历史证据已刷新；当前可用性仍待供应商确认')},{refreshScope:'none'})}/>}
   <PlanFanqieFields key={data.mode + ":" + editing.id} plan={editing} patch={patch}/><details><summary>其他平台设置</summary><fieldset><legend>平台发布</legend><label className="check"><input aria-label="自动发布" type="checkbox" checked={editing.authorization.publish} onChange={e=>patch({authorization:{...editing.authorization,publish:e.target.checked}})}/>自动发布</label><HelpNote label="发布要求">按平台及账号核对专辑目录与能力；追加准备复用原发布队列，版权、条款与正式提交仍在原流程确认。缺少校准合同或账号会话时展示具体原因。</HelpNote>{editing.publishTargets.map((target,index)=>{const pc=albumPlatform(target.platform);const update=(changes:any)=>patch({publishTargets:editing.publishTargets.map((t,i)=>i===index?{...t,...changes}:t)});return <div className="plan-publish-target" key={index}><div className="form-grid"><label>发布平台<select aria-label={`发布平台 ${index+1}`} value={target.platform} onChange={e=>update({platform:e.target.value,accountId:'',album:{mode:'new',title:''}})}>{publicationPlatforms.map(({id,label})=><option key={id} value={id} disabled={!albumPlatform(id)?.albumAdapterImplemented||!!membershipPolicyIssue(membershipPolicy,"platforms",id)}>{label}</option>)}</select></label><label>平台账号<select aria-label={`平台账号 ${index+1}`} required value={target.accountId} onChange={e=>update({accountId:e.target.value,album:{mode:'new',title:''}})}><option value="">请选择</option>{catalog?.accounts.filter((a:any)=>pc?.accountProviders.includes(a.provider)).map((a:any)=><option key={a.id} value={a.id}>{a.label} · {a.authStatus??'状态待核实'}</option>)}</select></label><label>远端艺人身份映射<select aria-label={`身份映射 ${index+1}`} value={target.identityBindingId??''} onChange={e=>update({identityBindingId:e.target.value||undefined})}><option value="">未绑定 · 自动发布保持阻塞</option>{catalog?.identityBindings?.filter((b:any)=>b.artistId===editing.artistId&&b.accountId===target.accountId&&b.bindingState==='bound').map((b:any)=><option key={b.id} value={b.id}>{b.artistDisplayName} · {b.remoteArtistId} · {b.loginState==='valid'?'近期核对有效':'登录待核对'}</option>)}</select></label></div>{!pc?.albumAdapterImplemented&&<p className="plan-warning" role="status">此平台专辑适配器尚未实现，查询、新建和追加均已禁用。</p>}<PlanAlbumFields target={target} index={index} update={update} busy={busy}/><button type="button" onClick={()=>patch({publishTargets:editing.publishTargets.filter((_,i)=>i!==index)})}>移除此账号</button></div>})}<button type="button" disabled={!addablePlatforms.length} onClick={addTarget}>＋ 添加平台账号与专辑</button></fieldset></details>
   {errorNotice}
   <div className="plan-editor-footer"><button type="button" disabled={busy} onClick={()=>setEditing(null)}>取消</button><button className="primary" disabled={busy||!editing.artistId} aria-busy={saving} type="submit">{saving?<LoadingIndicator label="正在保存…" />:'保存计划'}</button></div>
  </form></section></div>}
  {sunoRegenerationConfirm&&<div className="plan-modal-backdrop">
   <section className="plan-confirm" role="dialog" aria-modal="true" aria-labelledby="suno-regeneration-title">
    <h2 id="suno-regeneration-title">重新生成苏诺之音歌曲？</h2>
    <h3>{sunoRegenerationConfirm.plan.title}</h3>
    <p>上次失败原因：{message(sunoRegenerationConfirm.reason)}</p>
    <p>上次已发出生成请求并找到歌曲。重新执行会再生成一组歌曲，可能再次消耗积分并在苏诺之音账号中留下重复作品；原执行记录和失败原因会保留。</p>
    {errorNotice}
    <div className="plan-editor-footer">
     <button type="button" disabled={busy} onClick={()=>{setSunoRegenerationConfirm(null);setError('');}}>返回执行记录</button>
     <button type="button" className="primary" disabled={busy} onClick={()=>void confirmSunoRegeneration(sunoRegenerationConfirm)}>
      {busy?<LoadingIndicator label="正在重新执行…" />:'确认重新生成'}</button>
    </div>
   </section>
  </div>}
  {retryConfirm&&<div className="plan-modal-backdrop">
   <section className="plan-confirm" role="dialog" aria-modal="true" aria-labelledby="plan-retry-title">
    <h2 id="plan-retry-title">继续本次执行？</h2>
    <h3>{retryConfirm.plan.title}</h3>
    <p>{stageLabels[retryConfirm.attempt.stage]??retryConfirm.attempt.stage} · {message(retryConfirm.attempt.reason??retryConfirm.attempt.state)}</p>
    {lyricReviewFailure(retryConfirm.attempt)&&<p>将使用已保存的歌词继续。</p>}
    {lyricTitleFailure(retryConfirm.attempt)&&retryConfirm.attempt.result?.lyricPipelineVersion===1&&
      <p>使用已保存的创作结果继续取名。</p>}
    {lyricResponseFailure(retryConfirm.attempt)&&<p>从本次失败的作词步骤继续，保留已有稿件和评分。</p>}
    {(retryConfirm.run.snapshot.authorization.text||retryConfirm.run.snapshot.authorization.music||
      retryConfirm.run.snapshot.routeSnapshot?.image.capability==='image_api')&&<p>继续执行可能产生服务费用。</p>}
    {errorNotice}
    <div className="plan-editor-footer">
     <button type="button" disabled={busy} onClick={()=>{setRetryConfirm(null);setError('');}}>取消</button>
     <button type="button" className="primary" disabled={busy} onClick={()=>void confirmBlockedExecution(retryConfirm)}>
      {retryStageLabel(retryConfirm.run,retryConfirm.attempt)}</button>
    </div>
   </section>
  </div>}
 </section>;
}
