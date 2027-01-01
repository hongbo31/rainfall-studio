import { isPlanCenterDefinition, planRunBlocksDeletion,
  planDashboardPageSize, planHistoryPageSize, type PlanCenterHistory, type PlanCenterHistoryPage, type PlanCenterItem, type PlanCenterPlan, type PlanCenterRun, type PlanCenterRunDetail,
  type PlanDashboardPage, type PlanDashboardRow, type PlanRunSummary } from '../shared/plan-center';
import { isLocalPublicationWorkflow } from '../shared/plan-workflow-graph';
import type { PlatformTarget } from '../shared/platform-config';
import { planMaterialPreview } from './plan-center-assets';
import { planCatalog } from './plan-center-catalog';
import { planDotStatus } from './plan-center-dot';
import { syncPlanMusic } from './plan-center-music';
import { planPublicationStatus } from './plan-center-publication';
import { CenterStore, digest } from './plan-center/storage';
import { planFanqieJobsForRun } from './plan-fanqie';
import { fanqieDirectoryCleanupStatus, fanqieDirectoryDiagnostics } from './plan-fanqie-directory';
import { refreshPlanArtist } from './plan-workflow';
import { listWorkflowPublications, readWorkflowPublication } from './plan-workflow-publication';
import { providerTextService } from './provider-plan-text';
import { preparePublicationFileVerification } from './publication-file-verification';
import { savedQishuiStudioConversationUrls } from './qishui-studio';
import { canResumeClassicRename } from './plan-qishui-studio';
import type { PlanArchiveCheckpoint } from './download-archive';
import type { Studio } from './studio';

function runSummary({ id, state, source, createdAt, stopRequested }: PlanCenterRun): PlanRunSummary {
  return { id, state, source, createdAt, stopRequested };
}

function historySummary(run: PlanCenterRun, completed: ReadonlyMap<string, number>): PlanCenterHistory['runs'][number] {
  return { ...runSummary(run), count: run.snapshot.count, completed: completed.get(run.id) ?? 0,
    local: isLocalPublicationWorkflow(run.snapshot.workflow?.graph) };
}

function newestFirst(runs: PlanCenterRun[]) {
  return runs.reverse().sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

function readPlanDashboardRows(store: CenterStore, plans: PlanCenterPlan[],
  recordPhase?: (label: string, startedAt: number) => void): PlanDashboardRow[] {
  let phaseStartedAt = performance.now();
  const runs = newestFirst(store.dashboardRuns(plans.map(plan => plan.id)));
  recordPhase?.('runs', phaseStartedAt);

  phaseStartedAt = performance.now();
  const blocked = runs.filter(run => run.state === 'blocked').map(run => run.id);
  const scope = { field: 'runId' as const, values: blocked };
  const activity = {
    stageAttempts: store.all('stage', scope),
    publishAttempts: store.all('publish', scope),
    albumBindings: store.all('album', { field: 'createdByRunId', values: blocked }),
  };
  recordPhase?.('blocked-activity', phaseStartedAt);

  phaseStartedAt = performance.now();
  const rows = new Map(plans.map(plan => [plan.id, {
    plan: refreshPlanArtist(store.repo, plan), deleteBlocked: false, stopsOnDelete: false,
  } as PlanDashboardRow]));
  for (const run of runs) {
    const row = rows.get(run.planId);
    if (!row) continue;
    row.latest ??= runSummary(run);
    const blocksDeletion = planRunBlocksDeletion(run, activity);
    if (blocksDeletion) row.active ??= runSummary(run);
    if (run.state === 'blocked') row.stopsOnDelete = true;
    if (blocksDeletion) row.deleteBlocked = true;
  }
  recordPhase?.('assemble', phaseStartedAt);
  return [...rows.values()];
}

export function readPlanDashboard(store: CenterStore, recordPhase?: (label: string, startedAt: number) => void): PlanDashboardRow[] {
  const phaseStartedAt = performance.now();
  const plans = store.all('plan').filter(isPlanCenterDefinition);
  recordPhase?.('definitions', phaseStartedAt);
  return readPlanDashboardRows(store, plans, recordPhase);
}

export function readPlanDashboardPage(store: CenterStore, page: number, query: string,
  recordPhase?: (label: string, startedAt: number) => void,
  { platform, pageSize = planDashboardPageSize }: { platform?: PlatformTarget; pageSize?: number } = {},
): PlanDashboardPage {
  const phaseStartedAt = performance.now();
  const result = store.dashboardPlanPage(query, page, pageSize, platform);
  recordPhase?.('definitions', phaseStartedAt);
  return {
    rows: readPlanDashboardRows(store, result.plans, recordPhase),
    page: result.page,
    pageSize,
    total: result.total,
  };
}

export function readPlanHistory(store: CenterStore, id: string): PlanCenterHistory {
  const runs = newestFirst(store.all('run', { field: 'planId', values: [id] }));
  const completed = new Map<string, number>();
  for (const item of store.all('item', { field: 'runId', values: runs.map(run => run.id) })) {
    if (item.state === 'completed') completed.set(item.runId, (completed.get(item.runId) ?? 0) + 1);
  }
  const legacy = store.all('migration').at(-1)?.entries.find(entry => entry.planId === id);
  return { runs: runs.map(run => historySummary(run, completed)), legacyHistory: legacy?.history ?? {} };
}

export function readPlanHistoryPage(store: CenterStore, id: string, page: number): PlanCenterHistoryPage {
  const { runs, completed, ...result } = store.historyPage(id, page, planHistoryPageSize);
  return { ...result, pageSize: planHistoryPageSize, runs: runs.map(run => historySummary(run, completed)) };
}

export function readPlanExecutionStatus(s: Studio, runs: PlanCenterRun[], items: PlanCenterItem[], selected?: PlanCenterRun) {
  const byId = new Map(runs.map(run => [run.id, run]));
  const materialSource = selected?.snapshot.material.source;
  const workflowPublication = selected && readWorkflowPublication(s.repo, selected.id);
  const text = !selected || materialSource === 'provider' ? providerTextService(s).list(selected?.id) : [];
  const legacyMaterials = !selected || ((selected.snapshot.outputs.music || selected.snapshot.authorization.publish) &&
    !selected.snapshot.workflow && materialSource !== 'creation' &&
    (materialSource !== 'pule_prompt' || !selected.snapshot.fanqie || !selected.snapshot.authorization.publish));
  return {
    workflowPublications: selected ? (workflowPublication ? [workflowPublication] : []) : listWorkflowPublications(s.repo),
    providerText: text.map(({ id, runId, itemId, phase, state, reason, currency, spentMicros, reservedMicros, versions, draftId }) => ({
      id, runId, itemId, phase, state, reason, currency, spentMicros, reservedMicros,
      versions: versions.map(version => ({ id: version.id, title: version.draft.title, scene: version.draft.storyBeat,
        lyrics: version.pair.lyrics, score: version.score?.overall, final: state === 'complete' && version.id === draftId })),
    })),
    dot: !selected || materialSource === 'dot' ? planDotStatus(s, selected?.id) : undefined,
    publication: planPublicationStatus(s, selected?.id),
    music: items.flatMap<Record<string, unknown>>(item => {
      try {
        const state = syncPlanMusic(s, byId.get(item.runId)!, item);
        return state ? [{ itemId: item.id, ...state }] : [];
      } catch (error) { return [{ itemId: item.id, reason: error instanceof Error ? error.message : 'MUSIC_SCOPE_INVALID' }]; }
    }),
    materials: legacyMaterials ? items.flatMap<Record<string, unknown>>(item => {
      if (!item.workId) return [];
      try { return [{ itemId: item.id, ...planMaterialPreview(s, item.id) }]; }
      catch (error) { return [{ itemId: item.id, reason: error instanceof Error ? error.message : 'MATERIALS_INVALID' }]; }
    }) : [],
    ...(selected && { fanqie: planFanqieJobsForRun(s, selected.id, workflowPublication?.dispatch?.fanqieIds) }),
  };
}

export function readPlanRunDetail(s: Studio, store: CenterStore, runId: string): PlanCenterRunDetail {
  const run = store.get('run', runId);
  if (!run) throw Error('NOT_FOUND');
  const scope = { field: 'runId' as const, values: [runId] };
  const items = store.all('item', scope);
  const execution = readPlanExecutionStatus(s, [run], items, run);
  const fanqieCleanup = s.mode === 'production' ? fanqieDirectoryCleanupStatus(s.root, run) : undefined;
  const fanqieDiagnostics = s.mode === 'production' && !!fanqieDirectoryDiagnostics(s.root, run);
  const catalog = execution.publication.length ? planCatalog(s.repo) : undefined;
  const attempts = store.all('stage', scope);
  const workflow = run.snapshot.workflow;
  const conversationUrls = workflow?.qishuiStudio?.writingMode === 'ai' && savedQishuiStudioConversationUrls(s.repo,
    workflow.accountId, attempts.flatMap(attempt => attempt.stage === 'music_submit' && attempt.externalTaskId &&
      !attempt.result?.conversationUrl ? [attempt.externalTaskId] : []));
  const stageAttempts = attempts.map(attempt => {
    const conversationUrl = conversationUrls && attempt.stage === 'music_submit' && attempt.externalTaskId
      ? conversationUrls.get(attempt.externalTaskId) : undefined;
    const item = attempt.reason === "QISHUI_EXPORT_RENAME_UNVERIFIED" && items.find(item => item.id === attempt.itemId);
    return { ...attempt,
      ...(item ? { result: { ...attempt.result, exportCanResume: canResumeClassicRename(store, run, item, attempt) } } : {}),
      ...(conversationUrl ? { result: { ...attempt.result, conversationUrl } } : {}),
      observations: attempt.observations?.map(observation => ({
        ...observation, evidenceId: redactPlanEvidenceId(observation.evidenceId),
      })),
    };
  });
  const publishAttempts=store.all('publish',scope);
  const albumBindingsById=new Map(store.all('album',{field:'createdByRunId',values:[runId]}).map(binding=>[binding.id,binding]));
  for(const attempt of publishAttempts){
    const binding=store.get('album',attempt.bindingId);
    if(binding)albumBindingsById.set(binding.id,binding);
  }
  const executionNumber = run.source === 'publication_task' ? undefined : store.runExecutionNumber(runId, run);
  return { run, executionNumber, items, execution, fanqieCleanup, fanqieDiagnostics, stageAttempts, publishAttempts,
    albumBindings:[...albumBindingsById.values()],
    catalog };
}

export async function readPlanRunDetailWithVerifiedAssets(
  s: Studio, runId: string, checkpoint: PlanArchiveCheckpoint = async step => step(),
) {
  const startedAt = performance.now();
  const repo = s.repo;
  const store = new CenterStore(repo);
  const checkedStep: PlanArchiveCheckpoint = step => checkpoint(() => {
    if (s.closing || s.repo !== repo) throw Error('WORKSPACE_CHANGED');
    return step();
  });
  const productionFlowService = s.productionFlowService.bind(s);
  const verify = async () => {
    const proof = await preparePublicationFileVerification(s, checkedStep, view => {
      // Lazy recovery must use the workspace's service, including its cache.
      view.productionFlowService = productionFlowService;
      return readPlanRunDetail(view, store, runId);
    }, { maxRounds: 4 });
    return checkedStep(proof.recheck);
  };
  try {
    await checkedStep(() => s.planCenterService());
    try {
      return await verify();
    } catch (error) {
      // The run may have advanced or a file may have been replaced during hashing.
      if (s.closing || !(error instanceof Error) || error.message !== 'PUBLICATION_PREPARATION_CHANGED') throw error;
      return await verify();
    }
  } finally {
    s.recordCorePerformancePhase('planCenter.runDetail.fileVerification', startedAt);
  }
}

function redactPlanEvidenceId(value:string) {
  const normalized=value.trim();
  if(!normalized)return '…';
  return `sha256:${digest(normalized).slice(0,16)}…${normalized.slice(-4)}`;
}
