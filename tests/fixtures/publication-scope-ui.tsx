import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import '../../src/renderer/ui-system.css';
import '../../src/renderer/plan-center.css';
import '../../src/renderer/themes.css';
import {Context} from '../../src/renderer/context';
import PublishCenter from '../../src/renderer/pages/PublishCenter';
import Pipeline from '../../src/renderer/components/PublicationPipelineProgress';
import type {PublicationPlanProgress, PublicationTask, PublicationTaskRun} from '../../src/shared/publication-tasks';
const workId='00000000-0000-4000-8000-000000000001',taskA='00000000-0000-4000-8000-000000000011',taskB='00000000-0000-4000-8000-000000000012',accountA='00000000-0000-4000-8000-000000000021',accountB='00000000-0000-4000-8000-000000000022';
const w=window as any;
w.ui={calls:[],workId,taskA,taskB,accountA,accountB};
const scope=(task:string)=>({publicationTaskId:task,accountId:task===taskA?accountA:accountB});
const prepareGrant={id:'grant-b',revision:1,workId,...scope(taskB),identity:{qqDisplayName:'Account B',artistName:'Fixture artist',maskedKugouId:'***2222'}};
const prepareJob={id:'prepare-b',revision:1,workId,grantId:'grant-b',...scope(taskB),state:'ready',updatedAt:'2026-10-19T00:00:00Z'};
const inspection={authorizationNonce:'00000000-0000-4000-8000-000000000090',identity:{qqDisplayName:'Inspected fixture',artistName:'Fixture artist',maskedKugouId:'***1111',observedAt:'2026-10-19T00:00:00Z'},binding:{transport:'cloud-playwright',sessionId:'offline',pageId:'offline',started:'2026-10-19T00:00:00Z'},page:{mode:'editor',route:'offline'},registered:false};
const submissionJob=(input:any)=>({id:input.publicationTaskId===taskB?'submission-b':'submission-a',workId,...(input.publicationTaskId?scope(input.publicationTaskId):{}),state:'reviewed',revision:1,termsHash:'a'.repeat(64),termsText:input.publicationTaskId===taskB?'Terms for task B':'Terms for task A'});
const recordedAt='2026-10-19T00:00:00Z';
const plan={id:'00000000-0000-4000-8000-000000000031',title:'关联测试计划',revision:1};
const planOptions=Array.from({length:120},(_,index)=>({
 id:`00000000-0000-4000-8000-${String(1000+index).padStart(12,'0')}`,
 title:`合成选择 ${String(index).padStart(3,'0')}`,revision:1,artistName:index===119?'末页艺人':'分页艺人',
}));
planOptions.push({...plan,artistName:'原始艺人'});
w.ui.planOptions=planOptions;
const publicationTask: PublicationTask={
 id:taskA,title:'已保存的发布任务',revision:1,enabled:true,consent:true,cursor:recordedAt,
 execution:{kind:'manual'},steps:[{kind:'plans',planIds:[plan.id]}, {kind:'publish',targets:[{platform:'qqmusic',accountId:accountA}]}],
};
const run: PublicationTaskRun={
 id:'recorded-run',taskId:taskA,requestId:'recorded-request',source:'manual',snapshot:publicationTask,plans:[plan],linked:[],
 dispatch:{tmeIds:[taskA],fanqieIds:[]},state:'completed',detail:'测试投稿已记录',startedAt:recordedAt,updatedAt:recordedAt,
 logs:[{at:recordedAt,state:'completed',detail:'测试投稿已记录'}],
};
const historyTaskB: PublicationTask={...publicationTask,id:taskB,title:'另一条发布任务',steps:[publicationTask.steps[0]]};
const historyRuns=(task:PublicationTask,count:number)=>Array.from({length:count},(_,index)=>{
 const at=new Date(Date.parse(recordedAt)-index*86_400_000).toISOString();
 const suffix=String(index+1).padStart(3,'0');
 return {...run,id:`run-${task.id===taskA?'a':'b'}-${suffix}`,taskId:task.id,
  snapshot:{...task,prepareContract:index===0},startedAt:at,updatedAt:at,
  linked:[{id:'linked-plan-'+suffix,planId:plan.id,owned:true}]};
});
const largeHistory=[...historyRuns(publicationTask,24),...historyRuns(historyTaskB,1)];
const statusRuns=historyRuns(publicationTask,24);
const oldStatusRun=statusRuns[21];
const activeStatusRun={...oldStatusRun,linked:[{id:'borrowed-plan-run',planId:plan.id,owned:false}]};
const statusHistory=statusRuns.map(entry=>entry.id===activeStatusRun.id?activeStatusRun:entry);
const activeStatusRow={task:publicationTask,run:{...activeStatusRun,state:'waiting',detail:'沿用旧执行的活动计划'}};
const successorStatusRow={task:publicationTask,run:{...statusRuns[0],state:'waiting',detail:'新的活动执行'}};
const statusCompleted=Array.from({length:53},(_,index)=>{
 const suffix=String(index+1).padStart(3,'0');
 const id=`00000000-0000-4000-8000-000000002${suffix}`;
 const task={...publicationTask,id,title:`完成任务 ${suffix}`};
 return {task,run:{...run,id:'completed-'+suffix,taskId:id,snapshot:task}};
});
const failedStatusTask={...historyTaskB,title:'失败筛选专用任务'};
const statusRows=()=>[w.ui.nextStatusRun?successorStatusRow:activeStatusRow,...statusCompleted,
 {task:failedStatusTask,run:{...run,id:'failed-filter-run',taskId:taskB,state:'failed'}}];
const summaryPlans=planOptions.slice(0,10);
const summaryTask: PublicationTask={...publicationTask,steps:[{kind:'plans',planIds:summaryPlans.map(plan=>plan.id)}]};
const summaryProgress: PublicationPlanProgress[]=summaryPlans.map((plan,index)=>({
 planId:plan.id,title:plan.title,runId:`summary-run-${index}`,source:'publication_task',owned:true,
 state:index===0?'failed':'completed',items:[],
}));
w.ui.activeStatusTaskRunId=activeStatusRun.id;
w.ui.activeStatusStartedAt=activeStatusRun.startedAt;
w.ui.activeStatusPlanRunId=activeStatusRun.linked[0].id;
w.ui.successorStatusTaskRunId=successorStatusRow.run.id;
w.ui.successorStatusStartedAt=successorStatusRow.run.startedAt;
const onePage=<T,>(items: T[], input: {page?: number;pageSize?:number}, limit:number)=>{
 const pageSize=input.pageSize??limit,page=Math.min(input.page??1,Math.max(1,Math.ceil(items.length/pageSize)));
 return {items:items.slice((page-1)*pageSize,page*pageSize),page,total:items.length,pageSize};
};
const call=async(method:string,input:any={})=>{
 if(method==='planCenter.retry'&&w.ui.renameReview){
  w.ui.calls.push({method,input});
  await new Promise(resolve=>w.ui.releaseResume=resolve);
  if(w.ui.resumeRejected)throw Error('QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED');
  w.ui.exportResumed=true;
  return true;
 }
 if(method==='planCenter.retry'&&w.ui.exportReview){
  w.ui.calls.push({method,input});
  w.ui.exportResumed=true;
  return true;
 }
 if(method==='publicationTasks.page'){
  if(w.ui.summaryFixture){
   w.ui.calls.push({method,input});
   const progress=w.ui.reviewTimeout?summaryProgress.map((row,index)=>index===0?{
    ...row,state:'failed',reason:'QISHUI_RELEASE_RECEIPT_UNKNOWN',
   }:row):w.ui.replyActionFailure?summaryProgress.map((row,index)=>index===0?{
    ...row,state:'failed',reason:'QISHUI_AI_REPLY_ACTION_UNAVAILABLE',
   }:row):w.ui.exportReview?summaryProgress.map((row,index)=>index===0?{
    ...row,state:'blocked',reason:'QISHUI_AI_EXPORT_REVIEW_REQUIRED',
   }:row):summaryProgress;
   return {tasks:[{task:summaryTask,run:{...run,state:'partial'},planProgress:progress}],
    plans:summaryPlans,total:1,page:1,pageSize:50,revisionToken:'summary-revision'};
  }
  if(w.ui.statusFixture){
   w.ui.calls.push({kind:'task-status',method,input});
   const query=(input.query??'').trim(),matching=statusRows().filter(row=>
    (!input.status||row.run.state===input.status)&&(!query||row.task.title.includes(query)||plan.title.includes(query)));
   const {items,...page}=onePage(matching,input,50);
   const result={...page,tasks:items,plans:[plan]};
   if(w.ui.deferStatus===input.status){
    w.ui.deferStatus=undefined;
    return await new Promise(resolve=>w.ui.resolveStatus=()=>resolve(result));
   }
   return result;
  }
  const tasks=w.ui.historyFixture?[{task:publicationTask,run:largeHistory[0]},{task:historyTaskB,run:largeHistory.at(-1)}]:
   [{task:w.ui.updatedTask??publicationTask,run}];
  return {tasks,plans:[plan],total:tasks.length,page:1,pageSize:50};
 }
 if(method==='publicationTasks.progress'&&w.ui.summaryFixture){
  w.ui.calls.push({method,input});
  const selected=summaryProgress.find(row=>row.planId===input.planId);
  if(!selected)throw Error('UNEXPECTED_UNSCOPED_TASK_PROGRESS');
  if(w.ui.renameReview){
   const reason=w.ui.exportResumed?'QISHUI_CLASSIC_RENAME_RESUME':'QISHUI_EXPORT_RENAME_UNVERIFIED';
   const state=w.ui.exportResumed?'waiting':'unknown';
   return [{...selected,state:w.ui.exportResumed?'running':'failed',reason,items:[{
    id:'classic-item',ordinal:1,title:'原始候选',state,reason,stages:[
     {id:'original-rename-attempt',stage:'music_submit',state,reason,exportCanResume:!w.ui.exportResumed},
     {id:'no-verified-pair',stage:'music_submit',state:'unknown',reason:'QISHUI_EXPORT_RENAME_UNVERIFIED',exportCanResume:false},
     {id:'other-stage',stage:'music_assets',state:'unknown',reason:'QISHUI_EXPORT_RENAME_UNVERIFIED',exportCanResume:true},
    ],
   }]}];
  }
  if(w.ui.reviewTimeout){
   const reason='QISHUI_RELEASE_RECEIPT_UNKNOWN';
   return [{...selected,state:'failed',reason,items:[{
    id:'review-item',ordinal:1,title:'本次候选',state:'unknown',reason,stages:[{
     id:'original-release',stage:'music_submit',platform:'qishui',state:'unknown',reason,
    }],
   }]}];
  }
  if(w.ui.replyActionFailure){
   const reason='QISHUI_AI_REPLY_ACTION_UNAVAILABLE';
   return [{...selected,state:'failed',reason,items:[{
    id:'reply-item',ordinal:1,title:'原任务确认',state:'unknown',reason,stages:[{
     id:'original-reply-attempt',stage:'music_submit',platform:'qishui',state:'unknown',reason,
     conversationUrl:'https://music.douyin.com/studio/agent?session_id=fixture-session',
    }],
   }]}];
  }
  if(w.ui.exportReview){
   const reason='QISHUI_AI_EXPORT_REVIEW_REQUIRED';
   return [{...selected,state:'blocked',reason,items:[{
    id:'export-item',ordinal:1,title:'妙响隔离双曲',state:'unknown',reason,stages:[{
     id:'original-export-attempt',stage:'music_submit',platform:'qishui',state:'unknown',reason,
     ...(w.ui.archiveSourceFailure && !w.ui.exportResumed ? {
      exportProgress:['archiving','downloaded'],exportCanResume:false,exportIssue:'DOWNLOAD_SOURCE_INVALID',
     } : {exportProgress:['downloaded',w.ui.exportResumed?'requested':'missing'],exportCanResume:!w.ui.exportResumed}),
    }],
   }]}];
  }
  return new Promise(resolve=>w.ui.resolveSummaryStages=()=>resolve([{
   ...selected, items:[{id:'fixture-item',ordinal:1,title:'单计划阶段记录',state:'failed',stages:[]}],
  }]));
 }
 if(method==='publicationTasks.progress'&&w.ui.statusFixture){
  const selected=w.ui.nextStatusRun?successorStatusRow.run:activeStatusRun;
  w.ui.calls.push({kind:'task-status',method,input,selectedFixtureRun:selected.id});
  if(input.id!==taskA)return [];
  const result=[{planId:plan.id,title:w.ui.nextStatusRun?'新活动执行的计划':'借用的活动计划',runId:selected.linked[0].id,source:'manual',
   owned:!!w.ui.nextStatusRun,state:'running',items:[]} satisfies PublicationPlanProgress];
  if(w.ui.deferStatusProgress){
   w.ui.deferStatusProgress=false;
   return await new Promise(resolve=>w.ui.resolveStatusProgress=()=>resolve(result));
  }
  return result;
 }
 if(method==='publicationTasks.progress')return [{planId:plan.id,title:plan.title,state:'completed',items:[]}];
 if(method==='publicationTasks.togglePlan'){
  w.ui.calls.push({method,input});
  const current:PublicationTask=w.ui.updatedTask??publicationTask;
  if(input.id!==current.id||input.planId!==plan.id||input.expectedRevision!==current.revision)throw Error('REVISION_CONFLICT');
  w.ui.updatedTask={...current,revision:current.revision+1,disabledPlanIds:input.enabled?[]:[plan.id]};
  return w.ui.updatedTask;
 }
 if(['publicationTasks.plans','publicationTasks.plansByIds','publicationTasks.plansPage','publicationTasks.save'].includes(method))w.ui.calls.push({kind:'task-editor',method,input});
 const availableOptions=w.ui.dropLinkedPlan?planOptions.filter(option=>option.id!==plan.id):planOptions;
 if(method==='publicationTasks.plans')return availableOptions;
 if(method==='publicationTasks.plansByIds')return input.ids.flatMap((id:string)=>availableOptions.find(option=>option.id===id)??[]);
 if(method==='publicationTasks.plansPage'){
  if(w.ui.failNextPlanPage){w.ui.failNextPlanPage=false;throw Error('选择计划读取失败');}
  const query=(input.query??'').trim().toLocaleLowerCase(),pageSize=input.pageSize??50;
  const matching=availableOptions.filter(option=>[option.title,option.artistName,option.id].some(value=>value.toLocaleLowerCase().includes(query))&&
   (!input.platform||input.platform===(option.id===planOptions[119].id?'fanqie':'qqmusic')));
  const page=Math.min(input.page??1,Math.max(1,Math.ceil(matching.length/pageSize)));
  return {plans:matching.slice((page-1)*pageSize,page*pageSize),page,total:matching.length,pageSize};
 }
 if(method==='publicationTasks.save')return input.task;
 if(['publicationTasks.history','publicationTasks.historyPage','publicationTasks.timelinePage'].includes(method))
  w.ui.calls.push({kind:'task-history',method,input});
 const runs=(w.ui.statusFixture?statusHistory:w.ui.historyFixture?largeHistory:[run]).filter(row=>row.taskId===input.id);
 if(method==='publicationTasks.history')return runs;
 if(method==='publicationTasks.historyPage'){
  const anchorIndex=runs.findIndex(row=>row.id===input.anchorRunId),pageSize=input.pageSize??20;
  const selected=anchorIndex>=0?{...input,page:Math.floor(anchorIndex/pageSize)+1}:input;
  const {items,...page}=onePage(runs,selected,20);
  return {...page,runs:items.map(({id,taskId,source,state,startedAt,updatedAt,snapshot,linked,plans})=>
   ({id,taskId,source,state,startedAt,updatedAt,prepareContract:snapshot.prepareContract,linked,plans}))};
 }
 if(method==='publicationTasks.timelinePage'){
  const target=runs.find(row=>row.id===input.runId);
  if(!target)throw Error('NOT_FOUND');
  if(w.ui.failNextTimeline){w.ui.failNextTimeline=false;throw Error('测试日志读取失败');}
  const logs=Array.from({length:target.id==='run-a-001'?205:1},(_,index)=>
   ({id:target.id+'-log-'+index,at:new Date(Date.parse(target.startedAt)+index*1000).toISOString(),
    state:'completed',kind:'step',detail:`${target.id} 日志 ${String(index+1).padStart(3,'0')}`}));
  const {items,...page}=onePage(w.ui.statusFixture||w.ui.historyFixture?logs:target.logs,input,100);
  const result={...page,logs:items};
  if(w.ui.deferTimelineRunId===target.id){
   w.ui.deferTimelineRunId=undefined;
   return await new Promise(resolve=>w.ui.resolveHistoryTimeline=()=>resolve(result));
  }
  return result;
 }
 return {};
};
w.rainfall={
 tmeAiPrepare:async(action:string,input:any)=>{w.ui.calls.push({kind:'prepare',action,input});if(action==='list')return {ok:true,value:{grants:[prepareGrant],jobs:[prepareJob]}};if(action==='context')return {ok:true,value:{grant:prepareGrant,job:prepareJob}};if(action==='inspect'){if(w.ui.deferInspect)return new Promise(resolve=>w.ui.resolveInspect=()=>resolve({ok:true,value:inspection}));return {ok:true,value:inspection};}return {ok:true,value:{}};},
 tmeAiSubmission:async(action:string,input:any)=>{w.ui.calls.push({kind:'submission',action,input});const job=submissionJob(input);return {ok:true,value:action==='authorizeAndSubmit'||action==='reconcile'?job:{ready:true,capability:{available:true},job,jobs:[job,{...submissionJob({publicationTaskId:taskB}),id:'foreign-job',termsText:'Foreign terms must stay hidden'}]}};},
};
function Fixture(){
 const [kind,setKind]=useState('prepare'),[task,setTask]=useState(taskA),[legacy,setLegacy]=useState(false);
 w.ui.setKind=setKind;w.ui.setTask=setTask;w.ui.setLegacy=setLegacy;
 const data={mode:'production',works:[{id:workId,title:'Same fixture work',assets:{audio_A:'a'}}],artists:[],accounts:[{id:accountA,name:'Account A',provider:'tme'},{id:accountB,name:'Account B',provider:'tme'},{id:'fixture-fanqie',name:'测试番茄账号',provider:'fanqie'}],platformConfigurations:[],publicationRequests:[],publicationPipelineJobs:[{id:taskA,workId,title:'Task A',accountId:accountA,state:'awaiting_authorization',targets:['qqmusic']},{id:taskB,workId,title:'Task B',accountId:accountB,state:'needs_configuration',targets:['qqmusic']}]};
 const job={id:legacy?'legacy-task':task,workId,title:legacy?'Legacy task':task===taskA?'Task A':'Task B',...(!legacy?{accountId:scope(task).accountId}:{}),targets:['qqmusic'],state:kind==='submission'?'awaiting_confirmation':'awaiting_authorization'};
 return <Context.Provider value={{data,selected:[workId],publishSelection:{workIds:[workId],targets:[],accountOverrides:{}},setPublishSelection:async()=>{},refresh:async()=>{},call,go:(...args: string[])=>{w.ui.navigation=args;},notify:()=>{}} as any}>
  {kind==='center'||kind==='center-browser'
   ?<div data-testid={`publish-${kind}`}><PublishCenter key={kind} browser={kind==='center-browser'}/></div>
   :<Pipeline jobs={[job]} data={data} onRefresh={async()=>{}} onTrack={()=>{}} onConfigure={()=>{}}/>}
 </Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
