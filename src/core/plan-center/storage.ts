import { createHash } from 'node:crypto';
import type { Repository } from '../database';
import type { PlatformTarget } from '../../shared/platform-config';
import { PlanCenterPlanSchema, PlanCenterRunRecordSchema, PlanCenterItemSchema, PlanCenterStageAttemptSchema, PlanCenterPublishAttemptSchema, PlanCenterOccurrenceSchema, PlanCenterAlbumBindingSchema, PlanCenterMigrationSchema } from '../../shared/plan-center';
import type { PlanCenterPlan, PlanCenterRun, PlanCenterItem, PlanCenterStageAttempt, PlanCenterPublishAttempt, PlanCenterOccurrence, PlanCenterAlbumBinding, PlanCenterMigration } from '../../shared/plan-center';
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value && typeof value === 'object') return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value) ?? 'null';
}
export const digest = (v:unknown) => createHash('sha256').update(canonical(v)).digest('hex');
export type Entities = {plan:PlanCenterPlan;run:PlanCenterRun;item:PlanCenterItem;stage:PlanCenterStageAttempt;publish:PlanCenterPublishAttempt;occurrence:PlanCenterOccurrence;album:PlanCenterAlbumBinding;migration:PlanCenterMigration;cursor:{id:string;lastAt:string};owner:{id:string;kind:string;legacyId:string;planId:string;migrationId:string}};
const schemas = {plan:PlanCenterPlanSchema,run:PlanCenterRunRecordSchema,item:PlanCenterItemSchema,stage:PlanCenterStageAttemptSchema,publish:PlanCenterPublishAttemptSchema,occurrence:PlanCenterOccurrenceSchema,album:PlanCenterAlbumBindingSchema,migration:PlanCenterMigrationSchema};
export class CenterStore {
  constructor(readonly repo:Repository){}
  key(kind:keyof Entities,id:string) {return `plan-center:${kind}:${id}`;}
  get<K extends keyof Entities>(kind:K,id:string):Entities[K]|undefined {
    const value=this.repo.maybe('settings',this.key(kind,id))?.value;
    return value===undefined ? undefined : this.validate(kind,value);
  }
  getMany<K extends keyof Entities>(kind:K,ids:readonly string[]):Entities[K][] {
    if(!ids.length)return [];
    return this.repo.settingsByIds([...new Set(ids)].map(id=>this.key(kind,id)))
      .map(row=>this.validate(kind,row.value)) as Entities[K][];
  }
  all<K extends keyof Entities>(kind:K, scope?: { field: 'planId' | 'runId' | 'createdByRunId' | 'reason' | 'state'; values: readonly string[] }):Entities[K][] {
    const prefix=`plan-center:${kind}:`;
    if(scope&&['item','stage','publish'].includes(kind)&&scope.field==='runId')
      return this.repo.planCenterRowsByRunIds(kind as 'item'|'stage'|'publish',scope.values).map(row=>this.validate(kind,row.value)) as Entities[K][];
    if(scope&&kind==='album'&&scope.field==='createdByRunId')
      return this.repo.planCenterRowsByRunIds('album',scope.values).map(row=>this.validate(kind,row.value)) as Entities[K][];
    if(kind==='run'&&scope?.field==='state'&&['running','waiting','blocked','stopping'].every(state=>scope.values.includes(state))&&scope.values.length===4)
      return this.repo.activePlanCenterRuns().map(r=>this.validate(kind,r.value)) as Entities[K][];
    const filter=scope && {path:'$.value.'+scope.field,values:scope.values};
    return this.repo.settingsByPrefix(prefix,filter).map(r=>this.validate(kind,r.value));
  }
  itemForWork(workId:string):PlanCenterItem|undefined {
    const row=this.repo.planCenterItemForWork(workId);
    return row ? this.validate('item',row.value) : undefined;
  }
  stagesForRunItem(runId:string,itemId:string):PlanCenterStageAttempt[] {
    return this.repo.planCenterStageRowsByRunItem(runId,itemId).map(row=>this.validate('stage',row.value));
  }
  activeRunsInInsertionOrder():PlanCenterRun[] {
    return this.repo.activePlanCenterRuns(true).map(row=>this.validate('run',row.value));
  }
  unknownMusicSubmissions():PlanCenterStageAttempt[] {
    return this.repo.planCenterUnknownMusicSubmissions().map(row=>this.validate('stage',row.value));
  }
  dashboardRuns(planIds:readonly string[]):PlanCenterRun[] {
    return this.repo.planCenterDashboardRuns(planIds).map(r=>this.validate('run',r.value));
  }
  dashboardPlanPage(query:string,page:number,limit:number,platform?:PlatformTarget) {
    const result=this.repo.planCenterDefinitionPage(query,page,limit,platform);
    return {plans:result.rows.map(row=>this.validate('plan',row.value)),page:result.page,total:result.total};
  }
  historyPage(planId:string,page:number,pageSize:number) {
    const {rows,...result}=this.repo.planCenterHistoryPage(planId,page,pageSize);
    return {...result,runs:rows.map(row=>this.validate('run',row.value))};
  }
  runExecutionNumber(runId:string,run:PlanCenterRun) {
    return this.repo.planCenterRunExecutionNumber(run.planId,this.key('run',runId),Date.parse(run.createdAt));
  }
  creationPlans():PlanCenterPlan[] {
    return this.repo.planCenterCreationPlans().map(row=>this.validate('plan',row.value));
  }
  latestCreationRuns(planIds:readonly string[]):PlanCenterRun[] {
    return this.repo.latestPlanCenterCreationRuns(planIds).map(row=>this.validate('run',row.value));
  }
  runByRequestId(requestId:string):PlanCenterRun|undefined {
    const row=this.repo.planCenterRunByRequestId(requestId);
    return row ? this.validate('run',row.value) : undefined;
  }
  activeRunsForPlan(planId:string):PlanCenterRun[] {
    return this.repo.activePlanCenterRunsByPlanId(planId).map(row=>this.validate('run',row.value));
  }
  put<K extends keyof Entities>(kind:K,value:Entities[K]):Entities[K] {
    const parsed=this.validate(kind,value);this.repo.save('settings',{id:this.key(kind,parsed.id),value:parsed});return parsed;
  }
  remove(kind:keyof Entities,id:string) {
    this.repo.db.prepare('DELETE FROM settings WHERE id=?').run(this.key(kind,id));
    if(kind==='item'||kind==='run')this.repo.invalidatePublicationHistory();
  }
  private validate<K extends keyof Entities>(kind:K,value:unknown):Entities[K] {
    if(kind in schemas)return (schemas[kind as keyof typeof schemas].parse(value)) as Entities[K];
    if(!value||typeof value!=='object'||!('id' in value))throw Error('CORRUPT_PLAN_CENTER_RECORD');
    return value as Entities[K];
  }
}
export function isLegacyOwned(repo:Repository,kind:string,id:string) {
  const normalized=kind==='production-flow:plan'||kind==='productionFlow'?'production-flow':kind;
  return !!repo.maybe('settings',`plan-center:owner:${normalized}:${id}`)?.value;
}
