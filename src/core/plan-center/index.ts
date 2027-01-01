import {freezePlanIdentities} from '../plan-identity';
import {freezePlanRoutes,planRouteIssue,freezeArtist,frozenRouteIssue} from '../generation-config';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { parseDraft } from '../../shared/creation';
import { TextEvaluationScoreSchema } from '../../shared/text-evaluation';
import { PairSchema } from '../quality/contracts';
import { pairHash } from '../quality/scoring';
import type { Repository } from '../database';
import { PlanCenterPlanSchema, PlanCenterSaveSchema, PlanCenterDeleteSchema, PlanCenterToggleSchema, PlanCenterScheduleCreationSchema, PlanCenterIdSchema, PlanCenterRunSchema, PlanCenterStopSchema, PlanCenterClaimSchema, PlanCenterRecordSchema, PlanCenterStepLogAppendSchema, PlanCenterStepLogsAppendSchema, PlanCenterReconcileSchema, PlanCenterManualObservationSchema, PlanCenterRetrySchema, PlanCenterMaterialsSchema, PlanCenterCapabilitySchema, PlanCenterCapabilityNames, isPublicationPlan } from '../../shared/plan-center';
import type { CreationTaskSummary, PlanCenterPlan, PlanCenterPlanInput, PlanCenterCapabilities, PlanCenterCapabilityName, PlanCenterRun, PlanCenterItem, PlanCenterStage, PlanCenterStageAttempt, PlanCenterStepLog, PlanCenterPublishAttempt, PlanCenterAlbumBinding, PlanCenterPublishTarget, PlanCenterList, PlanCenterMigration } from '../../shared/plan-center';
import { planRunActive, planRunBlocksDeletion, planStageCancelsOnStop } from '../../shared/plan-center';
import { CenterStore, canonical, digest, isLegacyOwned } from './storage';
import { dueTimes } from './schedule';
import {providerPlanProof} from '../provider-plan-text';
import {ProviderTextJobSchema} from '../../shared/provider-text';
import {authorizeGraphPlanExecution,freezePlanWorkflow,freezeWorkflowPromptForRun,planMusicLyricsFormatKey,planMusicUsesLyricInput,planWorkflowIssue,planWorkflowMusicIssue,refreshPlanArtist,verifiedPlanLyrics,withWorkflowMusicInputs,workflowBrowserContentRejection} from '../plan-workflow';
import {isLocalPublicationWorkflow,isQishuiStudioWorkflow,qishuiStudioUsesLyrics,workflowPublicationPlatforms} from '../../shared/plan-workflow-graph';
import {workflowBrowserMusic} from '../../shared/plan-workflow-fields';
import {readSunoBrowserReceipt} from '../../shared/plan-pule';
import {structuredLyricsFormat,sunoWavIdentityMissing} from '../../shared/pule-browser';
import {readWorkflowPublication} from '../plan-workflow-publication';
import {canRetryQishuiAiRelease,qishuiAiOriginalReleaseRetry,qishuiAiExportReview,qishuiAiExportResume,qishuiCanvasRetryReasons,qishuiGenerationRetryableRejection,qishuiGenerationRetryableTimeout} from '../../shared/qishui';
import {readQishuiStudioRun,requeueQishuiArchiveSourceFailure} from '../qishui-studio';
import {canResumeClassicRename} from '../plan-qishui-studio';
import {qishuiClassicRenameResume} from '../../shared/qishui';
import { MembershipPolicyError, membershipPolicyFailure, workflowNodePlatformKey, type MembershipPolicyFailure, type MembershipPolicySnapshot } from "../../shared/membership-policy";
import { planPolicyPlatformKeys } from "../plan-membership-policy";
export { isLegacyOwned } from './storage';

export type PlanCenterOptions = {
  now?:()=>Date|string;
  capabilities?:Partial<PlanCenterCapabilities>|(()=>Partial<PlanCenterCapabilities>);
  ports?:{albumCatalog?:(input:{platform:string;accountId:string})=>{evidenceId:string;albums:Array<{id:string}>}};
  // Recovery is a process-start action. Long-lived integrations must reuse the service instance.
  recoverDispatching?:boolean;
  prepareDownloads?: (plan: PlanCenterPlan) => NonNullable<PlanCenterRun['downloadFolders']>;
  membershipPolicy?: () => MembershipPolicySnapshot | null | undefined;
};
const terminalRuns=new Set(['completed','stopped','failed']);
const names:Record<PlanCenterStage,PlanCenterCapabilityName|undefined>={dot:'dot',text_generate:'text',text_score:'text',lyric_write:'text',cover:'cover',music_submit:'music',music_assets:'music',materials:undefined};
const safeId=z.string().min(1).max(500);
const sunoRepeatablePostGenerationFailures=new Set(['SUNO_CN_RENAME_MENU_UNAVAILABLE','SUNO_CN_RENAME_UNCONFIRMED']);
const targetInput=z.strictObject({runId:safeId,platform:safeId,accountId:safeId});
const publishInput=targetInput.extend({itemId:safeId});
const missingTheme=(plan:PlanCenterPlanInput)=>['provider','pule_prompt'].includes(plan.material.source??'dot')&&!plan.theme?.trim()&&!plan.storyContext?.storyBeat.trim();
const deletedPlanKey=(id:string)=>'plan-center:deleted-plan:'+id;

// Keep diagnostics bounded without allowing a busy polling loop to break a real stage transition.
function boundedStepLogs(logs:PlanCenterStepLog[]):PlanCenterStepLog[] {
  const next=logs.sort((a,b)=>a.at.localeCompare(b.at));
  if(next.length<=2000)return next;
  return [next[0]!,{at:next.at(-1998)!.at,action:'日志截断',outcome:'unknown',reason:'超过 2000 条，保留阶段开始和最近的步骤'},...next.slice(-1998)];
}
function withStepLog(existing:PlanCenterStepLog[]|undefined,event:PlanCenterStepLog):PlanCenterStepLog[] {
  return boundedStepLogs([...(existing??[]),event]);
}

function creationTaskState(run?: PlanCenterRun, item?: PlanCenterItem): CreationTaskSummary['state'] {
  if (!run) return 'pending';
  if (run.state === 'completed' || run.state === 'stopped') return run.state;
  if (item?.state === 'unknown') return 'unknown';
  if (run.state === 'stopping') return 'stopping';
  if (run.state === 'failed' || item?.state === 'failed' || item?.state === 'not_found') return 'failed';
  if (run.state === 'blocked') return 'blocked';
  if (item?.reason === 'COVER_REQUIRED') return 'awaiting_cover';
  return 'running';
}
export class PlanCenterService {
  private store:CenterStore;
  constructor(readonly repo:Repository,readonly options:PlanCenterOptions={}) {
    this.store=new CenterStore(repo);
    if(options.recoverDispatching!==false)this.recover();
  }
  private now() {const n=this.options.now?.()??new Date();return new Date(n).toISOString();}
  policyFailure(plan:PlanCenterPlan, source?:PlanCenterRun['source']):MembershipPolicyFailure|undefined {
    const policy=this.options.membershipPolicy?.();
    if(policy===undefined)return;
    if(source==='publication_task'){
      const denied=membershipPolicyFailure(policy,'publish');
      if(denied)return denied;
    }
    return membershipPolicyFailure(policy,'plans',planPolicyPlatformKeys(this.repo,plan));
  }
  policyFailureForOwner({runId,attemptId}:{runId?:string;attemptId?:string}) {
    if(this.options.membershipPolicy?.()===undefined)return;
    const id=runId??(attemptId?this.store.get('stage',attemptId)?.runId:undefined);
    const run=id?this.store.get('run',id):undefined;
    return run?this.policyFailure(run.snapshot,run.source):membershipPolicyFailure(null,'plans');
  }
  private assertPlanPolicy(plan:PlanCenterPlan) {
    const denied=this.policyFailure(plan);
    if(denied)throw new MembershipPolicyError(denied);
  }
  /** Hold new stages for the current policy without changing attempts that already hold receipts. */
  syncRunPolicy(run:PlanCenterRun):boolean {
    if(terminalRuns.has(run.state)||run.stopRequested)return true;
    const denied=this.policyFailure(run.snapshot,run.source);
    if(denied){
      if(run.state!=='blocked'||run.reason!==denied.code||run.reasonDetail!==denied.message)
        this.store.put('run',{...run,state:'blocked',reason:denied.code,reasonDetail:denied.message,updatedAt:this.now()});
      return false;
    }
    if(run.reason==='MODULE_NOT_OPEN'||run.reason==='POLICY_UNAVAILABLE'){
      this.store.put('run',{...run,state:'running',reason:undefined,reasonDetail:undefined,updatedAt:this.now()});
      this.refresh(run.id);
    }
    return true;
  }
  private checkCreationSchedule(plan:PlanCenterPlan) {
    if((plan.material.source!=='creation'&&!plan.workflow)||!plan.enabled||plan.schedule.kind!=='once')return;
    const at=DateTime.fromISO(`${plan.schedule.date}T${plan.schedule.localTime}`,{zone:plan.timezone});
    if(at.toMillis()<=Date.parse(this.now()))throw Error('CREATION_SCHEDULE_IN_PAST');
  }
  capabilities():PlanCenterCapabilities {
    const supplied=typeof this.options.capabilities==='function'?this.options.capabilities():this.options.capabilities??{};
    const result={} as PlanCenterCapabilities;
    for(const key of PlanCenterCapabilityNames)result[key]=PlanCenterCapabilitySchema.parse(supplied[key]??{available:false,reason:key==='dot'?'DOT_CREATION_PORT_UNAVAILABLE':`${key.toUpperCase()}_PORT_UNAVAILABLE`});
    return result;
  }
  list():PlanCenterList {
    return {plans:this.store.all('plan'),runs:this.store.all('run'),items:this.store.all('item'),stageAttempts:this.store.all('stage'),publishAttempts:this.store.all('publish'),occurrences:this.store.all('occurrence'),albumBindings:this.store.all('album'),migration:this.store.all('migration').at(-1)??null};
  }
  schedulerSnapshot():Pick<PlanCenterList,'runs'|'items'|'stageAttempts'|'publishAttempts'|'albumBindings'> {
    const runs=this.store.all('run',{field:'state',values:['running','waiting','blocked','stopping']});
    const runIds=runs.map(run=>run.id);
    return {
      runs,
      items:this.store.all('item',{field:'runId',values:runIds}),
      stageAttempts:this.store.all('stage',{field:'runId',values:runIds}),
      publishAttempts:this.store.all('publish',{field:'runId',values:runIds}),
      albumBindings:this.store.all('album',{field:'createdByRunId',values:runIds}),
    };
  }
  /** Re-read only runs already selected by the scheduler, including ones that finished during this tick. */
  synchronizationSnapshot(runIds:readonly string[]):Pick<PlanCenterList,'runs'|'items'|'stageAttempts'> {
    const runs=this.store.getMany('run',runIds);
    const ids=runs.map(run=>run.id);
    return {
      runs,
      items:this.store.all('item',{field:'runId',values:ids}),
      stageAttempts:this.store.all('stage',{field:'runId',values:ids}),
    };
  }
  listCreationTasks(): CreationTaskSummary[] {
    const plans = this.store.creationPlans();
    if (!plans.length) return [];
    const planIds = plans.map(plan => plan.id);
    const latestRuns = new Map(this.store.latestCreationRuns(planIds).map(run => [run.planId, run]));
    const runIds = [...latestRuns.values()].map(run => run.id);
    const items = new Map(this.store.all('item', { field: 'runId', values: runIds }).map(item => [item.runId, item]));
    const itemIds = [...items.values()].map(item => item.id);
    const coverErrors = new Map<string, string>();
    for (const { value } of this.repo.waitingCoverInboxByPlanItems(itemIds)) {
      if (value?.state !== 'waiting' || typeof value.planItemId !== 'string') continue;
      const reason = value.reason ?? value.generation?.reason;
      if (typeof reason === 'string') coverErrors.set(value.planItemId, reason);
    }
    return plans.reverse().sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).map(plan => {
      const run = latestRuns.get(plan.id);
      const item = run && items.get(run.id);
      const state = creationTaskState(run, item);
      return {
        planId: plan.id, runId: run?.id, workId: item?.workId,
        title: plan.title, style: plan.creationDraft!.style,
        state, reason: state==='stopped' ? run?.reason :
          (state==='awaiting_cover' && item ? coverErrors.get(item.id) : undefined) ?? item?.reason ?? run?.reason,
      };
    });
  }
  save(input:{plan:PlanCenterPlanInput;expectedRevision:number|null}) {
    const parsed=PlanCenterSaveSchema.parse(input);
    this.checkCreationSchedule(parsed.plan);
    if(parsed.plan.enabled&&missingTheme(parsed.plan))throw Error('THEME_REQUIRED');
    return this.repo.transaction(()=>{
      const old=this.store.get('plan',parsed.plan.id);
      if(!old&&this.repo.maybe('settings',deletedPlanKey(parsed.plan.id)))throw Error('PLAN_DELETED');
      if((old?.revision??null)!==parsed.expectedRevision)throw Error('REVISION_CONFLICT');
      if(parsed.plan.fanqie?.accountId&&this.repo.maybe('accounts',parsed.plan.fanqie.accountId)?.provider!=='fanqie')
        throw Error('ACCOUNT_PROVIDER_MISMATCH');
      const tianyinAccountId=parsed.plan.workflow?.tianyinLyrics?.accountId;
      if(tianyinAccountId&&tianyinAccountId!==old?.workflow?.tianyinLyrics?.accountId&&
        this.repo.maybe('accounts',tianyinAccountId)?.provider!=='netease_tianyin')throw Error('TIANYIN_ACCOUNT_REQUIRED');
      const promptPlan=parsed.plan.material.source==='pule_prompt';
      const instrumental=parsed.plan.songType==='instrumental';
      if(instrumental&&(!parsed.plan.outputs.music||!['provider','pule_prompt','creation','workflow'].includes(parsed.plan.material.source)))throw Error('INSTRUMENTAL_MUSIC_REQUIRED');
      const typedPlan=instrumental&&!parsed.plan.workflow?{...parsed.plan,outputs:{...parsed.plan.outputs,lyrics:false},text:{...parsed.plan.text,consent:false},authorization:{...parsed.plan.authorization,text:false}}:parsed.plan;
      const planInput=promptPlan?{
        ...typedPlan,outputs:{...typedPlan.outputs,cover:true},
        ...(parsed.plan.routing||!parsed.plan.music.profileId?{}:{routing:{
          text:{source:'default' as const},image:{source:'default' as const},
          music:{source:'override' as const,profileId:parsed.plan.music.profileId},
        }}),
      }:typedPlan;
      const local=isLocalPublicationWorkflow(planInput.workflow?.graph);
      const routed=local?planInput:freezePlanIdentities(this.repo,freezePlanRoutes(this.repo,planInput));
      let inputPlan=routed.workflow?freezePlanWorkflow(this.repo,routed):freezeArtist(this.repo,routed);
      if(isQishuiStudioWorkflow(inputPlan.workflow?.graph)&&workflowPublicationPlatforms(inputPlan.workflow?.graph).length)
        inputPlan={...inputPlan,authorization:{...inputPlan.authorization,publish:true}};
      this.checkWorkflowSchedule(inputPlan);
      if(!inputPlan.workflow&&old?.routeSnapshot&&digest(old.routeSnapshot)!==digest(inputPlan.routeSnapshot)){inputPlan={...inputPlan,text:{...inputPlan.text,consent:false},music:{...inputPlan.music,consent:false},authorization:{...inputPlan.authorization,text:false,music:false}};}
      if(inputPlan.material.source==='provider'&&!instrumental&&inputPlan.text.profileId){
        const profile=this.repo.maybe('settings','api-profile:'+inputPlan.text.profileId);
        if(!profile||profile.kind!=='text'||!['deepseek','doubao'].includes(profile.providerId))throw Error('TEXT_PROFILE_REQUIRED');
        if(profile.revision!==inputPlan.text.profileRevision)throw Error('PROFILE_REVISION_CHANGED');
        inputPlan={...inputPlan,text:{...inputPlan.text,modelId:profile.modelId??undefined,maxOutputTokens:inputPlan.text.maxOutputTokens??2048}};
      }
      const policy=this.options.membershipPolicy?.();
      if(policy!==undefined){
        const previous=old&&!inputPlan.enabled?new Set(planPolicyPlatformKeys(this.repo,old)):undefined;
        const previousNodes=old?.workflow?.graph?.nodes??[];
        const newNodes=(inputPlan.workflow?.graph?.nodes??[]).filter(node=>!previousNodes.includes(node))
          .map(workflowNodePlatformKey).filter((key):key is string=>!!key);
        const keys=[...new Set([...newNodes,...planPolicyPlatformKeys(this.repo,inputPlan).filter(key=>!previous?.has(key))])];
        const denied=membershipPolicyFailure(policy,'plans',keys);
        if(denied)throw new MembershipPolicyError(denied);
      }
      const now=this.now(),plan=this.store.put('plan',{...inputPlan,revision:(old?.revision??0)+1,createdAt:old?.createdAt??now,updatedAt:now});
      if(!old||digest(old.schedule)!==digest(plan.schedule)||old.enabled!==plan.enabled)
        this.store.put('cursor',{id:plan.id,lastAt:now});
      return plan;
    });
  }
  read(input:z.input<typeof PlanCenterIdSchema>) {
    const {id}=PlanCenterIdSchema.parse(input),plan=this.store.get('plan',id);
    if(!plan)throw Error('NOT_FOUND');
    return refreshPlanArtist(this.repo,plan);
  }
  delete(input:z.input<typeof PlanCenterDeleteSchema>, onStopped?:(run:PlanCenterRun)=>void) {
    const {id,expectedRevision}=PlanCenterDeleteSchema.parse(input);
    return this.repo.transaction(()=>{
      const plan=this.read({id});
      if(plan.revision!==expectedRevision)throw Error('REVISION_CONFLICT');
      const unfinished=this.store.activeRunsForPlan(id),activity=this.activityForRuns(unfinished.map(run=>run.id));
      if(unfinished.some(run=>planRunBlocksDeletion(run,activity)))throw Error('ACTIVE_RUN');
      for(const run of unfinished){
        const stopped=this.stop({runId:run.id});
        onStopped?.(stopped);
      }
      this.repo.save('settings',{id:deletedPlanKey(id),value:{plan,deletedAt:this.now()}});
      this.store.remove('plan',id);
      this.store.remove('cursor',id);
      this.repo.audit('planCenter.plan.deleted',id,{revision:expectedRevision});
      return {id};
    });
  }
  toggle(input:z.input<typeof PlanCenterToggleSchema>) {
    const p=PlanCenterToggleSchema.parse(input);
    return this.repo.transaction(()=>{
      const old=this.store.get('plan',p.id);
      if(!old)throw Error('NOT_FOUND');
      if(old.revision!==p.expectedRevision)throw Error('REVISION_CONFLICT');
      if(p.enabled&&missingTheme(old))throw Error('THEME_REQUIRED');
      const now=this.now();
      const change={enabled:p.enabled,revision:old.revision+1,updatedAt:now};
      const plan={...refreshPlanArtist(this.repo,old),...change};
      if(p.enabled)this.assertPlanPolicy(plan);
      this.checkCreationSchedule(plan);
      this.checkWorkflowSchedule(plan);
      this.store.put('plan',{...old,...change});
      this.store.put('cursor',{id:plan.id,lastAt:now});
      return plan;
    });
  }
  private checkWorkflowSchedule(plan:PlanCenterPlan) {
    if(plan.enabled&&workflowPublicationPlatforms(plan.workflow?.graph).length){
      if(!plan.authorization.publish&&!isQishuiStudioWorkflow(plan.workflow?.graph))throw Error('WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED');
      const issue=planWorkflowIssue(this.repo,withWorkflowMusicInputs(plan));
      if(issue)throw Error(issue);
    }
  }
  scheduleCreation(input:unknown) {
    const p=PlanCenterScheduleCreationSchema.parse(input);
    return this.repo.transaction(()=>{
      const old=this.store.get('plan',p.id);
      if(old?.material.source!=='creation')throw Error('NOT_FOUND');
      if(old.revision!==p.expectedRevision)throw Error('REVISION_CONFLICT');
      if(this.hasActiveRun(old.id))throw Error('ACTIVE_RUN');
      const now=this.now(),plan={...old,enabled:true,schedule:p.schedule,updatedAt:now,revision:old.revision+1};
      this.assertPlanPolicy(plan);
      this.checkCreationSchedule(plan);
      const issue=planRouteIssue(this.repo,plan);
      if(issue)throw Error(issue);
      this.store.put('cursor',{id:plan.id,lastAt:now});
      return this.store.put('plan',plan);
    });
  }
  preview(input:z.input<typeof PlanCenterIdSchema>) {
    return this.previewPlan(withWorkflowMusicInputs(this.read(input)));
  }
  /** Task children freeze the current routes at dispatch time without changing the saved plan. */
  previewForPublication(input:z.input<typeof PlanCenterIdSchema>) {
    return this.previewPlan(this.currentPublicationPlan(input));
  }
  private currentPublicationPlan(input:z.input<typeof PlanCenterIdSchema>):PlanCenterPlan {
    return this.resolvePublicationPlan(this.read(input));
  }
  private resolvePublicationPlan(plan:PlanCenterPlan):PlanCenterPlan {
    return withWorkflowMusicInputs(freezePlanRoutes(this.repo,plan));
  }
  publicationPolicyFailure(plan:PlanCenterPlan) {
    if(this.options.membershipPolicy?.()===undefined)return;
    const saved=this.policyFailure(plan,'publication_task');
    if(saved)return saved;
    try { return this.policyFailure(this.resolvePublicationPlan(refreshPlanArtist(this.repo,plan)),'publication_task'); }
    catch { /* A changed grant is reported by the existing dispatch validation. */ }
  }
  private previewPlan(plan:PlanCenterPlan) {
    const summary={title:plan.title,artistId:plan.artistId,count:plan.count,outputs:plan.outputs,theme:plan.theme,styleTemplate:plan.styleTemplate,artistSnapshot:plan.artistSnapshot,storyContext:plan.storyContext,material:plan.material,text:plan.text,music:plan.music,routing:plan.routing,routeSnapshot:plan.routeSnapshot,routeIssue:planWorkflowIssue(this.repo,plan)??planRouteIssue(this.repo,plan),publishTargets:plan.publishTargets.filter(t=>t.enabled),fanqie:plan.fanqie,authorization:plan.authorization,...(plan.songType?{songType:plan.songType}:{})};
    return {planRevision:plan.revision,summaryHash:digest({plan,summary}),summary};
  }
  run(input:z.input<typeof PlanCenterRunSchema>) {
    const p=PlanCenterRunSchema.parse(input);
    return this.runTrusted(p);
  }
  /** Internal-only directory dispatch. Public run validation never accepts this source. */
  runDirectory(input:Omit<z.input<typeof PlanCenterRunSchema>,'source'|'confirmGeneration'|'confirmPublication'>){
    const parsed=PlanCenterRunSchema.omit({source:true,confirmGeneration:true,confirmPublication:true}).parse(input);
    return this.runTrusted({...parsed,source:'directory'});
  }
  runForPublication(input:Omit<z.input<typeof PlanCenterRunSchema>,'source'|'confirmGeneration'|'confirmPublication'>,includePlanPublication:boolean,prepareContract?:boolean){
    const parsed=PlanCenterRunSchema.omit({source:true,confirmGeneration:true,confirmPublication:true}).parse(input);
    return this.runTrusted({...parsed,source:'publication_task'},includePlanPublication,prepareContract);
  }
  private runTrusted(p:Omit<z.output<typeof PlanCenterRunSchema>,'source'>&{source:'manual'|'debug'|'directory'|'publication_task'},includePlanPublication=false,prepareContract?:boolean){
    return this.repo.transaction(()=>{
      if(!!p.retrySunoRunId!==(p.confirmSunoRegeneration===true))throw Error('SUNO_RETRY_CONFIRMATION_REQUIRED');
      if(p.retrySunoRunId&&(!p.confirmSunoRegeneration||!['manual','debug'].includes(p.source)))throw Error('SUNO_RETRY_SCOPE');
      const existing=this.store.runByRequestId(p.requestId);
      if(existing) {if(existing.planId!==p.id||existing.source!==p.source||existing.summaryHash!==p.summaryHash||existing.planRevision!==p.expectedRevision||
        (existing.prepareContract??true)!==(prepareContract??true))throw Error('REQUEST_ID_CONFLICT');return existing;}
      const plan=p.source==='publication_task'
        ?this.currentPublicationPlan({id:p.id})
        :withWorkflowMusicInputs(this.read({id:p.id}));
      if(plan.revision!==p.expectedRevision)throw Error('REVISION_CONFLICT');
      if(this.previewPlan(plan).summaryHash!==p.summaryHash)throw Error('SUMMARY_CONFLICT');
      const denied=this.policyFailure(plan,p.source);
      if(denied)return this.recordPolicyRejection(plan,p.source,p.requestId,p.summaryHash,denied,undefined,prepareContract);
      const publishes=workflowPublicationPlatforms(plan.workflow?.graph).length>0;
      const local=isLocalPublicationWorkflow(plan.workflow?.graph);
      if(plan.workflow?.graph&&(p.source==='manual'||p.source==='debug')){
        if(p.retrySunoRunId&&workflowBrowserMusic(plan.workflow)?.provider!=='suno_cn')throw Error('SUNO_RETRY_SCOPE');
        if(!local&&!p.confirmGeneration)throw Error('WORKFLOW_CONFIRMATION_REQUIRED');
        if(local&&p.confirmGeneration)throw Error('WORKFLOW_CONFIRMATION_SCOPE');
        if(publishes&&!p.confirmPublication)throw Error('WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED');
        if(!publishes&&p.confirmPublication)throw Error('WORKFLOW_CONFIRMATION_SCOPE');
        const issue=planWorkflowIssue(this.repo,plan)??planRouteIssue(this.repo,plan);
        if(issue)throw Error(issue);
        const superseded=p.retrySunoRunId?this.supersedeSunoRun(p.retrySunoRunId,plan):undefined;
        const created=this.createRun(authorizeGraphPlanExecution(plan,publishes),p.source,p.requestId,p.summaryHash);
        if(superseded)this.store.put('stage',{...superseded,supersededByRunId:created.id});
        return created;
      }
      if(p.retrySunoRunId)throw Error('SUNO_RETRY_SCOPE');
      if(p.confirmGeneration||p.confirmPublication)throw Error('WORKFLOW_CONFIRMATION_SCOPE');
      if(p.source==='publication_task'){
        if(!isPublicationPlan(plan)||local&&!includePlanPublication)throw Error('PUBLICATION_PLAN_UNAVAILABLE');
        const authorized=plan.workflow?.graph?authorizeGraphPlanExecution(plan,includePlanPublication&&publishes):plan;
        const snapshot=includePlanPublication?authorized:
          {...authorized,fanqie:undefined,publishTargets:[],authorization:{...authorized.authorization,publish:false}};
        return this.createRun(snapshot,p.source,p.requestId,p.summaryHash,undefined,prepareContract);
      }
      if(local&&p.source==='directory'&&!plan.authorization.publish)throw Error('WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED');
      if(!local&&plan.workflow?.graph&&p.source==='directory'&&
        (!plan.authorization.text||!plan.text.consent||!plan.authorization.music||!plan.music.consent||publishes&&!plan.authorization.publish))
        throw Error('WORKFLOW_CONFIRMATION_REQUIRED');
      return this.createRun(plan,p.source,p.requestId,p.summaryHash);
    });
  }
  private supersedeSunoRun(runId:string,plan:PlanCenterPlan) {
    const previous=this.store.get('run',runId);
    if(!previous||previous.planId!==plan.id||previous.stopRequested||previous.state!=='blocked'||
      workflowBrowserMusic(previous.snapshot.workflow)?.provider!=='suno_cn'||plan.count!==1)
      throw Error('SUNO_RETRY_SCOPE');
    const items=this.store.all('item',{field:'runId',values:[runId]});
    const attempts=this.store.all('stage',{field:'runId',values:[runId]});
    if(items.length!==1)throw Error('SUNO_RETRY_SCOPE');
    const item=items[0];
    const laterStageAttempt=attempts.some(attempt=>attempt.itemId===item.id&&['music_assets','cover','materials'].includes(attempt.stage));
    if(item.workId||item.versions.length||item.materials||laterStageAttempt)throw Error('SUNO_RETRY_SCOPE');
    const submitAttempts=attempts.filter(attempt=>attempt.itemId===item.id&&attempt.stage==='music_submit');
    const failed=submitAttempts.at(-1);
    const receipt=failed?.state==='unknown'?readSunoBrowserReceipt(failed.result):undefined;
    const next=this.next({runId,itemId:item.id});
    const activeStages=attempts.filter(attempt=>['dispatching','waiting','unknown'].includes(attempt.state));
    const activePublications=this.store.all('publish',{field:'runId',values:[runId]}).some(attempt=>
      ['dispatching','submitted','reviewing','unknown'].includes(attempt.state));
    const activeAlbum=this.store.all('album',{field:'createdByRunId',values:[runId]}).some(binding=>['dispatching','unknown'].includes(binding.state));
    if(!failed||failed.state!=='unknown'||!failed.reason||!sunoRepeatablePostGenerationFailures.has(failed.reason)||!receipt||
      next?.stage!=='music_submit'||next.attemptId!==failed.id||activeStages.length!==1||activeStages[0].id!==failed.id||activePublications||activeAlbum)
      throw Error('SUNO_RETRY_SCOPE');
    const saved=this.store.put('stage',{...failed,state:'failed',updatedAt:this.now()});
    this.refresh(previous.id);
    return saved;
  }
  private hasActiveRun(planId: string) {
    return this.store.activeRunsForPlan(planId).some(run => planRunActive(run));
  }
  private activityForRuns(runIds: readonly string[]) {
    return {
      stageAttempts:this.store.all('stage',{field:'runId',values:runIds}),
      publishAttempts:this.store.all('publish',{field:'runId',values:runIds}),
      albumBindings:this.store.all('album',{field:'createdByRunId',values:runIds}),
    };
  }
  private createRun(plan:PlanCenterPlan,source:PlanCenterRun['source'],requestId:string,summaryHash:string,occurrenceKey?:string,prepareContract?:boolean) {
    const denied=this.policyFailure(plan,source);
    if(denied)return this.recordPolicyRejection(plan,source,requestId,summaryHash,denied,occurrenceKey,prepareContract);
    if(source==='scheduled'&&isQishuiStudioWorkflow(plan.workflow?.graph)&&workflowPublicationPlatforms(plan.workflow?.graph).length)
      plan={...plan,authorization:{...plan.authorization,publish:true}};
    if(missingTheme(plan))throw Error('THEME_REQUIRED');
    const activeRuns=this.store.activeRunsForPlan(plan.id),activity=this.activityForRuns(activeRuns.map(run=>run.id));
    const activeRun=activeRuns.find(run=>planRunBlocksDeletion(run,activity));
    if(activeRun)throw Object.assign(Error('ACTIVE_RUN'),{activeRunId:activeRun.id});
    const workflowIssue=planWorkflowIssue(this.repo,plan)??(source!=='publication_task'&&
      workflowPublicationPlatforms(plan.workflow?.graph).length&&!plan.authorization.publish?'WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED':undefined);
    const local=isLocalPublicationWorkflow(plan.workflow?.graph);
    const routeIssue=workflowIssue??planRouteIssue(this.repo,plan);if(routeIssue)plan={...plan,needsConfiguration:[routeIssue,...plan.needsConfiguration]};
    let downloadFolders: PlanCenterRun['downloadFolders'];
    try {
      if(!local&&!workflowIssue&&!isQishuiStudioWorkflow(plan.workflow?.graph)){
        downloadFolders = this.options.prepareDownloads?.(plan);
        if(plan.workflow?.graph&&!downloadFolders?.length)throw Error('DOWNLOAD_ROOT_REQUIRED');
      }
    }
    catch (error) {
      if (source !== 'scheduled') throw error;
      const reason = error instanceof Error && /^DOWNLOAD_[A-Z_]+$/u.test(error.message) ? error.message : 'DOWNLOAD_FOLDER_UNAVAILABLE';
      plan = { ...plan, needsConfiguration: [reason, ...plan.needsConfiguration] };
    }
    const now=this.now(),run=this.store.put('run',{id:randomUUID(),planId:plan.id,planRevision:plan.revision,snapshot:freezeWorkflowPromptForRun(this.repo,plan),summaryHash,requestId,source,occurrenceKey,
      ...(prepareContract===undefined?{}:{prepareContract}),state:local&&routeIssue?'failed':'running',stopRequested:false,createdAt:now,updatedAt:now,
      ...(local&&routeIssue?{reason:routeIssue}:{}),...(downloadFolders?.length?{downloadFolders}:{})});
    if(local)return run;
    const draft=plan.creationDraft;
    for(let ordinal=1;ordinal<=plan.count;ordinal++)this.store.put('item',{id:`${run.id}:item:${ordinal}`,runId:run.id,planId:plan.id,ordinal,expectedExternalItemId:plan.material.expectedExternalItemIds?.[ordinal-1]??`pc-${digest([run.id,ordinal])}`,state:plan.material.source==='dot'?'waiting_external_dot':'waiting_materials',versions:[],createdAt:now,updatedAt:now,...(draft?{material:{source:'creation',title:draft.title,lyrics:draft.lyrics,musicPrompt:draft.style}}:{})});
    this.refresh(run.id);return this.store.get('run',run.id)!;
  }
  private recordPolicyRejection(plan:PlanCenterPlan,source:PlanCenterRun['source'],requestId:string,summaryHash:string,
    denied:MembershipPolicyFailure,occurrenceKey?:string,prepareContract?:boolean) {
    const now=this.now();
    return this.store.put('run',{id:randomUUID(),planId:plan.id,planRevision:plan.revision,snapshot:plan,summaryHash,
      requestId,source,occurrenceKey,...(prepareContract===undefined?{}:{prepareContract}),
      state:'failed',reason:denied.code,reasonDetail:denied.message,stopRequested:false,createdAt:now,updatedAt:now});
  }
  tick() {
    return this.repo.transaction(()=>{
      const now=this.now();
      for(const plan of this.store.all('plan').filter(p=>p.enabled)) {
        if(missingTheme(plan))continue;
        if(this.hasActiveRun(plan.id))continue;
        const cursor=this.store.get('cursor',plan.id)??{id:plan.id,lastAt:plan.createdAt??now};
        const times=dueTimes(plan,cursor.lastAt,now);if(!times.length)continue;
        const selected=plan.catchUp.mode==='bounded'?times.slice(-plan.catchUp.limit)[0]:times.at(-1)!;
        const key=`${plan.id}:${selected}`;
        if(!this.store.get('occurrence',key)) {
          const base={id:key,planId:plan.id,occurrenceKey:key,intendedAt:selected,localDate:DateTime.fromISO(selected).setZone('Asia/Shanghai').toISODate()!,createdAt:now};
          if(plan.catchUp.mode==='skip'&&Date.parse(now)-Date.parse(selected)>60_000)this.store.put('occurrence',{...base,status:'skipped',reason:'CATCH_UP_SKIP'});
          else {
            const current=withWorkflowMusicInputs(refreshPlanArtist(this.repo,plan));
            const run=this.createRun(current,'scheduled',key,this.previewPlan(current).summaryHash,key);
            this.store.put('occurrence',{...base,status:'claimed',runId:run.id});
          }
        }
        if(plan.material.source==='creation'||plan.workflow&&plan.schedule.kind==='once')this.store.put('plan',{...plan,enabled:false,revision:plan.revision+1,updatedAt:now});
        this.store.put('cursor',{id:plan.id,lastAt:plan.catchUp.mode==='bounded'?selected:now});
      }
      return this.list();
    });
  }
  stop(input:z.input<typeof PlanCenterStopSchema>) {
    const {runId}=PlanCenterStopSchema.parse(input);
    return this.repo.transaction(()=>{
      const run=this.store.get('run',runId);if(!run)throw Error('NOT_FOUND');
      if(terminalRuns.has(run.state))return run;
      const stoppedAt=this.now();
      this.store.put('run',{...run,stopRequested:true,state:'stopped',updatedAt:stoppedAt});
      for(const attempt of this.store.all('stage',{field:'runId',values:[runId]}).filter(a=>['dispatching','waiting','unknown'].includes(a.state)))
        this.store.put('stage',{...attempt,stepLogs:withStepLog(attempt.stepLogs,{at:stoppedAt,action:'计划停止',target:attempt.stage,outcome:'stopped',reason:'用户请求停止计划'})});
      this.refresh(runId);return this.store.get('run',runId)!;
    });
  }
  /** A local prepared job with zero operations proves no provider call was dispatched. */
  resumeUnsentProviderGeneration(attemptId:string){
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',safeId.parse(attemptId));
      if(!attempt||attempt.stage!=='text_generate'||attempt.state!=='unknown')throw Error('PROVIDER_RESUME_SCOPE');
      const run=this.store.get('run',attempt.runId),binding=this.repo.maybe('settings','provider-plan:binding:'+attempt.itemId)?.value;
      if(!run||run.stopRequested||terminalRuns.has(run.state)||run.snapshot.material.source!=='provider')throw Error('PROVIDER_RESUME_SCOPE');
      const denied=this.policyFailure(run.snapshot,run.source);if(denied)throw new MembershipPolicyError(denied);
      if(!binding){
        if(this.repo.settingsByPrefix('provider-text:job:',{path:'$.value.ownerKey',values:[attempt.id]}).length||this.repo.settingsByPrefix('provider-text:operation:',{path:'$.value.ownerKey',values:[attempt.id]}).length)throw Error('PROVIDER_DISPATCH_RECONCILE_REQUIRED');
        const resumed=this.store.put('stage',{...attempt,state:'dispatching',reason:undefined,updatedAt:this.now()});this.refresh(run.id);return resumed;
      }
      if(binding.ownerKey!==attempt.id||binding.runId!==run.id||binding.itemId!==attempt.itemId)throw Error('PROVIDER_RESUME_SCOPE');
      const job=ProviderTextJobSchema.parse(this.repo.maybe('settings','provider-text:job:'+binding.jobId)?.value);
      if(job.ownerKey!==attempt.id||job.runId!==run.id||job.itemId!==attempt.itemId||job.artistId!==run.snapshot.artistId||job.profileId!==run.snapshot.text.profileId||job.profileRevision!==run.snapshot.text.profileRevision||job.state!=='ready'||job.phase!=='generate'||job.operations.length||job.operationId||job.draftId||job.stopRequested||job.spentMicros||job.reservedMicros)throw Error('PROVIDER_DISPATCH_RECONCILE_REQUIRED');
      if(this.repo.settingsByPrefix('provider-text:operation:',{path:'$.value.jobId',values:[job.id]}).length)throw Error('PROVIDER_DISPATCH_RECONCILE_REQUIRED');
      const resumed=this.store.put('stage',{...attempt,state:'dispatching',reason:undefined,updatedAt:this.now()});
      this.refresh(run.id);return resumed;
    });
  }
  private stages(plan:PlanCenterPlan):PlanCenterStage[] {
    if(isQishuiStudioWorkflow(plan.workflow?.graph))
      return qishuiStudioUsesLyrics(plan.workflow?.graph)?['lyric_write','music_submit']:['music_submit'];
    if(plan.workflow)return ['lyric_write','music_submit','music_assets',...(plan.outputs.cover?['cover' as const]:[]),'materials'];
    if(plan.material.source==='creation')return [...(plan.outputs.music?['music_submit' as const,'music_assets' as const]:[]),...(plan.outputs.cover?['cover' as const]:[]),'materials'];
    if(plan.material.source==='pule_prompt')return ['music_submit','music_assets','cover','materials'];
    if(plan.songType==='instrumental')return ['music_submit','music_assets',...(plan.outputs.cover?['cover' as const]:[]),'materials'];
    return [...(plan.material.source==='provider'?['text_generate' as const]:['dot' as const]),'text_score',...(plan.outputs.music?['music_submit' as const,'music_assets' as const]:[]),...(plan.outputs.cover?['cover' as const]:[]),'materials'];
  }
  private stageGate(run:PlanCenterRun,item:PlanCenterItem,stage:PlanCenterStage):{state:string;reason?:string} {
    const denied=this.policyFailure(run.snapshot,run.source);if(denied)return{state:'blocked',reason:denied.message};
    const profileIssue=frozenRouteIssue(this.repo,run.snapshot);if(profileIssue)return{state:'blocked',reason:profileIssue};
    const configurationIssue=run.snapshot.needsConfiguration[0];
    const qishuiStudio=isQishuiStudioWorkflow(run.snapshot.workflow?.graph);
    if(configurationIssue)return {state:'blocked',reason:qishuiStudio||run.snapshot.routing||configurationIssue.startsWith('DOWNLOAD_')?configurationIssue:'LEGACY_CONFIGURATION_REQUIRED'};
    if(qishuiStudio){
      if(item.state==='stopped')return {state:'stopped',reason:'STOP_REQUESTED'};
      const plan=run.snapshot, issue=planWorkflowIssue(this.repo,plan,'run');
      if(issue)return {state:'blocked',reason:issue};
      if(!plan.authorization.music||!plan.music.consent)return {state:'blocked',reason:'MUSIC_GRANT_REQUIRED'};
      if(stage==='lyric_write'&&(!plan.authorization.text||!plan.text.consent))return {state:'blocked',reason:'TEXT_AUTHORIZATION_REQUIRED'};
      if(item.ordinal>1&&this.store.all('item',{field:'runId',values:[run.id]}).some(previous=>
        previous.ordinal<item.ordinal&&previous.state!=='completed'))
        return {state:'waiting_workflow',reason:'PREVIOUS_WORKFLOW_PENDING'};
      return {state:'ready'};
    }
    if(stage==='dot'&&run.snapshot.material.source==='manual')return {state:'waiting_materials',reason:'MANUAL_MATERIAL_REQUIRED'};
    const cap=stage==='lyric_write'&&(run.snapshot.workflow?.doubaoLyrics||run.snapshot.workflow?.tianyinLyrics) ? undefined : names[stage];
    if(cap&&!this.capabilities()[cap].available)return {state:stage==='dot'?'waiting_external_dot':'blocked',reason:this.capabilities()[cap].reason};
    if(stage==='dot'&&(!run.snapshot.material.channel||!run.snapshot.material.identity))return {state:'waiting_external_dot',reason:'DOT_IDENTITY_REQUIRED'};
    if(['text_generate','text_score'].includes(stage)&&(!run.snapshot.authorization.text||!run.snapshot.text.consent||!run.snapshot.text.profileId||!run.snapshot.text.profileRevision||!run.snapshot.text.modelId||!run.snapshot.text.budgetMicros))return {state:'blocked',reason:'TEXT_GRANT_REQUIRED'};
    if(stage==='lyric_write'){
      const plan=run.snapshot, issue=planWorkflowIssue(this.repo,plan,'run');
      if(issue)return {state:'blocked',reason:issue};
      const canContinueAfterMissingWav=workflowBrowserMusic(plan.workflow)?.provider==='suno_cn';
      if(plan.workflow?.graph&&item.ordinal>1&&this.store.all('item',{field:'runId',values:[run.id]}).some(previous=>
        previous.ordinal<item.ordinal&&!['completed','waiting_publication'].includes(previous.state)&&
        !(canContinueAfterMissingWav&&previous.state==='failed'&&previous.reason===sunoWavIdentityMissing)))
        return {state:'waiting_workflow',reason:'PREVIOUS_WORKFLOW_PENDING'};
      if(!plan.authorization.text||!plan.text.consent)return {state:'blocked',reason:'TEXT_AUTHORIZATION_REQUIRED'};
      if(!(plan.routeSnapshot?.music.channel==='pule'||plan.routeSnapshot?.music.capability==='music_browser')||!plan.authorization.music||!plan.music.consent||plan.music.creditPolicy?.mode!=='uncapped_existing_credits')
        return {state:'blocked',reason:'MUSIC_GRANT_REQUIRED'};
    }
    if(stage==='music_submit'&&(run.snapshot.songType==='instrumental'||run.snapshot.material.source==='creation'||run.snapshot.workflow)&&run.snapshot.music.creditPolicy?.mode!=='uncapped_existing_credits')return {state:'blocked',reason:'MUSIC_GRANT_REQUIRED'};
    if((stage==='music_submit'||stage==='music_assets')&&workflowBrowserMusic(run.snapshot.workflow)){
      const issue=planWorkflowMusicIssue(this.repo,run.snapshot);
      return issue||!run.snapshot.authorization.music||!run.snapshot.music.consent
        ?{state:'blocked',reason:issue??'MUSIC_GRANT_REQUIRED'}:{state:'ready'};
    }
    if(stage==='music_submit'&&run.snapshot.songType!=='instrumental'&&run.snapshot.music.route==='manual')return item.workId?{state:'ready'}:{state:'waiting_materials',reason:'EXISTING_AUDIO_BINDING_REQUIRED'};
    if(stage==='music_submit'&&(!run.snapshot.authorization.music||!run.snapshot.music.consent||!run.snapshot.music.profileId||!run.snapshot.music.profileRevision||!run.snapshot.music.modelId||!run.snapshot.music.budgetCredits||!run.snapshot.music.maxCostPerRequestCredits||(!run.snapshot.music.pricingEvidence&&!run.snapshot.music.creditPolicy)))return {state:'blocked',reason:'MUSIC_GRANT_REQUIRED'};
    if(stage==='music_submit'&&!['yourmusic','pule'].includes(run.snapshot.music.route))return {state:'blocked',reason:'MUSIC_ROUTE_UNAVAILABLE'};
    if(stage==='materials'&&!item.materials&&run.snapshot.authorization.publish&&run.snapshot.publishTargets.some(t=>t.enabled))return {state:'waiting_materials',reason:'MATERIALS_INCOMPLETE'};
    return {state:'ready'};
  }
  next(input:{runId?:string;itemId?:string}={}) {
    const parsed=z.strictObject({runId:safeId.optional(),itemId:safeId.optional()}).parse(input);
    const selectedItem=parsed.itemId?this.store.get('item',parsed.itemId):undefined;
    if(parsed.itemId&&!selectedItem||selectedItem&&parsed.runId&&selectedItem.runId!==parsed.runId)return null;
    const runId=parsed.runId??selectedItem?.runId;
    const selectedRun=runId?this.store.get('run',runId):undefined;
    const runs=runId?(selectedRun?[selectedRun]:[]):this.store.all('run');
    for(const run of runs) {
      if(terminalRuns.has(run.state)||run.stopRequested)continue;
      if(this.policyFailure(run.snapshot,run.source))continue;
      const scope={field:'runId' as const,values:[run.id]};
      const items=selectedItem?[selectedItem]:this.store.all('item',scope);
      if(!items.length)continue;
      const stages=selectedItem?this.store.stagesForRunItem(run.id,selectedItem.id):this.store.all('stage',scope);
      const required=this.stages(run.snapshot);
      for(const item of items) {
        const attempts=stages.filter(a=>a.itemId===item.id);
        const next=this.itemNext(run,item,attempts,required);
        if(next)return next;
      }
    }
    return null;
  }
  claim(input:z.input<typeof PlanCenterClaimSchema>):PlanCenterStageAttempt|{state:string;reason?:string} {
    const p=PlanCenterClaimSchema.parse(input);
    return this.repo.transaction(()=>{
      const run=this.store.get('run',p.runId),item=this.store.get('item',p.itemId);if(!run||!item||item.runId!==run.id)throw Error('NOT_FOUND');
      if(run.stopRequested)throw Error('STOP_REQUESTED');if(terminalRuns.has(run.state))throw Error('RUN_TERMINAL');
      const denied=this.policyFailure(run.snapshot,run.source);if(denied)return{state:'blocked',reason:denied.message};
      const itemAttempts=this.store.stagesForRunItem(run.id,item.id);
      const attempts=itemAttempts.filter(a=>a.stage===p.stage),success=attempts.find(a=>a.state==='succeeded');
      const contentRetry=this.qishuiGenerationRetry(run,itemAttempts)??this.browserContentRetry(run,itemAttempts);
      const newContentAttempt=contentRetry?.stage===p.stage&&contentRetry.state==='ready';
      if(p.requestHash&&attempts.length&&!newContentAttempt&&p.requestHash!==attempts.at(-1)!.requestHash)
        throw Error('REQUEST_HASH_CONFLICT');
      if(success&&!newContentAttempt)return success;
      if(attempts.length) {
        const last=attempts.at(-1)!;
        if(newContentAttempt) {
          const gate=this.stageGate(run,item,p.stage);
          if(gate.state!=='ready')return gate;
          return this.newAttempt(run,item,p.stage,last.ordinal+1,p.requestHash);
        }
        if(last.state==='unknown')throw Error('RECONCILE_REQUIRED');return last;
      }
      const required=this.stages(run.snapshot),stageIndex=required.indexOf(p.stage);if(stageIndex<0)throw Error('STAGE_NOT_CONFIGURED');
      for(const prev of required.slice(0,stageIndex))if(!itemAttempts.some(a=>a.stage===prev&&a.state==='succeeded'))throw Error('STAGE_PREREQUISITE');
      const gate=this.stageGate(run,item,p.stage);if(gate.state!=='ready'){this.store.put('item',{...item,...gate,updatedAt:this.now()});this.refresh(run.id);return gate;}
      return this.newAttempt(run,item,p.stage,1,p.requestHash);
    });
  }
  private newAttempt(run:PlanCenterRun,item:PlanCenterItem,stage:PlanCenterStage,ordinal:number,requestHash?:string) {
    const now=this.now(),key=`${run.id}:${item.id}:${stage}:${ordinal}`;
    const attempt=this.store.put('stage',{id:key,runId:run.id,itemId:item.id,stage,ordinal,idempotencyKey:key,requestHash:requestHash??digest({snapshot:run.snapshot,itemId:item.id,stage,ordinal}),state:'dispatching',stepLogs:[{at:now,action:'阶段开始',target:stage,outcome:'started'}],createdAt:now,updatedAt:now});
    this.store.put('item',{...item,state:'running',reason:undefined,updatedAt:now});this.refresh(run.id);return attempt;
  }
  private browserContentRetry(run:PlanCenterRun,attempts:PlanCenterStageAttempt[]) {
    const rejection=workflowBrowserContentRejection(run.snapshot.workflow);
    if(!rejection)return;
    const submissions=attempts.filter(a=>a.stage==='music_submit');
    const rejected=submissions.filter(a=>a.state==='failed'&&a.reason===rejection);
    if(rejected.length!==1||rejected[0]!.externalTaskId||rejected[0]!.evidenceId)return;
    const lastSubmission=submissions.at(-1),lastLyrics=attempts.filter(a=>a.stage==='lyric_write').at(-1);
    if(lastSubmission!==rejected[0]||!lastLyrics)return;
    // The two stages number attempts independently. Use insertion order to identify the new lyric.
    if(attempts.indexOf(lastLyrics)>attempts.indexOf(lastSubmission)) {
      if(lastLyrics.state==='succeeded')return {stage:'music_submit' as const,state:'ready'};
      return {stage:'lyric_write' as const,state:lastLyrics.state,reason:lastLyrics.reason,attemptId:lastLyrics.id};
    }
    if(lastLyrics.state==='succeeded')return {stage:'lyric_write' as const,state:'ready'};
  }
  private qishuiGenerationRetry(run:PlanCenterRun,attempts:PlanCenterStageAttempt[]) {
    if(!isQishuiStudioWorkflow(run.snapshot.workflow?.graph))return;
    const submissions=attempts.filter(a=>a.stage==='music_submit');
    const lastSubmission=submissions.at(-1);
    const canRestart=(attempt:PlanCenterStageAttempt)=>attempt.reason===qishuiGenerationRetryableTimeout
      ? attempt.state==='unknown'
      : attempt.state==='failed'&&!!attempt.reason&&qishuiCanvasRetryReasons.has(attempt.reason);
    if(!lastSubmission||lastSubmission.result?.classicRenameOnly||!canRestart(lastSubmission)||submissions.filter(canRestart).length>3)return;
    if(!qishuiStudioUsesLyrics(run.snapshot.workflow?.graph))
      return lastSubmission.reason!==qishuiGenerationRetryableRejection
        ?{stage:'music_submit' as const,state:'ready'}:undefined;
    const lastLyrics=attempts.filter(a=>a.stage==='lyric_write').at(-1);
    if(!lastLyrics)return;
    if(attempts.indexOf(lastLyrics)>attempts.indexOf(lastSubmission)) {
      if(lastLyrics.state==='succeeded')return {stage:'music_submit' as const,state:'ready'};
      return {stage:'lyric_write' as const,state:lastLyrics.state,reason:lastLyrics.reason,attemptId:lastLyrics.id};
    }
    if(lastLyrics.state==='succeeded')return {stage:'lyric_write' as const,state:'ready'};
  }
  private itemNext(run:PlanCenterRun,item:PlanCenterItem,attempts:PlanCenterStageAttempt[],required:PlanCenterStage[]) {
    const qishuiRetry=this.qishuiGenerationRetry(run,attempts);
    if(qishuiRetry) {
      const next={...qishuiRetry,runId:run.id,itemId:item.id};
      return qishuiRetry.state==='ready'?{...next,...this.stageGate(run,item,qishuiRetry.stage)}:next;
    }
    const retry=this.browserContentRetry(run,attempts);
    if(retry) {
      const next={...retry,runId:run.id,itemId:item.id};
      return retry.state==='ready'?{...next,...this.stageGate(run,item,retry.stage)}:next;
    }
    for(const stage of required) {
      if(attempts.some(a=>a.stage===stage&&a.state==='succeeded'))continue;
      const last=attempts.filter(a=>a.stage===stage).at(-1);
      return last?{runId:run.id,itemId:item.id,stage,state:last.state,reason:last.reason,attemptId:last.id}
        :{runId:run.id,itemId:item.id,stage,...this.stageGate(run,item,stage)};
    }
    return null;
  }
  record(input:z.input<typeof PlanCenterRecordSchema>) {
    const p=PlanCenterRecordSchema.parse(input);
    return this.repo.transaction(()=>this.recordInside(p));
  }
  appendStepLog(input:z.input<typeof PlanCenterStepLogAppendSchema>) {
    const {attemptId,...event}=PlanCenterStepLogAppendSchema.parse(input);
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',attemptId);if(!attempt)throw Error('NOT_FOUND');
      const now=this.now();
      const stepLogs=withStepLog(attempt.stepLogs,{...event,at:now});
      return this.store.put('stage',{...attempt,stepLogs});
    });
  }
  appendStepLogs(input:z.input<typeof PlanCenterStepLogsAppendSchema>) {
    const {attemptId,logs}=PlanCenterStepLogsAppendSchema.parse(input);
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',attemptId);if(!attempt)throw Error('NOT_FOUND');
      const seen=new Set((attempt.stepLogs??[]).map(log=>log.sourceId).filter((id):id is string=>!!id));
      const added:PlanCenterStepLog[]=[];
      for(const log of logs){
        if(log.sourceId&&seen.has(log.sourceId))continue;
        added.push(log);
        if(log.sourceId)seen.add(log.sourceId);
      }
      return !added.length?attempt:this.store.put('stage',{...attempt,stepLogs:boundedStepLogs([...(attempt.stepLogs??[]),...added])});
    });
  }
  private recordInside(p:z.output<typeof PlanCenterRecordSchema>) {
    const attempt=this.store.get('stage',p.attemptId);if(!attempt)throw Error('NOT_FOUND');
    if(['succeeded','failed','not_found'].includes(attempt.state)) {
      if(attempt.state===p.status&&digest(attempt.result??{})===digest(p.result??{})&&attempt.evidenceId===p.evidenceId)return attempt;
      throw Error('TERMINAL_ATTEMPT');
    }
    const item=this.store.get('item',attempt.itemId)!,run=this.store.get('run',attempt.runId)!;
    if(p.status==='succeeded') {
      if(!p.evidenceId)throw Error('EVIDENCE_REQUIRED');
      if(attempt.stage==='lyric_write'){
        if(run.stopRequested||attempt.externalTaskId!==p.evidenceId)throw Error('WORKFLOW_LYRICS_EVIDENCE_REQUIRED');
        const material=verifiedPlanLyrics(this.repo,attempt.id,p.evidenceId,run.snapshot);
        this.store.put('item',{...item,material,updatedAt:this.now()});
      }
      if(attempt.stage==='dot')this.validateDot(run,item,p.result);
      if(attempt.stage==='text_generate'){
        const proof=providerPlanProof(this.repo,run,item,safeId.parse(p.result?.providerJobId),false);
        if(p.evidenceId!==proof.generationOperation.id||p.result?.draftId!==proof.version.id||p.result?.pairHash!==proof.version.pairHash)throw Error('PROVIDER_GENERATION_EVIDENCE_MISMATCH');
        this.store.put('item',{...item,material:{...item.material,providerJobId:proof.job.id,source:'provider'},updatedAt:this.now()});
      }
      if(attempt.stage==='text_score') {
        const result=p.result??{};
        if(result.source!=='model'||typeof result.score!=='number'||!Number.isFinite(result.score)||result.score<run.snapshot.text.threshold||result.score>100)throw Error('MODEL_SCORE_REQUIRED');
        if(item.material?.candidateId&&result.candidateId!==item.material.candidateId)throw Error('SCORE_CANDIDATE_MISMATCH');
        if(run.snapshot.material.source==='provider')this.applyProviderEvaluatedMaterial(run,item,attempt,p);
        else if(result.evaluationRunId!==undefined||result.evaluatedDraftId!==undefined||result.evaluatedMaterial!==undefined)this.applyEvaluatedMaterial(run,item,attempt,p);
      }
      if(attempt.stage==='music_assets') {
        const versions=z.array(z.strictObject({version:z.enum(['A','B']),assetId:safeId,externalId:safeId.optional(),sha256:z.string().optional()})).min(1).max(2).parse(p.result?.versions);
        if(new Set(versions.map(v=>v.version)).size!==versions.length)throw Error('DUPLICATE_VERSION');
        this.store.put('item',{...item,versions,state:'ready',updatedAt:this.now()});
      }
      if(attempt.stage==='dot')this.store.put('item',{...item,material:p.result,state:'ready',updatedAt:this.now()});
    }
    const now=this.now();
    const changed=attempt.state!==p.status||attempt.reason!==p.reason;
    const action=p.status==='waiting'?'等待':p.status==='succeeded'?'阶段完成':p.status==='failed'?'阶段失败':'结果待核对';
    const lastStepAt=attempt.stepLogs?.at(-1)?.at??attempt.updatedAt;
    const durationMs=Math.max(0,Date.parse(now)-Date.parse(p.status==='waiting'?lastStepAt:attempt.createdAt));
    const stepLogs=changed?withStepLog(attempt.stepLogs,{at:now,action,target:attempt.stage,durationMs,
      outcome:p.status, ...(p.reason?{reason:p.reason.slice(0,1000)}:{})}):attempt.stepLogs;
    const result=attempt.result?.classicRenameOnly===true
      ?{...(p.result??attempt.result),classicRenameOnly:true}:p.result??attempt.result;
    const updated=this.store.put('stage',{...attempt,state:p.status==='waiting'?'waiting':p.status,...(p.externalTaskId?{externalTaskId:p.externalTaskId}:{}),...(p.evidenceId?{evidenceId:p.evidenceId}:{}),result,reason:p.reason,stepLogs,updatedAt:now});
    this.refresh(attempt.runId);return updated;
  }
  private validateDot(run:PlanCenterRun,item:PlanCenterItem,result?:Record<string,unknown>) {
    if(!result||result.artistId!==run.snapshot.artistId||result.channel!==run.snapshot.material.channel||result.identity!==run.snapshot.material.identity||result.externalItemId!==item.expectedExternalItemId)throw Error('DOT_IDENTITY_MISMATCH');
    if(typeof result.title!=='string'||!result.title.trim()||typeof result.lyrics!=='string'||!result.lyrics.trim())throw Error('DOT_MATERIAL_INCOMPLETE');
  }
  private applyProviderEvaluatedMaterial(run:PlanCenterRun,item:PlanCenterItem,attempt:PlanCenterStageAttempt,input:z.output<typeof PlanCenterRecordSchema>){
    const result=input.result??{},jobId=safeId.parse(result.providerJobId),proof=providerPlanProof(this.repo,run,item,jobId),v=proof.version;
    if(item.material?.providerJobId!==jobId||attempt.stage!=='text_score'||result.evaluatedDraftId!==v.id||result.proofHash!==proof.proofHash||input.evidenceId!==proof.scoreOperation?.id||digest(result.assessment)!==digest(v.score)||result.score!==v.score?.overall||v.score?.threshold!==run.snapshot.text.threshold||!v.score.passed||result.rewriteCount!==proof.job.versions.length-1)throw Error('PROVIDER_SCORE_EVIDENCE_MISMATCH');
    const final={title:v.draft.title,lyrics:v.pair.lyrics,musicPrompt:v.pair.musicPrompt,draftId:v.id,pairHash:v.pairHash,providerJobId:jobId,proofHash:proof.proofHash,assessment:v.score,evidenceId:proof.scoreOperation!.id};
    this.store.put('item',{...item,material:{...item.material,source:'provider',title:final.title,lyrics:final.lyrics,musicPrompt:final.musicPrompt,finalDraftId:v.id,coverRefreshRequired:proof.job.versions.length>1,finalRevision:final},updatedAt:this.now()});
  }
  private applyEvaluatedMaterial(run:PlanCenterRun,item:PlanCenterItem,attempt:PlanCenterStageAttempt,input:z.output<typeof PlanCenterRecordSchema>) {
    const result=input.result!,evaluationRunId=safeId.parse(result.evaluationRunId),draftId=safeId.parse(result.evaluatedDraftId);
    const evaluation=this.repo.maybe('settings',`production-flow:run:${evaluationRunId}`)?.value,draftRow=this.repo.maybe('drafts',draftId);
    if(!evaluation||evaluation.state!=='completed'||evaluation.artistId!==run.snapshot.artistId||evaluation.inboxCandidateId!==item.material?.candidateId||!evaluation.plan?.managedByPlanCenter||evaluation.plan.managedOwnerKey!==attempt.id||evaluation.candidate?.id!==draftId||!draftRow||draftRow.artistId!==run.snapshot.artistId||draftRow.source!=='inbox-evaluation'||draftRow.evaluationRunId!==evaluationRunId)throw Error('SCORE_ARTIFACT_SCOPE_MISMATCH');
    if(digest(result.assessment)!==digest(evaluation.score)||evaluation.score?.revisionId!==draftId||evaluation.score?.overall!==result.score||evaluation.score?.threshold!==run.snapshot.text.threshold||!evaluation.score?.passed)throw Error('SCORE_PROOF_MISMATCH');
    const raw=evaluation.score;
    TextEvaluationScoreSchema.parse({revisionId:raw.revisionId,dimensions:raw.dimensions,overall:raw.overall,findings:raw.findings,threshold:raw.threshold,passed:raw.passed,source:raw.source,calibration:raw.calibration});
    if(raw.operationId&&input.evidenceId!==raw.operationId)throw Error('SCORE_EVIDENCE_MISMATCH');
    const draft=parseDraft(draftRow.draft),pair=PairSchema.parse(draftRow.pair),verifiedHash=pairHash(pair);
    if(pair.revisionId!==draftId||verifiedHash!==evaluation.candidate.pairHash||digest(pair)!==digest(evaluation.candidate.pair)||digest(draft)!==digest(evaluation.candidate.draft))throw Error('SCORE_PAIR_MISMATCH');
    if(!Number.isInteger(evaluation.revisionCount)||evaluation.revisionCount<0||evaluation.revisionCount>run.snapshot.text.maxRewrites||result.rewriteCount!==evaluation.revisionCount)throw Error('SCORE_REVISION_LIMIT');
    const final={title:draft.title,lyrics:pair.lyrics,musicPrompt:pair.musicPrompt,draftId,pairHash:verifiedHash};
    if(result.evaluatedMaterial!==undefined) {
      const supplied=z.strictObject({title:z.string(),lyrics:z.string(),musicPrompt:z.string(),draftId:safeId,pairHash:z.string()}).parse(result.evaluatedMaterial);
      if(digest(supplied)!==digest(final))throw Error('SCORE_ARTIFACT_MISMATCH');
    }
    const originalDot=item.material?.originalDot??{...item.material};
    this.store.put('item',{...item,material:{...item.material,originalDot,title:final.title,lyrics:final.lyrics,musicPrompt:final.musicPrompt,finalDraftId:draftId,coverRefreshRequired:evaluation.revisionCount>0,finalRevision:{...final,evaluationRunId,assessment:result.assessment,evidenceId:input.evidenceId}},updatedAt:this.now()});
  }
  // Incoming dot evidence can be accepted without pretending a creation port exists.
  acceptDotCandidate(input:{itemId:string;evidenceId:string;candidate:Record<string,unknown>}) {
    const p=z.strictObject({itemId:safeId,evidenceId:safeId,candidate:z.record(z.string(),z.unknown())}).parse(input);
    return this.repo.transaction(()=>{
      const item=this.store.get('item',p.itemId);if(!item)throw Error('NOT_FOUND');const run=this.store.get('run',item.runId)!;
      this.validateDot(run,item,p.candidate);
      const success=this.store.all('stage').find(a=>a.itemId===item.id&&a.stage==='dot'&&a.state==='succeeded');if(success)return success;
      const existing=this.store.all('stage').filter(a=>a.itemId===item.id&&a.stage==='dot').at(-1);
      if(!existing&&run.stopRequested)throw Error('STOP_REQUESTED');
      const attempt=existing??this.newAttempt(run,item,'dot',1);
      return this.recordInside({attemptId:attempt.id,status:'succeeded',evidenceId:p.evidenceId,result:p.candidate});
    });
  }
  attachDot(input:{itemId:string;candidateId:string}) {
    const p=z.strictObject({itemId:safeId,candidateId:safeId}).parse(input);
    return this.repo.transaction(()=>{
      const item=this.store.get('item',p.itemId),candidate=this.repo.maybe('textCandidates',p.candidateId);if(!item||!candidate)throw Error('NOT_FOUND');
      const run=this.store.get('run',item.runId)!;
      if(!candidate.isCurrent||candidate.source?.verification!=='local_channel'||candidate.lineageState==='lineage_pending')throw Error('DOT_CANDIDATE_UNTRUSTED');
      const channel=this.repo.maybe('settings','inbox-channel')?.channel;
      if(!channel||channel.id!==run.snapshot.material.channel||candidate.source.channelId!==channel.id||channel.artistRefs?.[run.snapshot.material.identity]!==run.snapshot.artistId||candidate.artistId!==run.snapshot.artistId||candidate.externalItemId!==item.expectedExternalItemId)throw Error('DOT_IDENTITY_MISMATCH');
      // Older imported rows did not persist artistRef. Only an unambiguous channel mapping can establish it.
      const aliases=Object.entries(channel.artistRefs??{}).filter(([,artist])=>artist===candidate.artistId).map(([ref])=>ref);
      const importedRef=candidate.artistRef??candidate.source.artistRef;
      if(importedRef?importedRef!==run.snapshot.material.identity:aliases.length!==1)throw Error('DOT_IDENTITY_AMBIGUOUS');
      const draft=this.repo.maybe('drafts',candidate.draftId);if(!draft||draft.artistId!==run.snapshot.artistId)throw Error('DOT_CANDIDATE_UNTRUSTED');
      const d=draft.draft;if(!d||typeof d.title!=='string'||!Array.isArray(d.sections))throw Error('DOT_MATERIAL_INCOMPLETE');
      const lyrics=d.sections.flatMap((s:{lines?:string[]})=>s.lines??[]).join('\n');
      return this.acceptDotCandidate({itemId:item.id,evidenceId:`text-candidate:${candidate.id}`,candidate:{candidateId:candidate.id,draftId:candidate.draftId,artistId:candidate.artistId,channel:candidate.source.channelId,identity:run.snapshot.material.identity,externalItemId:candidate.externalItemId,title:d.title,lyrics,itemHash:candidate.itemHash??null}});
    });
  }
  reconcile(input:z.input<typeof PlanCenterReconcileSchema>) {
    const p=PlanCenterReconcileSchema.parse(input);
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',p.attemptId);if(!attempt)throw Error('NOT_FOUND');if(!['unknown','dispatching','waiting'].includes(attempt.state))throw Error('RECONCILE_NOT_REQUIRED');
      const observedAt=this.now();
      const outcome=p.status==='pending'?'waiting':p.status==='not_found'?'unknown':p.status;
      const observed=this.store.put('stage',{...attempt,observations:[...(attempt.observations??[]),{status:p.status,evidenceId:p.evidenceId,source:p.source,actor:p.actor,observedAt,...(p.reason?{reason:p.reason}:{})}],stepLogs:withStepLog(attempt.stepLogs,{at:observedAt,action:'结果核对',target:p.source,outcome,...(p.reason?{reason:p.reason.slice(0,1000)}:{})}),updatedAt:observedAt});
      if(p.status==='pending')return this.store.put('stage',{...observed,state:'waiting',evidenceId:p.evidenceId,externalTaskId:p.externalTaskId??attempt.externalTaskId,updatedAt:observedAt});
      if(p.status==='not_found') {this.refresh(observed.runId);return observed;}
      return this.recordInside({attemptId:p.attemptId,status:p.status,evidenceId:p.evidenceId,...(p.result?{result:p.result}:{}),...(p.externalTaskId?{externalTaskId:p.externalTaskId}:{}),...(p.reason?{reason:p.reason}:{})});
    });
  }
  recordManualObservation(input:unknown) {
    const p=PlanCenterManualObservationSchema.parse(input);
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',p.attemptId);
      if(!attempt)throw Error('NOT_FOUND');
      if(!['unknown','dispatching','waiting'].includes(attempt.state))throw Error('RECONCILE_NOT_REQUIRED');
      const observedAt=this.now();
      const observation={status:p.status,evidenceId:`manual:${randomUUID()}`,source:'user' as const,actor:'local-user',observedAt,reason:p.reason};
      const saved=this.store.put('stage',{...attempt,observations:[...(attempt.observations??[]),observation],stepLogs:withStepLog(attempt.stepLogs,{at:observedAt,action:'人工核对',target:p.status,outcome:p.status==='pending'?'waiting':p.status==='not_found'?'unknown':p.status,reason:p.reason.slice(0,1000)}),updatedAt:observedAt});
      this.repo.audit('planCenter.reconciliation.recorded',attempt.id,{runId:attempt.runId,status:p.status});
      return saved;
    });
  }
  resumeCoverInbox({attemptId,requestId}:{attemptId:string;requestId:string}) {
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',attemptId);
      if(!attempt||attempt.stage!=='cover'||!['failed','unknown'].includes(attempt.state)||attempt.result?.coverRequestId!==requestId)
        throw Error('COVER_SCOPE_MISMATCH');
      const run=this.store.get('run',attempt.runId);
      if(run?.stopRequested)throw Error('STOP_REQUESTED');
      if(!run||this.next({runId:run.id,itemId:attempt.itemId})?.attemptId!==attempt.id)throw Error('COVER_SCOPE_MISMATCH');
      const resumed=this.store.put('stage',{...attempt,state:'waiting',reason:'COVER_REQUIRED',result:undefined,updatedAt:this.now()});
      if(run.reason===attempt.reason)this.store.put('run',{...run,reason:undefined});
      this.refresh(run.id);
      return resumed;
    });
  }
  retry(input:z.input<typeof PlanCenterRetrySchema>, withSunoWavEvidence=false) {
    const p=PlanCenterRetrySchema.parse(input);
    return this.repo.transaction(()=>{
      const attempt=this.store.get('stage',p.attemptId);if(!attempt)throw Error('NOT_FOUND');
      if(attempt.state==='succeeded')return attempt;
      if(attempt.stage==='music_submit'&&(attempt.reason==='QISHUI_EXPORT_RENAME_UNVERIFIED'||attempt.result?.classicRenameOnly)){
        const run=this.store.get('run',attempt.runId),item=this.store.get('item',attempt.itemId);
        if(!run||!item||!canResumeClassicRename(this.store,run,item,attempt))throw Error('QISHUI_EXPORT_RENAME_UNVERIFIED');
        const gate=this.stageGate(run,item,attempt.stage);
        if(gate.state!=='ready')throw Error(gate.reason??'STAGE_BLOCKED');
        const now=this.now();
        const resumed=this.store.put('stage',{...attempt,state:'dispatching',reason:qishuiClassicRenameResume,
          result:{...attempt.result,classicRenameOnly:true},updatedAt:now});
        this.store.put('run',{...run,state:'running',reason:undefined,updatedAt:now});
        this.repo.audit('planCenter.classicRename.resumed',attempt.id,{runId:run.id,itemId:item.id});
        this.refresh(run.id);
        return resumed;
      }
      const resumeExport=attempt.stage==='music_submit'&&attempt.state==='unknown'&&attempt.reason===qishuiAiExportReview;
      if(resumeExport){
        const run=this.store.get('run',attempt.runId),accountId=run?.snapshot.workflow?.accountId;
        if(!run||run.stopRequested||run.state!=='blocked'||!isQishuiStudioWorkflow(run.snapshot.workflow?.graph)||
          !accountId||!attempt.externalTaskId||this.next({runId:run.id,itemId:attempt.itemId})?.attemptId!==attempt.id)
          throw Error(qishuiAiExportReview);
        const denied=this.policyFailure(run.snapshot,run.source);if(denied)throw new MembershipPolicyError(denied);
        requeueQishuiArchiveSourceFailure(this.repo,accountId,attempt.externalTaskId,attempt.result?.exportIssue,attempt.result?.exportProgress);
        const original=readQishuiStudioRun(this.repo,accountId,attempt.externalTaskId);
        if(!original?.exportCanResume||!original.conversationUrl)throw Error(qishuiAiExportReview);
        const resumed=this.store.put('stage',{...attempt,state:'waiting',reason:qishuiAiExportResume,updatedAt:this.now()});
        this.store.put('run',{...run,state:'running',reason:undefined,updatedAt:this.now()});
        this.refresh(run.id);
        return resumed;
      }
      if(attempt.state!=='failed')throw Error('RECONCILE_REQUIRED');
      const run=this.store.get('run',attempt.runId)!,item=this.store.get('item',attempt.itemId)!;
      if(run.stopRequested)throw Error('STOP_REQUESTED');
      const denied=this.policyFailure(run.snapshot,run.source);if(denied)throw new MembershipPolicyError(denied);
      if(attempt.stage==='cover'&&attempt.result?.coverRequestId)throw Error('COVER_IMAGE_RETRY_REQUIRED');
      if(run.snapshot.material.source==='provider'&&['text_generate','text_score'].includes(attempt.stage))throw Error('PROVIDER_TEXT_RETRY_REQUIRES_NEW_RUN');
      const attempts=this.store.stagesForRunItem(run.id,item.id).filter(a=>a.stage===attempt.stage),last=attempts.at(-1)!;
      if(last.id!==attempt.id) {
        if(['unknown','waiting'].includes(last.state))throw Error('RECONCILE_REQUIRED');
        if(last.state==='dispatching')throw Error('ATTEMPT_IN_PROGRESS');
        return last;
      }
      const gate=this.stageGate(run,item,attempt.stage);if(gate.state!=='ready')throw Error(gate.reason??'STAGE_BLOCKED');
      if(attempt.stage==='text_score'&&typeof attempt.result?.evaluationRunId==='string'){
        const child=this.repo.maybe('settings',`production-flow:run:${attempt.result.evaluationRunId}`)?.value;
        if(!child?.plan?.managedByPlanCenter||child.plan.managedOwnerKey!==attempt.id||child.state!=='ready'||child.paused)throw Error('MANAGED_SCORE_RESUME_REQUIRED');
        const resumed=this.store.put('stage',{...attempt,state:'dispatching',reason:undefined,updatedAt:this.now()});
        this.repo.audit('planCenter.managedScore.resumed',attempt.id,{runId:run.id,evaluationRunId:child.id});
        this.refresh(run.id);return resumed;
      }
      if(['music_submit','music_assets'].includes(attempt.stage)&&typeof attempt.result?.childRunId==='string'){
        const child=this.repo.maybe('settings',`production-flow:run:${attempt.result.childRunId}`)?.value;
        const binding=this.repo.maybe('settings','plan-center-music:'+item.id);
        if(!child?.managedMusic||binding?.childRunId!==child.id||child.managedStopped||child.state==='unknown'||child.paused)throw Error('MANAGED_MUSIC_RESUME_REQUIRED');
        const resumed=this.store.put('stage',{...attempt,state:'dispatching',reason:undefined,updatedAt:this.now()});this.refresh(run.id);return resumed;
      }
      const limit=attempt.stage==='text_score'?run.snapshot.text.maxScoreRetries+1:3;
      const retryOriginalRelease=attempt.stage==='music_submit'&&canRetryQishuiAiRelease(attempt.reason,attempt.result?.step)&&
        isQishuiStudioWorkflow(run.snapshot.workflow?.graph);
      if(attempt.ordinal>=limit&&!retryOriginalRelease&&!(withSunoWavEvidence&&attempt.stage==='music_assets'&&attempt.reason===sunoWavIdentityMissing))
        throw Error('RETRY_LIMIT');
      if(run.state==='failed'&&isQishuiStudioWorkflow(run.snapshot.workflow?.graph)){
        if(run.source==='publication_task')throw Error('PLAN_TASK_OWNED_RUN');
        if(item.state!=='failed')throw Error('RUN_TERMINAL');
        if(this.hasActiveRun(run.planId))throw Error('ACTIVE_RUN');
        this.store.put('run',{...run,state:'running',reason:undefined,updatedAt:this.now()});
      }
      if(retryOriginalRelease){
        const accountId=run.snapshot.workflow?.accountId;
        const original=accountId&&attempt.externalTaskId&&readQishuiStudioRun(this.repo,accountId,attempt.externalTaskId);
        if(!original||original.state!=='completed'||original.step!=='ai-conversation-ready'||
            !original.candidateId||!original.conversationUrl)throw Error('QISHUI_AI_ORIGINAL_RELEASE_MISSING');
        const resumed=this.store.put('stage',{...attempt,state:'waiting',reason:qishuiAiOriginalReleaseRetry,updatedAt:this.now()});
        this.refresh(run.id);
        return resumed;
      }
      const next=this.newAttempt(run,item,attempt.stage,attempt.ordinal+1);
      if(attempt.stage==='music_submit'&&planMusicUsesLyricInput(run,item))
        this.repo.save('settings',{id:planMusicLyricsFormatKey(next.id),value:structuredLyricsFormat});
      return next;
    });
  }
  bindWork(input:{itemId:string;workId:string;versions:PlanCenterItem['versions'];selectedVersion?:'A'|'B';collectOnly?:boolean}) {
    return this.repo.transaction(()=>{
      const item=this.store.get('item',input.itemId);if(!item)throw Error('NOT_FOUND');
      const run=this.store.get('run',item.runId)!;if(run.stopRequested&&!input.collectOnly)throw Error('STOP_REQUESTED');
      if(item.workId&&item.workId!==input.workId)throw Error('WORK_ALREADY_BOUND');
      const versions=z.array(z.strictObject({version:z.enum(['A','B']),assetId:safeId,externalId:safeId.optional(),sha256:z.string().regex(/^[a-f0-9]{64}$/).optional()})).max(2).parse(input.versions);
      if(new Set(versions.map(v=>v.version)).size!==versions.length)throw Error('DUPLICATE_VERSION');
      if(input.selectedVersion&&versions.length&&!versions.some(v=>v.version===input.selectedVersion))throw Error('AUDIO_VERSION_MISMATCH');
      if(run.snapshot.music.versionPolicy==='first'&&input.selectedVersion&&input.selectedVersion!=='A')throw Error('VERSION_POLICY_FIRST');
      return this.store.put('item',{...item,workId:input.workId,versions,selectedVersion:input.selectedVersion??item.selectedVersion,updatedAt:this.now()});
    });
  }
  setMaterials(input:z.input<typeof PlanCenterMaterialsSchema>) {
    const p=PlanCenterMaterialsSchema.parse(input);
    return this.repo.transaction(()=>{
      const item=this.store.get('item',p.itemId);if(!item)throw Error('NOT_FOUND');const run=this.store.get('run',item.runId)!;
      if(Boolean(p.lyrics)===(run.snapshot.songType==='instrumental'))throw Error('LYRICS_MISMATCH');
      if(item.versions.length) {
        const first=item.versions.find(v=>v.version==='A')??item.versions[0];
        const expected=run.snapshot.material.source==='pule_prompt'||run.snapshot.songType==='instrumental'?item.selectedVersion:first.version;
        if(run.snapshot.music.versionPolicy==='first'&&p.selectedVersion!==expected)throw Error('VERSION_POLICY_FIRST');
        const version=item.versions.find(v=>v.version===p.selectedVersion);if(!version||version.assetId!==p.audioAssetId)throw Error('AUDIO_VERSION_MISMATCH');
      }
      const {itemId,...materials}=p;
      if(item.materials&&canonical(item.materials)===canonical(materials))return item;
      const saved=this.store.put('item',{...item,materials,updatedAt:this.now()});this.refresh(item.runId);return saved;
    });
  }
  private target(runId:string,platform:string,accountId:string):{run:PlanCenterRun;target:PlanCenterPublishTarget} {
    const run=this.store.get('run',runId);if(!run)throw Error('NOT_FOUND');
    const target=run.snapshot.publishTargets.find(t=>t.enabled&&t.platform===platform&&t.accountId===accountId);if(!target)throw Error('TARGET_NOT_CONFIGURED');return {run,target};
  }
  claimAlbum(input:z.input<typeof targetInput>):PlanCenterAlbumBinding {
    const p=targetInput.parse(input);
    return this.repo.transaction(()=>{
      const {run,target}=this.target(p.runId,p.platform,p.accountId);if(run.stopRequested)throw Error('STOP_REQUESTED');
      const denied=this.policyFailure(run.snapshot,run.source);if(denied)throw new MembershipPolicyError(denied);
      const selectionHash=digest(target.album),id=digest({planId:run.planId,platform:p.platform,accountId:p.accountId,selectionHash}),old=this.store.get('album',id),caps=this.capabilities();
      if(old?.state==='unknown'||old?.state==='dispatching')throw Error('ALBUM_RECONCILE_REQUIRED');
      if(old?.state==='bound') {if(!caps.albumAppend.available)throw Error('ALBUM_APPEND_UNSUPPORTED');return old;}
      if(old?.state==='failed')throw Error('ALBUM_FAILED_REQUIRES_REVIEW');
      const now=this.now(),base={id,planId:run.planId,createdByRunId:run.id,platform:p.platform,accountId:p.accountId,selectionHash,selection:target.album,createdAt:now,updatedAt:now};
      if(target.album.mode==='existing') {
        if(!caps.albumCatalog.available||!this.options.ports?.albumCatalog)throw Error('ALBUM_CATALOG_UNAVAILABLE');
        const catalog=z.strictObject({evidenceId:safeId,albums:z.array(z.strictObject({id:safeId}))}).parse(this.options.ports.albumCatalog({platform:p.platform,accountId:p.accountId}));
        const albumId=target.album.albumId;
        if(!catalog.albums.some(a=>a.id===albumId))throw Error('ALBUM_NOT_IN_CATALOG');
        if(!caps.albumAppend.available)throw Error('ALBUM_APPEND_UNSUPPORTED');
        const confirmedAt=this.now();
        return this.store.put('album',{...base,state:'bound',albumId:target.album.albumId,evidenceId:catalog.evidenceId,
          stepLogs:[{at:now,action:'相册核对开始',target:p.platform.slice(0,200),outcome:'started'},
            {at:confirmedAt,action:'相册核对完成',target:target.album.albumId.slice(0,200),outcome:'succeeded',durationMs:Math.max(0,Date.parse(confirmedAt)-Date.parse(now))}]});
      }
      if(!caps.albumCreate.available)throw Error('ALBUM_CREATE_UNAVAILABLE');
      return this.store.put('album',{...base,state:'dispatching',stepLogs:[{at:now,action:'相册创建开始',target:p.platform.slice(0,200),outcome:'started'}]});
    });
  }
  recordAlbum(input:{bindingId:string;status:'bound'|'unknown'|'failed';albumId?:string;evidenceId?:string;reason?:string}) {
    const p=z.strictObject({bindingId:safeId,status:z.enum(['bound','unknown','failed']),albumId:safeId.optional(),evidenceId:safeId.optional(),reason:z.string().optional()}).parse(input);
    return this.repo.transaction(()=>{
      const old=this.store.get('album',p.bindingId);if(!old)throw Error('NOT_FOUND');
      if(p.status==='bound'&&(!p.albumId||!p.evidenceId))throw Error('ALBUM_EVIDENCE_REQUIRED');
      if(old.state==='bound') {if(p.status==='bound'&&old.albumId===p.albumId&&old.evidenceId===p.evidenceId)return old;throw Error('TERMINAL_ALBUM_BINDING');}
      const now=this.now();
      const stepLogs=old.state===p.status&&old.reason===p.reason?old.stepLogs:withStepLog(old.stepLogs,{at:now,
        action:p.status==='bound'?'相册绑定完成':p.status==='failed'?'相册绑定失败':'相册结果待核对',
        target:old.platform.slice(0,200),outcome:p.status==='bound'?'succeeded':p.status==='failed'?'failed':'unknown',
        durationMs:Math.max(0,Date.parse(now)-Date.parse(old.createdAt)),...(p.reason?{reason:p.reason.slice(0,1000)}:{})});
      const saved=this.store.put('album',{...old,state:p.status,albumId:p.albumId??old.albumId,evidenceId:p.evidenceId??old.evidenceId,reason:p.reason,stepLogs,updatedAt:now});
      if(old.createdByRunId)this.refresh(old.createdByRunId);return saved;
    });
  }
  claimPublish(input:z.input<typeof publishInput>):PlanCenterPublishAttempt {
    const p=publishInput.parse(input);
    return this.repo.transaction(()=>{
      const {run}=this.target(p.runId,p.platform,p.accountId),item=this.store.get('item',p.itemId);if(!item||item.runId!==run.id)throw Error('NOT_FOUND');if(run.stopRequested)throw Error('STOP_REQUESTED');
      const denied=this.policyFailure(run.snapshot,run.source);if(denied)throw new MembershipPolicyError(denied);
      if(!item.materials)throw Error('MATERIALS_INCOMPLETE');
      const previous=this.store.all('publish').filter(a=>a.itemId===item.id&&a.platform===p.platform&&a.accountId===p.accountId).at(-1);
      if(previous) {if(previous.state==='unknown')throw Error('PUBLISH_RECONCILE_REQUIRED');return previous;}
      if(!this.capabilities().publication.available)throw Error('PUBLICATION_PORT_UNAVAILABLE');
      if(!run.snapshot.authorization.publish)throw Error('PUBLICATION_GRANT_REQUIRED');
      const binding=this.claimAlbum({runId:p.runId,platform:p.platform,accountId:p.accountId});if(binding.state!=='bound'||!binding.albumId||!binding.evidenceId)throw Error('ALBUM_NOT_BOUND');
      const key=`${item.id}:${p.platform}:${p.accountId}:1`,now=this.now();
      return this.store.put('publish',{id:key,runId:run.id,itemId:item.id,platform:p.platform,accountId:p.accountId,bindingId:binding.id,ordinal:1,idempotencyKey:key,requestHash:digest({materials:item.materials,albumId:binding.albumId,target:p}),state:'dispatching',stepLogs:[{at:now,action:'发布开始',target:p.platform.slice(0,200),outcome:'started'}],createdAt:now,updatedAt:now});
    });
  }
  recordPublish(input:{attemptId:string;status:PlanCenterPublishAttempt['state'];externalId?:string;evidenceId?:string;reason?:string}) {
    const p=z.strictObject({attemptId:safeId,status:z.enum(['submitted','reviewing','published','rejected','unknown','failed']),externalId:safeId.optional(),evidenceId:safeId.optional(),reason:z.string().optional()}).parse(input);
    return this.repo.transaction(()=>{
      const old=this.store.get('publish',p.attemptId);if(!old)throw Error('NOT_FOUND');
      if(['published','rejected','failed'].includes(old.state)) {if(p.status===old.state&&p.evidenceId===old.evidenceId)return old;throw Error('TERMINAL_PUBLISH_ATTEMPT');}
      if(p.status!=='unknown'&&!p.evidenceId)throw Error('PUBLISH_EVIDENCE_REQUIRED');
      if(['submitted','reviewing','published'].includes(p.status)&&!p.externalId&&!old.externalId)throw Error('PUBLISH_EXTERNAL_ID_REQUIRED');
      const now=this.now();
      const stepLogs=old.state===p.status&&old.reason===p.reason?old.stepLogs:withStepLog(old.stepLogs,{at:now,
        action:p.status==='published'?'发布完成':p.status==='failed'||p.status==='rejected'?'发布失败':p.status==='unknown'?'发布结果待核对':'发布状态更新',
        target:old.platform.slice(0,200),outcome:p.status==='published'||p.status==='submitted'||p.status==='reviewing'?'succeeded':p.status==='unknown'?'unknown':'failed',
        durationMs:Math.max(0,Date.parse(now)-Date.parse(old.createdAt)),...(p.reason?{reason:p.reason.slice(0,1000)}:{})});
      const saved=this.store.put('publish',{...old,state:p.status,externalId:p.externalId??old.externalId,evidenceId:p.evidenceId??old.evidenceId,reason:p.reason,stepLogs,updatedAt:now});this.refresh(old.runId);return saved;
    });
  }
  refreshPublication(runId:string){this.refresh(runId);}
  private refresh(runId:string) {
    const run=this.store.get('run',runId)!;if(terminalRuns.has(run.state)&&!(run.state==='stopped'&&run.stopRequested))return;
    const scope={field:'runId' as const,values:[run.id]};
    const stages=this.store.all('stage',scope),publish=this.store.all('publish',scope),items=this.store.all('item',scope),now=this.now();
    if(run.stopRequested) {
      for(const attempt of stages.filter(a=>planStageCancelsOnStop(run,a))){
        const reason=attempt.stage==='music_assets'?'WORKFLOW_DOWNLOAD_STOPPED':'WORKFLOW_STAGE_STOPPED';
        this.store.put('stage',{...attempt,state:'failed',reason,stepLogs:withStepLog(attempt.stepLogs,{at:now,
          action:'阶段停止',target:attempt.stage,outcome:'stopped',reason}),updatedAt:now});
      }
      if(run.snapshot.workflow?.graph){
        for(const item of items.filter(item=>item.state!=='completed'&&item.state!=='stopped'))
          this.store.put('item',{...item,state:'stopped',reason:undefined,updatedAt:now});
      }
      // A stopped run can still receive evidence for a request it already sent.
      if(run.state!=='stopped')this.store.put('run',{...run,state:'stopped',updatedAt:now});
      return;
    }
    if(this.policyFailure(run.snapshot,run.source)){
      this.syncRunPolicy(run);
      return;
    }
    if(isLocalPublicationWorkflow(run.snapshot.workflow?.graph))return;
    const qishuiStudio=isQishuiStudioWorkflow(run.snapshot.workflow?.graph);
    const workflowPlatform=workflowPublicationPlatforms(run.snapshot.workflow?.graph);
    // A QiShui publish node is executed inside the QiShui generation action: it
    // creates the candidate, opens the release flow, and completes after release
    // authorization. It does not produce local work/material rows for the
    // generic publication-preparation pipeline.
    const qishuiReleaseHandledByGeneration=qishuiStudio&&workflowPlatform.includes('qishui');
    const workflowPublishes=run.snapshot.authorization.publish&&workflowPlatform.length>0&&!qishuiReleaseHandledByGeneration;
    const workflowPublication=workflowPublishes?readWorkflowPublication(this.repo,run.id):undefined;
    if(qishuiStudio)items.sort((left,right)=>left.ordinal-right.ordinal);
    const required=this.stages(run.snapshot);
    let complete=0,blocked=false,waiting=false,blockedReason:string|undefined;
    let missingSunoWav=false,hasOtherWork=false;
    let qishuiFailure:PlanCenterStageAttempt|undefined;
    // This approval belongs only to the original candidate pair. Do not
    // unstop the remaining songs when the failed child temporarily runs again.
    const renameOnly=qishuiStudio&&stages.find(a=>a.stage==='music_submit'&&a.result?.classicRenameOnly===true);
    for(const item of items) {
      if(renameOnly&&item.id!==renameOnly.itemId)continue;
      if(qishuiFailure){
        if(item.state!=='completed'&&item.state!=='stopped')
          this.store.put('item',{...item,state:'stopped',reason:undefined,updatedAt:now});
        continue;
      }
      const itemAttempts=stages.filter(a=>a.itemId===item.id);
      const next=this.itemNext(run,item,itemAttempts,required);
      if(!next) {
        if(qishuiReleaseHandledByGeneration || qishuiStudio && workflowPlatform.includes("netease") && item.ordinal < run.snapshot.count){
          complete++;
          this.store.put('item',{...item,state:'completed',reason:undefined,updatedAt:now});
          continue;
        }
        if(workflowPublishes&&workflowPublication?.state!=='completed'){
          waiting=true;
          blocked ||= workflowPublication?.state==='action_required'||workflowPublication?.state==='failed';
          this.store.put('item',{...item,state:'waiting_publication',reason:workflowPublication?.detail??'WORKFLOW_PUBLICATION_PENDING',updatedAt:now});
          continue;
        }
        if(run.snapshot.fanqie&&run.snapshot.authorization.publish){
          const job=this.repo.maybe('settings','plan-fanqie:'+item.id)?.value;
          if(!job||!['uploaded','existing'].includes(job.state)){
            waiting=true;blocked ||= ['unknown','blocked'].includes(job?.state);
            this.store.put('item',{...item,state:'waiting_publication',reason:job?.reason??'FANQIE_UPLOAD_PENDING',updatedAt:now});continue;
          }
        }
        const targets=run.snapshot.authorization.publish?run.snapshot.publishTargets.filter(t=>t.enabled):[],done=targets.every(t=>publish.some(a=>a.itemId===item.id&&a.platform===t.platform&&a.accountId===t.accountId&&['published','rejected','failed'].includes(a.state)));
        if(done){complete++;this.store.put('item',{...item,state:'completed',reason:undefined,updatedAt:now});}
        else {waiting=true;this.store.put('item',{...item,state:'waiting_publication',reason:this.capabilities().publication.available?'PUBLICATION_PENDING':'PUBLICATION_PORT_UNAVAILABLE',updatedAt:now});}
        continue;
      }
      const attempt=next.attemptId?this.store.get('stage',next.attemptId):undefined;
      const gate=attempt?{state:attempt.state==='dispatching'?'running':attempt.state,reason:attempt.reason}
        :{state:next.state,reason:next.reason};
      // Preserve the failed song's receipt. Restart reconciliation still gets a chance to recover a saved result.
      if(qishuiStudio&&attempt&&(['failed','not_found'].includes(attempt.state)||
        attempt.state==='unknown'&&attempt.reason!=='RESTART_RECONCILE_REQUIRED'&&attempt.reason!==qishuiAiExportReview))qishuiFailure=attempt;
      else if(next.stage==='music_assets'&&gate.state==='failed'&&gate.reason===sunoWavIdentityMissing) missingSunoWav=true;
      else if(['blocked','failed','not_found','unknown'].includes(gate.state)) {blocked=true;blockedReason??=gate.reason;}
      else if(['ready','running','waiting'].includes(gate.state)) hasOtherWork=true;
      waiting ||= gate.state.startsWith('waiting');
      this.store.put('item',{...item,...gate,updatedAt:now});
    }
    const latestFailure=stages.filter(attempt=>['failed','unknown'].includes(attempt.state)&&attempt.reason)
      .sort((left,right)=>Date.parse(left.updatedAt)-Date.parse(right.updatedAt)).at(-1);
    const hasNewFailure=!!latestFailure&&(!run.lastFailureAt||Date.parse(latestFailure.updatedAt)>=Date.parse(run.lastFailureAt));
    if(missingSunoWav&&!hasOtherWork){blocked=true;blockedReason??=sunoWavIdentityMissing;}
    this.store.put('run',{...run,state:qishuiFailure?'failed':complete===items.length?'completed':renameOnly&&complete===1?'stopped':workflowPublication?.state==='failed'?'failed':blocked?'blocked':waiting?'waiting':'running',
      ...(qishuiFailure||blockedReason||run.reason===sunoWavIdentityMissing?{reason:qishuiFailure?.reason??blockedReason}:{}),
      ...(hasNewFailure?{lastFailureReason:latestFailure!.reason,lastFailureAt:latestFailure!.updatedAt}:{}),updatedAt:now});
  }
  private recover() {
    this.repo.transaction(()=>{
      const ids=new Set(this.store.activeRunsInInsertionOrder().filter(run=>run.state==='stopping'&&run.stopRequested||
        run.state==='blocked'&&!run.stopRequested&&isQishuiStudioWorkflow(run.snapshot.workflow?.graph)).map(run=>run.id));
      const stages=this.store.all('stage',{field:'state',values:['dispatching','unknown']})
        .filter(a=>a.state==='dispatching'?a.stage!=='lyric_write':a.stage==='music_submit');
      const owners=new Map(this.store.getMany('run',stages.map(a=>a.runId)).map(run=>[run.id,run]));
      for(const a of stages){
        const owner=owners.get(a.runId);
        const graph=owner?.snapshot.workflow?.graph?owner:undefined;
        if(a.state==='unknown'&&a.stage==='music_submit'&&owner&&!owner.stopRequested&&!terminalRuns.has(owner.state)&&
            workflowBrowserMusic(owner.snapshot.workflow)?.provider==='suno_cn'){
          const receipt=readSunoBrowserReceipt(a.result);
          if(receipt){
            this.store.put('stage',{...a,state:'succeeded',reason:undefined,externalTaskId:receipt.trackingId,
              evidenceId:receipt.trackingId,updatedAt:this.now()});
            ids.add(a.runId);
          }
          continue;
        }
        if(a.state!=='dispatching')continue;
        // Local materials can resume a verified file copy after a Core restart.
        if((graph&&(a.stage==='materials'||a.stage==='cover'))||
          (a.stage==='materials'&&owner&&!owner.stopRequested&&!terminalRuns.has(owner.state)))continue;
        const localDownload=a.stage==='music_assets'&&
          (!!graph||workflowBrowserMusic(owner?.snapshot.workflow)?.provider==='suno_cn');
        const receipt=a.stage==='music_submit'&&graph&&!graph.stopRequested&&!terminalRuns.has(graph.state)&&
          workflowBrowserMusic(graph.snapshot.workflow)?.provider==='suno_cn'?readSunoBrowserReceipt(a.result):undefined;
        if(receipt){
          this.store.put('stage',{...a,state:'succeeded',reason:undefined,externalTaskId:receipt.trackingId,
            evidenceId:receipt.trackingId,updatedAt:this.now()});
        }else{
          this.store.put('stage',localDownload
            ?{...a,state:'waiting',reason:'MUSIC_ASSETS_CHECKING',updatedAt:this.now()}
            :{...a,state:'unknown',reason:'RESTART_RECONCILE_REQUIRED',updatedAt:this.now()});
        }
        ids.add(a.runId);
      }
      for(const a of this.store.all('publish',{field:'state',values:['dispatching']})){
        this.store.put('publish',{...a,state:'unknown',reason:'RESTART_RECONCILE_REQUIRED',updatedAt:this.now()});ids.add(a.runId);
      }
      for(const a of this.store.all('album',{field:'state',values:['dispatching']})){
        this.store.put('album',{...a,state:'unknown',reason:'RESTART_RECONCILE_REQUIRED',updatedAt:this.now()});if(a.createdByRunId)ids.add(a.createdByRunId);
      }
      for(const id of ids)this.refresh(id);
    });
  }
  migrateLegacy():PlanCenterMigration {
    return this.repo.transaction(()=>{
      const old=this.store.all('migration').at(-1);if(old?.state==='applied')return old;
      const migration:PlanCenterMigration={id:randomUUID(),state:'applied',createdAt:this.now(),entries:[]};
      const sources:Array<{kind:'plans'|'dailyPlans'|'production-flow';row:Record<string,any>}>=[...this.repo.all('plans').map(row=>({kind:'plans' as const,row})),...this.repo.all('dailyPlans').map(row=>({kind:'dailyPlans' as const,row})),...this.repo.settingsByPrefix('production-flow:plan:').filter(row=>!row.value?.managedByPlanCenter).map(row=>({kind:'production-flow' as const,row}))];
      const pending=sources.filter(({kind,row})=>{
        const value=kind==='production-flow'?row.value:row;
        return !isLegacyOwned(this.repo,kind,String(value.id??row.id));
      });
      const newlyOwnedKeys=new Set<string>();
      const planIds=new Set(pending.filter(source=>source.kind==='plans').map(({row})=>String(row.id)));
      const dailyIds=new Set(pending.filter(source=>source.kind==='dailyPlans').map(({row})=>String(row.id)));
      const productionIds=new Set(pending.filter(source=>source.kind==='production-flow').map(({row})=>String(row.value.id??row.id)));
      const group=<T>(rows:T[],key:(row:T)=>string|undefined)=>{
        const result=new Map<string,T[]>();
        for(const row of rows){const id=key(row);if(id===undefined)continue;const values=result.get(id)??[];values.push(row);result.set(id,values);}
        return result;
      };
      const legacyRuns=planIds.size?this.repo.all('runs'):[];
      const runsByPlan=group(legacyRuns,row=>planIds.has(row.planId)?row.planId:undefined);
      const runOwners=new Map<string,Set<string>>();
      for(const [planId,runs] of runsByPlan)for(const run of runs){
        const owners=runOwners.get(run.id)??new Set<string>();owners.add(planId);runOwners.set(run.id,owners);
      }
      const stepsByPlan=new Map<string,Record<string,any>[]>();
      if(planIds.size)for(const step of this.repo.all('steps')){
        const owners=new Set<string>(runOwners.get(step.runId)??[]);
        if(planIds.has(step.planId))owners.add(step.planId);
        for(const planId of owners){const steps=stepsByPlan.get(planId)??[];steps.push(step);stepsByPlan.set(planId,steps);}
      }
      const occurrencesByPlan=dailyIds.size?group(this.repo.all('occurrences'),row=>dailyIds.has(row.planId)?row.planId:undefined):new Map<string,Record<string,any>[]>();
      const productionRunRows=productionIds.size?this.repo.settingsByPrefix('production-flow:run:',{path:'$.value.planId',values:[...productionIds]}):[];
      const productionOccurrenceRows=productionIds.size?this.repo.settingsByPrefix('production-flow:occurrence:',{path:'$.value.planId',values:[...productionIds]}):[];
      const productionRunsByPlan=group(productionRunRows,row=>row.value?.planId);
      const productionOccurrencesByPlan=group(productionOccurrenceRows,row=>row.value?.planId);
      // These four settings rows have no Repository.save side effects. Reuse the
      // same SQLite statement inside the migration transaction instead of
      // preparing an upsert for every one of thousands of legacy plans.
      const writeSetting=this.repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data');
      const saveSetting=(row:Record<string,any>)=>writeSetting.run(row.id,JSON.stringify(row));
      for(const {kind,row} of pending) {
        const value=kind==='production-flow'?row.value:row,legacyId=String(value.id??row.id),planId=`legacy:${kind}:${legacyId}`;
        const ownerKey=`plan-center:owner:${kind}:${legacyId}`;
        if(newlyOwnedKeys.has(ownerKey))continue;
        let localTime=/^([01]\d|2[0-3]):[0-5]\d$/.test(value.localTime??value.time??'')?(value.localTime??value.time):'09:00';
        const needsConfiguration=['LEGACY_CONFIGURATION_REVIEW_REQUIRED'];
        const zone=value.timezone;
        if(zone) {
          const reference=DateTime.fromISO(this.now()).setZone(zone),[hour,minute]=localTime.split(':').map(Number);
          if(reference.isValid) {
            const originalTime=reference.startOf('day').set({hour,minute}),beijing=originalTime.setZone('Asia/Shanghai');
            localTime=beijing.toFormat('HH:mm');
            const january=originalTime.set({month:1,day:1}),july=originalTime.set({month:7,day:1});
            if(january.offset!==july.offset||originalTime.toISODate()!==beijing.toISODate())needsConfiguration.push('LEGACY_TIMEZONE_REVIEW_REQUIRED');
          } else needsConfiguration.push('LEGACY_TIMEZONE_REVIEW_REQUIRED');
        } else needsConfiguration.push('LEGACY_TIMEZONE_REVIEW_REQUIRED');
        const plan=PlanCenterPlanSchema.parse({id:planId,title:value.title??value.name??'迁移计划',artistId:value.artistId??'unconfigured',enabled:!!value.enabled,schedule:{kind:'daily',localTime},count:Number.isInteger(value.count)&&value.count>0&&value.count<=20?value.count:1,theme:value.theme??'',material:{source:'dot',channel:'',identity:''},text:{threshold:value.threshold??75,maxRewrites:Math.min(2,value.maxRevisions??2),maxScoreRetries:Math.min(2,value.maxScoreRetries??2)},music:{route:'manual',versionPolicy:'first'},publishTargets:[],legacy:{kind,id:legacyId,originalEnabled:!!value.enabled},needsConfiguration,createdAt:this.now(),updatedAt:this.now()});
        if(this.store.get('plan',planId))throw Error('MIGRATION_CONFLICT');
        const owned=kind==='production-flow'?{...row,value:{...value,enabled:false,scheduleOwner:'plan-center'}}:{...row,enabled:false,scheduleOwner:'plan-center'};
        const owner={id:`${kind}:${legacyId}`,kind,legacyId,planId,migrationId:migration.id};
        const history=kind==='plans'?{runs:runsByPlan.get(legacyId)??[],steps:stepsByPlan.get(legacyId)??[]}:kind==='dailyPlans'?{occurrences:occurrencesByPlan.get(legacyId)??[]}:{records:[...(productionRunsByPlan.get(legacyId)??[]),...(productionOccurrencesByPlan.get(legacyId)??[])]};
        if(kind==='production-flow')saveSetting(owned);
        else this.repo.save(kind,owned);
        saveSetting({id:`plan-center:plan:${plan.id}`,value:plan});
        saveSetting({id:`plan-center:cursor:${plan.id}`,value:{id:plan.id,lastAt:this.now()}});
        saveSetting({id:`plan-center:owner:${owner.id}`,value:owner});
        newlyOwnedKeys.add(ownerKey);
        migration.entries.push({kind,sourceId:row.id,planId,original:row,ownedHash:digest(owned),planHash:digest(plan),ownerHash:digest(owner),history});
      }
      return this.store.put('migration',migration);
    });
  }
  rollbackMigration() {
    return this.repo.transaction(()=>{
      const migration=this.store.all('migration').at(-1);if(!migration||migration.state!=='applied')throw Error('MIGRATION_NOT_APPLIED');
      const executedPlanIds=new Set(this.store.all('run').map(run=>run.planId));
      for(const e of migration.entries) {
        if(executedPlanIds.has(e.planId))throw Error('MIGRATION_EXECUTED');
        const table=e.kind==='production-flow'?'settings':e.kind,value=e.kind==='production-flow'?e.original.value:e.original,legacyId=String(value.id??e.sourceId);
        if(digest(this.repo.maybe(table,e.sourceId))!==e.ownedHash||digest(this.store.get('plan',e.planId))!==e.planHash||digest(this.store.get('owner',`${e.kind}:${legacyId}`))!==e.ownerHash)throw Error('MIGRATION_CONFLICT');
      }
      for(const e of migration.entries) {
        const value=e.kind==='production-flow'?e.original.value:e.original,legacyId=String(value.id??e.sourceId);
        this.repo.save(e.kind==='production-flow'?'settings':e.kind,e.original);this.store.remove('plan',e.planId);this.store.remove('cursor',e.planId);this.store.remove('owner',`${e.kind}:${legacyId}`);
      }
      return this.store.put('migration',{...migration,state:'rolled_back'});
    });
  }
}
